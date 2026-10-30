import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import type { BoardDocument } from "@societas/board-schema";
import type { PlacementMutationResult } from "@societas/editable-artifact-contracts";
import { createPgSqlClient, PostgresPrototypeArtifactStore, placementContentHash, type BoardHistoryMutationResult, type BoardHistoryPage } from "@societas/persistence-postgres";
import { startTestPostgres } from "../../../scripts/test-support/postgres.js";
import { createPostgresRuntimeComposition, parseProductRuntimeConfig, ProductRuntime, type ProductRuntimeApiHandler, type ProductRequestIdentity } from "../src/index.js";

const owner: ProductRequestIdentity = { actorId: "google:history-owner", email: "history-owner@example.com", displayName: "History owner", authMethod: "google" };
function value<T>(response: { statusCode: number; body: unknown }, status = 200): T { assert.equal(response.statusCode, status, JSON.stringify(response.body)); return response.body as T; }
test("Board history survives real runtime restart, keeps resource versions, and enforces project identity", { timeout: 120_000 }, async () => {
  const postgres = await startTestPostgres();
  const config = parseProductRuntimeConfig({ DATABASE_URL: postgres.getConnectionUri(), NODE_ENV: "test", PROVIDER_MODE: "fake", WORKSPACE_OWNER_EMAILS: owner.email, WORKER_IDLE_BACKOFF_MS: "20", RELAY_POLL_MS: "20" });
  let workspace!: ProductRuntimeApiHandler;
  const createRuntime = () => new ProductRuntime(createPostgresRuntimeComposition(config, { async build(input) { workspace = input.workspaceHandler; return { async listen() {}, async close() {} }; } }));
  let runtime = createRuntime();
  const pool = new Pool({ connectionString: postgres.getConnectionUri() });
  const path = (suffix: string) => `/api/projects/${config.projectId}${suffix}?boardId=${config.boardId}`;
  const post = (suffix: string, body: unknown, identity = owner) => workspace({ method: "POST", path: path(suffix), body }, identity);
  const read = async () => value<{ board: BoardDocument }>(await workspace({ method: "GET", path: path("/workspace") }, owner)).board;
  const list = async () => value<BoardHistoryPage>(await workspace({ method: "GET", path: path("/board-history") }, owner));
  try {
    await runtime.start(); await read();
    const now = new Date().toISOString();
    const document = { schemaVersion: 1 as const, kind: "blank" as const, prototypeId: "history-artifact", name: "History resource", createdAt: now, updatedAt: now };
    const store = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
    await store.saveArtifactRevision({ artifactId: document.prototypeId, projectId: config.projectId, kind: "blank", currentRevisionId: "history-r1", createdBy: owner.actorId, createdAt: now },
      { artifactId: document.prototypeId, projectId: config.projectId, revisionId: "history-r1", revisionNumber: 1, status: "kept", document, contentHash: placementContentHash(document), createdBy: owner.actorId, createdAt: now });
    const placed = value<PlacementMutationResult>(await post("/placement-mutations", { clientTimestamp: now, operation: "place", mutationId: "place", source: { artifactId: document.prototypeId, revisionId: "history-r1" }, placement: { placementId: "pin", x: 40, y: 80, width: 400, height: 300 } }));
    const entry = (await list()).entries.find(item => item.originalTransactionId === placed.transactionId)!;
    assert.equal(entry.available, true); assert.equal(entry.nextAction, "undo");
    const undoRequest = { mutationId: "undo1", originalTransactionId: entry.originalTransactionId, expectedTransactionId: entry.expectedTransactionId };
    const undo = value<BoardHistoryMutationResult>(await post("/board-history/undo", undoRequest));
    assert.equal((await read()).elements["pin"], undefined);
    assert.equal((await store.getArtifact(document.prototypeId))?.currentRevisionId, "history-r1");
    assert.equal((await list()).entries[0]?.expectedTransactionId, undo.transaction.transactionId);
    await runtime.stop(); runtime = createRuntime(); await runtime.start();
    const redoEntry = (await list()).entries[0]!;
    assert.equal(redoEntry.nextAction, "redo"); assert.equal(redoEntry.available, true);
    const redo = value<BoardHistoryMutationResult>(await post("/board-history/redo", { mutationId: "redo1", originalTransactionId: entry.originalTransactionId, expectedTransactionId: redoEntry.expectedTransactionId }));
    assert.equal((await read()).elements["pin"]?.elementRevision, 3);
    value(await post("/board-history/undo", { mutationId: "undo2", originalTransactionId: entry.originalTransactionId, expectedTransactionId: redo.transaction.transactionId }));
    assert.equal((await read()).deletedElementRevisions?.["pin"], 4);
    assert.equal(value<BoardHistoryMutationResult>(await post("/board-history/undo", undoRequest)).replayed, true);
    assert.equal((await store.listArtifactRevisions(document.prototypeId)).length, 1);
    value(await workspace({ method: "POST", path: `/api/projects/${config.projectId}/board-history/undo`, body: undoRequest }, owner), 400);
    value(await post("/board-history/undo", { ...undoRequest, mutationId: "foreign" }, { ...owner, actorId: "unknown-member", email: "nobody@example.com" }), 404);
    await pool.query("UPDATE project_membership SET role = 'viewer' WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3", [config.tenantId, config.projectId, owner.actorId]);
    value(await post("/board-history/undo", undoRequest), 403);
    assert.equal((await read()).elements["pin"], undefined);
  } finally { await runtime.stop(); await pool.end(); await postgres.stop(); }
});
