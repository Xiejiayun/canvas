import { createHash } from "node:crypto";

import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type WorkflowScheduleCadence =
  | { kind: "daily"; timeOfDay: string; timeZone: string }
  | { kind: "weekly"; daysOfWeek: number[]; timeOfDay: string; timeZone: string }
  | { kind: "custom"; intervalMinutes: number; startsAt: string };

export interface WorkflowSchedulePolicy {
  maxParallelism: number;
  maxAttemptsPerBlock: number;
}

export type WorkflowScheduleStatus = "active" | "paused";
export type WorkflowScheduleTriggerStatus = "run_created" | "failed";

export interface WorkflowSchedule {
  tenantId: string;
  projectId: string;
  scheduleId: string;
  graphId: string;
  name: string;
  cadence: WorkflowScheduleCadence;
  policy: WorkflowSchedulePolicy;
  status: WorkflowScheduleStatus;
  nextRunAt: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  lastTriggeredAt?: string;
  lastRunId?: string;
  pausedBy?: string;
  pausedAt?: string;
}

export interface ClaimedWorkflowSchedule extends WorkflowSchedule {
  leaseToken: string;
  leaseUntil: string;
}

export interface WorkflowScheduleTrigger {
  tenantId: string;
  projectId: string;
  scheduleId: string;
  triggerId: string;
  scheduledFor: string;
  triggeredAt: string;
  status: WorkflowScheduleTriggerStatus;
  graphVersion?: number;
  runId?: string;
  errorCode?: string;
}

export interface CreateWorkflowScheduleInput {
  tenantId: string;
  projectId: string;
  scheduleId: string;
  graphId: string;
  name: string;
  cadence: WorkflowScheduleCadence;
  policy: WorkflowSchedulePolicy;
  nextRunAt: string;
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface ChangeWorkflowScheduleStatusInput {
  tenantId: string;
  projectId: string;
  scheduleId: string;
  actorId: string;
  changedAt: string;
  nextRunAt?: string;
}

export interface CompleteWorkflowScheduleTriggerInput {
  tenantId: string;
  projectId: string;
  scheduleId: string;
  leaseToken: string;
  triggerId: string;
  scheduledFor: string;
  triggeredAt: string;
  nextRunAt: string;
  actorId: string;
  result:
    | { status: "run_created"; graphVersion: number; runId: string }
    | { status: "failed"; errorCode: string; graphVersion?: number };
}

export type WorkflowScheduleStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "missing_creator"
  | "missing_graph"
  | "quota_exceeded"
  | "stale_lease";

export class WorkflowScheduleStoreError extends Error {
  constructor(
    readonly code: WorkflowScheduleStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkflowScheduleStoreError";
  }
}

function invalid(message: string): never {
  throw new WorkflowScheduleStoreError("invalid_record", message);
}

function text(value: unknown, path: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    return invalid(`${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function integer(value: unknown, path: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  const parsed = typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || (parsed as number) < minimum || (parsed as number) > maximum) {
    return invalid(`${path} must be an integer from ${minimum} through ${maximum}`);
  }
  return parsed as number;
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return invalid(`${path} must be an ISO timestamp`);
}

function optionalTimestamp(value: unknown, path: string): string | undefined {
  return value === undefined || value === null ? undefined : timestamp(value, path);
}

function closed(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid(`${path} must be an object`);
  const input = value as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    return invalid(`${path} contains an unsupported field`);
  }
  return input;
}

function timeOfDay(value: unknown): string {
  const result = text(value, "cadence.timeOfDay", 5);
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(result)) invalid("cadence.timeOfDay must use HH:mm");
  return result;
}

function timeZone(value: unknown): string {
  const result = text(value, "cadence.timeZone", 120);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: result }).format(new Date(0));
  } catch {
    invalid("cadence.timeZone must be a supported IANA time zone");
  }
  return result;
}

function cadence(value: unknown): WorkflowScheduleCadence {
  const base = closed(value, "cadence", ["kind", "timeOfDay", "timeZone", "daysOfWeek", "intervalMinutes", "startsAt"]);
  if (base.kind === "daily") {
    closed(value, "cadence", ["kind", "timeOfDay", "timeZone"]);
    return { kind: "daily", timeOfDay: timeOfDay(base.timeOfDay), timeZone: timeZone(base.timeZone) };
  }
  if (base.kind === "weekly") {
    closed(value, "cadence", ["kind", "daysOfWeek", "timeOfDay", "timeZone"]);
    if (!Array.isArray(base.daysOfWeek) || base.daysOfWeek.length === 0 || base.daysOfWeek.length > 7) {
      invalid("cadence.daysOfWeek must contain 1 through 7 weekdays");
    }
    const daysOfWeek = [...new Set(base.daysOfWeek.map((day) => integer(day, "cadence.daysOfWeek[]", 1, 7)))].sort((a, b) => a - b);
    if (daysOfWeek.length !== base.daysOfWeek.length) invalid("cadence.daysOfWeek must not contain duplicates");
    return { kind: "weekly", daysOfWeek, timeOfDay: timeOfDay(base.timeOfDay), timeZone: timeZone(base.timeZone) };
  }
  if (base.kind === "custom") {
    closed(value, "cadence", ["kind", "intervalMinutes", "startsAt"]);
    return {
      kind: "custom",
      intervalMinutes: integer(base.intervalMinutes, "cadence.intervalMinutes", 60, 43_200),
      startsAt: timestamp(base.startsAt, "cadence.startsAt"),
    };
  }
  return invalid("cadence.kind must be daily, weekly, or custom");
}

function policy(value: unknown): WorkflowSchedulePolicy {
  const input = closed(value, "policy", ["maxParallelism", "maxAttemptsPerBlock"]);
  return {
    maxParallelism: integer(input.maxParallelism, "policy.maxParallelism", 1, 1_000),
    maxAttemptsPerBlock: integer(input.maxAttemptsPerBlock, "policy.maxAttemptsPerBlock", 1, 1_000),
  };
}

function scheduleFromRow(row: SqlRow): WorkflowSchedule {
  const status = text(row.status, "workflow_schedule.status", 16);
  if (status !== "active" && status !== "paused") invalid("stored workflow schedule status is invalid");
  const lastTriggeredAt = optionalTimestamp(row.last_triggered_at, "workflow_schedule.last_triggered_at");
  const lastRunId = row.last_run_id === undefined || row.last_run_id === null
    ? undefined
    : text(row.last_run_id, "workflow_schedule.last_run_id");
  const pausedBy = row.paused_by === undefined || row.paused_by === null
    ? undefined
    : text(row.paused_by, "workflow_schedule.paused_by");
  const pausedAt = optionalTimestamp(row.paused_at, "workflow_schedule.paused_at");
  if ((status === "active" && (pausedBy !== undefined || pausedAt !== undefined))
    || (status === "paused" && (pausedBy === undefined || pausedAt === undefined))) {
    invalid("stored workflow schedule pause state is incoherent");
  }
  if (lastRunId !== undefined && lastTriggeredAt === undefined) invalid("stored workflow schedule last run is incoherent");
  return {
    tenantId: text(row.tenant_id, "workflow_schedule.tenant_id"),
    projectId: text(row.project_id, "workflow_schedule.project_id"),
    scheduleId: text(row.schedule_id, "workflow_schedule.schedule_id"),
    graphId: text(row.graph_id, "workflow_schedule.graph_id"),
    name: text(row.name, "workflow_schedule.name", 80),
    cadence: cadence(row.cadence),
    policy: policy(row.policy),
    status,
    nextRunAt: timestamp(row.next_run_at, "workflow_schedule.next_run_at"),
    createdBy: text(row.created_by, "workflow_schedule.created_by"),
    createdAt: timestamp(row.created_at, "workflow_schedule.created_at"),
    updatedBy: text(row.updated_by, "workflow_schedule.updated_by"),
    updatedAt: timestamp(row.updated_at, "workflow_schedule.updated_at"),
    ...(lastTriggeredAt === undefined ? {} : { lastTriggeredAt }),
    ...(lastRunId === undefined ? {} : { lastRunId }),
    ...(pausedBy === undefined || pausedAt === undefined ? {} : { pausedBy, pausedAt }),
  };
}

function triggerFromRow(row: SqlRow): WorkflowScheduleTrigger {
  const status = text(row.status, "workflow_schedule_trigger.status", 24);
  if (status !== "run_created" && status !== "failed") invalid("stored workflow schedule trigger status is invalid");
  const graphVersion = row.graph_version === undefined || row.graph_version === null
    ? undefined
    : integer(row.graph_version, "workflow_schedule_trigger.graph_version", 1);
  const runId = row.run_id === undefined || row.run_id === null ? undefined : text(row.run_id, "workflow_schedule_trigger.run_id");
  const errorCode = row.error_code === undefined || row.error_code === null ? undefined : text(row.error_code, "workflow_schedule_trigger.error_code", 80);
  if ((status === "run_created" && (graphVersion === undefined || runId === undefined || errorCode !== undefined))
    || (status === "failed" && (runId !== undefined || errorCode === undefined))) {
    invalid("stored workflow schedule trigger result is incoherent");
  }
  return {
    tenantId: text(row.tenant_id, "workflow_schedule_trigger.tenant_id"),
    projectId: text(row.project_id, "workflow_schedule_trigger.project_id"),
    scheduleId: text(row.schedule_id, "workflow_schedule_trigger.schedule_id"),
    triggerId: text(row.trigger_id, "workflow_schedule_trigger.trigger_id"),
    scheduledFor: timestamp(row.scheduled_for, "workflow_schedule_trigger.scheduled_for"),
    triggeredAt: timestamp(row.triggered_at, "workflow_schedule_trigger.triggered_at"),
    status,
    ...(graphVersion === undefined ? {} : { graphVersion }),
    ...(runId === undefined ? {} : { runId }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

const SCHEDULE_SELECT = `
  SELECT tenant_id, project_id, schedule_id, graph_id, name, cadence, policy,
         status, next_run_at, last_triggered_at, last_run_id, created_by,
         created_at, updated_by, updated_at, paused_by, paused_at
  FROM workflow_schedule`;

const TRIGGER_SELECT = `
  SELECT tenant_id, project_id, schedule_id, trigger_id, scheduled_for,
         triggered_at, status, graph_version, run_id, error_code
  FROM workflow_schedule_trigger`;

async function getSchedule(
  sql: SqlExecutor,
  tenantId: string,
  projectId: string,
  scheduleId: string,
  lock = false,
): Promise<WorkflowSchedule | undefined> {
  const result = await sql.query(
    `${SCHEDULE_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3${lock ? " FOR UPDATE" : ""}`,
    [tenantId, projectId, scheduleId],
  );
  return result.rows[0] === undefined ? undefined : scheduleFromRow(result.rows[0]);
}

function requestHash(input: Pick<CreateWorkflowScheduleInput, "graphId" | "name" | "cadence" | "policy">): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({
    graphId: input.graphId,
    name: input.name,
    cadence: input.cadence,
    policy: input.policy,
  })).digest("hex")}`;
}

function projectScheduleLock(tenantId: string, projectId: string): string {
  return `workflow_schedule_project:${JSON.stringify([tenantId, projectId])}`;
}

export class PostgresWorkflowScheduleStore {
  constructor(private readonly sql: SqlClient) {}

  async getSchedule(tenantId: string, projectId: string, scheduleId: string): Promise<WorkflowSchedule | undefined> {
    return getSchedule(
      this.sql,
      text(tenantId, "tenantId"),
      text(projectId, "projectId"),
      text(scheduleId, "scheduleId"),
    );
  }

  async listSchedules(tenantId: string, projectId: string, graphId?: string): Promise<WorkflowSchedule[]> {
    const scope = { tenantId: text(tenantId, "tenantId"), projectId: text(projectId, "projectId") };
    const graph = graphId === undefined ? undefined : text(graphId, "graphId");
    const result = await this.sql.query(
      `${SCHEDULE_SELECT}
       WHERE tenant_id = $1 AND project_id = $2${graph === undefined ? "" : " AND graph_id = $3"}
       ORDER BY (status = 'active') DESC, created_at DESC, schedule_id ASC LIMIT 200`,
      graph === undefined ? [scope.tenantId, scope.projectId] : [scope.tenantId, scope.projectId, graph],
    );
    return result.rows.map(scheduleFromRow);
  }

  async listTriggers(tenantId: string, projectId: string, scheduleId: string): Promise<WorkflowScheduleTrigger[]> {
    const scope = {
      tenantId: text(tenantId, "tenantId"),
      projectId: text(projectId, "projectId"),
      scheduleId: text(scheduleId, "scheduleId"),
    };
    const result = await this.sql.query(
      `${TRIGGER_SELECT}
       WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3
       ORDER BY scheduled_for DESC, trigger_id ASC LIMIT 100`,
      [scope.tenantId, scope.projectId, scope.scheduleId],
    );
    return result.rows.map(triggerFromRow);
  }

  async createSchedule(raw: CreateWorkflowScheduleInput): Promise<{ created: boolean; schedule: WorkflowSchedule }> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"),
      projectId: text(raw.projectId, "projectId"),
      scheduleId: text(raw.scheduleId, "scheduleId"),
      graphId: text(raw.graphId, "graphId"),
      name: text(raw.name, "name", 80),
      cadence: cadence(raw.cadence),
      policy: policy(raw.policy),
      nextRunAt: timestamp(raw.nextRunAt, "nextRunAt"),
      actorId: text(raw.actorId, "actorId"),
      idempotencyKey: text(raw.idempotencyKey, "idempotencyKey"),
      createdAt: timestamp(raw.createdAt, "createdAt"),
    };
    if (Date.parse(input.nextRunAt) <= Date.parse(input.createdAt)) invalid("nextRunAt must be after createdAt");
    const hash = requestHash(input);
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        projectScheduleLock(input.tenantId, input.projectId),
      ]);
      const replay = await tx.query(
        `SELECT request_hash, schedule_id FROM workflow_schedule_create_idempotency
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 AND idempotency_key = $4`,
        [input.tenantId, input.projectId, input.actorId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow.request_hash !== hash) {
          throw new WorkflowScheduleStoreError("conflicting_record", "Workflow schedule idempotency key was reused with a different request");
        }
        const schedule = await getSchedule(tx, input.tenantId, input.projectId, text(replayRow.schedule_id, "schedule_id"));
        if (schedule === undefined) throw new WorkflowScheduleStoreError("missing_record", "Workflow schedule replay points to missing state");
        return { created: false, schedule };
      }
      const creator = await tx.query(
        `SELECT 1 FROM project_membership
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
        [input.tenantId, input.projectId, input.actorId],
      );
      if (creator.rows[0] === undefined) throw new WorkflowScheduleStoreError("missing_creator", "Workflow schedule creator is not a current Project member");
      const graph = await tx.query(
        "SELECT 1 FROM workflow_graph WHERE project_id = $1 AND graph_id = $2",
        [input.projectId, input.graphId],
      );
      if (graph.rows[0] === undefined) throw new WorkflowScheduleStoreError("missing_graph", "Workflow graph was not found");
      const counts = await tx.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active
         FROM workflow_schedule WHERE tenant_id = $1 AND project_id = $2`,
        [input.tenantId, input.projectId],
      );
      if (Number(counts.rows[0]?.total) >= 200) throw new WorkflowScheduleStoreError("quota_exceeded", "Project already has 200 retained schedules");
      if (Number(counts.rows[0]?.active) >= 50) throw new WorkflowScheduleStoreError("quota_exceeded", "Project already has 50 active schedules");
      const inserted = await tx.query(
        `INSERT INTO workflow_schedule
           (tenant_id, project_id, schedule_id, graph_id, name, cadence, policy,
            status, next_run_at, created_by, created_at, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10,$9,$10)
         ON CONFLICT DO NOTHING RETURNING schedule_id`,
        [input.tenantId, input.projectId, input.scheduleId, input.graphId, input.name,
          input.cadence, input.policy, input.nextRunAt, input.actorId, input.createdAt],
      );
      if (inserted.rows[0] === undefined) throw new WorkflowScheduleStoreError("conflicting_record", "Workflow schedule id already exists");
      await tx.query(
        `INSERT INTO workflow_schedule_create_idempotency
           (tenant_id, project_id, actor_id, idempotency_key, request_hash, schedule_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.tenantId, input.projectId, input.actorId, input.idempotencyKey, hash, input.scheduleId, input.createdAt],
      );
      const schedule = await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId);
      if (schedule === undefined) throw new WorkflowScheduleStoreError("missing_record", "Created workflow schedule was not found");
      return { created: true, schedule };
    });
  }

  async pauseSchedule(raw: ChangeWorkflowScheduleStatusInput): Promise<WorkflowSchedule> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"), projectId: text(raw.projectId, "projectId"),
      scheduleId: text(raw.scheduleId, "scheduleId"), actorId: text(raw.actorId, "actorId"),
      changedAt: timestamp(raw.changedAt, "changedAt"),
    };
    return this.sql.transaction(async (tx) => {
      const current = await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId, true);
      if (current === undefined) throw new WorkflowScheduleStoreError("missing_record", "Workflow schedule was not found");
      if (current.status === "paused") return current;
      const lease = await tx.query(
        `SELECT lease_token, lease_until FROM workflow_schedule
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId],
      );
      const leaseRow = lease.rows[0];
      const leaseUntil = optionalTimestamp(leaseRow?.lease_until, "workflow_schedule.lease_until");
      if (leaseRow?.lease_token !== null && leaseRow?.lease_token !== undefined
        && leaseUntil !== undefined && Date.parse(leaseUntil) > Date.parse(input.changedAt)) {
        throw new WorkflowScheduleStoreError("stale_lease", "Workflow schedule is currently triggering");
      }
      await tx.query(
        `UPDATE workflow_schedule
         SET status = 'paused', paused_by = $4, paused_at = $5,
             updated_by = $4, updated_at = $5, lease_token = NULL, lease_until = NULL
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId, input.actorId, input.changedAt],
      );
      return (await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId))!;
    });
  }

  async resumeSchedule(raw: ChangeWorkflowScheduleStatusInput): Promise<WorkflowSchedule> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"), projectId: text(raw.projectId, "projectId"),
      scheduleId: text(raw.scheduleId, "scheduleId"), actorId: text(raw.actorId, "actorId"),
      changedAt: timestamp(raw.changedAt, "changedAt"),
      nextRunAt: timestamp(raw.nextRunAt, "nextRunAt"),
    };
    if (Date.parse(input.nextRunAt) <= Date.parse(input.changedAt)) invalid("nextRunAt must be after changedAt");
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        projectScheduleLock(input.tenantId, input.projectId),
      ]);
      const current = await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId, true);
      if (current === undefined) throw new WorkflowScheduleStoreError("missing_record", "Workflow schedule was not found");
      if (current.status === "active") return current;
      const lease = await tx.query(
        `SELECT lease_token, lease_until FROM workflow_schedule
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId],
      );
      const leaseRow = lease.rows[0];
      const leaseUntil = optionalTimestamp(leaseRow?.lease_until, "workflow_schedule.lease_until");
      if (leaseRow?.lease_token !== null && leaseRow?.lease_token !== undefined
        && leaseUntil !== undefined && Date.parse(leaseUntil) > Date.parse(input.changedAt)) {
        throw new WorkflowScheduleStoreError("stale_lease", "Workflow schedule is currently triggering");
      }
      const active = await tx.query(
        `SELECT COUNT(*)::int AS active FROM workflow_schedule
         WHERE tenant_id = $1 AND project_id = $2 AND status = 'active'`,
        [input.tenantId, input.projectId],
      );
      if (Number(active.rows[0]?.active) >= 50) {
        throw new WorkflowScheduleStoreError("quota_exceeded", "Project already has 50 active schedules");
      }
      await tx.query(
        `UPDATE workflow_schedule
         SET status = 'active', next_run_at = $4, paused_by = NULL, paused_at = NULL,
             updated_by = $5, updated_at = $6, lease_token = NULL, lease_until = NULL
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId, input.nextRunAt, input.actorId, input.changedAt],
      );
      return (await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId))!;
    });
  }

  async claimDueSchedule(input: {
    tenantId: string; projectId: string; now: string; leaseToken: string; leaseUntil: string;
  }): Promise<ClaimedWorkflowSchedule | undefined> {
    const scope = {
      tenantId: text(input.tenantId, "tenantId"), projectId: text(input.projectId, "projectId"),
      now: timestamp(input.now, "now"), leaseToken: text(input.leaseToken, "leaseToken"),
      leaseUntil: timestamp(input.leaseUntil, "leaseUntil"),
    };
    if (Date.parse(scope.leaseUntil) <= Date.parse(scope.now)) invalid("leaseUntil must be after now");
    return this.sql.transaction(async (tx) => {
      const selected = await tx.query(
        `SELECT tenant_id, project_id, schedule_id FROM workflow_schedule
         WHERE tenant_id = $1 AND project_id = $2 AND status = 'active'
           AND next_run_at <= $3 AND (lease_until IS NULL OR lease_until <= $3)
         ORDER BY next_run_at ASC, schedule_id ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [scope.tenantId, scope.projectId, scope.now],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      const claimed = await tx.query(
        `UPDATE workflow_schedule SET lease_token = $4, lease_until = $5
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3
         RETURNING tenant_id, project_id, schedule_id, graph_id, name, cadence, policy,
                   status, next_run_at, last_triggered_at, last_run_id, created_by,
                   created_at, updated_by, updated_at, paused_by, paused_at,
                   lease_token, lease_until`,
        [scope.tenantId, scope.projectId, text(row.schedule_id, "schedule_id"), scope.leaseToken, scope.leaseUntil],
      );
      const claimedRow = claimed.rows[0];
      if (claimedRow === undefined) throw new WorkflowScheduleStoreError("stale_lease", "Workflow schedule could not be claimed");
      return {
        ...scheduleFromRow(claimedRow),
        leaseToken: text(claimedRow.lease_token, "workflow_schedule.lease_token"),
        leaseUntil: timestamp(claimedRow.lease_until, "workflow_schedule.lease_until"),
      };
    });
  }

  async completeTrigger(raw: CompleteWorkflowScheduleTriggerInput): Promise<{ schedule: WorkflowSchedule; trigger: WorkflowScheduleTrigger }> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"), projectId: text(raw.projectId, "projectId"),
      scheduleId: text(raw.scheduleId, "scheduleId"), leaseToken: text(raw.leaseToken, "leaseToken"),
      triggerId: text(raw.triggerId, "triggerId"), scheduledFor: timestamp(raw.scheduledFor, "scheduledFor"),
      triggeredAt: timestamp(raw.triggeredAt, "triggeredAt"), nextRunAt: timestamp(raw.nextRunAt, "nextRunAt"),
      actorId: text(raw.actorId, "actorId"), result: raw.result,
    };
    if (Date.parse(input.triggeredAt) < Date.parse(input.scheduledFor)) invalid("triggeredAt must not precede scheduledFor");
    if (Date.parse(input.nextRunAt) <= Date.parse(input.triggeredAt)) invalid("nextRunAt must be after triggeredAt");
    const result = input.result.status === "run_created"
      ? { status: "run_created" as const, graphVersion: integer(input.result.graphVersion, "graphVersion", 1), runId: text(input.result.runId, "runId") }
      : { status: "failed" as const, errorCode: text(input.result.errorCode, "errorCode", 80), ...(input.result.graphVersion === undefined ? {} : { graphVersion: integer(input.result.graphVersion, "graphVersion", 1) }) };
    return this.sql.transaction(async (tx) => {
      const schedule = await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId, true);
      if (schedule === undefined) throw new WorkflowScheduleStoreError("missing_record", "Workflow schedule was not found");
      const lease = await tx.query(
        `SELECT lease_token FROM workflow_schedule
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId],
      );
      if (schedule.status !== "active" || lease.rows[0]?.lease_token !== input.leaseToken || schedule.nextRunAt !== input.scheduledFor) {
        throw new WorkflowScheduleStoreError("stale_lease", "Workflow schedule lease or occurrence changed");
      }
      const inserted = await tx.query(
        `INSERT INTO workflow_schedule_trigger
           (tenant_id, project_id, schedule_id, trigger_id, scheduled_for,
            triggered_at, status, graph_version, run_id, error_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT DO NOTHING RETURNING trigger_id`,
        [input.tenantId, input.projectId, input.scheduleId, input.triggerId,
          input.scheduledFor, input.triggeredAt, result.status,
          result.graphVersion ?? null, result.status === "run_created" ? result.runId : null,
          result.status === "failed" ? result.errorCode : null],
      );
      if (inserted.rows[0] === undefined) throw new WorkflowScheduleStoreError("conflicting_record", "Workflow schedule occurrence already exists");
      await tx.query(
        `UPDATE workflow_schedule
         SET next_run_at = $4, last_triggered_at = $5,
             last_run_id = COALESCE($6, last_run_id), updated_by = $7, updated_at = $5,
             lease_token = NULL, lease_until = NULL
         WHERE tenant_id = $1 AND project_id = $2 AND schedule_id = $3`,
        [input.tenantId, input.projectId, input.scheduleId, input.nextRunAt,
          input.triggeredAt, result.status === "run_created" ? result.runId : null, input.actorId],
      );
      const updated = await getSchedule(tx, input.tenantId, input.projectId, input.scheduleId);
      const storedTrigger = await tx.query(
        `${TRIGGER_SELECT} WHERE tenant_id = $1 AND project_id = $2 AND trigger_id = $3`,
        [input.tenantId, input.projectId, input.triggerId],
      );
      if (updated === undefined || storedTrigger.rows[0] === undefined) throw new WorkflowScheduleStoreError("missing_record", "Completed workflow schedule occurrence was not found");
      return { schedule: updated, trigger: triggerFromRow(storedTrigger.rows[0]) };
    });
  }
}
