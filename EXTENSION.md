# Proper Pi extension packaging

## Goal

Make the relay and swarm runners usable from an ordinary Pi session without importing experiment scripts.

## Command surface

- `/relay-run <config.json>`: serial artifact-only relay orchestration.
- `/relay-swarm-run <config.json>`: shared-checkpoint parallel relay orchestration. Requires `maxParallelLegs >= 2`; `maxTotalLegs` is the global worker-leg budget.
- `/relay-continuous-run <config.json>`: shared-checkpoint continuous control. Preserves worker policy/workspace state and resumes the same Pi session files. Requires `maxParallelLegs >= 2` and `recorder: "null"`; kcap lifecycle handling for a session resumed across legs is not implemented yet.
- `/relay-status`: show active or most recent run state.
- `/relay-stop`: abort the active run.

All commands use the same validated JSON configuration, evaluator, reviewer, recorder, environment scrubbing, and leg limits. Worker legs still receive no kcap extension, MCP tools, configuration, or `KCAP_*` environment variables.

## Package surface

- Keep the package dependency-free apart from Pi's host-provided coding-agent package.
- Export the orchestrators, configuration parser, factory, and public types from `src/api.ts` for programmatic users.
- Include only runtime sources, documentation, and the example config in the package file list; experiments remain repository tools rather than auto-loaded extensions.
- Test command discovery, local installation, and a real three-worker run through Pi RPC using a fake Pi leg executable. The smoke test must verify global budget accounting, observed concurrency, clean handoff, and kcap environment scrubbing without making model requests. Continuous mode also has a two-process session-resume test.

## Scope boundary

Each Pi session owns an independent orchestrator and resource scheduler. This packaging does not create a central coordinator or allow multiple Pi sessions to join one swarm.
