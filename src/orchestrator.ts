import fs from "node:fs/promises";
import path from "node:path";
import { CheckpointStore } from "./checkpoints.ts";
import { scrubEnvironment } from "./environment.ts";
import { hasReachedTarget, isImprovement } from "./evaluator.ts";
import { createRunId, ManifestStore } from "./manifest.ts";
import { ResourceScheduler } from "./resources/scheduler.ts";
import { sumUsage } from "./usage.ts";
import type {
  Candidate,
  LegRecord,
  LegRunner,
  RelayConfig,
  RelayRunSummary,
  Recorder,
  ResourceSampler,
  Reviewer,
  RunManifest,
  RunStatus,
  Evaluator,
} from "./types.ts";

export interface OrchestratorDependencies {
  legRunner: LegRunner;
  evaluator: Evaluator;
  reviewer: Reviewer;
  recorder: Recorder;
  sampler: ResourceSampler;
  now?: () => Date;
  createId?: () => string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarize(manifest: RunManifest, runDirectory: string): RelayRunSummary {
  return {
    runId: manifest.runId,
    runDirectory,
    status: manifest.status,
    legs: manifest.legs.length,
    bestScore: manifest.bestCandidate?.score,
    bestCandidateId: manifest.bestCandidate?.id,
    usage: sumUsage(manifest.legs.map((leg) => leg.usage)),
    warnings: [...manifest.warnings],
    stopReason: manifest.stopReason,
  };
}

export interface LegPromptContext {
  workerId?: string;
  variantName?: string;
  variantInstructions?: string;
}

export function buildLegPrompt(
  config: RelayConfig,
  candidate: Candidate,
  legNumber: number,
  context: LegPromptContext = {},
): string {
  const roleLines = context.variantName
    ? [
        `Worker variant: ${context.variantName}`,
        `Worker focus: ${context.variantInstructions ?? ""}`,
        "",
      ]
    : [];
  return [
    `You are leg ${legNumber} of a bounded relay optimization run.`,
    context.workerId ? `Worker: ${context.workerId}` : "",
    "",
    ...roleLines,
    `Objective: ${config.objective}`,
    `Inherited verified score: ${candidate.score ?? "unknown"}`,
    `Target score: ${config.targetScore ?? "none"}`,
    `Score direction: ${config.evaluator.lowerIsBetter ? "lower is better" : "higher is better"}`,
    "",
    "Modify only these allowlisted artifact files:",
    ...config.artifactPaths.map((item) => `- ${item}`),
    "",
    `Evaluator command: ${JSON.stringify([config.evaluator.command, ...config.evaluator.args])}`,
    "Run the evaluator from the workspace before claiming a score. The orchestrator will independently evaluate the artifact after this leg.",
    "Stop when you reach a useful checkpoint, exhaust the leg budget, or stop making progress.",
    "Do not access kcap, parent sessions, run state, or files outside this workspace. Worker-only files are not included in the next handoff.",
  ].join("\n");
}

export class RelayOrchestrator {
  private readonly config: RelayConfig;
  private readonly dependencies: OrchestratorDependencies;
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(config: RelayConfig, dependencies: OrchestratorDependencies) {
    this.config = config;
    this.dependencies = dependencies;
    this.now = dependencies.now ?? (() => new Date());
    this.createId = dependencies.createId ?? createRunId;
  }

  async run(signal?: AbortSignal): Promise<RelayRunSummary> {
    const runId = this.createId();
    const runDirectory = path.join(this.config.runDirectory, runId);
    await fs.mkdir(runDirectory, { recursive: true });
    const manifestStore = new ManifestStore(runDirectory);
    const checkpoints = new CheckpointStore(runDirectory);
    const scheduler = new ResourceScheduler(this.config, this.dependencies.sampler);
    const timestamp = () => this.now().toISOString();
    const manifest: RunManifest = {
      schemaVersion: 1,
      runId,
      status: "running",
      config: this.config,
      createdAt: timestamp(),
      updatedAt: timestamp(),
      legs: [],
      warnings: [],
    };
    const save = async () => {
      manifest.updatedAt = timestamp();
      await manifestStore.create(manifest);
    };
    const recordSafely = async (method: "legStarted" | "legFinished", record: LegRecord) => {
      try {
        await this.dependencies.recorder[method](record);
      } catch (error) {
        manifest.warnings.push(`Recorder ${method} failed for ${record.legId}: ${errorMessage(error)}`);
        await save();
      }
    };
    const finish = async (status: RunStatus, stopReason: string) => {
      manifest.status = status;
      manifest.stopReason = stopReason;
      await save();
      return summarize(manifest, runDirectory);
    };

    await save();

    try {
      const baselineLease = await scheduler.acquire(signal);
      let initial: Candidate;
      try {
        const seed = await checkpoints.createCandidate({
          id: "seed",
          sourceWorkspace: this.config.sourceWorkspace,
          artifactPaths: this.config.artifactPaths,
          createdAt: timestamp(),
        });
        const seedWorkspace = path.join(runDirectory, "workspaces", "initial");
        await checkpoints.materialize(seed, seedWorkspace);
        const evaluation = await this.dependencies.evaluator.evaluate(seedWorkspace, signal);
        initial = await checkpoints.createCandidate({
          id: "initial",
          sourceWorkspace: seedWorkspace,
          artifactPaths: this.config.artifactPaths,
          score: evaluation.score,
          createdAt: timestamp(),
        });
      } finally {
        baselineLease.release();
      }

      let best = initial;
      let current = initial;
      manifest.initialCandidate = initial;
      manifest.bestCandidate = best;
      manifest.currentCandidateId = current.id;
      await save();

      if (hasReachedTarget(initial.score ?? Number.NaN, this.config.targetScore, this.config.evaluator.lowerIsBetter)) {
        return finish("completed", "target-reached-before-legs");
      }

      let outcome: { status: RunStatus; reason: string } | undefined;
      for (let legNumber = 1; legNumber <= this.config.maxTotalLegs; legNumber += 1) {
        const lease = await scheduler.acquire(signal);
        const legId = this.createId();
        const record: LegRecord = {
          legId,
          status: "running",
          candidateId: current.id,
          scoreBefore: current.score,
          startedAt: timestamp(),
        };
        manifest.legs.push(record);
        manifest.currentCandidateId = current.id;
        await save();
        let next = current;
        let startRecorded = false;

        try {
          const workspace = path.join(runDirectory, "workspaces", legId);
          record.workspace = workspace;
          await checkpoints.materialize(current, workspace);
          const sessionDirectory = path.join(runDirectory, "sessions", legId);
          await fs.mkdir(sessionDirectory, { recursive: true });
          const result = await this.dependencies.legRunner.run({
            runId,
            legId,
            candidate: current,
            workspace,
            sessionDirectory,
            prompt: buildLegPrompt(this.config, current, legNumber),
            timeoutMs: this.config.legTimeoutMs,
            environment: scrubEnvironment(process.env, this.config.environmentAllowlist),
            onSessionReady: async (session) => {
              record.session = session;
              await save();
              if (!startRecorded) {
                startRecorded = true;
                await recordSafely("legStarted", record);
              }
            },
          }, signal);

          record.session = result.session ?? record.session;
          record.usage = result.usage;
          record.status = result.status;
          if (result.status !== "completed") {
            throw new Error(result.error ?? `Leg ended with status ${result.status}`);
          }

          const evaluation = await this.dependencies.evaluator.evaluate(workspace, signal);
          const candidate = await checkpoints.createCandidate({
            id: legId,
            sourceWorkspace: workspace,
            artifactPaths: this.config.artifactPaths,
            score: evaluation.score,
            createdAt: timestamp(),
          });
          record.artifactHash = candidate.artifactHash;
          record.scoreAfter = evaluation.score;
          record.status = "completed";
          next = candidate;

          if (best.score === undefined || isImprovement(
            evaluation.score,
            best.score,
            this.config.evaluator.lowerIsBetter,
          )) {
            best = candidate;
            manifest.bestCandidate = best;
          }

          record.review = await this.dependencies.reviewer.review({
            objective: this.config.objective,
            targetScore: this.config.targetScore,
            lowerIsBetter: this.config.evaluator.lowerIsBetter,
            current: record,
            history: [...manifest.legs],
          });
          if (record.review.action === "relay") next = best;
          if (hasReachedTarget(
            evaluation.score,
            this.config.targetScore,
            this.config.evaluator.lowerIsBetter,
          )) {
            outcome = { status: "completed", reason: "target-reached" };
          } else if (record.review.action === "stop") {
            outcome = { status: "completed", reason: "reviewer-stop" };
          }
        } catch (error) {
          record.status = signal?.aborted || (error instanceof Error && error.name === "AbortError")
            ? "aborted"
            : "failed";
          record.error = errorMessage(error);
          outcome = { status: record.status, reason: record.error };
        } finally {
          record.finishedAt = timestamp();
          lease.release();
          if (record.session) {
            if (!startRecorded) {
              startRecorded = true;
              await recordSafely("legStarted", record);
            }
            await recordSafely("legFinished", record);
          }
          manifest.bestCandidate = best;
          manifest.currentCandidateId = next.id;
          await save();
        }

        current = next;
        if (outcome) break;
      }

      return finish(outcome?.status ?? "completed", outcome?.reason ?? "max-total-legs");
    } catch (error) {
      const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
      const message = errorMessage(error);
      manifest.warnings.push(message);
      return finish(aborted ? "aborted" : "failed", message);
    }
  }
}
