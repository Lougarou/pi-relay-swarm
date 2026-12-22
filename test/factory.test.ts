import assert from "node:assert/strict";
import test from "node:test";
import * as api from "../src/api.ts";
import { parseRelayConfig } from "../src/config.ts";
import { createRelayRunner } from "../src/factory.ts";
import { RelayOrchestrator, type OrchestratorDependencies } from "../src/orchestrator.ts";
import { SwarmOrchestrator } from "../src/swarm-orchestrator.ts";
import { tempDir, validConfig } from "./helpers.ts";

const dependencies = {} as OrchestratorDependencies;

test("public API loads without a Pi host or kcap", () => {
  assert.equal(typeof api.createRelayRunner, "function");
  assert.equal(typeof api.SwarmOrchestrator, "function");
  assert.equal(typeof api.EvaluationLog, "function");
});

test("factory selects serial, swarm, and continuous runners", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  raw.maxParallelLegs = 2;
  const config = parseRelayConfig(raw, root);
  assert.ok(createRelayRunner("serial-relay", config, dependencies) instanceof RelayOrchestrator);
  assert.ok(createRelayRunner("swarm-relay", config, dependencies) instanceof SwarmOrchestrator);
  assert.ok(createRelayRunner("swarm-continuous", config, dependencies) instanceof SwarmOrchestrator);
});

test("factory rejects invalid swarm size and continuous recording", async (t) => {
  const root = await tempDir(t);
  const raw = validConfig(root);
  const config = parseRelayConfig(raw, root);
  assert.throws(() => createRelayRunner("swarm-relay", config, dependencies), /maxParallelLegs >= 2/);

  raw.maxParallelLegs = 2;
  raw.recorder = "kcap";
  const recorded = parseRelayConfig(raw, root);
  assert.throws(() => createRelayRunner("swarm-continuous", recorded, dependencies), /recorder: null/);
});
