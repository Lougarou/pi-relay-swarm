import { RelayOrchestrator, type OrchestratorDependencies } from "./orchestrator.ts";
import { SwarmOrchestrator } from "./swarm-orchestrator.ts";
import type { RelayConfig } from "./types.ts";

export type RelayRunMode = "serial-relay" | "swarm-relay" | "swarm-continuous";
export type RelayRunner = RelayOrchestrator | SwarmOrchestrator;

export function createRelayRunner(
  mode: RelayRunMode,
  config: RelayConfig,
  dependencies: OrchestratorDependencies,
): RelayRunner {
  if (mode === "serial-relay") return new RelayOrchestrator(config, dependencies);
  if (config.maxParallelLegs < 2) {
    throw new Error(`${mode} requires maxParallelLegs >= 2`);
  }
  if (mode === "swarm-continuous" && config.recorder !== "null") {
    throw new Error("swarm-continuous currently requires recorder: null");
  }
  return new SwarmOrchestrator(config, dependencies, {
    continuous: mode === "swarm-continuous",
    shareBest: true,
  });
}
