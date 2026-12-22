import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runExperiment,
  type Aggregate,
  type Comparison,
  type Mode,
} from "./swarm-solo-harness.ts";
import {
  DEFAULT_LANDSCAPE,
  EVALUATION_BUDGET,
  INITIAL_POSITION,
  TARGET_SCORE,
  globalPosition,
  middlePosition,
  scorePosition,
} from "./swarm-solo-landscape.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const protocolPath = path.join(projectRoot, "SWARM_SOLO_EXPERIMENT.md");
const experimentRoot = path.join(projectRoot, ".relay", "experiments", "swarm-solo");
const resultsPath = path.join(experimentRoot, "results.json");
const reportPath = path.join(projectRoot, "SWARM_SOLO_RESULTS.md");
const TRIALS = 64;
const SEED_BASE = 40000;
const DELAY_SCALE_MS = 1;

const protocol = await fs.readFile(protocolPath);
const protocolSha256 = createHash("sha256").update(protocol).digest("hex");
const experiment = await runExperiment({
  root: experimentRoot,
  params: DEFAULT_LANDSCAPE,
  trials: TRIALS,
  seedBase: SEED_BASE,
  delayScaleMs: DELAY_SCALE_MS,
});

const swarmSolo = experiment.comparisons.find((comparison) => comparison.name === "swarm vs solo")!;
const swarmFleet = experiment.comparisons.find((comparison) => comparison.name === "swarm vs fleet")!;
const positive = swarmSolo.leftBetter;
const verdict = {
  positive,
  swarmVersusSolo: positive
    ? "swarm-relay beat solo-relay under the preregistered aggregate rule"
    : "swarm-relay did not beat solo-relay under the preregistered aggregate rule",
  swarmVersusFleet: swarmFleet.leftBetter
    ? "swarm-relay beat fleet-relay under the preregistered aggregate rule"
    : "swarm-relay did not beat fleet-relay under the preregistered aggregate rule",
};

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function signedPercent(value: number): string {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)} pp`;
}

function wlt(win: number, loss: number, tie: number): string {
  return `${percent(win)}/${percent(loss)}/${percent(tie)}`;
}

function modeRow(mode: Mode, value: Aggregate): string {
  return `| ${mode} | ${value.successes}/${value.trials} (${percent(value.successRate)}) | ${value.meanNormalizedAuc.toFixed(4)} | ${value.medianNormalizedAuc.toFixed(4)} | ${value.meanFinalDistance.toFixed(4)} | ${value.medianEvaluationCostSuccessful?.toFixed(1) ?? "n/a"} | ${value.meanPenalizedCostToTarget.toFixed(2)} | ${value.medianMaxActive?.toFixed(1) ?? "n/a"} |`;
}

function comparisonRow(comparison: Comparison): string {
  return `| ${comparison.name} | ${signedPercent(comparison.successDelta)} | ${comparison.meanDeltaAuc.toFixed(4)} | ${wlt(comparison.aucWinRate, comparison.aucLossRate, comparison.aucTieRate)} | ${comparison.meanDeltaPenalizedCost.toFixed(2)} | ${wlt(comparison.costWinRate, comparison.costLossRate, comparison.costTieRate)} | ${comparison.leftBetter ? "favors left" : "does not favor left"} |`;
}

const solo = experiment.aggregates["solo-relay"];
const fleet = experiment.aggregates["fleet-relay"];
const swarm = experiment.aggregates["swarm-relay"];
const mixedSoloEvidence = swarmSolo.aucLossRate > swarmSolo.aucWinRate
  && swarmSolo.meanDeltaPenalizedCost > 0;
const practicalNote = mixedSoloEvidence
  ? `**Practical interpretation:** the swarm-solo result is mixed/negligible, not a uniform practical win. Target success tied, the mean AUC advantage was only ${Math.abs(swarmSolo.meanDeltaAuc).toFixed(4)}, paired AUC results favored solo more often (${percent(swarmSolo.aucLossRate)} losses versus ${percent(swarmSolo.aucWinRate)} wins), and swarm had higher mean penalized cost (${swarm.meanPenalizedCostToTarget.toFixed(2)} versus ${solo.meanPenalizedCostToTarget.toFixed(2)}). The clear positive comparison is swarm versus the independent fleet.`
  : "";
const report = `# Swarm versus solo relay — confirmation results

## Verdict

**${verdict.swarmVersusSolo}.**

${practicalNote}

${verdict.swarmVersusFleet}.

| Mode | Target success | Mean normalized AUC | Median normalized AUC | Mean final distance | Median cost (successful) | Mean penalized cost to target | Median max active |
|---|---:|---:|---:|---:|---:|---:|---:|
${modeRow("solo-relay", solo)}
${modeRow("fleet-relay", fleet)}
${modeRow("swarm-relay", swarm)}

| Comparison | Δ target success | Mean Δ AUC | AUC W/L/T | Mean Δ penalized cost | Cost W/L/T | Decision |
|---|---:|---:|---:|---:|---:|---|
${experiment.comparisons.map(comparisonRow).join("\n")}

## Reading the result

- Swarm versus solo target success: **${percent(swarm.successRate)} vs. ${percent(solo.successRate)}**; mean normalized AUC: **${swarm.meanNormalizedAuc.toFixed(4)} vs. ${solo.meanNormalizedAuc.toFixed(4)}**; mean penalized cost to target: **${swarm.meanPenalizedCostToTarget.toFixed(2)} vs. ${solo.meanPenalizedCostToTarget.toFixed(2)}**.
- Swarm versus fleet target success: **${percent(swarm.successRate)} vs. ${percent(fleet.successRate)}**; mean normalized AUC: **${swarm.meanNormalizedAuc.toFixed(4)} vs. ${fleet.meanNormalizedAuc.toFixed(4)}**.
- The aggregate rule compares target success first, mean normalized AUC second, and mean penalized cost to target third. Paired W/L/T rates show whether individual trials agreed; they are not hidden by the aggregate verdict.
- Negative AUC and cost deltas favor the left mode. Failures receive penalized cost 25. AUC carries final distance forward after early stops without adding evaluations to the raw cost log.
- This is a targeted synthetic existence proof after the disclosed pilot selection in \`SWARM_SOLO_EXPERIMENT.md\`. Confirmation seeds 40000–40063 were fresh, but the selected landscape is not independent of the pilot process.
- These deterministic workers do not measure wall-clock speed, LLM reasoning quality, or a universal swarm scaling law.

Raw trial data: \`.relay/experiments/swarm-solo/results.json\`.

Reproduce with \`node examples/swarm-solo-experiment.ts\`.
`;

const payload = {
  criteria: {
    protocolSha256,
    params: DEFAULT_LANDSCAPE,
    globalPosition: globalPosition(DEFAULT_LANDSCAPE),
    middlePosition: middlePosition(DEFAULT_LANDSCAPE),
    initialPosition: INITIAL_POSITION,
    initialScore: scorePosition(INITIAL_POSITION, DEFAULT_LANDSCAPE),
    targetScore: TARGET_SCORE,
    trials: TRIALS,
    seedBase: SEED_BASE,
    seedEnd: SEED_BASE + TRIALS - 1,
    evaluationBudget: EVALUATION_BUDGET,
    delayScaleMs: DELAY_SCALE_MS,
    decisionRule: "target success, then mean normalized AUC, then mean penalized cost to target (failures = 25)",
  },
  aggregates: experiment.aggregates,
  comparisons: experiment.comparisons,
  verdict,
  results: experiment.results,
};
await fs.writeFile(resultsPath, `${JSON.stringify(payload, null, 2)}\n`);
await fs.writeFile(reportPath, report);

console.log(JSON.stringify({
  verdict,
  aggregates: experiment.aggregates,
  comparisons: experiment.comparisons,
  protocolSha256,
  report: reportPath,
  rawResults: resultsPath,
}, null, 2));
