import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPgSqlClient,
  PostgresProjectMembershipStore,
} from "../src/index.js";
import { Barrier, type PostgresContractHarness } from "./harness.js";

const NOW = "2026-08-01T09:00:00.000Z";

function owner(actorId: string, mode: "configured-owner" | "first-member" = "configured-owner") {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId,
    email: `${actorId}@example.com`,
    displayName: actorId,
    createdAt: NOW,
    mode,
  } as const;
}

export function registerProjectMembershipContracts(harness: PostgresContractHarness): void {
  test("[PM01] bootstraps configured owners durably and replays without duplicate rows", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      const first = await store.bootstrapOwner(owner("owner-1"));
      const replay = await store.bootstrapOwner(owner("owner-1"));
      const second = await store.bootstrapOwner(owner("owner-2"));

      assert.deepEqual(replay, first);
      assert.equal(first?.role, "owner");
      assert.equal(second?.role, "owner");
      assert.deepEqual(
        (await new PostgresProjectMembershipStore(database.client).listMemberships("tenant-1", "project-1"))
          .map((membership) => [membership.actorId, membership.role]),
        [["owner-1", "owner"], ["owner-2", "owner"]],
      );
      assert.equal((await database.pool.query("SELECT COUNT(*)::int AS count FROM project_membership")).rows[0]?.count, 2);
    });
  });

  test("[PM02] concurrent first-member claims produce exactly one owner", async () => {
    await harness.withDatabase(async (database) => {
      const secondPool = database.createPool(2);
      const barrier = new Barrier(2);
      try {
        const claim = async (store: PostgresProjectMembershipStore, actorId: string) => {
          await barrier.wait();
          return store.bootstrapOwner(owner(actorId, "first-member"));
        };
        const memberships = await Promise.all([
          claim(new PostgresProjectMembershipStore(database.client), "actor-a"),
          claim(new PostgresProjectMembershipStore(createPgSqlClient(secondPool)), "actor-b"),
        ]);

        assert.equal(memberships.filter((membership) => membership !== undefined).length, 1);
        const durable = await new PostgresProjectMembershipStore(database.client)
          .listMemberships("tenant-1", "project-1");
        assert.equal(durable.length, 1);
        assert.equal(durable[0]?.role, "owner");
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[PM03] membership reads are isolated by tenant, Project, and actor", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      const membership = await store.bootstrapOwner(owner("owner-1"));
      assert.deepEqual(await store.getMembership("tenant-1", "project-1", "owner-1"), membership);
      assert.equal(await store.getMembership("tenant-2", "project-1", "owner-1"), undefined);
      assert.equal(await store.getMembership("tenant-1", "project-2", "owner-1"), undefined);
      assert.equal(await store.getMembership("tenant-1", "project-1", "other"), undefined);
    });
  });
}
