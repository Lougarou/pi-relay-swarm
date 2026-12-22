import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  scorePosition,
  SearchLegRunner,
  TARGET_SCORE,
} from "../examples/search-landscape.ts";
import type { LegRequest } from "../src/types.ts";
import { tempDir } from "./helpers.ts";

test("landscape matches the preregistered basins and target", () => {
  assert.ok(Math.abs(scorePosition({ x: 0, y: 0 }) - 2.4) < 1e-9);
  assert.ok(Math.abs(scorePosition({ x: 2, y: 2 }) - 2.15) < 1e-9);
  assert.ok(Math.abs(scorePosition({ x: 8, y: 8 }) - 0.18) < 1e-9);
  assert.ok(scorePosition({ x: 8, y: 8 }) <= TARGET_SCORE);
});

test("search workers are deterministic for a fixed seed", async (t) => {
  const root = await tempDir(t);
  const run = async (name: string) => {
    const workspace = path.join(root, name);
    const sessions = path.join(root, `${name}-sessions`);
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(sessions, { recursive: true });
    await fs.writeFile(path.join(workspace, "position.json"), '{"x":0,"y":0}\n');
    const request: LegRequest = {
      runId: "run-1",
      legId: "run-2",
      workerId: "worker-1",
      candidate: { id: "initial", artifactHash: "abc", createdAt: "now", files: [] },
      workspace,
      sessionDirectory: sessions,
      prompt: "search",
      timeoutMs: 1000,
      environment: {},
    };
    const runner = new SearchLegRunner(() => 12345, 0);
    const result = await runner.run(request);
    return {
      result,
      position: await fs.readFile(path.join(workspace, "position.json"), "utf8"),
      cleanHandoff: runner.cleanHandoff,
    };
  };

  const first = await run("first");
  const second = await run("second");
  assert.equal(first.position, second.position);
  assert.equal(first.result.output, second.result.output);
  assert.deepEqual(first.cleanHandoff, [true]);
});
