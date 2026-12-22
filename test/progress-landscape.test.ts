import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  INITIAL_SCORE,
  ProgressSearchLegRunner,
  scorePosition,
  TARGET_SCORE,
} from "../examples/progress-landscape.ts";
import type { LegRequest } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

test("progress landscape matches its preregistered scores", () => {
  assert.ok(Math.abs(INITIAL_SCORE - 2.04) < 1e-9);
  assert.ok(Math.abs(scorePosition({ x: 3, y: 3 }) - 1.6) < 1e-9);
  assert.ok(Math.abs(scorePosition({ x: 14, y: 13 }) - 0.18) < 1e-9);
  assert.ok(scorePosition({ x: 14, y: 13 }) <= TARGET_SCORE);
});

test("continuous and relay workers have identical first-leg randomness", async (t) => {
  const root = await tempDir(t);
  const run = async (name: string, continuousWorker: boolean) => {
    const workspace = path.join(root, name);
    const sessions = path.join(root, `${name}-sessions`);
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(sessions, { recursive: true });
    await fs.writeFile(path.join(workspace, "position.json"), '{"x":0,"y":0}\n');
    const request: LegRequest = {
      runId: "run-1",
      legId: "run-2",
      workerId: "worker-1",
      workerLegNumber: 1,
      continuousWorker,
      preservedWorkspace: false,
      candidate: { id: "initial", artifactHash: "abc", createdAt: "now", files: [] },
      workspace,
      sessionDirectory: sessions,
      prompt: "search",
      timeoutMs: 1000,
      environment: {},
    };
    const runner = new ProgressSearchLegRunner(() => 42, 0);
    const result = await runner.run(request);
    return {
      output: result.output,
      position: await fs.readFile(path.join(workspace, "position.json"), "utf8"),
      stateChecksPass: runner.stateChecksPass,
    };
  };

  const continuous = await run("continuous", true);
  const relay = await run("relay", false);
  assert.equal(continuous.position, relay.position);
  assert.equal(continuous.output, relay.output);
  assert.equal(continuous.stateChecksPass, true);
  assert.equal(relay.stateChecksPass, true);
});

test("continuous workers retain policy and append to one session", async (t) => {
  const root = await tempDir(t);
  const workspace = path.join(root, "workspace");
  const sessions = path.join(root, "sessions");
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(sessions, { recursive: true });
  await fs.writeFile(path.join(workspace, "position.json"), '{"x":0,"y":0}\n');
  const runner = new ProgressSearchLegRunner(() => 42, 0);
  const request = (leg: number, preserved: boolean): LegRequest => ({
    runId: "run-1",
    legId: `run-${leg + 1}`,
    workerId: "worker-1",
    workerLegNumber: leg,
    continuousWorker: true,
    preservedWorkspace: preserved,
    sessionKey: "worker-1",
    candidate: { id: "initial", artifactHash: "abc", createdAt: "now", files: [] },
    workspace,
    sessionDirectory: sessions,
    prompt: "search",
    timeoutMs: 1000,
    environment: {},
  });

  await runner.run(request(1, false));
  await runner.run(request(2, true));
  const policy = JSON.parse(await fs.readFile(path.join(workspace, "policy.json"), "utf8"));
  const session = await fs.readFile(path.join(sessions, "worker-1.jsonl"), "utf8");
  assert.equal(policy.legCount, 2);
  assert.equal(session.trim().split("\n").length, 2);
  assert.equal(runner.stateChecksPass, true);
});
