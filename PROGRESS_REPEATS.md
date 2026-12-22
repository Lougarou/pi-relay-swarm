# Experiment 2 — three-repeat sensitivity analysis

## Conclusion

In this synthetic setup, **relays generally moved the best verified artifact closer to the goal per evaluation**, but the effect was not uniform in every paired trial. **Checkpoint sharing improved the normalized progress curve (AUC) in all 72 paired relay comparisons** across the three repeats.

Exact median AUC and threshold-cost values varied with completion order. The directional conclusions below are more reliable than any single run's precise medians. Wall-clock speed and LLM reasoning quality were not measured.

## Paired comparisons across 72 trials per metric

W/L/T means wins/losses/ties for the left mode. Negative mean deltas favor the left mode.

| Comparison | Mean Δ final range | Final W/L/T | Mean Δ AUC range | AUC W/L/T | Negative repeats (final, AUC) |
|---|---:|---:|---:|---:|---:|
| relay without sharing | -0.2425 | 27/6/39 | -0.0999..-0.0970 | 41/23/8 | 3/3, 3/3 |
| relay with sharing | -0.2731 | 30/3/39 | -0.1300 | 33/12/27 | 3/3, 3/3 |
| sharing with relays | -0.0306 | 6/0/66 | -0.0822..-0.0767 | 72/0/0 | 3/3, 3/3 |
| solo relay effect | -0.5842 | 57/0/15 | -0.3614 | 57/6/9 | 3/3, 3/3 |

## Mode summaries across repeats

| Mode | Target success range | Median final distance range | Mean final distance range | Mean AUC range |
|---|---:|---:|---:|---:|
| solo-continuous | 20.8..20.8% | 0.7337 | 0.5842 | 0.6153 |
| solo-relay | 100.0..100.0% | 0.0000 | 0.0000 | 0.2539 |
| fleet-continuous | 37.5..37.5% | 0.7337 | 0.4590 | 0.5801..0.5828 |
| fleet-relay | 66.7..66.7% | 0.0000 | 0.2165 | 0.4802..0.4858 |
| swarm-continuous | 37.5..37.5% | 0.7337 | 0.4590 | 0.5335 |
| swarm-relay | 70.8..70.8% | 0.0000 | 0.1859 | 0.4035 |

## Interpretation

- **Relay without sharing:** mean final-distance and AUC deltas were negative in all three repeats, but some paired trials favored continuous workers.
- **Relay with sharing:** the same directional pattern held; the effect was generally helpful, not universal.
- **Sharing with relays:** final distance had no losses, and AUC improved in every paired trial in every repeat.
- **Solo relay:** final distance had no losses; AUC improved in most paired trials.
- These repeats measure scheduler sensitivity as well as search behavior. They are not independent evidence about model-backed relays.

Raw repeats: `.relay/progress-repeats/run-01.json`, `run-02.json`, and `run-03.json`.
