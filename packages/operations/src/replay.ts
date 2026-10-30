// Deterministic replay of accepted transactions (DESIGN.md §11 snapshot/replay,
// invariant §20.10). Ordering is strictly by boardSequence; wall-clock and client
// timestamps never participate (batch-7 R89). Replaying the same transaction log
// on any machine yields an identical board.

import type { BoardDocument, BoardTransaction } from "@societas/board-schema";
import { reject } from "./errors.js";
import { evaluateBoardPreconditions } from "./preconditions.js";
import { reduce } from "./reducer.js";

export function replay(
  base: BoardDocument,
  transactions: BoardTransaction[],
): BoardDocument {
  const ordered = [...transactions].sort(
    (a, b) => a.boardSequence - b.boardSequence,
  );
  // Track the transactionId seen at each boardSequence. A repeated sequence that
  // carries a DIFFERENT transactionId means two distinct transactions claim the
  // same accepted-order slot — a corrupt/forked log, not a benign duplicate. It
  // must be rejected, not silently dropped.
  const seqToTxId = new Map<number, string>();
  let board = base;
  let lastSeq = base.boardRevision;
  for (const tx of ordered) {
    const priorTxId = seqToTxId.get(tx.boardSequence);
    if (priorTxId !== undefined) {
      if (priorTxId !== tx.transactionId) {
        reject(
          "conflicting_transaction",
          "two transactions share one boardSequence",
          {
            boardSequence: tx.boardSequence,
            transactionIds: [priorTxId, tx.transactionId],
          },
        );
      }
      // Exact duplicate (same sequence AND same transactionId): idempotent, skip.
      continue;
    }
    seqToTxId.set(tx.boardSequence, tx.transactionId);
    if (tx.boardSequence <= lastSeq) {
      // Already folded into the base snapshot; dedup by sequence.
      continue;
    }
    evaluateBoardPreconditions(board, tx.preconditions);
    board = reduce(board, tx.operations, {
      actorId: tx.actor.actorId,
      acceptedBoardSequence: tx.boardSequence,
      acceptedAt: tx.acceptedAt,
      allowElementRestore: tx.source === "undo" || tx.source === "redo",
    }).board;
    lastSeq = tx.boardSequence;
  }
  return board;
}
