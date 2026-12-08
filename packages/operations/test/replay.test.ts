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

test("replay and reduceMany match step-by-step reduce across creates, transforms, updates, reparents, and deletes", () => {
  resetSeq();
  const base = emptyBoard();
  const log = [
    tx([createOp(frameInput("f1")), createOp(frameInput("f2"))]),
    tx([
      createOp(shapeInput("s1", "f1"), "f1"),
      createOp(shapeInput("s2", "f1"), "f1"),
      createOp(shapeInput("s3")),
    ]),
    tx([
      {
        operationId: "op-t1",
        schemaVersion: 1,
        type: "transformElements",
        transforms: [
          { elementId: "s1", transform: { x: 10, y: 20, scaleX: 1, scaleY: 1, rotation: 0 } },
        ],
      },
      {
        operationId: "op-u1",
        schemaVersion: 1,
        type: "updateElementFields",
        elementId: "s2",
        fields: { opacity: 0.5, width: 200 },
      },
    ]),
    tx([
      {
        operationId: "op-rep",
        schemaVersion: 1,
        type: "reparentElements",
        moves: [{ elementId: "s1", newParentId: "f2", index: 0 }],
      },
    ]),
    tx([
      {
        operationId: "op-del",
        schemaVersion: 1,
        type: "deleteElements",
        elementIds: ["f1"],
      },
    ]),
  ];
  const baseSnapshot = JSON.stringify(base);
  const replayed = replay(base, log);
  assert.equal(JSON.stringify(base), baseSnapshot, "base board must not be mutated");

  let stepByStep = emptyBoard();
  for (const entry of log) {
    stepByStep = reduce(stepByStep, entry.operations, {
      actorId: entry.actor.actorId,
      acceptedBoardSequence: entry.boardSequence,
      acceptedAt: entry.acceptedAt,
      allowElementRestore: entry.source === "undo" || entry.source === "redo",
    }).board;
  }
  assert.deepEqual(replayed, stepByStep);
});

test("replay rejects parent cycle introduced mid-log", () => {
  resetSeq();
  const base = emptyBoard();
  const log = [
    tx([createOp(frameInput("f1")), createOp(frameInput("f2", "f1"), "f1")]),
    tx([
      {
        operationId: "op-cycle",
        schemaVersion: 1,
        type: "reparentElements",
        moves: [{ elementId: "f1", newParentId: "f2" }],
      },
    ]),
  ];
  assert.throws(() => replay(base, log), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "invariant_violation");
    return true;
  });
});
