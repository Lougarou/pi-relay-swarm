# Pi Relay Swarm

Pi Relay Swarm runs short-lived Pi workers as **relays**. Each relay starts from a clean workspace containing only an explicit allowlist of artifacts, makes a bounded attempt, and hands back only those artifacts. The orchestrator independently verifies the result with an evaluator before accepting the next checkpoint. Worker-only files, transcripts, and policy do not cross the relay boundary.

In **swarm** mode, several relays run in parallel under one shared leg budget and can continue from the best verified checkpoint. Checkpoints are shared across workers, while each leg still gets a fresh process, session, and workspace. The extension provides the orchestration, resource admission, serial and swarm runners, review and recording hooks, and Pi slash commands for running these campaigns.

## Swarm versus solo at a glance

![Animated comparison of mean normalized distance for solo relay and three-worker shared-checkpoint swarm over 24 evaluations, across all 64 confirmation trials](docs/assets/swarm-vs-solo.gif)

The animation plots the **mean running-best normalized distance** (lower is better) against evaluation cost for all 64 fresh confirmation trials. It is not a cherry-picked run: both lines are averages over seeds 40000–40063. The chart begins at evaluation 2 and uses a zoomed 0–0.45 y-axis so the late separation is visible; the omitted points at costs 0 and 1 are identical for both modes (1.000), and cost 2 starts both at 0.420. The footer shows the signed lead, defined as solo minus swarm, so positive values favor swarm. Target success tied, and swarm won the frozen aggregate rule only by a narrow AUC edge while paired trials were mixed; the clear positive result was swarm versus the independent fleet. See [Swarm versus solo confirmation](#swarm-versus-solo-confirmation).

## Install

```bash
git clone https://github.com/Lougarou/pi-relay-swarm.git
cd pi-relay-swarm
```

## Verify

```bash
node --test test/*.test.ts
node examples/fake-leg-demo.ts
node examples/pi-load-smoke.ts
node examples/pi-install-smoke.ts
node examples/pi-swarm-smoke.ts
```

The demo uses fake legs and spends no model credits. It runs three legs with verified scores `10 → 7 → 7 → 4`, checks that worker-only `tuning.js` never crosses a relay boundary, and writes the run to `.relay/demo/runs/<run-id>/`.

## Load the Pi extension

```bash
pi --no-extensions --extension "$PWD/src/index.ts"
```

Or install the local package with `pi install "$PWD"`.

Then use:

```text
/relay-run /absolute/path/to/relay.config.json
/relay-swarm-run /absolute/path/to/relay.config.json
/relay-continuous-run /absolute/path/to/relay.config.json
/relay-status
/relay-stop
```

- `/relay-run` is serial.
- `/relay-swarm-run` shares verified checkpoints across `maxParallelLegs` workers and applies `maxTotalLegs` as one global budget. It requires at least two workers.
- `/relay-continuous-run` is the shared continuous control. It preserves workspaces and resumes the same Pi session files, requires at least two workers, and currently requires `recorder: "null"`.

Copy `examples/relay.config.example.json` and edit its paths, objective, artifact allowlist, and evaluator. The evaluator must exit zero and print a JSON object containing a finite numeric `score`, optionally after diagnostic lines:

```json
{"score": 912.5}
```

## Behavior

- The orchestrator snapshots only explicit artifact files, evaluates the baseline, and stores content-hashed checkpoints.
- Relay legs get a new workspace, a fresh Pi process and session, a scrubbed environment, and wall-clock/turn/cost limits. Continuous legs preserve the workspace and resume the same session in a new process.
- The orchestrator independently runs the evaluator after each leg.
- Improvement continues from the latest checkpoint; a stall relays from the best verified checkpoint when sharing is enabled.
- `maxParallelLegs` is a hard admission ceiling. `maxTotalLegs` is global across a swarm, not a per-worker allowance.
- `resourceMode: "auto"` queues legs when CPU, memory, or disk reserves are insufficient. The current sampler uses host load average, free memory, and free disk; it is approximate and conservative, not cgroup enforcement.
- `reviewer: "model"` makes a fresh structured model call with no leg conversation or tools. `reviewer: "deterministic"` uses score progress only.
- `recorder: "kcap"` invokes kcap hooks from the parent after session discovery. It never loads kcap inside a leg and never requests memory injection. Recorder failures become manifest warnings rather than stopping the run.

## Optional kcap integration

kcap is **not required** to run `pi-relay-swarm`. The package has no kcap dependency, the default config uses `recorder: "null"`, and the demos and tests run without kcap.

When configured with `recorder: "kcap"`, the host-side `KcapRecorder` makes fresh relay sessions visible to kcap after each session file is discovered:

- It invokes the `kcap` CLI from the parent process for `session-start` and `session-end` hooks (`kcap hook --pi --event ... --file ... --cwd ... --reason ...`).
- It uses `kcap` from `PATH` or the optional `kcapPath` config value; the recorder timeout defaults to 10 seconds.
- It never loads kcap inside a worker leg. Workers still start with extensions/MCP disabled, `KCAP_*` variables scrubbed, and kcap-named extensions rejected.
- Recorder failures are written as manifest warnings and do not stop the run.
- Memory injection is never requested.
- Continuous swarm mode currently requires `recorder: "null"` because kcap lifecycle handling for a session resumed across legs is not implemented.

The core optimization loop does not call kcap; kcap is an optional, host-side recording and observability integration.

## Three-worker search experiment

```bash
node examples/search-swarm-experiment.ts
```

`EXPERIMENT.md` preregisters the landscape, controls, budget, and decision criteria. `EXPERIMENT_RESULTS.md` records the outcome: solo and swarm both succeeded in 24/24 trials, but solo had lower median evaluation cost (2 vs. 4). Sharing helped relative to the independent fleet (4 vs. 6), but the landscape was too easy to exercise multi-relay lock-in or long-horizon scaling.

## Distance-to-goal experiment

```bash
node examples/progress-experiment.ts
node examples/analyze-progress-repeats.ts
```

`PROGRESS_EXPERIMENT.md` preregisters six continuous/relay controls and distance-versus-cost metrics. `PROGRESS_REPEATS.md` summarizes three preserved repeats: relays reduced mean final distance and AUC in every repeat, but some paired trials favored continuous workers. Sharing improved AUC in 72/72 paired relay comparisons with zero losses. Exact medians varied with completion order; these are synthetic-worker results, not wall-clock or LLM-quality evidence.

## Swarm versus solo confirmation

`SWARM_SOLO_EXPERIMENT.md` preregisters a targeted 64-trial confirmation on fresh seeds 40000–40063; `SWARM_SOLO_RESULTS.md` preserves the actual outcome and paired comparisons.

- **Swarm versus solo:** the frozen aggregate rule favored swarm, but the practical result was mixed/negligible. Target success tied at 73.4%, mean normalized AUC was 0.2448 versus 0.2459, paired AUC results favored solo more often, and swarm had higher mean penalized cost.
- **Swarm versus independent fleet:** the positive result was clear. Target success was 73.4% versus 67.2%, mean normalized AUC was 0.2448 versus 0.3207, and swarm won the paired AUC comparison in 100% of trials.

The animation above uses the mean normalized-distance curves from this confirmation run. Its source data is `docs/assets/swarm-solo-curves.json`, derived from all 64 trials in `.relay/experiments/swarm-solo/results.json` (generated locally and gitignored). Regenerate the animation with `python3 scripts/render_swarm_solo_gif.py --raw .relay/experiments/swarm-solo/results.json` (requires ImageMagick); without `--raw`, the tracked curve data is used.

This is a pilot-selected synthetic existence proof, not evidence of universal swarm superiority, wall-clock speedup, or LLM reasoning quality. Reproduce with `node examples/swarm-solo-experiment.ts`.

## Related work and credit

This project is inspired by and credits Paradigm's **[Swarm Scaling Laws](https://www.paradigm.xyz/writing/swarm-scaling-laws)**, which distinguishes solos, fleets, swarms, and relays and reports that relays and swarms of relays can outperform solo and fleet agents under conditions involving lock-in and hard targets. The article itself credits Alana Goyal with coining the term “relay.”

Our confirmation is not a replication of that article's model-backed runs: it uses deterministic synthetic workers, explicit artifact-only handoff, and a disclosed pilot-selected landscape. This project is not affiliated with or endorsed by Paradigm.

## Public API

`src/api.ts` exports the config parser, serial and swarm orchestrators, runner factory, evaluators, reviewers, recorders, progress metrics, and public types. Programmatic users can select `serial-relay`, `swarm-relay`, or `swarm-continuous` with `createRelayRunner()` without using slash commands.

## Current limits

- Each Pi session owns an independent orchestrator and resource scheduler. Sessions cannot join one swarm or share a machine-wide resource lease.
- Continuous mode currently requires the null recorder. Recording one resumed session across multiple legs needs separate hook lifecycle handling.
- Relay `continue` starts another bounded leg from the latest checkpoint; continuous mode resumes the existing conversation.
- CPU/memory/disk admission does not enforce per-process quotas. Use cgroups, containers, or filesystem quotas for enforcement.
- Clean workspaces provide context isolation, not a security sandbox for untrusted code.
- The fake-leg demo and smoke tests do not make paid model requests. A real model-backed leg still needs an end-to-end run with a concrete evaluator.

## License

This project is licensed under [MITNC-1.0](LICENSE), the custom “MIT + NO CLAUDE” license. It provides MIT-style permissions except for Anthropic, PBC and its affiliates as defined in the license. GitHub may display this custom source-available license as “Other”.
