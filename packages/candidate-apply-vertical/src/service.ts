import { applyCandidateSet } from "@societas/candidate-apply";

import type {
  CandidateApplyVerticalDeps,
  CandidateApplyVerticalPorts,
  CandidateApplyVerticalResult,
} from "./types.js";

/**
 * Assembles candidate-apply onto a real BoardService. candidate-apply owns the
 * atomic flatten (many ready revisions → one board command), preflight/postflight
 * conflict classification, and idempotent replay; this facade only binds those
 * collaborators to the durable board so a ready candidate set actually lands as
 * a single accepted transaction rather than being validated against a fake port.
 */
export async function applyCandidateSetVertical(
  input: unknown,
  ports: CandidateApplyVerticalPorts,
  deps: CandidateApplyVerticalDeps,
): Promise<CandidateApplyVerticalResult> {
  return applyCandidateSet(input, {
    candidateStore: ports.candidateStore,
    boardApply: ports.boardService,
    conflictClassifier: ports.conflictClassifier,
    idempotencyStore: ports.idempotencyStore,
    boardId: ports.boardId,
    commandId: deps.commandId,
    clientTimestamp: ports.clientTimestamp,
    boardContext: deps.boardContext,
  });
}
