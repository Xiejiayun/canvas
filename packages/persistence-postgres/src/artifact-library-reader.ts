import { Buffer } from "node:buffer";
import {
  inspectTrustedArtifactDocument,
  type ArtifactLibraryCapabilities, type ArtifactLibraryDocumentSupport, type ArtifactLibraryItem,
  type ArtifactLibraryPage, type ArtifactLibraryPageRequest, type ArtifactLibraryPlacement,
  type ArtifactLibraryReadPort, type ArtifactLibraryRevisionPage, type ArtifactLibraryRevisionRead,
  type ArtifactLibraryRevisionRecord, type ArtifactLibraryRevisionSummary,
} from "@societas/editable-artifact-contracts";
import type { SqlExecutor, SqlRow } from "./sql-client.js";

export class ArtifactLibraryReadError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message); this.name = "ArtifactLibraryReadError";
  }
}

export interface ArtifactLibraryReadScope {
  tenantId: string;
  projectId: string;
  legacyBoardId: string;
  canWrite: boolean;
}

export interface ArtifactPlacementReadRequest {
  artifactId: string;
  revisionId?: string;
}

export interface ArtifactPlacementReadResult {
  artifactHeadRevisionId: string;
  revision: ArtifactLibraryRevisionRecord;
}

function unreadable(): never { throw new ArtifactLibraryReadError(409, "artifact_document_unreadable", "The stored artifact cannot be read safely."); }
function missing(): never { throw new ArtifactLibraryReadError(404, "resource_not_found", "Resource not found."); }
function required(value: unknown): string { if (typeof value !== "string" || value.length === 0) unreadable(); return value; }
function timestamp(value: unknown): string {
  const parsed = value instanceof Date ? value : new Date(required(value));
  if (!Number.isFinite(parsed.getTime())) unreadable();
  return parsed.toISOString();
}
function revisionNumber(value: unknown): number { const number = Number(value); if (!Number.isSafeInteger(number) || number < 1) unreadable(); return number; }

function inspect(row: SqlRow, canWrite: boolean) {
  let result: ReturnType<typeof inspectTrustedArtifactDocument>;
  try { result = inspectTrustedArtifactDocument(row["document"]); } catch { return unreadable(); }
  const document = result.status === "supported" ? result.document : result.raw;
  if (document["prototypeId"] !== row["artifact_id"] || document["kind"] !== row["kind"]) unreadable();
  const support: ArtifactLibraryDocumentSupport = result.status === "unsupported" ? "unsupported" : "editable";
  const writable = canWrite && support === "editable";
  const capabilities: ArtifactLibraryCapabilities = { read: true, place: writable, fork: writable, pin: writable };
  return { document, name: required(document["name"]), documentSupport: support, capabilities };
}

function summaryFromInspected(
  row: SqlRow,
  inspected: ReturnType<typeof inspect>,
): ArtifactLibraryRevisionSummary {
  return {
    revisionId: required(row["revision_id"]), revisionNumber: revisionNumber(row["revision_number"]),
    status: required(row["status"]), createdAt: timestamp(row["created_at"]),
    ...(row["parent_revision_id"] == null ? {} : { parentRevisionId: required(row["parent_revision_id"]) }),
    ...(row["restored_from_revision_id"] == null ? {} : { restoredFromRevisionId: required(row["restored_from_revision_id"]) }),
    documentSupport: inspected.documentSupport, capabilities: inspected.capabilities,
  };
}

function summary(row: SqlRow, canWrite: boolean): ArtifactLibraryRevisionSummary {
  return summaryFromInspected(row, inspect(row, canWrite));
}

function placementRecordFromRow(
  row: SqlRow,
  projectId: string,
  canWrite: boolean,
): ArtifactPlacementReadResult {
  const inspected = inspect(row, canWrite);
  const artifactId = required(row["artifact_id"]);
  return {
    artifactHeadRevisionId: required(row["current_revision_id"]),
    revision: {
      ...summaryFromInspected(row, inspected),
      artifactId,
      projectId,
      createdBy: required(row["created_by"]),
      contentHash: required(row["content_hash"]),
      ...(row["variant_lineage"] == null ? {} : { variant: structuredClone(row["variant_lineage"]) }),
      document: inspected.document,
    },
  };
}

type Cursor = { v: 1; projectId: string; kind: "artifacts"; createdAt: string; artifactId: string }
  | { v: 1; projectId: string; kind: "revisions"; artifactId: string; revisionNumber: number; revisionId: string };
function encode(cursor: Cursor): string { return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url"); }
function decode(page: ArtifactLibraryPageRequest, projectId: string, kind: Cursor["kind"], artifactId?: string): Cursor | undefined {
  const fail = (): never => { throw new ArtifactLibraryReadError(400, "invalid_library_cursor", "The resource pagination cursor is invalid for this request."); };
  if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 100) throw new ArtifactLibraryReadError(400, "invalid_library_query", "limit must be an integer between 1 and 100.");
  if (page.cursor === undefined) return undefined;
  if (page.cursor.length === 0 || page.cursor.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(page.cursor)) fail();
  let value: unknown;
  try { value = JSON.parse(Buffer.from(page.cursor, "base64url").toString("utf8")); } catch { return fail(); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail();
  const cursor = value as Record<string, unknown>;
  if (cursor["v"] !== 1 || cursor["projectId"] !== projectId || cursor["kind"] !== kind
    || typeof cursor["artifactId"] !== "string" || cursor["artifactId"].length === 0 || cursor["artifactId"].length > 1024) fail();
  if (kind === "artifacts") {
    if (Object.keys(cursor).sort().join(",") !== "artifactId,createdAt,kind,projectId,v"
      || typeof cursor["createdAt"] !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor["createdAt"])
      || !Number.isFinite(Date.parse(cursor["createdAt"]))
      || new Date(cursor["createdAt"]).toISOString() !== `${cursor["createdAt"].slice(0, 23)}Z`) fail();
  } else if (Object.keys(cursor).sort().join(",") !== "artifactId,kind,projectId,revisionId,revisionNumber,v"
    || cursor["artifactId"] !== artifactId || typeof cursor["revisionId"] !== "string" || cursor["revisionId"].length === 0 || cursor["revisionId"].length > 1024
    || !Number.isSafeInteger(cursor["revisionNumber"]) || Number(cursor["revisionNumber"]) < 1) fail();
  return cursor as Cursor;
}

// Select through the artifact's authoritative head, independently of Board pins.
const HEAD_COLUMNS = `a.artifact_id, a.project_id, a.kind, a.current_revision_id, a.created_at AS artifact_created_at,
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_created_at,
  r.revision_id, r.revision_number, r.status, r.document, r.created_at`;

/** Run in an authenticated read snapshot. No legacy parser strips native/future document fields. */
export class PostgresArtifactLibraryReader implements ArtifactLibraryReadPort {
  constructor(private readonly sql: SqlExecutor, private readonly scope: ArtifactLibraryReadScope) {}

  /** Read-only Board projection: preserves future JSON without widening any mutation codec. */
  async readPlacement(artifactId: string, revisionId: string): Promise<ArtifactPlacementReadResult | undefined> {
    const result = await this.sql.query(`SELECT r.*, a.kind, a.current_revision_id FROM prototype_artifact_revision r
      JOIN prototype_artifact a ON a.artifact_id=r.artifact_id AND a.project_id=r.project_id
      WHERE a.project_id=$1 AND a.artifact_id=$2 AND r.revision_id=$3 AND a.deleted_at IS NULL`, [this.scope.projectId, artifactId, revisionId]);
    const row = result.rows[0]; if (row === undefined) return undefined;
    return placementRecordFromRow(row, this.scope.projectId, this.scope.canWrite);
  }

  /**
   * Batch read-only Board projection executing a single parameterized SQL query via
   * `unnest($2::text[], $3::text[])`. Returns results aligned 1:1 with `requests`
   * (with `undefined` when an artifact/revision is missing or deleted). Supports
   * both explicit `revisionId` and latest-revision fallback when `revisionId` is omitted.
   */
  async readPlacementsBatch(
    requests: ReadonlyArray<ArtifactPlacementReadRequest>,
  ): Promise<Array<ArtifactPlacementReadResult | undefined>> {
    if (requests.length === 0) return [];
    // Deduplicate identical (artifactId, revisionId) lookups before hitting Postgres
    // while mapping every requested index cleanly back to its result.
    const uniqueKeyToPos = new Map<string, number>();
    const artifactIds: string[] = [];
    const revisionIds: Array<string | null> = [];
    const requestToUnique = new Array<number>(requests.length);
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i]!;
      const rev = req.revisionId ?? null;
      const key = `${req.artifactId}\u0000${rev ?? ""}`;
      let pos = uniqueKeyToPos.get(key);
      if (pos === undefined) {
        pos = artifactIds.length;
        uniqueKeyToPos.set(key, pos);
        artifactIds.push(req.artifactId);
        revisionIds.push(rev);
      }
      requestToUnique[i] = pos;
    }
    const result = await this.sql.query(
      `SELECT req.req_idx, r.*, a.kind, a.current_revision_id
       FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS req(artifact_id, revision_id, req_idx)
       JOIN prototype_artifact a
         ON a.project_id = $1 AND a.artifact_id = req.artifact_id AND a.deleted_at IS NULL
       JOIN prototype_artifact_revision r
         ON r.project_id = a.project_id
        AND r.artifact_id = a.artifact_id
        AND r.revision_id = COALESCE(req.revision_id, a.current_revision_id)`,
      [this.scope.projectId, artifactIds, revisionIds],
    );
    const byUnique = new Array<ArtifactPlacementReadResult | undefined>(artifactIds.length);
    for (let i = 0; i < result.rows.length; i++) {
      const row = result.rows[i]!;
      const idx = Number(row["req_idx"]) - 1;
      if (idx >= 0 && idx < byUnique.length) {
        byUnique[idx] = placementRecordFromRow(row, this.scope.projectId, this.scope.canWrite);
      }
    }
    const output = new Array<ArtifactPlacementReadResult | undefined>(requests.length);
    for (let i = 0; i < requests.length; i++) {
      output[i] = byUnique[requestToUnique[i]!];
    }
    return output;
  }

  async list(page: ArtifactLibraryPageRequest): Promise<ArtifactLibraryPage> {
    const cursor = decode(page, this.scope.projectId, "artifacts");
    const result = await this.sql.query(`SELECT ${HEAD_COLUMNS}
      FROM prototype_artifact a LEFT JOIN prototype_artifact_revision r
        ON r.revision_id = a.current_revision_id AND r.artifact_id = a.artifact_id AND r.project_id = a.project_id
      WHERE a.project_id = $1 AND a.deleted_at IS NULL
        AND ($2::timestamptz IS NULL OR (a.created_at, a.artifact_id) < ($2::timestamptz, $3::text))
      ORDER BY a.created_at DESC, a.artifact_id DESC LIMIT $4`,
    [this.scope.projectId, cursor?.kind === "artifacts" ? cursor.createdAt : null, cursor?.artifactId ?? null, page.limit + 1]);
    const rows = result.rows.slice(0, page.limit);
    const references = await this.references(rows.map(row => required(row["artifact_id"])));
    const last = rows.at(-1);
    return { schemaVersion: 1, items: rows.map(row => this.item(row, references)),
      ...(result.rows.length > page.limit && last !== undefined ? { nextCursor: encode({ v: 1, projectId: this.scope.projectId, kind: "artifacts", createdAt: required(last["page_created_at"]), artifactId: required(last["artifact_id"]) }) } : {}),
    };
  }

  async listRevisions(artifactId: string, page: ArtifactLibraryPageRequest): Promise<ArtifactLibraryRevisionPage> {
    const cursor = decode(page, this.scope.projectId, "revisions", artifactId);
    await this.head(artifactId);
    const result = await this.sql.query(`SELECT r.*, a.kind FROM prototype_artifact_revision r
      JOIN prototype_artifact a ON a.artifact_id = r.artifact_id AND a.project_id = r.project_id
      WHERE a.project_id = $1 AND a.artifact_id = $2 AND a.deleted_at IS NULL
        AND ($3::bigint IS NULL OR (r.revision_number, r.revision_id) < ($3::bigint, $4::text))
      ORDER BY r.revision_number DESC, r.revision_id DESC LIMIT $5`,
    [this.scope.projectId, artifactId, cursor?.kind === "revisions" ? cursor.revisionNumber : null, cursor?.kind === "revisions" ? cursor.revisionId : null, page.limit + 1]);
    const rows = result.rows.slice(0, page.limit), last = rows.at(-1);
    return { schemaVersion: 1, artifactId, items: rows.map(row => summary(row, this.scope.canWrite)),
      ...(result.rows.length > page.limit && last !== undefined ? { nextCursor: encode({ v: 1, projectId: this.scope.projectId, kind: "revisions", artifactId, revisionNumber: revisionNumber(last["revision_number"]), revisionId: required(last["revision_id"]) }) } : {}),
    };
  }

  async getRevision(artifactId: string, revisionId: string): Promise<ArtifactLibraryRevisionRead> {
    const head = await this.head(artifactId);
    const result = await this.sql.query(`SELECT r.*, a.kind FROM prototype_artifact_revision r
      JOIN prototype_artifact a ON a.artifact_id = r.artifact_id AND a.project_id = r.project_id
      WHERE a.project_id = $1 AND a.artifact_id = $2 AND r.revision_id = $3 AND a.deleted_at IS NULL`, [this.scope.projectId, artifactId, revisionId]);
    const row = result.rows[0]; if (row === undefined) missing();
    const inspected = inspect(row, this.scope.canWrite);
    const revision: ArtifactLibraryRevisionRecord = {
      ...summaryFromInspected(row, inspected), artifactId, projectId: this.scope.projectId,
      createdBy: required(row["created_by"]), contentHash: required(row["content_hash"]),
      ...(row["variant_lineage"] == null ? {} : { variant: structuredClone(row["variant_lineage"]) }),
      document: structuredClone(inspected.document),
    };
    return { schemaVersion: 1, artifact: this.item(head, await this.references([artifactId])), revision };
  }

  private async head(artifactId: string): Promise<SqlRow> {
    const result = await this.sql.query(`SELECT ${HEAD_COLUMNS} FROM prototype_artifact a
      LEFT JOIN prototype_artifact_revision r ON r.revision_id = a.current_revision_id AND r.artifact_id = a.artifact_id AND r.project_id = a.project_id
      WHERE a.project_id = $1 AND a.artifact_id = $2 AND a.deleted_at IS NULL`, [this.scope.projectId, artifactId]);
    return result.rows[0] ?? missing();
  }

  private item(row: SqlRow, references: Map<string, ArtifactLibraryPlacement[]>): ArtifactLibraryItem {
    const { name, documentSupport, capabilities } = inspect(row, this.scope.canWrite);
    const artifactId = required(row["artifact_id"]);
    return { artifactId, kind: required(row["kind"]), name, headRevisionId: required(row["current_revision_id"]),
      revisionNumber: revisionNumber(row["revision_number"]), createdAt: timestamp(row["artifact_created_at"]), updatedAt: timestamp(row["created_at"]),
      documentSupport, capabilities, placements: references.get(artifactId) ?? [] };
  }

  private async references(artifactIds: string[]): Promise<Map<string, ArtifactLibraryPlacement[]>> {
    const references = new Map<string, ArtifactLibraryPlacement[]>();
    if (artifactIds.length === 0) return references;
    // Scope candidate boards first using indexed canvas(tenant_id, project_id, canvas_id)
    // plus the single legacy board id when no canvas row exists for it, avoiding a
    // cross-tenant scan over all board_head and board_snapshot rows.
    const result = await this.sql.query(`WITH scoped_boards AS (
        SELECT canvas.canvas_id AS board_id
        FROM canvas
        WHERE canvas.tenant_id = $1 AND canvas.project_id = $2 AND canvas.deleted_at IS NULL
        UNION
        SELECT $3::text AS board_id
        WHERE NOT EXISTS (SELECT 1 FROM canvas WHERE canvas.canvas_id = $3)
      )
      SELECT head.board_id, element.key AS placement_id,
        element.value->>'artifactId' AS artifact_id, element.value->>'artifactRevisionId' AS revision_id
      FROM scoped_boards scoped
      JOIN board_head head ON head.board_id = scoped.board_id
      JOIN board_snapshot snapshot ON snapshot.board_id = head.board_id AND snapshot.board_sequence = head.current_sequence
      CROSS JOIN LATERAL jsonb_each(snapshot.document->'elements') element
      JOIN prototype_artifact_revision revision ON revision.artifact_id = element.value->>'artifactId'
        AND revision.revision_id = element.value->>'artifactRevisionId' AND revision.project_id = $2
      WHERE snapshot.document->>'projectId' = $2 AND element.value->>'artifactId' = ANY($4::text[])
      ORDER BY head.board_id, element.key`, [this.scope.tenantId, this.scope.projectId, this.scope.legacyBoardId, artifactIds]);
    for (const row of result.rows) {
      const artifactId = required(row["artifact_id"]), items = references.get(artifactId) ?? [];
      items.push({ boardId: required(row["board_id"]), placementId: required(row["placement_id"]), revisionId: required(row["revision_id"]) });
      references.set(artifactId, items);
    }
    return references;
  }
}
