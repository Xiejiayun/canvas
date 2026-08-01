import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { Artifact, ArtifactRevision } from "@societas/artifacts";

import {
  createPgSqlClient,
  ImageArtifactStoreError,
  PostgresImageArtifactStore,
  type WriteImageArtifactRevisionInput,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-01T05:00:00.000Z";

function png(width: number, height: number, marker = 0): Uint8Array {
  const bytes = new Uint8Array(25);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set(new TextEncoder().encode("IHDR"), 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes[24] = marker;
  return bytes;
}

function hash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function writeInput(
  revisionNumber = 1,
  idempotencyKey = `image-write-${revisionNumber}`,
  bytes = png(32, 24, revisionNumber),
): WriteImageArtifactRevisionInput {
  const revisionId = `image-revision-${revisionNumber}`;
  const contentHash = hash(bytes);
  const sourceHash = revisionNumber === 1 ? contentHash : hash(png(32, 24, 1));
  const artifact: Artifact = {
    id: "image-1",
    projectId: "project-1",
    kind: "image",
    currentRevisionId: revisionId,
    createdBy: "human-1",
    createdAt: CREATED_AT,
  };
  const revision: ArtifactRevision = {
    id: revisionId,
    artifactId: artifact.id,
    revisionNumber,
    ...(revisionNumber === 1 ? {} : { parentRevisionId: `image-revision-${revisionNumber - 1}` }),
    schemaVersion: 1,
    recipe: {
      kind: "image",
      schemaVersion: 1,
      sourceBlobId: sourceHash,
      steps: revisionNumber === 1 ? [] : [{ type: "filter", name: "brightness", amount: .1 }],
    },
    sourceBlobIds: [sourceHash],
    outputBlobIds: [contentHash],
    previewBlobIds: [contentHash],
    metadata: { mediaType: "image/png", width: 32, height: 24, sizeBytes: bytes.length },
    contentHash,
    provenance: {
      schemaVersion: 1,
      source: revisionNumber === 1 ? "upload" : "agent",
      ...(revisionNumber === 1 ? {} : { providerId: "image-contract-provider", modelOrAgentId: "image-contract-model" }),
      toolVersions: { "image-contract": "1.0.0" },
      inputRevisionIds: revisionNumber === 1 ? [] : [`image-revision-${revisionNumber - 1}`],
      safetyResults: [{ checkId: "image-structure", status: "passed" }],
      recipeSchemaVersion: 1,
    },
    createdBy: revisionNumber === 1 ? "human-1" : "agent-1",
    createdAt: revisionNumber === 1 ? CREATED_AT : "2026-08-01T05:01:00.000Z",
  };
  return {
    artifact,
    revision,
    actorId: revision.createdBy,
    idempotencyKey,
    bytes,
    mediaType: "image/png",
    width: 32,
    height: 24,
    sizeBytes: bytes.length,
  };
}

function expectCode(code: ImageArtifactStoreError["code"]) {
  return (error: unknown) => error instanceof ImageArtifactStoreError && error.code === code;
}

export function registerImageArtifactContracts(harness: PostgresContractHarness): void {
  test("[IM01] Image revisions, bytes, lineage, and idempotency survive runtime restart", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresImageArtifactStore(database.client);
      const initialInput = writeInput();
      const initial = await store.writeRevision(initialInput);
      assert.deepEqual(await store.writeRevision(initialInput), initial);
      assert.deepEqual((await store.readContent("project-1", initial.revision.id, "human-1"))?.bytes, initialInput.bytes);

      const successorInput = writeInput(2);
      const successor = await store.writeRevision(successorInput);
      assert.equal(successor.revision.parentRevisionId, initial.revision.id);
      assert.equal(successor.artifact.currentRevisionId, successor.revision.id);

      const restartedPool = database.createPool(2);
      try {
        const restarted = new PostgresImageArtifactStore(createPgSqlClient(restartedPool));
        const recovered = await restarted.readContent("project-1", successor.revision.id, "agent-1");
        assert.equal(recovered?.record.revision.contentHash, successorInput.revision.contentHash);
        assert.deepEqual(recovered?.bytes, successorInput.bytes);
        assert.equal(await restarted.getRevision("project-2", successor.revision.id), undefined);
      } finally {
        await restartedPool.end();
      }

      await assert.rejects(
        store.writeRevision(writeInput(2, successorInput.idempotencyKey, png(32, 24, 9))),
        expectCode("conflicting_record"),
      );
      await assert.rejects(store.writeRevision(writeInput(4)), expectCode("conflicting_record"));
      const missingSource = writeInput(3);
      const missingHash = `sha256:${"f".repeat(64)}`;
      missingSource.revision.recipe.sourceBlobId = missingHash;
      missingSource.revision.sourceBlobIds = [missingHash];
      await assert.rejects(store.writeRevision(missingSource), expectCode("invalid_record"));
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM image_artifact) AS artifacts,
           (SELECT COUNT(*)::int FROM image_artifact_revision) AS revisions,
           (SELECT COUNT(*)::int FROM image_artifact_write_idempotency) AS replays,
           (SELECT COUNT(*)::int FROM content_blob WHERE project_id = 'project-1' AND blob_class = 'source') AS blobs`,
      );
      assert.deepEqual(counts.rows[0], { artifacts: 1, revisions: 2, replays: 2, blobs: 2 });
    });
  });

  test("[IM02] concurrent exact Image writes converge across separate pools", async () => {
    await harness.withDatabase(async (database) => {
      const leftPool = database.createPool(1);
      const rightPool = database.createPool(1);
      try {
        const input = writeInput();
        const [left, right] = await Promise.all([
          new PostgresImageArtifactStore(createPgSqlClient(leftPool)).writeRevision(input),
          new PostgresImageArtifactStore(createPgSqlClient(rightPool)).writeRevision(input),
        ]);
        assert.deepEqual(left, right);
        const counts = await database.pool.query(
          `SELECT
             (SELECT COUNT(*)::int FROM image_artifact) AS artifacts,
             (SELECT COUNT(*)::int FROM image_artifact_revision) AS revisions,
             (SELECT COUNT(*)::int FROM image_artifact_write_idempotency) AS replays`,
        );
        assert.deepEqual(counts.rows[0], { artifacts: 1, revisions: 1, replays: 1 });
      } finally {
        await Promise.all([leftPool.end(), rightPool.end()]);
      }
    });
  });
}
