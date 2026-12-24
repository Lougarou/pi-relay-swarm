import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseRelayConfig } from "../src/config.ts";
import { ManifestStore } from "../src/manifest.ts";
import { MemoryRecorder } from "../src/recording/recorders.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import { SwarmOrchestrator } from "../src/swarm-orchestrator.ts";
import type {
  Evaluation,
  Evaluator,
  LegRequest,
  LegResult,
  LegRunner,
  LegSessionInfo,
  RelayConfig,
  Usage,
} from "../src/types.ts";
import { unusedSampler } from "./fakes.ts";
import { tempDir, validConfig } from "./helpers.ts";

class ValueEvaluator implements Evaluator {
  async evaluate(workspace: string): Promise<Evaluation> {
    const score = Number(await fs.readFile(path.join(workspace, "value.txt"), "utf8"));
    return { score, stdout: "", stderr: "", durationMs: 0 };
  }
}

interface Behavior {
  value: (current: number, call: number) => number;
  delayMs: (call: number) => number;
}

class ConcurrentRunner implements LegRunner {
  readonly requests: LegRequest[] = [];
  readonly cleanHandoff: boolean[] = [];
  active = 0;
  maxActive = 0;
  private readonly calls = new Map<string, number>();
  private readonly behavior: (workerId: string) => Behavior;
  private readonly usage: Usage | undefined;

  constructor(behavior: (workerId: string) => Behavior, usage?: Usage) {
    this.behavior = behavior;
    this.usage = usage;
  }

  async run(request: LegRequest): Promise<LegResult> {
    const workerId = request.workerId ?? "solo";
    const call = (this.calls.get(workerId) ?? 0) + 1;
    this.calls.set(workerId, call);
    this.requests.push(request);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      const behavior = this.behavior(workerId);
      await new Promise((resolve) => setTimeout(resolve, behavior.delayMs(call)));
      const workerFile = path.join(request.workspace, "tuning.js");
      this.cleanHandoff.push(await exists(workerFile) === false);
      const session: LegSessionInfo = {
        sessionId: request.legId,
        sessionFile: path.join(request.sessionDirectory, `${request.legId}.jsonl`),
      };
      await fs.writeFile(session.sessionFile, `${JSON.stringify({ type: "session", id: request.legId })}\n`);
      await request.onSessionReady?.(session);
      const valuePath = path.join(request.workspace, "value.txt");
      const current = Number(await fs.readFile(valuePath, "utf8"));
      await fs.writeFile(valuePath, `${behavior.value(current, call)}\n`);
      await fs.writeFile(workerFile, "worker only\n");
      return { status: "completed", session, output: "done", usage: this.usage };
    } finally {
      this.active -= 1;
    }
  }
}

async function setup(
  t: test.TestContext,
  runner: LegRunner,
  maxTotalLegs: number,
  overrides: Record<string, unknown> = {},
) {
  const root = await tempDir(t);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "value.txt"), "10\n");
  const raw = {
    ...validConfig(root),
    maxParallelLegs: 3,
    maxTotalLegs,
    targetScore: -1000,
    ...overrides,
  };
  const config = parseRelayConfig(raw, root);
  const recorder = new MemoryRecorder();
  const orchestrator = new SwarmOrchestrator(config, {
    legRunner: runner,
    evaluator: new ValueEvaluator(),
    reviewer: new DeterministicReviewer(),
    recorder,
    sampler: unusedSampler,
  });
  return { config, recorder, orchestrator };
}

test("three workers run concurrently under one global leg budget", async (t) => {
  const runner = new ConcurrentRunner(() => ({
    value: (current) => current - 1,
    delayMs: () => 20,
  }));
  const { recorder, orchestrator } = await setup(t, runner, 12);
  const summary = await orchestrator.run();

  assert.equal(summary.status, "completed", summary.stopReason);
  assert.equal(summary.stopReason, "max-total-legs");
  assert.equal(summary.legs, 12);
  assert.equal(summary.swarmSize, 3);
  assert.equal(runner.maxActive, 3);
  assert.ok(runner.cleanHandoff.every(Boolean));
  assert.equal(recorder.started.length, 12);
  assert.equal(recorder.finished.length, 12);
  const manifest = await new ManifestStore(summary.runDirectory).read();
  assert.equal(manifest.legs.length, 12);
  assert.deepEqual(Object.keys(manifest.workerCandidates ?? {}).sort(), ["worker-1", "worker-2", "worker-3"]);
});

test("swarm summary and manifest retain aggregate model usage", async (t) => {
  const usage: Usage = {
    input: 50,
    output: 10,
    cacheRead: 5,
    cacheWrite: 2,
    totalTokens: 67,
    costUsd: 0.002,
  };
  const runner = new ConcurrentRunner(() => ({
    value: (current) => current - 1,
    delayMs: () => 5,
  }), usage);
  const { orchestrator } = await setup(t, runner, 3);
  const summary = await orchestrator.run();
  assert.equal(summary.legs, 3);
  assert.equal(summary.usage?.input, 150);
  assert.equal(summary.usage?.totalTokens, 201);
  assert.ok(Math.abs((summary.usage?.costUsd ?? 0) - 0.006) < 1e-12);
  const manifest = await new ManifestStore(summary.runDirectory).read();
  assert.ok(manifest.legs.every((leg) => leg.usage?.totalTokens === 67));
});

test("a stalled worker relays from another worker's newer verified best", async (t) => {
  const runner = new ConcurrentRunner((workerId) => ({
    value: (current, call) => workerId === "worker-2" && call === 1 ? 5 : current,
    delayMs: (call) => workerId === "worker-2" ? (call === 1 ? 5 : 100) : workerId === "worker-3" ? 60 : 30,
  }));
  const { orchestrator } = await setup(t, runner, 5);
  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed", summary.stopReason);

  const workerTwoFirst = runner.requests.find((request) =>
    request.workerId === "worker-2" && request.candidate.score === 10,
  );
  const workerOneRequests = runner.requests.filter((request) => request.workerId === "worker-1");
  assert.ok(workerTwoFirst);
  assert.equal(workerOneRequests.length, 2);
  assert.equal(workerOneRequests[1].candidate.id, workerTwoFirst.legId);
  assert.equal(workerOneRequests[1].candidate.score, 5);
});

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

test("worker variants are appended to each worker's leg prompt", async (t) => {
  const runner = new ConcurrentRunner(() => ({
    value: (current) => current,
    delayMs: () => 5,
  }));
  const { orchestrator } = await setup(t, runner, 2, {
    maxParallelLegs: 2,
    workerVariants: [
      { name: "cold-cache", instructions: "Audit cold-cache population and reuse." },
      { name: "server-startup", instructions: "Audit kcap local start and restart latency." },
    ],
  });
  await orchestrator.run();
  const workerOne = runner.requests.find((request) => request.workerId === "worker-1");
  const workerTwo = runner.requests.find((request) => request.workerId === "worker-2");
  assert.ok(workerOne && workerTwo);
  assert.match(workerOne.prompt, /Worker variant: cold-cache/);
  assert.match(workerOne.prompt, /Audit cold-cache population/);
  assert.match(workerTwo.prompt, /Worker variant: server-startup/);
  assert.match(workerTwo.prompt, /Audit kcap local start/);
});

test("shareBestPolicy always pulls the global best before a worker's next leg", async (t) => {
  const runner = new ConcurrentRunner((workerId) => ({
    value: (current, call) => workerId === "worker-2" && call === 1 ? 5 : workerId === "worker-1" && call === 1 ? current - 2 : current,
    delayMs: (call) => workerId === "worker-2" ? (call === 1 ? 5 : 100) : workerId === "worker-1" ? (call === 1 ? 50 : 100) : 100,
  }));
  const { orchestrator } = await setup(t, runner, 4, {
    maxParallelLegs: 2,
    shareBestPolicy: "always",
  });
  await orchestrator.run();
  const workerTwoFirst = runner.requests.find((request) =>
    request.workerId === "worker-2" && request.candidate.score === 10,
  );
  const workerOneRequests = runner.requests.filter((request) => request.workerId === "worker-1");
  assert.ok(workerTwoFirst);
  assert.equal(workerOneRequests.length, 2);
  assert.equal(workerOneRequests[0].candidate.score, 10);
  assert.equal(workerOneRequests[1].candidate.id, workerTwoFirst.legId);
  assert.equal(workerOneRequests[1].candidate.score, 5);
});

test("shareBestPolicy always converges tied workers onto the shared best", async (t) => {
  const runner = new ConcurrentRunner((workerId) => ({
    value: (current, call) => workerId === "worker-2" && call === 1
      ? 5
      : workerId === "worker-1" && call === 1
        ? 5
        : current,
    delayMs: (call) => workerId === "worker-2"
      ? (call === 1 ? 5 : 100)
      : workerId === "worker-1"
        ? (call === 1 ? 50 : 100)
        : 100,
  }));
  const { orchestrator } = await setup(t, runner, 4, {
    maxParallelLegs: 2,
    shareBestPolicy: "always",
  });
  await orchestrator.run();
  const workerTwoFirst = runner.requests.find((request) =>
    request.workerId === "worker-2" && request.candidate.score === 10,
  );
  const workerOneRequests = runner.requests.filter((request) => request.workerId === "worker-1");
  assert.ok(workerTwoFirst);
  assert.equal(workerOneRequests.length, 2);
  assert.equal(workerOneRequests[0].candidate.score, 10);
  assert.equal(workerOneRequests[1].candidate.id, workerTwoFirst.legId);
  assert.equal(workerOneRequests[1].candidate.score, 5);
});
