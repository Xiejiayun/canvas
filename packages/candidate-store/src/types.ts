import type {
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

export interface CreateCandidateSetInput {
  id: ID;
  taskId: ID;
  creatorActorId: ID;
  baseSnapshotId: ID;
  baseBoardSequence: number;
  completeness: CandidateSet["completeness"];
  previewModeHint: CandidateSet["previewModeHint"];
  idempotencyKey: string;
  requestHash: string;
}

export type CandidateRevisionDraft = Omit<
  CandidateRevision,
  "candidateSetId" | "revisionNumber" | "parentRevisionId"
>;

export interface AppendCandidateRevisionInput {
  candidateSetId: ID;
  actorId: ID;
  idempotencyKey: string;
  requestHash: string;
  revision: CandidateRevisionDraft;
}

export interface TransitionCandidateSetInput {
  candidateSetId: ID;
  actorId: ID;
  targetState: Exclude<CandidateSet["state"], "draft">;
}

export interface ShareCandidateSetInput {
  candidateSetId: ID;
  actorId: ID;
}

export interface CandidateStore {
  createCandidateSet(input: unknown): Promise<CandidateSet>;
  appendCandidateRevision(input: unknown): Promise<CandidateRevision>;
  transitionCandidateSet(input: unknown): Promise<CandidateSet>;
  shareCandidateSet(input: unknown): Promise<CandidateSet>;
  getCandidateSet(candidateSetId: ID, requesterActorId: ID): Promise<CandidateSet | undefined>;
  getCandidateRevision(
    revisionId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision | undefined>;
  listCandidateSetsForTask(taskId: ID, requesterActorId: ID): Promise<CandidateSet[]>;
  listCandidateRevisions(
    candidateSetId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision[]>;
}
