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

export interface Position {
  x: number;
  y: number;
}

export const TARGET_SCORE = 0.25;
export const PROPOSALS_PER_LEG = 24;

export function scorePosition(position: Position): number {
  const { x, y } = position;
  const globalBasin = 0.05 * ((x - 8) ** 2 + (y - 8) ** 2);
  const localBasin = 2 + 0.05 * ((x - 2) ** 2 + (y - 2) ** 2);
  const middleBasin = 4 + 0.05 * ((x - 5) ** 2 + (y - 5) ** 2);
  const ruggedness = 0.03 * ((x * 17 + y * 31) % 7);
  return Math.min(globalBasin, localBasin, middleBasin) + ruggedness;
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export class LandscapeEvaluator implements Evaluator {
  async evaluate(workspace: string): Promise<Evaluation> {
    const position = JSON.parse(
      await fs.readFile(path.join(workspace, "position.json"), "utf8"),
    ) as Position;
    const score = scorePosition(position);
    return {
      score,
      stdout: `${JSON.stringify({ score })}\n`,
      stderr: "",
      durationMs: 0,
    };
  }
}

export class SearchLegRunner implements LegRunner {
  readonly cleanHandoff: boolean[] = [];
  maxActive = 0;
  private active = 0;
  private readonly random = new Map<string, () => number>();
  private readonly seedForWorker: (workerId: string) => number;
  private readonly delayScaleMs: number;

  constructor(seedForWorker: (workerId: string) => number, delayScaleMs = 2) {
    this.seedForWorker = seedForWorker;
    this.delayScaleMs = delayScaleMs;
  }

  async run(request: LegRequest): Promise<LegResult> {
    const workerId = request.workerId ?? "solo";
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const legNumber = Number(request.legId.split("-").at(-1));
      await new Promise((resolve) => setTimeout(resolve, legNumber * this.delayScaleMs));
      this.cleanHandoff.push(!await exists(path.join(request.workspace, "policy.json")));

      const session: LegSessionInfo = {
        sessionId: request.legId,
        sessionFile: path.join(request.sessionDirectory, `${request.legId}.jsonl`),
      };
      await fs.writeFile(session.sessionFile, `${JSON.stringify({
        type: "session",
        version: 3,
        id: request.legId,
        cwd: request.workspace,
        workerId,
      })}\n`);
      await request.onSessionReady?.(session);

      const positionPath = path.join(request.workspace, "position.json");
      let current = JSON.parse(await fs.readFile(positionPath, "utf8")) as Position;
      let currentScore = scorePosition(current);
      const random = this.randomFor(workerId);

      for (let proposal = 0; proposal < PROPOSALS_PER_LEG; proposal += 1) {
        const candidate = random() < 0.08
          ? { x: integer(random, 0, 9), y: integer(random, 0, 9) }
          : {
              x: clamp(current.x + integer(random, -2, 2)),
              y: clamp(current.y + integer(random, -2, 2)),
            };
        const candidateScore = scorePosition(candidate);
        if (candidateScore < currentScore) {
          current = candidate;
          currentScore = candidateScore;
        }
      }

      await fs.writeFile(positionPath, `${JSON.stringify(current)}\n`);
      await fs.writeFile(path.join(request.workspace, "policy.json"), `${JSON.stringify({
        workerId,
        proposals: PROPOSALS_PER_LEG,
      })}\n`);
      return {
        status: "completed",
        session,
        output: JSON.stringify({ position: current, score: currentScore }),
      };
    } finally {
      this.active -= 1;
    }
  }

  private randomFor(workerId: string): () => number {
    let random = this.random.get(workerId);
    if (!random) {
      random = mulberry32(this.seedForWorker(workerId));
      this.random.set(workerId, random);
    }
    return random;
  }
}

function integer(random: () => number, minimum: number, maximum: number): number {
  return Math.floor(random() * (maximum - minimum + 1)) + minimum;
}

function clamp(value: number): number {
  return Math.max(0, Math.min(9, value));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
