# Pi Relay Swarm

Pi Relay Swarm runs clean, short-lived Pi workers as **relays**. Each worker receives only allowlisted artifact files—files designated as part of the candidate solution, such as `src/main.ts` or a JSON result—and an evaluator verifies results before they become checkpoints. Worker-only files, transcripts, and policy never cross the relay boundary.

In **swarm** mode, several relays run in parallel under one shared leg budget and can share the best verified checkpoint across a parallel swarm. Each leg still gets a fresh process, session, and workspace.

## Swarm versus solo at a glance

![Animated comparison of mean normalized distance for solo relay and three-worker shared-checkpoint swarm over 24 evaluations, across all 64 confirmation trials](docs/assets/swarm-vs-solo.gif)

Mean running-best normalized distance across all 64 confirmation trials (seeds 40000–40063), lower is better. The chart focuses on evaluations 8–24 with a 0–0.25 y-axis; the footer shows the signed lead (`solo - swarm`), so positive values favor swarm. Full series: `docs/assets/swarm-solo-curves.json`.

## Install

```bash
pi install npm:pi-relay-swarm
```

From source:

```bash
git clone https://github.com/Lougarou/pi-relay-swarm.git
cd pi-relay-swarm
pi install "$PWD"
```

For a one-off development load:

```bash
pi --no-extensions --extension "$PWD/src/index.ts"
```

## Commands

```text
/relay-run /absolute/path/to/relay.config.json
/relay-swarm-run /absolute/path/to/relay.config.json
/relay-continuous-run /absolute/path/to/relay.config.json
/relay-status
/relay-stop
```

- `/relay-run`: serial relay chain.
- `/relay-swarm-run`: shared-checkpoint parallel relays; requires `maxParallelLegs >= 2`, with `maxTotalLegs` as one global budget.
- `/relay-continuous-run`: preserves workspaces and resumes the same Pi session across legs; requires `maxParallelLegs >= 2` and `recorder: "null"`.

## Configure a run

Copy `examples/relay.config.example.json` and adapt these settings:

- **Measurable objective:** `objective` guides the worker, but `evaluator` is the source of truth. It must exit zero and print JSON with a finite numeric `score`, optionally after diagnostic lines, e.g. `{"score": 912.5}`. Set `lowerIsBetter` and an optional `targetScore`; runs stop early when the target is reached. A subjective goal without a deterministic evaluator is not usable. Set `evaluator.repeat` (default `1`) to run the evaluator several times per candidate and `evaluator.aggregate` (`median`, `mean`, `min`, or `max`; default `median`) to combine noisy scores, such as wall-clock benchmarks.
- **Worker specialization:** optional `workerVariants` assigns each parallel worker its own `{ "name", "instructions" }` focus, appended to the leg prompt. This lets one swarm cover distinct hypotheses (for example cold-cache, server-startup, and UI startup) while sharing one objective and evaluator.
- **Cross-pollination:** `shareBestPolicy: "relay"` (default) moves a worker onto the global best only when the reviewer chooses a relay. `"always"` moves every worker onto the latest global best before its next leg, so improvements from one worker are inherited by the rest of the swarm.
- **Artifacts:** `artifactPaths` lists only the candidate-solution files that may cross relay boundaries, such as `["src/main.ts"]`. Keep helper scripts, logs, and worker state out. `sourceWorkspace` and `runDirectory` must not overlap.
- **Budgets:** start small: serial `maxParallelLegs: 1`, a few `maxTotalLegs`, and a short `legTimeoutMs`. `maxTotalLegs` is the global leg budget, not per worker. Scale up after checking verified scores, `usage`, and run manifests.
- **Worker limits:** set `pi.maxTurns` and optional `pi.maxCostUsd`; restrict `pi.tools` to what the task needs (include `bash` if the worker must run the evaluator). `reviewer: "deterministic"` is cheapest; `"model"` adds a separate model call. `recorder: "null"` is the default.
- **Resources:** `resourceMode: "manual"` skips host sampling and admits up to `maxParallelLegs`. With `"auto"`, set positive `perLegReserve` values for CPU, memory, and disk plus `hostHeadroom`; `resourcePollIntervalMs` controls polling. This is approximate admission control, not a hard CPU/RAM/disk quota—use cgroups or containers for enforcement.
- **Environment:** list only required variables in `environmentAllowlist`; `KCAP_*` is always stripped. Give workers the fewest tools and credentials the job needs.

## Behavior and limits

- Only allowlisted artifacts cross a relay boundary; checkpoints and run state live outside the worker workspace. The evaluator is run independently after each leg.
- Pi leg records and run summaries include aggregate `usage` fields (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, `costUsd`) when real Pi workers report model usage.
- `maxParallelLegs` is a hard admission ceiling; `maxTotalLegs` is global across a swarm. `resourceMode: "auto"` uses approximate CPU, memory, and disk reserves, not cgroup enforcement.
- `reviewer: "deterministic"` uses score progress only; `reviewer: "model"` makes a fresh structured model call without the leg transcript or tools.
- Continuous mode resumes an existing workspace and session; relay mode starts a new bounded leg from a verified checkpoint. Each Pi session owns its own orchestrator and resource scheduler.
- Clean workspaces provide context isolation, not a security sandbox. A real model-backed run still needs an end-to-end try with a concrete evaluator.

## Verify

```bash
node --test test/*.test.ts
node examples/fake-leg-demo.ts
node examples/pi-load-smoke.ts
node examples/pi-install-smoke.ts
node examples/pi-swarm-smoke.ts
```

The demos and smoke tests use fake legs and spend no model credits.

## Optional kcap recording

kcap is not required; `recorder: "null"` is the default. With `recorder: "kcap"`, the host invokes the `kcap` CLI (from `PATH` or `kcapPath`) to record session-start and session-end hooks for fresh relay sessions. kcap is never loaded inside a worker leg, memory injection is not requested, and recorder failures become manifest warnings. Continuous mode currently requires `recorder: "null"`.

## Swarm versus solo experiment

`SWARM_SOLO_EXPERIMENT.md` preregisters 64 fresh trials; `SWARM_SOLO_RESULTS.md` has the full results. Target success tied at 73.4%. Swarm's mean normalized AUC was 0.2448 vs. 0.2459 for solo—technically favored by the frozen aggregate rule, but practically mixed—and 0.2448 vs. 0.3207 for the independent fleet, with swarm winning all 64 paired AUC comparisons.

This is a pilot-selected synthetic result, not evidence of universal swarm superiority, wall-clock speedup, or LLM reasoning quality. Reproduce with `node examples/swarm-solo-experiment.ts`; regenerate the GIF with `python3 scripts/render_swarm_solo_gif.py` (requires ImageMagick).

### Model-backed token usage check

A small 8-trial model-backed check (`openrouter/deepseek/deepseek-v4.1-flash-1214`, simple two-variable edit task, 3-leg budget, 5 turns/leg, $0.02/leg cap) solved 8/8 in both modes:

| Mode | Mean legs/trial | Mean tokens/trial | Mean cost/trial |
|---|---:|---:|---:|
| Solo relay | 1.0 | 8,295 | $0.00050 |
| Swarm relay | 3.0 | 24,816 | $0.00140 |

The swarm used about 3× the tokens and 2.8× the cost because all three workers launched on the first leg. This is a small easy-task check, not a general efficiency claim; Paradigm's scaling-laws article reports that on sufficiently hard targets swarms can reach a target with fewer tokens/cost than a solo relay. Reproduce with `node examples/model-backed-usage-experiment.ts 8`.

## Credit

This project credits Paradigm's [Swarm Scaling Laws](https://www.paradigm.xyz/writing/swarm-scaling-laws), which analyzes solos, fleets, swarms, and relays. The article reports that on sufficiently hard targets a swarm can scale superlinearly and reach a target faster with lower total cost/tokens than a long-running solo relay, while easier targets can favor serial execution. The article credits Alana Goyal with the term “relay.” Our synthetic experiment is not a replication of that research, and this project is not affiliated with or endorsed by Paradigm.

The public programmatic API is in `src/api.ts`.

## License

This project is licensed under the [MIT + No Capture License (MITNC-1.1)](LICENSE) (`LicenseRef-MITNC-1.1`). `NC` means **No Capture** — not Creative Commons NonCommercial. Commercial use, forks, and resale are free for everyone who is not an Excluded Party as defined in the license. It is a custom source-available license, not OSI open source, so GitHub may display it as “Other”. The upstream license text lives at [the-shop/mitnc](https://github.com/the-shop/mitnc).
