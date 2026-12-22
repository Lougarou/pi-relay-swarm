import fs from "node:fs/promises";
import path from "node:path";
import type {
  Evaluation,
  Evaluator,
  LegRequest,
  LegResult,
  LegRunner,
  LegSessionInfo,
} from "../src/types.ts";
import { mulberry32 } from "./search-landscape.ts";

export interface Position {
  x: number;
  y: number;
}

export const TARGET_SCORE = 0.20;
export const INITIAL_POSITION: Position = { x: 0, y: 0 };
export const PROPOSALS_PER_LEG = 16;

export function scorePosition(position: Position): number {
  const { x, y } = position;
  const globalBasin = 0.03 * ((x - 14) ** 2 + (y - 13) ** 2);
  const localBasin = 1.5 + 0.03 * ((x - 3) ** 2 + (y - 3) ** 2);
  const middleBasin = 3 + 0.03 * ((x - 8) ** 2 + (y - 10) ** 2);
  const ruggedness = 0.02 * ((x * 13 + y * 7) % 11);
  return Math.min(globalBasin, localBasin, middleBasin) + ruggedness;
}

export const INITIAL_SCORE = scorePosition(INITIAL_POSITION);

export class ProgressLandscapeEvaluator implements Evaluator {
  async evaluate(workspace: string): Promise<Evaluation> {
    const position = JSON.parse(
      await fs.readFile(path.join(workspace, "position.json"), "utf8"),
    ) as Position;
    const score = scorePosition(position);
    return { score, stdout: `${JSON.stringify({ score })}\n`, stderr: "", durationMs: 0 };
  }
}

interface StateObservation {
  policyAtStart: boolean;
  preservedWorkspace: boolean;
  continuousWorker: boolean;
}

export class ProgressSearchLegRunner implements LegRunner {
  readonly observations: StateObservation[] = [];
  maxActive = 0;
  private active = 0;
  private readonly random = new Map<string, () => number>();
  private readonly seedForWorker: (workerId: string) => number;
  private readonly delayScaleMs: number;

  constructor(seedForWorker: (workerId: string) => number, delayScaleMs = 1) {
    this.seedForWorker = seedForWorker;
    this.delayScaleMs = delayScaleMs;
  }

  get stateChecksPass(): boolean {
    return this.observations.every((observation) => {
      if (!observation.continuousWorker) return !observation.policyAtStart;
      return !observation.preservedWorkspace || observation.policyAtStart;
    });
  }

  async run(request: LegRequest): Promise<LegResult> {
    const workerId = request.workerId ?? "solo";
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const scheduleNumber = Number(request.legId.split("-").at(-1));
      await new Promise((resolve) => setTimeout(resolve, scheduleNumber * this.delayScaleMs));
      const policyPath = path.join(request.workspace, "policy.json");
      const policyAtStart = await exists(policyPath);
      this.observations.push({
        policyAtStart,
        preservedWorkspace: request.preservedWorkspace ?? false,
        continuousWorker: request.continuousWorker ?? false,
      });
      const policy = policyAtStart
        ? JSON.parse(await fs.readFile(policyPath, "utf8")) as { legCount: number }
        : { legCount: 0 };

      const sessionKey = request.sessionKey ?? request.legId;
      const session: LegSessionInfo = {
        sessionId: sessionKey,
        sessionFile: path.join(request.sessionDirectory, `${sessionKey}.jsonl`),
      };
      if (request.preservedWorkspace) {
        await fs.appendFile(session.sessionFile, `${JSON.stringify({
          type: "message",
          message: { role: "user", content: `continuation ${request.workerLegNumber}` },
        })}\n`);
      } else {
        await fs.writeFile(session.sessionFile, `${JSON.stringify({
          type: "session",
          version: 3,
          id: sessionKey,
          cwd: request.workspace,
          workerId,
        })}\n`);
      }
      await request.onSessionReady?.(session);

      const positionPath = path.join(request.workspace, "position.json");
      let current = JSON.parse(await fs.readFile(positionPath, "utf8")) as Position;
      let currentScore = scorePosition(current);
      const random = this.randomFor(request, workerId);
      const jumpProbability = 0.03 * (0.5 ** policy.legCount);
      const stepRadius = Math.max(1, 3 - policy.legCount);

      for (let proposal = 0; proposal < PROPOSALS_PER_LEG; proposal += 1) {
        const candidate = random() < jumpProbability
          ? { x: integer(random, 0, 15), y: integer(random, 0, 15) }
          : {
              x: clamp(current.x + integer(random, -stepRadius, stepRadius)),
              y: clamp(current.y + integer(random, -stepRadius, stepRadius)),
            };
        const candidateScore = scorePosition(candidate);
        if (candidateScore < currentScore) {
          current = candidate;
          currentScore = candidateScore;
        }
      }

      await fs.writeFile(positionPath, `${JSON.stringify(current)}\n`);
      await fs.writeFile(policyPath, `${JSON.stringify({ legCount: policy.legCount + 1 })}\n`);
      return {
        status: "completed",
        session,
        output: JSON.stringify({ position: current, score: currentScore }),
      };
    } finally {
      this.active -= 1;
    }
  }

  private randomFor(request: LegRequest, workerId: string): () => number {
    if (request.continuousWorker) {
      let random = this.random.get(workerId);
      if (!random) {
        random = mulberry32(this.seedForWorker(workerId));
        this.random.set(workerId, random);
      }
      return random;
    }
    const workerLegNumber = request.workerLegNumber ?? 1;
    return mulberry32(this.seedForWorker(workerId) + 1000 * (workerLegNumber - 1));
  }
}

function integer(random: () => number, minimum: number, maximum: number): number {
  return Math.floor(random() * (maximum - minimum + 1)) + minimum;
}

function clamp(value: number): number {
  return Math.max(0, Math.min(15, value));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
