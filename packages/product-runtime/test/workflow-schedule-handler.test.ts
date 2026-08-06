import assert from "node:assert/strict";
import test from "node:test";

import type {
  CreateWorkflowScheduleInput,
  WorkflowSchedule,
  WorkflowScheduleTrigger,
} from "@societas/persistence-postgres";
import type { WorkflowGraphDocument } from "@societas/workflow-graph";

import {
  createWorkflowScheduleHandler,
  isWorkflowScheduleRequest,
  type ProductRequestIdentity,
  type ProjectAccess,
} from "../src/index.js";

const NOW = "2026-08-02T00:00:00.000Z";
const OWNER: ProductRequestIdentity = {
  actorId: "owner-1",
  email: "owner@example.com",
  displayName: "Owner",
  authMethod: "google",
};
const ACCESS: ProjectAccess = {
  projectId: "project-1",
  actor: { actorId: OWNER.actorId, email: OWNER.email, displayName: OWNER.displayName },
  role: "owner",
  capabilities: { read: true, edit: true, comment: true, manageMembers: true },
};

function graph(complete = true): WorkflowGraphDocument {
  return {
    graphId: "graph-1",
    projectId: "project-1",
    boardId: "board-1",
    version: 1,
    blocks: complete
      ? [{ blockId: "input", kind: "input", label: "Brief", position: { x: 0, y: 0 }, config: { text: "Monitor competitors" } }]
      : [{ blockId: "prototype", kind: "prototype", label: "Prototype", position: { x: 0, y: 0 }, config: { intent: "Build" } }],
    edges: [],
    createdBy: OWNER.actorId,
    updatedBy: OWNER.actorId,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function setup(document = graph()) {
  const schedules: WorkflowSchedule[] = [];
  const triggers: WorkflowScheduleTrigger[] = [];
  const handler = createWorkflowScheduleHandler({
    graphs: {
      async getCurrentGraph(projectId, graphId) {
        return projectId === document.projectId && graphId === document.graphId ? structuredClone(document) : undefined;
      },
    },
    schedules: {
      async getSchedule(_tenantId, _projectId, scheduleId) {
        return structuredClone(schedules.find((schedule) => schedule.scheduleId === scheduleId));
      },
      async listSchedules(_tenantId, _projectId, graphId) {
        return structuredClone(graphId === undefined ? schedules : schedules.filter((schedule) => schedule.graphId === graphId));
      },
      async listTriggers(_tenantId, _projectId, scheduleId) {
        return structuredClone(triggers.filter((trigger) => trigger.scheduleId === scheduleId));
      },
      async createSchedule(input: CreateWorkflowScheduleInput) {
        const schedule: WorkflowSchedule = {
          tenantId: input.tenantId,
          projectId: input.projectId,
          scheduleId: input.scheduleId,
          graphId: input.graphId,
          name: input.name,
          cadence: structuredClone(input.cadence),
          policy: structuredClone(input.policy),
          status: "active",
          nextRunAt: input.nextRunAt,
          createdBy: input.actorId,
          createdAt: input.createdAt,
          updatedBy: input.actorId,
          updatedAt: input.createdAt,
        };
        schedules.push(schedule);
        return { created: true, schedule: structuredClone(schedule) };
      },
      async pauseSchedule(input) {
        const schedule = schedules.find((candidate) => candidate.scheduleId === input.scheduleId)!;
        schedule.status = "paused";
        schedule.pausedBy = input.actorId;
        schedule.pausedAt = input.changedAt;
        schedule.updatedBy = input.actorId;
        schedule.updatedAt = input.changedAt;
        return structuredClone(schedule);
      },
      async resumeSchedule(input) {
        const schedule = schedules.find((candidate) => candidate.scheduleId === input.scheduleId)!;
        schedule.status = "active";
        schedule.nextRunAt = input.nextRunAt!;
        delete schedule.pausedBy;
        delete schedule.pausedAt;
        schedule.updatedBy = input.actorId;
        schedule.updatedAt = input.changedAt;
        return structuredClone(schedule);
      },
    },
  }, { tenantId: "tenant-1", projectId: "project-1" }, {
    now: () => NOW,
    newId: () => "schedule-1",
  });
  return { handler, schedules, triggers };
}

test("creates, lists, pauses, and resumes a runnable schedule", async () => {
  const { handler } = setup();
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/schedules",
    body: {
      name: "Daily monitor",
      cadence: { kind: "daily", timeOfDay: "09:30", timeZone: "Asia/Shanghai" },
      idempotencyKey: "schedule-create-1",
    },
  }, OWNER, ACCESS);
  assert.equal(created.statusCode, 201);
  const createdSchedule = (created.body as { schedule: WorkflowSchedule }).schedule;
  assert.equal(createdSchedule.nextRunAt, "2026-08-02T01:30:00.000Z");
  assert.equal("tenantId" in createdSchedule, false);
  assert.deepEqual(createdSchedule.policy, { maxParallelism: 4, maxAttemptsPerBlock: 2 });

  const listed = await handler({
    method: "GET",
    path: "/api/projects/project-1/workflow-schedules?graphId=graph-1",
  }, OWNER, ACCESS);
  assert.equal((listed.body as { schedules: unknown[] }).schedules.length, 1);
  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-1/workflow-schedules/schedule-1/pause",
    body: {},
  }, OWNER, ACCESS)).statusCode, 200);
  const resumed = await handler({
    method: "POST",
    path: "/api/projects/project-1/workflow-schedules/schedule-1/resume",
    body: {},
  }, OWNER, ACCESS);
  assert.equal((resumed.body as { schedule: WorkflowSchedule }).schedule.status, "active");
});

test("all members inspect schedules while only editors mutate", async () => {
  const { handler } = setup();
  const viewer: ProjectAccess = {
    ...ACCESS,
    role: "viewer",
    capabilities: { read: true, edit: false, comment: false, manageMembers: false },
  };
  assert.equal((await handler({
    method: "GET",
    path: "/api/projects/project-1/workflow-schedules",
  }, OWNER, viewer)).statusCode, 200);
  assert.equal((await handler({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/schedules",
    body: {
      name: "Denied",
      cadence: { kind: "custom", intervalMinutes: 60, startsAt: NOW },
      idempotencyKey: "denied",
    },
  }, OWNER, viewer)).statusCode, 403);
});

test("rejects incomplete graphs and malformed cadence before persistence", async () => {
  const incomplete = setup(graph(false));
  assert.equal((await incomplete.handler({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/schedules",
    body: {
      name: "Incomplete",
      cadence: { kind: "daily", timeOfDay: "09:00", timeZone: "UTC" },
      idempotencyKey: "incomplete",
    },
  }, OWNER, ACCESS)).statusCode, 422);
  const valid = setup();
  assert.equal((await valid.handler({
    method: "POST",
    path: "/api/projects/project-1/workflows/graph-1/schedules",
    body: {
      name: "Bad cadence",
      cadence: { kind: "weekly", daysOfWeek: [1, 1], timeOfDay: "25:00", timeZone: "UTC" },
      idempotencyKey: "bad",
    },
  }, OWNER, ACCESS)).statusCode, 400);
  assert.equal(valid.schedules.length, 0);
});

test("keeps malformed and service routes closed and never exposes tenant state", async () => {
  const { handler, schedules, triggers } = setup();
  schedules.push({
    tenantId: "tenant-1",
    projectId: "project-1",
    scheduleId: "schedule-closed",
    graphId: "graph-1",
    name: "Closed response",
    cadence: { kind: "custom", intervalMinutes: 90, startsAt: NOW },
    policy: { maxParallelism: 1, maxAttemptsPerBlock: 1 },
    status: "active",
    nextRunAt: "2026-08-02T01:30:00.000Z",
    createdBy: OWNER.actorId,
    createdAt: NOW,
    updatedBy: OWNER.actorId,
    updatedAt: NOW,
  });
  triggers.push({
    tenantId: "tenant-1",
    projectId: "project-1",
    scheduleId: "schedule-closed",
    triggerId: "trigger-closed",
    scheduledFor: "2026-08-02T01:30:00.000Z",
    triggeredAt: "2026-08-02T01:30:01.000Z",
    status: "failed",
    errorCode: "workflow_graph_not_runnable",
  });
  const response = await handler({
    method: "GET",
    path: "/api/projects/project-1/workflow-schedules/schedule-closed/triggers",
  }, OWNER, ACCESS);
  const responseBody = response.body as { schedule: Record<string, unknown>; triggers: Array<Record<string, unknown>> };
  assert.equal(response.statusCode, 200);
  assert.equal("tenantId" in responseBody.schedule, false);
  assert.equal("tenantId" in responseBody.triggers[0]!, false);

  const serviceIdentity: ProductRequestIdentity = {
    actorId: "service-1",
    email: "service@example.test",
    displayName: "Service",
    authMethod: "service",
  };
  assert.equal((await handler({
    method: "GET",
    path: "/api/projects/project-1/workflow-schedules",
  }, serviceIdentity, ACCESS)).statusCode, 404);
  const malformedPath = "/api/projects/project-1/workflow-schedules/%E0%A4%A";
  assert.equal(isWorkflowScheduleRequest({ method: "GET", path: malformedPath }), true);
  assert.equal((await handler({ method: "GET", path: malformedPath }, OWNER, ACCESS)).statusCode, 404);
  assert.equal((await handler({
    method: "GET",
    path: "/api/projects/another-project/workflow-schedules",
  }, OWNER, ACCESS)).statusCode, 404);
});
