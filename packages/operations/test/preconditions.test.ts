import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateBoardPreconditions, CommandRejected } from "../src/index.js";
import type {
  BoardDocument,
  BoardElement,
  Precondition,
} from "@societas/board-schema";
import { ROOT_PARENT } from "@societas/board-schema";

// Board fixtures are constructed directly (no reducer dependency): precondition
// evaluation is a pure read over an existing document, so these tests own only
// the CAS contract and stay independent of the reducer slice.
function boardWith(
  boardRevision: number,
  elements: Record<string, Partial<BoardElement> & { elementRevision: number }>,
): BoardDocument {
  return {
    id: "board-1",
    projectId: "proj-1",
    schemaVersion: 1,
    boardRevision,
    contextRevisionId: "ctx-1",
    elements: elements as unknown as Record<string, BoardElement>,
    orderByParent: { [ROOT_PARENT]: Object.keys(elements) },
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
  };
}

test("element precondition passes on matching revision", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [
    { entityType: "element", entityId: "a", expectedRevision: 1 },
  ];
  assert.doesNotThrow(() => evaluateBoardPreconditions(board, pre));
});

test("element precondition fails on stale revision", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [
    { entityType: "element", entityId: "a", expectedRevision: 5 },
  ];
  assert.throws(() => evaluateBoardPreconditions(board, pre), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "precondition_failed");
    return true;
  });
});

test("unrelated element change does not fail a scoped precondition (§20.6)", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  // No board precondition declared -> unrelated edits never cause stale rejection.
  assert.doesNotThrow(() => evaluateBoardPreconditions(board, []));
});

test("board precondition fails on stale board revision", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [
    { entityType: "board", entityId: "board-1", expectedRevision: 0 },
  ];
  assert.throws(() => evaluateBoardPreconditions(board, pre), CommandRejected);
});

test("unsupported precondition type is rejected, never silently passed", () => {
  const board = boardWith(0, {});
  for (const entityType of ["artifact", "context", "designSystem"] as const) {
    const pre: Precondition[] = [
      { entityType, entityId: "x", expectedRevisionId: "r" },
    ];
    assert.throws(
      () => evaluateBoardPreconditions(board, pre),
      (e: unknown) => {
        assert.ok(e instanceof CommandRejected);
        assert.equal(e.rejection.code, "unsupported_precondition");
        return true;
      },
    );
  }
});

test("element precondition without expectedRevision is rejected, not silent no-op", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [{ entityType: "element", entityId: "a" }];
  assert.throws(() => evaluateBoardPreconditions(board, pre), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "unsupported_precondition");
    return true;
  });
});

test("element precondition with expectedRevisionId (not number) is rejected", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [
    { entityType: "element", entityId: "a", expectedRevisionId: "rev-1" },
  ];
  assert.throws(() => evaluateBoardPreconditions(board, pre), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "unsupported_precondition");
    return true;
  });
});

test("board precondition without expectedRevision is rejected", () => {
  const board = boardWith(1, { a: { id: "a", type: "shape", elementRevision: 1 } });
  const pre: Precondition[] = [{ entityType: "board", entityId: "board-1" }];
  assert.throws(() => evaluateBoardPreconditions(board, pre), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "unsupported_precondition");
    return true;
  });
});
