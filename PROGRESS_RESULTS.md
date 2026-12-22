# Experiment 2 — distance-to-goal results

## Overall relay assessment

**Relays helped in both three-worker comparisons**. Comparisons are reported separately; negative deltas favor the left mode. Some paired trials favored the control, so the relay effect was not uniform.

| Mode | Median final normalized distance | Median normalized AUC | Target success | Median total cost (successful) | Median cost to target | Median best score |
|---|---:|---:|---:|---:|---:|---:|
| solo-continuous | 0.7337 | 0.7512 | 5/24 | 3.0 | 3.0 | 1.5500 |
| solo-relay | 0.0000 | 0.2065 | 24/24 | 7.5 | 7.5 | 0.0300 |
| fleet-continuous | 0.7337 | 0.7725 | 9/24 | 19.0 | 9.0 | 1.5500 |
| fleet-relay | 0.0000 | 0.4492 | 16/24 | 18.5 | 10.0 | 0.0300 |
| swarm-continuous | 0.7337 | 0.7503 | 9/24 | 8.0 | 6.0 | 1.5500 |
| swarm-relay | 0.0000 | 0.3511 | 17/24 | 12.0 | 10.0 | 0.0300 |

| Comparison | Median Δ final | Mean Δ final | Final W/L/T | Mean Δ AUC | AUC W/L/T | Decision |
|---|---:|---:|---:|---:|---:|---|
| relay without sharing | 0.0000 | -0.2425 | 37.5/8.3/54.2% | -0.0999 | 54.2/37.5/8.3% | favors left |
| relay with sharing | 0.0000 | -0.2731 | 41.7/4.2/54.2% | -0.1300 | 45.8/16.7/37.5% | favors left |
| sharing with relays | 0.0000 | -0.0306 | 8.3/0.0/91.7% | -0.0767 | 100.0/0.0/0.0% | favors left |
| solo relay effect | -0.7337 | -0.5842 | 79.2/0.0/20.8% | -0.3614 | 79.2/8.3/12.5% | favors left |

## Reading the result

- Relay without sharing: **favored** (fleet-relay vs. fleet-continuous).
- Relay with sharing: **favored** (swarm-relay vs. swarm-continuous).
- Sharing with relays: **favored** (swarm-relay vs. fleet-relay).
- Solo relay effect: **favored** (solo-relay vs. solo-continuous).
- Final distance is primary; AUC and threshold costs are secondary. AUC carries the final distance forward after early stops, without adding evaluations to the raw cost log.
- Deterministic leg-id delays stabilize completion order; wall-clock speed was not measured.
- These are synthetic workers on one landscape. This validates the controls and metrics, not LLM reasoning quality or a universal scaling law.

Raw trials: `.relay/experiments/progress-2/results.json`.

Reproduce with `node examples/progress-experiment.ts`.
