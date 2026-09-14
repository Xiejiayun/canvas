import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPgSqlClient,
  PostgresProjectMembershipStore,
  ProjectMembershipStoreError,
  type ProjectMembershipRole,
} from "../src/index.js";
import { Barrier, type PostgresContractHarness } from "./harness.js";

const NOW = "2026-08-01T09:00:00.000Z";
const LATER = "2026-08-01T10:00:00.000Z";
const LATEST = "2026-08-01T11:00:00.000Z";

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

function accessRequest(
  actorId: string,
  overrides: Partial<{
    tenantId: string;
    projectId: string;
    requestId: string;
    requestedRole: Exclude<ProjectMembershipRole, "owner">;
    idempotencyKey: string;
    createdAt: string;
  }> = {},
) {
  return {
    tenantId: overrides.tenantId ?? "tenant-1",
    projectId: overrides.projectId ?? "project-1",
    requestId: overrides.requestId ?? `request-${actorId}`,
    requesterActorId: actorId,
    email: `${actorId}@example.com`,
    displayName: actorId,
    requestedRole: overrides.requestedRole ?? "editor",
    idempotencyKey: overrides.idempotencyKey ?? `create-${actorId}`,
    createdAt: overrides.createdAt ?? NOW,
  } as const;
}

function expectStoreError(code: ProjectMembershipStoreError["code"]): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof ProjectMembershipStoreError);
    assert.equal(error.code, code);
    return true;
  };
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

  test("[PM04] access requests create once, replay exactly, and reject drift or a second pending request", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));

      const first = await store.requestAccess(accessRequest("member-1"));
      const replay = await store.requestAccess(accessRequest("member-1", {
        requestId: "ignored-on-replay",
        createdAt: LATER,
      }));
      assert.equal(first.replayed, false);
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.value, first.value);

      await assert.rejects(
        store.requestAccess(accessRequest("member-1", { requestedRole: "viewer" })),
        expectStoreError("conflicting_record"),
      );
      await assert.rejects(
        store.requestAccess(accessRequest("member-1", {
          requestId: "request-member-1-second",
          idempotencyKey: "create-member-1-second",
        })),
        expectStoreError("pending_request_exists"),
      );
      assert.equal((await store.listAccessRequestsForActor("tenant-1", "project-1", "member-1")).length, 1);
    });
  });

  test("[PM05] denial is durable and allows a later request without creating membership", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));
      await store.requestAccess(accessRequest("member-1"));

      const denied = await store.resolveAccessRequest({
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-member-1",
        resolverActorId: "owner-1",
        decision: "deny",
        idempotencyKey: "deny-member-1",
        resolvedAt: LATER,
      });
      assert.equal(denied.value.status, "denied");
      assert.equal(await store.getMembership("tenant-1", "project-1", "member-1"), undefined);

      const retried = await store.requestAccess(accessRequest("member-1", {
        requestId: "request-member-1-retry",
        idempotencyKey: "create-member-1-retry",
        requestedRole: "viewer",
        createdAt: LATEST,
      }));
      assert.equal(retried.value.status, "pending");
      assert.equal(retried.value.requestedRole, "viewer");
    });
  });

  test("[PM06] only owners resolve requests and approval atomically creates the selected membership", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));
      await store.bootstrapOwner(owner("owner-2"));
      await store.requestAccess(accessRequest("member-1"));

      await assert.rejects(store.resolveAccessRequest({
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-member-1",
        resolverActorId: "member-1",
        decision: "approve",
        role: "editor",
        idempotencyKey: "forbidden-approval",
        resolvedAt: LATER,
      }), expectStoreError("forbidden"));

      const approved = await store.resolveAccessRequest({
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-member-1",
        resolverActorId: "owner-1",
        decision: "approve",
        role: "commenter",
        idempotencyKey: "approve-member-1",
        resolvedAt: LATER,
      });
      const replay = await store.resolveAccessRequest({
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-member-1",
        resolverActorId: "owner-1",
        decision: "approve",
        role: "commenter",
        idempotencyKey: "approve-member-1",
        resolvedAt: LATEST,
      });
      assert.equal(approved.value.status, "approved");
      assert.equal(approved.value.resolvedRole, "commenter");
      assert.equal(replay.replayed, true);
      assert.equal((await store.getMembership("tenant-1", "project-1", "member-1"))?.role, "commenter");
    });
  });

  test("[PM07] concurrent resolutions have one winner and leave request and membership coherent", async () => {
    await harness.withDatabase(async (database) => {
      const primary = new PostgresProjectMembershipStore(database.client);
      await primary.bootstrapOwner(owner("owner-1"));
      await primary.bootstrapOwner(owner("owner-2"));
      await primary.requestAccess(accessRequest("member-1"));

      const secondPool = database.createPool(2);
      const secondary = new PostgresProjectMembershipStore(createPgSqlClient(secondPool));
      const barrier = new Barrier(2);
      try {
        const resolve = async (
          store: PostgresProjectMembershipStore,
          resolverActorId: string,
          decision: "approve" | "deny",
        ) => {
          await barrier.wait();
          return store.resolveAccessRequest({
            tenantId: "tenant-1",
            projectId: "project-1",
            requestId: "request-member-1",
            resolverActorId,
            decision,
            ...(decision === "approve" ? { role: "viewer" as const } : {}),
            idempotencyKey: `resolve-${resolverActorId}`,
            resolvedAt: LATER,
          });
        };
        const results = await Promise.allSettled([
          resolve(primary, "owner-1", "approve"),
          resolve(secondary, "owner-2", "deny"),
        ]);
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        const rejected = results.find((result) => result.status === "rejected");
        assert.ok(rejected?.status === "rejected");
        assert.ok(rejected.reason instanceof ProjectMembershipStoreError);
        assert.equal(rejected.reason.code, "conflicting_record");

        const durable = (await primary.listAccessRequests("tenant-1", "project-1"))[0];
        assert.ok(durable?.status === "approved" || durable?.status === "denied");
        const membership = await primary.getMembership("tenant-1", "project-1", "member-1");
        assert.equal(membership !== undefined, durable.status === "approved");
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[PM08] role changes and removals replay exactly while rejecting stale expectations", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));
      await store.requestAccess(accessRequest("member-1"));
      await store.resolveAccessRequest({
        tenantId: "tenant-1",
        projectId: "project-1",
        requestId: "request-member-1",
        resolverActorId: "owner-1",
        decision: "approve",
        role: "editor",
        idempotencyKey: "approve-member-1",
        resolvedAt: LATER,
      });

      const changed = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "member-1",
        expectedRole: "editor",
        operation: "set_role",
        role: "viewer",
        idempotencyKey: "member-1-viewer",
        changedAt: LATEST,
      });
      const replay = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "member-1",
        expectedRole: "editor",
        operation: "set_role",
        role: "viewer",
        idempotencyKey: "member-1-viewer",
        changedAt: "2026-08-01T12:00:00.000Z",
      });
      assert.equal(changed.value.membership?.role, "viewer");
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.value, changed.value);
      await assert.rejects(store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "member-1",
        expectedRole: "editor",
        operation: "remove",
        idempotencyKey: "member-1-stale-remove",
        changedAt: LATEST,
      }), expectStoreError("conflicting_record"));

      const removed = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "member-1",
        expectedRole: "viewer",
        operation: "remove",
        idempotencyKey: "member-1-remove",
        changedAt: LATEST,
      });
      const removedReplay = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "member-1",
        expectedRole: "viewer",
        operation: "remove",
        idempotencyKey: "member-1-remove",
        changedAt: "2026-08-01T12:00:00.000Z",
      });
      assert.equal(removed.value.operation, "remove");
      assert.equal(removedReplay.replayed, true);
      assert.equal(await store.getMembership("tenant-1", "project-1", "member-1"), undefined);
    });
  });

  test("[PM09] the final owner cannot be removed or demoted and successful self-removal replays", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));
      await assert.rejects(store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-1",
        subjectActorId: "owner-1",
        expectedRole: "owner",
        operation: "set_role",
        role: "editor",
        idempotencyKey: "demote-last-owner",
        changedAt: LATER,
      }), expectStoreError("last_owner"));

      await store.bootstrapOwner(owner("owner-2"));
      const removed = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-2",
        subjectActorId: "owner-2",
        expectedRole: "owner",
        operation: "remove",
        idempotencyKey: "owner-2-self-remove",
        changedAt: LATER,
      });
      const replay = await store.changeMembership({
        tenantId: "tenant-1",
        projectId: "project-1",
        ownerActorId: "owner-2",
        subjectActorId: "owner-2",
        expectedRole: "owner",
        operation: "remove",
        idempotencyKey: "owner-2-self-remove",
        changedAt: LATEST,
      });
      assert.equal(removed.value.previous.actorId, "owner-2");
      assert.equal(replay.replayed, true);
      assert.deepEqual((await store.listMemberships("tenant-1", "project-1")).map(({ actorId }) => actorId), ["owner-1"]);
    });
  });

  test("[PM10] requests are tenant and Project isolated and survive store restart", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("owner-1"));
      const requested = await store.requestAccess(accessRequest("member-1"));

      const restarted = new PostgresProjectMembershipStore(database.client);
      assert.deepEqual(await restarted.listAccessRequestsForActor("tenant-1", "project-1", "member-1"), [requested.value]);
      assert.deepEqual(await restarted.listAccessRequests("tenant-2", "project-1"), []);
      assert.deepEqual(await restarted.listAccessRequests("tenant-1", "project-2"), []);
      assert.deepEqual(await restarted.listAccessRequestsForActor("tenant-1", "project-1", "other"), []);
    });
  });

  test("[PM11] personal home owners cannot be removed or demoted by themselves or another owner", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresProjectMembershipStore(database.client);
      await store.bootstrapOwner(owner("home-owner"));
      await database.client.query(
        `INSERT INTO user_personal_workspace (tenant_id, actor_id, project_id, board_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        ["tenant-1", "home-owner", "project-1", "board-1", NOW],
      );
      const rejectOwnershipChange = async (ownerActorId: string) => {
        for (const operation of ["remove", "set_role"] as const) {
          await assert.rejects(store.changeMembership({
            tenantId: "tenant-1", projectId: "project-1", ownerActorId,
            subjectActorId: "home-owner", expectedRole: "owner", operation,
            ...(operation === "set_role" ? { role: "editor" as const } : {}),
            idempotencyKey: `${ownerActorId}-${operation}`, changedAt: LATER,
          }), (error: unknown) => {
            assert.ok(error instanceof ProjectMembershipStoreError);
            assert.equal(error.code, "forbidden");
            assert.match(error.message, /personal workspace owner cannot be removed or demoted/iu);
            return true;
          });
        }
      };
      await rejectOwnershipChange("home-owner");
      await store.bootstrapOwner(owner("other-owner"));
      await rejectOwnershipChange("home-owner");
      await rejectOwnershipChange("other-owner");
      assert.equal((await store.getMembership("tenant-1", "project-1", "home-owner"))?.role, "owner");

      await store.bootstrapOwner({ ...owner("other-owner"), projectId: "project-2" });
      await database.client.query(
        `INSERT INTO user_personal_workspace (tenant_id, actor_id, project_id, board_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        ["tenant-1", "other-owner", "project-2", "board-2", NOW],
      );
      const demoted = await store.changeMembership({
        tenantId: "tenant-1", projectId: "project-1", ownerActorId: "home-owner",
        subjectActorId: "other-owner", expectedRole: "owner", operation: "set_role", role: "editor",
        idempotencyKey: "demote-shared-owner", changedAt: LATER,
      });
      assert.equal(demoted.value.membership?.role, "editor");
      await store.changeMembership({
        tenantId: "tenant-1", projectId: "project-1", ownerActorId: "home-owner",
        subjectActorId: "other-owner", expectedRole: "editor", operation: "remove",
        idempotencyKey: "remove-shared-member", changedAt: LATEST,
      });
      assert.equal(await store.getMembership("tenant-1", "project-1", "other-owner"), undefined);
      assert.equal((await store.getMembership("tenant-1", "project-2", "other-owner"))?.role, "owner");
      assert.equal((await database.client.query("SELECT COUNT(*)::int AS count FROM user_personal_workspace")).rows[0]?.count, 2);
    });
  });
}
