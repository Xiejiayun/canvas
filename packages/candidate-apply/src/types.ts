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
import type { ConflictReport } from "@societas/candidate-conflict";
import type { CandidateStore } from "@societas/candidate-store";

export interface ApplyCandidateSetInput {
  candidateSetId: ID;
  actorId: ID;
  idempotencyKey: string;
  requestHash: string;
  expectedBaseBoardSequence: number;
}

export interface ConflictClassifierInput {
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
  expectedBaseBoardSequence: number;
}

export interface ConflictClassifier {
  classify(input: ConflictClassifierInput): ConflictReport | null;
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
      report: ConflictReport;
    };

export interface CandidateApplyIdempotencyKey {
  actorId: ID;
  candidateSetId: ID;
  idempotencyKey: string;
}

export interface CandidateApplyIdempotencyRecord extends CandidateApplyIdempotencyKey {
  requestHash: string;
  result: ApplyResult;
}

export interface CandidateApplyIdempotencyStore {
  get(
    key: CandidateApplyIdempotencyKey,
  ): Promise<CandidateApplyIdempotencyRecord | undefined>;
  save(record: CandidateApplyIdempotencyRecord): Promise<void>;
}

export interface CandidateApplyAtomicDeps {
  boardId: ID;
  commandId: ID;
  clientTimestamp: ISODateTime;
  boardContext: ApplyCommandContext;
}

export interface CandidateApplyAtomicPort {
  applyCandidateSet(
    input: unknown,
    deps: CandidateApplyAtomicDeps,
  ): Promise<ApplyResult>;
}

export interface ApplyCandidateSetContext extends CandidateApplyAtomicDeps {
  candidateStore: CandidateStore;
  boardApply: BoardApplyPort;
  conflictClassifier: ConflictClassifier;
  idempotencyStore: CandidateApplyIdempotencyStore;
}
