# Swarm versus solo relay — targeted confirmation

## Status and claim boundary

**Preregistered before the confirmation run.** The pilot stage is complete. This experiment tests whether a three-worker shared-checkpoint relay swarm can outperform a solo relay chain on one deliberately selected synthetic workload.

This is a targeted existence proof, not an unbiased estimate of general swarm superiority. The landscape was selected using the disclosed pilots below. Confirmation uses fresh seeds, but it does not make the selected landscape independent of the pilot process. No result here measures LLM reasoning quality, universal scaling, or wall-clock speed.

## Pilot disclosure

- A fast screening model evaluated 600 deterministic random parameter sets. Stage 1 used 16 trials per candidate; the leading 16 candidates were re-evaluated for 64 trials in stage 2. This model was used only to choose candidates and is not evidence.
- The leading candidates were then run through the real `SwarmOrchestrator`.
- Candidate A was run for 64 trials with seed base 21000 and for 32 trials with seed base 30000. Both real-orchestrator pilots favored `swarm-relay` over `solo-relay` under the aggregate rule below.
- Candidate B was also piloted for 32 trials with seed base 30000. Candidate A was selected for confirmation because it showed a positive swarm-versus-solo direction in both real-orchestrator pilot ranges and a positive AUC comparison against the independent fleet.
- Confirmation uses trial numbers **40000 through 40063 inclusive**. These trials were not used in the screen or real-orchestrator pilots. The landscape, metrics, and decision rule are frozen in this document before those trials run.

## Frozen landscape

- Integer positions `(x, y)` on a **32×32** grid, with coordinates in `[0, 31]`; every run starts at `(0, 0)`.
- Lower scores are better. Target score: **<= 0.20**.
- Global basin center: `(30, 29)`; coefficient: **0.01**.
- Local basin center: `(3, 3)`; base: **0.5**; coefficient: **0.05**.
- Middle basin center: `(16, 20)`; base: **2.5**; coefficient: **0.03**.
- Ruggedness: **0.05 × ((x × 13 + y × 7) mod 11)**.
- Score: `min(globalBasin, localBasin, middleBasin) + ruggedness`.
- Each fresh relay leg makes **16 proposals**.
- A proposal is a uniform grid jump with probability **0.05**; otherwise it is a local integer step in **[-2, 2]** on each axis.
- Proposals are clamped to the grid and accepted only on strict score improvement.
- Relay leg `n` for a worker uses `mulberry32(workerSeed + 1000 × (n - 1))`, where `workerSeed = trial × 1000 + workerNumber` and worker numbers are 1, 2, and 3.
- Only `position.json` crosses a relay boundary. `policy.json` and session files are worker state and must not cross into a fresh leg.

The executable implementation is `examples/swarm-solo-landscape.ts`.

## Controls and equal evaluation budget

Every mode has a hard cap of **24 completed evaluations**, including baselines, unless it stops early at the target.

1. `solo-relay`: one clean-relay worker, one baseline, at most 23 legs, worker seed 1.
2. `fleet-relay`: three independent clean-relay workers, three baselines, at most seven legs each, worker seeds 1, 2, and 3; no checkpoint sharing.
3. `swarm-relay`: three clean-relay workers sharing selected verified checkpoints, one baseline, at most 23 legs total and three active workers, worker seeds 1, 2, and 3.

Solo and swarm therefore have the same total leg budget. Fleet has the same three worker seeds as swarm but divides the budget into fixed independent chains, isolating the effect of checkpoint sharing and adaptive budget use.

Worker completion order is stabilized with a deterministic delay of **1 ms × the numeric leg-id suffix**. Wall-clock speed is not measured.

## Metrics

After each completed evaluation, the independently computed score is appended to the mode's evaluation log. At cost `c`, the log computes running best score and:

```text
normalizedDistance(c) = max(0, runningBestScore(c) - 0.20) / initialDistance
```

- Primary: target-success rate within the 24-evaluation budget.
- First tie-break: **mean normalized AUC** of distance versus cost from 0 through 24. Lower is better. After an early stop, final distance is carried forward for this curve only.
- Second tie-break: **mean penalized cost to target**. Successful trials use their actual cost to target; failures are assigned cost **25**. Lower is better.
- Secondary: median final normalized distance, median normalized AUC, median evaluation cost among successful trials, median cost to target among successful trials, and observed maximum concurrency.
- Paired per-trial AUC and penalized-cost win/loss/tie rates are reported for every comparison. A positive aggregate result does not imply that every paired trial favors swarm.

## Decision rule

For each pairwise comparison, the left mode is better when:

1. Its target-success rate is higher; or
2. Success rates are equal and its mean normalized AUC is lower; or
3. Success rates and mean normalized AUC are equal and its mean penalized cost to target is lower.

The confirmation is called **positive for swarm versus solo** only when `swarm-relay` is better than `solo-relay` by that rule. The `swarm-relay` versus `fleet-relay` comparison is reported separately to show whether checkpoint sharing and adaptive budget use helped beyond simply running three workers. Mixed paired results remain visible and are not hidden by the aggregate verdict.

## Confirmation output

- Trials: **64**, trial numbers **40000–40063**.
- Raw results: `.relay/experiments/swarm-solo/results.json`.
- Generated report: `SWARM_SOLO_RESULTS.md`.
- Reproduce with: `node examples/swarm-solo-experiment.ts`.
- The raw payload includes this document's SHA-256, all frozen parameters, seed range, aggregates, paired comparisons, verdict, and every trial result.

No landscape parameter, seed range, metric, budget, or decision threshold may be changed after the confirmation run starts. A negative or mixed confirmation will be reported as such.
