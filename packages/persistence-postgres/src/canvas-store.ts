import { isDeepStrictEqual } from "node:util";

import type { SqlClient, SqlRow } from "./sql-client.js";

export interface CanvasRecord {
  tenantId: string;
  projectId: string;
  canvasId: string;
  title: string;
  intent: string;
  createdBy: string;
  createdAt: string;
  deletedAt?: string;
}

export interface CanvasSummary extends CanvasRecord {
  updatedAt: string;
  prototypeCount: number;
}

export class CanvasStoreError extends Error {
  constructor(readonly code: "invalid_input" | "idempotency_conflict", message: string) {
    super(message);
    this.name = "CanvasStoreError";
  }
}

function text(value: unknown, field: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new CanvasStoreError("invalid_input", `${field} must be a bounded non-empty string`);
  }
  return value;
}

function intent(value: unknown): string {
  if (typeof value !== "string" || value.length > 20_000) {
    throw new CanvasStoreError("invalid_input", "intent must be a bounded string");
  }
  return value;
}

function timestamp(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new CanvasStoreError("invalid_input", "createdAt must be an ISO timestamp");
  return date.toISOString();
}

function fromRow(row: SqlRow): CanvasRecord {
  return {
    tenantId: text(row.tenant_id, "tenantId"), projectId: text(row.project_id, "projectId"),
    canvasId: text(row.canvas_id, "canvasId"), title: text(row.title, "title", 320),
    intent: intent(row.intent), createdBy: text(row.created_by, "createdBy"),
    createdAt: timestamp(row.created_at),
    ...(row.deleted_at == null ? {} : { deletedAt: timestamp(row.deleted_at) }),
  };
}

export class PostgresCanvasStore {
  constructor(private readonly sql: SqlClient) {}

  async get(tenantId: string, projectId: string, canvasId: string, options: { includeDeleted?: boolean } = {}): Promise<CanvasRecord | undefined> {
    const result = await this.sql.query(
      "SELECT * FROM canvas WHERE tenant_id = $1 AND project_id = $2 AND canvas_id = $3 AND ($4 OR deleted_at IS NULL)",
      [text(tenantId, "tenantId"), text(projectId, "projectId"), text(canvasId, "canvasId"), options.includeDeleted === true],
    );
    return result.rows[0] === undefined ? undefined : fromRow(result.rows[0]);
  }

  async list(tenantId: string, projectId: string): Promise<CanvasSummary[]> {
    const result = await this.sql.query(
      `SELECT c.*, GREATEST(c.created_at, snapshot.created_at) AS updated_at,
              (SELECT COUNT(*)::int FROM jsonb_each(COALESCE(snapshot.document->'elements', '{}'::jsonb)) AS element
               WHERE element.value->>'type' IN ('ui', 'diagram') AND COALESCE(element.value->>'artifactId', '') <> '') AS prototype_count
       FROM canvas c
       LEFT JOIN LATERAL (
         SELECT document, created_at FROM board_snapshot
         WHERE board_id = c.canvas_id AND document->>'projectId' = c.project_id
         ORDER BY board_sequence DESC LIMIT 1
       ) snapshot ON TRUE
       WHERE c.tenant_id = $1 AND c.project_id = $2 AND c.deleted_at IS NULL
       ORDER BY updated_at DESC, c.canvas_id ASC`,
      [text(tenantId, "tenantId"), text(projectId, "projectId")],
    );
    return result.rows.map((row) => ({ ...fromRow(row), updatedAt: timestamp(row.updated_at), prototypeCount: Number(row.prototype_count) }));
  }

  async delete(tenantId: string, projectId: string, canvasId: string, deletedAt: string): Promise<boolean> {
    const result = await this.sql.query(
      "UPDATE canvas SET deleted_at = COALESCE(deleted_at, $4) WHERE tenant_id = $1 AND project_id = $2 AND canvas_id = $3 RETURNING canvas_id",
      [text(tenantId, "tenantId"), text(projectId, "projectId"), text(canvasId, "canvasId"), timestamp(deletedAt)],
    );
    return result.rowCount === 1;
  }

  async create(raw: CanvasRecord): Promise<{ canvas: CanvasRecord; replayed: boolean }> {
    const record: CanvasRecord = {
      tenantId: text(raw.tenantId, "tenantId"), projectId: text(raw.projectId, "projectId"),
      canvasId: text(raw.canvasId, "canvasId"), title: text(raw.title, "title", 320),
      intent: intent(raw.intent), createdBy: text(raw.createdBy, "createdBy"),
      createdAt: timestamp(raw.createdAt),
    };
    return this.sql.transaction(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO canvas (tenant_id, project_id, canvas_id, title, intent, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (canvas_id) DO NOTHING RETURNING *`,
        [record.tenantId, record.projectId, record.canvasId, record.title, record.intent, record.createdBy, record.createdAt],
      );
      if (inserted.rows[0] !== undefined) return { canvas: fromRow(inserted.rows[0]), replayed: false };
      const existing = await tx.query("SELECT * FROM canvas WHERE tenant_id = $1 AND project_id = $2 AND canvas_id = $3 AND deleted_at IS NULL", [record.tenantId, record.projectId, record.canvasId]);
      const canvas = existing.rows[0] === undefined ? undefined : fromRow(existing.rows[0]);
      // createdAt belongs to the first successful server request, not the retry payload.
      if (canvas === undefined || !isDeepStrictEqual({ ...canvas, createdAt: record.createdAt }, record)) {
        throw new CanvasStoreError("idempotency_conflict", "Canvas identifier is already in use");
      }
      return { canvas, replayed: true };
    });
  }
}
