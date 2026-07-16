import type { AgentTask, CandidateRevision } from "@societas/agent-contracts";
import type { BoardDocument, BoardTransaction } from "@societas/board-schema";
import type {
  AppendCandidateRevisionInput,
  CandidateRevisionDraft,
  CreateCandidateSetInput,
} from "@societas/candidate-store";
import type {
  BoardSnapshotRecord,
  CommitBoardTransactionInput,
  IdempotencyRecord,
  OutboxEvent,
} from "@societas/persistence-ports";

export const UTC_TIMESTAMP = "2026-07-16T00:00:00.000Z";
export const OFFSET_TIMESTAMP = "2026-07-15T20:00:00.000-04:00";

export function boardDocument(
  boardRevision: number,
  boardId = "board-1",
  timestamp = UTC_TIMESTAMP,
): BoardDocument {
  return {
    id: boardId,
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision,
    contextRevisionId: "context-1",
    elements: {},
    orderByParent: { root: [] },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function boardSnapshot(
  sequence: number,
  boardId = "board-1",
  suffix = "a",
  timestamp = UTC_TIMESTAMP,
): BoardSnapshotRecord {
  return {
    snapshotId: `snapshot-${boardId}-${sequence}-${suffix}`,
    boardId,
    boardSequence: sequence,
    document: boardDocument(sequence, boardId, timestamp),
    contentHash: `hash-${boardId}-${sequence}-${suffix}`,
    createdAt: timestamp,
    verified: true,
  };
}

export function boardTransaction(
  sequence: number,
  boardId = "board-1",
  suffix = "a",
  timestamp = UTC_TIMESTAMP,
): BoardTransaction {
  return {
    transactionId: `transaction-${boardId}-${sequence}-${suffix}`,
    boardId,
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: `key-${boardId}-${sequence}-${suffix}`,
    preconditions: [],
    operations: [],
    beforeBoardRevision: sequence - 1,
    afterBoardRevision: sequence,
    createdArtifactRevisionIds: [],
    acceptedAt: timestamp,
    boardSequence: sequence,
  };
}

export function idempotencyRecord(
  sequence: number,
  boardId = "board-1",
  suffix = "a",
  timestamp = UTC_TIMESTAMP,
  result: IdempotencyRecord["result"] = {
    transactionId: `transaction-${boardId}-${sequence}-${suffix}`,
  },
): IdempotencyRecord {
  return {
    scope: {
      tenantId: "tenant-1",
      actorId: "actor-1",
      operation: "board-command",
      boardId,
    },
    idempotencyKey: `key-${boardId}-${sequence}-${suffix}`,
    requestHash: `request-${boardId}-${sequence}-${suffix}`,
    result,
    createdAt: timestamp,
  };
}

export function outboxEvent(
  sequence: number,
  boardId = "board-1",
  suffix = "a",
  timestamp = UTC_TIMESTAMP,
  payload: OutboxEvent["payload"] = {
    transactionId: `transaction-${boardId}-1-${suffix}`,
  },
): OutboxEvent {
  return {
    eventId: `event-${boardId}-${sequence}-${suffix}`,
    sequence,
    eventType: "board.transaction.accepted.v1",
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId,
    actorId: "actor-1",
    correlationId: `correlation-${boardId}-${suffix}`,
    causationId: `command-${boardId}-${suffix}`,
    payload,
    createdAt: timestamp,
  };
}

export function boardBundle(
  sequence: number,
  boardId = "board-1",
  suffix = "a",
  timestamp = UTC_TIMESTAMP,
  outboxSequence = sequence,
): CommitBoardTransactionInput {
  return {
    snapshot: boardSnapshot(sequence, boardId, suffix, timestamp),
    transaction: boardTransaction(sequence, boardId, suffix, timestamp),
    idempotencyRecord: idempotencyRecord(sequence, boardId, suffix, timestamp),
    outboxEvent: outboxEvent(outboxSequence, boardId, suffix, timestamp),
  };
}

export function agentTask(taskId = "task-1", boardId = "board-1"): AgentTask {
  return {
    id: taskId,
    projectId: "project-1",
    boardId,
    actorId: "actor-1",
    capability: "generate",
    structuredIntent: { goal: "contract" },
    selectionProjection: {
      selectedElementIds: [],
      pinnedContextRevisionId: "context-1",
      allowedOperationTypes: ["createElement"],
    },
    contextRevisionId: "context-1",
    baseBoardRevision: 0,
    visibility: "private",
    status: "running",
    createdAt: UTC_TIMESTAMP,
  };
}

export function createCandidateInput(
  candidateSetId = "set-1",
  creatorActorId = "actor-1",
  idempotencyKey = `create-${candidateSetId}`,
  requestHash = `hash-${candidateSetId}`,
  baseBoardSequence = 3,
): CreateCandidateSetInput {
  return {
    id: candidateSetId,
    taskId: `task-${candidateSetId}`,
    creatorActorId,
    baseSnapshotId: `snapshot-${candidateSetId}`,
    baseBoardSequence,
    completeness: "complete",
    previewModeHint: "overlay",
    idempotencyKey,
    requestHash,
  };
}

export function candidateRevisionDraft(
  revisionId = "revision-1",
  taskId = "task-set-1",
): CandidateRevisionDraft {
  return {
    id: revisionId,
    proposedOperations: [
      { operationId: `operation-${revisionId}`, schemaVersion: 1, type: "createElement" } as never,
    ],
    proposedArtifactRevisions: [],
    preconditions: [],
    previewRefs: [],
    validation: { status: "valid", messages: [] },
    provenance: {
      source: "agent-apply",
      taskId,
      attemptId: `attempt-${revisionId}`,
      providerId: "provider-1",
      modelOrAgentId: "model-1",
    },
  };
}

export function appendCandidateInput(
  candidateSetId = "set-1",
  revisionId = "revision-1",
  actorId = "actor-1",
  idempotencyKey = `append-${candidateSetId}-${revisionId}`,
  requestHash = `hash-${candidateSetId}-${revisionId}`,
): AppendCandidateRevisionInput {
  return {
    candidateSetId,
    actorId,
    idempotencyKey,
    requestHash,
    revision: candidateRevisionDraft(revisionId, `task-${candidateSetId}`),
  };
}

export function candidateRevisionPayload(
  revision: CandidateRevision,
): CandidateRevision {
  return structuredClone(revision);
}
