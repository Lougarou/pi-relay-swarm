import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.ts";
import { CheckpointStore } from "./checkpoints.ts";
import { scrubEnvironment } from "./environment.ts";
import { hasReachedTarget, isImprovement } from "./evaluator.ts";
import { createRunId, ManifestStore } from "./manifest.ts";
import { buildLegPrompt, type OrchestratorDependencies } from "./orchestrator.ts";
import { ResourceScheduler, type ResourceLease } from "./resources/scheduler.ts";
import { sumUsage } from "./usage.ts";
import type {
  Candidate,
  LegRecord,
  RelayConfig,
  RelayRunSummary,
  RunManifest,
  RunStatus,
} from "./types.ts";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface SwarmOptions {
  continuous?: boolean;
  shareBest?: boolean;
}

export class SwarmOrchestrator {
  private readonly config: RelayConfig;
  private readonly dependencies: OrchestratorDependencies;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly continuous: boolean;
  private readonly shareBest: boolean;

  constructor(config: RelayConfig, dependencies: OrchestratorDependencies, options: SwarmOptions = {}) {
    this.config = config;
    this.dependencies = dependencies;
    this.now = dependencies.now ?? (() => new Date());
    this.createId = dependencies.createId ?? createRunId;
    this.continuous = options.continuous ?? false;
    this.shareBest = options.shareBest ?? true;
  }

  async run(signal?: AbortSignal): Promise<RelayRunSummary> {
    const runId = this.createId();
    const runDirectory = path.join(this.config.runDirectory, runId);
    await fs.mkdir(runDirectory, { recursive: true });
    const manifestStore = new ManifestStore(runDirectory);
    const checkpoints = new CheckpointStore(runDirectory);
    const scheduler = new ResourceScheduler(this.config, this.dependencies.sampler);
    const timestamp = () => this.now().toISOString();
    const workerCount = Math.min(this.config.maxParallelLegs, this.config.maxTotalLegs);
    const manifest: RunManifest = {
      schemaVersion: 1,
      runId,
      status: "running",
      config: this.config,
      createdAt: timestamp(),
      updatedAt: timestamp(),
      swarmSize: workerCount,
      workerCandidates: {},
      legs: [],
      warnings: [],
    };
    let saveQueue = Promise.resolve();
    const save = () => {
      manifest.updatedAt = timestamp();
      const content = `${JSON.stringify(manifest, null, 2)}\n`;
      saveQueue = saveQueue.then(() => writeFileAtomic(manifestStore.filePath, content));
      return saveQueue;
    };
    const recordSafely = async (method: "legStarted" | "legFinished", record: LegRecord) => {
      try {
        await this.dependencies.recorder[method](record);
      } catch (error) {
        manifest.warnings.push(`Recorder ${method} failed for ${record.legId}: ${errorMessage(error)}`);
        await save();
      }
    };
    const finish = async (status: RunStatus, stopReason: string): Promise<RelayRunSummary> => {
      manifest.status = status;
      manifest.stopReason = stopReason;
      await save();
      await saveQueue;
      return {
        runId,
        runDirectory,
        status: manifest.status,
        legs: manifest.legs.length,
        swarmSize: manifest.swarmSize,
        bestScore: manifest.bestCandidate?.score,
        bestCandidateId: manifest.bestCandidate?.id,
        usage: sumUsage(manifest.legs.map((leg) => leg.usage)),
        warnings: [...manifest.warnings],
        stopReason: manifest.stopReason,
      };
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
      manifest.initialCandidate = initial;
      manifest.bestCandidate = best;
      await save();
      if (hasReachedTarget(initial.score ?? Number.NaN, this.config.targetScore, this.config.evaluator.lowerIsBetter)) {
        return finish("completed", "target-reached-before-legs");
      }

      let startedLegs = 0;
      let outcome: { status: RunStatus; reason: string } | undefined;
      const tryStartLeg = () => {
        if (outcome || startedLegs >= this.config.maxTotalLegs) return false;
        startedLegs += 1;
        return true;
      };

      const runWorker = async (workerId: string, workerIndex: number) => {
        let current = initial;
        let loadedCandidateId = initial.id;
        let legNumber = 0;
        const variants = this.config.workerVariants;
        const variant = variants.length > 0 ? variants[workerIndex % variants.length] : undefined;
        const persistentWorkspace = path.join(runDirectory, "workspaces", workerId);
        const persistentSessionDirectory = path.join(runDirectory, "sessions", workerId);
        while (!outcome && tryStartLeg()) {
          legNumber += 1;
          const legId = this.createId();
          const record: LegRecord = {
            legId,
            workerId,
            workerVariant: variant?.name,
            status: "running",
            candidateId: current.id,
            scoreBefore: current.score,
            startedAt: timestamp(),
          };
          manifest.legs.push(record);
          manifest.workerCandidates![workerId] = current.id;
          await save();
          let lease: ResourceLease | undefined;
          let next = current;
          let startRecorded = false;

          try {
            lease = await scheduler.acquire(signal);
            // Refresh from the shared best after admission: another worker may
            // have improved it while this worker waited for a lease. Ties also
            // converge onto the shared checkpoint.
            if (this.shareBest && this.config.shareBestPolicy === "always" && best.id !== current.id) {
              const adopt = best.score !== undefined && (
                current.score === undefined ||
                !isImprovement(current.score, best.score, this.config.evaluator.lowerIsBetter)
              );
              if (adopt) {
                current = best;
                next = current;
                record.candidateId = current.id;
                record.scoreBefore = current.score;
                manifest.workerCandidates![workerId] = current.id;
                await save();
              }
            }
            const workspace = this.continuous
              ? persistentWorkspace
              : path.join(runDirectory, "workspaces", legId);
            record.workspace = workspace;
            if (!this.continuous || legNumber === 1) {
              await checkpoints.materialize(current, workspace);
            } else if (current.id !== loadedCandidateId) {
              await checkpoints.overlay(current, workspace);
            }
            loadedCandidateId = current.id;
            const sessionDirectory = this.continuous
              ? persistentSessionDirectory
              : path.join(runDirectory, "sessions", legId);
            await fs.mkdir(sessionDirectory, { recursive: true });
            const result = await this.dependencies.legRunner.run({
              runId,
              legId,
              workerId,
              sessionKey: this.continuous ? workerId : undefined,
              preservedWorkspace: this.continuous && legNumber > 1,
              continuousWorker: this.continuous,
              workerLegNumber: legNumber,
              candidate: current,
              workspace,
              sessionDirectory,
              prompt: buildLegPrompt(this.config, current, legNumber, {
                workerId,
                variantName: variant?.name,
                variantInstructions: variant?.instructions,
              }),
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
            loadedCandidateId = candidate.id;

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
            if (record.review.action === "relay" && this.shareBest) next = best;
            if (!outcome && hasReachedTarget(
              evaluation.score,
              this.config.targetScore,
              this.config.evaluator.lowerIsBetter,
            )) {
              outcome = { status: "completed", reason: "target-reached" };
            } else if (!outcome && record.review.action === "stop") {
              outcome = { status: "completed", reason: "reviewer-stop" };
            }
          } catch (error) {
            record.status = signal?.aborted || (error instanceof Error && error.name === "AbortError")
              ? "aborted"
              : "failed";
            record.error = errorMessage(error);
            if (!outcome) outcome = { status: record.status, reason: record.error };
          } finally {
            record.finishedAt = timestamp();
            lease?.release();
            if (record.session) {
              if (!startRecorded) {
                startRecorded = true;
                await recordSafely("legStarted", record);
              }
              await recordSafely("legFinished", record);
            }
            manifest.bestCandidate = best;
            manifest.workerCandidates![workerId] = next.id;
            await save();
          }

          current = next;
        }
      };

      await Promise.all(Array.from({ length: workerCount }, (_, index) =>
        runWorker(`worker-${index + 1}`, index),
      ));
      return finish(outcome?.status ?? "completed", outcome?.reason ?? "max-total-legs");
    } catch (error) {
      const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
      const message = errorMessage(error);
      manifest.warnings.push(message);
      return finish(aborted ? "aborted" : "failed", message);
    }
  }
}
