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

export interface CanvasCategoryCounts {
  app: number;
  web: number;
  diagram: number;
  poster: number;
  scene: number;
}

export interface CanvasSummary extends CanvasRecord {
  updatedAt: string;
  prototypeCount: number;
  categoryCounts?: CanvasCategoryCounts;
  generationActivity?: { running: number; interrupted: number; failed: number };
}

// Match the durable run store: an expired lease is interrupted, even before a
// new worker claims the run. Only counts and timestamps enter the catalog.
const activityColumns = `MAX(updated_at) AS generation_updated_at,
  COUNT(*) FILTER (WHERE status = 'running' AND lease_expires_at > statement_timestamp())::int AS running,
  COUNT(*) FILTER (WHERE status = 'interrupted' OR (status = 'running' AND lease_expires_at <= statement_timestamp()))::int AS interrupted,
  COUNT(*) FILTER (WHERE status = 'failed')::int AS failed`;

function activity(row: SqlRow): CanvasSummary["generationActivity"] {
  const counts = { running: Number(row.running ?? 0), interrupted: Number(row.interrupted ?? 0), failed: Number(row.failed ?? 0) };
  return counts.running + counts.interrupted + counts.failed === 0 ? undefined : counts;
}

function categoryCounts(row: SqlRow): CanvasCategoryCounts | undefined {
  if (
    row.app_count === undefined &&
    row.web_count === undefined &&
    row.diagram_count === undefined &&
    row.poster_count === undefined &&
    row.scene_count === undefined
  ) {
    return undefined;
  }
  return {
    app: Number(row.app_count ?? 0),
    web: Number(row.web_count ?? 0),
    diagram: Number(row.diagram_count ?? 0),
    poster: Number(row.poster_count ?? 0),
    scene: Number(row.scene_count ?? 0),
  };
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
    // Use set-based CTEs instead of per-row correlated LATERAL subqueries:
    // 1) Resolve latest board_snapshot per canvas via board_head (index lookup on (board_id, board_sequence))
    //    with fallback to DISTINCT ON (board_id) for any legacy board missing a board_head row.
    // 2) Aggregate generation_run activity in a single grouped pass filtered by (tenant_id, project_id).
    // 3) Compute prototype_count and lightweight per-category counts (`app`, `web`, `diagram`, `poster`, `scene`)
    //    in one grouped join against prototype_artifact_revision so HomePage category tabs need 0 `/workspace` calls.
    const result = await this.sql.query(
      `WITH active_canvas AS (
         SELECT * FROM canvas
         WHERE tenant_id = $1 AND project_id = $2 AND deleted_at IS NULL
       ),
       latest_snapshot AS (
         SELECT s.board_id, s.document, s.created_at
         FROM active_canvas ac
         JOIN board_head bh ON bh.board_id = ac.canvas_id
         JOIN board_snapshot s
           ON s.board_id = bh.board_id
          AND s.board_sequence = bh.current_sequence
         WHERE s.document->>'projectId' = $2
         UNION ALL
         SELECT fallback.board_id, fallback.document, fallback.created_at
         FROM (
           SELECT DISTINCT ON (s.board_id) s.board_id, s.document, s.created_at
           FROM active_canvas ac
           JOIN board_snapshot s ON s.board_id = ac.canvas_id
           WHERE NOT EXISTS (
             SELECT 1 FROM board_head bh WHERE bh.board_id = ac.canvas_id
           )
             AND s.document->>'projectId' = $2
           ORDER BY s.board_id, s.board_sequence DESC
         ) fallback
       ),
       element_stats AS (
         SELECT
           ls.board_id,
           COUNT(*)::int AS prototype_count,
           COUNT(*) FILTER (WHERE art.artifact_id IS NOT NULL AND elem.value->>'type' = 'ui' AND rev.document->>'kind' IN ('ui', 'html') AND rev.document->>'preset' = 'mobile' AND COALESCE(rev.document->>'schemaVersion', '1') = '1')::int AS app_count,
           COUNT(*) FILTER (WHERE art.artifact_id IS NOT NULL AND elem.value->>'type' = 'ui' AND rev.document->>'kind' IN ('ui', 'html') AND COALESCE(rev.document->>'preset', 'web') <> 'mobile' AND COALESCE(rev.document->>'schemaVersion', '1') = '1')::int AS web_count,
           COUNT(*) FILTER (WHERE art.artifact_id IS NOT NULL AND elem.value->>'type' = 'diagram' AND rev.document->>'kind' = 'diagram' AND COALESCE(rev.document->>'schemaVersion', '1') = '1')::int AS diagram_count,
           COUNT(*) FILTER (WHERE art.artifact_id IS NOT NULL AND elem.value->>'type' = 'poster' AND rev.document->>'kind' = 'poster' AND COALESCE(rev.document->>'schemaVersion', '1') = '1')::int AS poster_count,
           COUNT(*) FILTER (WHERE art.artifact_id IS NOT NULL AND elem.value->>'type' = 'model3d' AND rev.document->>'kind' = 'scene' AND COALESCE(rev.document->>'schemaVersion', '1') = '1')::int AS scene_count
         FROM latest_snapshot ls
         CROSS JOIN LATERAL jsonb_each(COALESCE(ls.document->'elements', '{}'::jsonb)) AS elem
         LEFT JOIN prototype_artifact_revision rev
           ON rev.project_id = $2
          AND rev.artifact_id = elem.value->>'artifactId'
          AND rev.revision_id = elem.value->>'artifactRevisionId'
         LEFT JOIN prototype_artifact art
           ON art.project_id = rev.project_id
          AND art.artifact_id = rev.artifact_id
          AND art.deleted_at IS NULL
         WHERE elem.value->>'type' IN ('ui', 'diagram', 'poster', 'model3d')
           AND COALESCE(elem.value->>'artifactId', '') <> ''
         GROUP BY ls.board_id
       ),
       generation_stats AS (
         SELECT board_id, ${activityColumns}
         FROM canvas_generation_run
         WHERE tenant_id = $1 AND project_id = $2
         GROUP BY board_id
       )
       SELECT c.*,
              GREATEST(c.created_at, ls.created_at, g.generation_updated_at) AS updated_at,
              COALESCE(g.running, 0)::int AS running,
              COALESCE(g.interrupted, 0)::int AS interrupted,
              COALESCE(g.failed, 0)::int AS failed,
              COALESCE(es.prototype_count, 0)::int AS prototype_count,
              COALESCE(es.app_count, 0)::int AS app_count,
              COALESCE(es.web_count, 0)::int AS web_count,
              COALESCE(es.diagram_count, 0)::int AS diagram_count,
              COALESCE(es.poster_count, 0)::int AS poster_count,
              COALESCE(es.scene_count, 0)::int AS scene_count
       FROM active_canvas c
       LEFT JOIN latest_snapshot ls ON ls.board_id = c.canvas_id
       LEFT JOIN element_stats es ON es.board_id = c.canvas_id
       LEFT JOIN generation_stats g ON g.board_id = c.canvas_id
       ORDER BY updated_at DESC, c.canvas_id ASC`,
      [text(tenantId, "tenantId"), text(projectId, "projectId")],
    );
    return result.rows.map((row) => {
      const generationActivity = activity(row);
      const counts = categoryCounts(row);
      return {
        ...fromRow(row),
        updatedAt: timestamp(row.updated_at),
        prototypeCount: Number(row.prototype_count),
        ...(counts === undefined ? {} : { categoryCounts: counts }),
        ...(generationActivity === undefined ? {} : { generationActivity }),
      };
    });
  }

  async generationSummary(tenantId: string, projectId: string, canvasId: string): Promise<{ updatedAt?: string; generationActivity?: CanvasSummary["generationActivity"] }> {
    const result = await this.sql.query(`SELECT ${activityColumns} FROM canvas_generation_run WHERE tenant_id = $1 AND project_id = $2 AND board_id = $3`,
      [text(tenantId, "tenantId"), text(projectId, "projectId"), text(canvasId, "canvasId")]);
    const row = result.rows[0]!;
    const generationActivity = activity(row);
    return { ...(row.generation_updated_at == null ? {} : { updatedAt: timestamp(row.generation_updated_at) }), ...(generationActivity === undefined ? {} : { generationActivity }) };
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
