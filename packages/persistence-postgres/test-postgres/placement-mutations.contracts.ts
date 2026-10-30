import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import type { PlacementMutation, PlacementMutationTarget } from "@societas/editable-artifact-contracts";
import type { PrototypeArtifactRecord, PrototypeArtifactRevisionRecord } from "@societas/prototype-artifacts";
import { PostgresPlacementMutationFacade, PostgresPrototypeArtifactStore, PostgresPrototypeDraftSaveFacade, PlacementMutationError, placementContentHash, type SqlClient } from "../src/index.js";
import { boardDocument } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const NOW = "2026-10-30T00:00:00.000Z";
const context = { tenantId: "tenant-1", projectId: "project-demo", boardId: "placement-board", actorId: "human-demo", actorType: "human" as const };
const base = (mutationId: string) => ({ mutationId, clientTimestamp: NOW });
const source = { artifactId: "artifact", revisionId: "r1" };
const placement = (placementId: string) => ({ placementId, x: 10, y: 20, width: 400, height: 300 });
const expected = (element: BoardElement): PlacementMutationTarget => {
  assert.ok(element.type === "ui" || element.type === "diagram");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
};
function facade(client: SqlClient) { return new PostgresPlacementMutationFacade(client, { authorize: async () => {}, now: () => NOW }); }
async function seed(database: TestDatabase, placements = 1) {
  const store = new PostgresPrototypeArtifactStore(database.client);
  const document = { schemaVersion: 1 as const, kind: "blank" as const, prototypeId: "artifact", name: "Original", createdAt: NOW, updatedAt: NOW };
  const artifact: PrototypeArtifactRecord = { artifactId: "artifact", projectId: context.projectId, kind: "blank", currentRevisionId: "r1", createdBy: context.actorId, createdAt: NOW };
  const revision: PrototypeArtifactRevisionRecord = { revisionId: "r1", artifactId: "artifact", projectId: context.projectId, revisionNumber: 1, status: "kept", document, contentHash: placementContentHash(document), createdBy: context.actorId, createdAt: NOW };
  await store.saveArtifactRevision(artifact, revision);
  const board = boardDocument(0, context.boardId);
  board.projectId = context.projectId;
  board.elements = {}; board.orderByParent = { root: [] };
  for (let i = 1; i <= placements; i++) {
    const id = `p${i}`;
    board.elements[id] = { id, type: "ui", schemaVersion: 1, elementRevision: 1, artifactId: "artifact", artifactRevisionId: "r1", width: 400, height: 300,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 }, opacity: 1, visible: true, locked: false, createdBy: context.actorId, updatedBy: context.actorId };
    board.orderByParent.root!.push(id);
  }
  await database.boardAdapter.saveBoardSnapshot({ snapshotId: "initial-placement-board", boardId: board.id, boardSequence: 0, document: board, contentHash: placementContentHash(board), createdAt: NOW, verified: true });
  return { store, artifact, revision, board, mutations: facade(database.client) };
}
async function counts(database: TestDatabase) {
  const result = await database.client.query(`SELECT
    (SELECT count(*)::int FROM prototype_artifact_revision) AS revisions,
    (SELECT count(*)::int FROM board_transaction) AS transactions,
    (SELECT count(*)::int FROM outbox_event) AS events,
    (SELECT count(*)::int FROM idempotency_record WHERE operation = 'placement-mutation-v1') AS mutations`);
  return result.rows[0];
}
export function registerPlacementMutationContracts(harness: PostgresContractHarness): void {
  test("[PLM01] save, pin, layout, remove, place, fork and restore preserve independent pins", async () => harness.withDatabase(async database => {
    const { store, revision, board, mutations } = await seed(database, 2);
    const save = await mutations.mutate({ ...base("save"), operation: "save", target: expected(board.elements["p1"]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: "Edited" } }, context);
    assert.equal(save.revision?.revisionNumber, 2); assert.equal(save.revision?.status, "kept");
    let current = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(expected(current.elements["p2"]!).revisionId, "r1");
    const update = await mutations.mutate({ ...base("move"), operation: "update", target: expected(current.elements["p2"]!), patch: { x: 45, width: 600, bookmarked: true } }, context);
    assert.equal(update.placement?.transform.x, 45); assert.equal((await store.listArtifactRevisions("artifact")).length, 2);
    const pin = await mutations.mutate({ ...base("pin"), operation: "pin", target: expected(update.placement!), revisionId: save.revision!.revisionId }, context);
    assert.equal((await store.getArtifact("artifact"))?.currentRevisionId, save.revision!.revisionId);
    const remove = await mutations.mutate({ ...base("remove"), operation: "remove", target: expected(save.placement!) }, context);
    assert.equal(remove.placement, null); assert.equal((await store.getArtifact("artifact"))?.deletedAt, undefined);
    const place = await mutations.mutate({ ...base("place"), operation: "place", source, placement: placement("p3") }, context);
    assert.equal(expected(place.placement!).revisionId, "r1");
    const fork = await mutations.mutate({ ...base("fork"), operation: "fork", source, placement: placement("p4"), name: "Separate copy" }, context);
    assert.notEqual(fork.artifact!.artifactId, "artifact"); assert.equal(fork.revision!.revisionNumber, 1);
    assert.equal(fork.revision!.document.prototypeId, fork.artifact!.artifactId);
    assert.deepEqual(await store.getForkOrigin(fork.artifact!.artifactId), source);
    const restore = await mutations.mutate({ ...base("restore"), operation: "restore", target: expected(pin.placement!), expectedHeadRevisionId: save.revision!.revisionId, sourceRevisionId: "r1" }, context);
    assert.equal(restore.revision?.revisionNumber, 3); assert.equal(restore.revision?.parentRevisionId, save.revision!.revisionId);
    assert.equal(restore.revision?.restoredFromRevisionId, "r1"); assert.deepEqual(restore.revision?.document, revision.document);
    assert.equal(restore.revision?.contentHash, revision.contentHash);
    current = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(expected(current.elements["p3"]!).revisionId, "r1");
    assert.deepEqual(await counts(database), { revisions: 4, transactions: 7, events: 7, mutations: 7 });
  }));

  test("[PLM02] concurrent same-head saves accept one and reject stale placement/head CAS", async () => harness.withDatabase(async database => {
    const { mutations, revision, board } = await seed(database, 2);
    const saves: PlacementMutation[] = [1, 2].map(index => ({ ...base(`save-${index}`), operation: "save", target: expected(board.elements[`p${index}`]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: `Edit ${index}` } }));
    const results = await Promise.allSettled(saves.map(mutation => mutations.mutate(mutation, context)));
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const failure = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(failure.reason.code, "artifact_head_changed");
    assert.deepEqual(await counts(database), { revisions: 2, transactions: 1, events: 1, mutations: 1 });
    const current = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    const historical = Object.values(current.elements).find(element => expected(element).revisionId === "r1")!;
    const head = Object.values(current.elements).find(element => expected(element).revisionId !== "r1")!;
    await assert.rejects(mutations.mutate({ ...base("historical-save"), operation: "save", target: expected(historical), expectedHeadRevisionId: expected(head).revisionId, document: { ...revision.document, name: "Unsafe" } }, context), { code: "historical_pin_requires_fork" });
  }));

  test("[PLM03] business idempotency survives later Board/head changes and no-op saves", async () => harness.withDatabase(async database => {
    const { mutations, revision, board } = await seed(database);
    const request: PlacementMutation = { ...base("stable"), operation: "save", target: expected(board.elements["p1"]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: "First" } };
    const pair = await Promise.all([mutations.mutate(request, context), mutations.mutate(request, context)]);
    assert.equal(pair.filter(result => result.replayed).length, 1);
    const first = pair[0]!;
    await mutations.mutate({ ...base("second"), operation: "save", target: expected(first.placement!), expectedHeadRevisionId: first.revision!.revisionId, document: { ...first.revision!.document, name: "Second" } }, context);
    const replay = await mutations.mutate({ ...request, clientTimestamp: "2026-10-30T01:00:00.000Z" }, context);
    assert.deepEqual(replay, { ...first, replayed: true });
    await assert.rejects(mutations.mutate({ ...request, document: { ...request.document, name: "Different" } }, context), { code: "idempotency_key_reused" });
    const current = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    const target = expected(current.elements["p1"]!);
    const head = await new PostgresPrototypeArtifactStore(database.client).getRevision(target.revisionId);
    const noOp: PlacementMutation = { ...base("same"), operation: "save", target, expectedHeadRevisionId: target.revisionId, document: { ...head!.document, updatedAt: "2026-10-30T01:00:00.000Z" } };
    const unchanged = await mutations.mutate(noOp, context);
    assert.equal(unchanged.changed, false); assert.equal(unchanged.transactionId, null);
    assert.equal((await mutations.mutate(noOp, context)).replayed, true);
    assert.deepEqual(await counts(database), { revisions: 3, transactions: 2, events: 2, mutations: 3 });
  }));

  test("[PLM04] next revision uses maximum number after a legacy head rollback", async () => harness.withDatabase(async database => {
    const { mutations, store, artifact, revision, board } = await seed(database);
    await store.saveArtifactRevision({ ...artifact, currentRevisionId: "r2" }, { ...revision, revisionId: "r2", revisionNumber: 2, parentRevisionId: "r1", document: { ...revision.document, name: "Previous second" } }, "r1");
    await store.markRevisionKept("artifact", "r1");
    const saved = await mutations.mutate({ ...base("after-rollback"), operation: "save", target: expected(board.elements["p1"]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: "New third" } }, context);
    assert.equal(saved.revision?.revisionNumber, 3); assert.equal(saved.revision?.parentRevisionId, "r1");
  }));

  test("[PLM05] outbox failure rolls back content, head, pin and idempotency", async () => harness.withDatabase(async database => {
    const { revision, board, store } = await seed(database);
    const faulty: SqlClient = { query: database.client.query.bind(database.client), transaction: fn => database.client.transaction(tx => fn({ async query(sql, params) {
      if (/INSERT INTO outbox_event/u.test(sql)) throw new Error("Injected outbox boundary failure");
      return tx.query(sql, params);
    } })) };
    const request: PlacementMutation = { ...base("rollback"), operation: "save", target: expected(board.elements["p1"]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: "Attempt" } };
    await assert.rejects(facade(faulty).mutate(request, context), /Injected outbox boundary failure/);
    assert.deepEqual(await counts(database), { revisions: 1, transactions: 0, events: 0, mutations: 0 });
    assert.equal((await store.getArtifact("artifact"))?.currentRevisionId, "r1");
    assert.equal((await facade(database.client).mutate(request, context)).replayed, false);
  }));

  test("[PLM06] compatibility and authorization run after waiting for the authoritative Board lock", async () => harness.withDatabase(async database => {
    const { board, revision } = await seed(database);
    let release!: () => void, locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    const blocker = database.client.transaction(async tx => {
      await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [context.boardId]); locked();
      await hold;
      const future: BoardDocument = structuredClone(board); future.schemaVersion = 2;
      await tx.query("UPDATE board_snapshot SET document = $2::jsonb WHERE board_id = $1", [context.boardId, JSON.stringify(future)]);
    });
    await ready;
    let authorizationCalls = 0;
    const waiting = new PostgresPlacementMutationFacade(database.client, { authorize: async () => { authorizationCalls++; }, now: () => NOW }).mutate({ ...base("future-board"), operation: "save", target: expected(board.elements["p1"]!), expectedHeadRevisionId: "r1", document: { ...revision.document, name: "Cannot write" } }, context);
    release(); await blocker;
    await assert.rejects(waiting, { code: "artifact_client_upgrade_required" });
    assert.equal(authorizationCalls, 1);
    const forbidden = new PostgresPlacementMutationFacade(database.client, { authorize: async () => { throw new PlacementMutationError(403, "project_write_forbidden", "Revoked"); } });
    await assert.rejects(forbidden.mutate({ ...base("revoked"), operation: "remove", target: expected(board.elements["p1"]!) }, context), { code: "project_write_forbidden" });
    assert.deepEqual(await counts(database), { revisions: 1, transactions: 0, events: 0, mutations: 0 });
  }));

  test("[PLM07] legacy facade rejects multiple and historical placements under lock", async () => harness.withDatabase(async database => {
    const { board, store, artifact, revision } = await seed(database, 2);
    const input = {
      command: { commandId: "legacy", boardId: context.boardId, idempotencyKey: "legacy", preconditions: [], clientTimestamp: NOW, operations: [{ operationId: "legacy-move", schemaVersion: 1, type: "transformElements" as const, transforms: [{ elementId: "p1", transform: { x: 10, y: 0, scaleX: 1, scaleY: 1, rotation: 0 } }] }] },
      context: { tenantId: context.tenantId, actor: { actorId: context.actorId, actorType: "human" as const }, transactionId: "legacy-tx", acceptedAt: NOW, snapshotId: "legacy-snapshot", outboxEventId: "legacy-event", correlationId: "legacy" },
    };
    await assert.rejects(new PostgresPrototypeDraftSaveFacade(database.client).saveDraft({ board: input }), { code: "placement_protocol_required" });
    const single = structuredClone(board); delete single.elements["p2"]; single.orderByParent.root = ["p1"];
    await database.client.query("UPDATE board_snapshot SET document = $2::jsonb WHERE board_id = $1", [context.boardId, JSON.stringify(single)]);
    await store.saveArtifactRevision({ ...artifact, currentRevisionId: "r2" }, { ...revision, revisionId: "r2", revisionNumber: 2, parentRevisionId: "r1", document: { ...revision.document, name: "Head" } }, "r1");
    await assert.rejects(new PostgresPrototypeDraftSaveFacade(database.client).saveDraft({ board: input }), { code: "placement_protocol_required" });
    await store.markRevisionKept("artifact", "r1");
    assert.equal((await new PostgresPrototypeDraftSaveFacade(database.client).saveDraft({ board: input }))?.status, "accepted");
  }));

  test("[PLM08] deleting then recreating an ID cannot satisfy stale placement CAS", async () => harness.withDatabase(async database => {
    const { board, mutations } = await seed(database);
    const target = expected(board.elements["p1"]!);
    await mutations.mutate({ ...base("delete"), operation: "remove", target }, context);
    await assert.rejects(mutations.mutate({ ...base("reuse"), operation: "place", source, placement: placement("p1") }, context), { code: "placement_id_reused" });
    await assert.rejects(mutations.mutate({ ...base("stale"), operation: "update", target, patch: { x: 900 } }, context), { code: "placement_changed" });
  }));
}
