import path from "node:path";
import { validateEnvironmentAllowlist } from "./environment.ts";
import { normalizeArtifactPath, pathsOverlap } from "./path-utils.ts";
import type { RelayConfig, ResourceReserve, ScoreAggregate, WorkerVariant } from "./types.ts";

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function number(value: unknown, name: string, fallback?: number): number {
  const result = value === undefined ? fallback : value;
  if (typeof result !== "number" || !Number.isFinite(result)) {
    throw new Error(`${name} must be a finite number`);
  }
  return result;
}

function integer(value: unknown, name: string, fallback: number, minimum = 1): number {
  const result = number(value, name, fallback);
  if (!Number.isInteger(result) || result < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}`);
  }
  return result;
}

function boolean(value: unknown, name: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${name} must be a boolean`);
  return value;
}

function strings(value: unknown, name: string, fallback: string[] = []): string[] {
  const result = value === undefined ? fallback : value;
  if (!Array.isArray(result) || result.some((item) => typeof item !== "string")) {
    throw new Error(`${name} must be an array of strings`);
  }
  return [...new Set(result)] as string[];
}

function workerVariants(value: unknown): WorkerVariant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("workerVariants must be an array");
  return value.map((item, index) => {
    const raw = object(item, `workerVariants[${index}]`);
    return {
      name: string(raw.name, `workerVariants[${index}].name`),
      instructions: string(raw.instructions, `workerVariants[${index}].instructions`),
    };
  });
}

const SCORE_AGGREGATES: readonly ScoreAggregate[] = ["median", "mean", "min", "max"];

function reserve(value: unknown, name: string): ResourceReserve {
  const raw = value === undefined ? {} : object(value, name);
  const result = {
    cpuCores: number(raw.cpuCores, `${name}.cpuCores`, 0),
    memoryBytes: number(raw.memoryBytes, `${name}.memoryBytes`, 0),
    diskBytes: number(raw.diskBytes, `${name}.diskBytes`, 0),
  };
  if (Object.values(result).some((item) => item < 0)) {
    throw new Error(`${name} values cannot be negative`);
  }
  return result;
}

function resolvePath(value: string, baseDirectory: string): string {
  return path.resolve(baseDirectory, value);
}

function resolveExecutable(value: string, baseDirectory: string): string {
  return value.includes("/") || value.includes("\\")
    ? path.resolve(baseDirectory, value)
    : value;
}

export function parseRelayConfig(input: unknown, baseDirectory = process.cwd()): RelayConfig {
  const raw = object(input, "config");
  const sourceWorkspace = resolvePath(string(raw.sourceWorkspace, "sourceWorkspace"), baseDirectory);
  const runDirectory = resolvePath(string(raw.runDirectory, "runDirectory"), baseDirectory);
  if (pathsOverlap(sourceWorkspace, runDirectory)) {
    throw new Error("sourceWorkspace and runDirectory must not overlap");
  }

  const artifactPaths = [...new Set(strings(raw.artifactPaths, "artifactPaths").map((item) =>
    normalizeArtifactPath(item),
  ))];
  if (artifactPaths.length === 0) throw new Error("artifactPaths must not be empty");

  const evaluatorRaw = object(raw.evaluator, "evaluator");
  const resourceMode = raw.resourceMode ?? "manual";
  if (resourceMode !== "manual" && resourceMode !== "auto") {
    throw new Error("resourceMode must be 'manual' or 'auto'");
  }
  const perLegReserve = reserve(raw.perLegReserve, "perLegReserve");
  if (resourceMode === "auto" && Object.values(perLegReserve).some((item) => item <= 0)) {
    throw new Error("auto resource mode requires positive CPU, memory, and disk reserves");
  }

  const environmentAllowlist = strings(raw.environmentAllowlist, "environmentAllowlist");
  validateEnvironmentAllowlist(environmentAllowlist);

  const reviewer = raw.reviewer ?? "deterministic";
  if (reviewer !== "deterministic" && reviewer !== "model") {
    throw new Error("reviewer must be 'deterministic' or 'model'");
  }
  const recorder = raw.recorder ?? "null";
  if (recorder !== "null" && recorder !== "kcap") {
    throw new Error("recorder must be 'null' or 'kcap'");
  }

  const piRaw = raw.pi === undefined ? {} : object(raw.pi, "pi");
  const extensionPaths = strings(piRaw.extensionPaths, "pi.extensionPaths").map((item) =>
    resolvePath(item, baseDirectory),
  );
  if (extensionPaths.some((item) => /^kcap([.-]|$)/i.test(path.basename(item)))) {
    throw new Error("kcap extensions cannot be loaded inside relay legs");
  }

  const evaluatorRepeat = integer(evaluatorRaw.repeat, "evaluator.repeat", 1);
  const evaluatorAggregate = evaluatorRaw.aggregate ?? "median";
  if (typeof evaluatorAggregate !== "string" || !SCORE_AGGREGATES.includes(evaluatorAggregate as ScoreAggregate)) {
    throw new Error(`evaluator.aggregate must be one of ${SCORE_AGGREGATES.join(", ")}`);
  }
  const shareBestPolicy = raw.shareBestPolicy ?? "relay";
  if (shareBestPolicy !== "relay" && shareBestPolicy !== "always") {
    throw new Error("shareBestPolicy must be 'relay' or 'always'");
  }

  const targetScore = raw.targetScore === undefined
    ? undefined
    : number(raw.targetScore, "targetScore");
  const maxCostUsd = piRaw.maxCostUsd === undefined
    ? undefined
    : number(piRaw.maxCostUsd, "pi.maxCostUsd");
  if (maxCostUsd !== undefined && maxCostUsd <= 0) {
    throw new Error("pi.maxCostUsd must be positive");
  }

  return {
    objective: string(raw.objective, "objective"),
    sourceWorkspace,
    runDirectory,
    artifactPaths,
    evaluator: {
      command: resolveExecutable(string(evaluatorRaw.command, "evaluator.command"), baseDirectory),
      args: strings(evaluatorRaw.args, "evaluator.args"),
      timeoutMs: integer(evaluatorRaw.timeoutMs, "evaluator.timeoutMs", 60_000),
      lowerIsBetter: boolean(evaluatorRaw.lowerIsBetter, "evaluator.lowerIsBetter", true),
      repeat: evaluatorRepeat,
      aggregate: evaluatorAggregate as ScoreAggregate,
    },
    workerVariants: workerVariants(raw.workerVariants),
    shareBestPolicy,
    targetScore,
    maxParallelLegs: integer(raw.maxParallelLegs, "maxParallelLegs", 1),
    maxTotalLegs: integer(raw.maxTotalLegs, "maxTotalLegs", 8),
    legTimeoutMs: integer(raw.legTimeoutMs, "legTimeoutMs", 300_000),
    resourceMode,
    perLegReserve,
    hostHeadroom: reserve(raw.hostHeadroom, "hostHeadroom"),
    resourcePollIntervalMs: integer(raw.resourcePollIntervalMs, "resourcePollIntervalMs", 1_000),
    environmentAllowlist,
    reviewer,
    recorder,
    kcapPath: raw.kcapPath === undefined ? undefined : string(raw.kcapPath, "kcapPath"),
    pi: {
      cliPath: resolveExecutable(piRaw.cliPath === undefined ? "pi" : string(piRaw.cliPath, "pi.cliPath"), baseDirectory),
      agentDir: piRaw.agentDir === undefined
        ? undefined
        : resolvePath(string(piRaw.agentDir, "pi.agentDir"), baseDirectory),
      model: piRaw.model === undefined ? undefined : string(piRaw.model, "pi.model"),
      tools: strings(piRaw.tools, "pi.tools", ["read", "bash", "edit", "write", "grep", "find", "ls"]),
      extensionPaths,
      maxTurns: integer(piRaw.maxTurns, "pi.maxTurns", 20),
      maxCostUsd,
    },
  };
}
