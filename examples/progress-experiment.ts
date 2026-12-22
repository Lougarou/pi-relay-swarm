import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRelayConfig } from "../src/config.ts";
import { EvaluationLog } from "../src/progress.ts";
import type { OrchestratorDependencies } from "../src/orchestrator.ts";
import { NullRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import { SwarmOrchestrator, type SwarmOptions } from "../src/swarm-orchestrator.ts";
import type {
  Evaluation,
  Evaluator,
  RelayConfig,
  RelayRunSummary,
} from "../src/types.ts";
import {
  INITIAL_POSITION,
  INITIAL_SCORE,
  ProgressLandscapeEvaluator,
  ProgressSearchLegRunner,
  TARGET_SCORE,
} from "./progress-landscape.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const experimentRoot = path.join(projectRoot, ".relay", "experiments", "progress-2");
const TRIALS = 24;
const EVALUATION_BUDGET = 24;

const MODES = [
  "solo-continuous",
  "solo-relay",
  "fleet-continuous",
  "fleet-relay",
  "swarm-continuous",
  "swarm-relay",
] as const;

type Mode = typeof MODES[number];

interface ModeResult {
  trial: number;
  mode: Mode;
  success: boolean;
  bestScore: number;
  workerLegs: number;
  evaluationCost: number;
  finalDistance: number;
  normalizedAuc: number;
  costToHalf: number | null;
  costToTenth: number | null;
  costToTarget: number | null;
  maxActive: number | null;
  stateChecksPass: boolean;
  stopReasons: string[];
  runDirectories: string[];
  scores: number[];
}

interface Aggregate {
  trials: number;
  successes: number;
  successRate: number;
  medianBestScore: number;
  medianFinalDistance: number;
  medianNormalizedAuc: number;
  medianEvaluationCostSuccessful: number | null;
  medianCostToHalf: number | null;
  medianCostToTenth: number | null;
  medianCostToTarget: number | null;
  halfReach: number;
  tenthReach: number;
}

interface Comparison {
  name: string;
  left: Mode;
  right: Mode;
  medianDeltaFinalDistance: number;
  meanDeltaFinalDistance: number;
  medianDeltaAuc: number;
  meanDeltaAuc: number;
  finalWinRate: number;
  finalLossRate: number;
  finalTieRate: number;
  aucWinRate: number;
  aucLossRate: number;
  aucTieRate: number;
  leftBetter: boolean;
}

class LoggingEvaluator implements Evaluator {
  private readonly inner = new ProgressLandscapeEvaluator();
  private readonly log: EvaluationLog;

  constructor(log: EvaluationLog) {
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

function workerSeed(trial: number, worker: number): number {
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
): RelayConfig {
  return parseRelayConfig({
    objective: "Minimize verified distance to the target on the experiment-2 rugged grid",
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
  runner: ProgressSearchLegRunner,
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

function optionsFor(mode: Mode): SwarmOptions {
  const continuous = mode.endsWith("continuous");
  return {
    continuous,
    shareBest: mode === "swarm-continuous" || mode.endsWith("relay"),
  };
}

async function runSingle(
  trial: number,
  mode: "solo-continuous" | "solo-relay" | "swarm-continuous" | "swarm-relay",
  source: string,
  root: string,
  log: EvaluationLog,
): Promise<ModeResult> {
  const workers = mode.startsWith("solo") ? 1 : 3;
  const config = makeConfig(source, path.join(root, mode), workers, EVALUATION_BUDGET - 1);
  const runner = new ProgressSearchLegRunner((workerId) => seedForWorker(trial, workerId));
  const evaluator = new LoggingEvaluator(log);
  const orchestrator = new SwarmOrchestrator(
    config,
    dependencies(runner, evaluator, sequentialIds(`${mode}-${trial}`)),
    optionsFor(mode),
  );
  const summary = await orchestrator.run();
  return finalizeResult(trial, mode, log, [summary], [runner]);
}

async function runIndependent(
  trial: number,
  mode: "fleet-continuous" | "fleet-relay",
  source: string,
  root: string,
  log: EvaluationLog,
): Promise<ModeResult> {
  const runs = await Promise.all([1, 2, 3].map(async (worker) => {
    const config = makeConfig(source, path.join(root, mode, `chain-${worker}`), 1, 7);
    const runner = new ProgressSearchLegRunner(() => workerSeed(trial, worker));
    const evaluator = new LoggingEvaluator(log);
    const orchestrator = new SwarmOrchestrator(
      config,
      dependencies(runner, evaluator, sequentialIds(`${mode}-${trial}-${worker}`)),
      optionsFor(mode),
    );
    return { summary: await orchestrator.run(), runner };
  }));
  return finalizeResult(
    trial,
    mode,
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
  runners: ProgressSearchLegRunner[],
): ModeResult {
  for (const summary of summaries) {
    assert.equal(summary.status, "completed", `${mode} trial ${trial}: ${summary.stopReason}`);
  }
  const workerLegs = summaries.reduce((total, summary) => total + summary.legs, 0);
  const baselineCount = mode.startsWith("fleet") ? 3 : 1;
  const evaluationCost = log.scores.length;
  assert.equal(evaluationCost, workerLegs + baselineCount, `${mode} trial ${trial} cost mismatch`);
  assert.ok(evaluationCost <= EVALUATION_BUDGET, `${mode} trial ${trial} exceeded budget`);
  const stateChecksPass = runners.every((runner) => runner.stateChecksPass);
  assert.equal(stateChecksPass, true, `${mode} trial ${trial} violated its state control`);
  const maxActive = mode.startsWith("fleet")
    ? null
    : Math.max(...runners.map((runner) => runner.maxActive));
  if (mode.startsWith("swarm")) assert.equal(maxActive, 3);
  if (mode.startsWith("solo")) assert.equal(maxActive, 1);
  const bestScore = log.points().at(-1)?.bestScore ?? Number.POSITIVE_INFINITY;

  return {
    trial,
    mode,
    success: bestScore <= TARGET_SCORE,
    bestScore,
    workerLegs,
    evaluationCost,
    finalDistance: log.finalNormalizedDistance(EVALUATION_BUDGET),
    normalizedAuc: log.normalizedAuc(EVALUATION_BUDGET),
    costToHalf: log.costToNormalizedDistance(0.5),
    costToTenth: log.costToNormalizedDistance(0.1),
    costToTarget: log.costToNormalizedDistance(0),
    maxActive,
    stateChecksPass,
    stopReasons: summaries.map((summary) => summary.stopReason ?? "unknown"),
    runDirectories: summaries.map((summary) => summary.runDirectory),
    scores: [...log.scores],
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function aggregate(results: ModeResult[]): Aggregate {
  const successes = results.filter((result) => result.success);
  return {
    trials: results.length,
    successes: successes.length,
    successRate: successes.length / results.length,
    medianBestScore: median(results.map((result) => result.bestScore)) ?? Number.POSITIVE_INFINITY,
    medianFinalDistance: median(results.map((result) => result.finalDistance)) ?? Number.POSITIVE_INFINITY,
    medianNormalizedAuc: median(results.map((result) => result.normalizedAuc)) ?? Number.POSITIVE_INFINITY,
    medianEvaluationCostSuccessful: median(successes.map((result) => result.evaluationCost)),
    medianCostToHalf: median(results.flatMap((result) => result.costToHalf === null ? [] : [result.costToHalf])),
    medianCostToTenth: median(results.flatMap((result) => result.costToTenth === null ? [] : [result.costToTenth])),
    medianCostToTarget: median(results.flatMap((result) => result.costToTarget === null ? [] : [result.costToTarget])),
    halfReach: results.filter((result) => result.costToHalf !== null).length,
    tenthReach: results.filter((result) => result.costToTenth !== null).length,
  };
}

function isBetter(left: Aggregate, right: Aggregate): boolean {
  if (Math.abs(left.medianFinalDistance - right.medianFinalDistance) > 1e-12) {
    return left.medianFinalDistance < right.medianFinalDistance;
  }
  if (Math.abs(left.medianNormalizedAuc - right.medianNormalizedAuc) > 1e-12) {
    return left.medianNormalizedAuc < right.medianNormalizedAuc;
  }
  return (left.medianCostToTarget ?? Number.POSITIVE_INFINITY)
    < (right.medianCostToTarget ?? Number.POSITIVE_INFINITY);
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
  const finalDeltas = pairs.map((pair) => pair.left.finalDistance - pair.right.finalDistance);
  const aucDeltas = pairs.map((pair) => pair.left.normalizedAuc - pair.right.normalizedAuc);
  const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;
  const rate = (values: number[], predicate: (value: number) => boolean) =>
    values.filter(predicate).length / values.length;
  const rates = (values: number[]) => ({
    win: rate(values, (value) => value < -1e-12),
    loss: rate(values, (value) => value > 1e-12),
    tie: rate(values, (value) => Math.abs(value) <= 1e-12),
  });
  const finalRates = rates(finalDeltas);
  const aucRates = rates(aucDeltas);
  return {
    name,
    left,
    right,
    medianDeltaFinalDistance: median(finalDeltas) ?? Number.POSITIVE_INFINITY,
    meanDeltaFinalDistance: mean(finalDeltas),
    medianDeltaAuc: median(aucDeltas) ?? Number.POSITIVE_INFINITY,
    meanDeltaAuc: mean(aucDeltas),
    finalWinRate: finalRates.win,
    finalLossRate: finalRates.loss,
    finalTieRate: finalRates.tie,
    aucWinRate: aucRates.win,
    aucLossRate: aucRates.loss,
    aucTieRate: aucRates.tie,
    leftBetter: isBetter(aggregates[left], aggregates[right]),
  };
}

function report(
  aggregates: Record<Mode, Aggregate>,
  comparisons: Comparison[],
  overall: string,
  consistency: string,
  rawPath: string,
): string {
  const modeRows = MODES.map((mode) => {
    const value = aggregates[mode];
    return `| ${mode} | ${value.medianFinalDistance.toFixed(4)} | ${value.medianNormalizedAuc.toFixed(4)} | ${value.successes}/${value.trials} | ${value.medianEvaluationCostSuccessful?.toFixed(1) ?? "n/a"} | ${value.medianCostToTarget?.toFixed(1) ?? "n/a"} | ${value.medianBestScore.toFixed(4)} |`;
  }).join("\n");
  const wlt = (win: number, loss: number, tie: number) =>
    `${(win * 100).toFixed(1)}/${(loss * 100).toFixed(1)}/${(tie * 100).toFixed(1)}%`;
  const comparisonRows = comparisons.map((comparison) =>
    `| ${comparison.name} | ${comparison.medianDeltaFinalDistance.toFixed(4)} | ${comparison.meanDeltaFinalDistance.toFixed(4)} | ${wlt(comparison.finalWinRate, comparison.finalLossRate, comparison.finalTieRate)} | ${comparison.meanDeltaAuc.toFixed(4)} | ${wlt(comparison.aucWinRate, comparison.aucLossRate, comparison.aucTieRate)} | ${comparison.leftBetter ? "favors left" : "does not favor left"} |`,
  ).join("\n");
  return `# Experiment 2 — distance-to-goal results

## Overall relay assessment

**${overall}**. Comparisons are reported separately; negative deltas favor the left mode. ${consistency}

| Mode | Median final normalized distance | Median normalized AUC | Target success | Median total cost (successful) | Median cost to target | Median best score |
|---|---:|---:|---:|---:|---:|---:|
${modeRows}

| Comparison | Median Δ final | Mean Δ final | Final W/L/T | Mean Δ AUC | AUC W/L/T | Decision |
|---|---:|---:|---:|---:|---:|---|
${comparisonRows}

## Reading the result

- Relay without sharing: **${comparisons[0].leftBetter ? "favored" : "not favored"}** (${comparisons[0].left} vs. ${comparisons[0].right}).
- Relay with sharing: **${comparisons[1].leftBetter ? "favored" : "not favored"}** (${comparisons[1].left} vs. ${comparisons[1].right}).
- Sharing with relays: **${comparisons[2].leftBetter ? "favored" : "not favored"}** (${comparisons[2].left} vs. ${comparisons[2].right}).
- Solo relay effect: **${comparisons[3].leftBetter ? "favored" : "not favored"}** (${comparisons[3].left} vs. ${comparisons[3].right}).
- Final distance is primary; AUC and threshold costs are secondary. AUC carries the final distance forward after early stops, without adding evaluations to the raw cost log.
- Deterministic leg-id delays stabilize completion order; wall-clock speed was not measured.
- These are synthetic workers on one landscape. This validates the controls and metrics, not LLM reasoning quality or a universal scaling law.

Raw trials: \`${rawPath}\`.

Reproduce with \`node examples/progress-experiment.ts\`.
`;
}

await fs.rm(experimentRoot, { recursive: true, force: true });
await fs.mkdir(experimentRoot, { recursive: true });
const results: ModeResult[] = [];

for (let trial = 1; trial <= TRIALS; trial += 1) {
  const root = path.join(experimentRoot, "trials", `trial-${String(trial).padStart(2, "0")}`);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "position.json"), `${JSON.stringify(INITIAL_POSITION)}\n`);

  for (const mode of MODES) {
    const log = new EvaluationLog(INITIAL_SCORE, TARGET_SCORE, true);
    const result = mode.startsWith("fleet")
      ? await runIndependent(trial, mode, source, root, log)
      : await runSingle(trial, mode, source, root, log);
    results.push(result);
  }
  console.error(`completed trial ${trial}/${TRIALS}`);
}

const aggregates = Object.fromEntries(MODES.map((mode) => [
  mode,
  aggregate(results.filter((result) => result.mode === mode)),
])) as Record<Mode, Aggregate>;
const comparisons = [
  compare("relay without sharing", "fleet-relay", "fleet-continuous", results, aggregates),
  compare("relay with sharing", "swarm-relay", "swarm-continuous", results, aggregates),
  compare("sharing with relays", "swarm-relay", "fleet-relay", results, aggregates),
  compare("solo relay effect", "solo-relay", "solo-continuous", results, aggregates),
];
const relayVotes = comparisons.slice(0, 2).map((comparison) => comparison.leftBetter);
const overall = relayVotes.every(Boolean)
  ? "Relays helped in both three-worker comparisons"
  : relayVotes.every((vote) => !vote)
    ? "Relays did not help in either three-worker comparison"
    : "Mixed relay effects across the three-worker comparisons";
const consistency = comparisons.slice(0, 2).some((comparison) =>
  comparison.finalLossRate > 0 || comparison.aucLossRate > 0,
)
  ? "Some paired trials favored the control, so the relay effect was not uniform."
  : "No paired trial favored the control in the two relay comparisons.";
const rawPath = path.join(experimentRoot, "results.json");
const criteriaDocument = await fs.readFile(path.join(projectRoot, "PROGRESS_EXPERIMENT.md"));
const payload = {
  criteria: {
    trials: TRIALS,
    evaluationBudget: EVALUATION_BUDGET,
    targetScore: TARGET_SCORE,
    initialScore: INITIAL_SCORE,
    documentSha256: createHash("sha256").update(criteriaDocument).digest("hex"),
  },
  aggregates,
  comparisons,
  overall,
  consistency,
  results,
};
await fs.writeFile(rawPath, `${JSON.stringify(payload, null, 2)}\n`);
const reportPath = path.join(projectRoot, "PROGRESS_RESULTS.md");
await fs.writeFile(reportPath, report(aggregates, comparisons, overall, consistency, rawPath));

console.log(JSON.stringify({
  aggregates,
  comparisons,
  overall,
  consistency,
  report: reportPath,
  rawResults: rawPath,
}, null, 2));
