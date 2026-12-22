import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseRelayConfig } from "../src/config.ts";
import { CommandEvaluator } from "../src/evaluator.ts";
import { ManifestStore } from "../src/manifest.ts";
import { RelayOrchestrator } from "../src/orchestrator.ts";
import { MemoryRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import type { RelayConfig, Usage } from "../src/types.ts";
import { FakeLegRunner, unusedSampler } from "./fakes.ts";
import { tempDir, validConfig } from "./helpers.ts";

async function setup(
  t: test.TestContext,
  values: number[],
  overrides: Record<string, unknown> = {},
  usage?: Usage,
) {
  const root = await tempDir(t);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "value.txt"), "10\n");
  await fs.writeFile(path.join(source, "tuning.js"), "source tooling\n");
  const script = path.join(root, "score.mjs");
  await fs.writeFile(script, `
    import fs from "node:fs";
    console.log(JSON.stringify({ score: Number(fs.readFileSync("value.txt", "utf8")) }));
  `);
  const raw = { ...validConfig(root), ...overrides };
  raw.evaluator = {
    command: process.execPath,
    args: [script],
    timeoutMs: 2_000,
    lowerIsBetter: true,
  };
  const config = parseRelayConfig(raw, root);
  const runner = new FakeLegRunner(values, usage);
  const recorder = new MemoryRecorder();
  const orchestrator = new RelayOrchestrator(config, {
    legRunner: runner,
    evaluator: new CommandEvaluator(config.evaluator),
    reviewer: new DeterministicReviewer(),
    recorder,
    sampler: unusedSampler,
  });
  return { config, runner, recorder, orchestrator };
}

test("serial relays improve verified scores without leaking worker files", async (t) => {
  const previousKcap = process.env.KCAP_TOKEN;
  process.env.KCAP_TOKEN = "must-not-reach-legs";
  t.after(() => {
    if (previousKcap === undefined) delete process.env.KCAP_TOKEN;
    else process.env.KCAP_TOKEN = previousKcap;
  });
  const { runner, recorder, orchestrator } = await setup(t, [7, 7, 4], {
    targetScore: 4,
    maxTotalLegs: 5,
  });

  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed");
  assert.equal(summary.stopReason, "target-reached");
  assert.equal(summary.legs, 3);
  assert.equal(summary.bestScore, 4);
  assert.deepEqual(runner.sawWorkerOnlyFile, [false, false, false]);
  assert.ok(runner.environmentKeys.every((keys) => !keys.some((key) => key.startsWith("KCAP_"))));
  assert.equal(recorder.started.length, 3);
  assert.equal(recorder.finished.length, 3);

  const manifest = await new ManifestStore(summary.runDirectory).read();
  assert.equal(manifest.status, "completed");
  assert.equal(manifest.bestCandidate?.score, 4);
  assert.deepEqual(manifest.legs.map((leg) => leg.scoreAfter), [7, 7, 4]);
});

test("the total-leg budget is a normal stopping condition", async (t) => {
  const { orchestrator } = await setup(t, [9, 8], {
    targetScore: 1,
    maxTotalLegs: 2,
  });
  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed");
  assert.equal(summary.stopReason, "max-total-legs");
  assert.equal(summary.legs, 2);
  assert.equal(summary.bestScore, 8);
});

test("a baseline at the target needs no worker legs", async (t) => {
  const { runner, orchestrator } = await setup(t, [], { targetScore: 10 });
  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed");
  assert.equal(summary.stopReason, "target-reached-before-legs");
  assert.equal(summary.legs, 0);
  assert.equal(runner.requests.length, 0);
});

test("run manifest records per-leg model usage and summary totals", async (t) => {
  const usage: Usage = {
    input: 100,
    output: 20,
    cacheRead: 10,
    cacheWrite: 5,
    totalTokens: 135,
    costUsd: 0.003,
  };
  const { orchestrator } = await setup(t, [9, 8], {
    targetScore: 1,
    maxTotalLegs: 2,
  }, usage);
  const summary = await orchestrator.run();
  assert.equal(summary.usage?.input, 200);
  assert.equal(summary.usage?.output, 40);
  assert.equal(summary.usage?.cacheRead, 20);
  assert.equal(summary.usage?.cacheWrite, 10);
  assert.equal(summary.usage?.totalTokens, 270);
  assert.ok(Math.abs((summary.usage?.costUsd ?? 0) - 0.006) < 1e-12);
  const manifest = await new ManifestStore(summary.runDirectory).read();
  assert.deepEqual(manifest.legs.map((leg) => leg.usage), [usage, usage]);
});

test("reviewer stops are persisted", async (t) => {
  const { config, runner, recorder } = await setup(t, [7], { maxTotalLegs: 4 });
  const orchestrator = new RelayOrchestrator(config, {
    legRunner: runner,
    evaluator: new CommandEvaluator(config.evaluator),
    reviewer: {
      review: async () => ({ action: "stop", stuck: false, reason: "draft stop", evidence: [] }),
    },
    recorder,
    sampler: unusedSampler,
  });
  const summary = await orchestrator.run();
  assert.equal(summary.stopReason, "reviewer-stop");
  assert.equal(summary.legs, 1);
  const manifest = await new ManifestStore(summary.runDirectory).read();
  assert.equal(manifest.legs[0].review?.reason, "draft stop");
});
