import type {
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import type {
  BoardCommand,
  ID,
  ISODateTime,
} from "@societas/board-schema";
import type {
  ApplyCommandContext,
  ApplyCommandResult,
} from "@societas/board-service";
import type { CandidateStore } from "@societas/candidate-store";

export interface ApplyCandidateSetInput {
  candidateSetId: ID;
  actorId: ID;
  idempotencyKey: string;
  requestHash: string;
  expectedBaseBoardSequence: number;
}

export interface ConflictReportLike {
  conflicts: readonly unknown[];
}

export interface ConflictClassifierInput {
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
  expectedBaseBoardSequence: number;
}

export interface ConflictClassifier {
  classify(input: ConflictClassifierInput): ConflictReportLike | null;
}

export interface BoardApplyPort {
  applyCommand(
    command: BoardCommand,
    context: ApplyCommandContext,
  ): Promise<ApplyCommandResult>;
}

export type ApplyResult =
  | {
      status: "applied";
      transactionId: ID;
      appliedRevisionIds: ID[];
    }
  | {
      status: "conflict";
      report: ConflictReportLike;
    };

export interface CandidateApplyIdempotencyRecord {
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  result: ApplyResult;
}

export interface CandidateApplyIdempotencyStore {
  get(
    scope: string,
    idempotencyKey: string,
  ): Promise<CandidateApplyIdempotencyRecord | undefined>;
  save(record: CandidateApplyIdempotencyRecord): Promise<void>;
}

export interface ApplyCandidateSetContext {
  candidateStore: CandidateStore;
  boardApply: BoardApplyPort;
  conflictClassifier: ConflictClassifier;
  idempotencyStore: CandidateApplyIdempotencyStore;
  boardId: ID;
  commandId: ID;
  clientTimestamp: ISODateTime;
  boardContext: ApplyCommandContext;
}
