import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { parseRelayConfig } from "../src/config.ts";
import type { OrchestratorDependencies } from "../src/orchestrator.ts";
import { EvaluationLog } from "../src/progress.ts";
import { NullRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import { SwarmOrchestrator } from "../src/swarm-orchestrator.ts";
import type {
  Evaluation,
  Evaluator,
  RelayConfig,
  RelayRunSummary,
} from "../src/types.ts";
import {
  EVALUATION_BUDGET,
  INITIAL_POSITION,
  SwarmSoloEvaluator,
  SwarmSoloLegRunner,
  TARGET_SCORE,
  scorePosition,
  type LandscapeParams,
} from "./swarm-solo-landscape.ts";

export const MODES = ["solo-relay", "fleet-relay", "swarm-relay"] as const;
export type Mode = typeof MODES[number];

export interface ExperimentOptions {
  root: string;
  params: LandscapeParams;
  trials: number;
  seedBase: number;
  delayScaleMs?: number;
}

export interface ModeResult {
  trial: number;
  mode: Mode;
  success: boolean;
  bestScore: number;
  workerLegs: number;
  evaluationCost: number;
  finalDistance: number;
  normalizedAuc: number;
  costToTarget: number | null;
  penalizedCostToTarget: number;
  maxActive: number | null;
  cleanHandoff: boolean;
  stopReasons: string[];
  runDirectories: string[];
  scores: number[];
}

export interface Aggregate {
  trials: number;
  successes: number;
  successRate: number;
  medianBestScore: number;
  meanFinalDistance: number;
  medianFinalDistance: number;
  meanNormalizedAuc: number;
  medianNormalizedAuc: number;
  medianEvaluationCostSuccessful: number | null;
  medianCostToTarget: number | null;
  meanPenalizedCostToTarget: number;
  medianMaxActive: number | null;
}

export interface Comparison {
  name: string;
  left: Mode;
  right: Mode;
  successDelta: number;
  meanDeltaAuc: number;
  medianDeltaAuc: number;
  aucWinRate: number;
  aucLossRate: number;
  aucTieRate: number;
  meanDeltaPenalizedCost: number;
  medianDeltaPenalizedCost: number;
  costWinRate: number;
  costLossRate: number;
  costTieRate: number;
  leftBetter: boolean;
}

export interface ExperimentResult {
  results: ModeResult[];
  aggregates: Record<Mode, Aggregate>;
  comparisons: Comparison[];
}

class LoggingEvaluator implements Evaluator {
  private readonly inner: SwarmSoloEvaluator;
  private readonly log: EvaluationLog;

  constructor(params: LandscapeParams, log: EvaluationLog) {
    this.inner = new SwarmSoloEvaluator(params);
    this.log = log;
  }

  async evaluate(workspace: string, signal?: AbortSignal): Promise<Evaluation> {
    const result = await this.inner.evaluate(workspace, signal);
    this.log.record(result.score);
    return result;
  }
}

function sequentialIds(prefix: string): () => string {
  let counter = 0;
  return () => `${prefix}-${++counter}`;
}

export function workerSeed(trial: number, worker: number): number {
  return trial * 1000 + worker;
}

function seedForWorker(trial: number, workerId: string): number {
  return workerSeed(trial, Number(workerId.split("-").at(-1) ?? 1));
}

function makeConfig(
  sourceWorkspace: string,
  runDirectory: string,
  workers: number,
  legs: number,
  params: LandscapeParams,
): RelayConfig {
  return parseRelayConfig({
    objective: "Minimize verified distance to the target on the swarm-versus-solo rugged grid",
    sourceWorkspace,
    runDirectory,
    artifactPaths: ["position.json"],
    evaluator: {
      command: process.execPath,
      args: [],
      timeoutMs: 1000,
      lowerIsBetter: true,
    },
    targetScore: TARGET_SCORE,
    maxParallelLegs: workers,
    maxTotalLegs: legs,
    legTimeoutMs: 5000,
    resourceMode: "manual",
    reviewer: "deterministic",
    recorder: "null",
  }, path.dirname(sourceWorkspace));
}

function dependencies(
  runner: SwarmSoloLegRunner,
  evaluator: LoggingEvaluator,
  createId: () => string,
): OrchestratorDependencies {
  return {
    legRunner: runner,
    evaluator,
    reviewer: new DeterministicReviewer(),
    recorder: new NullRecorder(),
    sampler: { sample: async () => { throw new Error("manual mode sampled resources"); } },
    createId,
  };
}

async function runSingle(
  trial: number,
  mode: "solo-relay" | "swarm-relay",
  source: string,
  root: string,
  log: EvaluationLog,
  options: ExperimentOptions,
): Promise<ModeResult> {
  const workers = mode === "solo-relay" ? 1 : 3;
  const config = makeConfig(
    source,
    path.join(root, mode),
    workers,
    EVALUATION_BUDGET - 1,
    options.params,
  );
  const runner = new SwarmSoloLegRunner(
    (workerId) => seedForWorker(trial, workerId),
    options.params,
    options.delayScaleMs,
  );
  const evaluator = new LoggingEvaluator(options.params, log);
  const orchestrator = new SwarmOrchestrator(
    config,
    dependencies(runner, evaluator, sequentialIds(`${mode}-${trial}`)),
    { continuous: false, shareBest: mode === "swarm-relay" },
  );
  const summary = await orchestrator.run();
  return finalizeResult(trial, mode, log, [summary], [runner]);
}

async function runFleet(
  trial: number,
  source: string,
  root: string,
  log: EvaluationLog,
  options: ExperimentOptions,
): Promise<ModeResult> {
  const runs = await Promise.all([1, 2, 3].map(async (worker) => {
    const config = makeConfig(
      source,
      path.join(root, "fleet-relay", `chain-${worker}`),
      1,
      7,
      options.params,
    );
    const runner = new SwarmSoloLegRunner(
      () => workerSeed(trial, worker),
      options.params,
      options.delayScaleMs,
    );
    const evaluator = new LoggingEvaluator(options.params, log);
    const orchestrator = new SwarmOrchestrator(
      config,
      dependencies(runner, evaluator, sequentialIds(`fleet-relay-${trial}-${worker}`)),
      { continuous: false, shareBest: false },
    );
    return { summary: await orchestrator.run(), runner };
  }));
  return finalizeResult(
    trial,
    "fleet-relay",
    log,
    runs.map((run) => run.summary),
    runs.map((run) => run.runner),
  );
}

function finalizeResult(
  trial: number,
  mode: Mode,
  log: EvaluationLog,
  summaries: RelayRunSummary[],
  runners: SwarmSoloLegRunner[],
): ModeResult {
  for (const summary of summaries) {
    assert.equal(summary.status, "completed", `${mode} trial ${trial}: ${summary.stopReason}`);
  }
  const workerLegs = summaries.reduce((total, summary) => total + summary.legs, 0);
  const baselineCount = mode === "fleet-relay" ? 3 : 1;
  const evaluationCost = log.scores.length;
  assert.equal(evaluationCost, workerLegs + baselineCount, `${mode} trial ${trial} cost mismatch`);
  assert.ok(evaluationCost <= EVALUATION_BUDGET, `${mode} trial ${trial} exceeded budget`);
  const cleanHandoff = runners.every((runner, index) =>
    runner.cleanHandoff.length === summaries[index].legs
    && runner.cleanHandoff.every(Boolean)
  );
  assert.equal(cleanHandoff, true, `${mode} trial ${trial} leaked a worker policy file`);
  const maxActive = mode === "fleet-relay"
    ? null
    : Math.max(...runners.map((runner) => runner.maxActive));
  if (mode === "solo-relay") assert.equal(maxActive, 1);
  const bestScore = log.points().at(-1)?.bestScore ?? Number.POSITIVE_INFINITY;
  const costToTarget = log.costToNormalizedDistance(0);

  return {
    trial,
    mode,
    success: bestScore <= TARGET_SCORE,
    bestScore,
    workerLegs,
    evaluationCost,
    finalDistance: log.finalNormalizedDistance(EVALUATION_BUDGET),
    normalizedAuc: log.normalizedAuc(EVALUATION_BUDGET),
    costToTarget,
    penalizedCostToTarget: costToTarget ?? EVALUATION_BUDGET + 1,
    maxActive,
    cleanHandoff,
    stopReasons: summaries.map((summary) => summary.stopReason ?? "unknown"),
    runDirectories: summaries.map((summary) => summary.runDirectory),
    scores: [...log.scores],
  };
}

export function mean(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function aggregate(results: ModeResult[]): Aggregate {
  const successes = results.filter((result) => result.success);
  const activeValues = results.flatMap((result) => result.maxActive === null ? [] : [result.maxActive]);
  return {
    trials: results.length,
    successes: successes.length,
    successRate: successes.length / results.length,
    medianBestScore: median(results.map((result) => result.bestScore)) ?? Number.POSITIVE_INFINITY,
    meanFinalDistance: mean(results.map((result) => result.finalDistance)),
    medianFinalDistance: median(results.map((result) => result.finalDistance)) ?? Number.POSITIVE_INFINITY,
    meanNormalizedAuc: mean(results.map((result) => result.normalizedAuc)),
    medianNormalizedAuc: median(results.map((result) => result.normalizedAuc)) ?? Number.POSITIVE_INFINITY,
    medianEvaluationCostSuccessful: median(successes.map((result) => result.evaluationCost)),
    medianCostToTarget: median(successes.flatMap((result) => result.costToTarget === null ? [] : [result.costToTarget])),
    meanPenalizedCostToTarget: mean(results.map((result) => result.penalizedCostToTarget)),
    medianMaxActive: median(activeValues),
  };
}

function rates(values: number[]): { win: number; loss: number; tie: number } {
  const epsilon = 1e-12;
  return {
    win: values.filter((value) => value < -epsilon).length / values.length,
    loss: values.filter((value) => value > epsilon).length / values.length,
    tie: values.filter((value) => Math.abs(value) <= epsilon).length / values.length,
  };
}

function leftIsBetter(left: Aggregate, right: Aggregate): boolean {
  const epsilon = 1e-12;
  if (Math.abs(left.successRate - right.successRate) > epsilon) {
    return left.successRate > right.successRate;
  }
  if (Math.abs(left.meanNormalizedAuc - right.meanNormalizedAuc) > epsilon) {
    return left.meanNormalizedAuc < right.meanNormalizedAuc;
  }
  return left.meanPenalizedCostToTarget < right.meanPenalizedCostToTarget;
}

function compare(
  name: string,
  left: Mode,
  right: Mode,
  results: ModeResult[],
  aggregates: Record<Mode, Aggregate>,
): Comparison {
  const pairs = results.filter((result) => result.mode === left).map((leftResult) => ({
    left: leftResult,
    right: results.find((result) => result.mode === right && result.trial === leftResult.trial)!,
  }));
  const aucDeltas = pairs.map((pair) => pair.left.normalizedAuc - pair.right.normalizedAuc);
  const costDeltas = pairs.map((pair) => pair.left.penalizedCostToTarget - pair.right.penalizedCostToTarget);
  const aucRates = rates(aucDeltas);
  const costRates = rates(costDeltas);
  return {
    name,
    left,
    right,
    successDelta: aggregates[left].successRate - aggregates[right].successRate,
    meanDeltaAuc: mean(aucDeltas),
    medianDeltaAuc: median(aucDeltas) ?? Number.POSITIVE_INFINITY,
    aucWinRate: aucRates.win,
    aucLossRate: aucRates.loss,
    aucTieRate: aucRates.tie,
    meanDeltaPenalizedCost: mean(costDeltas),
    medianDeltaPenalizedCost: median(costDeltas) ?? Number.POSITIVE_INFINITY,
    costWinRate: costRates.win,
    costLossRate: costRates.loss,
    costTieRate: costRates.tie,
    leftBetter: leftIsBetter(aggregates[left], aggregates[right]),
  };
}

export async function runExperiment(options: ExperimentOptions): Promise<ExperimentResult> {
  await fs.rm(options.root, { recursive: true, force: true });
  await fs.mkdir(options.root, { recursive: true });
  const results: ModeResult[] = [];
  const initialScore = scorePosition(INITIAL_POSITION, options.params);

  for (let index = 0; index < options.trials; index += 1) {
    const trial = options.seedBase + index;
    const root = path.join(options.root, "trials", `trial-${trial}`);
    const source = path.join(root, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(path.join(source, "position.json"), `${JSON.stringify(INITIAL_POSITION)}\n`);

    for (const mode of MODES) {
      const log = new EvaluationLog(initialScore, TARGET_SCORE, true);
      const result = mode === "fleet-relay"
        ? await runFleet(trial, source, root, log, options)
        : await runSingle(trial, mode, source, root, log, options);
      results.push(result);
    }
  }

  const aggregates = Object.fromEntries(MODES.map((mode) => [
    mode,
    aggregate(results.filter((result) => result.mode === mode)),
  ])) as Record<Mode, Aggregate>;
  const comparisons = [
    compare("swarm vs solo", "swarm-relay", "solo-relay", results, aggregates),
    compare("swarm vs fleet", "swarm-relay", "fleet-relay", results, aggregates),
    compare("fleet vs solo", "fleet-relay", "solo-relay", results, aggregates),
  ];
  return { results, aggregates, comparisons };
}
