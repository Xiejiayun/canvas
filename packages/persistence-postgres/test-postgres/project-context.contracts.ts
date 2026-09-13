import assert from "node:assert/strict";
import { test } from "node:test";

import type { ProjectContextRevision } from "@societas/project-context";

import {
  createPgSqlClient,
  PostgresProjectContextSaveFacade,
  PostgresProjectContextStore,
  ProjectContextStoreError,
  type SaveProjectContextInput,
  type SqlClient,
} from "../src/index.js";
import { boardSnapshot } from "./fixtures.js";
import type { PostgresContractHarness } from "./harness.js";

const NOW = "2026-07-31T14:00:00.000Z";
const LATER = "2026-07-31T14:05:00.000Z";

function revision(
  revisionNumber = 1,
  projectId = "project-1",
  overrides: Partial<ProjectContextRevision> = {},
): ProjectContextRevision {
  return {
    id: `context-${projectId}-${revisionNumber}`,
    projectId,
    revisionNumber,
    ...(revisionNumber === 1 ? {} : { parentRevisionId: `context-${projectId}-${revisionNumber - 1}` }),
    projectGoals: ["Build a trustworthy spatial workspace"],
    targetAudiences: ["Product teams"],
    brandVoice: ["Clear", "Direct"],
    semanticRationale: [{
      id: "rationale-layout",
      topic: "Layout",
      rationale: "Prefer visible hierarchy over decorative density",
      sourceRefs: ["brief-1"],
    }],
    accessibilityPolicy: {
      minimumContrastRatio: 4.5,
      requireKeyboardNavigation: true,
      respectReducedMotion: true,
      minimumTargetSizePx: 44,
      requireAltText: true,
    },
    forbiddenPatterns: ["Dark patterns"],
    createdBy: "actor-1",
    createdAt: revisionNumber === 1 ? NOW : LATER,
    ...overrides,
  };
}

function saveInput(
  context = revision(),
  overrides: Partial<SaveProjectContextInput> = {},
): SaveProjectContextInput {
  return {
    revision: context,
    expectedRevisionNumber: context.revisionNumber - 1,
    actorId: context.createdBy,
    idempotencyKey: `save-context-${context.revisionNumber}`,
    ...overrides,
  };
}

async function expectCode(action: Promise<unknown>, code: ProjectContextStoreError["code"]): Promise<void> {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof ProjectContextStoreError);
    assert.equal(error.code, code);
    return true;
  });
}

export function registerProjectContextContracts(harness: PostgresContractHarness): void {
  test("[PC08] resolves existing design tokens with exact project and kind isolation", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectContextStore(database.client);
      assert.equal(await store.getDesignSystemProjection("project-1", "design-shared"), undefined);
      for (const [projectId, kind, payload] of [
        ["project-1", "design_system", { accent: { type: "color", value: "#235747" }, spacing: 24, unsupported: true }],
        ["project-2", "design_system", { accent: "#2446a8" }],
        ["project-3", "prototype", { accent: "#ffffff" }],
      ] as const) {
        await database.pool.query(
          `INSERT INTO a26_artifact_revision
           (project_id, revision_id, artifact_id, kind, parent_revision_id, content_hash, payload, created_by, created_at)
           VALUES ($1, 'design-shared', 'design-artifact', $2, NULL, $3, $4, 'actor-1', $5)`,
          [projectId, kind, `sha256:${"a".repeat(64)}`, payload, NOW],
        );
      }
      assert.deepEqual(await store.getDesignSystemProjection("project-1", "design-shared"), {
        revisionId: "design-shared", tokens: { accent: "#235747", spacing: 24 }, omittedTokenNames: ["unsupported"],
      });
      assert.deepEqual(await store.getDesignSystemProjection("project-2", "design-shared"), {
        revisionId: "design-shared", tokens: { accent: "#2446a8" }, omittedTokenNames: [],
      });
      assert.equal(await store.getDesignSystemProjection("project-3", "design-shared"), undefined);
      assert.equal(await store.getDesignSystemProjection("project-other", "design-shared"), undefined);
      assert.equal((await database.pool.query("SELECT COUNT(*)::int AS count FROM a26_artifact_revision")).rows[0].count, 3);
    });
  });

  test("[PC01] creates, replays, lists, and restart-recovers immutable Project context", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectContextStore(database.client);
      const input = saveInput();
      const first = await store.saveRevision(input);
      const replay = await store.saveRevision({ ...input, revision: { ...input.revision, id: "ignored-replay-id", createdAt: LATER } });

      assert.deepEqual(replay, first);
      assert.deepEqual(await store.getCurrent("project-1"), first);
      assert.deepEqual(await store.getRevision("project-1", first.id), first);
      assert.deepEqual(await store.listRevisions("project-1"), [first]);
      assert.deepEqual(await new PostgresProjectContextStore(database.client).getCurrent("project-1"), first);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM project_context_head) AS heads,
           (SELECT COUNT(*)::int FROM project_context_revision) AS revisions,
           (SELECT COUNT(*)::int FROM project_context_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { heads: 1, revisions: 1, saves: 1 });
    });
  });

  test("[PC02] advances one linear CAS head and preserves revision history", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectContextStore(database.client);
      const first = await store.saveRevision(saveInput());
      const second = await store.saveRevision(saveInput(revision(2)));

      assert.equal(second.parentRevisionId, first.id);
      assert.deepEqual((await store.listRevisions("project-1")).map((item) => item.id), [first.id, second.id]);
      assert.deepEqual(await store.getCurrent("project-1"), second);
      await expectCode(store.saveRevision(saveInput(revision(2, "project-1", { id: "stale" }), { idempotencyKey: "stale" })), "conflicting_record");
      await expectCode(store.saveRevision(saveInput(revision(3, "project-1", { id: first.id }), { idempotencyKey: "duplicate-revision-id" })), "conflicting_record");
    });
  });

  test("[PC03] rejects idempotency drift and isolates equal revision IDs by Project", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectContextStore(database.client);
      await store.saveRevision(saveInput());
      await expectCode(store.saveRevision(saveInput(revision(1, "project-1", { projectGoals: ["Different"] }))), "conflicting_record");
      const projectTwo = revision(1, "project-2", { id: "context-project-1-1", createdBy: "actor-2" });
      await store.saveRevision(saveInput(projectTwo, { actorId: "actor-2", idempotencyKey: "project-2" }));
      assert.equal((await store.getRevision("project-1", "context-project-1-1"))?.projectId, "project-1");
      assert.equal((await store.getRevision("project-2", "context-project-1-1"))?.projectId, "project-2");
      assert.equal(await store.getCurrent("project-other"), undefined);
    });
  });

  test("[PC04] concurrent successor saves produce one winner", async () => {
    await harness.withDatabase(async (database) => {
      await new PostgresProjectContextStore(database.client).saveRevision(saveInput());
      const pool = database.createPool(2);
      try {
        const results = await Promise.allSettled([
          new PostgresProjectContextStore(database.client).saveRevision(saveInput(revision(2, "project-1", { id: "context-2-a" }), { idempotencyKey: "successor-a" })),
          new PostgresProjectContextStore(createPgSqlClient(pool)).saveRevision(saveInput(revision(2, "project-1", { id: "context-2-b" }), { idempotencyKey: "successor-b" })),
        ]);
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        const rejected = results.find((result) => result.status === "rejected");
        assert.ok(rejected?.reason instanceof ProjectContextStoreError);
        assert.equal(rejected.reason.code, "conflicting_record");
      } finally {
        await pool.end();
      }
    });
  });

  test("[PC05] late idempotency failure atomically rolls back revision and head", async () => {
    await harness.withDatabase(async (database) => {
      const faultClient: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (action) => database.client.transaction((tx) => action({
          query(text, params) {
            if (/^\s*INSERT INTO project_context_save_idempotency/u.test(text)) throw new Error("injected context save failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(new PostgresProjectContextStore(faultClient).saveRevision(saveInput()), /injected context save failure/u);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM project_context_head) AS heads,
           (SELECT COUNT(*)::int FROM project_context_revision) AS revisions,
           (SELECT COUNT(*)::int FROM project_context_save_idempotency) AS saves`,
      );
      assert.deepEqual(counts.rows[0], { heads: 0, revisions: 0, saves: 0 });
    });
  });

  test("[PC06] atomically binds a saved context to the Board and replays write-free", async () => {
    await harness.withDatabase(async (database) => {
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(0));
      const input = {
        projectContext: saveInput(),
        board: {
          boardId: "board-1",
          expectedBoardRevision: 0,
          context: {
            tenantId: "tenant-1",
            actor: { actorId: "actor-1", actorType: "human" as const },
            transactionId: "context-transaction-1",
            acceptedAt: NOW,
            snapshotId: "context-snapshot-1",
            outboxEventId: "context-event-1",
            correlationId: "context-save-1",
          },
        },
      };
      const facade = new PostgresProjectContextSaveFacade(database.client);
      const saved = await facade.save(input);
      const replay = await facade.save({
        ...input,
        projectContext: { ...input.projectContext, revision: { ...input.projectContext.revision, id: "ignored", createdAt: LATER } },
      });

      assert.equal(saved.status, "saved");
      assert.deepEqual(replay, saved);
      assert.equal((await database.boardAdapter.getLatestBoardSnapshot("board-1"))?.document.contextRevisionId, "context-project-1-1");
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM project_context_revision) AS revisions,
           (SELECT COUNT(*)::int FROM board_transaction) AS transactions,
           (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-1') AS board_sequence`,
      );
      assert.deepEqual(counts.rows[0], { revisions: 1, transactions: 1, board_sequence: 1 });
    });
  });

  test("[PC07] stale Board binding rolls back the context revision and idempotency record", async () => {
    await harness.withDatabase(async (database) => {
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(0));
      await database.boardAdapter.saveBoardSnapshot(boardSnapshot(1, "board-1", "advanced", LATER));
      const result = await new PostgresProjectContextSaveFacade(database.client).save({
        projectContext: saveInput(),
        board: {
          boardId: "board-1",
          expectedBoardRevision: 0,
          context: {
            tenantId: "tenant-1",
            actor: { actorId: "actor-1", actorType: "human" },
            transactionId: "stale-context-transaction",
            acceptedAt: LATER,
            snapshotId: "stale-context-snapshot",
            outboxEventId: "stale-context-event",
            correlationId: "stale-context-save",
          },
        },
      });

      assert.equal(result.status, "conflict");
      assert.equal(await new PostgresProjectContextStore(database.client).getCurrent("project-1"), undefined);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM project_context_head) AS heads,
           (SELECT COUNT(*)::int FROM project_context_revision) AS revisions,
           (SELECT COUNT(*)::int FROM project_context_save_idempotency) AS saves,
           (SELECT COUNT(*)::int FROM board_transaction) AS transactions,
           (SELECT current_sequence::int FROM board_head WHERE board_id = 'board-1') AS board_sequence`,
      );
      assert.deepEqual(counts.rows[0], {
        heads: 0,
        revisions: 0,
        saves: 0,
        transactions: 0,
        board_sequence: 1,
      });
    });
  });
}
