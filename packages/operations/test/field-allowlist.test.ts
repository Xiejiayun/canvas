import { test } from "node:test";
import assert from "node:assert/strict";
import { reduce, CommandRejected } from "../src/index.js";
import type { UnknownElement, UpdateElementFieldsOperation } from "@societas/board-schema";
import { emptyBoard, frameInput, shapeInput, createOp, ctx } from "./fixtures.js";

test("updateElementFields honors type allowlist", () => {
  const board = emptyBoard();
  const created = reduce(board, [createOp(shapeInput("a"))], ctx(1)).board;
  const op: UpdateElementFieldsOperation = {
    operationId: "u1",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "a",
    fields: { fill: "#f00", opacity: 0.5 },
  };
  const { board: next } = reduce(created, [op], ctx(2));
  assert.equal((next.elements["a"] as { fill?: string }).fill, "#f00");
  assert.equal(next.elements["a"]!.opacity, 0.5);
  assert.equal(next.elements["a"]!.elementRevision, 2);
});

test("update writes server-derived updatedBy, not client value", () => {
  const created = reduce(emptyBoard(), [createOp(shapeInput("a"))], ctx(1, "creator")).board;
  const op: UpdateElementFieldsOperation = {
    operationId: "u1",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "a",
    fields: { opacity: 0.5 },
  };
  const { board: next } = reduce(created, [op], ctx(2, "editor"));
  assert.equal(next.elements["a"]!.createdBy, "creator");
  assert.equal(next.elements["a"]!.updatedBy, "editor");
});

test("frame organization fields and element bookmarks update through the closed allowlist", () => {
  const created = reduce(emptyBoard(), [createOp(frameInput("frame-1")), createOp(shapeInput("shape-1"))], ctx(1)).board;
  const operations: UpdateElementFieldsOperation[] = [{
    operationId: "frame-update",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "frame-1",
    fields: { name: "Launch flow", collapsed: true, bookmarked: true },
  }, {
    operationId: "shape-bookmark",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "shape-1",
    fields: { bookmarked: true },
  }];
  const next = reduce(created, operations, ctx(2)).board;
  assert.deepEqual(next.elements["frame-1"], {
    ...created.elements["frame-1"],
    name: "Launch flow",
    collapsed: true,
    bookmarked: true,
    elementRevision: 2,
  });
  assert.equal(next.elements["shape-1"]?.bookmarked, true);
});

test("reject: field not in allowlist (no arbitrary JSON patch)", () => {
  const board = emptyBoard();
  const created = reduce(board, [createOp(shapeInput("a"))], ctx(1)).board;
  const op: UpdateElementFieldsOperation = {
    operationId: "u1",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "a",
    fields: { arbitraryEvil: true },
  };
  assert.throws(() => reduce(created, [op], ctx(2)), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "forbidden_field");
    return true;
  });
});

test("reject: malformed field value on update (width must be a number)", () => {
  const created = reduce(emptyBoard(), [createOp(shapeInput("a"))], ctx(1)).board;
  const op: UpdateElementFieldsOperation = {
    operationId: "u1",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "a",
    fields: { width: "bad" as unknown as number },
  };
  assert.throws(() => reduce(created, [op], ctx(2)), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "invalid_field_value");
    return true;
  });
});

test("reject: malformed field value on update (opacity out of unit interval)", () => {
  const created = reduce(emptyBoard(), [createOp(shapeInput("a"))], ctx(1)).board;
  const op: UpdateElementFieldsOperation = {
    operationId: "u1",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "a",
    fields: { opacity: {} as unknown as number },
  };
  assert.throws(() => reduce(created, [op], ctx(2)), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "invalid_field_value");
    return true;
  });
});

test("reject: malformed field value on create (negative width)", () => {
  const bad = { ...shapeInput("a"), width: -5 };
  assert.throws(
    () => reduce(emptyBoard(), [createOp(bad)], ctx(1)),
    (e: unknown) => {
      assert.ok(e instanceof CommandRejected);
      assert.equal(e.rejection.code, "invalid_field_value");
      return true;
    },
  );
});

test("unknown element is preserved and read-only (degrade not error)", () => {
  const board = emptyBoard();
  const unknown = {
    id: "u",
    type: "unknown" as const,
    unknownType: "future-widget",
    schemaVersion: 99,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    raw: { customField: "kept-verbatim", nested: { a: 1 } },
  };
  // creating/preserving an unknown element does NOT error
  const created = reduce(
    board,
    [
      {
        operationId: "c",
        schemaVersion: 1,
        type: "createElement",
        element: unknown,
      },
    ],
    ctx(1),
  ).board;
  assert.deepEqual(
    (created.elements["u"] as UnknownElement).raw,
    { customField: "kept-verbatim", nested: { a: 1 } },
  );

  // but writing fields to it is rejected (read-only)
  const write: UpdateElementFieldsOperation = {
    operationId: "w",
    schemaVersion: 1,
    type: "updateElementFields",
    elementId: "u",
    fields: { opacity: 0.2 },
  };
  assert.throws(() => reduce(created, [write], ctx(2)), (e: unknown) => {
    assert.ok(e instanceof CommandRejected);
    assert.equal(e.rejection.code, "unknown_element_write");
    return true;
  });
});
