import { createHash } from "node:crypto";

import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type CanvasCommentStatus = "open" | "resolved";

export type CanvasCommentAnchor =
  | { kind: "element"; elementId: string; localPoint?: { x: number; y: number } }
  | { kind: "coordinate"; x: number; y: number };

export interface CanvasCommentAuthor {
  actorId: string;
  displayName: string;
}

export interface CanvasCommentMessage {
  messageId: string;
  author: CanvasCommentAuthor;
  body: string;
  createdAt: string;
}

export interface CanvasCommentThread {
  tenantId: string;
  projectId: string;
  boardId?: string;
  threadId: string;
  anchor: CanvasCommentAnchor;
  status: CanvasCommentStatus;
  orphaned: boolean;
  createdBy: CanvasCommentAuthor;
  createdAt: string;
  updatedAt: string;
  resolvedBy?: CanvasCommentAuthor;
  resolvedAt?: string;
  messages: CanvasCommentMessage[];
}

export interface CreateCanvasCommentThreadInput {
  tenantId: string;
  projectId: string;
  boardId?: string;
  threadId: string;
  messageId: string;
  eventId: string;
  actor: CanvasCommentAuthor;
  anchor: CanvasCommentAnchor;
  body: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface ReplyCanvasCommentInput {
  tenantId: string;
  projectId: string;
  boardId?: string;
  threadId: string;
  messageId: string;
  eventId: string;
  actor: CanvasCommentAuthor;
  body: string;
  expectedStatus: "open";
  idempotencyKey: string;
  createdAt: string;
}

export interface ChangeCanvasCommentStatusInput {
  tenantId: string;
  projectId: string;
  boardId?: string;
  threadId: string;
  eventId: string;
  actor: CanvasCommentAuthor;
  expectedStatus: CanvasCommentStatus;
  status: CanvasCommentStatus;
  idempotencyKey: string;
  changedAt: string;
}

export interface MarkOrphanedCanvasCommentsInput {
  tenantId: string;
  projectId: string;
  boardId?: string;
  liveElementIds: readonly string[];
  actor: CanvasCommentAuthor;
  occurredAt: string;
  newEventId(): string;
}

export interface CanvasCommentMutationResult {
  thread: CanvasCommentThread;
  replayed: boolean;
}

export type CanvasCommentStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "stale_status"
  | "orphaned_thread";

export class CanvasCommentStoreError extends Error {
  constructor(
    readonly code: CanvasCommentStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CanvasCommentStoreError";
  }
}

function boundedText(value: unknown, path: string, maximum = 320): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new TypeError(`${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function bodyText(value: unknown): string {
  return boundedText(value, "body", 4_000);
}

function boardScope(value: unknown): { boardId?: string } {
  return value === undefined ? {} : { boardId: boundedText(value, "boardId", 240) };
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new TypeError(`${path} must be an ISO timestamp`);
}

function finiteCoordinate(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < -1_000_000 || value > 1_000_000) {
    throw new TypeError(`${path} must be a finite canvas coordinate`);
  }
  return value;
}

function author(value: unknown, path: string): CanvasCommentAuthor {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  const record = value as Record<string, unknown>;
  if (Reflect.ownKeys(record).some((key) => key !== "actorId" && key !== "displayName")) {
    throw new TypeError(`${path} must be closed`);
  }
  return {
    actorId: boundedText(record["actorId"], `${path}.actorId`, 240),
    displayName: boundedText(record["displayName"], `${path}.displayName`),
  };
}

function anchor(value: unknown, path: string): CanvasCommentAnchor {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  const record = value as Record<string, unknown>;
  if (record["kind"] === "coordinate") {
    if (Reflect.ownKeys(record).some((key) => key !== "kind" && key !== "x" && key !== "y")) throw new TypeError(`${path} must be closed`);
    return {
      kind: "coordinate",
      x: finiteCoordinate(record["x"], `${path}.x`),
      y: finiteCoordinate(record["y"], `${path}.y`),
    };
  }
  if (record["kind"] !== "element") throw new TypeError(`${path}.kind is invalid`);
  if (Reflect.ownKeys(record).some((key) => key !== "kind" && key !== "elementId" && key !== "localPoint")) throw new TypeError(`${path} must be closed`);
  const localPoint = record["localPoint"];
  if (localPoint === undefined) {
    return { kind: "element", elementId: boundedText(record["elementId"], `${path}.elementId`, 240) };
  }
  if (typeof localPoint !== "object" || localPoint === null || Array.isArray(localPoint)) throw new TypeError(`${path}.localPoint must be an object`);
  const point = localPoint as Record<string, unknown>;
  if (Reflect.ownKeys(point).some((key) => key !== "x" && key !== "y")) throw new TypeError(`${path}.localPoint must be closed`);
  return {
    kind: "element",
    elementId: boundedText(record["elementId"], `${path}.elementId`, 240),
    localPoint: {
      x: finiteCoordinate(point["x"], `${path}.localPoint.x`),
      y: finiteCoordinate(point["y"], `${path}.localPoint.y`),
    },
  };
}

function status(value: unknown, path: string): CanvasCommentStatus {
  if (value !== "open" && value !== "resolved") throw new TypeError(`${path} is invalid`);
  return value;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
}

function closedInput(raw: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CanvasCommentStoreError("invalid_record", `${label} must be an object`);
  }
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new CanvasCommentStoreError("invalid_record", `${label} must be closed`);
  }
  return value;
}

function validated<T>(decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    if (error instanceof CanvasCommentStoreError) throw error;
    throw new CanvasCommentStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
}

function validateCreate(raw: CreateCanvasCommentThreadInput): CreateCanvasCommentThreadInput {
  const value = closedInput(raw, ["tenantId", "projectId", "boardId", "threadId", "messageId", "eventId", "actor", "anchor", "body", "idempotencyKey", "createdAt"], "Create comment input");
  return validated(() => ({
    ...boardScope(value["boardId"]),
    tenantId: boundedText(value["tenantId"], "tenantId", 240),
    projectId: boundedText(value["projectId"], "projectId", 240),
    threadId: boundedText(value["threadId"], "threadId", 240),
    messageId: boundedText(value["messageId"], "messageId", 240),
    eventId: boundedText(value["eventId"], "eventId", 240),
    actor: author(value["actor"], "actor"),
    anchor: anchor(value["anchor"], "anchor"),
    body: bodyText(value["body"]),
    idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
    createdAt: timestamp(value["createdAt"], "createdAt"),
  }));
}

function validateReply(raw: ReplyCanvasCommentInput): ReplyCanvasCommentInput {
  const value = closedInput(raw, ["tenantId", "projectId", "boardId", "threadId", "messageId", "eventId", "actor", "body", "expectedStatus", "idempotencyKey", "createdAt"], "Reply comment input");
  return validated(() => {
    if (value["expectedStatus"] !== "open") throw new TypeError("expectedStatus must be open");
    return {
      ...boardScope(value["boardId"]),
      tenantId: boundedText(value["tenantId"], "tenantId", 240),
      projectId: boundedText(value["projectId"], "projectId", 240),
      threadId: boundedText(value["threadId"], "threadId", 240),
      messageId: boundedText(value["messageId"], "messageId", 240),
      eventId: boundedText(value["eventId"], "eventId", 240),
      actor: author(value["actor"], "actor"),
      body: bodyText(value["body"]),
      expectedStatus: "open",
      idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
      createdAt: timestamp(value["createdAt"], "createdAt"),
    };
  });
}

function validateStatusChange(raw: ChangeCanvasCommentStatusInput): ChangeCanvasCommentStatusInput {
  const value = closedInput(raw, ["tenantId", "projectId", "boardId", "threadId", "eventId", "actor", "expectedStatus", "status", "idempotencyKey", "changedAt"], "Comment status input");
  return validated(() => {
    const expectedStatus = status(value["expectedStatus"], "expectedStatus");
    const nextStatus = status(value["status"], "status");
    if (expectedStatus === nextStatus) throw new TypeError("status must change");
    return {
      ...boardScope(value["boardId"]),
      tenantId: boundedText(value["tenantId"], "tenantId", 240),
      projectId: boundedText(value["projectId"], "projectId", 240),
      threadId: boundedText(value["threadId"], "threadId", 240),
      eventId: boundedText(value["eventId"], "eventId", 240),
      actor: author(value["actor"], "actor"),
      expectedStatus,
      status: nextStatus,
      idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
      changedAt: timestamp(value["changedAt"], "changedAt"),
    };
  });
}

function messageFromRow(row: SqlRow): CanvasCommentMessage {
  return {
    messageId: boundedText(row.message_id, "comment_message.message_id", 240),
    author: {
      actorId: boundedText(row.author_actor_id, "comment_message.author_actor_id", 240),
      displayName: boundedText(row.author_display_name, "comment_message.author_display_name"),
    },
    body: bodyText(row.body),
    createdAt: timestamp(row.created_at, "comment_message.created_at"),
  };
}

function threadFromRow(row: SqlRow, messages: CanvasCommentMessage[]): CanvasCommentThread {
  const anchorKind = row.anchor_kind;
  const decodedAnchor: CanvasCommentAnchor = anchorKind === "coordinate"
    ? { kind: "coordinate", x: finiteCoordinate(row.anchor_x, "comment_thread.anchor_x"), y: finiteCoordinate(row.anchor_y, "comment_thread.anchor_y") }
    : anchorKind === "element"
      ? {
          kind: "element",
          elementId: boundedText(row.anchor_element_id, "comment_thread.anchor_element_id", 240),
          ...(row.anchor_local_x === null || row.anchor_local_x === undefined
            ? {}
            : { localPoint: { x: finiteCoordinate(row.anchor_local_x, "comment_thread.anchor_local_x"), y: finiteCoordinate(row.anchor_local_y, "comment_thread.anchor_local_y") } }),
        }
      : (() => { throw new TypeError("comment_thread.anchor_kind is invalid"); })();
  const decodedStatus = status(row.status, "comment_thread.status");
  const orphaned = row.orphaned;
  if (typeof orphaned !== "boolean") throw new TypeError("comment_thread.orphaned must be boolean");
  const resolvedAt = row.resolved_at === null || row.resolved_at === undefined ? undefined : timestamp(row.resolved_at, "comment_thread.resolved_at");
  const resolvedBy = row.resolved_by === null || row.resolved_by === undefined
    ? undefined
    : {
        actorId: boundedText(row.resolved_by, "comment_thread.resolved_by", 240),
        displayName: boundedText(row.resolved_by_display_name, "comment_thread.resolved_by_display_name"),
      };
  if ((decodedStatus === "resolved") !== (resolvedAt !== undefined && resolvedBy !== undefined)) throw new TypeError("comment_thread resolution is incoherent");
  return {
    tenantId: boundedText(row.tenant_id, "comment_thread.tenant_id", 240),
    projectId: boundedText(row.project_id, "comment_thread.project_id", 240),
    ...boardScope(row.board_id ?? undefined),
    threadId: boundedText(row.thread_id, "comment_thread.thread_id", 240),
    anchor: decodedAnchor,
    status: decodedStatus,
    orphaned,
    createdBy: {
      actorId: boundedText(row.created_by, "comment_thread.created_by", 240),
      displayName: boundedText(row.created_by_display_name, "comment_thread.created_by_display_name"),
    },
    createdAt: timestamp(row.created_at, "comment_thread.created_at"),
    updatedAt: timestamp(row.updated_at, "comment_thread.updated_at"),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    messages,
  };
}

function messageFromValue(value: unknown, path: string): CanvasCommentMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} is invalid`);
  const record = value as Record<string, unknown>;
  if (Reflect.ownKeys(record).some((key) => !["messageId", "author", "body", "createdAt"].includes(String(key)))) throw new TypeError(`${path} is not closed`);
  return {
    messageId: boundedText(record["messageId"], `${path}.messageId`, 240),
    author: author(record["author"], `${path}.author`),
    body: bodyText(record["body"]),
    createdAt: timestamp(record["createdAt"], `${path}.createdAt`),
  };
}

function threadFromValue(value: unknown): CanvasCommentThread {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("comment result is invalid");
  const record = value as Record<string, unknown>;
  const allowed = ["tenantId", "projectId", "boardId", "threadId", "anchor", "status", "orphaned", "createdBy", "createdAt", "updatedAt", "resolvedBy", "resolvedAt", "messages"];
  if (Reflect.ownKeys(record).some((key) => !allowed.includes(String(key)))) throw new TypeError("comment result is not closed");
  if (!Array.isArray(record["messages"])) throw new TypeError("comment result.messages is invalid");
  const decodedStatus = status(record["status"], "comment result.status");
  if (typeof record["orphaned"] !== "boolean") throw new TypeError("comment result.orphaned is invalid");
  const resolvedBy = record["resolvedBy"] === undefined ? undefined : author(record["resolvedBy"], "comment result.resolvedBy");
  const resolvedAt = record["resolvedAt"] === undefined ? undefined : timestamp(record["resolvedAt"], "comment result.resolvedAt");
  if ((decodedStatus === "resolved") !== (resolvedBy !== undefined && resolvedAt !== undefined)) throw new TypeError("comment result resolution is incoherent");
  return {
    tenantId: boundedText(record["tenantId"], "comment result.tenantId", 240),
    projectId: boundedText(record["projectId"], "comment result.projectId", 240),
    ...boardScope(record["boardId"]),
    threadId: boundedText(record["threadId"], "comment result.threadId", 240),
    anchor: anchor(record["anchor"], "comment result.anchor"),
    status: decodedStatus,
    orphaned: record["orphaned"],
    createdBy: author(record["createdBy"], "comment result.createdBy"),
    createdAt: timestamp(record["createdAt"], "comment result.createdAt"),
    updatedAt: timestamp(record["updatedAt"], "comment result.updatedAt"),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    messages: record["messages"].map((item, index) => messageFromValue(item, `comment result.messages[${index}]`)),
  };
}

const THREAD_SELECT = `
  SELECT tenant_id, project_id, board_id, thread_id, anchor_kind, anchor_element_id,
         anchor_x, anchor_y, anchor_local_x, anchor_local_y, status, orphaned,
         created_by, created_by_display_name, created_at, updated_at,
         resolved_by, resolved_by_display_name, resolved_at
  FROM canvas_comment_thread`;

const MESSAGE_SELECT = `
  SELECT tenant_id, project_id, thread_id, message_id, author_actor_id,
         author_display_name, body, created_at
  FROM canvas_comment_message`;

async function messagesForThreads(sql: SqlExecutor, tenantId: string, projectId: string, threadIds: readonly string[], boardId?: string): Promise<Map<string, CanvasCommentMessage[]>> {
  const byThread = new Map<string, CanvasCommentMessage[]>();
  for (const threadId of threadIds) byThread.set(threadId, []);
  if (threadIds.length === 0) return byThread;
  const result = await sql.query(
    `${MESSAGE_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND thread_id = ANY($3::text[])
       AND EXISTS (SELECT 1 FROM canvas_comment_thread t
         WHERE t.tenant_id = canvas_comment_message.tenant_id AND t.project_id = canvas_comment_message.project_id
           AND t.thread_id = canvas_comment_message.thread_id AND t.board_id IS NOT DISTINCT FROM $4::text)
     ORDER BY created_at ASC, message_id ASC`,
    [tenantId, projectId, [...threadIds], boardId ?? null],
  );
  for (const row of result.rows) {
    const threadId = boundedText(row.thread_id, "comment_message.thread_id", 240);
    byThread.get(threadId)?.push(messageFromRow(row));
  }
  return byThread;
}

async function getThread(sql: SqlExecutor, tenantId: string, projectId: string, threadId: string, boardId?: string, lock = false): Promise<CanvasCommentThread | undefined> {
  const result = await sql.query(
    `${THREAD_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $4::text${lock ? " FOR UPDATE" : ""}`,
    [tenantId, projectId, threadId, boardId ?? null],
  );
  if (result.rows[0] === undefined) return undefined;
  const messages = await messagesForThreads(sql, tenantId, projectId, [threadId], boardId);
  return threadFromRow(result.rows[0], messages.get(threadId) ?? []);
}

async function replay(sql: SqlExecutor, input: { tenantId: string; projectId: string; boardId?: string; actorId: string; idempotencyKey: string; operation: string; requestHash: string }): Promise<CanvasCommentThread | undefined> {
  const result = await sql.query(
    `SELECT operation, request_hash, result
     FROM canvas_comment_write_idempotency
     WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 AND idempotency_key = $4
       AND board_id IS NOT DISTINCT FROM $5::text`,
    [input.tenantId, input.projectId, input.actorId, input.idempotencyKey, input.boardId ?? null],
  );
  const row = result.rows[0];
  if (row === undefined) return undefined;
  if (row.operation !== input.operation || row.request_hash !== input.requestHash) {
    throw new CanvasCommentStoreError("conflicting_record", "Comment idempotency key was reused");
  }
  const thread = threadFromValue(row.result);
  if (thread.tenantId !== input.tenantId || thread.projectId !== input.projectId || thread.boardId !== input.boardId) {
    throw new CanvasCommentStoreError("conflicting_record", "Comment idempotency scope does not match");
  }
  return thread;
}

async function saveReplay(sql: SqlExecutor, input: { tenantId: string; projectId: string; boardId?: string; actorId: string; idempotencyKey: string; operation: string; requestHash: string; result: CanvasCommentThread; createdAt: string }): Promise<void> {
  await sql.query(
    `INSERT INTO canvas_comment_write_idempotency
       (tenant_id, project_id, actor_id, idempotency_key, operation, request_hash, result, created_at, board_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [input.tenantId, input.projectId, input.actorId, input.idempotencyKey, input.operation, input.requestHash, JSON.stringify(input.result), input.createdAt, input.boardId ?? null],
  );
}

async function saveActivity(sql: SqlExecutor, input: { tenantId: string; projectId: string; eventId: string; threadId: string; actor: CanvasCommentAuthor; eventType: string; occurredAt: string; detail: Record<string, unknown> }): Promise<void> {
  await sql.query(
    `INSERT INTO canvas_comment_activity
       (tenant_id, project_id, event_id, thread_id, actor_id, actor_display_name, event_type, occurred_at, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [input.tenantId, input.projectId, input.eventId, input.threadId, input.actor.actorId, input.actor.displayName, input.eventType, input.occurredAt, JSON.stringify(input.detail)],
  );
}

export class PostgresCanvasCommentStore {
  constructor(private readonly sql: SqlClient) {}

  async listThreads(tenantId: string, projectId: string, boardId?: string): Promise<CanvasCommentThread[]> {
    const decodedTenantId = boundedText(tenantId, "tenantId", 240);
    const decodedProjectId = boundedText(projectId, "projectId", 240);
    const scope = boardScope(boardId);
    const result = await this.sql.query(
      `${THREAD_SELECT}
       WHERE tenant_id = $1 AND project_id = $2 AND board_id IS NOT DISTINCT FROM $3::text
       ORDER BY CASE status WHEN 'open' THEN 1 ELSE 2 END, updated_at DESC, thread_id ASC`,
      [decodedTenantId, decodedProjectId, scope.boardId ?? null],
    );
    const threadIds = result.rows.map((row) => boundedText(row.thread_id, "comment_thread.thread_id", 240));
    const messages = await messagesForThreads(this.sql, decodedTenantId, decodedProjectId, threadIds, scope.boardId);
    return result.rows.map((row, index) => threadFromRow(row, messages.get(threadIds[index]!) ?? []));
  }

  async createThread(raw: CreateCanvasCommentThreadInput): Promise<CanvasCommentMutationResult> {
    const input = validateCreate(raw);
    const requestHash = digest({ anchor: input.anchor, body: input.body });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-comment-write:${input.tenantId}:${input.projectId}:${input.boardId ?? ""}:${input.actor.actorId}:${input.idempotencyKey}`]);
      const prior = await replay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "create_thread", requestHash });
      if (prior !== undefined) return { thread: prior, replayed: true };
      const localPoint = input.anchor.kind === "element" ? input.anchor.localPoint : undefined;
      await tx.query(
        `INSERT INTO canvas_comment_thread
           (tenant_id, project_id, thread_id, anchor_kind, anchor_element_id, anchor_x, anchor_y,
            anchor_local_x, anchor_local_y, status, orphaned, created_by, created_by_display_name,
            created_at, updated_at, resolved_by, resolved_by_display_name, resolved_at, board_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', FALSE, $10, $11, $12, $12, NULL, NULL, NULL, $13)`,
        [input.tenantId, input.projectId, input.threadId, input.anchor.kind,
          input.anchor.kind === "element" ? input.anchor.elementId : null,
          input.anchor.kind === "coordinate" ? input.anchor.x : null,
          input.anchor.kind === "coordinate" ? input.anchor.y : null,
          localPoint?.x ?? null, localPoint?.y ?? null,
          input.actor.actorId, input.actor.displayName, input.createdAt, input.boardId ?? null],
      );
      await tx.query(
        `INSERT INTO canvas_comment_message
           (tenant_id, project_id, thread_id, message_id, author_actor_id, author_display_name, body, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [input.tenantId, input.projectId, input.threadId, input.messageId, input.actor.actorId, input.actor.displayName, input.body, input.createdAt],
      );
      await saveActivity(tx, { tenantId: input.tenantId, projectId: input.projectId, eventId: input.eventId, threadId: input.threadId, actor: input.actor, eventType: "thread_created", occurredAt: input.createdAt, detail: { anchor: input.anchor, messageId: input.messageId } });
      const created = await getThread(tx, input.tenantId, input.projectId, input.threadId, input.boardId);
      if (created === undefined) throw new TypeError("Created comment thread is missing");
      await saveReplay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "create_thread", requestHash, result: created, createdAt: input.createdAt });
      return { thread: created, replayed: false };
    });
  }

  async reply(raw: ReplyCanvasCommentInput): Promise<CanvasCommentMutationResult> {
    const input = validateReply(raw);
    const requestHash = digest({ threadId: input.threadId, body: input.body, expectedStatus: input.expectedStatus });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-comment-write:${input.tenantId}:${input.projectId}:${input.boardId ?? ""}:${input.actor.actorId}:${input.idempotencyKey}`]);
      const prior = await replay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "reply", requestHash });
      if (prior !== undefined) return { thread: prior, replayed: true };
      const current = await getThread(tx, input.tenantId, input.projectId, input.threadId, input.boardId, true);
      if (current === undefined) throw new CanvasCommentStoreError("missing_record", "Comment thread was not found");
      if (current.status !== input.expectedStatus) throw new CanvasCommentStoreError("stale_status", "Comment thread status changed", { expectedStatus: input.expectedStatus, actualStatus: current.status });
      await tx.query(
        `INSERT INTO canvas_comment_message
           (tenant_id, project_id, thread_id, message_id, author_actor_id, author_display_name, body, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [input.tenantId, input.projectId, input.threadId, input.messageId, input.actor.actorId, input.actor.displayName, input.body, input.createdAt],
      );
      await tx.query(
        `UPDATE canvas_comment_thread SET updated_at = GREATEST(updated_at, $4)
         WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $5::text`,
        [input.tenantId, input.projectId, input.threadId, input.createdAt, input.boardId ?? null],
      );
      await saveActivity(tx, { tenantId: input.tenantId, projectId: input.projectId, eventId: input.eventId, threadId: input.threadId, actor: input.actor, eventType: "reply_created", occurredAt: input.createdAt, detail: { messageId: input.messageId } });
      const replied = await getThread(tx, input.tenantId, input.projectId, input.threadId, input.boardId);
      if (replied === undefined) throw new TypeError("Replied comment thread is missing");
      await saveReplay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "reply", requestHash, result: replied, createdAt: input.createdAt });
      return { thread: replied, replayed: false };
    });
  }

  async changeStatus(raw: ChangeCanvasCommentStatusInput): Promise<CanvasCommentMutationResult> {
    const input = validateStatusChange(raw);
    const requestHash = digest({ threadId: input.threadId, expectedStatus: input.expectedStatus, status: input.status });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-comment-write:${input.tenantId}:${input.projectId}:${input.boardId ?? ""}:${input.actor.actorId}:${input.idempotencyKey}`]);
      const prior = await replay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "change_status", requestHash });
      if (prior !== undefined) return { thread: prior, replayed: true };
      const current = await getThread(tx, input.tenantId, input.projectId, input.threadId, input.boardId, true);
      if (current === undefined) throw new CanvasCommentStoreError("missing_record", "Comment thread was not found");
      if (current.status !== input.expectedStatus) throw new CanvasCommentStoreError("stale_status", "Comment thread status changed", { expectedStatus: input.expectedStatus, actualStatus: current.status });
      if (current.orphaned && input.status === "open") throw new CanvasCommentStoreError("orphaned_thread", "An orphaned comment thread cannot be reopened");
      if (input.status === "resolved") {
        await tx.query(
          `UPDATE canvas_comment_thread
           SET status = 'resolved', updated_at = GREATEST(updated_at, $4), resolved_by = $5,
               resolved_by_display_name = $6, resolved_at = $4
           WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $7::text`,
          [input.tenantId, input.projectId, input.threadId, input.changedAt, input.actor.actorId, input.actor.displayName, input.boardId ?? null],
        );
      } else {
        await tx.query(
          `UPDATE canvas_comment_thread
           SET status = 'open', updated_at = GREATEST(updated_at, $4), resolved_by = NULL,
               resolved_by_display_name = NULL, resolved_at = NULL
           WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $5::text`,
          [input.tenantId, input.projectId, input.threadId, input.changedAt, input.boardId ?? null],
        );
      }
      await saveActivity(tx, { tenantId: input.tenantId, projectId: input.projectId, eventId: input.eventId, threadId: input.threadId, actor: input.actor, eventType: input.status === "resolved" ? "thread_resolved" : "thread_reopened", occurredAt: input.changedAt, detail: { expectedStatus: input.expectedStatus, status: input.status } });
      const changed = await getThread(tx, input.tenantId, input.projectId, input.threadId, input.boardId);
      if (changed === undefined) throw new TypeError("Changed comment thread is missing");
      await saveReplay(tx, { ...boardScope(input.boardId), tenantId: input.tenantId, projectId: input.projectId, actorId: input.actor.actorId, idempotencyKey: input.idempotencyKey, operation: "change_status", requestHash, result: changed, createdAt: input.changedAt });
      return { thread: changed, replayed: false };
    });
  }

  async markMissingElementAnchorsOrphaned(raw: MarkOrphanedCanvasCommentsInput): Promise<number> {
    const value = closedInput(raw, ["tenantId", "projectId", "boardId", "liveElementIds", "actor", "occurredAt", "newEventId"], "Orphan reconciliation input");
    const input = validated(() => {
      if (!Array.isArray(value["liveElementIds"])) throw new TypeError("liveElementIds must be an array");
      if (typeof value["newEventId"] !== "function") throw new TypeError("newEventId must be a function");
      return {
        ...boardScope(value["boardId"]),
        tenantId: boundedText(value["tenantId"], "tenantId", 240),
        projectId: boundedText(value["projectId"], "projectId", 240),
        liveElementIds: value["liveElementIds"].map((item, index) => boundedText(item, `liveElementIds[${index}]`, 240)),
        actor: author(value["actor"], "actor"),
        occurredAt: timestamp(value["occurredAt"], "occurredAt"),
        newEventId: value["newEventId"] as () => string,
      };
    });
    const live = new Set(input.liveElementIds);
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-comment-orphans:${input.tenantId}:${input.projectId}:${input.boardId ?? ""}`]);
      const result = await tx.query(
        `${THREAD_SELECT}
         WHERE tenant_id = $1 AND project_id = $2 AND board_id IS NOT DISTINCT FROM $3::text AND anchor_kind = 'element' AND orphaned = FALSE
         FOR UPDATE`,
        [input.tenantId, input.projectId, input.boardId ?? null],
      );
      const missing = result.rows.filter((row) => !live.has(boundedText(row.anchor_element_id, "comment_thread.anchor_element_id", 240)));
      for (const row of missing) {
        const threadId = boundedText(row.thread_id, "comment_thread.thread_id", 240);
        const elementId = boundedText(row.anchor_element_id, "comment_thread.anchor_element_id", 240);
        const currentStatus = status(row.status, "comment_thread.status");
        if (currentStatus === "open") {
          await tx.query(
            `UPDATE canvas_comment_thread
             SET status = 'resolved', orphaned = TRUE, updated_at = GREATEST(updated_at, $4),
                 resolved_by = $5, resolved_by_display_name = $6, resolved_at = $4
             WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $7::text`,
            [input.tenantId, input.projectId, threadId, input.occurredAt, input.actor.actorId, input.actor.displayName, input.boardId ?? null],
          );
        } else {
          await tx.query(
            `UPDATE canvas_comment_thread
             SET orphaned = TRUE, updated_at = GREATEST(updated_at, $4)
             WHERE tenant_id = $1 AND project_id = $2 AND thread_id = $3 AND board_id IS NOT DISTINCT FROM $5::text`,
            [input.tenantId, input.projectId, threadId, input.occurredAt, input.boardId ?? null],
          );
        }
        await saveActivity(tx, { tenantId: input.tenantId, projectId: input.projectId, eventId: boundedText(input.newEventId(), "eventId", 240), threadId, actor: input.actor, eventType: "thread_orphaned", occurredAt: input.occurredAt, detail: { elementId, previousStatus: currentStatus } });
      }
      return missing.length;
    });
  }
}
