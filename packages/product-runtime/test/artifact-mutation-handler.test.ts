import assert from "node:assert/strict";
import test from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { ARTIFACT_CLIENT_CAPABILITIES } from "@societas/editable-artifact-contracts";
import { ArtifactResourceStoreError } from "@societas/persistence-postgres";
import { createArtifactMutationHandler } from "../src/artifact-mutation-handler.js";
const context = { tenantId: "tenant", projectId: "project", boardId: "board", actorId: "editor", actorType: "human" as const };
const now = "2026-10-30T00:00:00.000Z";
const body = { operation: "create", mutationId: "native-1", clientTimestamp: now,
  document: { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: now, updatedAt: now, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } },
  resources: [], placement: { placementId: "placement", x: 0, y: 0, width: 400, height: 300 } };
const request = { method: "POST", path: "/api/projects/project/artifact-mutations?boardId=board", body };

test("native mutation transport requires one Board and rejects body authority or resource proof gaps", async () => {
  let calls = 0;
  const handler = createArtifactMutationHandler({ async mutate() { calls++; throw new Error("must not reach port"); } }, context);
  for (const input of [
    { ...request, path: "/api/projects/project/artifact-mutations" },
    { ...request, path: `${request.path}&boardId=board` },
    { ...request, path: "/api/projects/project/artifact-mutations?boardId=other" },
    { ...request, body: { ...body, actorId: "owner" } },
    { ...request, body: { ...body, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES } },
    { ...request, body: { ...body, resources: [{ hash: `sha256:${"a".repeat(64)}`, source: { kind: "upload", uploadId: "u" } }] } },
  ]) assert.equal((await handler(input)).statusCode, 400);
  assert.equal(calls, 0);
});

test("native handler retains trusted identity and preserves resource-admission failures", async () => {
  const handler = createArtifactMutationHandler({ async mutate(mutation, trusted) {
    assert.deepEqual(mutation, body); assert.deepEqual(trusted, { ...context, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES });
    return { schemaVersion: 1, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false, changed: true, transactionId: "tx", boardRevision: 1, placement: null };
  } }, context);
  assert.equal((await handler({ ...request, artifactCapabilities: ARTIFACT_CLIENT_CAPABILITIES })).statusCode, 200);
  const unavailable = createArtifactMutationHandler({ async mutate() { throw new ArtifactResourceStoreError(422, "artifact_resource_admission_failed", "Invalid native bytes"); } }, context);
  assert.equal((await unavailable(request)).statusCode, 422);
});
