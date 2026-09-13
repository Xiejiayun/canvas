import type {
  AgentAttempt,
  AgentTask,
  CandidateSet,
  SelectionProjection,
} from "@societas/agent-contracts";
import type { DurableAgentTask, DurableTaskAttempt } from "@societas/agent-lifecycle";
import type {
  IdempotencyScope,
  OutboxEvent,
  OutboxEventDraft,
} from "@societas/persistence-ports";

export interface AgentLifecycleTransportRequest {
  method: string;
  path: string;
  body?: unknown;
}

export interface CreateAgentTaskBody {
  capability: string;
  structuredIntent: Record<string, unknown>;
  rawPromptRef?: string;
  selectionProjection: SelectionProjection;
  contextRevisionId: string;
  designSystemRevisionId?: string;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  idempotencyKey: string;
}

export type DecodedAgentLifecycleRequest =
  | { kind: "create"; boardId: string; body: CreateAgentTaskBody }
  | { kind: "read"; boardId: string; taskId: string }
  | {
      kind: "events";
      boardId: string;
      taskId: string;
      afterSequence?: number;
    }
  | { kind: "candidateSets"; boardId: string; taskId: string }
  | {
      kind: "retry";
      boardId: string;
      taskId: string;
      expectedVersion: number;
    }
  | {
      kind: "cancel";
      boardId: string;
      taskId: string;
      expectedVersion: number;
    };

export interface CreateQueuedTaskCommand {
  tenantId: string;
  task: AgentTask;
  attempt: AgentAttempt;
  queuedAt: string;
  idempotencyScope: IdempotencyScope;
  idempotencyKey: string;
  requestHash: string;
  outboxEvent: OutboxEventDraft;
}

export interface RetryTaskCommand {
  expectedVersion: number;
  now: string;
  freshAttempt: AgentAttempt;
  outboxEvent: OutboxEventDraft;
}

export interface CancelTaskCommand {
  expectedVersion: number;
  now: string;
  outboxEvent: OutboxEventDraft;
}

export interface AgentLifecycleTransportFacade {
  createQueuedTask(input: CreateQueuedTaskCommand): Promise<DurableTaskAttempt>;
  getCurrentTaskAttempt(taskId: string): Promise<DurableTaskAttempt | undefined>;
  listTaskEventsAfter(taskId: string, afterSequence?: number): Promise<OutboxEvent[]>;
  listCandidateSetsForTask(taskId: string, actorId: string): Promise<CandidateSet[]>;
  retryTask(taskId: string, input: RetryTaskCommand): Promise<DurableTaskAttempt>;
  cancelTask(taskId: string, input: CancelTaskCommand): Promise<DurableTaskAttempt>;
}

export interface AgentLifecycleCreateDeps {
  tenantId: string;
  projectId: string;
  agentActorId: string;
  requestedByActorId?: string;
  taskId: string;
  attemptId: string;
  now: string;
  providerId: string;
  modelOrAgentId: string;
  capabilityContractVersion: string;
  inputProjectionHash: string;
  canonicalRequestHash: string;
  idempotencyScope: IdempotencyScope;
  outboxEvent: OutboxEventDraft;
}

export interface AgentLifecycleRetryDeps {
  now: string;
  freshAttempt: AgentAttempt;
  outboxEvent: OutboxEventDraft;
}

export interface AgentLifecycleCancelDeps {
  now: string;
  outboxEvent: OutboxEventDraft;
}

export interface AgentLifecycleTrustedDeps {
  callerActorId: string;
  authorizeBoard(boardId: string): boolean;
  authorizeTask(task: DurableAgentTask): boolean;
  create?: AgentLifecycleCreateDeps;
  retry?: AgentLifecycleRetryDeps;
  cancel?: AgentLifecycleCancelDeps;
}

export interface AgentLifecycleTransportPorts {
  facade: AgentLifecycleTransportFacade;
  depsFor(request: DecodedAgentLifecycleRequest): AgentLifecycleTrustedDeps;
}

export interface AgentLifecycleRejectionBody {
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface AgentLifecycleSuccessResponse {
  statusCode: 200;
  body:
    | { taskAttempt: DurableTaskAttempt }
    | { events: OutboxEvent[]; nextAfterSequence: number | null }
    | { candidateSets: CandidateSet[] };
}

export interface AgentLifecycleErrorResponse {
  statusCode: 400 | 404 | 409 | 422 | 500;
  body: { rejection: AgentLifecycleRejectionBody };
}

export type AgentLifecycleTransportResponse =
  | AgentLifecycleSuccessResponse
  | AgentLifecycleErrorResponse;
