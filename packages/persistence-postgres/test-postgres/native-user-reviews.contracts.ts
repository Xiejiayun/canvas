import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createEmptyDocument } from "@societas/scene-core";
import { generateDemoHtmlPrototype } from "@societas/prototype-artifacts";
import { ARTIFACT_CLIENT_CAPABILITIES, admitNativeArtifactResources, type NativeUserReviewRequest } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, migratePostgresPersistence, PostgresArtifactMutationFacade, PostgresAppUserReviewStore, PostgresNativeUserReviewStore, PostgresPrototypeArtifactStore, placementContentHash } from "../src/index.js";
import { boardDocument } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const now = "2026-11-04T00:00:00.000Z";
const actor = { tenantId: "tenant-review", projectId: "project-review", actorId: "review-author", displayName: "Reviewer", interactive: true };
const context = { ...actor, boardId: "review-board", actorType: "human" as const, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES };
const options = { authorize: async () => {} };
async function seed(database: TestDatabase) {
  const board = boardDocument(0, context.boardId); board.projectId = actor.projectId; board.elements = {}; board.orderByParent = { root: [] };
  await database.boardAdapter.saveBoardSnapshot({ snapshotId: "initial", boardId: board.id, boardSequence: 0, document: board, contentHash: placementContentHash(board), createdAt: now, verified: true });
  const mutations = new PostgresArtifactMutationFacade(database.client, { ...options, resources: { ...options, admitDocument: admitNativeArtifactResources } });
  const created = await mutations.mutate({ operation: "create", mutationId: "create", clientTimestamp: now, resources: [],
    document: { schemaVersion: 1, kind: "scene", prototypeId: "review-scene", name: "Review source", createdAt: now, updatedAt: now, content: createEmptyDocument() },
    placement: { placementId: "p1", x: 0, y: 0, width: 640, height: 480 } }, context);
  const request: NativeUserReviewRequest = { schemaVersion: 1, mutationId: randomUUID(), artifactId: "review-scene", revisionId: created.revision!.revisionId,
    sourceContentHash: created.revision!.contentHash, expectedReviewId: null, decision: "ready", note: "" };
  return { mutations, created, request, store: new PostgresNativeUserReviewStore(database.client, options) };
}
export function registerNativeUserReviewContracts(harness: PostgresContractHarness): void {
  test("[NUR04] additive App review migration preserves native decisions and isolates saved App versions", async () => harness.withDatabase(async database => {
    const native = await seed(database);
    const nativeDecision = await native.store.submit(native.request, actor);
    // Reconstruct the exact pre-v45 boundary in this isolated test database.
    // Version45 only broadens this constraint; the existing rows/FKs stay intact.
    await database.client.transaction(async tx => {
      await tx.query("ALTER TABLE native_user_review DROP CONSTRAINT native_user_review_kind_check");
      await tx.query("ALTER TABLE native_user_review ADD CONSTRAINT native_user_review_kind_check CHECK (kind IN ('poster','scene'))");
      await tx.query("DELETE FROM schema_migrations WHERE version=45");
    });
    const document = generateDemoHtmlPrototype({ kind: "web", prototypeId: "review-app", intent: "Review a booking journey", now });
    const artifact = { artifactId: document.prototypeId, projectId: actor.projectId, kind: "html" as const, currentRevisionId: "app-r1", createdBy: actor.actorId, createdAt: now };
    const revision = { artifactId: artifact.artifactId, projectId: actor.projectId, revisionId: "app-r1", revisionNumber: 1, status: "draft" as const, document, contentHash: placementContentHash(document), createdBy: actor.actorId, createdAt: now };
    const artifacts = new PostgresPrototypeArtifactStore(database.client);
    await artifacts.saveArtifactRevision(artifact, revision);
    const request = { ...native.request, mutationId: "app-decision", artifactId: artifact.artifactId, revisionId: revision.revisionId, sourceContentHash: revision.contentHash };
    const apps = new PostgresAppUserReviewStore(database.client, options);
    await assert.rejects(apps.submit(request, actor), { code: "23514" });
    assert.equal((await apps.get(request.artifactId, request.revisionId, actor)).latest, null);
    await migratePostgresPersistence(database.client);
    await migratePostgresPersistence(database.client);
    assert.deepEqual(await native.store.submit(native.request, actor), { ...nativeDecision, replayed: true });
    const pool = database.createPool();
    try {
      const reopened = new PostgresAppUserReviewStore(createPgSqlClient(pool), options);
      const [first, repeated] = await Promise.all([apps.submit(request, actor), reopened.submit(request, actor)]);
      assert.deepEqual(first.review, repeated.review); assert.notEqual(first.replayed, repeated.replayed);
      assert.equal(first.review.kind, "html");
      await assert.rejects(native.store.get(request.artifactId, request.revisionId, actor), { code: "native_review_source_unsupported" });
      await assert.rejects(apps.get(native.request.artifactId, native.request.revisionId, actor), { code: "native_review_source_unsupported" });
      const changed = { ...document, name: "Revised booking" };
      await artifacts.saveArtifactRevision({ ...artifact, currentRevisionId: "app-r2" }, { ...revision, revisionId: "app-r2", revisionNumber: 2, parentRevisionId: "app-r1", document: changed, contentHash: placementContentHash(changed) }, "app-r1");
      assert.equal((await reopened.get(request.artifactId, "app-r2", actor)).latest, null);
      assert.deepEqual((await reopened.get(request.artifactId, "app-r1", actor)).latest, first.review);
      assert.equal((await reopened.get(request.artifactId, "app-r1", { ...actor, actorId: "another" })).latest, null);
      const withdrawn = await apps.submit({ ...request, mutationId: "app-withdrawal", expectedReviewId: first.review.reviewId, decision: "withdrawn" }, actor);
      assert.deepEqual((await reopened.get(request.artifactId, "app-r1", actor)).latest, withdrawn.review);
      await database.client.query("UPDATE native_user_review SET kind='poster' WHERE artifact_id=$1", [request.artifactId]);
      await assert.rejects(apps.get(request.artifactId, "app-r1", actor), { code: "native_review_corrupt" });
      assert.deepEqual((await native.store.get(native.request.artifactId, native.request.revisionId, actor)).latest, nativeDecision.review);
    } finally { await pool.end(); }
  }));
  test("[NUR01] personal reviews retain immutable history through retry, new revision and connection restart", async () => harness.withDatabase(async database => {
    const { store, request, mutations, created } = await seed(database);
    const boardBefore = await database.boardAdapter.getLatestBoardSnapshot(context.boardId);
    assert.equal((await store.get(request.artifactId, request.revisionId, actor)).latest, null);
    const first = await store.submit(request, actor);
    const second = await store.submit({ ...request, mutationId: randomUUID(), expectedReviewId: first.review.reviewId, decision: "needs_changes", note: "Move the entrance" }, actor);
    const withdrawn = await store.submit({ ...request, mutationId: randomUUID(), expectedReviewId: second.review.reviewId, decision: "withdrawn" }, actor);
    assert.deepEqual(await store.submit(request, actor), { ...first, replayed: true });
    assert.deepEqual(await database.boardAdapter.getLatestBoardSnapshot(context.boardId), boardBefore);
    assert.equal((await store.get(request.artifactId, request.revisionId, actor)).latest?.reviewId, withdrawn.review.reviewId);
    await assert.rejects(store.submit({ ...request, mutationId: randomUUID() }, actor), { code: "native_review_conflict" });
    await assert.rejects(store.submit({ ...request, note: "different" }, actor), { code: "native_review_key_reused" });
    const next = await mutations.mutate({ operation: "save", mutationId: "save", clientTimestamp: now, resources: [],
      target: { placementId: "p1", artifactId: request.artifactId, revisionId: request.revisionId, elementRevision: created.placement!.elementRevision },
      expectedHeadRevisionId: request.revisionId, document: { ...created.revision!.document, name: "Revised" } }, context);
    assert.equal((await store.get(request.artifactId, next.revision!.revisionId, actor)).latest, null);
    const pool = database.createPool();
    try {
      const reopened = new PostgresNativeUserReviewStore(createPgSqlClient(pool), options);
      assert.deepEqual((await reopened.get(request.artifactId, request.revisionId, actor)).latest, withdrawn.review);
      assert.deepEqual(await reopened.submit(request, actor), { ...first, replayed: true });
    } finally { await pool.end(); }
    assert.equal((await database.client.query("SELECT count(*)::int AS count FROM native_user_review")).rows[0]?.["count"], 3);
  }));
  test("[NUR02] concurrent decisions serialize per reviewer and exact retries commit only once", async () => harness.withDatabase(async database => {
    const { store, request } = await seed(database), pool = database.createPool();
    try {
      const other = new PostgresNativeUserReviewStore(createPgSqlClient(pool), options);
      const attempts = await Promise.all([store.submit(request, actor), other.submit(request, actor)]);
      assert.equal(attempts[0]!.review.reviewId, attempts[1]!.review.reviewId);
      assert.equal(attempts.filter(value => value.replayed).length, 1);
      const update = { ...request, expectedReviewId: attempts[0]!.review.reviewId };
      const writes = await Promise.allSettled([store.submit({ ...update, mutationId: "next-a" }, actor), other.submit({ ...update, mutationId: "next-b", decision: "needs_changes", note: "Entrance" }, actor)]);
      assert.equal(writes.filter(value => value.status === "fulfilled").length, 1);
      assert.equal((writes.find(value => value.status === "rejected") as PromiseRejectedResult).reason.code, "native_review_conflict");
      assert.equal((await store.get(request.artifactId, request.revisionId, { ...actor, actorId: "someone-else" })).latest, null);
      const separate = await other.submit(request, { ...actor, actorId: "someone-else" });
      assert.equal(separate.review.previousReviewId, null);
    } finally { await pool.end(); }
  }));
  test("[NUR03] rejects automation, wrong scope, forged metadata and changed source; insert failures roll back", async () => harness.withDatabase(async database => {
    const { store, request } = await seed(database);
    await assert.rejects(store.submit(request, { ...actor, interactive: false }), { code: "native_review_user_required" });
    await assert.rejects(store.submit({ ...request, sourceContentHash: "f".repeat(64) }, actor), { code: "native_review_source_changed" });
    await assert.rejects(store.submit(request, { ...actor, projectId: "foreign" }), { code: "native_review_source_missing" });
    await assert.rejects(store.submit({ ...request, actorId: "forged" }, actor), /unexpected/u);
    await assert.rejects(store.submit({ ...request, decision: "withdrawn" }, actor), { code: "native_review_missing" });
    await database.client.query("CREATE FUNCTION reject_review() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected write failure'; END $$");
    await database.client.query("CREATE TRIGGER reject_review BEFORE INSERT ON native_user_review FOR EACH ROW EXECUTE FUNCTION reject_review()");
    await assert.rejects(store.submit(request, actor), /injected write failure/u);
    assert.equal((await store.get(request.artifactId, request.revisionId, actor)).latest, null);
    await database.client.query("DROP TRIGGER reject_review ON native_user_review");
    const first = await store.submit(request, actor);
    let authorized = true;
    const guarded = new PostgresNativeUserReviewStore(database.client, { authorize: async () => { if (!authorized) throw new Error("revoked"); } });
    assert.deepEqual(await guarded.submit(request, actor), { ...first, replayed: true });
    authorized = false; await assert.rejects(guarded.submit(request, actor), /revoked/u);
    await database.client.query("UPDATE prototype_artifact_revision SET content_hash=$1 WHERE revision_id=$2", ["a".repeat(64), request.revisionId]);
    await assert.rejects(store.get(request.artifactId, request.revisionId, actor), { code: "native_review_source_corrupt" });
  }));
}
