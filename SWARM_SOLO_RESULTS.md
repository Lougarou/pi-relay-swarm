# Swarm versus solo relay — confirmation results

## Verdict

**swarm-relay beat solo-relay under the preregistered aggregate rule.**

**Practical interpretation:** the swarm-solo result is mixed/negligible, not a uniform practical win. Target success tied, the mean AUC advantage was only 0.0011, paired AUC results favored solo more often (53.1% losses versus 40.6% wins), and swarm had higher mean penalized cost (16.44 versus 15.36). The clear positive comparison is swarm versus the independent fleet.

swarm-relay beat fleet-relay under the preregistered aggregate rule.

| Mode | Target success | Mean normalized AUC | Median normalized AUC | Mean final distance | Median cost (successful) | Mean penalized cost to target | Median max active |
|---|---:|---:|---:|---:|---:|---:|---:|
| solo-relay | 47/64 (73.4%) | 0.2459 | 0.2427 | 0.0835 | 11.0 | 15.36 | 1.0 |
| fleet-relay | 43/64 (67.2%) | 0.3207 | 0.3424 | 0.0846 | 21.0 | 17.83 | n/a |
| swarm-relay | 47/64 (73.4%) | 0.2448 | 0.2526 | 0.0665 | 15.0 | 16.44 | 3.0 |

| Comparison | Δ target success | Mean Δ AUC | AUC W/L/T | Mean Δ penalized cost | Cost W/L/T | Decision |
|---|---:|---:|---:|---:|---:|---|
| swarm vs solo | +0.0 pp | -0.0011 | 40.6%/53.1%/6.3% | 1.08 | 32.8%/54.7%/12.5% | favors left |
| swarm vs fleet | +6.3 pp | -0.0759 | 100.0%/0.0%/0.0% | -1.39 | 68.8%/0.0%/31.3% | favors left |
| fleet vs solo | -6.3 pp | 0.0748 | 28.1%/71.9%/0.0% | 2.47 | 28.1%/56.3%/15.6% | does not favor left |

## Reading the result

- Swarm versus solo target success: **73.4% vs. 73.4%**; mean normalized AUC: **0.2448 vs. 0.2459**; mean penalized cost to target: **16.44 vs. 15.36**.
- Swarm versus fleet target success: **73.4% vs. 67.2%**; mean normalized AUC: **0.2448 vs. 0.3207**.
- The aggregate rule compares target success first, mean normalized AUC second, and mean penalized cost to target third. Paired W/L/T rates show whether individual trials agreed; they are not hidden by the aggregate verdict.
- Negative AUC and cost deltas favor the left mode. Failures receive penalized cost 25. AUC carries final distance forward after early stops without adding evaluations to the raw cost log.
- This is a targeted synthetic existence proof after the disclosed pilot selection in `SWARM_SOLO_EXPERIMENT.md`. Confirmation seeds 40000–40063 were fresh, but the selected landscape is not independent of the pilot process.
- These deterministic workers do not measure wall-clock speed, LLM reasoning quality, or a universal swarm scaling law.

Raw trial data: `.relay/experiments/swarm-solo/results.json`.

Reproduce with `node examples/swarm-solo-experiment.ts`.
