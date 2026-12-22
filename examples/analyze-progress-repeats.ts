import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const repeatRoot = path.join(projectRoot, ".relay", "progress-repeats");
const runs = await Promise.all([1, 2, 3].map(async (run) => ({
  run,
  payload: JSON.parse(await fs.readFile(path.join(repeatRoot, `run-0${run}.json`), "utf8")) as any,
})));

const comparisonDefinitions = [
  ["relay without sharing", "fleet-relay", "fleet-continuous"],
  ["relay with sharing", "swarm-relay", "swarm-continuous"],
  ["sharing with relays", "swarm-relay", "fleet-relay"],
  ["solo relay effect", "solo-relay", "solo-continuous"],
] as const;

const modes = [
  "solo-continuous",
  "solo-relay",
  "fleet-continuous",
  "fleet-relay",
  "swarm-continuous",
  "swarm-relay",
] as const;

function mean(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function range(values: number[]): string {
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  return Math.abs(minimum - maximum) < 1e-12
    ? minimum.toFixed(4)
    : `${minimum.toFixed(4)}..${maximum.toFixed(4)}`;
}

function outcomes(deltas: number[]) {
  return {
    wins: deltas.filter((value) => value < -1e-12).length,
    losses: deltas.filter((value) => value > 1e-12).length,
    ties: deltas.filter((value) => Math.abs(value) <= 1e-12).length,
  };
}

const comparisonSummary = comparisonDefinitions.map(([name, left, right]) => {
  const perRun = runs.map(({ payload }) => {
    const pairs = payload.results.filter((result: any) => result.mode === left).map((leftResult: any) => ({
      left: leftResult,
      right: payload.results.find((result: any) => result.mode === right && result.trial === leftResult.trial),
    }));
    const finalDeltas = pairs.map((pair: any) => pair.left.finalDistance - pair.right.finalDistance);
    const aucDeltas = pairs.map((pair: any) => pair.left.normalizedAuc - pair.right.normalizedAuc);
    return {
      meanFinal: mean(finalDeltas),
      meanAuc: mean(aucDeltas),
      final: outcomes(finalDeltas),
      auc: outcomes(aucDeltas),
    };
  });
  const finalOutcomes = perRun.reduce((total, run) => ({
    wins: total.wins + run.final.wins,
    losses: total.losses + run.final.losses,
    ties: total.ties + run.final.ties,
  }), { wins: 0, losses: 0, ties: 0 });
  const aucOutcomes = perRun.reduce((total, run) => ({
    wins: total.wins + run.auc.wins,
    losses: total.losses + run.auc.losses,
    ties: total.ties + run.auc.ties,
  }), { wins: 0, losses: 0, ties: 0 });
  return {
    name,
    left,
    right,
    meanFinalRange: range(perRun.map((run) => run.meanFinal)),
    meanAucRange: range(perRun.map((run) => run.meanAuc)),
    finalOutcomes,
    aucOutcomes,
    negativeFinalRepeats: perRun.filter((run) => run.meanFinal < 0).length,
    negativeAucRepeats: perRun.filter((run) => run.meanAuc < 0).length,
    perRun,
  };
});

const modeSummary = modes.map((mode) => {
  const perRun = runs.map(({ payload }) => {
    const results = payload.results.filter((result: any) => result.mode === mode);
    return {
      successRate: results.filter((result: any) => result.success).length / results.length,
      medianFinal: median(results.map((result: any) => result.finalDistance)),
      meanFinal: mean(results.map((result: any) => result.finalDistance)),
      meanAuc: mean(results.map((result: any) => result.normalizedAuc)),
    };
  });
  return {
    mode,
    successRateRange: `${(Math.min(...perRun.map((run) => run.successRate)) * 100).toFixed(1)}..${(Math.max(...perRun.map((run) => run.successRate)) * 100).toFixed(1)}%`,
    medianFinalRange: range(perRun.map((run) => run.medianFinal)),
    meanFinalRange: range(perRun.map((run) => run.meanFinal)),
    meanAucRange: range(perRun.map((run) => run.meanAuc)),
  };
});

const comparisonRows = comparisonSummary.map((comparison) =>
  `| ${comparison.name} | ${comparison.meanFinalRange} | ${comparison.finalOutcomes.wins}/${comparison.finalOutcomes.losses}/${comparison.finalOutcomes.ties} | ${comparison.meanAucRange} | ${comparison.aucOutcomes.wins}/${comparison.aucOutcomes.losses}/${comparison.aucOutcomes.ties} | ${comparison.negativeFinalRepeats}/3, ${comparison.negativeAucRepeats}/3 |`,
).join("\n");
const modeRows = modeSummary.map((mode) =>
  `| ${mode.mode} | ${mode.successRateRange} | ${mode.medianFinalRange} | ${mode.meanFinalRange} | ${mode.meanAucRange} |`,
).join("\n");

const report = `# Experiment 2 — three-repeat sensitivity analysis

## Conclusion

In this synthetic setup, **relays generally moved the best verified artifact closer to the goal per evaluation**, but the effect was not uniform in every paired trial. **Checkpoint sharing improved the normalized progress curve (AUC) in all 72 paired relay comparisons** across the three repeats.

Exact median AUC and threshold-cost values varied with completion order. The directional conclusions below are more reliable than any single run's precise medians. Wall-clock speed and LLM reasoning quality were not measured.

## Paired comparisons across 72 trials per metric

W/L/T means wins/losses/ties for the left mode. Negative mean deltas favor the left mode.

| Comparison | Mean Δ final range | Final W/L/T | Mean Δ AUC range | AUC W/L/T | Negative repeats (final, AUC) |
|---|---:|---:|---:|---:|---:|
${comparisonRows}

## Mode summaries across repeats

| Mode | Target success range | Median final distance range | Mean final distance range | Mean AUC range |
|---|---:|---:|---:|---:|
${modeRows}

## Interpretation

- **Relay without sharing:** mean final-distance and AUC deltas were negative in all three repeats, but some paired trials favored continuous workers.
- **Relay with sharing:** the same directional pattern held; the effect was generally helpful, not universal.
- **Sharing with relays:** final distance had no losses, and AUC improved in every paired trial in every repeat.
- **Solo relay:** final distance had no losses; AUC improved in most paired trials.
- These repeats measure scheduler sensitivity as well as search behavior. They are not independent evidence about model-backed relays.

Raw repeats: \`${repeatRoot}/run-01.json\`, \`run-02.json\`, and \`run-03.json\`.
`;

const reportPath = path.join(projectRoot, "PROGRESS_REPEATS.md");
const summaryPath = path.join(repeatRoot, "summary.json");
await fs.writeFile(reportPath, report);
await fs.writeFile(summaryPath, `${JSON.stringify({ comparisonSummary, modeSummary }, null, 2)}\n`);
console.log(JSON.stringify({ comparisonSummary, modeSummary, report: reportPath, summary: summaryPath }, null, 2));
