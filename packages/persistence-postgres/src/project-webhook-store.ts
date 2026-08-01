import { createHash } from "node:crypto";

import type { OutboxEvent } from "@societas/persistence-ports";

import { listProjectOutboxEventsAfter } from "./outbox-operations.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export const PROJECT_WEBHOOK_EVENT_TYPES = [
  "workflow.run.created.v1",
  "workflow.run.started.v1",
  "workflow.run.cancel_requested.v1",
  "workflow.run.succeeded.v1",
  "workflow.run.failed.v1",
  "workflow.run.cancelled.v1",
  "workflow.block.started.v1",
  "workflow.block.succeeded.v1",
  "workflow.block.failed.v1",
  "agent.task.queued.v1",
  "agent.attempt.completed.v1",
  "agent.attempt.terminal.v1",
  "board.transaction.accepted.v1",
] as const;

export type ProjectWebhookEventType = (typeof PROJECT_WEBHOOK_EVENT_TYPES)[number];
export type ProjectWebhookSubscriptionStatus = "active" | "disabled";
export type ProjectWebhookDeliveryStatus = "pending" | "retrying" | "delivered" | "failed";

export interface ProjectWebhookSubscription {
  tenantId: string;
  projectId: string;
  subscriptionId: string;
  name: string;
  endpointUrl: string;
  eventTypes: ProjectWebhookEventType[];
  status: ProjectWebhookSubscriptionStatus;
  cursorSequence: number;
  createdBy: string;
  createdAt: string;
  disabledBy?: string;
  disabledAt?: string;
}

export interface ProjectWebhookDelivery {
  tenantId: string;
  projectId: string;
  subscriptionId: string;
  deliveryId: string;
  eventId: string;
  eventSequence: number;
  eventType: ProjectWebhookEventType;
  endpointUrl: string;
  payload: Record<string, unknown>;
  status: ProjectWebhookDeliveryStatus;
  attemptCount: number;
  nextAttemptAt: string;
  createdAt: string;
  lastAttemptAt?: string;
  deliveredAt?: string;
  lastStatusCode?: number;
  lastErrorCode?: string;
}

export interface ClaimedProjectWebhookDelivery extends ProjectWebhookDelivery {
  attemptNumber: number;
  leaseToken: string;
  leaseUntil: string;
}

export interface CreateProjectWebhookSubscriptionInput {
  tenantId: string;
  projectId: string;
  subscriptionId: string;
  name: string;
  endpointUrl: string;
  eventTypes: ProjectWebhookEventType[];
  actorId: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface DisableProjectWebhookSubscriptionInput {
  tenantId: string;
  projectId: string;
  subscriptionId: string;
  disabledBy: string;
  disabledAt: string;
}

export interface RecordProjectWebhookDeliveryAttemptInput {
  tenantId: string;
  projectId: string;
  deliveryId: string;
  leaseToken: string;
  attemptNumber: number;
  attemptedAt: string;
  signedAt: number;
  outcome: "delivered" | "retrying" | "failed";
  nextAttemptAt?: string;
  statusCode?: number;
  errorCode?: string;
}

export type ProjectWebhookStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "missing_creator"
  | "quota_exceeded"
  | "stale_status"
  | "stale_lease";

export class ProjectWebhookStoreError extends Error {
  constructor(
    readonly code: ProjectWebhookStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProjectWebhookStoreError";
  }
}

function invalid(message: string): never {
  throw new ProjectWebhookStoreError("invalid_record", message);
}

function text(value: unknown, path: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    return invalid(`${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function integer(value: unknown, path: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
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

function endpoint(value: unknown): string {
  const raw = text(value, "endpointUrl", 2_048);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return invalid("endpointUrl must be an absolute HTTP or HTTPS URL");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    || parsed.username !== ""
    || parsed.password !== ""
    || parsed.hash !== ""
  ) return invalid("endpointUrl must be HTTP(S) without credentials or fragment");
  return parsed.toString();
}

function eventType(value: unknown): ProjectWebhookEventType {
  const parsed = text(value, "eventType", 120) as ProjectWebhookEventType;
  if (!PROJECT_WEBHOOK_EVENT_TYPES.includes(parsed)) return invalid("eventType is not supported");
  return parsed;
}

function eventTypes(value: unknown): ProjectWebhookEventType[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    return invalid("eventTypes must contain 1 through 32 entries");
  }
  const parsed = [...new Set(value.map(eventType))].sort();
  if (parsed.length !== value.length) return invalid("eventTypes must not contain duplicates");
  return parsed;
}

function jsonObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid(`${path} must be a JSON object`);
  }
  return structuredClone(value as Record<string, unknown>);
}

function subscriptionFromRow(row: SqlRow): ProjectWebhookSubscription {
  const status = text(row.status, "project_webhook_subscription.status", 16);
  if (status !== "active" && status !== "disabled") invalid("stored webhook status is invalid");
  const disabledBy = row.disabled_by === null || row.disabled_by === undefined
    ? undefined
    : text(row.disabled_by, "project_webhook_subscription.disabled_by");
  const disabledAt = optionalTimestamp(row.disabled_at, "project_webhook_subscription.disabled_at");
  if ((status === "active" && (disabledBy !== undefined || disabledAt !== undefined))
    || (status === "disabled" && (disabledBy === undefined || disabledAt === undefined))) {
    invalid("stored webhook disable state is incoherent");
  }
  return {
    tenantId: text(row.tenant_id, "project_webhook_subscription.tenant_id"),
    projectId: text(row.project_id, "project_webhook_subscription.project_id"),
    subscriptionId: text(row.subscription_id, "project_webhook_subscription.subscription_id"),
    name: text(row.name, "project_webhook_subscription.name", 80),
    endpointUrl: endpoint(row.endpoint_url),
    eventTypes: eventTypes(row.event_types),
    status,
    cursorSequence: integer(row.cursor_sequence, "project_webhook_subscription.cursor_sequence"),
    createdBy: text(row.created_by, "project_webhook_subscription.created_by"),
    createdAt: timestamp(row.created_at, "project_webhook_subscription.created_at"),
    ...(disabledBy === undefined || disabledAt === undefined ? {} : { disabledBy, disabledAt }),
  };
}

function deliveryFromRow(row: SqlRow): ProjectWebhookDelivery {
  const status = text(row.status, "project_webhook_delivery.status", 16);
  if (status !== "pending" && status !== "retrying" && status !== "delivered" && status !== "failed") {
    invalid("stored webhook delivery status is invalid");
  }
  const lastAttemptAt = optionalTimestamp(row.last_attempt_at, "project_webhook_delivery.last_attempt_at");
  const deliveredAt = optionalTimestamp(row.delivered_at, "project_webhook_delivery.delivered_at");
  const lastStatusCode = row.last_status_code === undefined || row.last_status_code === null
    ? undefined
    : integer(row.last_status_code, "project_webhook_delivery.last_status_code", 100, 599);
  const lastErrorCode = row.last_error_code === undefined || row.last_error_code === null
    ? undefined
    : text(row.last_error_code, "project_webhook_delivery.last_error_code", 80);
  return {
    tenantId: text(row.tenant_id, "project_webhook_delivery.tenant_id"),
    projectId: text(row.project_id, "project_webhook_delivery.project_id"),
    subscriptionId: text(row.subscription_id, "project_webhook_delivery.subscription_id"),
    deliveryId: text(row.delivery_id, "project_webhook_delivery.delivery_id"),
    eventId: text(row.event_id, "project_webhook_delivery.event_id"),
    eventSequence: integer(row.event_sequence, "project_webhook_delivery.event_sequence", 1),
    eventType: eventType(row.event_type),
    endpointUrl: endpoint(row.endpoint_url),
    payload: jsonObject(row.payload, "project_webhook_delivery.payload"),
    status,
    attemptCount: integer(row.attempt_count, "project_webhook_delivery.attempt_count", 0, 8),
    nextAttemptAt: timestamp(row.next_attempt_at, "project_webhook_delivery.next_attempt_at"),
    createdAt: timestamp(row.created_at, "project_webhook_delivery.created_at"),
    ...(lastAttemptAt === undefined ? {} : { lastAttemptAt }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
    ...(lastStatusCode === undefined ? {} : { lastStatusCode }),
    ...(lastErrorCode === undefined ? {} : { lastErrorCode }),
  };
}

const SUBSCRIPTION_SELECT = `
  SELECT tenant_id, project_id, subscription_id, name, endpoint_url, event_types,
         status, cursor_sequence, created_by, created_at, disabled_by, disabled_at
  FROM project_webhook_subscription`;

const DELIVERY_SELECT = `
  SELECT tenant_id, project_id, subscription_id, delivery_id, event_id,
         event_sequence, event_type, endpoint_url, payload, status, attempt_count,
         next_attempt_at, last_attempt_at, delivered_at, last_status_code,
         last_error_code, created_at
  FROM project_webhook_delivery`;

function requestHash(input: Pick<CreateProjectWebhookSubscriptionInput, "name" | "endpointUrl" | "eventTypes">): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({
    name: input.name,
    endpointUrl: input.endpointUrl,
    eventTypes: [...input.eventTypes].sort(),
  })).digest("hex")}`;
}

function normalizedWebhookEventType(raw: string): ProjectWebhookEventType | undefined {
  const value = raw === "board.transaction.accepted" ? "board.transaction.accepted.v1" : raw;
  return PROJECT_WEBHOOK_EVENT_TYPES.includes(value as ProjectWebhookEventType)
    ? value as ProjectWebhookEventType
    : undefined;
}

function webhookPayload(event: OutboxEvent, type: ProjectWebhookEventType): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: event.eventId,
    type,
    createdAt: event.createdAt,
    tenantId: event.tenantId,
    projectId: event.projectId,
    ...(event.boardId === undefined ? {} : { boardId: event.boardId }),
    actorId: event.actorId,
    correlationId: event.correlationId,
    causationId: event.causationId,
    data: structuredClone(event.payload),
  };
}

async function getSubscription(
  sql: SqlExecutor,
  tenantId: string,
  projectId: string,
  subscriptionId: string,
  lock = false,
): Promise<ProjectWebhookSubscription | undefined> {
  const result = await sql.query(
    `${SUBSCRIPTION_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND subscription_id = $3${lock ? " FOR UPDATE" : ""}`,
    [tenantId, projectId, subscriptionId],
  );
  return result.rows[0] === undefined ? undefined : subscriptionFromRow(result.rows[0]);
}

export class PostgresProjectWebhookStore {
  constructor(private readonly sql: SqlClient) {}

  async listSubscriptions(tenantId: string, projectId: string): Promise<ProjectWebhookSubscription[]> {
    const scope = { tenantId: text(tenantId, "tenantId"), projectId: text(projectId, "projectId") };
    const result = await this.sql.query(
      `${SUBSCRIPTION_SELECT}
       WHERE tenant_id = $1 AND project_id = $2
       ORDER BY (status = 'active') DESC, created_at DESC, subscription_id ASC
       LIMIT 100`,
      [scope.tenantId, scope.projectId],
    );
    return result.rows.map(subscriptionFromRow);
  }

  async createSubscription(raw: CreateProjectWebhookSubscriptionInput): Promise<{ created: boolean; subscription: ProjectWebhookSubscription }> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"),
      projectId: text(raw.projectId, "projectId"),
      subscriptionId: text(raw.subscriptionId, "subscriptionId"),
      name: text(raw.name, "name", 80),
      endpointUrl: endpoint(raw.endpointUrl),
      eventTypes: eventTypes(raw.eventTypes),
      actorId: text(raw.actorId, "actorId"),
      idempotencyKey: text(raw.idempotencyKey, "idempotencyKey"),
      createdAt: timestamp(raw.createdAt, "createdAt"),
    };
    const hash = requestHash(input);
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `project_webhook_create:${JSON.stringify([input.tenantId, input.projectId, input.actorId, input.idempotencyKey])}`,
      ]);
      const replay = await tx.query(
        `SELECT request_hash, subscription_id FROM project_webhook_create_idempotency
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 AND idempotency_key = $4`,
        [input.tenantId, input.projectId, input.actorId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow.request_hash !== hash) {
          throw new ProjectWebhookStoreError("conflicting_record", "Webhook idempotency key was reused with a different request");
        }
        const subscription = await getSubscription(tx, input.tenantId, input.projectId, text(replayRow.subscription_id, "subscription_id"));
        if (subscription === undefined) throw new ProjectWebhookStoreError("missing_record", "Webhook idempotency record points to missing state");
        return { created: false, subscription };
      }
      const creator = await tx.query(
        `SELECT 1 FROM project_membership
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
        [input.tenantId, input.projectId, input.actorId],
      );
      if (creator.rows[0] === undefined) throw new ProjectWebhookStoreError("missing_creator", "Webhook creator is not a current Project member");
      const counts = await tx.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active
         FROM project_webhook_subscription
         WHERE tenant_id = $1 AND project_id = $2`,
        [input.tenantId, input.projectId],
      );
      if (Number(counts.rows[0]?.total) >= 100) {
        throw new ProjectWebhookStoreError("quota_exceeded", "Project already has 100 retained webhook subscriptions");
      }
      if (Number(counts.rows[0]?.active) >= 25) {
        throw new ProjectWebhookStoreError("quota_exceeded", "Project already has 25 active webhook subscriptions");
      }
      const sequence = await tx.query("SELECT last_sequence FROM outbox_sequence_state WHERE singleton = TRUE");
      const cursorSequence = integer(sequence.rows[0]?.last_sequence, "outbox_sequence_state.last_sequence");
      const inserted = await tx.query(
        `INSERT INTO project_webhook_subscription
           (tenant_id, project_id, subscription_id, name, endpoint_url, event_types,
            status, cursor_sequence, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9)
         ON CONFLICT DO NOTHING RETURNING subscription_id`,
        [input.tenantId, input.projectId, input.subscriptionId, input.name, input.endpointUrl,
          input.eventTypes, cursorSequence, input.actorId, input.createdAt],
      );
      if (inserted.rows[0] === undefined) throw new ProjectWebhookStoreError("conflicting_record", "Webhook subscription id already exists");
      await tx.query(
        `INSERT INTO project_webhook_create_idempotency
           (tenant_id, project_id, actor_id, idempotency_key, request_hash, subscription_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.tenantId, input.projectId, input.actorId, input.idempotencyKey, hash, input.subscriptionId, input.createdAt],
      );
      const subscription = await getSubscription(tx, input.tenantId, input.projectId, input.subscriptionId);
      if (subscription === undefined) throw new ProjectWebhookStoreError("missing_record", "Created webhook subscription was not found");
      return { created: true, subscription };
    });
  }

  async disableSubscription(raw: DisableProjectWebhookSubscriptionInput): Promise<ProjectWebhookSubscription> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"),
      projectId: text(raw.projectId, "projectId"),
      subscriptionId: text(raw.subscriptionId, "subscriptionId"),
      disabledBy: text(raw.disabledBy, "disabledBy"),
      disabledAt: timestamp(raw.disabledAt, "disabledAt"),
    };
    return this.sql.transaction(async (tx) => {
      const current = await getSubscription(tx, input.tenantId, input.projectId, input.subscriptionId, true);
      if (current === undefined) throw new ProjectWebhookStoreError("missing_record", "Webhook subscription was not found");
      if (current.status === "disabled") return current;
      await tx.query(
        `UPDATE project_webhook_subscription
         SET status = 'disabled', disabled_by = $4, disabled_at = $5
         WHERE tenant_id = $1 AND project_id = $2 AND subscription_id = $3 AND status = 'active'`,
        [input.tenantId, input.projectId, input.subscriptionId, input.disabledBy, input.disabledAt],
      );
      const disabled = await getSubscription(tx, input.tenantId, input.projectId, input.subscriptionId);
      if (disabled === undefined || disabled.status !== "disabled") throw new ProjectWebhookStoreError("stale_status", "Webhook subscription status changed");
      return disabled;
    });
  }

  async listDeliveries(tenantId: string, projectId: string, subscriptionId?: string): Promise<ProjectWebhookDelivery[]> {
    const scope = { tenantId: text(tenantId, "tenantId"), projectId: text(projectId, "projectId") };
    const target = subscriptionId === undefined ? undefined : text(subscriptionId, "subscriptionId");
    const result = await this.sql.query(
      `${DELIVERY_SELECT}
       WHERE tenant_id = $1 AND project_id = $2${target === undefined ? "" : " AND subscription_id = $3"}
       ORDER BY created_at DESC, delivery_id ASC LIMIT 100`,
      target === undefined ? [scope.tenantId, scope.projectId] : [scope.tenantId, scope.projectId, target],
    );
    return result.rows.map(deliveryFromRow);
  }

  async enqueueProjectEvents(
    tenantId: string,
    projectId: string,
    now: string,
    newId: () => string,
  ): Promise<number> {
    const scope = {
      tenantId: text(tenantId, "tenantId"),
      projectId: text(projectId, "projectId"),
      now: timestamp(now, "now"),
    };
    return this.sql.transaction(async (tx) => {
      const subscriptions = await tx.query(
        `${SUBSCRIPTION_SELECT}
         WHERE tenant_id = $1 AND project_id = $2 AND status = 'active'
         ORDER BY created_at ASC, subscription_id ASC FOR UPDATE`,
        [scope.tenantId, scope.projectId],
      );
      let enqueued = 0;
      for (const row of subscriptions.rows) {
        const subscription = subscriptionFromRow(row);
        const events = await listProjectOutboxEventsAfter(tx, scope.projectId, subscription.cursorSequence, 100);
        for (const event of events) {
          const type = normalizedWebhookEventType(event.eventType);
          if (type === undefined || !subscription.eventTypes.includes(type)) continue;
          const inserted = await tx.query(
            `INSERT INTO project_webhook_delivery
               (tenant_id, project_id, subscription_id, delivery_id, event_id,
                event_sequence, event_type, endpoint_url, payload, status,
                next_attempt_at, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$10)
             ON CONFLICT (tenant_id, project_id, subscription_id, event_id) DO NOTHING
             RETURNING delivery_id`,
            [scope.tenantId, scope.projectId, subscription.subscriptionId, text(newId(), "deliveryId"),
              event.eventId, event.sequence, type, subscription.endpointUrl, webhookPayload(event, type), scope.now],
          );
          if (inserted.rows[0] !== undefined) enqueued += 1;
        }
        const cursor = events.at(-1)?.sequence;
        if (cursor !== undefined) {
          await tx.query(
            `UPDATE project_webhook_subscription SET cursor_sequence = $4
             WHERE tenant_id = $1 AND project_id = $2 AND subscription_id = $3`,
            [scope.tenantId, scope.projectId, subscription.subscriptionId, cursor],
          );
        }
      }
      return enqueued;
    });
  }

  async claimDueDelivery(input: {
    tenantId: string;
    projectId: string;
    now: string;
    leaseToken: string;
    leaseUntil: string;
  }): Promise<ClaimedProjectWebhookDelivery | undefined> {
    const scope = {
      tenantId: text(input.tenantId, "tenantId"),
      projectId: text(input.projectId, "projectId"),
      now: timestamp(input.now, "now"),
      leaseToken: text(input.leaseToken, "leaseToken"),
      leaseUntil: timestamp(input.leaseUntil, "leaseUntil"),
    };
    if (Date.parse(scope.leaseUntil) <= Date.parse(scope.now)) invalid("leaseUntil must be after now");
    return this.sql.transaction(async (tx) => {
      const selected = await tx.query(
        `SELECT delivery.tenant_id, delivery.project_id, delivery.delivery_id
         FROM project_webhook_delivery delivery
         JOIN project_webhook_subscription subscription
           ON subscription.tenant_id = delivery.tenant_id
          AND subscription.project_id = delivery.project_id
          AND subscription.subscription_id = delivery.subscription_id
         WHERE delivery.tenant_id = $1 AND delivery.project_id = $2
           AND subscription.status = 'active'
           AND delivery.status IN ('pending', 'retrying')
           AND delivery.attempt_count < 8
           AND delivery.next_attempt_at <= $3
           AND (delivery.lease_until IS NULL OR delivery.lease_until <= $3)
         ORDER BY delivery.next_attempt_at ASC, delivery.event_sequence ASC, delivery.delivery_id ASC
         LIMIT 1 FOR UPDATE OF delivery SKIP LOCKED`,
        [scope.tenantId, scope.projectId, scope.now],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      const claimed = await tx.query(
        `UPDATE project_webhook_delivery
         SET attempt_count = attempt_count + 1, lease_token = $4, lease_until = $5
         WHERE tenant_id = $1 AND project_id = $2 AND delivery_id = $3
         RETURNING tenant_id, project_id, subscription_id, delivery_id, event_id,
                   event_sequence, event_type, endpoint_url, payload, status, attempt_count,
                   next_attempt_at, last_attempt_at, delivered_at, last_status_code,
                   last_error_code, created_at, lease_token, lease_until`,
        [scope.tenantId, scope.projectId, text(row.delivery_id, "delivery_id"), scope.leaseToken, scope.leaseUntil],
      );
      const claimedRow = claimed.rows[0];
      if (claimedRow === undefined) throw new ProjectWebhookStoreError("stale_lease", "Webhook delivery could not be claimed");
      const delivery = deliveryFromRow(claimedRow);
      return {
        ...delivery,
        attemptNumber: delivery.attemptCount,
        leaseToken: text(claimedRow.lease_token, "project_webhook_delivery.lease_token"),
        leaseUntil: timestamp(claimedRow.lease_until, "project_webhook_delivery.lease_until"),
      };
    });
  }

  async recordDeliveryAttempt(raw: RecordProjectWebhookDeliveryAttemptInput): Promise<ProjectWebhookDelivery> {
    const input = {
      tenantId: text(raw.tenantId, "tenantId"),
      projectId: text(raw.projectId, "projectId"),
      deliveryId: text(raw.deliveryId, "deliveryId"),
      leaseToken: text(raw.leaseToken, "leaseToken"),
      attemptNumber: integer(raw.attemptNumber, "attemptNumber", 1, 8),
      attemptedAt: timestamp(raw.attemptedAt, "attemptedAt"),
      signedAt: integer(raw.signedAt, "signedAt"),
      outcome: raw.outcome,
      ...(raw.nextAttemptAt === undefined ? {} : { nextAttemptAt: timestamp(raw.nextAttemptAt, "nextAttemptAt") }),
      ...(raw.statusCode === undefined ? {} : { statusCode: integer(raw.statusCode, "statusCode", 100, 599) }),
      ...(raw.errorCode === undefined ? {} : { errorCode: text(raw.errorCode, "errorCode", 80) }),
    };
    if (input.outcome !== "delivered" && input.outcome !== "retrying" && input.outcome !== "failed") {
      invalid("outcome is invalid");
    }
    if (input.outcome === "retrying" && input.nextAttemptAt === undefined) invalid("retrying outcome requires nextAttemptAt");
    return this.sql.transaction(async (tx) => {
      const locked = await tx.query(
        `${DELIVERY_SELECT}
         WHERE tenant_id = $1 AND project_id = $2 AND delivery_id = $3
         FOR UPDATE`,
        [input.tenantId, input.projectId, input.deliveryId],
      );
      const currentRow = locked.rows[0];
      if (currentRow === undefined) throw new ProjectWebhookStoreError("missing_record", "Webhook delivery was not found");
      const lease = await tx.query(
        `SELECT lease_token, attempt_count FROM project_webhook_delivery
         WHERE tenant_id = $1 AND project_id = $2 AND delivery_id = $3`,
        [input.tenantId, input.projectId, input.deliveryId],
      );
      const leaseRow = lease.rows[0];
      if (leaseRow?.lease_token !== input.leaseToken || integer(leaseRow?.attempt_count, "attempt_count", 1, 8) !== input.attemptNumber) {
        throw new ProjectWebhookStoreError("stale_lease", "Webhook delivery lease changed");
      }
      await tx.query(
        `INSERT INTO project_webhook_delivery_attempt
           (tenant_id, project_id, delivery_id, attempt_number, attempted_at,
            signed_at, outcome, status_code, error_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [input.tenantId, input.projectId, input.deliveryId, input.attemptNumber,
          input.attemptedAt, input.signedAt, input.outcome, input.statusCode ?? null, input.errorCode ?? null],
      );
      await tx.query(
        `UPDATE project_webhook_delivery
         SET status = $4,
             next_attempt_at = $5,
             last_attempt_at = $6,
             delivered_at = $7,
             last_status_code = $8,
             last_error_code = $9,
             lease_token = NULL,
             lease_until = NULL
         WHERE tenant_id = $1 AND project_id = $2 AND delivery_id = $3`,
        [input.tenantId, input.projectId, input.deliveryId, input.outcome,
          input.nextAttemptAt ?? input.attemptedAt, input.attemptedAt,
          input.outcome === "delivered" ? input.attemptedAt : null,
          input.statusCode ?? null, input.errorCode ?? null],
      );
      const updated = await tx.query(
        `${DELIVERY_SELECT} WHERE tenant_id = $1 AND project_id = $2 AND delivery_id = $3`,
        [input.tenantId, input.projectId, input.deliveryId],
      );
      if (updated.rows[0] === undefined) throw new ProjectWebhookStoreError("missing_record", "Updated webhook delivery was not found");
      return deliveryFromRow(updated.rows[0]);
    });
  }
}
