import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { Pool } from "pg";

import { createPgSqlClient, migratePostgresPersistence, PostgresImageArtifactStore } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createImageAssetHandler, type ImageAssetHandlerResponse } from "../src/image-asset-handler.js";

const FIRST = "2026-11-03T00:00:00.000Z";
const LATER = "2026-11-03T00:00:01.000Z";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5ZkAAAAASUVORK5CYII=";
const body = { idempotencyKey: "image-retry", fileName: "reference.png", mediaType: "image/png", bytesBase64: PNG };
const request = (upload = body, projectId = "project-1") => ({ method: "POST", path: `/api/projects/${projectId}/image-assets/uploads`, body: upload });
const view = (response: ImageAssetHandlerResponse) => response.body as { revisionId: string; createdAt: string; contentUrl: string };

async function fixture() {
  const database = await startTestPostgres();
  const pools = [1, 2].map(() => new Pool({ connectionString: database.getConnectionUri(), max: 1 }));
  try { await migratePostgresPersistence(createPgSqlClient(pools[0]!)); }
  catch (error) { await Promise.all(pools.map(pool => pool.end())); await database.stop(); throw error; }
  return {
    pools,
    handler(index: number, at: string, projectId = "project-1", actorId = "human-1") {
      return createImageAssetHandler(new PostgresImageArtifactStore(createPgSqlClient(pools[index]!)), {
        projectId, actorId, authorizeProject: id => id === projectId,
      }, { now: () => at });
    },
    async counts() {
      return (await pools[0]!.query(`SELECT
        (SELECT COUNT(*)::int FROM image_artifact) AS artifacts,
        (SELECT COUNT(*)::int FROM image_artifact_revision) AS revisions,
        (SELECT COUNT(*)::int FROM image_artifact_write_idempotency) AS replays`)).rows[0];
    },
    async close() { await Promise.all(pools.map(pool => pool.end())); await database.stop(); },
  };
}

test("upload retries after the server clock advances recover the original revision without accepting changed requests", { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const first = await f.handler(0, FIRST)(request());
    assert.equal(first.statusCode, 201, JSON.stringify(first.body));
    // A separate store/pool models a retry reaching a different server instance.
    const replay = await f.handler(1, LATER)(request());
    assert.equal(replay.statusCode, 201, JSON.stringify(replay.body));
    assert.deepEqual(replay, first);
    assert.equal(view(replay).createdAt, FIRST);
    const stored = await new PostgresImageArtifactStore(createPgSqlClient(f.pools[1]!)).getRevision("project-1", view(replay).revisionId);
    assert.equal(stored?.artifact.createdAt, FIRST);
    assert.equal(stored?.revision.createdAt, FIRST);
    const content = await f.handler(1, LATER)({ method: "GET", path: view(replay).contentUrl });
    assert.deepEqual(content.body, Buffer.from(PNG, "base64"));

    for (const changed of [
      { ...body, fileName: "different.png" },
      { ...body, bytesBase64: Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from([0])]).toString("base64") },
    ]) {
      const conflict = await f.handler(1, LATER)(request(changed));
      assert.equal(conflict.statusCode, 409, JSON.stringify(conflict.body));
    }
    const wrongType = await f.handler(1, LATER)(request({ ...body, mediaType: "image/jpeg" }));
    assert.notEqual(wrongType.statusCode, 201, "A changed media type must not replay the saved upload.");
    assert.deepEqual(await f.counts(), { artifacts: 1, revisions: 1, replays: 1 });
    assert.deepEqual(await f.handler(0, LATER)(request()), first, "Rejected requests must not corrupt the original replay.");

    assert.equal((await f.handler(0, LATER)(request(body, "project-2"))).statusCode, 404);
    const otherActor = await f.handler(0, LATER, "project-1", "human-2")(request());
    const otherProject = await f.handler(1, LATER, "project-2")(request(body, "project-2"));
    assert.equal(otherActor.statusCode, 201);
    assert.equal(otherProject.statusCode, 201);
    assert.notEqual(view(otherActor).revisionId, view(first).revisionId);
    assert.notEqual(view(otherProject).revisionId, view(first).revisionId);
    assert.equal((await f.handler(1, LATER, "project-2")({ method: "GET", path: view(first).contentUrl })).statusCode, 404);
    assert.deepEqual(await f.counts(), { artifacts: 3, revisions: 3, replays: 3 });
  } finally { await f.close(); }
});

test("concurrent upload requests with different server timestamps converge, while concurrent payload drift conflicts", { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const [left, right] = await Promise.all([f.handler(0, FIRST)(request()), f.handler(1, LATER)(request())]);
    assert.equal(left.statusCode, 201, JSON.stringify(left.body));
    assert.equal(right.statusCode, 201, JSON.stringify(right.body));
    assert.deepEqual(left, right);
    assert.ok([FIRST, LATER].includes(view(left).createdAt));
    assert.deepEqual(await f.counts(), { artifacts: 1, revisions: 1, replays: 1 });

    const raced = { ...body, idempotencyKey: "changed-concurrent-upload" };
    const changed = { ...raced, fileName: "other-reference.png" };
    const results = await Promise.all([f.handler(0, FIRST)(request(raced)), f.handler(1, LATER)(request(changed))]);
    assert.deepEqual(results.map(result => result.statusCode).sort(), [201, 409]);
    const winner = results[0]!.statusCode === 201 ? raced : changed;
    const loser = winner === raced ? changed : raced;
    const original = results.find(result => result.statusCode === 201)!;
    assert.deepEqual(await f.handler(0, LATER)(request(winner)), original);
    assert.equal((await f.handler(1, LATER)(request(loser))).statusCode, 409);
    assert.deepEqual(await f.counts(), { artifacts: 2, revisions: 2, replays: 2 });
  } finally { await f.close(); }
});
