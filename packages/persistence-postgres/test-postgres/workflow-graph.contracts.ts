import assert from "node:assert/strict";
import { test } from "node:test";

import type { WorkflowGraphDocument } from "@societas/workflow-graph";

import {
  createPgSqlClient,
  PostgresWorkflowGraphStore,
  WorkflowGraphStoreError,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const NOW = "2026-07-31T10:00:00.000Z";
const LATER = "2026-07-31T10:05:00.000Z";

function graph(overrides: Partial<WorkflowGraphDocument> = {}): WorkflowGraphDocument {
  return {
    graphId: "workflow-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [
      {
        blockId: "input",
        kind: "input",
        label: "Brief",
        position: { x: 80, y: 120 },
        config: { text: "Build an operations dashboard" },
      },
      {
        blockId: "prototype",
        kind: "prototype",
        label: "Prototype",
        position: { x: 360, y: 120 },
        config: { intent: "Create the dashboard" },
      },
    ],
    edges: [{
      edgeId: "edge-1",
      sourceBlockId: "input",
      sourcePortId: "value",
      targetBlockId: "prototype",
      targetPortId: "instructions",
    }],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function saveInput(document: WorkflowGraphDocument, expectedVersion: number, key: string) {
  return { document, expectedVersion, actorId: document.updatedBy, idempotencyKey: key };
}

function nextGraph(base: WorkflowGraphDocument, label: string, updatedAt = LATER): WorkflowGraphDocument {
  const next = structuredClone(base);
  next.version += 1;
  next.blocks[1]!.label = label;
  next.updatedAt = updatedAt;
  return next;
}

async function expectCode(action: Promise<unknown>, code: WorkflowGraphStoreError["code"]): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof WorkflowGraphStoreError);
    assert.equal(error.code, code);
    return true;
  });
}

export function registerWorkflowGraphContracts(harness: PostgresContractHarness): void {
  test("[WG01] saves, replays, lists, and recovers one immutable workflow graph revision", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresWorkflowGraphStore(database.client);
      const initial = graph();
      const first = await store.saveGraph(saveInput(initial, 0, "save-1"));
      const replay = await store.saveGraph(saveInput(initial, 0, "save-1"));

      assert.deepEqual(first, initial);
      assert.deepEqual(replay, initial);
      assert.deepEqual(await store.getCurrentGraph("project-1", "workflow-1"), initial);
      assert.deepEqual(await store.getGraphRevision("project-1", "workflow-1", 1), initial);
      assert.deepEqual(await store.listCurrentBoardGraphs("project-1", "board-1"), [initial]);
      assert.deepEqual(
        await new PostgresWorkflowGraphStore(database.client).getCurrentGraph("project-1", "workflow-1"),
        initial,
      );
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM workflow_graph) AS heads,
           (SELECT COUNT(*)::int FROM workflow_graph_revision) AS revisions,
           (SELECT COUNT(*)::int FROM workflow_graph_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { heads: 1, revisions: 1, saves: 1 });
    });
  });

  test("[WG02] advances the head by CAS while preserving history and rejecting a stale base", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresWorkflowGraphStore(database.client);
      const initial = graph();
      await store.saveGraph(saveInput(initial, 0, "save-1"));
      const second = nextGraph(initial, "Reviewed prototype");
      await store.saveGraph(saveInput(second, 1, "save-2"));

      assert.deepEqual(await store.getGraphRevision("project-1", "workflow-1", 1), initial);
      assert.deepEqual(await store.getGraphRevision("project-1", "workflow-1", 2), second);
      assert.deepEqual(await store.getCurrentGraph("project-1", "workflow-1"), second);

      const stale = nextGraph(initial, "Stale edit", "2026-07-31T10:06:00.000Z");
      await expectCode(store.saveGraph(saveInput(stale, 1, "stale")), "conflicting_record");
      assert.deepEqual(await store.getCurrentGraph("project-1", "workflow-1"), second);
    });
  });

  test("[WG03] rejects changed idempotency reuse and isolates equal graph IDs by Project", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresWorkflowGraphStore(database.client);
      const initial = graph();
      await store.saveGraph(saveInput(initial, 0, "save-1"));
      await expectCode(
        store.saveGraph(saveInput({ ...initial, boardId: "board-other" }, 0, "save-1")),
        "conflicting_record",
      );

      const otherProject = graph({ projectId: "project-2", boardId: "board-2" });
      await store.saveGraph(saveInput(otherProject, 0, "save-1"));
      assert.deepEqual(await store.getCurrentGraph("project-1", "workflow-1"), initial);
      assert.deepEqual(await store.getCurrentGraph("project-2", "workflow-1"), otherProject);
      assert.deepEqual(await store.listCurrentBoardGraphs("project-1", "board-2"), []);
    });
  });

  test("[WG04] concurrent edits from one base produce one version-2 winner", async () => {
    await harness.withDatabase(async (database) => {
      const initial = graph();
      await new PostgresWorkflowGraphStore(database.client).saveGraph(saveInput(initial, 0, "save-1"));
      const secondPool = database.createPool(2);
      try {
        const firstStore = new PostgresWorkflowGraphStore(database.client);
        const secondStore = new PostgresWorkflowGraphStore(createPgSqlClient(secondPool));
        const first = nextGraph(initial, "First winner", "2026-07-31T10:05:00.000Z");
        const second = nextGraph(initial, "Second winner", "2026-07-31T10:05:01.000Z");
        const results = await Promise.allSettled([
          firstStore.saveGraph(saveInput(first, 1, "first")),
          secondStore.saveGraph(saveInput(second, 1, "second")),
        ]);
        const fulfilled = results.filter((result) => result.status === "fulfilled");
        const rejected = results.filter((result) => result.status === "rejected");
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.ok(rejected[0]?.reason instanceof WorkflowGraphStoreError);
        assert.equal(rejected[0].reason.code, "conflicting_record");
        assert.deepEqual(
          await firstStore.getCurrentGraph("project-1", "workflow-1"),
          fulfilled[0]?.value,
        );
        const count = await database.pool.query(
          "SELECT COUNT(*)::int AS count FROM workflow_graph_revision",
        );
        assert.equal(count.rows[0]?.["count"], 2);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[WG05] a late save failure rolls back the head, revision, and idempotency record", async () => {
    await harness.withDatabase(async (database) => {
      const faultClient: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (action) => database.client.transaction((tx) => action({
          query(text, params) {
            if (/^\s*INSERT INTO workflow_graph_save_idempotency/u.test(text)) {
              throw new Error("injected workflow save failure");
            }
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(
        new PostgresWorkflowGraphStore(faultClient).saveGraph(saveInput(graph(), 0, "save-1")),
        /injected workflow save failure/u,
      );
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM workflow_graph) AS heads,
           (SELECT COUNT(*)::int FROM workflow_graph_revision) AS revisions,
           (SELECT COUNT(*)::int FROM workflow_graph_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { heads: 0, revisions: 0, saves: 0 });
    });
  });
}
