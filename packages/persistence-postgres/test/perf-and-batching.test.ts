import assert from "node:assert/strict";
import { test } from "node:test";

import type { BoardDocument, BoardTransaction } from "@societas/board-schema";
import {
  initialWorkflowRunSnapshot,
  type WorkflowGraphDocument,
  type WorkflowRun,
} from "@societas/workflow-graph";
import {
  PostgresBoardHistoryFacade,
  PostgresWorkflowRunStore,
  recoverUndoLineageProjection,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

const NOW = "2026-08-01T10:00:00.000Z";

function boardDoc(revision: number): BoardDocument {
  return {
    id: "board-1",
    projectId: "project-1",
    schemaVersion: 1,
    boardRevision: revision,
    contextRevisionId: "ctx-1",
    elements: {},
    orderByParent: { root: [] },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function boardTx(seq: number, id = `tx-${seq}`): BoardTransaction {
  return {
    transactionId: id,
    boardId: "board-1",
    actor: { actorId: "actor-1", actorType: "human" },
    source: "human",
    idempotencyKey: `idem-${seq}`,
    preconditions: [],
    operations: [],
    beforeBoardRevision: seq - 1,
    afterBoardRevision: seq,
    createdArtifactRevisionIds: [],
    acceptedAt: NOW,
    boardSequence: seq,
  };
}

test("PostgresBoardHistoryFacade.list avoids write-blocking advisory lock and batches fetches with ANY", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(rawText, params): Promise<SqlResult> {
      const text = rawText.replace(/\s+/g, " ").trim();
      queries.push(text);
      if (text.startsWith("SELECT tenant_id, project_id, deleted_at FROM canvas")) {
        return { rowCount: 1, rows: [{ tenant_id: "tenant-1", project_id: "project-1", deleted_at: null }] };
      }
      if (text.includes("FROM board_snapshot WHERE board_id = $1 ORDER BY board_sequence DESC")) {
        return {
          rowCount: 1,
          rows: [{
            snapshot_id: "snap-2",
            board_id: "board-1",
            board_sequence: 2,
            document: boardDoc(2),
            content_hash: "hash-2",
            created_at: NOW,
          }],
        };
      }
      if (text.startsWith("SELECT t.transaction_id, t.board_sequence FROM board_transaction")) {
        return {
          rowCount: 2,
          rows: [
            { transaction_id: "tx-2", board_sequence: 2 },
            { transaction_id: "tx-1", board_sequence: 1 },
          ],
        };
      }
      if (text.startsWith("SELECT DISTINCT ON (next_action)")) {
        return { rowCount: 1, rows: [{ transaction_id: "tx-2", next_action: "undo" }] };
      }
      if (text.startsWith("SELECT original_transaction_id, state, undo_transaction_id, redo_transaction_id FROM undo_lineage WHERE original_transaction_id = ANY")) {
        return { rowCount: 0, rows: [] };
      }
      if (text.startsWith("SELECT transaction_id, board_id, board_sequence, payload FROM board_transaction WHERE transaction_id = ANY")) {
        return {
          rowCount: 2,
          rows: [
            { transaction_id: "tx-2", board_id: "board-1", board_sequence: 2, payload: boardTx(2) },
            { transaction_id: "tx-1", board_id: "board-1", board_sequence: 1, payload: boardTx(1) },
          ],
        };
      }
      if (text.startsWith("SELECT snapshot_id, board_id, board_sequence, document, content_hash, created_at FROM board_snapshot WHERE board_id = $1 AND board_sequence = ANY")) {
        const seqs = (params?.[1] ?? []) as number[];
        return {
          rowCount: seqs.length,
          rows: seqs.map((seq) => ({
            snapshot_id: `snap-${seq}`,
            board_id: "board-1",
            board_sequence: seq,
            document: boardDoc(seq),
            content_hash: `hash-${seq}`,
            created_at: NOW,
          })),
        };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return fn(executor);
    },
  };

  const facade = new PostgresBoardHistoryFacade(client, { authorize: async () => {} });
  const page = await facade.list({
    tenantId: "tenant-1",
    projectId: "project-1",
    boardId: "board-1",
    actorId: "actor-1",
    actorType: "human",
  });

  assert.equal(page.entries.length, 2);
  assert.equal(page.nextUndo?.originalTransactionId, "tx-2");
  assert.ok(!queries.some((q) => q.includes("pg_advisory_xact_lock")), "read-only list must not acquire advisory lock");
  assert.ok(!queries.some((q) => q.includes("FOR SHARE")), "read-only list must not acquire FOR SHARE locks");
  assert.ok(queries.some((q) => q.includes("FROM undo_lineage WHERE original_transaction_id = ANY")));
  assert.ok(queries.some((q) => q.includes("FROM board_transaction WHERE transaction_id = ANY")));
  assert.ok(queries.some((q) => q.includes("FROM board_snapshot WHERE board_id = $1 AND board_sequence = ANY")));
  assert.equal(queries.length, 7);
});

test("PostgresWorkflowRunStore batches header and event queries in one read snapshot", async () => {
  const graph: WorkflowGraphDocument = {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: [
      { blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Hi" } },
    ],
    edges: [],
    createdBy: "human-1",
    updatedBy: "human-1",
    createdAt: NOW,
    updatedAt: NOW,
  };
  const baseRun: WorkflowRun = {
    runId: "run-branch-1",
    projectId: "project-1",
    graphId: "graph-1",
    graphVersion: 1,
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 },
    createdBy: "human-1",
    createdAt: NOW,
    branch: {
      branchId: "branch-1",
      baseRunId: "run-base",
      rootBlockId: "input",
      rerunMode: "local",
      reusedBlocks: [],
    },
  };
  const baseRun2: WorkflowRun = {
    ...baseRun,
    runId: "run-branch-2",
    branch: { ...baseRun.branch!, branchId: "branch-2" },
  };
  const snap1 = initialWorkflowRunSnapshot(baseRun, graph);
  const snap2 = initialWorkflowRunSnapshot(baseRun2, graph);

  const { hashWorkflowValue } = await import("@societas/workflow-graph");
  const graphHash = hashWorkflowValue(graph);

  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(rawText): Promise<SqlResult> {
      const text = rawText.replace(/\s+/g, " ").trim();
      queries.push(text);
      if (text === "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY") {
        return { rowCount: 0, rows: [] };
      }
      if (text.includes("WHERE wr.project_id = $1 AND wr.run_id = $2")) {
        return {
          rowCount: 1,
          rows: [{
            project_id: "project-1",
            run_id: baseRun.runId,
            graph_id: graph.graphId,
            graph_version: graph.version,
            run_document: baseRun,
            snapshot: snap1,
            status: snap1.status,
            high_water_sequence: snap1.highWaterSequence,
            run_created_by: baseRun.createdBy,
            run_created_at: baseRun.createdAt,
            started_at: null,
            cancel_requested_at: null,
            finished_at: null,
            graph_document: graph,
            graph_content_hash: graphHash,
            graph_created_by: graph.updatedBy,
            graph_created_at: graph.updatedAt,
          }],
        };
      }
      if (text.includes("WHERE wr.project_id = $1 AND wr.document->'branch'->>'baseRunId' = $2")) {
        return {
          rowCount: 2,
          rows: [
            {
              project_id: "project-1",
              run_id: baseRun.runId,
              graph_id: graph.graphId,
              graph_version: graph.version,
              run_document: baseRun,
              snapshot: snap1,
              status: snap1.status,
              high_water_sequence: snap1.highWaterSequence,
              run_created_by: baseRun.createdBy,
              run_created_at: baseRun.createdAt,
              started_at: null,
              cancel_requested_at: null,
              finished_at: null,
              graph_document: graph,
              graph_content_hash: graphHash,
              graph_created_by: graph.updatedBy,
              graph_created_at: graph.updatedAt,
            },
            {
              project_id: "project-1",
              run_id: baseRun2.runId,
              graph_id: graph.graphId,
              graph_version: graph.version,
              run_document: baseRun2,
              snapshot: snap2,
              status: snap2.status,
              high_water_sequence: snap2.highWaterSequence,
              run_created_by: baseRun2.createdBy,
              run_created_at: baseRun2.createdAt,
              started_at: null,
              cancel_requested_at: null,
              finished_at: null,
              graph_document: graph,
              graph_content_hash: graphHash,
              graph_created_by: graph.updatedBy,
              graph_created_at: graph.updatedAt,
            },
          ],
        };
      }
      if (text.includes("FROM workflow_run_event")) {
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return fn(executor);
    },
  };

  const store = new PostgresWorkflowRunStore(client);
  const loaded = await store.getRunSnapshot("project-1", "run-branch-1");
  assert.equal(loaded?.run.runId, "run-branch-1");
  assert.equal(queries[0], "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(queries.length, 3, "getRunSnapshot should set isolation then read 1 header + 1 event query without LEFT JOIN duplication");
  assert.ok(!queries[1]!.includes("LEFT JOIN workflow_run_event"));

  queries.length = 0;
  const branches = await store.listBranchRuns("project-1", "run-base");
  assert.equal(branches.length, 2);
  assert.deepEqual(branches.map((b) => b.run.runId), ["run-branch-1", "run-branch-2"]);
  assert.equal(queries[0], "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(queries.length, 3, "listBranchRuns must set isolation then batch headers + events in 2 data queries");
  assert.ok(queries[2]!.includes("run_id = ANY($2::text[])"));
});

test("recoverUndoLineageProjection chunks outbox recovery across bounded transactions", async () => {
  let checkpoint = -1;
  let txCount = 0;
  const lineages = new Map<string, { state: string; undo?: string; redo?: string }>();
  const roles = new Map<string, { original: string; role: string }>();

  const events = [1, 2, 3, 4, 5].map((seq) => ({
    event_id: `ev-${seq}`,
    sequence: seq,
    event_type: "board.transaction.accepted",
    tenant_id: "tenant-1",
    project_id: "project-1",
    board_id: "board-1",
    actor_id: "actor-1",
    correlation_id: `corr-${seq}`,
    causation_id: `cause-${seq}`,
    payload: { transaction: boardTx(seq) },
    created_at: NOW,
    published_at: null,
  }));

  const txExecutor: SqlExecutor = {
    async query(rawText, params): Promise<SqlResult> {
      const text = rawText.replace(/\s+/g, " ").trim();
      if (text.startsWith("SELECT pg_advisory_xact_lock")) return { rowCount: 1, rows: [{}] };
      if (text.startsWith("SELECT last_projected_sequence FROM projection_checkpoint")) {
        return checkpoint === -1 ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ last_projected_sequence: checkpoint }] };
      }
      if (text.includes("FROM outbox_event WHERE sequence > $1")) {
        const after = Number(params?.[0]);
        const limit = Number(params?.[1]);
        const slice = events.filter((e) => e.sequence > after).slice(0, limit);
        return { rowCount: slice.length, rows: slice };
      }
      if (text.startsWith("SELECT original_transaction_id, state, undo_transaction_id, redo_transaction_id FROM undo_lineage")) {
        const id = String(params?.[0]);
        const found = lineages.get(id);
        return found === undefined
          ? { rowCount: 0, rows: [] }
          : { rowCount: 1, rows: [{ original_transaction_id: id, state: found.state, undo_transaction_id: found.undo ?? null, redo_transaction_id: found.redo ?? null }] };
      }
      if (text.startsWith("SELECT role FROM undo_transaction_role")) {
        const id = String(params?.[0]);
        const found = roles.get(id);
        return found === undefined ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ role: found.role }] };
      }
      if (text.startsWith("INSERT INTO undo_lineage")) {
        const id = String(params?.[0]);
        if (lineages.has(id)) return { rowCount: 0, rows: [] };
        lineages.set(id, { state: "active" });
        return { rowCount: 1, rows: [] };
      }
      if (text.startsWith("INSERT INTO undo_transaction_role")) {
        const txId = String(params?.[0]);
        const origId = String(params?.[1]);
        const role = String(params?.[2]);
        if (roles.has(txId)) return { rowCount: 0, rows: [] };
        roles.set(txId, { original: origId, role });
        return { rowCount: 1, rows: [] };
      }
      if (text.startsWith("INSERT INTO projection_checkpoint")) {
        checkpoint = Number(params?.[1]);
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query: ${text}`);
    },
  };

  const client: SqlClient = {
    query: txExecutor.query,
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      txCount += 1;
      return fn(txExecutor);
    },
  };

  const result = await recoverUndoLineageProjection(client, { batchSize: 2 });
  assert.equal(result.lastProjectedSequence, 5);
  assert.deepEqual(result.projectedEventIds, ["ev-1", "ev-2", "ev-3", "ev-4", "ev-5"]);
  assert.equal(txCount, 3, "5 events with batchSize=2 should run in 3 bounded transactions (2+2+1)");
  assert.equal(checkpoint, 5);
});
