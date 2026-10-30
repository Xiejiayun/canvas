import assert from "node:assert/strict";
import test from "node:test";
import { PlacementMutationError } from "@societas/persistence-postgres";
import { createPlacementMutationHandler } from "../src/placement-mutation-handler.js";
import { authorizePlacementMutation } from "../src/placement-mutation-authorization.js";
const context = { tenantId: "tenant", projectId: "project", boardId: "board", actorId: "editor", actorType: "human" as const };
const body = { operation: "remove", mutationId: "m1", clientTimestamp: "2026-10-30T00:00:00.000Z", target: { placementId: "p1", artifactId: "a1", revisionId: "r1", elementRevision: 1 } };
const request = { method: "POST", path: "/api/projects/project/placement-mutations?boardId=board", body };
test("placement handler requires explicit Board and rejects body authority claims", async () => {
  let writes = 0;
  const handler = createPlacementMutationHandler({ async mutate() { writes++; throw new Error("must not reach port"); } }, context);
  for (const input of [
    { ...request, path: "/api/projects/project/placement-mutations" },
    { ...request, path: `${request.path}&boardId=board` },
    { ...request, path: "/api/projects/project/placement-mutations?boardId=other" },
    { ...request, body: { ...body, actorId: "admin" } },
    { ...request, body: { ...body, artifactCapabilities: { protocolVersion: 1 } } },
  ]) assert.equal((await handler(input)).statusCode, 400);
  assert.equal(writes, 0);
});
test("placement handler passes authenticated identity and only transport capabilities", async () => {
  const capabilities = { protocolVersion: 1, documentVersions: { blank: [1] } };
  const handler = createPlacementMutationHandler({ async mutate(mutation, trusted) {
    assert.deepEqual(mutation, body);
    assert.deepEqual(trusted, { ...context, artifactCapabilities: capabilities });
    return { schemaVersion: 1, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false, changed: true, transactionId: "tx", boardRevision: 2, placement: null };
  } }, context);
  assert.equal((await handler({ ...request, artifactCapabilities: capabilities })).statusCode, 200);
  const denied = createPlacementMutationHandler({ async mutate() { throw new PlacementMutationError(403, "project_write_forbidden", "Permission revoked."); } }, context);
  assert.equal((await denied(request)).statusCode, 403);
});
test("locked authorization rejects revoked memberships and expired/revoked tokens", async () => {
  const identity = { actorId: "editor", email: "editor@example.com", displayName: "Editor", authMethod: "google" as const };
  const queries: string[] = [];
  const tx = { async query(sql: string) { queries.push(sql); return { rows: [{ role: "viewer" }], rowCount: 1 }; } };
  await assert.rejects(authorizePlacementMutation(tx, context, identity, "service"), { code: "project_write_forbidden" });
  assert.match(queries[0]!, /FOR SHARE/);
  const noToken = { async query(sql: string) { assert.match(sql, /revoked_at IS NULL AND expires_at > clock_timestamp\(\) FOR SHARE/); return { rows: [], rowCount: 0 }; } };
  await assert.rejects(authorizePlacementMutation(noToken, context, { ...identity, authMethod: "api_token", apiTokenId: "token", apiTokenProjectId: "project", apiTokenScope: "write" }, "service"), { code: "project_write_forbidden" });
});
