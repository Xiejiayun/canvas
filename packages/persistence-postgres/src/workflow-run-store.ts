import {
  canonicalWorkflowValue,
  createWorkflowRunEvent,
  hashWorkflowValue,
  initialWorkflowRunSnapshot,
  prepareWorkflowGraphIndex,
  projectWorkflowRunEventInternal,
  reconstructWorkflowRunSnapshot,
  validateWorkflowGraphDocument,
  validateWorkflowRun,
  validateWorkflowRunEvent,
  type AppendWorkflowRunEventInput,
  type AppendClaimedWorkflowRunEventInput,
  type ClaimedWorkflowRun,
  type ClaimWorkflowRunInput,
  type CreateWorkflowRunInput,
  type HeartbeatWorkflowRunInput,
  type ReleaseWorkflowRunInput,
  type WorkflowGraphDocument,
  type WorkflowRun,
  type WorkflowRunEvent,
  type WorkflowRunExecutionLease,
  type WorkflowRunExecutionStore,
  type WorkflowRunSnapshot,
} from "@societas/workflow-graph";
import type { OutboxEventDraft } from "@societas/persistence-ports";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import { appendOutboxEvent } from "./outbox-operations.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type WorkflowRunStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "lease_fenced";

export class WorkflowRunStoreError extends Error {
  constructor(
    readonly code: WorkflowRunStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkflowRunStoreError";
  }
}

interface StoredWorkflowRun {
  run: WorkflowRun;
  graph: WorkflowGraphDocument;
  events: WorkflowRunEvent[];
  snapshot: WorkflowRunSnapshot;
}

export interface WorkflowRunOutboxContext {
  tenantId: string;
  boardId: string;
}

function workflowCreatedOutboxEvent(
  context: WorkflowRunOutboxContext,
  run: WorkflowRun,
): OutboxEventDraft {
  return {
    eventId: `workflow:${hashWorkflowValue([run.projectId, run.runId, "created"])}`,
    eventType: "workflow.run.created.v1",
    tenantId: context.tenantId,
    projectId: run.projectId,
    boardId: context.boardId,
    actorId: run.createdBy,
    correlationId: run.runId,
    causationId: run.runId,
    payload: {
      runId: run.runId,
      graphId: run.graphId,
      graphVersion: run.graphVersion,
      status: "queued",
    },
    createdAt: run.createdAt,
  };
}

function workflowEventType(event: WorkflowRunEvent): string {
  switch (event.type) {
    case "run_started": return "workflow.run.started.v1";
    case "run_cancel_requested": return "workflow.run.cancel_requested.v1";
    case "run_succeeded": return "workflow.run.succeeded.v1";
    case "run_failed": return "workflow.run.failed.v1";
    case "run_cancelled": return "workflow.run.cancelled.v1";
    case "block_started": return "workflow.block.started.v1";
    case "block_succeeded": return "workflow.block.succeeded.v1";
    case "block_failed": return "workflow.block.failed.v1";
  }
}

function workflowEventPayload(event: WorkflowRunEvent, snapshot: WorkflowRunSnapshot) {
  const base = { runId: event.runId, eventSequence: event.sequence, status: snapshot.status };
  if (event.type === "block_started" || event.type === "block_succeeded") {
    return { ...base, blockId: event.blockId, attemptNumber: event.attemptNumber };
  }
  if (event.type === "block_failed") {
    return {
      ...base,
      blockId: event.blockId,
      attemptNumber: event.attemptNumber,
      error: { code: event.error.code, retryable: event.error.retryable },
    };
  }
  if (event.type === "run_failed") return { ...base, reason: event.reason };
  return base;
}

function workflowOutboxEvent(
  context: WorkflowRunOutboxContext,
  run: WorkflowRun,
  event: WorkflowRunEvent,
  snapshot: WorkflowRunSnapshot,
): OutboxEventDraft {
  return {
    eventId: `workflow:${hashWorkflowValue([run.projectId, run.runId, event.eventId])}`,
    eventType: workflowEventType(event),
    tenantId: context.tenantId,
    projectId: run.projectId,
    boardId: context.boardId,
    actorId: event.type === "run_cancel_requested" ? event.requestedBy : run.createdBy,
    correlationId: run.runId,
    causationId: event.eventId,
    payload: workflowEventPayload(event, snapshot),
    createdAt: event.observedAt,
  };
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new WorkflowRunStoreError("invalid_record", `${path} must be a non-empty string`);
  }
  return value;
}

function iso(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  throw new PostgresCodecError(`${path} is not a valid timestamp`, path);
}

function optionalIso(value: unknown, path: string): string | undefined {
  return value === null || value === undefined ? undefined : iso(value, path);
}

function canonicalTimestamp(value: unknown, path: string): string {
  const timestamp = iso(value, path);
  if (timestamp !== value) {
    throw new WorkflowRunStoreError("invalid_record", `${path} must be a canonical UTC timestamp`);
  }
  return timestamp;
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new WorkflowRunStoreError("invalid_record", `${path} must be a positive safe integer`);
  }
  return value as number;
}

function validateLeaseWindow(now: unknown, leaseUntil: unknown): { now: string; leaseUntil: string } {
  const canonicalNow = canonicalTimestamp(now, "now");
  const canonicalUntil = canonicalTimestamp(leaseUntil, "leaseUntil");
  if (Date.parse(canonicalUntil) <= Date.parse(canonicalNow)) {
    throw new WorkflowRunStoreError("invalid_record", "leaseUntil must be after now");
  }
  return { now: canonicalNow, leaseUntil: canonicalUntil };
}

function leaseFromRow(row: SqlRow): WorkflowRunExecutionLease {
  return {
    leaseToken: requiredString(row["lease_token"], "workflow_run_execution_lease.lease_token"),
    leaseVersion: int8ToSafeNumber(
      row["lease_version"],
      "workflow_run_execution_lease.lease_version",
    ),
    owner: requiredString(row["owner"], "workflow_run_execution_lease.owner"),
    heartbeatAt: iso(row["heartbeat_at"], "workflow_run_execution_lease.heartbeat_at"),
    expiresAt: iso(row["expires_at"], "workflow_run_execution_lease.expires_at"),
  };
}

function validateCreateInput(raw: CreateWorkflowRunInput): CreateWorkflowRunInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run create input must be an object");
  }
  const allowed = new Set(["run", "idempotencyKey"]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run create input is not closed");
  }
  try {
    validateWorkflowRun(raw.run);
  } catch (error) {
    throw new WorkflowRunStoreError(
      "invalid_record",
      `workflow run is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  requiredString(raw.idempotencyKey, "idempotencyKey");
  return structuredClone(raw);
}

function validateAppendInput(raw: AppendWorkflowRunEventInput): AppendWorkflowRunEventInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "workflow event append input must be an object");
  }
  const allowed = new Set(["projectId", "runId", "event"]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "workflow event append input is not closed");
  }
  requiredString(raw.projectId, "projectId");
  requiredString(raw.runId, "runId");
  requiredString(raw.event?.eventId, "event.eventId");
  return structuredClone(raw);
}

function validateClaimInput(raw: ClaimWorkflowRunInput): ClaimWorkflowRunInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run claim input must be an object");
  }
  const allowed = new Set(["projectId", "owner", "leaseToken", "now", "leaseUntil"]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run claim input is not closed");
  }
  requiredString(raw.projectId, "projectId");
  requiredString(raw.owner, "owner");
  requiredString(raw.leaseToken, "leaseToken");
  validateLeaseWindow(raw.now, raw.leaseUntil);
  return structuredClone(raw);
}

function validateHeartbeatInput(raw: HeartbeatWorkflowRunInput): HeartbeatWorkflowRunInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run heartbeat input must be an object");
  }
  const allowed = new Set([
    "projectId", "runId", "leaseToken", "leaseVersion", "now", "leaseUntil",
  ]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run heartbeat input is not closed");
  }
  requiredString(raw.projectId, "projectId");
  requiredString(raw.runId, "runId");
  requiredString(raw.leaseToken, "leaseToken");
  positiveInteger(raw.leaseVersion, "leaseVersion");
  validateLeaseWindow(raw.now, raw.leaseUntil);
  return structuredClone(raw);
}

function validateClaimedAppendInput(
  raw: AppendClaimedWorkflowRunEventInput,
): AppendClaimedWorkflowRunEventInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "claimed workflow event input must be an object");
  }
  const allowed = new Set(["projectId", "runId", "event", "leaseToken", "leaseVersion"]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "claimed workflow event input is not closed");
  }
  validateAppendInput({ projectId: raw.projectId, runId: raw.runId, event: raw.event });
  requiredString(raw.leaseToken, "leaseToken");
  positiveInteger(raw.leaseVersion, "leaseVersion");
  return structuredClone(raw);
}

function validateReleaseInput(raw: ReleaseWorkflowRunInput): ReleaseWorkflowRunInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run release input must be an object");
  }
  const allowed = new Set(["projectId", "runId", "leaseToken", "leaseVersion"]);
  if (Reflect.ownKeys(raw).some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowRunStoreError("invalid_record", "workflow run release input is not closed");
  }
  requiredString(raw.projectId, "projectId");
  requiredString(raw.runId, "runId");
  requiredString(raw.leaseToken, "leaseToken");
  positiveInteger(raw.leaseVersion, "leaseVersion");
  return structuredClone(raw);
}

export async function assertActiveWorkflowRunLease(
  tx: SqlExecutor,
  input: ReleaseWorkflowRunInput,
): Promise<WorkflowRunExecutionLease> {
  const result = await tx.query(
    `SELECT lease_token, lease_version, owner, heartbeat_at, expires_at,
            released_at, expires_at > clock_timestamp() AS active
     FROM workflow_run_execution_lease
     WHERE project_id = $1 AND run_id = $2
     FOR UPDATE`,
    [input.projectId, input.runId],
  );
  const row = result.rows[0];
  if (
    row === undefined
    || row["lease_token"] !== input.leaseToken
    || int8ToSafeNumber(row["lease_version"], "workflow_run_execution_lease.lease_version")
      !== input.leaseVersion
    || row["released_at"] !== null
    || row["active"] !== true
  ) {
    throw new WorkflowRunStoreError("lease_fenced", "workflow run execution lease is stale");
  }
  return leaseFromRow(row);
}

function decodeGraph(row: SqlRow): WorkflowGraphDocument {
  const graph = structuredClone(row["graph_document"]);
  try {
    validateWorkflowGraphDocument(graph);
  } catch (error) {
    throw new PostgresCodecError(
      `stored workflow graph is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "workflow_graph_revision.document",
    );
  }
  const version = int8ToSafeNumber(row["graph_version"], "workflow_graph_revision.version");
  if (
    graph.projectId !== row["project_id"]
    || graph.graphId !== row["graph_id"]
    || graph.version !== version
    || graph.updatedBy !== row["graph_created_by"]
    || graph.updatedAt !== iso(row["graph_created_at"], "workflow_graph_revision.created_at")
    || hashWorkflowValue(graph) !== row["graph_content_hash"]
  ) {
    throw new PostgresCodecError(
      "stored workflow graph columns disagree with its document",
      "workflow_graph_revision.document",
    );
  }
  return graph;
}

function decodeRun(row: SqlRow): WorkflowRun {
  const run = structuredClone(row["run_document"]);
  try {
    validateWorkflowRun(run);
  } catch (error) {
    throw new PostgresCodecError(
      `stored workflow run is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "workflow_run.document",
    );
  }
  if (
    run.projectId !== row["project_id"]
    || run.runId !== row["run_id"]
    || run.graphId !== row["graph_id"]
    || run.graphVersion !== int8ToSafeNumber(row["graph_version"], "workflow_run.graph_version")
    || run.createdBy !== row["run_created_by"]
    || run.createdAt !== iso(row["run_created_at"], "workflow_run.created_at")
  ) {
    throw new PostgresCodecError(
      "stored workflow run columns disagree with its document",
      "workflow_run.document",
    );
  }
  return run;
}

function decodeEvent(row: SqlRow, runId: string): WorkflowRunEvent {
  const event = structuredClone(row["run_event"]);
  try {
    validateWorkflowRunEvent(event);
  } catch (error) {
    throw new PostgresCodecError(
      `stored workflow event is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "workflow_run_event.event",
    );
  }
  if (
    event.runId !== runId
    || event.sequence !== int8ToSafeNumber(row["event_sequence"], "workflow_run_event.sequence")
    || event.eventId !== row["run_event_id"]
    || event.eventHash !== row["run_event_hash"]
    || event.observedAt !== iso(row["run_event_observed_at"], "workflow_run_event.observed_at")
  ) {
    throw new PostgresCodecError(
      "stored workflow event columns disagree with its document",
      "workflow_run_event.event",
    );
  }
  return event;
}

const RUN_HEADER_SELECT = `
  SELECT wr.project_id, wr.run_id, wr.graph_id, wr.graph_version,
         wr.document AS run_document, wr.snapshot, wr.status, wr.high_water_sequence,
         wr.created_by AS run_created_by, wr.created_at AS run_created_at,
         wr.started_at, wr.cancel_requested_at, wr.finished_at,
         gr.document AS graph_document, gr.content_hash AS graph_content_hash,
         gr.created_by AS graph_created_by, gr.created_at AS graph_created_at
  FROM workflow_run wr
  JOIN workflow_graph_revision gr
    ON gr.project_id = wr.project_id
   AND gr.graph_id = wr.graph_id
   AND gr.version = wr.graph_version`;

function verifyStoredRun(
  row: SqlRow,
  run: WorkflowRun,
  graph: WorkflowGraphDocument,
  events: WorkflowRunEvent[],
): StoredWorkflowRun {
  let snapshot: WorkflowRunSnapshot;
  try {
    snapshot = reconstructWorkflowRunSnapshot(run, graph, events);
    if (
      canonicalWorkflowValue(snapshot) !== canonicalWorkflowValue(row["snapshot"])
      || snapshot.status !== row["status"]
      || snapshot.highWaterSequence !== int8ToSafeNumber(
        row["high_water_sequence"],
        "workflow_run.high_water_sequence",
      )
      || snapshot.startedAt !== optionalIso(row["started_at"], "workflow_run.started_at")
      || snapshot.cancelRequestedAt !== optionalIso(
        row["cancel_requested_at"],
        "workflow_run.cancel_requested_at",
      )
      || snapshot.finishedAt !== optionalIso(row["finished_at"], "workflow_run.finished_at")
    ) {
      throw new PostgresCodecError(
        "stored workflow run projection diverges from its event log",
        "workflow_run.snapshot",
      );
    }
  } catch (error) {
    if (error instanceof PostgresCodecError) throw error;
    throw new PostgresCodecError(
      `stored workflow run cannot be reconstructed: ${error instanceof Error ? error.message : String(error)}`,
      "workflow_run.snapshot",
    );
  }
  return { run, graph, events, snapshot };
}

async function loadStoredRun(
  client: SqlExecutor,
  projectId: string,
  runId: string,
  lock: boolean,
): Promise<StoredWorkflowRun | undefined> {
  const headerResult = await client.query(
    `${RUN_HEADER_SELECT}
     WHERE wr.project_id = $1 AND wr.run_id = $2${lock ? " FOR UPDATE OF wr" : ""}`,
    [projectId, runId],
  );
  const row = headerResult.rows[0];
  if (row === undefined) return undefined;
  const run = decodeRun(row);
  const graph = decodeGraph(row);
  const eventResult = await client.query(
    `SELECT sequence AS event_sequence, event_id AS run_event_id,
            event AS run_event, event_hash AS run_event_hash,
            observed_at AS run_event_observed_at
     FROM workflow_run_event
     WHERE project_id = $1 AND run_id = $2
     ORDER BY sequence ASC`,
    [projectId, runId],
  );
  const events = eventResult.rows.map((eventRow) => decodeEvent(eventRow, runId));
  return verifyStoredRun(row, run, graph, events);
}

export class PostgresWorkflowRunStore implements WorkflowRunExecutionStore {
  constructor(
    private readonly client: SqlClient,
    private readonly outboxContext?: WorkflowRunOutboxContext,
    private readonly authorizeBlockOutput?: (tx: SqlExecutor, run: WorkflowRun) => Promise<void>,
  ) {}

  async createRun(rawInput: CreateWorkflowRunInput): Promise<WorkflowRunSnapshot> {
    const input = validateCreateInput(rawInput);
    const requestHash = hashWorkflowValue(input.run);
    return this.client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [hashWorkflowValue([input.run.projectId, input.run.createdBy, input.idempotencyKey])],
      );
      const replay = await tx.query(
        `SELECT request_hash, run_id
         FROM workflow_run_start_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
        [input.run.projectId, input.run.createdBy, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow["request_hash"] !== requestHash) {
          throw new WorkflowRunStoreError(
            "conflicting_record",
            "workflow run idempotency key was reused with a different request",
          );
        }
        // The idempotency lock does not exclude workers appending to this run.
        const durable = await loadStoredRun(tx, input.run.projectId, replayRow["run_id"] as string, true);
        if (durable === undefined || canonicalWorkflowValue(durable.run) !== canonicalWorkflowValue(input.run)) {
          throw new PostgresCodecError(
            "workflow run idempotency record points to divergent state",
            "workflow_run_start_idempotency",
          );
        }
        return structuredClone(durable.snapshot);
      }

      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [hashWorkflowValue([input.run.projectId, input.run.runId])],
      );
      if (await loadStoredRun(tx, input.run.projectId, input.run.runId, true) !== undefined) {
        throw new WorkflowRunStoreError("conflicting_record", "workflow run already exists");
      }
      const graphResult = await tx.query(
        `SELECT project_id, graph_id, version AS graph_version, document AS graph_document,
                content_hash AS graph_content_hash, created_by AS graph_created_by,
                created_at AS graph_created_at
         FROM workflow_graph_revision
         WHERE project_id = $1 AND graph_id = $2 AND version = $3`,
        [input.run.projectId, input.run.graphId, input.run.graphVersion],
      );
      const graphRow = graphResult.rows[0];
      if (graphRow === undefined) {
        throw new WorkflowRunStoreError("missing_record", "pinned workflow graph revision does not exist");
      }
      const graph = decodeGraph(graphRow);
      const snapshot = initialWorkflowRunSnapshot(input.run, graph);
      await tx.query(
        `INSERT INTO workflow_run
         (project_id, run_id, graph_id, graph_version, document, snapshot, status,
          high_water_sequence, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          input.run.projectId,
          input.run.runId,
          input.run.graphId,
          input.run.graphVersion,
          input.run,
          snapshot,
          snapshot.status,
          snapshot.highWaterSequence,
          input.run.createdBy,
          input.run.createdAt,
        ],
      );
      await tx.query(
        `INSERT INTO workflow_run_start_idempotency
         (project_id, actor_id, idempotency_key, request_hash, run_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          input.run.projectId,
          input.run.createdBy,
          input.idempotencyKey,
          requestHash,
          input.run.runId,
          input.run.createdAt,
        ],
      );
      if (this.outboxContext !== undefined) {
        await appendOutboxEvent(tx, workflowCreatedOutboxEvent({ ...this.outboxContext, boardId: graph.boardId }, input.run));
      }
      return structuredClone(snapshot);
    });
  }

  async getRunSnapshot(projectId: string, runId: string): Promise<WorkflowRunSnapshot | undefined> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    return this.client.transaction(async (tx) => {
      // Header and events must describe one commit without blocking active workers.
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      return structuredClone((await loadStoredRun(tx, projectId, runId, false))?.snapshot);
    });
  }

  async listBranchRuns(projectId: string, baseRunId: string): Promise<WorkflowRunSnapshot[]> {
    requiredString(projectId, "projectId");
    requiredString(baseRunId, "baseRunId");
    return this.client.transaction(async (tx) => {
      // Keep all branch headers and their complete event logs on one read snapshot.
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const headerResult = await tx.query(
        `${RUN_HEADER_SELECT}
         WHERE wr.project_id = $1 AND wr.document->'branch'->>'baseRunId' = $2
         ORDER BY wr.created_at ASC, wr.run_id ASC`,
        [projectId, baseRunId],
      );
      if (headerResult.rows.length === 0) return [];
      const runIds = headerResult.rows.map((row) => requiredString(row["run_id"], "workflow_run.run_id"));
      const eventResult = await tx.query(
        `SELECT run_id, sequence AS event_sequence, event_id AS run_event_id,
                event AS run_event, event_hash AS run_event_hash,
                observed_at AS run_event_observed_at
         FROM workflow_run_event
         WHERE project_id = $1 AND run_id = ANY($2::text[])
         ORDER BY run_id ASC, sequence ASC`,
        [projectId, runIds],
      );
      const eventsByRunId = new Map<string, WorkflowRunEvent[]>();
      for (const eventRow of eventResult.rows) {
        const eventRunId = requiredString(eventRow["run_id"], "workflow_run_event.run_id");
        let list = eventsByRunId.get(eventRunId);
        if (list === undefined) {
          list = [];
          eventsByRunId.set(eventRunId, list);
        }
        list.push(decodeEvent(eventRow, eventRunId));
      }
      const branches: WorkflowRunSnapshot[] = [];
      for (const row of headerResult.rows) {
        const runId = requiredString(row["run_id"], "workflow_run.run_id");
        const run = decodeRun(row);
        const graph = decodeGraph(row);
        const stored = verifyStoredRun(row, run, graph, eventsByRunId.get(runId) ?? []);
        if (stored.run.branch?.baseRunId !== baseRunId) {
          throw new PostgresCodecError(
            "workflow branch index points to divergent lineage",
            "workflow_run.document.branch.baseRunId",
          );
        }
        branches.push(structuredClone(stored.snapshot));
      }
      return branches;
    });
  }

  async listRunEvents(projectId: string, runId: string, afterSequence = 0): Promise<WorkflowRunEvent[]> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      throw new WorkflowRunStoreError(
        "invalid_record",
        "afterSequence must be a non-negative safe integer",
      );
    }
    const result = await this.client.query(
      `SELECT sequence AS event_sequence, event_id AS run_event_id,
              event AS run_event, event_hash AS run_event_hash,
              observed_at AS run_event_observed_at
       FROM workflow_run_event
       WHERE project_id = $1 AND run_id = $2 AND sequence > $3
       ORDER BY sequence ASC`,
      [projectId, runId, afterSequence],
    );
    return result.rows.map((row) => decodeEvent(row, runId));
  }

  async claimRun(rawInput: ClaimWorkflowRunInput): Promise<ClaimedWorkflowRun | undefined> {
    const input = validateClaimInput(rawInput);
    const window = validateLeaseWindow(input.now, input.leaseUntil);
    return this.client.transaction(async (tx) => {
      const eligible = await tx.query(
        `SELECT wr.run_id
         FROM workflow_run wr
         LEFT JOIN workflow_run_execution_lease lease
           ON lease.project_id = wr.project_id AND lease.run_id = wr.run_id
         WHERE wr.project_id = $1
           AND wr.status IN ('queued','running')
           AND (
             lease.run_id IS NULL
             OR lease.released_at IS NOT NULL
             OR lease.expires_at <= CURRENT_TIMESTAMP
           )
         ORDER BY wr.created_at ASC, wr.run_id ASC
         FOR UPDATE OF wr SKIP LOCKED
         LIMIT 1`,
        [input.projectId],
      );
      const runId = eligible.rows[0]?.["run_id"];
      if (typeof runId !== "string") return undefined;
      const leaseResult = await tx.query(
        `INSERT INTO workflow_run_execution_lease
         (project_id, run_id, lease_version, lease_token, owner, heartbeat_at, expires_at, released_at)
         VALUES ($1,$2,1,$3,$4,$5,$6,NULL)
         ON CONFLICT (project_id, run_id) DO UPDATE SET
           lease_version = workflow_run_execution_lease.lease_version + 1,
           lease_token = EXCLUDED.lease_token,
           owner = EXCLUDED.owner,
           heartbeat_at = EXCLUDED.heartbeat_at,
           expires_at = EXCLUDED.expires_at,
           released_at = NULL
         RETURNING lease_token, lease_version, owner, heartbeat_at, expires_at`,
        [input.projectId, runId, input.leaseToken, input.owner, window.now, window.leaseUntil],
      );
      // The eligible-run query already holds this run's row lock until commit.
      const stored = await loadStoredRun(tx, input.projectId, runId, false);
      if (stored === undefined || leaseResult.rows[0] === undefined) {
        throw new PostgresCodecError(
          "claimed workflow run disappeared",
          "workflow_run_execution_lease",
        );
      }
      return {
        snapshot: structuredClone(stored.snapshot),
        lease: leaseFromRow(leaseResult.rows[0]),
      };
    });
  }

  async heartbeatRun(rawInput: HeartbeatWorkflowRunInput): Promise<WorkflowRunExecutionLease> {
    const input = validateHeartbeatInput(rawInput);
    const window = validateLeaseWindow(input.now, input.leaseUntil);
    return this.client.transaction(async (tx) => {
      const current = await assertActiveWorkflowRunLease(tx, input);
      if (Date.parse(window.now) < Date.parse(current.heartbeatAt)) {
        throw new WorkflowRunStoreError("invalid_record", "workflow heartbeat time moved backwards");
      }
      const updated = await tx.query(
        `UPDATE workflow_run_execution_lease
         SET heartbeat_at = $5, expires_at = $6
         WHERE project_id = $1 AND run_id = $2
           AND lease_token = $3 AND lease_version = $4
         RETURNING lease_token, lease_version, owner, heartbeat_at, expires_at`,
        [
          input.projectId,
          input.runId,
          input.leaseToken,
          input.leaseVersion,
          window.now,
          window.leaseUntil,
        ],
      );
      if (updated.rows[0] === undefined) {
        throw new WorkflowRunStoreError("lease_fenced", "workflow run execution lease changed");
      }
      return leaseFromRow(updated.rows[0]);
    });
  }

  async appendEvent(rawInput: AppendWorkflowRunEventInput): Promise<WorkflowRunSnapshot> {
    const input = validateAppendInput(rawInput);
    return this.#appendEvent(input);
  }

  async appendClaimedEvent(
    rawInput: AppendClaimedWorkflowRunEventInput,
  ): Promise<WorkflowRunSnapshot> {
    const input = validateClaimedAppendInput(rawInput);
    return this.#appendEvent(input, input);
  }

  async #appendEvent(
    input: AppendWorkflowRunEventInput,
    fence?: ReleaseWorkflowRunInput,
  ): Promise<WorkflowRunSnapshot> {
    return this.client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [hashWorkflowValue([input.projectId, input.runId])],
      );
      if (fence !== undefined) await assertActiveWorkflowRunLease(tx, fence);
      const stored = await loadStoredRun(tx, input.projectId, input.runId, true);
      if (stored === undefined) throw new WorkflowRunStoreError("missing_record", "workflow run does not exist");
      const replay = stored.events.find((event) => event.eventId === input.event.eventId);
      if (replay !== undefined) {
        const proposed = createWorkflowRunEvent(input.runId, replay.sequence, input.event);
        if (canonicalWorkflowValue(proposed) !== canonicalWorkflowValue(replay)) {
          throw new WorkflowRunStoreError(
            "conflicting_record",
            "workflow event id was reused with a different event",
          );
        }
        return structuredClone(stored.snapshot);
      }
      const event = createWorkflowRunEvent(
        input.runId,
        stored.snapshot.highWaterSequence + 1,
        input.event,
      );
      let snapshot: WorkflowRunSnapshot;
      try {
        const preparedGraph = prepareWorkflowGraphIndex(stored.graph);
        const blockIndexById = new Map<string, number>();
        for (let i = 0; i < stored.snapshot.blocks.length; i++) {
          blockIndexById.set(stored.snapshot.blocks[i]!.blockId, i);
        }
        snapshot = projectWorkflowRunEventInternal(stored.snapshot, event, stored.graph, {
          preparedGraph,
          blockIndexById,
          structuralShare: true,
        });
      } catch (error) {
        throw new WorkflowRunStoreError(
          "conflicting_record",
          `workflow event cannot be applied: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      // Keep revocable authority locked through the event, projection and outbox commit.
      // Failure/cancellation events remain writable so a revoked run can terminate.
      if (event.type === "block_succeeded") await this.authorizeBlockOutput?.(tx, stored.run);
      await tx.query(
        `INSERT INTO workflow_run_event
         (project_id, run_id, sequence, event_id, event, event_hash, observed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          input.projectId,
          input.runId,
          event.sequence,
          event.eventId,
          event,
          event.eventHash,
          event.observedAt,
        ],
      );
      await tx.query(
        `UPDATE workflow_run
         SET snapshot = $3, status = $4, high_water_sequence = $5,
             started_at = $6, cancel_requested_at = $7, finished_at = $8
         WHERE project_id = $1 AND run_id = $2`,
        [
          input.projectId,
          input.runId,
          snapshot,
          snapshot.status,
          snapshot.highWaterSequence,
          snapshot.startedAt ?? null,
          snapshot.cancelRequestedAt ?? null,
          snapshot.finishedAt ?? null,
        ],
      );
      if (this.outboxContext !== undefined) {
        await appendOutboxEvent(tx, workflowOutboxEvent({ ...this.outboxContext, boardId: stored.graph.boardId }, stored.run, event, snapshot));
      }
      return structuredClone(snapshot);
    });
  }

  async releaseRun(rawInput: ReleaseWorkflowRunInput): Promise<void> {
    const input = validateReleaseInput(rawInput);
    await this.client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [hashWorkflowValue([input.projectId, input.runId])],
      );
      await assertActiveWorkflowRunLease(tx, input);
      const released = await tx.query(
        `UPDATE workflow_run_execution_lease
         SET released_at = GREATEST(CURRENT_TIMESTAMP, heartbeat_at)
         WHERE project_id = $1 AND run_id = $2
           AND lease_token = $3 AND lease_version = $4
           AND released_at IS NULL`,
        [input.projectId, input.runId, input.leaseToken, input.leaseVersion],
      );
      if (released.rowCount !== 1) {
        throw new WorkflowRunStoreError("lease_fenced", "workflow run execution lease changed");
      }
    });
  }
}
