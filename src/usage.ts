import type { Usage } from "./types.ts";

export function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    costUsd: 0,
  };
}

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function normalizeUsage(value: unknown): Usage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const input = numeric(raw.input);
  const output = numeric(raw.output);
  const cacheRead = numeric(raw.cacheRead);
  const cacheWrite = numeric(raw.cacheWrite);
  const cost = raw.cost && typeof raw.cost === "object" && !Array.isArray(raw.cost)
    ? raw.cost as Record<string, unknown>
    : undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: numeric(raw.totalTokens) || input + output + cacheRead + cacheWrite,
    costUsd: cost ? numeric(cost.total) : numeric(raw.costUsd),
  };
}

export function addUsage(target: Usage, addition: Usage | undefined): Usage {
  if (!addition) return target;
  target.input += addition.input;
  target.output += addition.output;
  target.cacheRead += addition.cacheRead;
  target.cacheWrite += addition.cacheWrite;
  target.totalTokens += addition.totalTokens;
  target.costUsd += addition.costUsd;
  return target;
}

export function sumUsage(values: Iterable<Usage | undefined>): Usage {
  const total = emptyUsage();
  for (const value of values) addUsage(total, value);
  return total;
}
