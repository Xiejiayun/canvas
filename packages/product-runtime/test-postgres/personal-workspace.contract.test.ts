import assert from "node:assert/strict";
import { test } from "node:test";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";

import {
  createPgSqlClient,
  migratePostgresPersistence,
  PostgresCanvasStore,
  PostgresPersistenceAdapter,
  PostgresProjectMembershipStore,
  type SqlClient,
} from "@societas/persistence-postgres";

import { parseProductRuntimeConfig } from "../src/config.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import { PersonalWorkspaceDirectory, type PersonalWorkspaceScope } from "../src/personal-workspace.js";
import { ensureWorkspaceBaseline } from "../src/postgres-runtime.js";

const NOW = "2026-09-14T00:00:00.000Z";
const person = (actorId: string, email = `${actorId}@example.com`): ProductRequestIdentity => ({
  actorId,
  email,
  displayName: actorId,
  authMethod: "google",
});

test("personal homes are atomic, durable, and isolated in PostgreSQL", { timeout: 120_000 }, async (t) => {
  const container = await new PostgreSqlContainer("postgres:16.14-alpine3.24").start();
  const pool = new Pool({ connectionString: container.getConnectionUri(), max: 12 });
  const clientClosures: Promise<void>[] = [];
  pool.on("connect", (client) => {
    clientClosures.push(new Promise<void>((resolve) => { client.once("end", resolve); }));
  });
  const sql = createPgSqlClient(pool);
  const config = parseProductRuntimeConfig({
    DATABASE_URL: container.getConnectionUri(),
    NODE_ENV: "test",
    CANVAS_TENANT_ID: "tenant-personal",
    CANVAS_PROJECT_ID: "legacy-project",
    CANVAS_BOARD_ID: "legacy-board",
    WORKSPACE_OWNER_EMAILS: "legacy@example.com,second-owner@example.com",
  });
  const seed = (client: SqlClient, scope: PersonalWorkspaceScope) => ensureWorkspaceBaseline(client, { ...config, ...scope });
  const directory = () => new PersonalWorkspaceDirectory(sql, config, seed, () => NOW);
  const memberships = new PostgresProjectMembershipStore(sql);
  const adapter = new PostgresPersistenceAdapter(sql);
  try {
    await migratePostgresPersistence(sql);

    await t.test("new Google users receive different empty canvases and only their own owner membership", async () => {
      const [a, b] = await Promise.all([directory().home(person("alice")), directory().home(person("bob"))]);
      assert.notEqual(a.projectId, b.projectId);
      assert.notEqual(a.boardId, b.boardId);
      for (const [owner, scope, other] of [["alice", a, "bob"], ["bob", b, "alice"]] as const) {
        assert.equal((await memberships.getMembership(config.tenantId, scope.projectId, owner))?.role, "owner");
        assert.equal(await memberships.getMembership(config.tenantId, scope.projectId, other), undefined);
        const snapshot = await adapter.getLatestBoardSnapshot(scope.boardId);
        assert.equal(snapshot?.document.projectId, scope.projectId);
        assert.deepEqual(snapshot?.document.elements, {});
        assert.equal(snapshot?.boardSequence, 0);
        assert.equal((await new PostgresCanvasStore(sql).get(config.tenantId, scope.projectId, scope.boardId))?.createdBy, owner);
      }
      assert.deepEqual(await directory().findByProject(a.projectId), a);
      assert.equal(await directory().ownerOfProject(a.projectId), "alice");
      assert.deepEqual(await directory().findByBoard(b.boardId), b);
      assert.equal(await directory().findByProject("unknown-project"), undefined);
      assert.equal(await directory().findByBoard("unknown-board"), undefined);
      assert.equal((await directory().list()).length, 3);
    });

    await t.test("concurrent first logins and a restarted directory resolve one durable home", async () => {
      const homes = await Promise.all(Array.from({ length: 10 }, () => directory().home(person("concurrent"))));
      assert.ok(homes.every((scope) => scope.projectId === homes[0]!.projectId && scope.boardId === homes[0]!.boardId));
      assert.deepEqual(await directory().home(person("concurrent", "renamed@example.com")), homes[0]);
      const rows = await pool.query("SELECT * FROM user_personal_workspace WHERE tenant_id = $1 AND actor_id = $2", [config.tenantId, "concurrent"]);
      assert.equal(rows.rowCount, 1);
      assert.equal((await pool.query("SELECT * FROM board_snapshot WHERE board_id = $1", [homes[0]!.boardId])).rowCount, 1);
      assert.equal((await pool.query("SELECT * FROM project_membership WHERE tenant_id = $1 AND project_id = $2", [config.tenantId, homes[0]!.projectId])).rowCount, 1);
    });

    await t.test("registered secondary canvases resolve their owning project's stable home", async () => {
      const first = await directory().home(person("alice"));
      const secondary = { projectId: first.projectId, boardId: "a242c2dd-f9cc-4f27-a22f-bfbc95b75bc9" };
      await seed(sql, secondary);
      assert.equal(await directory().findByBoard(secondary.boardId), undefined, "An unregistered snapshot cannot be used to discover a private project.");
      await new PostgresCanvasStore(sql).create({
        tenantId: config.tenantId, projectId: first.projectId, canvasId: secondary.boardId,
        title: "Alice's second canvas", intent: "", createdBy: "alice", createdAt: NOW,
      });
      assert.deepEqual(await directory().findByBoard(secondary.boardId), first);
      const other = new PersonalWorkspaceDirectory(sql, { ...config, tenantId: "unrelated-tenant" }, seed);
      assert.equal(await other.findByBoard(secondary.boardId), undefined);
    });

    await t.test("only the first configured owner can adopt the unchanged legacy workspace once", async () => {
      const legacy = { projectId: config.projectId, boardId: config.boardId };
      assert.deepEqual(await directory().findByProject(legacy.projectId), legacy);
      assert.deepEqual(await directory().findByBoard(legacy.boardId), legacy);
      await seed(sql, legacy);
      const before = await adapter.getLatestBoardSnapshot(legacy.boardId);
      const second = await directory().home(person("second-owner", "second-owner@example.com"));
      assert.notEqual(second.projectId, legacy.projectId);
      const adopted = await directory().home(person("legacy-owner", "LEGACY@example.com"));
      assert.deepEqual(adopted, legacy);
      assert.deepEqual(await adapter.getLatestBoardSnapshot(legacy.boardId), before);
      const laterIdentity = await directory().home(person("different-google-subject", "legacy@example.com"));
      assert.notEqual(laterIdentity.projectId, legacy.projectId);
      assert.equal(await memberships.getMembership(config.tenantId, legacy.projectId, "different-google-subject"), undefined);
      assert.equal(await memberships.getMembership(config.tenantId, legacy.projectId, "second-owner"), undefined);
      assert.equal((await directory().list()).filter((scope) => scope.projectId === legacy.projectId).length, 1);
    });

    await t.test("failed initialization rolls back baseline, owner membership, and home mapping", async () => {
      let abandoned: PersonalWorkspaceScope | undefined;
      const failing = new PersonalWorkspaceDirectory(sql, config, async (client, scope) => {
        abandoned = scope;
        await seed(client, scope);
        throw new Error("Simulated initialization failure");
      });
      await assert.rejects(failing.home(person("retry")), /Simulated initialization failure/);
      assert.ok(abandoned);
      assert.equal(await directory().findByProject(abandoned.projectId), undefined);
      assert.equal(await adapter.getLatestBoardSnapshot(abandoned.boardId), undefined);
      assert.equal(await memberships.getMembership(config.tenantId, abandoned.projectId, "retry"), undefined);
      assert.equal((await pool.query("SELECT * FROM board_head WHERE board_id = $1", [abandoned.boardId])).rowCount, 0);
      assert.equal((await pool.query("SELECT * FROM project_context_revision WHERE project_id = $1", [abandoned.projectId])).rowCount, 0);
      const retried = await directory().home(person("retry"));
      assert.ok(await adapter.getLatestBoardSnapshot(retried.boardId));
    });

    await t.test("an existing legacy owner is protected before the first home mapping is created", async () => {
      const priorConfig = { ...config, projectId: "prior-owner-project", boardId: "prior-owner-board", workspaceOwnerEmails: ["prior@example.com"] };
      const priorScope = { projectId: priorConfig.projectId, boardId: priorConfig.boardId };
      const priorSeed = (client: SqlClient, scope: PersonalWorkspaceScope) => ensureWorkspaceBaseline(client, { ...priorConfig, ...scope });
      await priorSeed(sql, priorScope);
      await memberships.bootstrapOwner({
        tenantId: config.tenantId, projectId: priorScope.projectId, actorId: "original-owner",
        email: "prior@example.com", displayName: "Original owner", createdAt: NOW, mode: "configured-owner",
      });
      const priorDirectory = new PersonalWorkspaceDirectory(sql, priorConfig, priorSeed);
      const reassigned = await priorDirectory.home(person("reassigned-owner", "prior@example.com"));
      assert.notEqual(reassigned.projectId, priorScope.projectId);
      assert.equal(await memberships.getMembership(config.tenantId, priorScope.projectId, "reassigned-owner"), undefined);
      assert.equal(await priorDirectory.ownerOfProject(priorScope.projectId), undefined);
      assert.deepEqual(await priorDirectory.home(person("original-owner", "prior@example.com")), priorScope);
      assert.equal(await priorDirectory.ownerOfProject(priorScope.projectId), "original-owner");
    });

    await t.test("a membership failure also rolls back the seeded workspace", async () => {
      let abandoned: PersonalWorkspaceScope | undefined;
      const tracked = new PersonalWorkspaceDirectory(sql, config, async (client, scope) => {
        abandoned = scope;
        await seed(client, scope);
      });
      await assert.rejects(tracked.home({ ...person("invalid-profile"), displayName: "" }), /displayName/);
      assert.ok(abandoned);
      assert.equal(await directory().findByProject(abandoned.projectId), undefined);
      assert.equal(await adapter.getLatestBoardSnapshot(abandoned.boardId), undefined);
    });

    await t.test("directory lookups and repeated actor IDs cannot cross tenant boundaries", async () => {
      const otherConfig = { ...config, tenantId: "tenant-other", projectId: "other-legacy-project", boardId: "other-legacy-board" };
      const other = new PersonalWorkspaceDirectory(sql, otherConfig, (client, scope) => ensureWorkspaceBaseline(client, { ...otherConfig, ...scope }));
      const first = await directory().home(person("alice"));
      assert.equal(await other.findByProject(first.projectId), undefined);
      assert.equal(await other.ownerOfProject(first.projectId), undefined);
      assert.equal(await other.findByBoard(first.boardId), undefined);
      const second = await other.home(person("alice"));
      assert.notEqual(first.projectId, second.projectId);
      assert.notEqual(first.boardId, second.boardId);
      assert.equal(await directory().findByProject(second.projectId), undefined);
      assert.equal((await other.list()).length, 2);
      assert.ok(!(await directory().list()).some((scope) => scope.projectId === second.projectId));
    });
  } finally {
    await pool.end();
    // pg-pool can finish ending before the clients' physical connections close.
    await Promise.all(clientClosures);
    await container.stop();
  }
});
