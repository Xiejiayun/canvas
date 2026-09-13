import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";

import {
  createPgSqlClient,
  PostgresPersistenceAdapter,
  PostgresProjectContextStore,
} from "@societas/persistence-postgres";
import type { ISODateTime } from "@societas/board-schema";
import { validatePrototypeArtifactDocument, type UiPrototypeDocument } from "@societas/prototype-artifacts";
import {
  createPostgresRuntimeComposition,
  parseProductRuntimeConfig,
  ProductRuntime,
  type PostgresRuntimePool,
  type ProductRequestIdentity,
  type ProductRuntimeApiHandler,
  type ProductRuntimeConfig,
} from "../src/index.js";

const POSTGRES_IMAGE = "postgres:16.14-alpine3.24";
const OWNER: ProductRequestIdentity = {
  actorId: "google:workspace-owner",
  email: "owner@example.com",
  displayName: "Workspace Owner",
  authMethod: "google",
};

function runtimeHarness(config: ProductRuntimeConfig) {
  let workspaceHandler: ProductRuntimeApiHandler | undefined;
  const composition = createPostgresRuntimeComposition(config, {
    async build(input) {
      workspaceHandler = input.workspaceHandler;
      return { async listen() {}, async close() {} };
    },
  });
  return {
    composition,
    runtime: new ProductRuntime(composition),
    workspace(request: unknown, identity = OWNER) {
      assert.ok(workspaceHandler, "runtime must start before handling workspace requests");
      return workspaceHandler(request, identity);
    },
  };
}

test("production workspace initialization persists a usable workspace across concurrent starts and restarts", { timeout: 120_000 }, async (t) => {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const secretsDirectory = await mkdtemp(join(tmpdir(), "canvas-workspace-baseline-"));
  const keyFile = join(secretsDirectory, "test-key");
  await writeFile(keyFile, Buffer.alloc(32, 19).toString("base64url"), "utf8");
  const pool = new Pool({ connectionString: container.getConnectionUri(), max: 4 });
  const sql = createPgSqlClient(pool);
  const adapter = new PostgresPersistenceAdapter(sql);
  const contextStore = new PostgresProjectContextStore(sql);
  const productionConfig = (name: string) => parseProductRuntimeConfig({
    DATABASE_URL: container.getConnectionUri(),
    NODE_ENV: "production",
    CANVAS_PROJECT_ID: `project-${name}`,
    CANVAS_BOARD_ID: `board-${name}`,
    PROVIDER_MODE: "fake",
    GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_REDIRECT_URI: "https://canvas.example.com/api/auth/google/callback",
    WORKSPACE_OWNER_EMAILS: OWNER.email,
    WEBHOOK_SIGNING_KEY_FILE: keyFile,
    MODEL_CONNECTION_ENCRYPTION_KEY_FILE: keyFile,
  });
  try {
    await t.test("a production owner can open a fresh workspace and its generated diagram survives restart", async () => {
      const config = productionConfig("fresh-production");
      let running = runtimeHarness(config);
      try {
        await running.runtime.start();
        const initial = await running.workspace({ method: "GET", path: `/api/projects/${config.projectId}/workspace` });
        assert.equal(initial.statusCode, 200, JSON.stringify(initial.body));
        const initialSnapshot = await adapter.getLatestBoardSnapshot(config.boardId);
        assert.ok(initialSnapshot);
        assert.equal(initialSnapshot.document.projectId, config.projectId);
        assert.equal(initialSnapshot.boardSequence, 0);
        const initialContext = await contextStore.getRevision(config.projectId, initialSnapshot.document.contextRevisionId);
        assert.ok(initialContext);
        assert.deepEqual(initialContext.projectGoals, []);
        assert.deepEqual(initialContext.targetAudiences, []);
        assert.deepEqual(initialContext.brandVoice, []);

        const generated = await running.workspace({
          method: "POST",
          path: `/api/projects/${config.projectId}/generations`,
          body: {
            idempotencyKey: "production-first-diagram",
            intent: "Show a browser sending a request to an API and a database",
            kind: "diagram",
            scope: "project",
            anchor: { x: 80, y: 120 },
          },
        }, {
          actorId: config.agentActorId,
          email: "agent@service.invalid",
          displayName: "Canvas Agent",
          authMethod: "service",
        });
        assert.equal(generated.statusCode, 201, JSON.stringify(generated.body));
        const generatedSnapshot = await adapter.getLatestBoardSnapshot(config.boardId);
        assert.ok(generatedSnapshot);
        assert.equal(generatedSnapshot.boardSequence, 1);
        assert.equal(Object.values(generatedSnapshot.document.elements).filter((element) => element.type === "diagram").length, 1);
        const contextBefore = await contextStore.getCurrent(config.projectId);
        const membershipBefore = await pool.query("SELECT * FROM project_membership WHERE project_id = $1", [config.projectId]);
        assert.equal(membershipBefore.rows.length, 1);

        await running.runtime.stop();
        running = runtimeHarness(config);
        await running.runtime.start();
        const recovered = await running.workspace({ method: "GET", path: `/api/projects/${config.projectId}/workspace` });
        assert.equal(recovered.statusCode, 200, JSON.stringify(recovered.body));
        assert.deepEqual(await adapter.getLatestBoardSnapshot(config.boardId), generatedSnapshot);
        assert.deepEqual(await contextStore.getCurrent(config.projectId), contextBefore);
        assert.deepEqual((await pool.query("SELECT * FROM project_membership WHERE project_id = $1", [config.projectId])).rows, membershipBefore.rows);
      } finally {
        await running.runtime.stop();
      }
    });

    await t.test("concurrent replicas and boards share one project context without granting membership", async () => {
      const config = productionConfig("concurrent-production");
      const first = runtimeHarness(config).composition;
      const second = runtimeHarness(config).composition;
      const otherBoard = { ...config, boardId: `${config.boardId}-other` };
      const third = runtimeHarness(otherBoard).composition;
      const resources: PostgresRuntimePool[] = await Promise.all([first.openPool(), second.openPool(), third.openPool()]);
      try {
        await Promise.all([first.migrate(resources[0]!), second.migrate(resources[1]!), third.migrate(resources[2]!)]);
        const snapshot = await adapter.getLatestBoardSnapshot(config.boardId);
        assert.ok(snapshot);
        assert.equal(snapshot.boardSequence, 0);
        assert.equal(snapshot.document.projectId, config.projectId);
        const otherSnapshot = await adapter.getLatestBoardSnapshot(otherBoard.boardId);
        assert.ok(otherSnapshot);
        assert.equal(otherSnapshot.document.contextRevisionId, snapshot.document.contextRevisionId);
        assert.equal((await contextStore.listRevisions(config.projectId)).length, 1);
        assert.equal((await pool.query("SELECT snapshot_id FROM board_snapshot WHERE board_id = $1", [config.boardId])).rows.length, 1);
        assert.equal((await pool.query("SELECT actor_id FROM project_membership WHERE project_id = $1", [config.projectId])).rows.length, 0);
      } finally {
        await Promise.all(resources.map((resource) => resource.close()));
      }
    });

    await t.test("an existing latest snapshot and project memory are preserved even without the conventional baseline id", async () => {
      const config = productionConfig("existing-production");
      const createdAt = "2026-09-01T00:00:00.000Z" as ISODateTime;
      const context = await contextStore.saveRevision({
        revision: {
          id: "custom-context",
          projectId: config.projectId,
          revisionNumber: 1,
          projectGoals: ["Keep the existing project memory"],
          targetAudiences: [],
          brandVoice: [],
          semanticRationale: [],
          accessibilityPolicy: {
            minimumContrastRatio: 4.5,
            requireKeyboardNavigation: true,
            respectReducedMotion: true,
            minimumTargetSizePx: 44,
            requireAltText: true,
          },
          forbiddenPatterns: [],
          createdBy: OWNER.actorId,
          createdAt,
        },
        expectedRevisionNumber: 0,
        actorId: OWNER.actorId,
        idempotencyKey: "custom-project-context",
      });
      await adapter.saveBoardSnapshot({
        snapshotId: "custom-existing-snapshot",
        boardId: config.boardId,
        boardSequence: 7,
        document: {
          id: config.boardId,
          projectId: config.projectId,
          schemaVersion: 1,
          boardRevision: 7,
          contextRevisionId: context.id,
          elements: {},
          orderByParent: { root: [] },
          createdAt,
          updatedAt: createdAt,
        },
        contentHash: "custom-existing-snapshot-hash",
        createdAt,
        verified: true,
      });
      const before = await adapter.getLatestBoardSnapshot(config.boardId);
      const composition = runtimeHarness(config).composition;
      const resource = await composition.openPool();
      try {
        await composition.migrate(resource);
        assert.deepEqual(await adapter.getLatestBoardSnapshot(config.boardId), before);
        assert.deepEqual(await contextStore.listRevisions(config.projectId), [context]);
        assert.equal((await pool.query("SELECT snapshot_id FROM board_snapshot WHERE board_id = $1", [config.boardId])).rows.length, 1);
      } finally {
        await resource.close();
      }
    });

    await t.test("a missing board reuses existing project memory without replacing it", async () => {
      const config = { ...productionConfig("existing-production"), boardId: "board-new-with-existing-memory" };
      const contextBefore = await contextStore.getCurrent(config.projectId);
      assert.ok(contextBefore);
      const composition = runtimeHarness(config).composition;
      const resource = await composition.openPool();
      try {
        await composition.migrate(resource);
        const snapshot = await adapter.getLatestBoardSnapshot(config.boardId);
        assert.ok(snapshot);
        assert.equal(snapshot.document.contextRevisionId, contextBefore.id);
        assert.deepEqual(await contextStore.listRevisions(config.projectId), [contextBefore]);
      } finally {
        await resource.close();
      }
    });

    await t.test("a board already owned by another project fails startup without creating new project memory", async () => {
      const existingConfig = productionConfig("existing-production");
      const config = { ...productionConfig("wrong-project"), boardId: existingConfig.boardId };
      const before = await adapter.getLatestBoardSnapshot(config.boardId);
      const composition = runtimeHarness(config).composition;
      const resource = await composition.openPool();
      try {
        await assert.rejects(composition.migrate(resource), /project/i);
        assert.deepEqual(await adapter.getLatestBoardSnapshot(config.boardId), before);
        assert.equal(await contextStore.getCurrent(config.projectId), undefined);
      } finally {
        await resource.close();
      }
    });
  } finally {
    await pool.end();
    await container.stop();
    await rm(secretsDirectory, { recursive: true, force: true });
  }
});


test("authenticated reference experiences persist, edit and recover without an account model connection", { timeout: 120_000 }, async () => {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const secretsDirectory = await mkdtemp(join(tmpdir(), "canvas-reference-persistence-"));
  const keyFile = join(secretsDirectory, "test-key");
  await writeFile(keyFile, Buffer.alloc(32, 19).toString("base64url"), "utf8");
  const pool = new Pool({ connectionString: container.getConnectionUri(), max: 4 });
  const adapter = new PostgresPersistenceAdapter(createPgSqlClient(pool));
  const config = parseProductRuntimeConfig({
    DATABASE_URL: container.getConnectionUri(), NODE_ENV: "production", CANVAS_PROJECT_ID: "project-reference-experiences", CANVAS_BOARD_ID: "board-reference-experiences", PROVIDER_MODE: "fake",
    GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "test-client-secret", GOOGLE_REDIRECT_URI: "https://canvas.example.com/api/auth/google/callback",
    WORKSPACE_OWNER_EMAILS: OWNER.email, WEBHOOK_SIGNING_KEY_FILE: keyFile, MODEL_CONNECTION_ENCRYPTION_KEY_FILE: keyFile,
  });
  let running = runtimeHarness(config);
  try {
    await running.runtime.start();
    for (const referenceScenario of ["booking", "work-items"] as const) for (const kind of ["web", "mobile"] as const) {
      const response = await running.workspace({ method: "POST", path: `/api/projects/${config.projectId}/generations`, body: {
        idempotencyKey: `reference-${referenceScenario}-${kind}`, intent: `Open ${referenceScenario} ${kind} example`, kind, referenceScenario, scope: "project", anchor: { x: 80, y: 120 },
      } });
      assert.equal(response.statusCode, 201, JSON.stringify(response.body));
      assert.equal((response.body as { generation: { provider: string } }).generation.provider, "reference-example");
    }
    const rows = await pool.query<{ revision_id: string; artifact_id: string; document: UiPrototypeDocument }>(
      "SELECT revision_id, artifact_id, document FROM prototype_artifact_revision WHERE project_id = $1 ORDER BY revision_id", [config.projectId],
    );
    assert.equal(rows.rows.length, 4);
    for (const row of rows.rows) {
      validatePrototypeArtifactDocument(row.document);
      assert.equal(row.document.experience?.layout, "responsive");
      assert.ok(row.document.experience?.flows.length);
    }
    const original = rows.rows[0]!;
    const changed = structuredClone(original.document);
    const firstPage = changed.pages[changed.pageOrder[0]!]!;
    const title = Object.values(firstPage.nodes).find((node) => node.type === "text")!;
    if (title.type !== "text") throw new Error("reference needs a heading");
    title.text += " · Reviewed";
    const saved = await running.workspace({ method: "POST", path: `/api/projects/${config.projectId}/drafts/${encodeURIComponent(original.revision_id)}/save`, body: { document: changed, uiExperienceVersion: 1 } });
    assert.equal(saved.statusCode, 200, JSON.stringify(saved.body));
    const beforeRestart = await adapter.getLatestBoardSnapshot(config.boardId);
    assert.equal(Object.values(beforeRestart!.document.elements).filter((element) => element.type === "ui").length, 4);
    await running.runtime.stop();
    running = runtimeHarness(config);
    await running.runtime.start();
    assert.equal((await running.workspace({ method: "GET", path: `/api/projects/${config.projectId}/workspace` })).statusCode, 200);
    assert.deepEqual(await adapter.getLatestBoardSnapshot(config.boardId), beforeRestart);
    const reloaded = await pool.query<{ document: UiPrototypeDocument }>(
      `SELECT r.document FROM prototype_artifact a JOIN prototype_artifact_revision r ON r.revision_id = a.current_revision_id
       WHERE a.project_id = $1 AND a.artifact_id = $2`, [config.projectId, original.artifact_id],
    );
    assert.equal(reloaded.rows[0]!.document.pages[firstPage.id]!.nodes[title.id]?.type, "text");
    assert.deepEqual(reloaded.rows[0]!.document.experience, original.document.experience);
    assert.deepEqual(reloaded.rows[0]!.document.pages, changed.pages);
  } finally {
    try { await running.runtime.stop(); } finally {
      await pool.end();
      await container.stop();
      if (dirname(resolve(secretsDirectory)) !== resolve(tmpdir())) throw new Error("Invalid test cleanup path");
      await rm(secretsDirectory, { recursive: true, force: true });
    }
  }
});
