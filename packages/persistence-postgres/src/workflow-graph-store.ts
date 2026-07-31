import { createHash } from "node:crypto";

import {
  validateWorkflowGraphDocument,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type WorkflowGraphStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record";

export class WorkflowGraphStoreError extends Error {
  constructor(
    readonly code: WorkflowGraphStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkflowGraphStoreError";
  }
}

export interface SaveWorkflowGraphInput {
  document: WorkflowGraphDocument;
  expectedVersion: number;
  actorId: string;
  idempotencyKey: string;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new WorkflowGraphStoreError("invalid_record", `${path} must be a non-empty string`);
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

function validateSaveInput(raw: SaveWorkflowGraphInput): SaveWorkflowGraphInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WorkflowGraphStoreError("invalid_record", "workflow graph save input must be an object");
  }
  const fields = Reflect.ownKeys(raw);
  const allowed = new Set(["document", "expectedVersion", "actorId", "idempotencyKey"]);
  if (fields.some((field) => typeof field !== "string" || !allowed.has(field))) {
    throw new WorkflowGraphStoreError("invalid_record", "workflow graph save input is not closed");
  }
  try {
    validateWorkflowGraphDocument(raw.document);
  } catch (error) {
    throw new WorkflowGraphStoreError(
      "invalid_record",
      `workflow graph document is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Number.isSafeInteger(raw.expectedVersion) || raw.expectedVersion < 0) {
    throw new WorkflowGraphStoreError("invalid_record", "expectedVersion must be a non-negative safe integer");
  }
  requiredString(raw.actorId, "actorId");
  requiredString(raw.idempotencyKey, "idempotencyKey");
  if (raw.document.version !== raw.expectedVersion + 1) {
    throw new WorkflowGraphStoreError(
      "invalid_record",
      "workflow graph version must be exactly expectedVersion + 1",
    );
  }
  if (raw.document.updatedBy !== raw.actorId) {
    throw new WorkflowGraphStoreError("invalid_record", "updatedBy must match the trusted actor");
  }
  if (raw.expectedVersion === 0 && (
    raw.document.version !== 1
    || raw.document.createdBy !== raw.actorId
    || raw.document.createdAt !== raw.document.updatedAt
  )) {
    throw new WorkflowGraphStoreError(
      "invalid_record",
      "the initial workflow graph revision must be created by the trusted actor at one timestamp",
    );
  }
  return structuredClone(raw);
}

function documentFromRow(row: SqlRow): WorkflowGraphDocument {
  const document = structuredClone(row.document) as unknown;
  try {
    validateWorkflowGraphDocument(document);
  } catch (error) {
    throw new PostgresCodecError(
      `stored workflow graph document is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "workflow_graph_revision.document",
    );
  }
  const version = int8ToSafeNumber(row.version, "workflow_graph_revision.version");
  if (
    document.graphId !== row.graph_id
    || document.projectId !== row.project_id
    || document.boardId !== row.board_id
    || document.version !== version
    || document.updatedBy !== row.created_by
    || document.updatedAt !== iso(row.created_at, "workflow_graph_revision.created_at")
    || digest(document) !== row.content_hash
  ) {
    throw new PostgresCodecError(
      "stored workflow graph columns disagree with the document",
      "workflow_graph_revision.document",
    );
  }
  return document;
}

const REVISION_SELECT = `
  SELECT r.project_id, r.graph_id, h.board_id, r.version, r.document,
         r.content_hash, r.created_by, r.created_at
  FROM workflow_graph_revision r
  JOIN workflow_graph h
    ON h.project_id = r.project_id AND h.graph_id = r.graph_id`;

async function getRevision(
  client: SqlExecutor,
  projectId: string,
  graphId: string,
  version: number,
): Promise<WorkflowGraphDocument | undefined> {
  const result = await client.query(
    `${REVISION_SELECT}
     WHERE r.project_id = $1 AND r.graph_id = $2 AND r.version = $3`,
    [projectId, graphId, version],
  );
  return result.rows[0] === undefined ? undefined : documentFromRow(result.rows[0]);
}

export class PostgresWorkflowGraphStore {
  constructor(private readonly client: SqlClient) {}

  async getCurrentGraph(projectId: string, graphId: string): Promise<WorkflowGraphDocument | undefined> {
    requiredString(projectId, "projectId");
    requiredString(graphId, "graphId");
    const result = await this.client.query(
      `${REVISION_SELECT}
       WHERE h.project_id = $1 AND h.graph_id = $2 AND r.version = h.current_version`,
      [projectId, graphId],
    );
    return result.rows[0] === undefined ? undefined : documentFromRow(result.rows[0]);
  }

  async getGraphRevision(
    projectId: string,
    graphId: string,
    version: number,
  ): Promise<WorkflowGraphDocument | undefined> {
    requiredString(projectId, "projectId");
    requiredString(graphId, "graphId");
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new WorkflowGraphStoreError("invalid_record", "version must be a positive safe integer");
    }
    return getRevision(this.client, projectId, graphId, version);
  }

  async listCurrentBoardGraphs(projectId: string, boardId: string): Promise<WorkflowGraphDocument[]> {
    requiredString(projectId, "projectId");
    requiredString(boardId, "boardId");
    const result = await this.client.query(
      `${REVISION_SELECT}
       WHERE h.project_id = $1 AND h.board_id = $2 AND r.version = h.current_version
       ORDER BY h.updated_at ASC, h.graph_id ASC`,
      [projectId, boardId],
    );
    return result.rows.map(documentFromRow);
  }

  async saveGraph(rawInput: SaveWorkflowGraphInput): Promise<WorkflowGraphDocument> {
    const input = validateSaveInput(rawInput);
    const { document } = input;
    const requestHash = digest({
      expectedVersion: input.expectedVersion,
      actorId: input.actorId,
      document,
    });
    const contentHash = digest(document);
    return this.client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [digest([document.projectId, document.graphId])],
      );
      const replay = await tx.query(
        `SELECT request_hash, version
         FROM workflow_graph_save_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND graph_id = $3 AND idempotency_key = $4`,
        [document.projectId, input.actorId, document.graphId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow.request_hash !== requestHash) {
          throw new WorkflowGraphStoreError(
            "conflicting_record",
            "workflow graph idempotency key was reused with a different request",
          );
        }
        const replayVersion = int8ToSafeNumber(replayRow.version, "workflow_graph_save_idempotency.version");
        const durable = await getRevision(tx, document.projectId, document.graphId, replayVersion);
        if (durable === undefined || digest(durable) !== contentHash) {
          throw new PostgresCodecError(
            "workflow graph idempotency record points to divergent state",
            "workflow_graph_save_idempotency",
          );
        }
        return structuredClone(durable);
      }

      const headResult = await tx.query(
        `SELECT board_id, current_version, created_by, created_at, updated_at
         FROM workflow_graph
         WHERE project_id = $1 AND graph_id = $2
         FOR UPDATE`,
        [document.projectId, document.graphId],
      );
      const head = headResult.rows[0];
      if (head === undefined) {
        if (input.expectedVersion !== 0) {
          throw new WorkflowGraphStoreError("missing_record", "workflow graph head does not exist");
        }
        await tx.query(
          `INSERT INTO workflow_graph
           (project_id, graph_id, board_id, current_version, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            document.projectId,
            document.graphId,
            document.boardId,
            document.version,
            document.createdBy,
            document.createdAt,
            document.updatedAt,
          ],
        );
      } else {
        const currentVersion = int8ToSafeNumber(head.current_version, "workflow_graph.current_version");
        if (currentVersion !== input.expectedVersion) {
          throw new WorkflowGraphStoreError("conflicting_record", "workflow graph head changed", {
            expectedVersion: input.expectedVersion,
            currentVersion,
          });
        }
        if (
          head.board_id !== document.boardId
          || head.created_by !== document.createdBy
          || iso(head.created_at, "workflow_graph.created_at") !== document.createdAt
          || Date.parse(iso(head.updated_at, "workflow_graph.updated_at")) > Date.parse(document.updatedAt)
        ) {
          throw new WorkflowGraphStoreError(
            "conflicting_record",
            "workflow graph immutable identity or time moved backwards",
          );
        }
      }

      await tx.query(
        `INSERT INTO workflow_graph_revision
         (project_id, graph_id, version, document, content_hash, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          document.projectId,
          document.graphId,
          document.version,
          document,
          contentHash,
          input.actorId,
          document.updatedAt,
        ],
      );
      if (head !== undefined) {
        await tx.query(
          `UPDATE workflow_graph SET current_version = $3, updated_at = $4
           WHERE project_id = $1 AND graph_id = $2`,
          [document.projectId, document.graphId, document.version, document.updatedAt],
        );
      }
      await tx.query(
        `INSERT INTO workflow_graph_save_idempotency
         (project_id, actor_id, graph_id, idempotency_key, request_hash, version, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          document.projectId,
          input.actorId,
          document.graphId,
          input.idempotencyKey,
          requestHash,
          document.version,
          document.updatedAt,
        ],
      );
      return structuredClone(document);
    });
  }
}
