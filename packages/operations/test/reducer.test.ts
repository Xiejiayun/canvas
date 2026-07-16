import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce, CommandRejected } from "../src/index.js";
import { emptyBoard, shapeInput, frameInput, createOp, ctx } from "./fixtures.js";

test("createElement adds element and root order entry", () => {
  const board = emptyBoard();
  const { board: next } = reduce(board, [createOp(shapeInput("a"))], ctx(1));
  assert.equal(next.boardRevision, 1);
  assert.ok(next.elements["a"]);
  assert.equal(next.elements["a"]!.elementRevision, 1);
  assert.deepEqual(next.orderByParent["root"], ["a"]);
});

test("createElement writes server-derived createdBy/updatedBy (not client)", () => {
  const board = emptyBoard();
  const { board: next } = reduce(
    board,
    [createOp(shapeInput("a"))],
    ctx(1, "server-actor"),
  );
  assert.equal(next.elements["a"]!.createdBy, "server-actor");
  assert.equal(next.elements["a"]!.updatedBy, "server-actor");
});

test("input board is never mutated (purity)", () => {
  const board = emptyBoard();
  const snapshot = JSON.stringify(board);
  reduce(board, [createOp(shapeInput("a"))], ctx(1));
  assert.equal(JSON.stringify(board), snapshot);
});

test("child under container tracks parent order", () => {
  const board = emptyBoard();
  const ops = [createOp(frameInput("f")), createOp(shapeInput("s", "f"), "f")];
  const { board: next } = reduce(board, ops, ctx(1));
  assert.deepEqual(next.orderByParent["f"], ["s"]);
  assert.deepEqual(next.orderByParent["root"], ["f"]);
});

test("reject: shape cannot own children (non-container parent)", () => {
  const board = emptyBoard();
  const ops = [createOp(shapeInput("s")), createOp(shapeInput("c", "s"), "s")];
  assert.throws(() => reduce(board, ops, ctx(1)), CommandRejected);
});

test("reject: duplicate element id", () => {
  const board = emptyBoard();
  const ops = [createOp(shapeInput("a")), createOp(shapeInput("a"))];
  assert.throws(() => reduce(board, ops, ctx(1)), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "invalid_dependency");
    return true;
  });
});

test("atomicity: a later failing op leaves no partial state", () => {
  const board = emptyBoard();
  // first op valid, second references missing element -> whole command rejected
  const ops = [
    createOp(shapeInput("a")),
    {
      operationId: "op-x",
      schemaVersion: 1,
      type: "updateElementFields" as const,
      elementId: "missing",
      fields: { opacity: 0.5 },
    },
  ];
  assert.throws(() => reduce(board, ops, ctx(1)), CommandRejected);
  // original board untouched, and no element "a" leaked anywhere observable
  assert.equal(Object.keys(board.elements).length, 0);
});

test("reject: non-monotonic accepted sequence cannot roll boardRevision back", () => {
  const board = reduce(emptyBoard(), [createOp(shapeInput("a"))], ctx(5)).board;
  assert.equal(board.boardRevision, 5);
  // a later command with a smaller/equal accepted sequence must be rejected
  assert.throws(
    () => reduce(board, [createOp(shapeInput("b"))], ctx(5)),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "non_monotonic_sequence");
      return true;
    },
  );
});

test("reject: unknown operation type does not silently advance boardRevision", () => {
  const board = emptyBoard();
  assert.throws(
    () =>
      reduce(
        board,
        [{ operationId: "x", schemaVersion: 1, type: "future-op" } as never],
        ctx(1),
      ),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "unsupported_operation");
      return true;
    },
  );
  // Input board is never mutated and no accepted transaction is produced.
  assert.equal(board.boardRevision, 0);
  assert.deepEqual(board.elements, {});
});

test("reject: unsupported operation schemaVersion on a known type", () => {
  const board = emptyBoard();
  assert.throws(
    () =>
      reduce(
        board,
        [
          {
            operationId: "x",
            schemaVersion: 2,
            type: "createElement",
            element: shapeInput("a"),
          } as never,
        ],
        ctx(1),
      ),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "unsupported_operation");
      return true;
    },
  );
  assert.equal(board.boardRevision, 0);
  assert.deepEqual(board.elements, {});
});

test("reject: non-integer acceptedBoardSequence (NaN/Infinity/fractional) never advances boardRevision", () => {
  for (const badSeq of [NaN, Infinity, -Infinity, 1.5]) {
    const board = emptyBoard();
    assert.throws(
      () => reduce(board, [createOp(shapeInput("a"))], ctx(badSeq)),
      (e: unknown) => {
        assert.ok(e instanceof CommandRejected);
        assert.equal(e.rejection.code, "non_monotonic_sequence");
        return true;
      },
    );
    assert.equal(board.boardRevision, 0);
    assert.deepEqual(board.elements, {});
  }
});
