import assert from "node:assert/strict";
import test from "node:test";

import {
  InMemoryUndoLineageStore,
  UndoLineageRejected,
  type UndoLineageRejectionCode,
} from "../src/index.js";

async function rejectionCode(
  action: () => Promise<unknown>,
): Promise<UndoLineageRejectionCode> {
  try {
    await action();
  } catch (error) {
    assert.ok(error instanceof UndoLineageRejected);
    return error.rejection.code;
  }
  assert.fail("expected lineage rejection");
}

test("registered originals begin active and unknown targets are not undone", async () => {
  const store = new InMemoryUndoLineageStore();
  assert.deepEqual(await store.registerOriginal({ originalTransactionId: "original-1" }), {
    originalTransactionId: "original-1",
    state: "active",
  });
  assert.equal(await store.isUndone("original-1"), false);
  assert.equal(await store.isUndone("unknown"), false);
});

test("undo and redo move through the ruled three-state lineage", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original-1" });
  assert.deepEqual(
    await store.recordUndo({
      originalTransactionId: "original-1",
      undoTransactionId: "undo-1",
    }),
    {
      originalTransactionId: "original-1",
      state: "undone",
      undoTransactionId: "undo-1",
    },
  );
  assert.equal(await store.isUndone("original-1"), true);
  assert.deepEqual(
    await store.recordRedo({
      originalTransactionId: "original-1",
      redoTransactionId: "redo-1",
    }),
    {
      originalTransactionId: "original-1",
      state: "redone",
      undoTransactionId: "undo-1",
      redoTransactionId: "redo-1",
    },
  );
  assert.equal(await store.isUndone("original-1"), false);
});

test("same accepted transaction pair is idempotent after later transitions", async () => {
  const store = new InMemoryUndoLineageStore();
  const original = { originalTransactionId: "original-1" };
  const undo = { ...original, undoTransactionId: "undo-1" };
  const redo = { ...original, redoTransactionId: "redo-1" };
  await store.registerOriginal(original);
  await store.registerOriginal(original);
  await store.recordUndo(undo);
  await store.recordUndo(undo);
  const redone = await store.recordRedo(redo);
  assert.deepEqual(await store.recordUndo(undo), redone);
  assert.deepEqual(await store.recordRedo(redo), redone);
});

test("illegal state transitions reject without overwriting truth", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original-1" });
  assert.equal(
    await rejectionCode(() =>
      store.recordRedo({
        originalTransactionId: "original-1",
        redoTransactionId: "redo-early",
      }),
    ),
    "lineage_conflict",
  );
  await store.recordUndo({
    originalTransactionId: "original-1",
    undoTransactionId: "undo-1",
  });
  assert.equal(
    await rejectionCode(() =>
      store.recordUndo({
        originalTransactionId: "original-1",
        undoTransactionId: "undo-2",
      }),
    ),
    "lineage_conflict",
  );
  assert.equal((await store.getLineage("original-1"))?.undoTransactionId, "undo-1");
});

test("repeated undo/redo cycles retain historical idempotency and latest state", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original" });
  const undo1 = { originalTransactionId: "original", undoTransactionId: "undo-1" };
  const redo1 = { originalTransactionId: "original", redoTransactionId: "redo-1" };
  await store.recordUndo(undo1);
  await store.recordRedo(redo1);
  const undo2 = await store.recordUndo({ originalTransactionId: "original", undoTransactionId: "undo-2" });
  assert.deepEqual(undo2, { originalTransactionId: "original", state: "undone", undoTransactionId: "undo-2" });
  assert.deepEqual(await store.recordRedo(redo1), undo2);
  const redo2 = await store.recordRedo({ originalTransactionId: "original", redoTransactionId: "redo-2" });
  assert.deepEqual(await store.recordUndo(undo1), redo2);
  assert.deepEqual(await store.recordRedo(redo1), redo2);
  assert.equal(redo2.redoTransactionId, "redo-2");
});

test("unknown mutation targets reject while unknown isUndone remains false", async () => {
  const store = new InMemoryUndoLineageStore();
  assert.equal(
    await rejectionCode(() =>
      store.recordUndo({
        originalTransactionId: "missing",
        undoTransactionId: "undo-1",
      }),
    ),
    "lineage_target_unknown",
  );
  assert.equal(
    await rejectionCode(() =>
      store.recordRedo({
        originalTransactionId: "missing",
        redoTransactionId: "redo-1",
      }),
    ),
    "lineage_target_unknown",
  );
  assert.equal(await store.isUndone("missing"), false);
});

test("a transaction id cannot be reused across lineage roles", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original-1" });
  await store.registerOriginal({ originalTransactionId: "original-2" });
  await store.recordUndo({
    originalTransactionId: "original-1",
    undoTransactionId: "shared-transaction",
  });
  assert.equal(
    await rejectionCode(() =>
      store.recordUndo({
        originalTransactionId: "original-2",
        undoTransactionId: "shared-transaction",
      }),
    ),
    "lineage_conflict",
  );
  assert.equal(
    await rejectionCode(() =>
      store.registerOriginal({ originalTransactionId: "shared-transaction" }),
    ),
    "lineage_conflict",
  );
});

test("closed mutation inputs reject forbidden fields with JSONPath", async () => {
  const store = new InMemoryUndoLineageStore();
  assert.equal(
    await rejectionCode(() =>
      store.registerOriginal({
        originalTransactionId: "original-1",
        state: "undone",
      }),
    ),
    "forbidden_field",
  );
  try {
    await store.recordUndo({
      originalTransactionId: "original-1",
      undoTransactionId: 1,
    });
    assert.fail("expected invalid input");
  } catch (error) {
    assert.ok(error instanceof UndoLineageRejected);
    assert.equal(error.rejection.code, "invalid_input");
    assert.equal(error.rejection.detail?.["path"], "$.undoTransactionId");
  }
});

test("competing undo records are atomic and exactly one wins", async () => {
  const store = new InMemoryUndoLineageStore();
  await store.registerOriginal({ originalTransactionId: "original-1" });
  const results = await Promise.allSettled([
    store.recordUndo({
      originalTransactionId: "original-1",
      undoTransactionId: "undo-left",
    }),
    store.recordUndo({
      originalTransactionId: "original-1",
      undoTransactionId: "undo-right",
    }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(await store.isUndone("original-1"), true);
});

test("returned records are deterministic defensive clones", async () => {
  const store = new InMemoryUndoLineageStore();
  const first = await store.registerOriginal({ originalTransactionId: "original-1" });
  const second = await store.registerOriginal({ originalTransactionId: "original-1" });
  assert.deepEqual(first, second);
  first.state = "redone";
  assert.equal((await store.getLineage("original-1"))?.state, "active");
});
