# Three-worker rugged-search experiment

## Question

Does a three-worker relay swarm that shares verified checkpoints outperform a solo relay chain and a three-chain independent fleet on the same synthetic search problem and total worker-leg budget?

This experiment tests orchestration and search dynamics with deterministic workers. It does not measure LLM reasoning quality or justify claims about model-backed relays.

## Search problem

- Integer positions `(x, y)` on a 10×10 grid; every run starts at `(0, 0)`.
- Lower scores are better.
- The score is the minimum of three basins plus deterministic ruggedness:
  - Global basin: `0.05 * ((x - 8)^2 + (y - 8)^2)`
  - Local basin: `2 + 0.05 * ((x - 2)^2 + (y - 2)^2)`
  - Middle basin: `4 + 0.05 * ((x - 5)^2 + (y - 5)^2)`
  - Ruggedness: `0.03 * ((x * 17 + y * 31) mod 7)`
- Target: score `<= 0.25`.
- Each worker leg makes 24 proposals. A proposal is a local integer step in `[-2, 2]` on each axis with probability 0.92, or a uniform grid jump with probability 0.08. Proposals are clamped to the grid and accepted only when they improve the score.
- Only `position.json` crosses a relay boundary. Worker policy files and transcripts do not.

## Controls and budget

- **Solo:** one relay chain, at most 12 worker legs.
- **Swarm:** three relay chains sharing the best verified checkpoint, at most 12 worker legs total and three active legs.
- **Fleet:** three independent relay chains, at most four worker legs each and no checkpoint sharing.
- Run 24 deterministic trials. Swarm and fleet use the same three worker seeds within each trial.
- Cost is worker legs plus baseline evaluations. Fleet therefore pays three baseline evaluations; solo and swarm pay one.

## Decision criteria

1. Primary: target-success rate within the worker-leg budget.
2. Secondary: median total evaluation cost among successful trials and median best score across all trials.
3. Call the swarm successful only if it beats solo on the primary criterion, or ties solo with lower median cost. Report mixed results as mixed.
4. Use the fleet comparison to say whether checkpoint sharing helped or hurt; do not infer this from the solo comparison alone.

No result thresholds or landscape parameters will be changed after seeing the outcomes.
