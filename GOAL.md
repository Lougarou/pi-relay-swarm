# Pi Relay Swarm — draft goal

Build an independent Pi extension that runs artifact-only relay optimization. The relay core must not depend on kcap. Workers must receive a clean workspace and must not receive kcap tools, configuration, credentials, or environment variables.

## Draft outcome

A user can provide an objective, an evaluator command, an explicit artifact allowlist, and a run budget. The orchestrator then runs bounded legs, verifies each result with the evaluator, checkpoints the artifact, and starts a fresh leg from the selected checkpoint when progress stalls.

## Requirements

- Use a fresh Pi process and persistent session for each leg.
- Materialize each workspace only from explicit, allowlisted artifact files.
- Store run state, checkpoints, sessions, and logs outside the leg workspace.
- Verify scores with the orchestrator rather than trusting worker claims.
- Keep leg execution, review, recording, and resource sampling behind interfaces.
- Provide null and host-side kcap recorder implementations; never load kcap inside a leg.
- Provide deterministic and fresh structured-model reviewer implementations.
- Enforce a user-defined maximum parallel-leg count and total-leg count.
- Support manual and resource-aware admission using CPU, memory, and disk reserves.
- Treat resource limits as admission control, not as a claim of security isolation.

## Draft non-goals

- Hosted kcap orchestration or changes to the kcap repository.
- Automatic worktree pruning or deletion of recorded evidence.
- Parallel swarm execution in the first vertical slice.
- Paid model calls in tests or the local demonstration.
- A security sandbox for untrusted generated code.

## Success criteria

- The dependency-free core tests pass with Node's built-in test runner.
- A fake-leg demonstration completes multiple relays, improves a verified score, and produces a manifest and clean checkpoints.
- The demonstration shows that artifact-only handoff excludes worker-only files.
- Resource admission respects the user's hard concurrency ceiling and queues when reserves are insufficient.
- The Pi extension loads and exposes its commands without making a model request.
