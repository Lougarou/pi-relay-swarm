import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRelayConfig } from "../src/config.ts";
import { RelayOrchestrator, type OrchestratorDependencies } from "../src/orchestrator.ts";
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
  LandscapeEvaluator,
  SearchLegRunner,
  TARGET_SCORE,
} from "./search-landscape.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const experimentRoot = path.join(projectRoot, ".relay", "experiments", "search-swarm-3");
const TRIALS = 24;
const LEG_BUDGET = 12;

type Mode = "solo" | "swarm" | "fleet";

interface TrialResult {
  trial: number;
  mode: Mode;
  success: boolean;
  bestScore: number;
  workerLegs: number;
  evaluationCost: number;
  maxActive: number | null;
  cleanHandoff: boolean;
  stopReasons: string[];
  runDirectories: string[];
}

interface Aggregate {
  trials: number;
  successes: number;
  successRate: number;
  medianBestScore: number;
  medianCostSuccessful: number | null;
  medianWorkerLegs: number;
}

class CountingEvaluator implements Evaluator {
  count = 0;
  private readonly inner = new LandscapeEvaluator();

  async evaluate(workspace: string, signal?: AbortSignal): Promise<Evaluation> {
    this.count += 1;
    return this.inner.evaluate(workspace, signal);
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
  const worker = Number(workerId.split("-").at(-1) ?? 1);
  return workerSeed(trial, worker);
}

function makeConfig(
  sourceWorkspace: string,
  runDirectory: string,
  maxParallelLegs: number,
  maxTotalLegs: number,
): RelayConfig {
  return parseRelayConfig({
    objective: "Find a position with score <= 0.25 on the preregistered rugged grid",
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
    maxParallelLegs,
    maxTotalLegs,
    legTimeoutMs: 5000,
    resourceMode: "manual",
    reviewer: "deterministic",
    recorder: "null",
  }, path.dirname(sourceWorkspace));
}

function dependencies(
  config: RelayConfig,
  runner: SearchLegRunner,
  evaluator: CountingEvaluator,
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

function resultFromSummary(
  trial: number,
  mode: Mode,
  summary: RelayRunSummary,
  runner: SearchLegRunner,
  evaluator: CountingEvaluator,
): TrialResult {
  assert.equal(summary.status, "completed", `${mode} trial ${trial}: ${summary.stopReason}`);
  const bestScore = summary.bestScore ?? Number.POSITIVE_INFINITY;
  const cleanHandoff = runner.cleanHandoff.length === summary.legs
    && runner.cleanHandoff.every(Boolean);
  assert.equal(cleanHandoff, true, `${mode} trial ${trial} leaked a worker policy file`);
  return {
    trial,
    mode,
    success: bestScore <= TARGET_SCORE,
    bestScore,
    workerLegs: summary.legs,
    evaluationCost: evaluator.count,
    maxActive: runner.maxActive,
    cleanHandoff,
    stopReasons: [summary.stopReason ?? "unknown"],
    runDirectories: [summary.runDirectory],
  };
}

async function runSolo(trial: number, source: string, root: string): Promise<TrialResult> {
  const config = makeConfig(source, path.join(root, "solo"), 1, LEG_BUDGET);
  const runner = new SearchLegRunner(() => workerSeed(trial, 1));
  const evaluator = new CountingEvaluator();
  const orchestrator = new RelayOrchestrator(config,
    dependencies(config, runner, evaluator, sequentialIds(`solo-${trial}`)),
  );
  return resultFromSummary(trial, "solo", await orchestrator.run(), runner, evaluator);
}

async function runSwarm(trial: number, source: string, root: string): Promise<TrialResult> {
  const config = makeConfig(source, path.join(root, "swarm"), 3, LEG_BUDGET);
  const runner = new SearchLegRunner((workerId) => seedForWorker(trial, workerId));
  const evaluator = new CountingEvaluator();
  const orchestrator = new SwarmOrchestrator(config,
    dependencies(config, runner, evaluator, sequentialIds(`swarm-${trial}`)),
  );
  const result = resultFromSummary(trial, "swarm", await orchestrator.run(), runner, evaluator);
  assert.equal(result.maxActive, 3, `swarm trial ${trial} did not reach three active workers`);
  return result;
}

async function runFleet(trial: number, source: string, root: string): Promise<TrialResult> {
  const runs = await Promise.all([1, 2, 3].map(async (worker) => {
    const config = makeConfig(source, path.join(root, "fleet", `chain-${worker}`), 1, 4);
    const runner = new SearchLegRunner(() => workerSeed(trial, worker));
    const evaluator = new CountingEvaluator();
    const orchestrator = new RelayOrchestrator(config,
      dependencies(config, runner, evaluator, sequentialIds(`fleet-${trial}-${worker}`)),
    );
    const summary = await orchestrator.run();
    assert.equal(summary.status, "completed", `fleet trial ${trial}: ${summary.stopReason}`);
    return { summary, runner, evaluator };
  }));

  const workerLegs = runs.reduce((total, run) => total + run.summary.legs, 0);
  const cleanHandoff = runs.every((run) =>
    run.runner.cleanHandoff.length === run.summary.legs
    && run.runner.cleanHandoff.every(Boolean),
  );
  assert.equal(cleanHandoff, true, `fleet trial ${trial} leaked a worker policy file`);
  const bestScore = Math.min(...runs.map((run) => run.summary.bestScore ?? Number.POSITIVE_INFINITY));
  return {
    trial,
    mode: "fleet",
    success: bestScore <= TARGET_SCORE,
    bestScore,
    workerLegs,
    evaluationCost: runs.reduce((total, run) => total + run.evaluator.count, 0),
    maxActive: null,
    cleanHandoff,
    stopReasons: runs.map((run) => run.summary.stopReason ?? "unknown"),
    runDirectories: runs.map((run) => run.summary.runDirectory),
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

function aggregate(results: TrialResult[]): Aggregate {
  const successes = results.filter((result) => result.success);
  return {
    trials: results.length,
    successes: successes.length,
    successRate: successes.length / results.length,
    medianBestScore: median(results.map((result) => result.bestScore)) ?? Number.POSITIVE_INFINITY,
    medianCostSuccessful: median(successes.map((result) => result.evaluationCost)),
    medianWorkerLegs: median(results.map((result) => result.workerLegs)) ?? 0,
  };
}

function isBetter(candidate: Aggregate, baseline: Aggregate): boolean {
  if (candidate.successRate !== baseline.successRate) {
    return candidate.successRate > baseline.successRate;
  }
  return (candidate.medianCostSuccessful ?? Number.POSITIVE_INFINITY)
    < (baseline.medianCostSuccessful ?? Number.POSITIVE_INFINITY);
}

function markdown(
  aggregates: Record<Mode, Aggregate>,
  workedWell: boolean,
  sharing: string,
  resultsPath: string,
): string {
  const rows = (["solo", "swarm", "fleet"] as Mode[]).map((mode) => {
    const value = aggregates[mode];
    return `| ${mode} | ${value.successes}/${value.trials} (${(value.successRate * 100).toFixed(1)}%) | ${value.medianBestScore.toFixed(4)} | ${value.medianCostSuccessful?.toFixed(1) ?? "n/a"} | ${value.medianWorkerLegs.toFixed(1)} |`;
  }).join("\n");
  return `# Three-worker rugged-search results

## Verdict

The shared three-worker swarm **${workedWell ? "worked well" : "did not work well"}** under the preregistered criteria in \`EXPERIMENT.md\`.

Checkpoint sharing **${sharing}** relative to the independent fleet under the same comparison rule.

| Mode | Target success | Median best score | Median evaluation cost (successful trials) | Median worker legs |
|---|---:|---:|---:|---:|
${rows}

## Interpretation

- The primary comparison is target-success rate at the same total worker-leg budget.
- Cost includes baseline evaluations and any active legs that finish after a target is found.
- The fleet comparison isolates the effect of sharing checkpoints from simply running three chains.
- Worker completion order was stabilized with deterministic leg-id delays; wall-clock speedup was not measured.
- **Limitation:** solo reached the target in a median of one worker leg, so this run does not exercise multi-relay lock-in or long-horizon scaling.
- These are deterministic synthetic workers on one rugged landscape. This is evidence about this orchestration strategy on this problem, not evidence about LLM reasoning or a universal swarm scaling law.

Raw trial data: \`${resultsPath}\`.

Reproduce with \`node examples/search-swarm-experiment.ts\`.
`;
}

await fs.rm(experimentRoot, { recursive: true, force: true });
await fs.mkdir(experimentRoot, { recursive: true });
const results: TrialResult[] = [];

for (let trial = 1; trial <= TRIALS; trial += 1) {
  const root = path.join(experimentRoot, "trials", `trial-${String(trial).padStart(2, "0")}`);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "position.json"), `${JSON.stringify({ x: 0, y: 0 })}\n`);

  results.push(await runSolo(trial, source, root));
  results.push(await runSwarm(trial, source, root));
  results.push(await runFleet(trial, source, root));
  console.error(`completed trial ${trial}/${TRIALS}`);
}

const aggregates = {
  solo: aggregate(results.filter((result) => result.mode === "solo")),
  swarm: aggregate(results.filter((result) => result.mode === "swarm")),
  fleet: aggregate(results.filter((result) => result.mode === "fleet")),
};
const workedWell = isBetter(aggregates.swarm, aggregates.solo);
const sharing = isBetter(aggregates.swarm, aggregates.fleet)
  ? "helped"
  : isBetter(aggregates.fleet, aggregates.swarm)
    ? "hurt"
    : "had a neutral or mixed effect";
const resultsPath = path.join(experimentRoot, "results.json");
const experimentDocument = await fs.readFile(path.join(projectRoot, "EXPERIMENT.md"));
const payload = {
  criteria: {
    trials: TRIALS,
    legBudget: LEG_BUDGET,
    targetScore: TARGET_SCORE,
    experimentDocumentSha256: createHash("sha256").update(experimentDocument).digest("hex"),
  },
  aggregates,
  verdict: {
    workedWell,
    sharing,
  },
  results,
};
await fs.writeFile(resultsPath, `${JSON.stringify(payload, null, 2)}\n`);
const reportPath = path.join(projectRoot, "EXPERIMENT_RESULTS.md");
await fs.writeFile(reportPath, markdown(aggregates, workedWell, sharing, resultsPath));

console.log(JSON.stringify({
  aggregates,
  verdict: { workedWell, sharing },
  report: reportPath,
  rawResults: resultsPath,
}, null, 2));
