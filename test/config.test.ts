import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { parseRelayConfig } from "../src/config.ts";
import { tempDir, validConfig } from "./helpers.ts";

test("config defaults to a serial, deterministic, unrecorded run", async (t) => {
  const root = await tempDir(t);
  const config = parseRelayConfig(validConfig(root), root);
  assert.equal(config.maxParallelLegs, 1);
  assert.equal(config.maxTotalLegs, 8);
  assert.equal(config.reviewer, "deterministic");
  assert.equal(config.recorder, "null");
  assert.equal(config.resourceMode, "manual");
  assert.equal(config.evaluator.lowerIsBetter, true);
});

test("config rejects overlapping workspace and run state", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.runDirectory = path.join(root, "source", "runs");
  assert.throws(() => parseRelayConfig(raw, root), /must not overlap/);
});

test("config rejects artifact traversal and kcap access", async (t) => {
  const root = await tempDir(t);
  const traversal = validConfig(root);
  traversal.artifactPaths = ["../secret"];
  assert.throws(() => parseRelayConfig(traversal, root), /escapes the workspace/);

  const environment = validConfig(root);
  environment.environmentAllowlist = ["KCAP_TOKEN"];
  assert.throws(() => parseRelayConfig(environment, root), /cannot be passed/);

  const extension = validConfig(root);
  extension.pi = { extensionPaths: ["./kcap.ts"] };
  assert.throws(() => parseRelayConfig(extension, root), /cannot be loaded/);
});

test("auto mode requires positive reserves and preserves the hard cap", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.resourceMode = "auto";
  raw.maxParallelLegs = 3;
  assert.throws(() => parseRelayConfig(raw, root), /positive CPU, memory, and disk/);

  raw.perLegReserve = { cpuCores: 1, memoryBytes: 1024, diskBytes: 2048 };
  const config = parseRelayConfig(raw, root);
  assert.equal(config.maxParallelLegs, 3);
  assert.equal(config.perLegReserve.diskBytes, 2048);
});

test("config rejects non-positive leg cost limits", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.pi = { maxCostUsd: 0 };
  assert.throws(() => parseRelayConfig(raw, root), /maxCostUsd must be positive/);
});
