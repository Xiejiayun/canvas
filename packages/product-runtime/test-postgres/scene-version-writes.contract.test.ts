import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import { createEmptyDocument, createEmptySpaceDocument } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, type ArtifactDraftRead, type ArtifactPlacementMutationResult, type SceneArtifactDocument } from "@societas/editable-artifact-contracts";
import type { BoardHistoryMutationResult } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:scene-version-writes", email: "scene-version-writes@example.com", displayName: "Scene version writes", authMethod: "google" };
const now = "2026-11-04T00:00:00.000Z";
const oldCapabilities = { protocolVersion: 1, documentVersions: { scene: [1] } };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
function upgrade(response: { statusCode: number; body: unknown }): void { assert.equal(value<{ rejection: { code: string } }>(response, 409).rejection.code, "artifact_client_upgrade_required"); }
function scene(version: 1 | 10, prototypeId = "versioned-scene"): SceneArtifactDocument {
  return { schemaVersion: 1, kind: "scene", prototypeId, name: "Versioned Scene", createdAt: now, updatedAt: now, content: version === 1 ? createEmptyDocument() : createEmptySpaceDocument() };
}
function target(element: BoardElement | null) {
  assert.ok(element?.type === "model3d");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
}
const placement = (placementId: string) => ({ placementId, x: 0, y: 0, width: 400, height: 300 });
async function fixture() {
  const postgres = await startTestPostgres(), pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let handler!: ProductRuntimeApiHandler;
  const runtime = new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { handler = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  const call = (method: string, suffix: string, body?: unknown, capabilities?: unknown) => handler({ method, path: `/api/projects/${config.projectId}${suffix}${suffix.startsWith("/artifact-drafts/") ? "" : `?boardId=${config.boardId}`}`, ...(body === undefined ? {} : { body }), ...(capabilities === undefined ? {} : { artifactCapabilities: capabilities }) }, owner);
  const readBoard = async () => value<{ board: BoardDocument }>(await call("GET", "/workspace")).board;
  const mutate = (body: object, capabilities: unknown = ARTIFACT_CLIENT_CAPABILITIES) => call("POST", "/artifact-mutations", { clientTimestamp: now, ...body }, capabilities);
  const state = async () => ({ board: await readBoard(), counts: (await pool.query(`SELECT
    (SELECT count(*)::int FROM prototype_artifact_revision) AS revisions,
    (SELECT jsonb_agg(jsonb_build_array(artifact_id,current_revision_id) ORDER BY artifact_id) FROM prototype_artifact) AS heads,
    (SELECT count(*)::int FROM artifact_revision_resource) AS manifests,
    (SELECT count(*)::int FROM artifact_edit_draft) AS drafts,
    (SELECT count(*)::int FROM artifact_draft_checkpoint) AS checkpoints,
    (SELECT count(*)::int FROM artifact_draft_resource) AS draft_resources,
    (SELECT count(*)::int FROM board_transaction) AS transactions,
    (SELECT count(*)::int FROM idempotency_record) AS idempotency,
    (SELECT count(*)::int FROM undo_lineage) AS undo_lineages`)).rows[0] });
  await runtime.start(); await readBoard();
  return { call, mutate, readBoard, state, async close() { await runtime.stop(); await pool.end(); await postgres.stop(); } };
}

test("private Scene checkpoints reject unknown incoming, stored and base versions without changing recovery state", { timeout: 120_000 }, async () => {
  const f = await fixture();
  const checkpoint = (draftId: string, document: SceneArtifactDocument, mutationId = "checkpoint", expectedDraftVersion = 0) => ({ schemaVersion: 1, draftId, mutationId, expectedDraftVersion, document, resources: [] });
  const write = (body: ReturnType<typeof checkpoint> & { baseRevisionId?: string }, capabilities?: unknown) => f.call("POST", `/artifact-drafts/${body.draftId}/checkpoint`, body, capabilities);
  const discard = (draftId: string, expectedDraftVersion: number, capabilities?: unknown) => f.call("POST", `/artifact-drafts/${draftId}/discard`, { schemaVersion: 1, expectedDraftVersion }, capabilities);
  const read = async (draftId: string) => value<ArtifactDraftRead>(await f.call("GET", `/artifact-drafts/${draftId}`));
  try {
    const advanced = checkpoint("advanced", scene(10));
    const initial = await f.state();
    for (const capabilities of [undefined, oldCapabilities]) upgrade(await write(advanced, capabilities));
    value(await write(advanced, null), 400);
    assert.deepEqual(await f.state(), initial);
    value(await write(advanced, ARTIFACT_CLIENT_CAPABILITIES));
    const original = await read("advanced"), before = await f.state();
    for (const capabilities of [undefined, oldCapabilities]) {
      upgrade(await write(checkpoint("advanced", scene(1), "downgrade", 1), capabilities));
      upgrade(await discard("advanced", 1, capabilities));
      assert.deepEqual(await read("advanced"), original);
      assert.deepEqual(await f.state(), before);
    }
    value(await write(checkpoint("advanced", { ...scene(10), name: "Updated advanced draft" }, "update", 1), ARTIFACT_CLIENT_CAPABILITIES));
    assert.equal((await read("advanced")).draftVersion, 2);
    value(await discard("advanced", 2, ARTIFACT_CLIENT_CAPABILITIES));
    value(await f.call("GET", "/artifact-drafts/advanced"), 404);

    // Missing headers retain the original private draft v1 contract only.
    value(await write(checkpoint("legacy", scene(1))));
    value(await discard("legacy", 1));
    const saved = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "create", mutationId: "base", document: scene(10), resources: [], placement: placement("base-placement") }));
    const based = { ...checkpoint("based", scene(1)), baseRevisionId: saved.revision!.revisionId };
    const beforeBase = await f.state();
    for (const capabilities of [undefined, oldCapabilities]) upgrade(await write(based, capabilities));
    assert.deepEqual(await f.state(), beforeBase);
    value(await write(based, ARTIFACT_CLIENT_CAPABILITIES));
    const storedBase = await read("based"), beforeStoredBase = await f.state();
    for (const capabilities of [undefined, oldCapabilities]) {
      upgrade(await write(checkpoint("based", scene(1), "omit-unsupported-base", 1), capabilities));
      assert.deepEqual(await read("based"), storedBase);
      assert.deepEqual(await f.state(), beforeStoredBase);
    }
    value(await write({ ...based, mutationId: "supported-base", expectedDraftVersion: 1 }, ARTIFACT_CLIENT_CAPABILITIES));
    assert.equal((await read("based")).baseRevisionId, saved.revision!.revisionId);
  } finally { await f.close(); }
});

test("Scene pin, restore and Board history validate hidden target versions and roll back every rejected write", { timeout: 120_000 }, async () => {
  const f = await fixture();
  const history = (action: "undo" | "redo", mutationId: string, originalTransactionId: string, expectedTransactionId = originalTransactionId, capabilities: unknown = ARTIFACT_CLIENT_CAPABILITIES) =>
    f.call("POST", `/board-history/${action}`, { mutationId, originalTransactionId, expectedTransactionId }, capabilities);
  const rejected = async (action: () => Promise<{ statusCode: number; body: unknown }>) => {
    const before = await f.state(); upgrade(await action()); assert.deepEqual(await f.state(), before, "rejected writes must preserve heads, pins, manifests, idempotency and history");
  };
  try {
    const first = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "create", mutationId: "create", document: scene(1), resources: [], placement: placement("scene") }));
    const advanced = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "save", mutationId: "save-advanced", target: target(first.placement), expectedHeadRevisionId: first.revision!.revisionId, document: scene(10), resources: [] }));
    const pinned = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "pin", mutationId: "pin-legacy", target: target(advanced.placement), revisionId: first.revision!.revisionId }));
    const pinAdvanced = { operation: "pin", mutationId: "old-pin", target: target(pinned.placement), revisionId: advanced.revision!.revisionId };
    const restore = { operation: "restore", mutationId: "restore", target: target(pinned.placement), expectedHeadRevisionId: advanced.revision!.revisionId, sourceRevisionId: first.revision!.revisionId };
    await rejected(() => f.mutate(pinAdvanced, oldCapabilities));
    await rejected(() => f.mutate({ ...restore, sourceRevisionId: advanced.revision!.revisionId }, oldCapabilities));
    await rejected(() => f.mutate(restore, oldCapabilities)); // A hidden newer head cannot be overwritten with a known older source.
    const legacy = value<ArtifactPlacementMutationResult>(await f.mutate(restore));
    assert.equal(legacy.revision!.document.kind, "scene");
    await rejected(() => f.mutate({ ...restore, mutationId: "unknown-source", target: target(legacy.placement), expectedHeadRevisionId: legacy.revision!.revisionId, sourceRevisionId: advanced.revision!.revisionId }, oldCapabilities));
    const repinned = value<ArtifactPlacementMutationResult>(await f.mutate({ ...pinAdvanced, mutationId: "pin-advanced", target: target(legacy.placement) }));
    const undoPin = value<BoardHistoryMutationResult>(await history("undo", "undo-pin", repinned.transactionId!));
    await rejected(() => history("redo", "old-redo-pin", repinned.transactionId!, undoPin.transaction.transactionId, oldCapabilities));
    value(await history("redo", "redo-pin", repinned.transactionId!, undoPin.transaction.transactionId));

    const current = (await f.readBoard()).elements["scene"]!;
    const removed = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "remove", mutationId: "remove", target: target(current) }));
    assert.equal((await f.readBoard()).elements["scene"], undefined);
    await rejected(() => history("undo", "old-undo-remove", removed.transactionId!, removed.transactionId!, oldCapabilities));
    value(await history("undo", "undo-remove", removed.transactionId!));
    assert.equal(target((await f.readBoard()).elements["scene"]!).revisionId, advanced.revision!.revisionId);

    value(await f.mutate({ operation: "pin", mutationId: "legacy-for-redo", target: target((await f.readBoard()).elements["scene"]!), revisionId: first.revision!.revisionId }));
    const extra = value<ArtifactPlacementMutationResult>(await f.mutate({ operation: "create", mutationId: "extra", document: scene(10, "extra-scene"), resources: [], placement: placement("extra") }));
    const undoCreate = value<BoardHistoryMutationResult>(await history("undo", "undo-extra", extra.transactionId!));
    assert.equal((await f.readBoard()).elements["extra"], undefined);
    await rejected(() => history("redo", "old-redo-create", extra.transactionId!, undoCreate.transaction.transactionId, oldCapabilities));
    value(await history("redo", "redo-extra", extra.transactionId!, undoCreate.transaction.transactionId));
    assert.equal(target((await f.readBoard()).elements["extra"]!).revisionId, extra.revision!.revisionId);
  } finally { await f.close(); }
});
