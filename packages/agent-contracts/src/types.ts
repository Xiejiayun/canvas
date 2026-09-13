// MVP-0 Agent task/attempt/candidate contracts (DESIGN.md §9.1). These describe
// the non-canonical Agent flow: an AgentTask projects capability-scoped context,
// attempts execute against a provider, and CandidateSets/CandidateRevisions hold
// proposed (never canonical) changes that require an explicit apply.
//
// Two hard invariants are encoded structurally here and enforced at runtime by the
// validators:
//   1. An Agent has NO canonical write authority — a CandidateRevision only carries
//      *proposed* operations/artifact revisions and server-owned preconditions; it
//      is not a BoardTransaction and cannot mutate the board on its own.
//   2. A candidate must reference the base it was computed against — a CandidateSet
//      pins baseSnapshotId + baseBoardSequence so apply can re-check preconditions
//      against the current board.
//
// ID/ISODateTime/BoardOperation/Precondition are reused from board-schema so that
// "proposed operations" are exactly the canonical operation shape apply will run.

import type {
  ID,
  ISODateTime,
  BoardOperation,
  Precondition,
} from "@societas/board-schema";

// Where a proposed change came from. MVP-0 keeps this minimal but always records
// whether the origin was an agent apply vs. a human, plus the task/attempt lineage.
export interface Provenance {
  source: "agent-apply" | "human" | "system";
  taskId?: ID;
  attemptId?: ID;
  providerId?: string;
  modelOrAgentId?: string;
}

export interface ValidationResult {
  status: "valid" | "invalid" | "needs_rebase";
  messages: string[];
}

// Capability-scoped selection projection (DESIGN.md §9.2). It carries only the
// selected Board and semantic identities, pinned revisions, and the allowlisted
// operation set the capability may propose; the full document is never included.
export interface SelectionProjection {
  selectedElementIds: ID[];
  selectedArtifactRevisionId?: ID;
  selectedPageId?: ID;
  selectedSemanticObjectIds?: ID[];
  pinnedContextRevisionId: ID;
  pinnedDesignSystemRevisionId?: ID;
  allowedOperationTypes: string[];
}

// An artifact revision an Agent proposes but has not materialized. It references
// (does not embed) the base artifact and revision it derives from; formal revisions
// are only created on apply from a capability-scoped staged payload.
export interface ProposedArtifactRevision {
  proposedRevisionId: ID;
  artifactId: ID;
  baseArtifactRevisionId?: ID;
  recipeKind: string;
  contentHash: string;
}

export type AgentTaskStatus =
  | "created"
  | "planning"
  | "queued"
  | "running"
  | "ready"
  | "ready_with_partial_candidates"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface AgentTask {
  id: ID;
  projectId: ID;
  boardId: ID;
  actorId: ID;
  /** Authenticated human/account that requested this task; assigned by the server, never the request body. */
  requestedByActorId?: ID;
  capability: string;
  structuredIntent: Record<string, unknown>;
  rawPromptRef?: ID;
  selectionProjection: SelectionProjection;
  contextRevisionId: ID;
  designSystemRevisionId?: ID;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  status: AgentTaskStatus;
  createdAt: ISODateTime;
}

export type AgentAttemptStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "cancelled";

export interface AgentAttempt {
  id: ID;
  taskId: ID;
  attemptNumber: number;
  providerId: string;
  modelOrAgentId: string;
  capabilityContractVersion: string;
  status: AgentAttemptStatus;
  inputProjectionHash: string;
  outputManifestHash?: string;
  startedAt?: ISODateTime;
  finishedAt?: ISODateTime;
}

export interface CandidateRevision {
  id: ID;
  candidateSetId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  proposedOperations: BoardOperation[];
  proposedArtifactRevisions: ProposedArtifactRevision[];
  preconditions: Precondition[];
  previewRefs: ID[];
  validation: ValidationResult;
  provenance: Provenance;
}

export type CandidateSetState =
  | "draft"
  | "ready"
  | "discarded"
  | "applied"
  | "expired";

export interface CandidateSet {
  id: ID;
  taskId: ID;
  baseSnapshotId: ID;
  baseBoardSequence: number;
  visibility: "private" | "shared";
  completeness: "complete" | "partial";
  previewModeHint: "overlay" | "preview-branch";
  state: CandidateSetState;
  revisionIds: ID[];
}
