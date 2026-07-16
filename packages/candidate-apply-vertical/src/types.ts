import type { ID, ISODateTime } from "@societas/board-schema";
import type {
  ApplyCommandContext,
  BoardService,
} from "@societas/board-service";
import type {
  ApplyResult,
  CandidateApplyIdempotencyStore,
  ConflictClassifier,
} from "@societas/candidate-apply";
import type { CandidateStore } from "@societas/candidate-store";

/**
 * Everything the vertical needs to drive a candidate apply against a live
 * BoardService. The service is consumed only through its `applyCommand`
 * surface, which is exactly the `BoardApplyPort` candidate-apply expects, so
 * the vertical never reaches around the board's transactional guarantees.
 */
export interface CandidateApplyVerticalPorts {
  boardService: Pick<BoardService, "applyCommand">;
  candidateStore: CandidateStore;
  conflictClassifier: ConflictClassifier;
  idempotencyStore: CandidateApplyIdempotencyStore;
  boardId: ID;
  clientTimestamp: ISODateTime;
}

/**
 * Per-request wiring the caller injects: the board apply context that names the
 * applying agent (candidate-apply overrides its `source` to "agent-apply") and
 * the command id assigned to the flattened board command.
 */
export interface CandidateApplyVerticalDeps {
  boardContext: ApplyCommandContext;
  commandId: ID;
}

export type CandidateApplyVerticalResult = ApplyResult;
