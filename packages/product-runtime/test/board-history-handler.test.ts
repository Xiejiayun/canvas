import assert from "node:assert/strict";
import test from "node:test";
import { BoardHistoryError } from "@societas/persistence-postgres";
import { createBoardHistoryHandler } from "../src/board-history-handler.js";

const context = { tenantId: "tenant", projectId: "project", boardId: "board", actorId: "editor", actorType: "human" as const };
const body = { mutationId: "m1", originalTransactionId: "original", expectedTransactionId: "original" };
const request = { method: "POST", path: "/api/projects/project/board-history/undo?boardId=board", body };

test("history accepts explicit identities, never client operations or authority", async () => {
  let calls = 0;
  const handler = createBoardHistoryHandler({ async mutate() { calls++; throw new Error("must not reach port"); } }, context);
  for (const raw of [
    { ...request, path: "/api/projects/project/board-history/undo" },
    { ...request, path: `${request.path}&boardId=board` },
    { ...request, path: `${request.path}&unknown=value` },
    { ...request, path: "/api/projects/project/board-history/undo?boardId=other" },
    ...["source", "actorId", "operations", "artifactCapabilities", "boardId"].map(key => ({ ...request, body: { ...body, [key]: "forged" } })),
    { ...request, body: { ...body, expectedTransactionId: " " } },
  ]) assert.equal((await handler(raw)).statusCode, 400);
  assert.equal((await handler({ ...request, method: "GET" })).statusCode, 405);
  assert.equal((await handler({ ...request, path: "/api/projects/other/board-history/undo?boardId=board" })).statusCode, 404);
  assert.equal(calls, 0);
});

test("history forwards authenticated scope and maps stale state to an explicit conflict", async () => {
  const capabilities = { protocolVersion: 1, documentVersions: { blank: [1] } };
  const handler = createBoardHistoryHandler({ async mutate(action, received, trusted) {
    assert.equal(action, "undo"); assert.deepEqual(received, body);
    assert.deepEqual(trusted, { ...context, artifactCapabilities: capabilities });
    throw new BoardHistoryError(409, "history_state_changed", "History changed.");
  } }, context);
  assert.deepEqual(await handler({ ...request, artifactCapabilities: capabilities }), { statusCode: 409, body: { rejection: { code: "history_state_changed", message: "History changed." } } });
});
