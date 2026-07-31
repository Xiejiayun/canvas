import { createHash } from "node:crypto";

import {
  validateResearchSourcePair,
  type ResearchSource,
  type ResearchSourceRecord,
  type ResearchSourceRevision,
  type ResearchSourceSearchResult,
} from "@societas/research-sources";

import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { int8ToSafeNumber } from "./codec.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor, type SqlRow } from "./sql-client.js";

export type ResearchSourceStoreErrorCode = "invalid_record" | "conflicting_record" | "corrupt_record";

export class ResearchSourceStoreError extends Error {
  constructor(readonly code: ResearchSourceStoreErrorCode, message: string) {
    super(message);
    this.name = "ResearchSourceStoreError";
  }
}

export interface IngestResearchNoteInput {
  source: ResearchSource;
  revision: ResearchSourceRevision;
  actorId: string;
  idempotencyKey: string;
  text: string;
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

function bytesHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function researchNoteExcerpt(text: string): string {
  return text.replace(/\s+/gu, " ").trim().slice(0, 280);
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new ResearchSourceStoreError("invalid_record", `${path} must be a non-empty string`);
  return value;
}

function validateInput(raw: IngestResearchNoteInput): IngestResearchNoteInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ResearchSourceStoreError("invalid_record", "Research source input must be an object");
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "text"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  let pair: ResearchSourceRecord;
  try {
    pair = validateResearchSourcePair(raw.source, raw.revision);
  } catch (error) {
    throw new ResearchSourceStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
  const actorId = requiredString(raw.actorId, "actorId");
  const idempotencyKey = requiredString(raw.idempotencyKey, "idempotencyKey");
  if (pair.source.createdBy !== actorId || pair.revision.createdBy !== actorId) throw new ResearchSourceStoreError("invalid_record", "Research source ownership must match the trusted actor");
  if (pair.source.currentRevisionNumber !== 1 || pair.revision.revisionNumber !== 1) throw new ResearchSourceStoreError("invalid_record", "Note ingestion must create revision 1");
  if (pair.source.createdAt !== pair.source.updatedAt || pair.source.createdAt !== pair.revision.createdAt) throw new ResearchSourceStoreError("invalid_record", "Initial source timestamps must match");
  if (typeof raw.text !== "string" || raw.text.trim().length === 0) throw new ResearchSourceStoreError("invalid_record", "Note text must be non-empty");
  const bytes = new TextEncoder().encode(raw.text);
  if (bytes.byteLength > 1_000_000) throw new ResearchSourceStoreError("invalid_record", "Note text exceeds the 1 MB ingestion bound");
  if (pair.revision.sizeBytes !== bytes.byteLength || pair.revision.contentHash !== bytesHash(bytes)) throw new ResearchSourceStoreError("invalid_record", "Note bytes do not match revision metadata");
  if (pair.revision.searchExcerpt !== researchNoteExcerpt(raw.text)) throw new ResearchSourceStoreError("invalid_record", "Note search excerpt is not canonical");
  return structuredClone({ ...raw, ...pair, actorId, idempotencyKey });
}

function requestHash(input: IngestResearchNoteInput): string {
  return digest({ projectId: input.source.projectId, actorId: input.actorId, kind: "note", title: input.source.title, text: input.text });
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new ResearchSourceStoreError("corrupt_record", `${path} is invalid`);
}

function pairFromRow(row: SqlRow): ResearchSourceRecord {
  const source: ResearchSource = {
    id: String(row.source_id),
    projectId: String(row.project_id),
    kind: String(row.source_kind) as "note",
    title: String(row.source_title),
    currentRevisionId: String(row.current_revision_id),
    currentRevisionNumber: int8ToSafeNumber(row.current_revision_number, "research_source.current_revision_number"),
    createdBy: String(row.source_created_by),
    createdAt: timestamp(row.source_created_at, "research_source.created_at"),
    updatedAt: timestamp(row.source_updated_at, "research_source.updated_at"),
  };
  const revision: ResearchSourceRevision = {
    id: String(row.revision_id),
    sourceId: String(row.source_id),
    projectId: String(row.project_id),
    revisionNumber: int8ToSafeNumber(row.revision_number, "research_source_revision.revision_number"),
    ...(row.parent_revision_id === null || row.parent_revision_id === undefined ? {} : { parentRevisionId: String(row.parent_revision_id) }),
    kind: String(row.revision_kind) as "note",
    title: String(row.revision_title),
    contentHash: String(row.content_hash),
    mediaType: String(row.media_type) as "text/plain;charset=utf-8",
    sizeBytes: int8ToSafeNumber(row.size_bytes, "research_source_revision.size_bytes"),
    searchExcerpt: String(row.search_excerpt),
    createdBy: String(row.revision_created_by),
    createdAt: timestamp(row.revision_created_at, "research_source_revision.created_at"),
  };
  try {
    return validateResearchSourcePair(source, revision);
  } catch (error) {
    throw new ResearchSourceStoreError("corrupt_record", error instanceof Error ? error.message : String(error));
  }
}

const CURRENT_COLUMNS = `s.project_id, s.source_id, s.kind AS source_kind, s.title AS source_title,
  s.current_revision_id, s.current_revision_number, s.created_by AS source_created_by,
  s.created_at AS source_created_at, s.updated_at AS source_updated_at,
  r.revision_id, r.revision_number, r.parent_revision_id, r.kind AS revision_kind,
  r.title AS revision_title, r.content_hash, r.media_type, r.size_bytes, r.search_excerpt,
  r.created_by AS revision_created_by, r.created_at AS revision_created_at`;
const CURRENT_FROM = `FROM research_source s
 JOIN research_source_revision r
   ON r.project_id = s.project_id AND r.source_id = s.source_id
  AND r.revision_id = s.current_revision_id AND r.revision_number = s.current_revision_number`;
const CURRENT_SELECT = `SELECT ${CURRENT_COLUMNS} ${CURRENT_FROM}`;

async function current(tx: SqlExecutor, projectId: string, sourceId: string): Promise<ResearchSourceRecord | undefined> {
  const result = await tx.query(`${CURRENT_SELECT} WHERE s.project_id = $1 AND s.source_id = $2`, [projectId, sourceId]);
  return result.rows[0] === undefined ? undefined : pairFromRow(result.rows[0]);
}

export class PostgresResearchSourceStore {
  constructor(private readonly client: SqlClient) {}

  async ingestNote(raw: IngestResearchNoteInput): Promise<ResearchSourceRecord> {
    const input = validateInput(raw);
    const semanticHash = requestHash(input);
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        digest({
          projectId: input.source.projectId,
          actorId: input.actorId,
          idempotencyKey: input.idempotencyKey,
        }),
      ]);
      const replay = await tx.query(
        `SELECT request_hash, source_id, revision_id FROM research_source_ingest_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
        [input.source.projectId, input.actorId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow.request_hash !== semanticHash) throw new ResearchSourceStoreError("conflicting_record", "Research source idempotency key was reused with different content");
        const durable = await current(tx, input.source.projectId, String(replayRow.source_id));
        if (durable === undefined || durable.revision.id !== String(replayRow.revision_id)) throw new ResearchSourceStoreError("corrupt_record", "Research source replay target is missing");
        return durable;
      }
      const collision = await tx.query(
        `SELECT EXISTS (SELECT 1 FROM research_source WHERE project_id = $1 AND source_id = $2) AS source_exists,
                EXISTS (SELECT 1 FROM research_source_revision WHERE project_id = $1 AND revision_id = $3) AS revision_exists`,
        [input.source.projectId, input.source.id, input.revision.id],
      );
      if (collision.rows[0]?.source_exists === true || collision.rows[0]?.revision_exists === true) throw new ResearchSourceStoreError("conflicting_record", "Research source identity already exists");
      const bytes = new TextEncoder().encode(input.text);
      await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({
        access: { actorId: input.actorId, projectId: input.source.projectId, capabilities: ["write"] },
        expectedHash: input.revision.contentHash,
        class: "source",
        scope: { class: "source", ownerKind: "research_source_revision", ownerRevisionId: input.revision.id },
        mediaType: input.revision.mediaType,
        retention: { kind: "referenced" },
        bytes,
      });
      await tx.query(
        `INSERT INTO research_source
         (project_id, source_id, kind, title, current_revision_id, current_revision_number, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [input.source.projectId, input.source.id, input.source.kind, input.source.title, input.source.currentRevisionId, input.source.currentRevisionNumber, input.source.createdBy, input.source.createdAt, input.source.updatedAt],
      );
      await tx.query(
        `INSERT INTO research_source_revision
         (project_id, source_id, revision_id, revision_number, parent_revision_id, kind, title, content_hash,
          media_type, size_bytes, search_excerpt, search_vector, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,to_tsvector('simple', $12),$13,$14)`,
        [input.revision.projectId, input.revision.sourceId, input.revision.id, input.revision.revisionNumber, input.revision.parentRevisionId ?? null, input.revision.kind, input.revision.title, input.revision.contentHash, input.revision.mediaType, input.revision.sizeBytes, input.revision.searchExcerpt, `${input.revision.title}\n${input.text}`, input.revision.createdBy, input.revision.createdAt],
      );
      await tx.query(
        `INSERT INTO research_source_ingest_idempotency
         (project_id, actor_id, idempotency_key, request_hash, source_id, revision_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.source.projectId, input.actorId, input.idempotencyKey, semanticHash, input.source.id, input.revision.id, input.source.createdAt],
      );
      return { source: structuredClone(input.source), revision: structuredClone(input.revision) };
    });
  }

  async getCurrent(projectId: string, sourceId: string): Promise<ResearchSourceRecord | undefined> {
    requiredString(projectId, "projectId");
    requiredString(sourceId, "sourceId");
    return current(this.client, projectId, sourceId);
  }

  async list(projectId: string, limit = 100): Promise<ResearchSourceRecord[]> {
    requiredString(projectId, "projectId");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new ResearchSourceStoreError("invalid_record", "list limit must be between 1 and 200");
    const result = await this.client.query(`${CURRENT_SELECT} WHERE s.project_id = $1 ORDER BY s.updated_at DESC, s.source_id LIMIT $2`, [projectId, limit]);
    return result.rows.map(pairFromRow);
  }

  async search(projectId: string, query: string, limit = 50): Promise<ResearchSourceSearchResult[]> {
    requiredString(projectId, "projectId");
    requiredString(query, "query");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ResearchSourceStoreError("invalid_record", "search limit must be between 1 and 100");
    const result = await this.client.query(
      `SELECT ${CURRENT_COLUMNS}, ts_rank_cd(r.search_vector, plainto_tsquery('simple', $2)) AS search_rank
       ${CURRENT_FROM}
       WHERE s.project_id = $1 AND r.search_vector @@ plainto_tsquery('simple', $2)
       ORDER BY search_rank DESC, s.updated_at DESC, s.source_id LIMIT $3`,
      [projectId, query.trim(), limit],
    );
    return result.rows.map((row) => ({ ...pairFromRow(row), rank: Number(row.search_rank) }));
  }

  async readText(projectId: string, sourceId: string, actorId: string): Promise<(ResearchSourceRecord & { text: string }) | undefined> {
    requiredString(actorId, "actorId");
    const record = await this.getCurrent(projectId, sourceId);
    if (record === undefined) return undefined;
    const blob = await new PostgresA26BlobStore(this.client).read({
      access: { actorId, projectId, capabilities: ["read"] },
      hash: record.revision.contentHash,
      expectedClass: "source",
      expectedScope: { class: "source", ownerKind: "research_source_revision", ownerRevisionId: record.revision.id },
      expectedMediaType: record.revision.mediaType,
      maxSizeBytes: 1_000_000,
      readAt: new Date().toISOString(),
    });
    if (blob === undefined) throw new ResearchSourceStoreError("corrupt_record", "Research source blob is missing");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes);
    } catch {
      throw new ResearchSourceStoreError("corrupt_record", "Research source blob is not valid UTF-8");
    }
    return { ...record, text };
  }
}
