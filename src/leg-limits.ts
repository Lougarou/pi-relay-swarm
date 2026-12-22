import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function positiveNumber(value: string | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export default function (pi: ExtensionAPI) {
  const maxTurns = positiveNumber(process.env.PI_RELAY_MAX_TURNS);
  const maxCostUsd = positiveNumber(process.env.PI_RELAY_MAX_COST_USD);
  let turns = 0;
  let costUsd = 0;
  let limited = false;

  pi.on("turn_end", (event, ctx) => {
    if (limited || event.outcome !== "completed") return;
    turns += 1;
    if (event.message.role === "assistant") {
      costUsd += event.message.usage.cost?.total ?? 0;
    }
    const reason = maxTurns > 0 && turns >= maxTurns
      ? `max-turns:${maxTurns}`
      : maxCostUsd > 0 && costUsd >= maxCostUsd
        ? `max-cost:${maxCostUsd}`
        : undefined;
    if (!reason) return;

    limited = true;
    pi.appendEntry("relay-limit", { reason, turns, costUsd });
    ctx.abort();
  });
}
