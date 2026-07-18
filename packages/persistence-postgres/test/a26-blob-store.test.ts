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
