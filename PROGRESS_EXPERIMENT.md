# Experiment 2 — relay progress toward the goal

## Question

Do artifact-only relay resets reduce the best verified distance to the goal per evaluation cost, and does checkpoint sharing add anything beyond the relay resets?

This is a new experiment. The landscape and criteria in `EXPERIMENT.md` are unchanged.

## Landscape

- Integer positions on a 16×16 grid, `(x, y)` in `[0, 15]`; start at `(0, 0)`.
- Lower scores are better. Score is the minimum of these basins plus ruggedness:
  - Global: `0.03 * ((x - 14)^2 + (y - 13)^2)`
  - Local: `1.5 + 0.03 * ((x - 3)^2 + (y - 3)^2)`
  - Middle: `3 + 0.03 * ((x - 8)^2 + (y - 10)^2)`
  - Ruggedness: `0.02 * ((x * 13 + y * 7) mod 11)`
- Target score: `<= 0.20`.
- Initial distance is `score(0, 0) - 0.20`.
- Each leg makes 16 proposals. Fresh workers use global-jump probability 0.03 and local steps in `[-3, 3]` on each axis. Proposals are clamped to the grid and accepted only on strict improvement.
- A persistent worker policy records its leg count. Before leg `n` (zero-based), its jump probability is `0.03 * 0.5^n` and its local step radius is `max(1, 3 - n)`. Relay workspaces do not inherit this policy; continuous workspaces do.
- Relay workers reseed with `workerSeed + 1000 * (workerLegNumber - 1)`, so first-leg randomness matches continuous workers. Continuous workers retain one random stream across legs. Only `position.json` is a transferable artifact; `policy.json` and sessions are worker state.

## Modes and equal cost

Every mode has a hard cap of 24 completed evaluations, including baselines, unless it stops early at the target.

1. `solo-continuous`: one persistent worker, one baseline, at most 23 legs.
2. `solo-relay`: one clean-relay worker, one baseline, at most 23 legs.
3. `fleet-continuous`: three independent persistent workers, three baselines, at most seven legs each.
4. `fleet-relay`: three independent clean-relay workers, three baselines, at most seven legs each.
5. `swarm-continuous`: three persistent workers sharing selected checkpoints without deleting policy or session state, one baseline, at most 23 legs total.
6. `swarm-relay`: three clean-relay workers sharing selected checkpoints, one baseline, at most 23 legs total.

Continuous and relay modes use the same worker seeds. Shared modes select the next checkpoint with the same review policy; the continuous control preserves policy/session state while relay mode materializes a clean workspace and fresh session.

Run 24 fixed-seed trials. Worker completion order is stabilized with deterministic leg-id delays; wall-clock speed is not measured.

## Metrics

After each completed evaluation, append its independently computed score to the mode's evaluation log. At cost `c`, compute the running best score and:

```text
normalizedDistance(c) = max(0, runningBestScore(c) - 0.20) / initialDistance
```

- Primary: median normalized distance at the 24-evaluation budget. Early target stops have distance zero.
- Secondary: median normalized AUC of distance versus cost from 0 through 24. After an early stop, carry the final distance forward for this curve only.
- Secondary: evaluations to normalized distance `<= 0.5`, `<= 0.1`, and `== 0`.
- Secondary: target-success rate and median evaluation cost among successful trials.
- Report paired per-trial win rates and median distance differences for each control comparison.

## Comparisons and decision rule

- Relay effect without sharing: `fleet-relay` versus `fleet-continuous`.
- Relay effect with sharing: `swarm-relay` versus `swarm-continuous`.
- Sharing effect with relays: `swarm-relay` versus `fleet-relay`.
- Solo relay effect: `solo-relay` versus `solo-continuous`.

Compare median final distance first, then median normalized AUC, then target cost. Negative distance/AUC differences favor the relay or shared mode. Report each comparison separately; call the overall result mixed if the relay comparisons disagree. Do not collapse the result into a single swarm-versus-solo score.

These are deterministic synthetic workers. The experiment tests the control logic and metrics, not LLM reasoning quality.
