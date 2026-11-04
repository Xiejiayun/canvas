import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { BoardElement } from "@societas/board-schema";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, admitNativeArtifactResources, type ArtifactPlacementMutation, type PlacementMutationTarget, type PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { PostgresArtifactMutationFacade, PostgresArtifactResourceStore, PostgresBoardHistoryFacade, PostgresEditableArtifactStore, PostgresPrototypeArtifactStore, PostgresPlacementMutationFacade, placementContentHash, type SqlClient } from "../src/index.js";
import { boardDocument } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const NOW = "2026-10-30T00:00:00.000Z";
const context = { tenantId: "tenant-1", projectId: "project-native", boardId: "native-board", actorId: "native-author", actorType: "human" as const, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES };
const base = (mutationId: string) => ({ mutationId, clientTimestamp: NOW });
const place = (placementId: string) => ({ placementId, x: 10, y: 20, width: 400, height: 300 });
const target = (element: BoardElement): PlacementMutationTarget => {
  assert.ok(element.type === "poster" || element.type === "model3d" || element.type === "ui" || element.type === "diagram");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
};
const options = { authorize: async () => {}, admitDocument: admitNativeArtifactResources };
const facade = (client: SqlClient) => new PostgresArtifactMutationFacade(client, { authorize: async () => {}, resources: options, now: () => NOW });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(png).digest("hex")}`, mediaType: "image/png", sizeBytes: png.length };
function poster(): PosterArtifactDocument {
  const scene = initialPosterScene(); scene.assets["image"] = { byteLength: png.length, mediaType: "image/png", width: 1, height: 1 };
  return { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: NOW, updatedAt: NOW, content: { format: "canvas-poster/1", scene, resources: { image: resource } } };
}
async function seed(database: TestDatabase) {
  const board = boardDocument(0, context.boardId); board.projectId = context.projectId; board.elements = {}; board.orderByParent = { root: [] };
  await database.boardAdapter.saveBoardSnapshot({ snapshotId: "native-initial", boardId: board.id, boardSequence: 0, document: board, contentHash: placementContentHash(board), createdAt: NOW, verified: true });
  const resources = new PostgresArtifactResourceStore(database.client, options);
  await resources.upload({ schemaVersion: 1, uploadId: "image-upload", resource, dataBase64: png.toString("base64") }, context);
  const request: ArtifactPlacementMutation = { ...base("create"), operation: "create", document: poster(), placement: place("p1"), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "image-upload" } }] };
  return { mutations: facade(database.client), store: new PostgresEditableArtifactStore(database.client), resources, request };
}
async function counts(database: TestDatabase) {
  return (await database.client.query(`SELECT (SELECT count(*)::int FROM prototype_artifact_revision) AS revisions,
    (SELECT count(*)::int FROM artifact_revision_resource) AS manifests, (SELECT count(*)::int FROM board_transaction) AS transactions,
    (SELECT count(*)::int FROM outbox_event) AS events, (SELECT count(*)::int FROM idempotency_record WHERE operation='artifact-mutation-v1') AS mutations`)).rows[0];
}
export function registerNativeArtifactMutationContracts(harness: PostgresContractHarness): void {
  test("[NAM05] Scene render origins bind authorized immutable revisions while PNG bytes survive save, fork and restore", async () => harness.withDatabase(async database => {
    const { mutations, store, resources } = await seed(database);
    const sourceDocument = { schemaVersion: 1 as const, kind: "scene" as const, prototypeId: "source-scene", name: "Render source", createdAt: NOW, updatedAt: NOW, content: createEmptyDocument() };
    const source = await mutations.mutate({ ...base("source"), operation: "create", document: sourceDocument, placement: place("scene-source"), resources: [] }, context);
    // A real 64 x 64 PNG fixture. Origin metadata records client rendering inputs;
    // neither this admission test nor the contract attests to server rasterization.
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAmElEQVR4nO3QMREAIBDAsDeEIZTgHmRkoEP2Xmftc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0Bok3h0p/m5GwAAAAASUVORK5CYII=", "base64");
    const rendered = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "image/png", sizeBytes: bytes.length };
    await resources.upload({ schemaVersion: 1, uploadId: "scene-png", resource: rendered, dataBase64: bytes.toString("base64") }, context);
    const document = poster();
    document.content.resources["image"] = rendered;
    document.content.scene.assets["image"] = { byteLength: bytes.length, mediaType: "image/png", width: 64, height: 64 };
    document.resourceOrigins = { image: { kind: "scene-render", source: { artifactId: sourceDocument.prototypeId, revisionId: source.revision!.revisionId, contentHash: source.revision!.contentHash }, imageHash: rendered.hash, viewId: "default", camera: structuredClone(sourceDocument.content.scene.views["default"]!), environment: structuredClone(sourceDocument.content.scene.environment), recipe: { renderer: "canvas-scene/1", width: 64, height: 64, pixelRatio: 1, format: "image/png", helpers: false, transparent: false } } };
    const request = { ...base("derived"), operation: "create" as const, document, placement: place("render-poster"), resources: [{ hash: rendered.hash, source: { kind: "upload" as const, uploadId: "scene-png" } }] };
    const before = await counts(database);
    const wrongHash = structuredClone(request); wrongHash.document.resourceOrigins!.image!.source.contentHash = "different-content";
    await assert.rejects(mutations.mutate(wrongHash, context), { code: "artifact_resource_admission_failed" });
    const wrongCamera = structuredClone(request), camera = wrongCamera.document.resourceOrigins!.image!.camera;
    assert.equal(camera.projection, "perspective"); if (camera.projection !== "perspective") throw new Error("Perspective fixture required"); camera.position[0] += 1;
    await assert.rejects(mutations.mutate(wrongCamera, context), { code: "artifact_resource_admission_failed" });
    const missingView = structuredClone(request); missingView.document.resourceOrigins!.image!.viewId = "missing";
    await assert.rejects(mutations.mutate(missingView, context), { code: "artifact_resource_admission_failed" });
    assert.deepEqual(await counts(database), before, "Rejected origins leave no revisions, manifests or transactions");
    const first = await mutations.mutate(request, context);
    const sourceNext = await mutations.mutate({ ...base("source-head"), operation: "save", target: target(source.placement!), expectedHeadRevisionId: source.revision!.revisionId, document: { ...sourceDocument, name: "Later source" }, resources: [] }, context);
    await mutations.mutate({ ...base("remove-source-placement"), operation: "remove", target: target(sourceNext.placement!) }, context);
    const saved = await mutations.mutate({ ...base("derived-save"), operation: "save", target: target(first.placement!), expectedHeadRevisionId: first.revision!.revisionId, document: { ...document, name: "Edited Poster" }, resources: [{ hash: rendered.hash, source: { kind: "revision", artifactId: document.prototypeId, revisionId: first.revision!.revisionId } }] }, context);
    const fork = await mutations.mutate({ ...base("derived-fork"), operation: "fork", source: { artifactId: document.prototypeId, revisionId: first.revision!.revisionId }, placement: place("fork-render") }, context);
    const restored = await mutations.mutate({ ...base("derived-restore"), operation: "restore", target: target(saved.placement!), expectedHeadRevisionId: saved.revision!.revisionId, sourceRevisionId: first.revision!.revisionId }, context);
    for (const result of [saved, fork, restored]) {
      assert.equal(result.revision!.document.kind, "poster");
      if (result.revision!.document.kind !== "poster") throw new Error("Poster fixture expected");
      assert.deepEqual(result.revision!.document.resourceOrigins, document.resourceOrigins);
      assert.deepEqual((await resources.read(rendered.hash, { kind: "revision", artifactId: result.revision!.artifactId, revisionId: result.revision!.revisionId }, context)).bytes, Uint8Array.from(bytes));
    }
    assert.equal((await store.getArtifact(sourceDocument.prototypeId))!.currentRevisionId, sourceNext.revision!.revisionId);

    const foreign = { ...context, projectId: "other-project", boardId: "other-board" };
    const board = boardDocument(0, foreign.boardId); board.projectId = foreign.projectId; board.elements = {}; board.orderByParent = { root: [] };
    await database.boardAdapter.saveBoardSnapshot({ snapshotId: "other-initial", boardId: board.id, boardSequence: 0, document: board, contentHash: placementContentHash(board), createdAt: NOW, verified: true });
    const foreignSource = await mutations.mutate({ ...base("foreign-source"), operation: "create", document: { ...sourceDocument, prototypeId: "foreign-scene" }, placement: place("foreign-scene-placement"), resources: [] }, foreign);
    const crossProject = structuredClone(request); crossProject.mutationId = "cross-project"; crossProject.document.prototypeId = "cross-project-poster"; crossProject.placement.placementId = "cross-project-placement";
    crossProject.document.resourceOrigins!.image!.source = { artifactId: foreignSource.revision!.artifactId, revisionId: foreignSource.revision!.revisionId, contentHash: foreignSource.revision!.contentHash };
    const baseline = await counts(database);
    await assert.rejects(mutations.mutate(crossProject, context), { code: "artifact_resource_admission_failed" });
    assert.deepEqual(await counts(database), baseline);
  }));
  test("[NAM04] native undo and redo compensate pins without deleting revisions or advancing other placements", async () => harness.withDatabase(async database => {
    const { mutations, store, request, resources } = await seed(database);
    const first = await mutations.mutate(request, context);
    const proof = { kind: "revision" as const, artifactId: "poster", revisionId: first.revision!.revisionId };
    const second = await mutations.mutate({ ...base("save"), operation: "save", target: target(first.placement!), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...first.revision!.document, name: "New version" }, resources: [{ hash: resource.hash, source: proof }], keepPreviousPlacement: place("comparison") }, context);
    const history = new PostgresBoardHistoryFacade(database.client, { authorize: async () => {}, now: () => NOW });
    const undo = await history.mutate("undo", { mutationId: "undo", originalTransactionId: second.transactionId!, expectedTransactionId: second.transactionId! }, context);
    let board = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(target(board.elements["p1"]!).revisionId, first.revision!.revisionId); assert.equal(board.elements["comparison"], undefined);
    assert.equal((await store.getArtifact("poster"))!.currentRevisionId, second.revision!.revisionId);
    assert.equal((await store.listArtifactRevisions("poster")).length, 2);
    const redo = await history.mutate("redo", { mutationId: "redo", originalTransactionId: second.transactionId!, expectedTransactionId: undo.transaction.transactionId }, context);
    assert.equal(redo.action, "redo");
    board = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(target(board.elements["p1"]!).revisionId, second.revision!.revisionId); assert.equal(target(board.elements["comparison"]!).revisionId, first.revision!.revisionId);
    assert.deepEqual((await resources.read(resource.hash, proof, context)).bytes, Uint8Array.from(png));
  }));
  test("[NAM01] native create/save/keep-previous/fork/restore retain exact resources and independent versions", async () => harness.withDatabase(async database => {
    const { mutations, store, resources, request } = await seed(database);
    const first = await mutations.mutate(request, context);
    assert.equal(first.placement?.type, "poster"); assert.equal(first.revision?.revisionNumber, 1);
    assert.deepEqual(await counts(database), { revisions: 1, manifests: 1, transactions: 1, events: 1, mutations: 1 });
    const proof = { kind: "revision" as const, artifactId: "poster", revisionId: first.revision!.revisionId };
    const save: ArtifactPlacementMutation = { ...base("save"), operation: "save", target: target(first.placement!), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...first.revision!.document, name: "Updated poster" }, resources: [{ hash: resource.hash, source: proof }], keepPreviousPlacement: place("old-version") };
    const second = await mutations.mutate(save, context);
    let board = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(target(board.elements["old-version"]!).revisionId, first.revision!.revisionId);
    assert.equal(target(board.elements["p1"]!).revisionId, second.revision!.revisionId);
    assert.equal(second.revision?.revisionNumber, 2);
    const replay = await mutations.mutate(save, context); assert.equal(replay.replayed, true); assert.equal(replay.revision?.revisionId, second.revision!.revisionId);
    const fork = await mutations.mutate({ ...base("fork"), operation: "fork", source: { artifactId: "poster", revisionId: first.revision!.revisionId }, placement: place("fork") }, context);
    assert.notEqual(fork.artifact?.artifactId, "poster"); assert.equal(fork.revision?.revisionNumber, 1);
    assert.deepEqual((await resources.read(resource.hash, { kind: "revision", artifactId: fork.artifact!.artifactId, revisionId: fork.revision!.revisionId }, context)).bytes, Uint8Array.from(png));
    const restored = await mutations.mutate({ ...base("restore"), operation: "restore", target: target(second.placement!), expectedHeadRevisionId: second.revision!.revisionId, sourceRevisionId: first.revision!.revisionId }, context);
    assert.equal(restored.revision?.revisionNumber, 3); assert.deepEqual(restored.revision?.document, first.revision?.document);
    await mutations.mutate({ ...base("remove"), operation: "remove", target: target(restored.placement!) }, context);
    board = (await database.boardAdapter.getLatestBoardSnapshot(context.boardId))!.document;
    assert.equal(board.elements["p1"], undefined); assert.equal(target(board.elements["old-version"]!).revisionId, first.revision!.revisionId);
    assert.equal((await store.getArtifact("poster"))?.currentRevisionId, restored.revision!.revisionId);
    assert.deepEqual((await resources.read(resource.hash, proof, context)).bytes, Uint8Array.from(png));
    assert.equal((await new PostgresEditableArtifactStore(database.client).listArtifactRevisions("poster")).length, 3);
    await assert.rejects(new PostgresPrototypeArtifactStore(database.client).getArtifact("poster"));
    assert.deepEqual(await counts(database), { revisions: 4, manifests: 4, transactions: 5, events: 5, mutations: 5 });
  }));

  test("[NAM02] admission, proof, collision and outbox failures roll back every native save component", async () => harness.withDatabase(async database => {
    const { mutations, request } = await seed(database);
    const initial = await counts(database);
    assert.equal(request.operation, "create"); if (request.operation !== "create") throw new Error("fixture");
    const bad = structuredClone(request); assert.equal(bad.document.kind, "poster"); if (bad.document.kind !== "poster") throw new Error("fixture");
    bad.document.content.scene.assets["image"]!.width = 2;
    await assert.rejects(mutations.mutate(bad, context), { code: "artifact_resource_admission_failed" });
    await assert.rejects(mutations.mutate({ ...request, resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "missing" } }] }, context), { code: "resource_not_found" });
    const faulty: SqlClient = { query: database.client.query.bind(database.client), transaction: fn => database.client.transaction(tx => fn({ async query(sql, params) {
      if (/INSERT INTO outbox_event/u.test(sql)) throw new Error("Injected native outbox failure"); return tx.query(sql, params);
    } })) };
    await assert.rejects(facade(faulty).mutate(request, context), /Injected native outbox failure/);
    assert.deepEqual(await counts(database), initial);
    const created = await mutations.mutate(request, context);
    const before = await counts(database);
    await assert.rejects(mutations.mutate({ ...request, mutationId: "collision" }, context), { code: "artifact_id_reused" });
    await assert.rejects(mutations.mutate({ ...base("bad-retain"), operation: "save", target: target(created.placement!), expectedHeadRevisionId: created.revision!.revisionId,
      document: { ...created.revision!.document, name: "No partial write" }, resources: [{ hash: resource.hash, source: { kind: "revision", artifactId: "poster", revisionId: created.revision!.revisionId } }], keepPreviousPlacement: place("p1") }, context), { code: "placement_id_reused" });
    assert.deepEqual(await counts(database), before);
  }));

  test("[NAM03] Scene creates a model3d placement; old clients and stale saves cannot write mixed Boards", async () => harness.withDatabase(async database => {
    const { mutations, request } = await seed(database);
    const first = await mutations.mutate(request, context);
    const scene = { schemaVersion: 1 as const, kind: "scene" as const, prototypeId: "scene", name: "Scene", createdAt: NOW, updatedAt: NOW, content: createEmptyDocument() };
    const created = await mutations.mutate({ ...base("scene"), operation: "create", document: scene, placement: place("scene-placement"), resources: [] }, context);
    assert.equal(created.placement?.type, "model3d");
    await assert.rejects(new PostgresPlacementMutationFacade(database.client, { authorize: async () => {} }).mutate({ ...base("old-client"), operation: "remove", target: target(first.placement!) }, context), { code: "artifact_client_upgrade_required" });
    const legacyContext = { ...context, artifactCapabilities: undefined };
    await assert.rejects(mutations.mutate({ ...base("undeclared-client"), operation: "remove", target: target(first.placement!) }, legacyContext), { code: "artifact_client_upgrade_required" });
    const saves = ["A", "B"].map(name => mutations.mutate({ ...base(name), operation: "save", target: target(created.placement!), expectedHeadRevisionId: created.revision!.revisionId, document: { ...scene, name }, resources: [] }, context));
    const results = await Promise.allSettled(saves); assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const failure = results.find(result => result.status === "rejected") as PromiseRejectedResult; assert.equal(failure.reason.code, "placement_changed");
  }));
}
