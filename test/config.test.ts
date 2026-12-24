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

test("config parses evaluator repeats and worker specialization", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.evaluator = {
    ...(raw.evaluator as Record<string, unknown>),
    repeat: 3,
    aggregate: "median",
  };
  raw.workerVariants = [
    { name: "cold-cache", instructions: "Focus on cold-cache startup cost." },
    { name: "server-startup", instructions: "Focus on server readiness latency." },
  ];
  raw.shareBestPolicy = "always";
  const config = parseRelayConfig(raw, root);
  assert.equal(config.evaluator.repeat, 3);
  assert.equal(config.evaluator.aggregate, "median");
  assert.equal(config.workerVariants.length, 2);
  assert.equal(config.workerVariants[0].name, "cold-cache");
  assert.equal(config.shareBestPolicy, "always");
});

test("config rejects invalid evaluator aggregation and worker variants", async (t) => {
  const root = await tempDir(t);
  const badRepeat = validConfig(root);
  badRepeat.evaluator = { ...(badRepeat.evaluator as Record<string, unknown>), repeat: 0 };
  assert.throws(() => parseRelayConfig(badRepeat, root), /repeat must be an integer >= 1/);

  const badAggregate = validConfig(root);
  badAggregate.evaluator = { ...(badAggregate.evaluator as Record<string, unknown>), aggregate: "p95" };
  assert.throws(() => parseRelayConfig(badAggregate, root), /aggregate must be one of/);

  const badPolicy = validConfig(root);
  badPolicy.shareBestPolicy = "sometimes";
  assert.throws(() => parseRelayConfig(badPolicy, root), /shareBestPolicy must be/);

  const badVariant = validConfig(root);
  badVariant.workerVariants = [{ name: "only-name" }];
  assert.throws(() => parseRelayConfig(badVariant, root), /instructions must be a non-empty string/);
});
