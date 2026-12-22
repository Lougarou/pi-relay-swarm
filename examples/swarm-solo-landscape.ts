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

export interface LandscapeParams {
  grid: number;
  proposals: number;
  jump: number;
  radius: number;
  globalCoeff: number;
  localBase: number;
  localCoeff: number;
  middleBase: number;
  middleCoeff: number;
  rugged: number;
}

export const TARGET_SCORE = 0.20;
export const INITIAL_POSITION: Position = { x: 0, y: 0 };
export const EVALUATION_BUDGET = 24;

export const DEFAULT_LANDSCAPE: LandscapeParams = {
  grid: 32,
  proposals: 16,
  jump: 0.05,
  radius: 2,
  globalCoeff: 0.01,
  localBase: 0.5,
  localCoeff: 0.05,
  middleBase: 2.5,
  middleCoeff: 0.03,
  rugged: 0.05,
};

export function globalPosition(params: LandscapeParams): Position {
  return { x: params.grid - 2, y: params.grid - 3 };
}

export function middlePosition(params: LandscapeParams): Position {
  return {
    x: Math.floor(params.grid / 2),
    y: Math.floor(params.grid * 0.65),
  };
}

export function scorePosition(position: Position, params: LandscapeParams = DEFAULT_LANDSCAPE): number {
  const global = globalPosition(params);
  const middle = middlePosition(params);
  const globalBasin = params.globalCoeff * (
    (position.x - global.x) ** 2 + (position.y - global.y) ** 2
  );
  const localBasin = params.localBase + params.localCoeff * (
    (position.x - 3) ** 2 + (position.y - 3) ** 2
  );
  const middleBasin = params.middleBase + params.middleCoeff * (
    (position.x - middle.x) ** 2 + (position.y - middle.y) ** 2
  );
  const ruggedness = params.rugged * ((position.x * 13 + position.y * 7) % 11);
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

export class SwarmSoloEvaluator implements Evaluator {
  private readonly params: LandscapeParams;

  constructor(params: LandscapeParams = DEFAULT_LANDSCAPE) {
    this.params = params;
  }

  async evaluate(workspace: string): Promise<Evaluation> {
    const position = JSON.parse(
      await fs.readFile(path.join(workspace, "position.json"), "utf8"),
    ) as Position;
    const score = scorePosition(position, this.params);
    return {
      score,
      stdout: `${JSON.stringify({ score })}\n`,
      stderr: "",
      durationMs: 0,
    };
  }
}

export class SwarmSoloLegRunner implements LegRunner {
  readonly cleanHandoff: boolean[] = [];
  maxActive = 0;
  private active = 0;
  private readonly seedForWorker: (workerId: string) => number;
  private readonly params: LandscapeParams;
  private readonly delayScaleMs: number;

  constructor(
    seedForWorker: (workerId: string) => number,
    params: LandscapeParams = DEFAULT_LANDSCAPE,
    delayScaleMs = 0,
  ) {
    this.seedForWorker = seedForWorker;
    this.params = params;
    this.delayScaleMs = delayScaleMs;
  }

  async run(request: LegRequest): Promise<LegResult> {
    if (request.continuousWorker) throw new Error("This experiment uses fresh relay workers only");
    const workerId = request.workerId ?? "solo";
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const scheduleNumber = Number(request.legId.split("-").at(-1));
      if (this.delayScaleMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, scheduleNumber * this.delayScaleMs));
      }
      const policyPath = path.join(request.workspace, "policy.json");
      this.cleanHandoff.push(!await exists(policyPath));

      const sessionKey = request.sessionKey ?? request.legId;
      const session: LegSessionInfo = {
        sessionId: sessionKey,
        sessionFile: path.join(request.sessionDirectory, `${sessionKey}.jsonl`),
      };
      await fs.writeFile(session.sessionFile, `${JSON.stringify({
        type: "session",
        version: 3,
        id: sessionKey,
        cwd: request.workspace,
        workerId,
      })}\n`);
      await request.onSessionReady?.(session);

      const positionPath = path.join(request.workspace, "position.json");
      let current = JSON.parse(await fs.readFile(positionPath, "utf8")) as Position;
      let currentScore = scorePosition(current, this.params);
      const workerLegNumber = request.workerLegNumber ?? 1;
      const random = mulberry32(this.seedForWorker(workerId) + 1000 * (workerLegNumber - 1));

      for (let proposal = 0; proposal < this.params.proposals; proposal += 1) {
        const candidate = random() < this.params.jump
          ? {
              x: integer(random, 0, this.params.grid - 1),
              y: integer(random, 0, this.params.grid - 1),
            }
          : {
              x: clamp(current.x + integer(random, -this.params.radius, this.params.radius), this.params),
              y: clamp(current.y + integer(random, -this.params.radius, this.params.radius), this.params),
            };
        const candidateScore = scorePosition(candidate, this.params);
        if (candidateScore < currentScore) {
          current = candidate;
          currentScore = candidateScore;
        }
      }

      await fs.writeFile(positionPath, `${JSON.stringify(current)}\n`);
      await fs.writeFile(policyPath, `${JSON.stringify({ workerId, workerLegNumber })}\n`);
      return {
        status: "completed",
        session,
        output: JSON.stringify({ position: current, score: currentScore }),
      };
    } finally {
      this.active -= 1;
    }
  }
}

function integer(random: () => number, minimum: number, maximum: number): number {
  return Math.floor(random() * (maximum - minimum + 1)) + minimum;
}

function clamp(value: number, params: LandscapeParams): number {
  return Math.max(0, Math.min(params.grid - 1, value));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
