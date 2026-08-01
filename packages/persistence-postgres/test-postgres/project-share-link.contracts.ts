import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPgSqlClient,
  PostgresProjectShareLinkStore,
  ProjectShareLinkStoreError,
} from "../src/index.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const NOW = "2026-08-01T09:00:00.000Z";
const LATER = "2026-08-02T09:00:00.000Z";
const EXPIRES = "2026-08-08T09:00:00.000Z";
const AFTER_EXPIRY = "2026-08-09T09:00:00.000Z";
const OWNER = { actorId: "owner-1", displayName: "Owner One" } as const;

async function seedArtifact(database: TestDatabase): Promise<void> {
  await database.pool.query(
    `INSERT INTO prototype_artifact
       (artifact_id, project_id, kind, current_revision_id, created_by, created_at, deleted_at)
     VALUES ('artifact-1', 'project-1', 'ui', 'revision-2', 'owner-1', $1, NULL)`,
    [NOW],
  );
  await database.pool.query(
    `INSERT INTO prototype_artifact_revision
       (revision_id, artifact_id, project_id, revision_number, parent_revision_id,
        status, document, content_hash, created_by, created_at, restored_from_revision_id, variant_lineage)
     VALUES ('revision-2', 'artifact-1', 'project-1', 2, NULL, 'kept', $1::jsonb,
             $2, 'owner-1', $3, NULL, NULL)`,
    [{ kind: "ui", name: "Checkout", prototypeId: "artifact-1" }, `sha256:${"a".repeat(64)}`, NOW],
  );
}

async function seedBoardSnapshot(database: TestDatabase, projectId = "project-1"): Promise<void> {
  await database.pool.query(
    `INSERT INTO board_snapshot (snapshot_id, board_id, board_sequence, document, content_hash, created_at)
     VALUES ('snapshot-7', 'board-1', 7, $1::jsonb, $2, $3)`,
    [{ projectId, id: "board-1", boardRevision: 7, elements: {} }, `sha256:${"b".repeat(64)}`, NOW],
  );
}

function artifactInput(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    linkId: "link-1",
    target: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-2" },
    audience: "project_members",
    actor: OWNER,
    idempotencyKey: "share-artifact-1",
    createdAt: NOW,
    expiresAt: EXPIRES,
    ...overrides,
  } as const;
}

function expectStoreError(code: ProjectShareLinkStoreError["code"]): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof ProjectShareLinkStoreError);
    assert.equal(error.code, code);
    return true;
  };
}

export function registerProjectShareLinkContracts(harness: PostgresContractHarness): void {
  test("[SL01] creates one immutable artifact-revision share and serializes concurrent replay", async () => {
    await harness.withDatabase(async (database) => {
      await seedArtifact(database);
      const primary = new PostgresProjectShareLinkStore(database.client);
      const secondPool = database.createPool(2);
      try {
        const secondary = new PostgresProjectShareLinkStore(createPgSqlClient(secondPool));
        const [first, second] = await Promise.all([
          primary.createLink(artifactInput()),
          secondary.createLink(artifactInput({ linkId: "ignored-link", createdAt: LATER })),
        ]);
        assert.equal([first, second].filter((result) => result.replayed).length, 1);
        assert.deepEqual(first.link, second.link);
        assert.deepEqual(first.link.target, {
          kind: "artifact_revision",
          artifactId: "artifact-1",
          revisionId: "revision-2",
          revisionNumber: 2,
          label: "Checkout",
        });
        assert.deepEqual(await primary.listLinks("tenant-1", "project-1", NOW), [first.link]);
        assert.deepEqual(await primary.listLinks("tenant-2", "project-1", NOW), []);
        await assert.rejects(
          primary.createLink(artifactInput({ expiresAt: "2026-08-03T09:00:00.000Z" })),
          expectStoreError("conflicting_record"),
        );
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[SL02] resolves an exact Project-owned Board snapshot and derives expiry without mutation", async () => {
    await harness.withDatabase(async (database) => {
      await seedBoardSnapshot(database);
      const store = new PostgresProjectShareLinkStore(database.client);
      const created = await store.createLink({
        tenantId: "tenant-1",
        projectId: "project-1",
        linkId: "link-board-1",
        target: { kind: "board_snapshot", boardId: "board-1", boardSequence: 7 },
        audience: "project_members",
        actor: OWNER,
        idempotencyKey: "share-board-1",
        createdAt: NOW,
        expiresAt: EXPIRES,
      });
      assert.deepEqual(created.link.target, {
        kind: "board_snapshot",
        boardId: "board-1",
        snapshotId: "snapshot-7",
        boardSequence: 7,
        label: "Canvas snapshot r7",
      });
      assert.equal((await store.getLink("tenant-1", "project-1", "link-board-1", AFTER_EXPIRY))?.status, "expired");
      const row = await database.pool.query("SELECT revoked_at FROM project_share_link WHERE link_id = 'link-board-1'");
      assert.equal(row.rows[0]?.["revoked_at"], null);

      await assert.rejects(store.createLink({
        ...artifactInput({ linkId: "missing-board", idempotencyKey: "missing-board" }),
        target: { kind: "board_snapshot", boardId: "board-1", boardSequence: 8 },
      }), expectStoreError("missing_target"));
    });
  });

  test("[SL03] revocation uses active-state CAS, replays, and never deletes the pinned source", async () => {
    await harness.withDatabase(async (database) => {
      await seedArtifact(database);
      const store = new PostgresProjectShareLinkStore(database.client);
      await store.createLink(artifactInput());
      const revoked = await store.revokeLink({
        tenantId: "tenant-1",
        projectId: "project-1",
        linkId: "link-1",
        expectedStatus: "active",
        actor: OWNER,
        idempotencyKey: "revoke-1",
        revokedAt: LATER,
      });
      const replay = await store.revokeLink({
        tenantId: "tenant-1",
        projectId: "project-1",
        linkId: "link-1",
        expectedStatus: "active",
        actor: OWNER,
        idempotencyKey: "revoke-1",
        revokedAt: "2026-08-03T09:00:00.000Z",
      });
      assert.equal(revoked.link.status, "revoked");
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.link, revoked.link);
      await assert.rejects(store.revokeLink({
        tenantId: "tenant-1",
        projectId: "project-1",
        linkId: "link-1",
        expectedStatus: "active",
        actor: OWNER,
        idempotencyKey: "revoke-2",
        revokedAt: "2026-08-03T09:00:00.000Z",
      }), expectStoreError("stale_status"));
      assert.equal((await database.pool.query("SELECT count(*)::int AS count FROM prototype_artifact")).rows[0]?.["count"], 1);
      assert.equal((await database.pool.query("SELECT count(*)::int AS count FROM prototype_artifact_revision")).rows[0]?.["count"], 1);
    });
  });
}
