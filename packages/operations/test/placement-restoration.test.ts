import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardDocument, BoardOperation, BoardTransaction, NewElementInput } from "@societas/board-schema";
import { CommandRejected, assertInverseEligible, evaluateBoardPreconditions, reduce, replay } from "../src/index.js";
import { createOp, ctx, emptyBoard, frameInput, shapeInput } from "./fixtures.js";

function transaction(board: BoardDocument, operations: BoardOperation[], source: "human" | "undo" | "redo" = "human"): BoardTransaction {
  return {
    transactionId: `tx-${board.boardRevision + 1}`, boardId: board.id,
    actor: { actorId: "editor", actorType: "human" }, source,
    idempotencyKey: `mutation-${board.boardRevision + 1}`, preconditions: [], operations,
    beforeBoardRevision: board.boardRevision, afterBoardRevision: board.boardRevision + 1,
    createdArtifactRevisionIds: [], acceptedAt: "2026-10-30T00:00:00.000Z", boardSequence: board.boardRevision + 1,
  };
}

function pin(id: string, revisionId: string): NewElementInput {
  return {
    id, type: "poster", schemaVersion: 1, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1, visible: true, locked: false, artifactId: "poster-resource", artifactRevisionId: revisionId,
    width: 400, height: 600,
  };
}

function base(): BoardDocument {
  return reduce(emptyBoard(), [createOp(frameInput("frame")), createOp(pin("a", "r1"), "frame"),
    createOp(pin("b", "r2")), createOp(pin("c", "r1"))], ctx(1, "original-author")).board;
}

function remove(...ids: string[]): BoardOperation {
  return { operationId: "remove", schemaVersion: 1, type: "deleteElements", elementIds: ids };
}

function rejected(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => error instanceof CommandRejected && error.rejection.code === code);
}

test("remove and trusted restore preserve the other versions and the original author", () => {
  const before = base();
  const deletion = transaction(before, [remove("a")]);
  const deleted = replay(before, [deletion]);
  assert.deepEqual(deleted.elements["b"], before.elements["b"]);
  assert.deepEqual(deleted.elements["c"], before.elements["c"]);
  assert.equal(deleted.deletedElementRevisions?.["a"], 2);
  const undo = transaction(deleted, assertInverseEligible(before, deletion, deleted), "undo");
  const restored = replay(deleted, [undo]);
  assert.equal(restored.elements["a"]?.elementRevision, 3);
  assert.equal(restored.elements["a"]?.createdBy, "original-author");
  assert.equal(restored.elements["a"]?.updatedBy, "editor");
  assert.deepEqual(restored.orderByParent["frame"], ["a"]);
  assert.deepEqual(restored.elements["b"], before.elements["b"]);
  assert.equal((restored.elements["a"] as { artifactRevisionId: string }).artifactRevisionId, "r1");
  rejected(() => evaluateBoardPreconditions(restored, [{ entityType: "element", entityId: "a", expectedRevision: 1 }]), "precondition_failed");
  assert.deepEqual(replay(before, [deletion, undo]), restored);
});

test("place, undo, redo, and another undo keep placement revisions monotonic", () => {
  const before = base();
  const placement = transaction(before, [createOp(pin("d", "r1"))]);
  const placed = replay(before, [placement]);
  const undo = transaction(placed, assertInverseEligible(before, placement, placed), "undo");
  const removed = replay(placed, [undo]);
  const redo = transaction(removed, assertInverseEligible(placed, undo, removed), "redo");
  const restored = replay(removed, [redo]);
  assert.equal(restored.elements["d"]?.elementRevision, 3);
  const undoAgain = transaction(restored, assertInverseEligible(removed, redo, restored), "undo");
  const removedAgain = replay(restored, [undoAgain]);
  assert.equal(removedAgain.deletedElementRevisions?.["d"], 4);
  rejected(() => assertInverseEligible(placed, undo, removedAgain), "undo_conflict");
});

test("redo restores a frame and its children removed by separate steps of the same undo", () => {
  const before = base();
  const placement = transaction(before, [
    createOp(frameInput("group"), "frame", 0),
    createOp(pin("first", "r1"), "group"),
    createOp(pin("second", "r2"), "group"),
  ]);
  const placed = replay(before, [placement]);
  const undo = transaction(placed, assertInverseEligible(before, placement, placed), "undo");
  const removed = replay(placed, [undo]);
  assert.deepEqual(removed.orderByParent, before.orderByParent);
  const redo = transaction(removed, assertInverseEligible(placed, undo, removed), "redo");
  const restored = replay(removed, [redo]);
  assert.deepEqual(restored.orderByParent, placed.orderByParent);
  for (const elementId of ["group", "first", "second"]) {
    assert.equal(restored.elements[elementId]?.elementRevision, 3);
    assert.equal(restored.elements[elementId]?.parentId, placed.elements[elementId]?.parentId);
  }
  assert.deepEqual(replay(before, [placement, undo, redo]), restored);
  const undoAgain = transaction(restored, assertInverseEligible(removed, redo, restored), "undo");
  const removedAgain = replay(restored, [undoAgain]);
  assert.deepEqual(removedAgain.orderByParent, before.orderByParent);
  rejected(() => assertInverseEligible(placed, undo, removedAgain), "undo_conflict");
});

test("redo restores a placement edited in the transaction that created it", () => {
  const before = base();
  const placement = transaction(before, [
    createOp(pin("d", "r1"), "frame"),
    { operationId: "bookmark", schemaVersion: 1, type: "updateElementFields", elementId: "d", fields: { bookmarked: true } },
    { operationId: "revision", schemaVersion: 1, type: "replaceArtifactRevision", elementId: "d", artifactId: "poster-resource", artifactRevisionId: "r2" },
    { operationId: "move", schemaVersion: 1, type: "transformElements", transforms: [
      { elementId: "d", transform: { ...before.elements["b"]!.transform, x: 100 } },
      { elementId: "b", transform: { ...before.elements["b"]!.transform, x: 200 } },
    ] },
    { operationId: "reparent", schemaVersion: 1, type: "reparentElements", moves: [{ elementId: "d", index: 1 }] },
  ]);
  const placed = replay(before, [placement]);
  const undo = transaction(placed, assertInverseEligible(before, placement, placed), "undo");
  const removed = replay(placed, [undo]);
  assert.equal(removed.elements["d"], undefined);
  assert.deepEqual(removed.orderByParent, before.orderByParent);
  const redo = transaction(removed, assertInverseEligible(placed, undo, removed), "redo");
  const restored = replay(removed, [redo]);
  assert.deepEqual(restored.orderByParent, placed.orderByParent);
  assert.deepEqual(restored.elements["d"], { ...placed.elements["d"], elementRevision: 15 });
  assert.deepEqual(restored.elements["b"]?.transform, placed.elements["b"]?.transform);
  assert.deepEqual(replay(before, [placement, undo, redo]), restored);

  const changedSibling = reduce(removed, [{ operationId: "later", schemaVersion: 1, type: "transformElements",
    transforms: [{ elementId: "b", transform: { ...before.elements["b"]!.transform, x: 300 } }] }], ctx(4)).board;
  rejected(() => assertInverseEligible(placed, undo, changedSibling), "undo_conflict");
  const removedAgain = replay(restored, [transaction(restored, assertInverseEligible(removed, redo, restored), "undo")]);
  rejected(() => assertInverseEligible(placed, undo, removedAgain), "undo_conflict");
});

test("undo restores a child edited before its parent was deleted, but not one deleted later", () => {
  const before = base();
  const edit: BoardOperation = { operationId: "edit", schemaVersion: 1, type: "updateElementFields", elementId: "a", fields: { opacity: 0.5 } };
  const deletion = transaction(before, [edit, remove("frame")]);
  const removed = replay(before, [deletion]);
  const restored = replay(removed, [transaction(removed, assertInverseEligible(before, deletion, removed), "undo")]);
  assert.deepEqual(restored.orderByParent, before.orderByParent);
  assert.equal(restored.elements["a"]?.opacity, before.elements["a"]?.opacity);

  const editOnly = transaction(before, [edit]);
  const edited = replay(before, [editOnly]);
  const deletedLater = replay(edited, [transaction(edited, [remove("frame")])]);
  rejected(() => assertInverseEligible(before, editOnly, deletedLater), "undo_conflict");
});

test("a temporary placement created and removed in one transaction stays deleted across undo and redo", () => {
  const before = base();
  const edit = transaction(before, [createOp(pin("temporary", "r1")), remove("temporary")]);
  const edited = replay(before, [edit]);
  const undo = transaction(edited, assertInverseEligible(before, edit, edited), "undo");
  const undone = replay(edited, [undo]);
  const redo = transaction(undone, assertInverseEligible(edited, undo, undone), "redo");
  const redone = replay(undone, [redo]);
  assert.deepEqual(redone.elements, before.elements);
  assert.deepEqual(redone.orderByParent, before.orderByParent);
  assert.equal(redone.deletedElementRevisions?.["temporary"], 6);
});

test("deleted IDs cannot be reused or restored through an ordinary client command", () => {
  const before = base();
  const deletion = transaction(before, [remove("a")]);
  const deleted = replay(before, [deletion]);
  const inverse = assertInverseEligible(before, deletion, deleted);
  rejected(() => reduce(deleted, [createOp(pin("a", "r2"))], ctx(3)), "invalid_dependency");
  rejected(() => reduce(deleted, inverse, ctx(3)), "unsupported_operation");
  const forged = structuredClone(inverse);
  assert.equal(forged[0]?.type, "restoreElements");
  if (forged[0]?.type !== "restoreElements") throw new Error("missing restore");
  forged[0].elements[0]!.expectedDeletedRevision = 3;
  rejected(() => reduce(deleted, forged, { ...ctx(3), allowElementRestore: true }), "invalid_field_value");
  assert.equal(deleted.elements["a"], undefined);
});

test("the first bookmark of a legacy placement can be undone and redone", () => {
  const before = base();
  assert.equal(before.elements["a"]?.bookmarked, undefined);
  const edit = transaction(before, [{ operationId: "bookmark", schemaVersion: 1, type: "updateElementFields", elementId: "a", fields: { bookmarked: true } }]);
  const after = replay(before, [edit]);
  const undo = transaction(after, assertInverseEligible(before, edit, after), "undo");
  const undone = replay(after, [undo]);
  assert.equal(undone.elements["a"]?.bookmarked, false);
  const redo = transaction(undone, assertInverseEligible(after, undo, undone), "redo");
  assert.equal(replay(undone, [redo]).elements["a"]?.bookmarked, true);
});

test("delete subtree restoration preserves siblings even when delete IDs are reversed", () => {
  const before = reduce(emptyBoard(), [createOp(shapeInput("left")), createOp(frameInput("frame")),
    createOp(shapeInput("one"), "frame"), createOp(shapeInput("two"), "frame"),
    createOp(shapeInput("middle")), createOp(shapeInput("right"))], ctx(1)).board;
  const deletion = transaction(before, [remove("middle", "two", "frame")]);
  const deleted = replay(before, [deletion]);
  const undo = transaction(deleted, assertInverseEligible(before, deletion, deleted), "undo");
  const restored = replay(deleted, [undo]);
  assert.deepEqual(restored.orderByParent, before.orderByParent);
  assert.equal(restored.elements["one"]?.parentId, "frame");
  assert.equal(restored.elements["two"]?.elementRevision, 3);
});

test("remove undo rejects conflicting parent order or a deleted parent", () => {
  const before = base();
  const deletion = transaction(before, [remove("a")]);
  const deleted = replay(before, [deletion]);
  const changedOrder = reduce(deleted, [createOp(shapeInput("new-child"), "frame")], ctx(3)).board;
  rejected(() => assertInverseEligible(before, deletion, changedOrder), "undo_conflict");
  const removedParent = reduce(deleted, [remove("frame")], ctx(3)).board;
  rejected(() => assertInverseEligible(before, deletion, removedParent), "undo_conflict");
});

test("pin undo affects one placement while preserving a later independent move", () => {
  const before = base();
  const save = transaction(before, [{ operationId: "save-pin", schemaVersion: 1, type: "replaceArtifactRevision",
    elementId: "b", artifactId: "poster-resource", artifactRevisionId: "r3" }]);
  const saved = replay(before, [save]);
  const moved = reduce(saved, [{ operationId: "move", schemaVersion: 1, type: "transformElements",
    transforms: [{ elementId: "b", transform: { x: 400, y: 20, scaleX: 1, scaleY: 1, rotation: 0 } }] }], ctx(3)).board;
  const undone = replay(moved, [transaction(moved, assertInverseEligible(before, save, moved), "undo")]);
  assert.equal((undone.elements["b"] as { artifactRevisionId: string }).artifactRevisionId, "r2");
  assert.equal(undone.elements["b"]?.transform.x, 400);
  assert.deepEqual(undone.elements["a"], before.elements["a"]);
  assert.deepEqual(undone.elements["c"], before.elements["c"]);
});
