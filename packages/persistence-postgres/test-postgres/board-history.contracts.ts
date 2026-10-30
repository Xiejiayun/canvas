import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { BoardOperation, BoardTransaction } from "@societas/board-schema";
import { BoardService } from "@societas/board-service";
import { buildBoardReadModel } from "@societas/board-read-model";
import { PostgresBoardHistoryFacade, PostgresPrototypeArtifactStore, PostgresUndoLineageStore, placementContentHash, recoverUndoLineageProjection, type SqlClient } from "../src/index.js";
import { boardDocument } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const NOW = "2026-10-30T00:00:00.000Z";
const context = { tenantId: "tenant-1", projectId: "project-history", boardId: "history-board", actorId: "human-history", actorType: "human" as const };
const mutation = (mutationId: string, original: BoardTransaction, target = original) => ({ mutationId, originalTransactionId: original.transactionId, expectedTransactionId: target.transactionId });
const history = (client: SqlClient) => new PostgresBoardHistoryFacade(client, { authorize: async () => {}, now: () => NOW });
async function seed(database: TestDatabase) {
  const store = new PostgresPrototypeArtifactStore(database.client);
  const document = { schemaVersion: 1 as const, kind: "blank" as const, prototypeId: "artifact", name: "One resource", createdAt: NOW, updatedAt: NOW };
  const artifact = { artifactId: "artifact", projectId: context.projectId, kind: "blank" as const, currentRevisionId: "r1", createdBy: context.actorId, createdAt: NOW };
  const revision = { revisionId: "r1", artifactId: "artifact", projectId: context.projectId, revisionNumber: 1, status: "kept" as const, document, contentHash: placementContentHash(document), createdBy: context.actorId, createdAt: NOW };
  await store.saveArtifactRevision(artifact, revision);
  await store.saveArtifactRevision({ ...artifact, currentRevisionId: "r2" }, { ...revision, revisionId: "r2", revisionNumber: 2, parentRevisionId: "r1", document: { ...document, name: "Second version" } }, "r1");
  const board = boardDocument(0, context.boardId);
  board.projectId = context.projectId; board.elements = {}; board.orderByParent = { root: [] };
  for (const id of ["a", "b"]) {
    board.elements[id] = { id, type: "ui", schemaVersion: 1, elementRevision: 1, artifactId: "artifact", artifactRevisionId: id === "a" ? "r1" : "r2", width: 400, height: 300,
      transform: { x: 10, y: 20, scaleX: 1, scaleY: 1, rotation: 0 }, opacity: 1, visible: true, locked: false, createdBy: "original-author", updatedBy: "original-author" };
    board.orderByParent.root!.push(id);
  }
  await database.boardAdapter.saveBoardSnapshot({ snapshotId: "history-initial", boardId: board.id, boardSequence: 0, document: board, contentHash: placementContentHash(board), createdAt: NOW, verified: true });
  return { board, store };
}
async function apply(database: TestDatabase, operations: BoardOperation[]): Promise<BoardTransaction> {
  const result = await new BoardService(database.boardAdapter).applyCommand({ commandId: randomUUID(), idempotencyKey: randomUUID(), boardId: context.boardId, preconditions: [], operations, clientTimestamp: NOW }, {
    tenantId: context.tenantId, actor: { actorId: context.actorId, actorType: "human" }, transactionId: randomUUID(), acceptedAt: NOW, snapshotId: randomUUID(), outboxEventId: randomUUID(), correlationId: randomUUID(),
  });
  assert.equal(result.status, "accepted");
  return result.transaction;
}
const remove = (elementId: string): BoardOperation => ({ operationId: randomUUID(), schemaVersion: 1, type: "deleteElements", elementIds: [elementId] });

export function registerBoardHistoryContracts(harness: PostgresContractHarness): void {
  test("[BH01] durable remove/undo/redo cycles preserve other versions and replay after reopening", async () => harness.withDatabase(async database => {
    const { board, store } = await seed(database);
    const original = await apply(database, [remove("a")]);
    const undo1 = await history(database.client).mutate("undo", mutation("undo1", original), context);
    const restored = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(restored.elements["a"]?.elementRevision, 3);
    assert.equal(restored.elements["a"]?.createdBy, "original-author");
    assert.deepEqual(restored.elements["b"], board.elements["b"]);
    const redo1 = await history(database.client).mutate("redo", mutation("redo1", original, undo1.transaction), context);
    const undo2 = await history(database.client).mutate("undo", mutation("undo2", original, redo1.transaction), context);
    assert.equal((await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document.elements["a"]?.elementRevision, 5);
    assert.deepEqual(await history(database.client).mutate("undo", mutation("undo1", original), context), { ...undo1, replayed: true });
    assert.equal((await store.getArtifact("artifact"))?.currentRevisionId, "r2");
    assert.equal((await store.listArtifactRevisions("artifact")).length, 2);
    const transactions = await database.boardAdapter.listBoardTransactions(context.boardId);
    const rebuilt = buildBoardReadModel(transactions, { baseDocument: board }).document;
    assert.deepEqual(rebuilt, (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document);
    await recoverUndoLineageProjection(database.client);
    await recoverUndoLineageProjection(database.client);
    assert.deepEqual(await new PostgresUndoLineageStore(database.client).getLineage(original.transactionId), { originalTransactionId: original.transactionId, state: "undone", undoTransactionId: undo2.transaction.transactionId });
  }));

  test("[BH02] undo of a version pin preserves a later independent move", async () => harness.withDatabase(async database => {
    await seed(database);
    const pin = await apply(database, [{ operationId: randomUUID(), schemaVersion: 1, type: "replaceArtifactRevision", elementId: "a", artifactId: "artifact", artifactRevisionId: "r2" }]);
    await apply(database, [{ operationId: randomUUID(), schemaVersion: 1, type: "transformElements", transforms: [{ elementId: "a", transform: { x: 900, y: 120, scaleX: 1, scaleY: 1, rotation: 0 } }] }]);
    await history(database.client).mutate("undo", mutation("undo-pin", pin), context);
    const element = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document.elements["a"]!;
    assert.equal(element.transform.x, 900); assert.ok(element.type === "ui"); assert.equal(element.artifactRevisionId, "r1");
  }));

  test("[BH03] concurrent retries accept once, and stale cycle identities or foreign actors reject", async () => harness.withDatabase(async database => {
    await seed(database);
    const original = await apply(database, [remove("a")]);
    const request = mutation("concurrent", original);
    const results = await Promise.all([history(database.client).mutate("undo", request, context), history(database.client).mutate("undo", request, context)]);
    assert.equal(results.filter(result => result.replayed).length, 1);
    await assert.rejects(history(database.client).mutate("redo", request, context), { code: "idempotency_key_reused" });
    await assert.rejects(history(database.client).mutate("redo", mutation("stale", original), context), { code: "history_state_changed" });
    await assert.rejects(history(database.client).mutate("redo", mutation("foreign", original, results[0]!.transaction), { ...context, actorId: "other-user" }), { code: "history_not_found" });
    assert.equal((await database.boardAdapter.listBoardTransactions(context.boardId)).length, 2);
  }));

  test("[BH04] conflicts and revoked authorization leave Board and lineage unchanged", async () => harness.withDatabase(async database => {
    await seed(database);
    const original = await apply(database, [remove("a")]);
    await apply(database, [remove("b")]);
    await assert.rejects(history(database.client).mutate("undo", mutation("conflict", original), context), { code: "undo_conflict" });
    assert.equal(await new PostgresUndoLineageStore(database.client).getLineage(original.transactionId), undefined);
    const denied = new PostgresBoardHistoryFacade(database.client, { authorize: async () => { throw new Error("revoked"); } });
    await assert.rejects(denied.mutate("undo", mutation("denied", original), context), /revoked/);
    assert.equal((await database.boardAdapter.listBoardTransactions(context.boardId)).length, 2);
  }));

  test("[BH05] late commit failure rolls back restoration, outbox, lineage and retry identity", async () => harness.withDatabase(async database => {
    await seed(database);
    const original = await apply(database, [remove("a")]);
    const faulty: SqlClient = { query: database.client.query.bind(database.client), transaction: fn => database.client.transaction(tx => fn({ async query(sql, params) {
      if (/INSERT INTO idempotency_record/u.test(sql) && params?.includes("board-history-v1")) throw new Error("Injected final history commit failure");
      return tx.query(sql, params);
    } })) };
    const request = mutation("rollback", original);
    await assert.rejects(history(faulty).mutate("undo", request, context), /Injected final history commit failure/);
    const snapshot = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!;
    assert.equal(snapshot.boardSequence, 1); assert.equal(snapshot.document.elements["a"], undefined);
    assert.equal(await new PostgresUndoLineageStore(database.client).getLineage(original.transactionId), undefined);
    assert.equal((await database.boardAdapter.listOutboxEventsAfter()).length, 1);
    assert.equal((await history(database.client).mutate("undo", request, context)).replayed, false);
  }));

  test("[BH06] restore validates resources referenced only in deleted history", async () => harness.withDatabase(async database => {
    await seed(database);
    const original = await apply(database, [remove("a"), remove("b")]);
    await database.client.query("UPDATE prototype_artifact SET deleted_at = $1 WHERE artifact_id = 'artifact'", [NOW]);
    await assert.rejects(history(database.client).mutate("undo", mutation("archived", original), context), { code: "history_resource_unavailable" });
    assert.equal((await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.boardSequence, 1);
  }));

  test("[BH07] toolbar targets include recently compensated originals beyond the first history page", async () => harness.withDatabase(async database => {
    await seed(database);
    const first = await apply(database, [{ operationId: randomUUID(), schemaVersion: 1, type: "replaceArtifactRevision", elementId: "a", artifactId: "artifact", artifactRevisionId: "r2" }]);
    for (let index = 0; index < 51; index++) await apply(database, [{ operationId: randomUUID(), schemaVersion: 1, type: "transformElements", transforms: [{ elementId: "b", transform: { x: 100 + index, y: 120, scaleX: 1, scaleY: 1, rotation: 0 } }] }]);
    const firstPage = await history(database.client).list(context);
    assert.equal(firstPage.entries.length, 50);
    assert.equal(firstPage.entries.some(entry => entry.originalTransactionId === first.transactionId), false);
    assert.equal(firstPage.nextRedo, null);
    const secondPage = await history(database.client).list(context, firstPage.nextBeforeSequence!);
    assert.equal(secondPage.entries.at(-1)?.originalTransactionId, first.transactionId);
    const undo = await history(database.client).mutate("undo", mutation("old-undo", first), context);
    const afterUndo = await history(database.client).list(context);
    assert.equal(afterUndo.nextRedo?.originalTransactionId, first.transactionId);
    assert.equal(afterUndo.nextRedo?.expectedTransactionId, undo.transaction.transactionId);
    assert.equal(afterUndo.nextRedo?.available, true);
    const redo = await history(database.client).mutate("redo", mutation("old-redo", first, undo.transaction), context);
    const afterRedo = await history(database.client).list(context);
    assert.equal(afterRedo.nextUndo?.originalTransactionId, first.transactionId);
    assert.equal(afterRedo.nextUndo?.expectedTransactionId, redo.transaction.transactionId);
    assert.equal(afterRedo.nextUndo?.available, true);
    assert.equal(afterRedo.nextRedo, null);
    assert.deepEqual((await history(database.client).list({ ...context, actorId: "different-actor" })).entries, []);
    assert.equal((await history(database.client).list({ ...context, actorId: "different-actor" })).nextUndo, null);
  }));
}
