import { performance } from "node:perf_hooks";
import { scrubEnvironment } from "./environment.ts";
import { runProcess } from "./process.ts";
import type { Evaluation, Evaluator, EvaluatorConfig } from "./types.ts";

function parseScore(stdout: string): number {
  const candidates = [stdout.trim(), ...stdout.trim().split(/\r?\n/).reverse()];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as { score?: unknown };
      if (typeof parsed.score === "number" && Number.isFinite(parsed.score)) {
        return parsed.score;
      }
    } catch {
      // Try the next output line.
    }
  }
  throw new Error("Evaluator must print a JSON object with a finite numeric 'score'");
}

export class CommandEvaluator implements Evaluator {
  private readonly config: EvaluatorConfig;
  private readonly environmentAllowlist: readonly string[];

  constructor(config: EvaluatorConfig, environmentAllowlist: readonly string[] = []) {
    this.config = config;
    this.environmentAllowlist = environmentAllowlist;
  }

  async evaluate(workspace: string, signal?: AbortSignal): Promise<Evaluation> {
    const started = performance.now();
    const result = await runProcess(this.config.command, this.config.args, {
      cwd: workspace,
      env: scrubEnvironment(process.env, this.environmentAllowlist),
      timeoutMs: this.config.timeoutMs,
      signal,
    });
    const durationMs = performance.now() - started;

    if (result.aborted) {
      const error = new Error("Evaluation aborted");
      error.name = "AbortError";
      throw error;
    }
    if (result.spawnError) throw result.spawnError;
    if (result.timedOut) throw new Error(`Evaluator timed out after ${this.config.timeoutMs}ms`);
    if (result.outputExceeded) throw new Error("Evaluator output exceeded the configured buffer");
    if (result.code !== 0) {
      throw new Error(`Evaluator exited with code ${result.code}: ${result.stderr.trim()}`);
    }

    return {
      score: parseScore(result.stdout),
      stdout: result.stdout,
      stderr: result.stderr,
      durationMs,
    };
  }
}

export function isImprovement(score: number, incumbent: number, lowerIsBetter: boolean): boolean {
  return lowerIsBetter ? score < incumbent : score > incumbent;
}

export function hasReachedTarget(
  score: number,
  target: number | undefined,
  lowerIsBetter: boolean,
): boolean {
  return target !== undefined && (lowerIsBetter ? score <= target : score >= target);
}
