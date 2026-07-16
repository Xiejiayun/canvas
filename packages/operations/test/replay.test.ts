import { test } from "node:test";
import assert from "node:assert/strict";
import { replay, reduce, CommandRejected } from "../src/index.js";
import {
  emptyBoard,
  shapeInput,
  frameInput,
  createOp,
  ctx,
  tx,
  resetSeq,
} from "./fixtures.js";

test("replay is deterministic: same log -> identical board on repeat", () => {
  resetSeq();
  const base = emptyBoard();
  const log = [
    tx([createOp(frameInput("f"))]),
    tx([createOp(shapeInput("a", "f"), "f")]),
    tx([createOp(shapeInput("b", "f"), "f")]),
    tx([
      {
        operationId: "reorder",
        schemaVersion: 1,
        type: "reorderChildren",
        parentKey: "f",
        orderedChildIds: ["b", "a"],
      },
    ]),
  ];
  const first = JSON.stringify(replay(base, log));
  const second = JSON.stringify(replay(emptyBoard(), log));
  assert.equal(first, second);
});

test("replay is idempotent for an exact duplicate transaction", () => {
  resetSeq();
  const base = emptyBoard();
  const t1 = tx([createOp(shapeInput("a"))]);
  const exactDup = { ...t1 }; // same boardSequence AND same transactionId
  const out = replay(base, [t1, exactDup]);
  assert.equal(Object.keys(out.elements).length, 1);
  assert.equal(out.boardRevision, t1.boardSequence);
});

test("replay rejects conflicting transactions sharing one boardSequence", () => {
  resetSeq();
  const base = emptyBoard();
  const t1 = tx([createOp(shapeInput("a"))]);
  const conflict = { ...t1, transactionId: "different-tx" }; // same seq, diff id
  assert.throws(() => replay(base, [t1, conflict]), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "conflicting_transaction");
    return true;
  });
});

test("boardSequence advances boardRevision monotonically", () => {
  resetSeq();
  let board = emptyBoard();
  for (let i = 1; i <= 5; i++) {
    board = reduce(board, [createOp(shapeInput(`e${i}`))], ctx(i)).board;
    assert.equal(board.boardRevision, i);
  }
});

test("reorderChildren must be a permutation of current children", () => {
  resetSeq();
  const base = emptyBoard();
  const built = replay(base, [
    tx([createOp(frameInput("f"))]),
    tx([createOp(shapeInput("a", "f"), "f")]),
  ]);
  assert.throws(
    () =>
      reduce(
        built,
        [
          {
            operationId: "bad",
            schemaVersion: 1,
            type: "reorderChildren",
            parentKey: "f",
            orderedChildIds: ["a", "ghost"],
          },
        ],
        ctx(99),
      ),
    CommandRejected,
  );
});
