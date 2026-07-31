import {
  canonicalWorkflowValue,
  createWorkflowRunEvent,
  hashWorkflowValue,
  initialWorkflowRunSnapshot,
  projectWorkflowRunEvent,
  reconstructWorkflowRunSnapshot,
  validateWorkflowGraphDocument,
  validateWorkflowRun,
  validateWorkflowRunEvent,
  type AppendWorkflowRunEventInput,
  type CreateWorkflowRunInput,
  type WorkflowGraphDocument,
  type WorkflowRun,
  type WorkflowRunEvent,
  type WorkflowRunSnapshot,
  type WorkflowRunStore,
} from "@societas/workflow-graph";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type WorkflowRunStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record";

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

const RUN_SELECT = `
  SELECT wr.project_id, wr.run_id, wr.graph_id, wr.graph_version,
         wr.document AS run_document, wr.snapshot, wr.status, wr.high_water_sequence,
         wr.created_by AS run_created_by, wr.created_at AS run_created_at,
         wr.started_at, wr.cancel_requested_at, wr.finished_at,
         gr.document AS graph_document, gr.content_hash AS graph_content_hash,
         gr.created_by AS graph_created_by, gr.created_at AS graph_created_at,
         we.sequence AS event_sequence, we.event_id AS run_event_id,
         we.event AS run_event, we.event_hash AS run_event_hash,
         we.observed_at AS run_event_observed_at
  FROM workflow_run wr
  JOIN workflow_graph_revision gr
    ON gr.project_id = wr.project_id
   AND gr.graph_id = wr.graph_id
   AND gr.version = wr.graph_version
  LEFT JOIN workflow_run_event we
    ON we.project_id = wr.project_id AND we.run_id = wr.run_id`;

async function loadStoredRun(
  client: SqlExecutor,
  projectId: string,
  runId: string,
  lock: boolean,
): Promise<StoredWorkflowRun | undefined> {
  const result = await client.query(
    `${RUN_SELECT}
     WHERE wr.project_id = $1 AND wr.run_id = $2
     ORDER BY we.sequence ASC${lock ? " FOR UPDATE OF wr" : ""}`,
    [projectId, runId],
  );
  const row = result.rows[0];
  if (row === undefined) return undefined;
  const run = decodeRun(row);
  const graph = decodeGraph(row);
  const events = result.rows
    .filter((eventRow) => eventRow["event_sequence"] !== null)
    .map((eventRow) => decodeEvent(eventRow, runId));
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

export class PostgresWorkflowRunStore implements WorkflowRunStore {
  constructor(private readonly client: SqlClient) {}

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
        const durable = await loadStoredRun(tx, input.run.projectId, replayRow["run_id"] as string, false);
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
      return structuredClone(snapshot);
    });
  }

  async getRunSnapshot(projectId: string, runId: string): Promise<WorkflowRunSnapshot | undefined> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    return structuredClone((await loadStoredRun(this.client, projectId, runId, false))?.snapshot);
  }

  async listRunEvents(projectId: string, runId: string): Promise<WorkflowRunEvent[]> {
    requiredString(projectId, "projectId");
    requiredString(runId, "runId");
    return structuredClone((await loadStoredRun(this.client, projectId, runId, false))?.events ?? []);
  }

  async appendEvent(rawInput: AppendWorkflowRunEventInput): Promise<WorkflowRunSnapshot> {
    const input = validateAppendInput(rawInput);
    return this.client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [hashWorkflowValue([input.projectId, input.runId])],
      );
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
        snapshot = projectWorkflowRunEvent(stored.snapshot, event, stored.graph);
      } catch (error) {
        throw new WorkflowRunStoreError(
          "conflicting_record",
          `workflow event cannot be applied: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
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
      return structuredClone(snapshot);
    });
  }
}
