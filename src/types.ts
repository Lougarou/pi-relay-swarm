export type ResourceMode = "manual" | "auto";
export type RunStatus = "running" | "completed" | "failed" | "aborted";
export type LegStatus = "running" | "completed" | "failed" | "aborted";
export type ReviewAction = "continue" | "relay" | "stop";

export interface ResourceReserve {
  cpuCores: number;
  memoryBytes: number;
  diskBytes: number;
}

export type ScoreAggregate = "median" | "mean" | "min" | "max";

export interface EvaluatorConfig {
  command: string;
  args: string[];
  timeoutMs: number;
  lowerIsBetter: boolean;
  repeat?: number;
  aggregate?: ScoreAggregate;
}

export interface WorkerVariant {
  name: string;
  instructions: string;
}

export interface PiLegConfig {
  cliPath: string;
  agentDir?: string;
  model?: string;
  tools: string[];
  extensionPaths: string[];
  maxTurns: number;
  maxCostUsd?: number;
}

export interface RelayConfig {
  objective: string;
  sourceWorkspace: string;
  runDirectory: string;
  artifactPaths: string[];
  evaluator: EvaluatorConfig;
  workerVariants: WorkerVariant[];
  shareBestPolicy: "relay" | "always";
  targetScore?: number;
  maxParallelLegs: number;
  maxTotalLegs: number;
  legTimeoutMs: number;
  resourceMode: ResourceMode;
  perLegReserve: ResourceReserve;
  hostHeadroom: ResourceReserve;
  resourcePollIntervalMs: number;
  environmentAllowlist: string[];
  reviewer: "deterministic" | "model";
  recorder: "null" | "kcap";
  kcapPath?: string;
  pi: PiLegConfig;
}

export interface ArtifactFile {
  path: string;
  sha256: string;
  size: number;
  mode: number;
}

export interface Candidate {
  id: string;
  artifactHash: string;
  createdAt: string;
  files: ArtifactFile[];
  score?: number;
}

export interface LegSessionInfo {
  sessionId: string;
  sessionFile: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

export interface LegRequest {
  runId: string;
  legId: string;
  workerId?: string;
  sessionKey?: string;
  preservedWorkspace?: boolean;
  continuousWorker?: boolean;
  workerLegNumber?: number;
  candidate: Candidate;
  workspace: string;
  sessionDirectory: string;
  prompt: string;
  timeoutMs: number;
  environment: Record<string, string>;
  onSessionReady?: (session: LegSessionInfo) => Promise<void>;
}

export interface LegResult {
  status: Exclude<LegStatus, "running">;
  session?: LegSessionInfo;
  output: string;
  usage?: Usage;
  error?: string;
}

export interface LegRunner {
  run(request: LegRequest, signal?: AbortSignal): Promise<LegResult>;
}

export interface Evaluation {
  score: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  scores?: number[];
}

export interface Evaluator {
  evaluate(workspace: string, signal?: AbortSignal): Promise<Evaluation>;
}

export interface LegRecord {
  legId: string;
  workerId?: string;
  workerVariant?: string;
  status: LegStatus;
  candidateId: string;
  workspace?: string;
  artifactHash?: string;
  scoreBefore?: number;
  scoreAfter?: number;
  session?: LegSessionInfo;
  usage?: Usage;
  review?: ReviewDecision;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface ReviewEvidence {
  objective: string;
  targetScore?: number;
  lowerIsBetter: boolean;
  current: LegRecord;
  history: LegRecord[];
}

export interface ReviewDecision {
  action: ReviewAction;
  stuck: boolean;
  reason: string;
  evidence: string[];
}

export interface Reviewer {
  review(evidence: ReviewEvidence): Promise<ReviewDecision>;
}

export interface Recorder {
  legStarted(record: LegRecord): Promise<void>;
  legFinished(record: LegRecord): Promise<void>;
}

export interface RunManifest {
  schemaVersion: 1;
  runId: string;
  status: RunStatus;
  config: RelayConfig;
  createdAt: string;
  updatedAt: string;
  initialCandidate?: Candidate;
  bestCandidate?: Candidate;
  currentCandidateId?: string;
  swarmSize?: number;
  workerCandidates?: Record<string, string>;
  legs: LegRecord[];
  warnings: string[];
  stopReason?: string;
}

export interface ResourceSample {
  availableCpuCores: number;
  availableMemoryBytes: number;
  availableDiskBytes: number;
}

export interface ResourceSampler {
  sample(): Promise<ResourceSample>;
}

export interface RelayRunSummary {
  runId: string;
  runDirectory: string;
  status: RunStatus;
  legs: number;
  swarmSize?: number;
  bestScore?: number;
  bestCandidateId?: string;
  usage?: Usage;
  warnings: string[];
  stopReason?: string;
}
