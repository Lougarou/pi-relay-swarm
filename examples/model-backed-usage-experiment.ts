import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRelayConfig } from "../src/config.ts";
import { CommandEvaluator } from "../src/evaluator.ts";
import { RelayOrchestrator, type OrchestratorDependencies } from "../src/orchestrator.ts";
import { PiJsonLegRunner } from "../src/pi-leg-runner.ts";
import { NullRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import { SwarmOrchestrator } from "../src/swarm-orchestrator.ts";
import type { RelayConfig, RelayRunSummary, Usage } from "../src/types.ts";
import { emptyUsage, sumUsage } from "../src/usage.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const legLimitsPath = path.join(projectRoot, "src", "leg-limits.ts");
const experimentRoot = path.join(projectRoot, ".relay", "experiments", "model-backed-usage");
const model = "openrouter/deepseek/deepseek-v4.1-flash-1214";
const trials = Number(process.argv[2] ?? 4);
const totalLegBudget = 3;
const maxTurnsPerLeg = 5;
const maxCostUsdPerLeg = 0.02;
const legTimeoutMs = 120_000;

if (!Number.isInteger(trials) || trials < 1) {
  throw new Error("Usage: node examples/model-backed-usage-experiment.ts [positive trial count]");
}

type Mode = "solo-relay" | "swarm-relay";

interface ModeResult {
  trial: number;
  mode: Mode;
  status: string;
  stopReason: string;
  bestScore: number | null;
  success: boolean;
  legs: number;
  usage: Usage;
  runDirectory: string;
}

function makeConfig(
  sourceWorkspace: string,
  runDirectory: string,
  workers: number,
): RelayConfig {
  return parseRelayConfig({
    objective: "Minimize score = (x - 7)^2 + (y - 5)^2 by editing solution.json with numeric x and y.",
    sourceWorkspace,
    runDirectory,
    artifactPaths: ["solution.json"],
    evaluator: {
      command: process.execPath,
      args: [path.join(experimentRoot, "evaluator.mjs")],
      timeoutMs: 10_000,
      lowerIsBetter: true,
    },
    targetScore: 0,
    maxParallelLegs: workers,
    maxTotalLegs: totalLegBudget,
    legTimeoutMs,
    resourceMode: "manual",
    reviewer: "deterministic",
    recorder: "null",
    pi: {
      cliPath: "pi",
      model,
      tools: ["read", "write", "edit", "bash"],
      extensionPaths: [],
      maxTurns: maxTurnsPerLeg,
      maxCostUsd: maxCostUsdPerLeg,
    },
  }, sourceWorkspace);
}

function dependencies(config: RelayConfig): OrchestratorDependencies {
  return {
    legRunner: new PiJsonLegRunner(config.pi, [legLimitsPath]),
    evaluator: new CommandEvaluator(config.evaluator, config.environmentAllowlist),
    reviewer: new DeterministicReviewer(),
    recorder: new NullRecorder(),
    sampler: {
      sample: async () => {
        throw new Error("manual mode sampled resources");
      },
    },
  };
}

function resultFromSummary(trial: number, mode: Mode, summary: RelayRunSummary): ModeResult {
  const usage = summary.usage ?? emptyUsage();
  return {
    trial,
    mode,
    status: summary.status,
    stopReason: summary.stopReason ?? "unknown",
    bestScore: summary.bestScore ?? null,
    success: summary.bestScore === 0,
    legs: summary.legs,
    usage,
    runDirectory: summary.runDirectory,
  };
}

async function runMode(
  trial: number,
  mode: Mode,
  sourceWorkspace: string,
  runRoot: string,
): Promise<ModeResult> {
  const workers = mode === "swarm-relay" ? 3 : 1;
  const config = makeConfig(sourceWorkspace, runRoot, workers);
  const runner = mode === "swarm-relay"
    ? new SwarmOrchestrator(config, dependencies(config), { continuous: false, shareBest: true })
    : new RelayOrchestrator(config, dependencies(config));
  return resultFromSummary(trial, mode, await runner.run());
}

function aggregate(results: ModeResult[]): Record<string, unknown> {
  const usage = sumUsage(results.map((result) => result.usage));
  const successes = results.filter((result) => result.success).length;
  return {
    trials: results.length,
    successes,
    successRate: results.length === 0 ? 0 : successes / results.length,
    totalLegs: results.reduce((total, result) => total + result.legs, 0),
    totalUsage: usage,
    meanUsagePerTrial: {
      input: usage.input / results.length,
      output: usage.output / results.length,
      cacheRead: usage.cacheRead / results.length,
      cacheWrite: usage.cacheWrite / results.length,
      totalTokens: usage.totalTokens / results.length,
      costUsd: usage.costUsd / results.length,
    },
  };
}

await fs.rm(experimentRoot, { recursive: true, force: true });
await fs.mkdir(experimentRoot, { recursive: true });
const evaluatorPath = path.join(experimentRoot, "evaluator.mjs");
await fs.writeFile(evaluatorPath, `import fs from "node:fs";\nconst { x, y } = JSON.parse(fs.readFileSync("solution.json", "utf8"));\nif (typeof x !== "number" || typeof y !== "number") throw new Error("solution.json needs numeric x and y");\nconsole.log(JSON.stringify({ score: (x - 7) ** 2 + (y - 5) ** 2 }));\n`);

const results: ModeResult[] = [];
const startedAt = new Date().toISOString();

for (let trial = 1; trial <= trials; trial += 1) {
  const trialRoot = path.join(experimentRoot, "trials", `trial-${trial}`);
  const sourceWorkspace = path.join(trialRoot, "source");
  await fs.mkdir(sourceWorkspace, { recursive: true });
  await fs.writeFile(path.join(sourceWorkspace, "solution.json"), `${JSON.stringify({ x: 0, y: 0 })}\n`);

  const order: Mode[] = trial % 2 === 1
    ? ["solo-relay", "swarm-relay"]
    : ["swarm-relay", "solo-relay"];
  for (const mode of order) {
    const result = await runMode(
      trial,
      mode,
      sourceWorkspace,
      path.join(trialRoot, "runs", mode),
    );
    results.push(result);
    console.error(`completed trial ${trial}/${trials}: ${mode} (${result.stopReason})`);
  }
}

const payload = {
  criteria: {
    model,
    trials,
    totalLegBudget,
    maxTurnsPerLeg,
    maxCostUsdPerLeg,
    legTimeoutMs,
    targetScore: 0,
    initialScore: 74,
    task: "Minimize (x - 7)^2 + (y - 5)^2 by editing solution.json",
    order: "alternating solo/swarm by trial",
    startedAt,
    finishedAt: new Date().toISOString(),
  },
  aggregates: {
    "solo-relay": aggregate(results.filter((result) => result.mode === "solo-relay")),
    "swarm-relay": aggregate(results.filter((result) => result.mode === "swarm-relay")),
  },
  results,
};
const resultsPath = path.join(experimentRoot, "results.json");
await fs.writeFile(resultsPath, `${JSON.stringify(payload, null, 2)}\n`);
console.log(JSON.stringify({ resultsPath, ...payload }, null, 2));
