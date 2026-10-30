import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, type ArtifactPlacementMutationResult, type ArtifactLibraryPage, type PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:native-owner", email: "native-owner@example.com", displayName: "Native owner", authMethod: "google" };
const viewer: ProductRequestIdentity = { actorId: "google:native-viewer", email: "native-viewer@example.com", displayName: "Native viewer", authMethod: "google" };
const outsider: ProductRequestIdentity = { actorId: "google:native-outsider", email: "native-outsider@example.com", displayName: "Native outsider", authMethod: "google" };
const now = "2026-10-30T00:00:00.000Z";
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "image/png", sizeBytes: bytes.length };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
function target(element: BoardElement) {
  assert.ok(element.type === "poster" || element.type === "model3d");
  return { placementId: element.id, artifactId: element.artifactId, revisionId: element.artifactRevisionId, elementRevision: element.elementRevision };
}
type Workspace = { board: BoardDocument; prototypes: { elementId: string; artifactHeadRevisionId: string; revision: { revisionId: string; document: unknown } }[]; canvas: { prototypeCount: number } };

test("native HTTP mutation boundary keeps exact resources and mixed workspace projections through save and restart", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime(); const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}`;
  const boardPath = (suffix: string) => path(`${suffix}?boardId=${config.boardId}`);
  const read = async () => value<Workspace>(await workspace({ method: "GET", path: boardPath("/workspace") }, owner));
  const mutate = (body: Record<string, unknown>, capabilities: unknown = ARTIFACT_CLIENT_CAPABILITIES) => workspace({ method: "POST", path: boardPath("/artifact-mutations"), body: { clientTimestamp: now, ...body }, ...(capabilities === null ? {} : { artifactCapabilities: capabilities }) }, owner);
  const scene = initialPosterScene(); scene.assets["photo"] = { byteLength: bytes.length, mediaType: "image/png", width: 1, height: 1 };
  const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "native-poster", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene, resources: { photo: resource } } };
  const placement = { placementId: "poster-card", x: 0, y: 0, width: 400, height: 300 };
  const create = { operation: "create", mutationId: "create-poster", document, placement, resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "photo-upload" } }] };
  try {
    await runtime.start(); await read();
    value(await workspace({ method: "POST", path: path("/artifact-resource-uploads"), body: { schemaVersion: 1, uploadId: "photo-upload", resource, dataBase64: bytes.toString("base64") } }, owner), 201);
    value(await mutate(create, null), 409);
    const first = value<ArtifactPlacementMutationResult>(await mutate(create));
    assert.equal(first.revision?.document.kind, "poster"); assert.equal(first.placement?.type, "poster");
    assert.equal(value<ArtifactPlacementMutationResult>(await mutate(create)).replayed, true);
    let projected = await read(); assert.equal(projected.prototypes.length, 1);
    assert.deepEqual(projected.prototypes[0]!.revision.document, first.revision!.document);
    assert.equal(projected.prototypes[0]!.artifactHeadRevisionId, first.revision!.revisionId);
    value(await workspace({ method: "POST", path: boardPath("/placement-mutations"), artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES, body: { operation: "update", mutationId: "old-native", clientTimestamp: now, target: target(first.placement!), patch: { x: 10 } } }, owner), 409);
    const library = value<ArtifactLibraryPage>(await workspace({ method: "GET", path: path("/artifact-library") }, owner));
    assert.equal(library.items[0]!.documentSupport, "editable"); assert.equal(library.items[0]!.capabilities.place, true);
    const saved = value<ArtifactPlacementMutationResult>(await mutate({ operation: "save", mutationId: "save-poster", target: target(first.placement!), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...first.revision!.document, name: "Poster saved" }, resources: [{ hash: resource.hash, source: { kind: "revision", artifactId: document.prototypeId, revisionId: first.revision!.revisionId } }],
      keepPreviousPlacement: { ...placement, placementId: "poster-previous", x: 500 } }));
    projected = await read(); assert.equal(projected.prototypes.length, 2);
    assert.equal(projected.prototypes.find(item => item.elementId === "poster-previous")!.revision.revisionId, first.revision!.revisionId);
    assert.equal(projected.prototypes.find(item => item.elementId === "poster-previous")!.artifactHeadRevisionId, saved.revision!.revisionId);
    assert.deepEqual(value<Buffer>(await workspace({ method: "GET", path: path(`/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=${document.prototypeId}&revisionId=${saved.revision!.revisionId}`) }, owner)), bytes);
    await pool.query(`INSERT INTO project_membership (tenant_id,project_id,actor_id,email,normalized_email,display_name,role,created_by,created_at,updated_by,updated_at)
      VALUES ($1,$2,$3,$4,$4,$5,'viewer',$6,$7,$6,$7)`, [config.tenantId, config.projectId, viewer.actorId, viewer.email, viewer.displayName, owner.actorId, now]);
    const shareRequest = { method: "POST", path: path("/share-links"), body: {
      target: { kind: "artifact_revision", artifactId: document.prototypeId, revisionId: first.revision!.revisionId },
      audience: "project_members", capabilities: ["view"], expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), idempotencyKey: "native-share",
    } };
    value(await workspace(shareRequest, viewer), 403);
    const share = value<{ shareLink: { linkId: string } }>(await workspace(shareRequest, owner), 201);
    const sharePath = `/api/share-links/${share.shareLink.linkId}`;
    const shared = value<{ preview: { kind: string; artifact: { kind: string }; revision: { document: unknown } } }>(await workspace({ method: "GET", path: sharePath }, viewer));
    assert.equal(shared.preview.kind, "artifact_revision"); assert.equal(shared.preview.artifact.kind, "poster");
    assert.deepEqual(shared.preview.revision.document, first.revision!.document, "member shares retain their exact pinned native revision");
    const sharedResourcePath = path(`/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=${document.prototypeId}&revisionId=${first.revision!.revisionId}`);
    assert.deepEqual(value<Buffer>(await workspace({ method: "GET", path: sharedResourcePath }, viewer)), bytes);
    value(await workspace({ method: "GET", path: path(`/artifact-resources/${encodeURIComponent(resource.hash)}?uploadId=photo-upload`) }, viewer), 404);
    value(await workspace({ method: "GET", path: sharePath }, outsider), 404);
    value(await workspace({ method: "GET", path: sharedResourcePath }, outsider), 404);
    value(await workspace({ method: "POST", path: path(`/share-links/${share.shareLink.linkId}/revoke`), body: { expectedStatus: "active", idempotencyKey: "native-share-revoke" } }, owner));
    const revoked = value<{ shareLink: { status: string }; preview?: unknown }>(await workspace({ method: "GET", path: sharePath }, viewer));
    assert.equal(revoked.shareLink.status, "revoked"); assert.equal(revoked.preview, undefined);
    // Revoking a member link hides its preview; it does not revoke the member's Project access.
    assert.deepEqual(value<Buffer>(await workspace({ method: "GET", path: sharedResourcePath }, viewer)), bytes);
    await pool.query("DELETE FROM project_membership WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3", [config.tenantId, config.projectId, viewer.actorId]);
    value(await workspace({ method: "GET", path: sharePath }, viewer), 404);
    value(await workspace({ method: "GET", path: sharedResourcePath }, viewer), 404);
    const sceneDocument = { schemaVersion: 1, kind: "scene", prototypeId: "native-scene", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() };
    value(await mutate({ operation: "create", mutationId: "create-scene", document: sceneDocument, placement: { ...placement, placementId: "scene-card", x: 1000 }, resources: [] }));
    projected = await read(); assert.equal(projected.prototypes.length, 3); assert.equal(projected.canvas.prototypeCount, 3);
    const organization = { action: "create_frame", idempotencyKey: "native-frame", expectedBoardRevision: projected.board.boardRevision, clientTimestamp: now, name: "Native group", frame: { x: 0, y: 0, width: 1500, height: 500 }, children: projected.prototypes.map((item, index) => ({ elementId: item.elementId, x: index * 450, y: 40 })) };
    value(await workspace({ method: "POST", path: boardPath("/canvas-organization"), body: organization }, owner), 409);
    value(await workspace({ method: "POST", path: boardPath("/canvas-organization"), body: organization, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES }, owner));
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    projected = await read(); assert.equal(projected.prototypes.length, 3); assert.ok(projected.prototypes.every(item => projected.board.elements[item.elementId]!.parentId));
    // Future revisions remain complete in read projections and make the Board read-only.
    const future = { ...first.revision!.document, schemaVersion: 2, future: { preserved: ["原始字段", 1, null] } };
    await pool.query("UPDATE prototype_artifact_revision SET document=$1::jsonb WHERE revision_id=$2", [JSON.stringify(future), first.revision!.revisionId]);
    assert.deepEqual((await read()).prototypes.find(item => item.elementId === "poster-previous")!.revision.document, future);
    value(await mutate({ operation: "update", mutationId: "future-guard", target: target(projected.board.elements["scene-card"]!), patch: { x: 1 } }), 409);
    const futureShare = value<{ shareLink: { linkId: string } }>(await workspace({ ...shareRequest, body: { ...shareRequest.body, idempotencyKey: "future-share" } }, owner), 201);
    const futureSharePath = `/api/share-links/${futureShare.shareLink.linkId}`;
    assert.deepEqual(value<{ preview: { revision: { document: unknown } } }>(await workspace({ method: "GET", path: futureSharePath }, owner)).preview.revision.document, future);
    await pool.query("UPDATE prototype_artifact_revision SET document=$1::jsonb WHERE revision_id=$2", [JSON.stringify({ ...first.revision!.document, content: {} }), first.revision!.revisionId]);
    value(await workspace({ method: "GET", path: futureSharePath }, owner), 409);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
