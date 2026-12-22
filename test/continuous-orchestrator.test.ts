import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parseRelayConfig } from "../src/config.ts";
import { DeterministicReviewer } from "../src/reviewer.ts";
import { SwarmOrchestrator, type SwarmOptions } from "../src/swarm-orchestrator.ts";
import type {
  Evaluation,
  Evaluator,
  LegRequest,
  LegResult,
  LegRunner,
  LegSessionInfo,
  RelayConfig,
} from "../src/types.ts";
import { unusedSampler } from "./fakes.ts";
import { tempDir, validConfig } from "./helpers.ts";

class ValueEvaluator implements Evaluator {
  async evaluate(workspace: string): Promise<Evaluation> {
    return {
      score: Number(await fs.readFile(path.join(workspace, "value.txt"), "utf8")),
      stdout: "",
      stderr: "",
      durationMs: 0,
    };
  }
}

interface ObservedRequest {
  request: LegRequest;
  policyAtStart: boolean;
  valueAtStart: number;
}

class StateRunner implements LegRunner {
  readonly observed: ObservedRequest[] = [];
  private readonly calls = new Map<string, number>();
  private readonly behavior: (workerId: string, call: number) => { value: (current: number) => number; delay: number };

  constructor(behavior: (workerId: string, call: number) => { value: (current: number) => number; delay: number }) {
    this.behavior = behavior;
  }

  async run(request: LegRequest): Promise<LegResult> {
    const workerId = request.workerId ?? "solo";
    const call = (this.calls.get(workerId) ?? 0) + 1;
    this.calls.set(workerId, call);
    const behavior = this.behavior(workerId, call);
    await new Promise((resolve) => setTimeout(resolve, behavior.delay));
    const valuePath = path.join(request.workspace, "value.txt");
    const valueAtStart = Number(await fs.readFile(valuePath, "utf8"));
    this.observed.push({
      request,
      valueAtStart,
      policyAtStart: await exists(path.join(request.workspace, "policy.json")),
    });

    const sessionKey = request.sessionKey ?? request.legId;
    const session: LegSessionInfo = {
      sessionId: sessionKey,
      sessionFile: path.join(request.sessionDirectory, `${sessionKey}.jsonl`),
    };
    await fs.writeFile(session.sessionFile, `${JSON.stringify({ type: "session", id: sessionKey, call })}\n`, {
      flag: request.preservedWorkspace ? "a" : "w",
    });
    await request.onSessionReady?.(session);
    await fs.writeFile(valuePath, `${behavior.value(valueAtStart)}\n`);
    await fs.writeFile(path.join(request.workspace, "policy.json"), JSON.stringify({ call }));
    return { status: "completed", session, output: "done" };
  }
}

async function setup(t: test.TestContext, runner: LegRunner, workers: number, legs: number, options: SwarmOptions) {
  const root = await tempDir(t);
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "value.txt"), "10\n");
  const config = parseRelayConfig({
    ...validConfig(root),
    maxParallelLegs: workers,
    maxTotalLegs: legs,
    targetScore: -1000,
  }, root);
  const orchestrator = new SwarmOrchestrator(config, {
    legRunner: runner,
    evaluator: new ValueEvaluator(),
    reviewer: new DeterministicReviewer(),
    recorder: { legStarted: async () => {}, legFinished: async () => {} },
    sampler: unusedSampler,
  }, options);
  return orchestrator;
}

test("continuous workers preserve policy, workspace, and session state", async (t) => {
  const runner = new StateRunner((_worker, call) => ({
    value: (current) => call === 2 ? current : current - 1,
    delay: 1,
  }));
  const orchestrator = await setup(t, runner, 1, 3, { continuous: true, shareBest: false });
  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed", summary.stopReason);
  assert.deepEqual(runner.observed.map((item) => item.policyAtStart), [false, true, true]);
  assert.deepEqual(runner.observed.map((item) => item.request.preservedWorkspace), [false, true, true]);
  assert.deepEqual(runner.observed.map((item) => item.valueAtStart), [10, 9, 9]);
  assert.equal(new Set(runner.observed.map((item) => item.request.workspace)).size, 1);
  assert.deepEqual(runner.observed.map((item) => item.request.sessionKey), ["worker-1", "worker-1", "worker-1"]);
});

test("relay workers receive clean workspaces and fresh sessions", async (t) => {
  const runner = new StateRunner((_worker, call) => ({
    value: (current) => call === 2 ? current : current - 1,
    delay: 1,
  }));
  const orchestrator = await setup(t, runner, 1, 3, {});
  await orchestrator.run();
  assert.deepEqual(runner.observed.map((item) => item.policyAtStart), [false, false, false]);
  assert.deepEqual(runner.observed.map((item) => item.request.preservedWorkspace), [false, false, false]);
  assert.equal(new Set(runner.observed.map((item) => item.request.workspace)).size, 3);
  assert.ok(runner.observed.every((item) => item.request.sessionKey === undefined));
});

test("shared continuous workers overlay artifacts without deleting policy", async (t) => {
  const runner = new StateRunner((worker, call) => ({
    value: (current) => worker === "worker-2" && call === 1 ? 5 : current,
    delay: worker === "worker-2" ? (call === 1 ? 5 : 100) : 30,
  }));
  const orchestrator = await setup(t, runner, 2, 4, { continuous: true, shareBest: true });
  const summary = await orchestrator.run();
  assert.equal(summary.status, "completed", summary.stopReason);
  const workerOne = runner.observed.filter((item) => item.request.workerId === "worker-1");
  assert.equal(workerOne.length, 2);
  assert.equal(workerOne[1].valueAtStart, 5);
  assert.equal(workerOne[1].policyAtStart, true);
  assert.equal(workerOne[1].request.preservedWorkspace, true);
  assert.equal(workerOne[0].request.workspace, workerOne[1].request.workspace);
  assert.equal(workerOne[0].request.sessionKey, workerOne[1].request.sessionKey);
});

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
