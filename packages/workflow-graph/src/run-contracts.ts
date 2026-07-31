import type { ID, ISODateTime } from "@societas/board-schema";

import type {
  WorkflowContextKind,
  WorkflowGraphDocument,
} from "./contracts.js";

export type WorkflowJsonValue =
  | null
  | boolean
  | number
  | string
  | WorkflowJsonValue[]
  | { [key: string]: WorkflowJsonValue };

export interface WorkflowRunPolicy {
  maxParallelism: number;
  maxAttemptsPerBlock: number;
}

export type WorkflowRerunMode = "local" | "downstream";

export interface WorkflowModelRoute {
  providerId: ID;
  modelId: ID;
  displayName: string;
}

export interface WorkflowReusedBlock {
  blockId: ID;
  sourceRunId: ID;
  sourceAttemptNumber?: number;
  outputs: WorkflowPortOutput[];
}

export interface WorkflowRunBranchLineage {
  branchId: ID;
  baseRunId: ID;
  rootBlockId: ID;
  rerunMode: WorkflowRerunMode;
  reusedBlocks: WorkflowReusedBlock[];
  modelRoute?: WorkflowModelRoute;
}

export interface WorkflowRun {
  runId: ID;
  projectId: ID;
  graphId: ID;
  graphVersion: number;
  policy: WorkflowRunPolicy;
  branch?: WorkflowRunBranchLineage;
  createdBy: ID;
  createdAt: ISODateTime;
}

export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface WorkflowContextValue {
  kind: WorkflowContextKind;
  value: WorkflowJsonValue;
}

export interface WorkflowPortOutput {
  portId: ID;
  context: WorkflowContextValue;
}

export interface WorkflowBlockRunError {
  code: string;
  message: string;
  retryable: boolean;
}

interface WorkflowRunEventBase {
  eventId: ID;
  runId: ID;
  sequence: number;
  observedAt: ISODateTime;
  eventHash: string;
}

export interface WorkflowRunStartedEvent extends WorkflowRunEventBase {
  type: "run_started";
}

export interface WorkflowBlockStartedEvent extends WorkflowRunEventBase {
  type: "block_started";
  blockId: ID;
  attemptNumber: number;
}

export interface WorkflowBlockSucceededEvent extends WorkflowRunEventBase {
  type: "block_succeeded";
  blockId: ID;
  attemptNumber: number;
  outputs: WorkflowPortOutput[];
}

export interface WorkflowBlockFailedEvent extends WorkflowRunEventBase {
  type: "block_failed";
  blockId: ID;
  attemptNumber: number;
  error: WorkflowBlockRunError;
}

export interface WorkflowRunCancelRequestedEvent extends WorkflowRunEventBase {
  type: "run_cancel_requested";
  requestedBy: ID;
}

export interface WorkflowRunCancelledEvent extends WorkflowRunEventBase {
  type: "run_cancelled";
}

export interface WorkflowRunSucceededEvent extends WorkflowRunEventBase {
  type: "run_succeeded";
}

export interface WorkflowRunFailedEvent extends WorkflowRunEventBase {
  type: "run_failed";
  reason: string;
}

export type WorkflowRunEvent =
  | WorkflowRunStartedEvent
  | WorkflowBlockStartedEvent
  | WorkflowBlockSucceededEvent
  | WorkflowBlockFailedEvent
  | WorkflowRunCancelRequestedEvent
  | WorkflowRunCancelledEvent
  | WorkflowRunSucceededEvent
  | WorkflowRunFailedEvent;

export type WorkflowRunEventInput = WorkflowRunEvent extends infer Event
  ? Event extends WorkflowRunEvent
    ? Omit<Event, "runId" | "sequence" | "eventHash">
    : never
  : never;

export type WorkflowBlockAttemptStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface WorkflowBlockAttemptSnapshot {
  attemptNumber: number;
  status: WorkflowBlockAttemptStatus;
  startedAt: ISODateTime;
  finishedAt?: ISODateTime;
  outputs?: WorkflowPortOutput[];
  error?: WorkflowBlockRunError;
}

export type WorkflowBlockRunStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface WorkflowBlockRunSnapshot {
  blockId: ID;
  status: WorkflowBlockRunStatus;
  attempts: WorkflowBlockAttemptSnapshot[];
  reusedFrom?: Omit<WorkflowReusedBlock, "blockId">;
}

export interface WorkflowRunSnapshot {
  run: WorkflowRun;
  status: WorkflowRunStatus;
  highWaterSequence: number;
  blocks: WorkflowBlockRunSnapshot[];
  startedAt?: ISODateTime;
  cancelRequestedAt?: ISODateTime;
  finishedAt?: ISODateTime;
  failureReason?: string;
}

export type WorkflowBranchDecisionKind = "promoted" | "discarded";

export interface WorkflowBranchDecision {
  decisionId: ID;
  projectId: ID;
  branchId: ID;
  runId: ID;
  decision: WorkflowBranchDecisionKind;
  decidedBy: ID;
  decidedAt: ISODateTime;
}

export interface DecideWorkflowBranchInput {
  decision: WorkflowBranchDecision;
  idempotencyKey: ID;
}

export interface WorkflowBranchDecisionStore {
  getDecision(projectId: ID, branchId: ID): Promise<WorkflowBranchDecision | undefined>;
  decide(input: DecideWorkflowBranchInput): Promise<WorkflowBranchDecision>;
}

export interface CreateWorkflowRunInput {
  run: WorkflowRun;
  idempotencyKey: ID;
}

export interface AppendWorkflowRunEventInput {
  projectId: ID;
  runId: ID;
  event: WorkflowRunEventInput;
}

export interface WorkflowGraphReader {
  getGraphRevision(
    projectId: ID,
    graphId: ID,
    version: number,
  ): Promise<WorkflowGraphDocument | undefined>;
}

export interface WorkflowRunStore {
  createRun(input: CreateWorkflowRunInput): Promise<WorkflowRunSnapshot>;
  getRunSnapshot(projectId: ID, runId: ID): Promise<WorkflowRunSnapshot | undefined>;
  listBranchRuns(projectId: ID, baseRunId: ID): Promise<WorkflowRunSnapshot[]>;
  listRunEvents(projectId: ID, runId: ID, afterSequence?: number): Promise<WorkflowRunEvent[]>;
  appendEvent(input: AppendWorkflowRunEventInput): Promise<WorkflowRunSnapshot>;
}

export interface WorkflowRunExecutionLease {
  leaseToken: ID;
  leaseVersion: number;
  owner: string;
  heartbeatAt: ISODateTime;
  expiresAt: ISODateTime;
}

export interface ClaimedWorkflowRun {
  snapshot: WorkflowRunSnapshot;
  lease: WorkflowRunExecutionLease;
}

export interface ClaimWorkflowRunInput {
  projectId: ID;
  owner: string;
  leaseToken: ID;
  now: ISODateTime;
  leaseUntil: ISODateTime;
}

export interface WorkflowRunExecutionFence {
  leaseToken: ID;
  leaseVersion: number;
}

export interface HeartbeatWorkflowRunInput extends WorkflowRunExecutionFence {
  projectId: ID;
  runId: ID;
  now: ISODateTime;
  leaseUntil: ISODateTime;
}

export interface AppendClaimedWorkflowRunEventInput
  extends AppendWorkflowRunEventInput, WorkflowRunExecutionFence {}

export interface ReleaseWorkflowRunInput extends WorkflowRunExecutionFence {
  projectId: ID;
  runId: ID;
}

export interface WorkflowRunExecutionStore extends WorkflowRunStore {
  claimRun(input: ClaimWorkflowRunInput): Promise<ClaimedWorkflowRun | undefined>;
  heartbeatRun(input: HeartbeatWorkflowRunInput): Promise<WorkflowRunExecutionLease>;
  appendClaimedEvent(input: AppendClaimedWorkflowRunEventInput): Promise<WorkflowRunSnapshot>;
  releaseRun(input: ReleaseWorkflowRunInput): Promise<void>;
}
