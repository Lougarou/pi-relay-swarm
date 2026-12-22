import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseRelayConfig } from "../src/config.ts";
import { CommandEvaluator } from "../src/evaluator.ts";
import { ManifestStore } from "../src/manifest.ts";
import { RelayOrchestrator } from "../src/orchestrator.ts";
import { MemoryRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import type { LegRequest, LegResult, LegRunner, LegSessionInfo } from "../src/types.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const demoRoot = path.join(projectRoot, ".relay", "demo");

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

class DemoLegRunner implements LegRunner {
  private readonly values: number[];
  readonly cleanHandoff: boolean[] = [];
  readonly environmentKeys: string[][] = [];

  constructor(values: number[]) {
    this.values = [...values];
  }

  async run(request: LegRequest): Promise<LegResult> {
    this.cleanHandoff.push(!await exists(path.join(request.workspace, "tuning.js")));
    this.environmentKeys.push(Object.keys(request.environment));
    const session: LegSessionInfo = {
      sessionId: request.legId,
      sessionFile: path.join(request.sessionDirectory, `${request.legId}.jsonl`),
    };
    await fs.writeFile(session.sessionFile, `${JSON.stringify({
      type: "session",
      version: 3,
      id: request.legId,
      cwd: request.workspace,
    })}\n`);
    await request.onSessionReady?.(session);

    const valuePath = path.join(request.workspace, "value.txt");
    const current = Number(await fs.readFile(valuePath, "utf8"));
    const next = this.values.shift() ?? current;
    await fs.writeFile(valuePath, `${next}\n`);
    await fs.writeFile(path.join(request.workspace, "tuning.js"), "// must not cross the relay\n");
    return { status: "completed", session, output: `score ${next}` };
  }
}

await fs.rm(demoRoot, { recursive: true, force: true });
const source = path.join(demoRoot, "source");
const runs = path.join(demoRoot, "runs");
await fs.mkdir(source, { recursive: true });
await fs.writeFile(path.join(source, "value.txt"), "10\n");
await fs.writeFile(path.join(source, "tuning.js"), "// source-only tooling\n");
const evaluatorScript = path.join(demoRoot, "score.mjs");
await fs.writeFile(evaluatorScript, `
  import fs from "node:fs";
  console.log(JSON.stringify({ score: Number(fs.readFileSync("value.txt", "utf8")) }));
`);

const config = parseRelayConfig({
  objective: "Minimize value.txt using only clean artifact handoffs",
  sourceWorkspace: source,
  runDirectory: runs,
  artifactPaths: ["value.txt"],
  evaluator: {
    command: process.execPath,
    args: [evaluatorScript],
    timeoutMs: 2_000,
    lowerIsBetter: true,
  },
  targetScore: 4,
  maxParallelLegs: 1,
  maxTotalLegs: 5,
  legTimeoutMs: 2_000,
  resourceMode: "manual",
  reviewer: "deterministic",
  recorder: "null",
  pi: { cliPath: "pi", tools: [], extensionPaths: [], maxTurns: 1 },
}, demoRoot);

const runner = new DemoLegRunner([7, 7, 4]);
const recorder = new MemoryRecorder();
const previousKcap = process.env.KCAP_TOKEN;
process.env.KCAP_TOKEN = "demo-secret-that-must-not-leak";
try {
  const orchestrator = new RelayOrchestrator(config, {
    legRunner: runner,
    evaluator: new CommandEvaluator(config.evaluator),
    reviewer: new DeterministicReviewer(),
    recorder,
    sampler: { sample: async () => { throw new Error("manual mode sampled resources"); } },
  });
  const summary = await orchestrator.run();
  const manifest = await new ManifestStore(summary.runDirectory).read();
  const leakedKcapVariables = runner.environmentKeys.flat().filter((key) => /^KCAP_/i.test(key));

  assert.equal(summary.status, "completed");
  assert.equal(summary.stopReason, "target-reached");
  assert.equal(summary.legs, 3);
  assert.equal(summary.bestScore, 4);
  assert.deepEqual(runner.cleanHandoff, [true, true, true]);
  assert.deepEqual(leakedKcapVariables, []);
  assert.equal(recorder.started.length, 3);
  assert.equal(recorder.finished.length, 3);
  assert.equal(manifest.initialCandidate?.score, 10);
  assert.deepEqual(manifest.legs.map((leg) => leg.scoreAfter), [7, 7, 4]);

  console.log(JSON.stringify({
    status: summary.status,
    stopReason: summary.stopReason,
    initialScore: manifest.initialCandidate?.score,
    scoreHistory: manifest.legs.map((leg) => leg.scoreAfter),
    bestScore: summary.bestScore,
    legs: summary.legs,
    cleanHandoff: runner.cleanHandoff.every(Boolean),
    leakedKcapVariables,
    recorderEvents: recorder.started.length + recorder.finished.length,
    manifest: path.join(summary.runDirectory, "manifest.json"),
    runDirectory: summary.runDirectory,
  }, null, 2));
} finally {
  if (previousKcap === undefined) delete process.env.KCAP_TOKEN;
  else process.env.KCAP_TOKEN = previousKcap;
}
