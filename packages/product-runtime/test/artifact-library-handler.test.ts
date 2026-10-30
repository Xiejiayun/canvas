import assert from "node:assert/strict";
import test from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { ArtifactLibraryReadError, PostgresArtifactLibraryReader } from "@societas/persistence-postgres";
import { createArtifactLibraryHandler } from "../src/artifact-library-handler.js";
import { authorizeArtifactLibraryRead } from "../src/artifact-library-authorization.js";

const now = "2026-10-30T00:00:00.000Z";
test("resource library URLs are Board independent and reject ambiguous pagination before reading", async () => {
  const calls: unknown[] = [];
  const port = {
    async list(page: unknown) { calls.push(page); return { schemaVersion: 1 as const, items: [] }; },
    async listRevisions() { throw new Error("unexpected"); }, async getRevision() { throw new Error("unexpected"); },
  };
  const handler = createArtifactLibraryHandler(port, "project");
  const path = "/api/projects/project/artifact-library";
  for (const suffix of ["", "?boardId=missing", "?limit=100&cursor=cursor"]) assert.equal((await handler({ method: "GET", path: path + suffix })).statusCode, 200);
  assert.deepEqual(calls, [{ limit: 30 }, { limit: 30 }, { limit: 100, cursor: "cursor" }]);
  for (const suffix of ["?limit=0", "?limit=101", "?limit=1&limit=2", "?limit=1.5", "?cursor=a&cursor=b", "?actorId=owner", "?boardId=", "?boardId=x&boardId=y"]) {
    assert.equal((await handler({ method: "GET", path: path + suffix })).statusCode, 400);
  }
  assert.equal((await handler({ method: "POST", path })).statusCode, 405);
  assert.equal((await handler({ method: "GET", path: "/api/projects/foreign/artifact-library" })).statusCode, 404);
  assert.equal(calls.length, 3);
});

test("resource exact reads preserve native and unknown documents and expose only supported actions", async () => {
  const envelope = { schemaVersion: 1, prototypeId: "artifact", name: "Retained", createdAt: now, updatedAt: now };
  const documents = [
    { ...envelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } },
    { ...envelope, kind: "scene", content: createEmptyDocument() },
    { ...envelope, kind: "blank", schemaVersion: 2, future: { ordered: [3, 1, "中文"], keep: true } },
    { ...envelope, kind: "audio", content: { futureTracks: ["immutable"] } },
  ];
  for (const document of documents) {
    const row = { artifact_id: "artifact", project_id: "project", kind: document.kind, current_revision_id: "revision", artifact_created_at: now,
      revision_id: "revision", revision_number: 1, status: "kept", document, created_at: now, created_by: "owner", content_hash: "hash" };
    const reader = new PostgresArtifactLibraryReader({ async query(sql) { return sql.includes("FROM board_head") ? { rows: [], rowCount: 0 } : { rows: [row], rowCount: 1 }; } }, { tenantId: "tenant", projectId: "project", legacyBoardId: "board", canWrite: true });
    const result = await reader.getRevision("artifact", "revision");
    assert.deepEqual(result.revision.document, document);
    assert.notEqual(result.revision.document, document);
    const supported = document.kind === "poster" || document.kind === "scene";
    assert.equal(result.revision.documentSupport, supported ? "editable" : "unsupported");
    assert.deepEqual(result.revision.capabilities, { read: true, place: supported, fork: supported, pin: supported });
    assert.deepEqual(result.artifact.capabilities, result.revision.capabilities);
  }
});

test("known invalid resources fail visibly instead of masquerading as unknown documents", async () => {
  const row = { artifact_id: "artifact", kind: "poster", document: { schemaVersion: 1, kind: "poster", prototypeId: "artifact", name: "Broken", createdAt: now, updatedAt: now, content: {} } };
  const reader = new PostgresArtifactLibraryReader({ async query() { return { rows: [row], rowCount: 1 }; } }, { tenantId: "tenant", projectId: "project", legacyBoardId: "board", canWrite: true });
  await assert.rejects(reader.getRevision("artifact", "revision"), { code: "artifact_document_unreadable" });
  const handler = createArtifactLibraryHandler({ list: async () => { throw new ArtifactLibraryReadError(409, "artifact_document_unreadable", "Invalid resource"); }, listRevisions: async () => { throw new Error(); }, getRevision: async () => { throw new Error(); } }, "project");
  assert.equal((await handler({ method: "GET", path: "/api/projects/project/artifact-library" })).statusCode, 409);
});

test("library read capabilities recheck token status, actual scope and membership", async () => {
  const identity = { actorId: "actor", email: "actor@example.com", displayName: "Reader", authMethod: "api_token" as const, apiTokenProjectId: "project", apiTokenId: "token", apiTokenScope: "write" as const };
  const scope = { tenantId: "tenant", projectId: "project" };
  for (const role of ["owner", "editor", "commenter", "viewer"]) {
    const tx = { async query(sql: string) { return { rows: [sql.includes("project_api_token") ? { scope: "read" } : { role }], rowCount: 1 }; } };
    assert.equal(await authorizeArtifactLibraryRead(tx, scope, identity, "service"), false);
  }
  await assert.rejects(authorizeArtifactLibraryRead({ async query() { return { rows: [], rowCount: 0 }; } }, scope, identity, "service"), { code: "resource_not_found" });
});
