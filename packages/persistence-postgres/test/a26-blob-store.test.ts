import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BlobStoreValidationError } from "@societas/blob-store-contracts";
import { PostgresA26BlobStore, type SqlClient, type SqlExecutor, type SqlResult } from "../src/index.js";

function result(rows: Record<string, unknown>[] = [], rowCount = rows.length): SqlResult {
  return { rows, rowCount };
}

test("put rejects missing write capability before SQL", async () => {
  let queries = 0;
  const client: SqlClient = { async query() { queries += 1; return result(); }, async transaction(action) { return action(this); } };
  const bytes = new TextEncoder().encode("x");
  const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  await assert.rejects(
    new PostgresA26BlobStore(client).put({ access: { actorId: "actor-1", projectId: "project-1", capabilities: ["read"] }, expectedHash: hash, class: "source", scope: { class: "source", ownerKind: "candidate_revision", ownerRevisionId: "revision-1" }, mediaType: "text/plain", retention: { kind: "staged", gcEligibleAfter: "2026-07-19T00:00:00.000Z" }, bytes }),
    (error) => error instanceof BlobStoreValidationError
      && error.code === "authorization_mismatch"
      && error.path === "$.access.capabilities",
  );
  assert.equal(queries, 0);
});

test("put writes bytes and canonical descriptor in one transaction", async () => {
  const queries: string[] = [];
  const tx: SqlExecutor = { async query(text) { queries.push(text.replace(/\s+/g, " ").trim()); return text.includes("INSERT INTO content_blob_descriptor") ? result([{ scope_key: "x" }]) : result([{ content_hash: "x" }]); } };
  const client: SqlClient = { ...tx, async transaction(action) { return action(tx); } };
  const bytes = new TextEncoder().encode("x");
  const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const descriptor = await new PostgresA26BlobStore(client).put({ access: { actorId: "actor-1", projectId: "project-1", capabilities: ["write"] }, expectedHash: hash, class: "source", scope: { class: "source", ownerKind: "candidate_revision", ownerRevisionId: "revision-1" }, mediaType: "text/plain", retention: { kind: "staged", gcEligibleAfter: "2026-07-19T00:00:00.000Z" }, bytes });
  assert.equal(descriptor.hash, hash);
  assert.ok(queries.some((query) => query.startsWith("INSERT INTO content_blob ")));
  assert.ok(queries.some((query) => query.startsWith("INSERT INTO content_blob_descriptor ")));
});

test("metadata operations omit b.bytes while read loads bytes without copying", async () => {
  const bytes = new TextEncoder().encode("hello-blob");
  const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const scope = { class: "source" as const, ownerKind: "candidate_revision" as const, ownerRevisionId: "rev-1" };
  const queries: string[] = [];
  const rowBase = {
    project_id: "project-1",
    content_hash: hash,
    blob_class: "source",
    media_type: "text/plain",
    size_bytes: bytes.byteLength,
    created_at: "2026-07-19T00:00:00.000Z",
    scope,
    retention: { kind: "staged", gcEligibleAfter: "2026-07-19T00:00:00.000Z" },
  };
  const sharedBuffer = Buffer.from(bytes);
  const tx: SqlExecutor = {
    async query(text) {
      const normalized = text.replace(/\s+/g, " ").trim();
      queries.push(normalized);
      if (normalized.startsWith("SELECT ")) {
        if (normalized.includes("b.bytes")) {
          return result([{ ...rowBase, bytes: sharedBuffer }]);
        }
        return result([rowBase]);
      }
      return result([], 1);
    },
  };
  const client: SqlClient = { ...tx, async transaction(action) { return action(tx); } };
  const store = new PostgresA26BlobStore(client);

  await store.updateRetention({
    access: { actorId: "actor-1", projectId: "project-1", capabilities: ["retain"] },
    hash,
    expectedClass: "source",
    expectedScope: scope,
    retention: { kind: "referenced" },
  });
  const retentionSelect = queries.find((q) => q.startsWith("SELECT "));
  assert.ok(retentionSelect);
  assert.ok(!retentionSelect.includes("b.bytes"), "updateRetention must not select BYTEA bytes");

  queries.length = 0;
  const gc = await store.deleteIfUnreferenced({
    access: { actorId: "actor-1", projectId: "project-1", capabilities: ["gc"] },
    hash,
    expectedClass: "source",
    expectedScope: scope,
    observedAt: "2026-07-20T00:00:00.000Z",
  });
  assert.equal(gc, true);
  const gcSelect = queries.find((q) => q.startsWith("SELECT "));
  assert.ok(gcSelect);
  assert.ok(!gcSelect.includes("b.bytes"), "deleteIfUnreferenced must not select BYTEA bytes");

  queries.length = 0;
  const readResult = await store.read({
    access: { actorId: "actor-1", projectId: "project-1", capabilities: ["read"] },
    hash,
    expectedClass: "source",
    expectedScope: scope,
    maxSizeBytes: 100,
    readAt: "2026-07-19T00:00:00.000Z",
  });
  assert.ok(readResult);
  assert.equal(readResult.bytes.buffer, sharedBuffer.buffer, "read should return a zero-copy view over row.bytes");
  assert.equal(readResult.verifiedHash, hash);
  assert.ok(queries[0]?.includes("b.bytes"));
});
