import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresArtifactLibraryReader,
  PostgresCanvasStore,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

const NOW = "2026-07-31T08:30:00.000Z";

function uiDoc(artifactId: string, name: string, preset: "mobile" | "web" = "mobile") {
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: artifactId,
    name,
    preset,
    defaultViewport: preset === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    pageOrder: ["page-1"],
    pages: {
      "page-1": {
        id: "page-1",
        name: "Home",
        width: preset === "mobile" ? 390 : 1280,
        height: preset === "mobile" ? 844 : 800,
        rootNodeIds: ["root"],
        nodes: {
          root: {
            id: "root",
            type: "container",
            x: 0,
            y: 0,
            width: preset === "mobile" ? 390 : 1280,
            height: preset === "mobile" ? 844 : 800,
            layout: "free",
            childIds: [],
          },
        },
      },
    },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

test("PostgresArtifactLibraryReader.readPlacementsBatch executes one unnest SQL query, deduplicates requests, and supports latest-revision fallback", async () => {
  const queries: Array<{ text: string; params: readonly unknown[] | undefined }> = [];
  const executor: SqlExecutor = {
    async query(text, params): Promise<SqlResult> {
      queries.push({ text, params });
      const artifactIds = (params?.[1] ?? []) as string[];
      const revisionIds = (params?.[2] ?? []) as Array<string | null>;
      assert.deepEqual(artifactIds, ["art-1", "art-2", "art-missing"]);
      assert.deepEqual(revisionIds, ["rev-1", null, "rev-x"]);
      return {
        rowCount: 2,
        rows: [
          {
            req_idx: "2",
            artifact_id: "art-2",
            kind: "ui",
            current_revision_id: "rev-2-head",
            revision_id: "rev-2-head",
            revision_number: 3,
            status: "kept",
            created_at: NOW,
            created_by: "human-1",
            content_hash: "a".repeat(64),
            document: uiDoc("art-2", "Web Dashboard", "web"),
          },
          {
            req_idx: "1",
            artifact_id: "art-1",
            kind: "ui",
            current_revision_id: "rev-1-head",
            revision_id: "rev-1",
            revision_number: 1,
            status: "draft",
            created_at: NOW,
            created_by: "human-1",
            content_hash: "b".repeat(64),
            document: uiDoc("art-1", "Mobile App", "mobile"),
          },
        ],
      };
    },
  };

  const reader = new PostgresArtifactLibraryReader(executor, {
    tenantId: "tenant-1",
    projectId: "project-1",
    legacyBoardId: "board-1",
    canWrite: false,
  });

  const results = await reader.readPlacementsBatch([
    { artifactId: "art-1", revisionId: "rev-1" },
    { artifactId: "art-2" },
    { artifactId: "art-1", revisionId: "rev-1" },
    { artifactId: "art-missing", revisionId: "rev-x" },
  ]);

  assert.equal(queries.length, 1);
  assert.match(queries[0]!.text, /unnest\(\$2::text\[\], \$3::text\[\]\)/i);
  assert.equal(results.length, 4);
  assert.equal(results[0]?.artifactHeadRevisionId, "rev-1-head");
  assert.equal(results[0]?.revision.revisionId, "rev-1");
  assert.equal(results[1]?.artifactHeadRevisionId, "rev-2-head");
  assert.equal(results[1]?.revision.revisionId, "rev-2-head");
  assert.equal(results[2]?.revision.revisionId, "rev-1");
  assert.equal(results[3], undefined);
  assert.deepEqual(await reader.readPlacementsBatch([]), []);
  assert.equal(queries.length, 1, "empty batch must not issue SQL");
});

test("PostgresCanvasStore.list returns optional categoryCounts from the single set-based query", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text): Promise<SqlResult> {
      queries.push(text);
      return {
        rowCount: 1,
        rows: [{
          tenant_id: "tenant-1",
          project_id: "project-1",
          canvas_id: "canvas-1",
          title: "Launchpad",
          intent: "Build app and poster",
          created_by: "human-1",
          created_at: NOW,
          updated_at: NOW,
          running: 0,
          interrupted: 0,
          failed: 0,
          prototype_count: 3,
          app_count: 1,
          web_count: 1,
          diagram_count: 0,
          poster_count: 1,
          scene_count: 0,
        }],
      };
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  const store = new PostgresCanvasStore(client);
  const items = await store.list("tenant-1", "project-1");
  assert.equal(queries.length, 1);
  assert.match(queries[0]!, /WITH active_canvas AS/i);
  assert.match(queries[0]!, /JOIN board_head bh ON bh\.board_id = ac\.canvas_id/i);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.prototypeCount, 3);
  assert.deepEqual(items[0]?.categoryCounts, {
    app: 1,
    web: 1,
    diagram: 0,
    poster: 1,
    scene: 0,
  });
});

test("PostgresArtifactLibraryReader.list scopes board references via canvas CTE instead of full board_head scan", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text): Promise<SqlResult> {
      queries.push(text.replace(/\s+/g, " ").trim());
      if (queries.length === 1) {
        return {
          rowCount: 1,
          rows: [{
            artifact_id: "art-1",
            project_id: "project-1",
            kind: "ui",
            current_revision_id: "rev-1",
            artifact_created_at: NOW,
            page_created_at: "2026-07-31T08:30:00.000000Z",
            revision_id: "rev-1",
            revision_number: 1,
            status: "kept",
            document: uiDoc("art-1", "App"),
            created_at: NOW,
          }],
        };
      }
      return {
        rowCount: 1,
        rows: [{
          board_id: "board-1",
          placement_id: "elem-1",
          artifact_id: "art-1",
          revision_id: "rev-1",
        }],
      };
    },
  };
  const reader = new PostgresArtifactLibraryReader(executor, {
    tenantId: "tenant-1",
    projectId: "project-1",
    legacyBoardId: "board-1",
    canWrite: true,
  });
  const page = await reader.list({ limit: 10 });
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0]?.placements, [{ boardId: "board-1", placementId: "elem-1", revisionId: "rev-1" }]);
  assert.equal(queries.length, 2);
  assert.match(queries[1]!, /WITH scoped_boards AS/i);
  assert.match(queries[1]!, /FROM scoped_boards scoped JOIN board_head head ON head\.board_id = scoped\.board_id/i);
});
