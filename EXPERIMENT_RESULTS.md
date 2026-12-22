# Three-worker rugged-search results

## Verdict

The shared three-worker swarm **did not work well** under the preregistered criteria in `EXPERIMENT.md`.

Checkpoint sharing **helped** relative to the independent fleet under the same comparison rule.

| Mode | Target success | Median best score | Median evaluation cost (successful trials) | Median worker legs |
|---|---:|---:|---:|---:|
| solo | 24/24 (100.0%) | 0.1000 | 2.0 | 1.0 |
| swarm | 24/24 (100.0%) | 0.1000 | 4.0 | 3.0 |
| fleet | 24/24 (100.0%) | 0.1000 | 6.0 | 3.0 |

## Interpretation

- The primary comparison is target-success rate at the same total worker-leg budget.
- Cost includes baseline evaluations and any active legs that finish after a target is found.
- The fleet comparison isolates the effect of sharing checkpoints from simply running three chains.
- Worker completion order was stabilized with deterministic leg-id delays; wall-clock speedup was not measured.
- **Limitation:** solo reached the target in a median of one worker leg, so this run does not exercise multi-relay lock-in or long-horizon scaling.
- These are deterministic synthetic workers on one rugged landscape. This is evidence about this orchestration strategy on this problem, not evidence about LLM reasoning or a universal swarm scaling law.

Raw trial data: `.relay/experiments/search-swarm-3/results.json`.

Reproduce with `node examples/search-swarm-experiment.ts`.
