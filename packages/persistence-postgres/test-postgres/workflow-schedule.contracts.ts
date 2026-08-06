import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresProjectMembershipStore,
  PostgresWorkflowGraphStore,
  PostgresWorkflowRunStore,
  PostgresWorkflowScheduleStore,
  WorkflowScheduleStoreError,
} from "../src/index.js";
import type { WorkflowGraphDocument } from "@societas/workflow-graph";

import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-02T00:00:00.000Z";

function graph(): WorkflowGraphDocument {
  return {
    graphId: "graph-schedule",
    projectId: "project-schedule",
    boardId: "board-schedule",
    version: 1,
    blocks: [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Refresh" } }],
    edges: [],
    createdBy: "owner-schedule",
    updatedBy: "owner-schedule",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  };
}

export function registerWorkflowScheduleContracts(harness: PostgresContractHarness): void {
  test("[WS01] schedules replay creation, fence triggers, pin Runs, pause, resume, and retain failure history", async () => {
    await harness.withDatabase(async ({ client }) => {
      await new PostgresProjectMembershipStore(client).bootstrapOwner({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        actorId: "owner-schedule",
        email: "owner@example.test",
        displayName: "Schedule Owner",
        createdAt: CREATED_AT,
        mode: "configured-owner",
      });
      const graphStore = new PostgresWorkflowGraphStore(client);
      await graphStore.saveGraph({
        document: graph(),
        expectedVersion: 0,
        actorId: "owner-schedule",
        idempotencyKey: "graph-create",
      });
      const store = new PostgresWorkflowScheduleStore(client);
      const created = await store.createSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-1",
        graphId: "graph-schedule",
        name: "Hourly refresh",
        cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T01:00:00.000Z" },
        policy: { maxParallelism: 3, maxAttemptsPerBlock: 2 },
        nextRunAt: "2026-08-02T01:00:00.000Z",
        actorId: "owner-schedule",
        idempotencyKey: "schedule-create",
        createdAt: CREATED_AT,
      });
      assert.equal(created.created, true);
      const replay = await store.createSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "ignored-replay-id",
        graphId: "graph-schedule",
        name: "Hourly refresh",
        cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T01:00:00.000Z" },
        policy: { maxParallelism: 3, maxAttemptsPerBlock: 2 },
        nextRunAt: "2026-08-02T02:00:00.000Z",
        actorId: "owner-schedule",
        idempotencyKey: "schedule-create",
        createdAt: "2026-08-02T00:15:00.000Z",
      });
      assert.equal(replay.created, false);
      assert.equal(replay.schedule.scheduleId, "schedule-1");
      assert.equal(replay.schedule.nextRunAt, "2026-08-02T01:00:00.000Z");
      await assert.rejects(
        store.createSchedule({
          tenantId: "tenant-schedule",
          projectId: "project-schedule",
          scheduleId: "conflicting-id",
          graphId: "graph-schedule",
          name: "Different",
          cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T01:00:00.000Z" },
          policy: { maxParallelism: 3, maxAttemptsPerBlock: 2 },
          nextRunAt: "2026-08-02T01:00:00.000Z",
          actorId: "owner-schedule",
          idempotencyKey: "schedule-create",
          createdAt: CREATED_AT,
        }),
        (error: unknown) => error instanceof WorkflowScheduleStoreError && error.code === "conflicting_record",
      );

      const claimed = await store.claimDueSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        now: "2026-08-02T01:00:01.000Z",
        leaseToken: "lease-1",
        leaseUntil: "2026-08-02T01:01:01.000Z",
      });
      assert.equal(claimed?.scheduleId, "schedule-1");
      await assert.rejects(
        store.pauseSchedule({
          tenantId: "tenant-schedule",
          projectId: "project-schedule",
          scheduleId: "schedule-1",
          actorId: "owner-schedule",
          changedAt: "2026-08-02T01:00:02.000Z",
        }),
        (error: unknown) => error instanceof WorkflowScheduleStoreError && error.code === "stale_lease",
      );

      const runStore = new PostgresWorkflowRunStore(client);
      await runStore.createRun({
        idempotencyKey: "workflow-schedule:schedule-1:2026-08-02T01:00:00.000Z",
        run: {
          runId: "scheduled-run-1",
          projectId: "project-schedule",
          graphId: "graph-schedule",
          graphVersion: 1,
          policy: { maxParallelism: 3, maxAttemptsPerBlock: 2 },
          createdBy: "owner-schedule",
          createdAt: "2026-08-02T01:00:00.000Z",
        },
      });
      const first = await store.completeTrigger({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-1",
        leaseToken: "lease-1",
        triggerId: "trigger-1",
        scheduledFor: "2026-08-02T01:00:00.000Z",
        triggeredAt: "2026-08-02T01:00:03.000Z",
        nextRunAt: "2026-08-02T02:00:00.000Z",
        actorId: "agent-schedule",
        result: { status: "run_created", graphVersion: 1, runId: "scheduled-run-1" },
      });
      assert.equal(first.schedule.lastRunId, "scheduled-run-1");
      assert.equal(first.trigger.status, "run_created");

      const paused = await store.pauseSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-1",
        actorId: "owner-schedule",
        changedAt: "2026-08-02T01:01:00.000Z",
      });
      assert.equal(paused.status, "paused");
      assert.equal(await store.claimDueSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        now: "2026-08-02T02:00:01.000Z",
        leaseToken: "ignored",
        leaseUntil: "2026-08-02T02:01:01.000Z",
      }), undefined);
      const resumed = await store.resumeSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-1",
        actorId: "editor-schedule",
        changedAt: "2026-08-02T01:02:00.000Z",
        nextRunAt: "2026-08-02T02:00:00.000Z",
      });
      assert.equal(resumed.status, "active");

      const secondClaim = await store.claimDueSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        now: "2026-08-02T02:00:01.000Z",
        leaseToken: "lease-2",
        leaseUntil: "2026-08-02T02:01:01.000Z",
      });
      assert.equal(secondClaim?.leaseToken, "lease-2");
      await store.completeTrigger({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-1",
        leaseToken: "lease-2",
        triggerId: "trigger-2",
        scheduledFor: "2026-08-02T02:00:00.000Z",
        triggeredAt: "2026-08-02T02:00:02.000Z",
        nextRunAt: "2026-08-02T03:00:00.000Z",
        actorId: "agent-schedule",
        result: { status: "failed", errorCode: "workflow_graph_not_runnable", graphVersion: 1 },
      });
      const triggers = await store.listTriggers("tenant-schedule", "project-schedule", "schedule-1");
      assert.deepEqual(triggers.map((trigger) => trigger.status), ["failed", "run_created"]);
      assert.equal((await store.listSchedules("tenant-schedule", "project-schedule", "graph-schedule")).length, 1);
      assert.equal((await store.getSchedule("tenant-schedule", "project-schedule", "schedule-1"))?.lastRunId, "scheduled-run-1");

      await store.createSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-expired-lease",
        graphId: "graph-schedule",
        name: "Expired lease",
        cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-02T04:00:00.000Z" },
        policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 },
        nextRunAt: "2026-08-02T04:00:00.000Z",
        actorId: "owner-schedule",
        idempotencyKey: "schedule-expired-lease-create",
        createdAt: CREATED_AT,
      });
      await store.claimDueSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        now: "2026-08-02T04:00:01.000Z",
        leaseToken: "expired-lease",
        leaseUntil: "2026-08-02T04:00:02.000Z",
      });
      assert.equal((await store.pauseSchedule({
        tenantId: "tenant-schedule",
        projectId: "project-schedule",
        scheduleId: "schedule-expired-lease",
        actorId: "owner-schedule",
        changedAt: "2026-08-02T04:00:03.000Z",
      })).status, "paused");
    });
  });

  test("[WS02] project locks serialize active-schedule quotas across creates and resumes", async () => {
    await harness.withDatabase(async ({ client }) => {
      const tenantId = "tenant-schedule-quota";
      const projectId = "project-schedule-quota";
      const actorId = "owner-schedule-quota";
      const graphId = "graph-schedule-quota";
      await new PostgresProjectMembershipStore(client).bootstrapOwner({
        tenantId,
        projectId,
        actorId,
        email: "quota-owner@example.test",
        displayName: "Quota Owner",
        createdAt: CREATED_AT,
        mode: "configured-owner",
      });
      await new PostgresWorkflowGraphStore(client).saveGraph({
        document: {
          ...graph(),
          projectId,
          graphId,
          boardId: "board-schedule-quota",
          createdBy: actorId,
          updatedBy: actorId,
        },
        expectedVersion: 0,
        actorId,
        idempotencyKey: "quota-graph-create",
      });
      const store = new PostgresWorkflowScheduleStore(client);
      const create = (index: number) => store.createSchedule({
        tenantId,
        projectId,
        scheduleId: `quota-schedule-${index}`,
        graphId,
        name: `Quota schedule ${index}`,
        cadence: { kind: "custom", intervalMinutes: 60, startsAt: "2026-08-03T00:00:00.000Z" },
        policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 },
        nextRunAt: "2026-08-03T00:00:00.000Z",
        actorId,
        idempotencyKey: `quota-schedule-create-${index}`,
        createdAt: CREATED_AT,
      });
      for (let index = 0; index < 49; index += 1) await create(index);

      const concurrentCreates = await Promise.allSettled([create(49), create(50)]);
      assert.equal(concurrentCreates.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(concurrentCreates.filter((result) => result.status === "rejected"
        && result.reason instanceof WorkflowScheduleStoreError
        && result.reason.code === "quota_exceeded").length, 1);

      await store.pauseSchedule({ tenantId, projectId, scheduleId: "quota-schedule-0", actorId, changedAt: "2026-08-02T01:00:00.000Z" });
      await store.pauseSchedule({ tenantId, projectId, scheduleId: "quota-schedule-1", actorId, changedAt: "2026-08-02T01:00:00.000Z" });
      await create(51);
      const concurrentResumes = await Promise.allSettled([0, 1].map((index) => store.resumeSchedule({
        tenantId,
        projectId,
        scheduleId: `quota-schedule-${index}`,
        actorId,
        changedAt: "2026-08-02T02:00:00.000Z",
        nextRunAt: "2026-08-03T02:00:00.000Z",
      })));
      assert.equal(concurrentResumes.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(concurrentResumes.filter((result) => result.status === "rejected"
        && result.reason instanceof WorkflowScheduleStoreError
        && result.reason.code === "quota_exceeded").length, 1);
      assert.equal((await store.listSchedules(tenantId, projectId)).filter((schedule) => schedule.status === "active").length, 50);
    });
  });
}
