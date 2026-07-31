import { createHash } from "node:crypto";

import {
  validateResearchFolderSynthesisAnalyses,
  validateResearchSourcePair,
  type ResearchFileRevision,
  type ResearchFolderSynthesisMemberAnalysis,
  type ResearchFolderSynthesisRevision,
  type ResearchSource,
  type ResearchSourceRecord,
  type ResearchSourceRevision,
  type ResearchSourceSearchResult,
  type ResearchWebPageRevision,
  type ResearchYouTubeTranscriptRevision,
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

export interface IngestResearchFileInput {
  source: ResearchSource;
  revision: ResearchFileRevision;
  actorId: string;
  idempotencyKey: string;
  bytes: Uint8Array;
}

export interface IngestResearchWebPageInput {
  source: ResearchSource;
  revision: ResearchWebPageRevision;
  actorId: string;
  idempotencyKey: string;
  bytes: Uint8Array;
  searchText: string;
}

export interface IngestResearchYouTubeTranscriptInput {
  source: ResearchSource;
  revision: ResearchYouTubeTranscriptRevision;
  actorId: string;
  idempotencyKey: string;
  preferredLanguage?: string;
  bytes: Uint8Array;
  searchText: string;
}

export interface IngestResearchFolderSynthesisInput {
  source: ResearchSource;
  revision: ResearchFolderSynthesisRevision;
  actorId: string;
  idempotencyKey: string;
  bytes: Uint8Array;
  searchText: string;
  analyses: ResearchFolderSynthesisMemberAnalysis[];
}

export interface FindResearchFolderSynthesisReplayInput {
  projectId: string;
  actorId: string;
  idempotencyKey: string;
  folderId: string;
  folderRevisionId: string;
  title: string;
  instructions: string;
  providerId: string;
  modelId?: string;
}

export type ResearchSourceContent = ResearchSourceRecord & { bytes: Uint8Array };

const RESEARCH_SOURCE_BLOB_MEDIA_TYPE = "text/plain;charset=utf-8";
const MAX_SEARCH_PROJECTION_CHARACTERS = 200_000;

interface ValidatedIngestInput {
  source: ResearchSource;
  revision: ResearchSourceRevision;
  actorId: string;
  idempotencyKey: string;
  bytes: Uint8Array;
  searchText: string;
  requestHash: string;
  analyses?: ResearchFolderSynthesisMemberAnalysis[];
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

export function researchSearchProjection(text: string): string {
  const projection = text.slice(0, MAX_SEARCH_PROJECTION_CHARACTERS);
  const finalCodeUnit = projection.charCodeAt(projection.length - 1);
  return finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? projection.slice(0, -1) : projection;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new ResearchSourceStoreError("invalid_record", `${path} must be a non-empty string`);
  return value;
}

function validateInitialPair(
  sourceValue: unknown,
  revisionValue: unknown,
  actorValue: unknown,
  idempotencyValue: unknown,
): ResearchSourceRecord & { actorId: string; idempotencyKey: string } {
  let pair: ResearchSourceRecord;
  try {
    pair = validateResearchSourcePair(sourceValue, revisionValue);
  } catch (error) {
    throw new ResearchSourceStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
  const actorId = requiredString(actorValue, "actorId");
  const idempotencyKey = requiredString(idempotencyValue, "idempotencyKey");
  if (pair.source.createdBy !== actorId || pair.revision.createdBy !== actorId) throw new ResearchSourceStoreError("invalid_record", "Research source ownership must match the trusted actor");
  if (pair.source.currentRevisionNumber !== 1 || pair.revision.revisionNumber !== 1) throw new ResearchSourceStoreError("invalid_record", "Research source ingestion must create revision 1");
  if (pair.source.createdAt !== pair.source.updatedAt || pair.source.createdAt !== pair.revision.createdAt) throw new ResearchSourceStoreError("invalid_record", "Initial source timestamps must match");
  return { ...pair, actorId, idempotencyKey };
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ResearchSourceStoreError("invalid_record", "Research source bytes must be valid UTF-8");
  }
}

function validateNoteInput(raw: IngestResearchNoteInput): ValidatedIngestInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ResearchSourceStoreError("invalid_record", "Research source input must be an object");
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "text"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  const pair = validateInitialPair(raw.source, raw.revision, raw.actorId, raw.idempotencyKey);
  if (pair.source.kind !== "note" || pair.revision.kind !== "note") throw new ResearchSourceStoreError("invalid_record", "Note ingestion requires a Note source and revision");
  if (typeof raw.text !== "string" || raw.text.trim().length === 0) throw new ResearchSourceStoreError("invalid_record", "Note text must be non-empty");
  const bytes = new TextEncoder().encode(raw.text);
  if (bytes.byteLength > 1_000_000) throw new ResearchSourceStoreError("invalid_record", "Note text exceeds the 1 MB ingestion bound");
  if (pair.revision.sizeBytes !== bytes.byteLength || pair.revision.contentHash !== bytesHash(bytes)) throw new ResearchSourceStoreError("invalid_record", "Note bytes do not match revision metadata");
  if (pair.revision.searchExcerpt !== researchNoteExcerpt(raw.text)) throw new ResearchSourceStoreError("invalid_record", "Note search excerpt is not canonical");
  return {
    ...pair,
    bytes,
    searchText: raw.text,
    requestHash: noteRequestHash({ ...raw, ...pair }),
  };
}

function noteRequestHash(input: IngestResearchNoteInput): string {
  return digest({ projectId: input.source.projectId, actorId: input.actorId, kind: "note", title: input.source.title, text: input.text });
}

function validateFileInput(raw: IngestResearchFileInput): ValidatedIngestInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ResearchSourceStoreError("invalid_record", "Research source input must be an object");
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "bytes"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  const pair = validateInitialPair(raw.source, raw.revision, raw.actorId, raw.idempotencyKey);
  if (pair.source.kind !== "file" || pair.revision.kind !== "file") throw new ResearchSourceStoreError("invalid_record", "File ingestion requires a File source and revision");
  if (!(raw.bytes instanceof Uint8Array)) throw new ResearchSourceStoreError("invalid_record", "File bytes must be a Uint8Array");
  const bytes = new Uint8Array(raw.bytes);
  if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1_024 * 1_024) throw new ResearchSourceStoreError("invalid_record", "File bytes must be between 1 byte and 5 MB");
  const searchText = decodeUtf8(bytes);
  if (pair.source.title !== pair.revision.fileName || pair.revision.title !== pair.revision.fileName) throw new ResearchSourceStoreError("invalid_record", "File title must match its original file name");
  if (pair.revision.sizeBytes !== bytes.byteLength || pair.revision.contentHash !== bytesHash(bytes)) throw new ResearchSourceStoreError("invalid_record", "File bytes do not match revision metadata");
  if (pair.revision.searchExcerpt !== researchNoteExcerpt(searchText)) throw new ResearchSourceStoreError("invalid_record", "File search excerpt is not canonical");
  return {
    ...pair,
    bytes,
    searchText,
    requestHash: digest({
      projectId: pair.source.projectId,
      actorId: pair.actorId,
      kind: "file",
      fileName: pair.revision.fileName,
      mediaType: pair.revision.mediaType,
      contentHash: pair.revision.contentHash,
    }),
  };
}

function validateWebPageInput(raw: IngestResearchWebPageInput): ValidatedIngestInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ResearchSourceStoreError("invalid_record", "Research source input must be an object");
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "bytes", "searchText"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  const pair = validateInitialPair(raw.source, raw.revision, raw.actorId, raw.idempotencyKey);
  if (pair.source.kind !== "web_page" || pair.revision.kind !== "web_page") throw new ResearchSourceStoreError("invalid_record", "Web Page ingestion requires a Web Page source and revision");
  if (!(raw.bytes instanceof Uint8Array)) throw new ResearchSourceStoreError("invalid_record", "Web Page bytes must be a Uint8Array");
  const bytes = new Uint8Array(raw.bytes);
  if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1_024 * 1_024) throw new ResearchSourceStoreError("invalid_record", "Web Page bytes must be between 1 byte and 5 MB");
  decodeUtf8(bytes);
  const searchText = requiredString(raw.searchText, "searchText");
  if (pair.source.title !== pair.revision.title) throw new ResearchSourceStoreError("invalid_record", "Web Page source and revision titles must match");
  if (pair.revision.retrievedAt !== pair.revision.createdAt) throw new ResearchSourceStoreError("invalid_record", "Web Page retrieval and revision timestamps must match");
  if (pair.revision.sizeBytes !== bytes.byteLength || pair.revision.contentHash !== bytesHash(bytes)) throw new ResearchSourceStoreError("invalid_record", "Web Page bytes do not match revision metadata");
  if (pair.revision.searchExcerpt !== researchNoteExcerpt(searchText)) throw new ResearchSourceStoreError("invalid_record", "Web Page search excerpt is not canonical");
  return {
    ...pair,
    bytes,
    searchText,
    requestHash: digest({
      projectId: pair.source.projectId,
      actorId: pair.actorId,
      kind: "web_page",
      requestedUrl: pair.revision.requestedUrl,
    }),
  };
}

function validateYouTubeInput(raw: IngestResearchYouTubeTranscriptInput): ValidatedIngestInput {
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "preferredLanguage", "bytes", "searchText"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  const pair = validateInitialPair(raw.source, raw.revision, raw.actorId, raw.idempotencyKey);
  if (pair.source.kind !== "youtube_transcript" || pair.revision.kind !== "youtube_transcript") throw new ResearchSourceStoreError("invalid_record", "YouTube ingestion requires a YouTube transcript source and revision");
  if (!(raw.bytes instanceof Uint8Array)) throw new ResearchSourceStoreError("invalid_record", "YouTube transcript bytes must be a Uint8Array");
  const bytes = new Uint8Array(raw.bytes);
  const text = decodeUtf8(bytes);
  if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1_024 * 1_024 || text.trim().length === 0) throw new ResearchSourceStoreError("invalid_record", "YouTube transcript must contain at most 5 MiB of UTF-8 text");
  const searchText = requiredString(raw.searchText, "searchText");
  if (pair.source.title !== pair.revision.title || pair.revision.retrievedAt !== pair.revision.createdAt) throw new ResearchSourceStoreError("invalid_record", "YouTube transcript metadata is inconsistent");
  if (pair.revision.sizeBytes !== bytes.byteLength || pair.revision.contentHash !== bytesHash(bytes) || pair.revision.searchExcerpt !== researchNoteExcerpt(searchText)) throw new ResearchSourceStoreError("invalid_record", "YouTube transcript bytes or search metadata do not match");
  return { ...pair, bytes, searchText, requestHash: digest({ projectId: pair.source.projectId, actorId: pair.actorId, kind: "youtube_transcript", videoId: pair.revision.videoId, preferredLanguage: raw.preferredLanguage ?? null }) };
}

function folderSynthesisRequestHash(input: Omit<FindResearchFolderSynthesisReplayInput, "idempotencyKey">): string {
  return digest({
    projectId: input.projectId,
    actorId: input.actorId,
    kind: "folder_synthesis",
    folderId: input.folderId,
    folderRevisionId: input.folderRevisionId,
    title: input.title,
    instructions: input.instructions,
    providerId: input.providerId,
    modelId: input.modelId ?? null,
  });
}

function validateFolderSynthesisInput(raw: IngestResearchFolderSynthesisInput): ValidatedIngestInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ResearchSourceStoreError("invalid_record", "Research source input must be an object");
  }
  const allowed = new Set(["source", "revision", "actorId", "idempotencyKey", "bytes", "searchText", "analyses"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) {
    throw new ResearchSourceStoreError("invalid_record", "Research source input is not closed");
  }
  const pair = validateInitialPair(raw.source, raw.revision, raw.actorId, raw.idempotencyKey);
  if (pair.source.kind !== "folder_synthesis" || pair.revision.kind !== "folder_synthesis") {
    throw new ResearchSourceStoreError("invalid_record", "Folder Synthesis ingestion requires matching source provenance");
  }
  if (!(raw.bytes instanceof Uint8Array)) {
    throw new ResearchSourceStoreError("invalid_record", "Folder Synthesis bytes must be a Uint8Array");
  }
  const bytes = new Uint8Array(raw.bytes);
  const outputText = decodeUtf8(bytes);
  if (bytes.byteLength === 0 || bytes.byteLength > 1_000_000 || outputText.trim().length === 0) {
    throw new ResearchSourceStoreError("invalid_record", "Folder Synthesis must contain at most 1 MB of UTF-8 Markdown");
  }
  const searchText = requiredString(raw.searchText, "searchText");
  if (searchText !== outputText) {
    throw new ResearchSourceStoreError("invalid_record", "Folder Synthesis search text must equal the stored output");
  }
  if (
    pair.source.title !== pair.revision.title
    || pair.revision.sizeBytes !== bytes.byteLength
    || pair.revision.contentHash !== bytesHash(bytes)
    || pair.revision.searchExcerpt !== researchNoteExcerpt(searchText)
  ) {
    throw new ResearchSourceStoreError("invalid_record", "Folder Synthesis output metadata is inconsistent");
  }
  let analyses: ResearchFolderSynthesisMemberAnalysis[];
  try {
    analyses = validateResearchFolderSynthesisAnalyses(raw.analyses);
  } catch (error) {
    throw new ResearchSourceStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
  return {
    ...pair,
    bytes,
    searchText,
    analyses,
    requestHash: folderSynthesisRequestHash({
      projectId: pair.source.projectId,
      actorId: pair.actorId,
      folderId: pair.revision.folderId,
      folderRevisionId: pair.revision.folderRevisionId,
      title: pair.revision.title,
      instructions: pair.revision.instructions,
      providerId: pair.revision.providerId,
      ...(pair.revision.modelId === undefined ? {} : { modelId: pair.revision.modelId }),
    }),
  };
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
    kind: String(row.source_kind) as ResearchSource["kind"],
    title: String(row.source_title),
    currentRevisionId: String(row.current_revision_id),
    currentRevisionNumber: int8ToSafeNumber(row.current_revision_number, "research_source.current_revision_number"),
    createdBy: String(row.source_created_by),
    createdAt: timestamp(row.source_created_at, "research_source.created_at"),
    updatedAt: timestamp(row.source_updated_at, "research_source.updated_at"),
  };
  const revision = {
    id: String(row.revision_id),
    sourceId: String(row.source_id),
    projectId: String(row.project_id),
    revisionNumber: int8ToSafeNumber(row.revision_number, "research_source_revision.revision_number"),
    ...(row.parent_revision_id === null || row.parent_revision_id === undefined ? {} : { parentRevisionId: String(row.parent_revision_id) }),
    kind: String(row.revision_kind),
    title: String(row.revision_title),
    ...(row.file_name === null || row.file_name === undefined ? {} : { fileName: String(row.file_name) }),
    ...(row.requested_url === null || row.requested_url === undefined ? {} : { requestedUrl: String(row.requested_url) }),
    ...(row.resolved_url === null || row.resolved_url === undefined ? {} : { resolvedUrl: String(row.resolved_url) }),
    ...(row.retrieved_at === null || row.retrieved_at === undefined ? {} : { retrievedAt: timestamp(row.retrieved_at, "research_source_revision.retrieved_at") }),
    ...(row.video_id === null || row.video_id === undefined ? {} : { videoId: String(row.video_id), videoUrl: String(row.video_url), transcriptLanguage: String(row.transcript_language), transcriptKind: String(row.transcript_kind) }),
    ...(row.folder_id === null || row.folder_id === undefined ? {} : {
      folderId: String(row.folder_id),
      folderRevisionId: String(row.folder_revision_id),
      instructions: String(row.synthesis_instructions),
      providerId: String(row.synthesis_provider_id),
      ...(row.synthesis_model_id === null || row.synthesis_model_id === undefined
        ? {}
        : { modelId: String(row.synthesis_model_id) }),
    }),
    contentHash: String(row.content_hash),
    mediaType: String(row.media_type),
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
  r.title AS revision_title, r.file_name, r.requested_url, r.resolved_url, r.retrieved_at,
  r.video_id, r.video_url, r.transcript_language, r.transcript_kind,
  r.folder_id, r.folder_revision_id, r.synthesis_instructions, r.synthesis_provider_id, r.synthesis_model_id,
  r.content_hash, r.media_type, r.size_bytes, r.search_excerpt,
  r.created_by AS revision_created_by, r.created_at AS revision_created_at`;
const CURRENT_FROM = `FROM research_source s
 JOIN research_source_revision r
   ON r.project_id = s.project_id AND r.source_id = s.source_id
  AND r.revision_id = s.current_revision_id AND r.revision_number = s.current_revision_number`;
const CURRENT_SELECT = `SELECT ${CURRENT_COLUMNS} ${CURRENT_FROM}`;
const EXACT_REVISION_SELECT = `SELECT r.project_id, r.source_id, r.kind AS source_kind, r.title AS source_title,
  r.revision_id AS current_revision_id, r.revision_number AS current_revision_number,
  s.created_by AS source_created_by, s.created_at AS source_created_at, s.updated_at AS source_updated_at,
  r.revision_id, r.revision_number, r.parent_revision_id, r.kind AS revision_kind,
  r.title AS revision_title, r.file_name, r.requested_url, r.resolved_url, r.retrieved_at,
  r.video_id, r.video_url, r.transcript_language, r.transcript_kind,
  r.folder_id, r.folder_revision_id, r.synthesis_instructions, r.synthesis_provider_id, r.synthesis_model_id,
  r.content_hash, r.media_type, r.size_bytes, r.search_excerpt,
  r.created_by AS revision_created_by, r.created_at AS revision_created_at
  FROM research_source s JOIN research_source_revision r
    ON r.project_id = s.project_id AND r.source_id = s.source_id
  WHERE r.project_id = $1 AND r.source_id = $2 AND r.revision_id = $3`;

async function current(tx: SqlExecutor, projectId: string, sourceId: string): Promise<ResearchSourceRecord | undefined> {
  const result = await tx.query(`${CURRENT_SELECT} WHERE s.project_id = $1 AND s.source_id = $2`, [projectId, sourceId]);
  return result.rows[0] === undefined ? undefined : pairFromRow(result.rows[0]);
}

async function contentForRecord(
  client: SqlClient,
  record: ResearchSourceRecord,
  actorId: string,
): Promise<ResearchSourceContent> {
  const blob = await new PostgresA26BlobStore(client).read({
    access: { actorId, projectId: record.source.projectId, capabilities: ["read"] },
    hash: record.revision.contentHash,
    expectedClass: "source",
    expectedScope: { class: "source", ownerKind: "research_source_revision", ownerRevisionId: record.revision.id },
    expectedMediaType: RESEARCH_SOURCE_BLOB_MEDIA_TYPE,
    maxSizeBytes: 5 * 1_024 * 1_024,
    readAt: new Date().toISOString(),
  });
  if (blob === undefined) throw new ResearchSourceStoreError("corrupt_record", "Research source blob is missing");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes);
  } catch {
    throw new ResearchSourceStoreError("corrupt_record", "Research source blob is not valid UTF-8");
  }
  return { ...record, bytes: new Uint8Array(blob.bytes) };
}

export class PostgresResearchSourceStore {
  constructor(private readonly client: SqlClient) {}

  async ingestNote(raw: IngestResearchNoteInput): Promise<ResearchSourceRecord> {
    return this.ingest(validateNoteInput(raw));
  }

  async ingestFile(raw: IngestResearchFileInput): Promise<ResearchSourceRecord> {
    return this.ingest(validateFileInput(raw));
  }

  async ingestWebPage(raw: IngestResearchWebPageInput): Promise<ResearchSourceRecord> {
    return this.ingest(validateWebPageInput(raw));
  }

  async ingestYouTubeTranscript(raw: IngestResearchYouTubeTranscriptInput): Promise<ResearchSourceRecord> {
    return this.ingest(validateYouTubeInput(raw));
  }

  async ingestFolderSynthesis(raw: IngestResearchFolderSynthesisInput): Promise<ResearchSourceRecord> {
    return this.ingest(validateFolderSynthesisInput(raw));
  }

  async findFolderSynthesisReplay(
    raw: FindResearchFolderSynthesisReplayInput,
  ): Promise<ResearchSourceRecord | undefined> {
    const projectId = requiredString(raw.projectId, "projectId");
    const actorId = requiredString(raw.actorId, "actorId");
    const idempotencyKey = requiredString(raw.idempotencyKey, "idempotencyKey");
    const expectedHash = folderSynthesisRequestHash({
      projectId,
      actorId,
      folderId: requiredString(raw.folderId, "folderId"),
      folderRevisionId: requiredString(raw.folderRevisionId, "folderRevisionId"),
      title: requiredString(raw.title, "title"),
      instructions: requiredString(raw.instructions, "instructions"),
      providerId: requiredString(raw.providerId, "providerId"),
      ...(raw.modelId === undefined ? {} : { modelId: requiredString(raw.modelId, "modelId") }),
    });
    const replay = await this.client.query(
      `SELECT request_hash, source_id, revision_id FROM research_source_ingest_idempotency
       WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
      [projectId, actorId, idempotencyKey],
    );
    const row = replay.rows[0];
    if (row === undefined) return undefined;
    if (row.request_hash !== expectedHash) {
      throw new ResearchSourceStoreError("conflicting_record", "Research source idempotency key was reused with different content");
    }
    const durable = await current(this.client, projectId, String(row.source_id));
    if (
      durable === undefined
      || durable.revision.id !== String(row.revision_id)
      || durable.revision.kind !== "folder_synthesis"
    ) {
      throw new ResearchSourceStoreError("corrupt_record", "Folder Synthesis replay target is missing");
    }
    return durable;
  }

  private async ingest(input: ValidatedIngestInput): Promise<ResearchSourceRecord> {
    const semanticHash = input.requestHash;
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
      if (input.analyses !== undefined && input.revision.kind === "folder_synthesis") {
        const folderMembers = await tx.query(
          `SELECT COUNT(*)::int AS count FROM research_folder_member
           WHERE project_id = $1 AND folder_revision_id = $2`,
          [input.source.projectId, input.revision.folderRevisionId],
        );
        if (Number(folderMembers.rows[0]?.count) !== input.analyses.length) {
          throw new ResearchSourceStoreError(
            "invalid_record",
            "Folder Synthesis must analyze every member of the pinned Folder revision",
          );
        }
      }
      const collision = await tx.query(
        `SELECT EXISTS (SELECT 1 FROM research_source WHERE project_id = $1 AND source_id = $2) AS source_exists,
                EXISTS (SELECT 1 FROM research_source_revision WHERE project_id = $1 AND revision_id = $3) AS revision_exists`,
        [input.source.projectId, input.source.id, input.revision.id],
      );
      if (collision.rows[0]?.source_exists === true || collision.rows[0]?.revision_exists === true) throw new ResearchSourceStoreError("conflicting_record", "Research source identity already exists");
      await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({
        access: { actorId: input.actorId, projectId: input.source.projectId, capabilities: ["write"] },
        expectedHash: input.revision.contentHash,
        class: "source",
        scope: { class: "source", ownerKind: "research_source_revision", ownerRevisionId: input.revision.id },
        mediaType: RESEARCH_SOURCE_BLOB_MEDIA_TYPE,
        retention: { kind: "referenced" },
        bytes: input.bytes,
      });
      await tx.query(
        `INSERT INTO research_source
         (project_id, source_id, kind, title, current_revision_id, current_revision_number, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [input.source.projectId, input.source.id, input.source.kind, input.source.title, input.source.currentRevisionId, input.source.currentRevisionNumber, input.source.createdBy, input.source.createdAt, input.source.updatedAt],
      );
      await tx.query(
        `INSERT INTO research_source_revision
         (project_id, source_id, revision_id, revision_number, parent_revision_id, kind, title, file_name,
          requested_url, resolved_url, retrieved_at, video_id, video_url, transcript_language, transcript_kind,
          folder_id, folder_revision_id, synthesis_instructions, synthesis_provider_id, synthesis_model_id,
          content_hash, media_type, size_bytes, search_excerpt, search_vector, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,to_tsvector('simple', $25),$26,$27)`,
        [
          input.revision.projectId,
          input.revision.sourceId,
          input.revision.id,
          input.revision.revisionNumber,
          input.revision.parentRevisionId ?? null,
          input.revision.kind,
          input.revision.title,
          input.revision.kind === "file" ? input.revision.fileName : null,
          input.revision.kind === "web_page" ? input.revision.requestedUrl : null,
          input.revision.kind === "web_page" ? input.revision.resolvedUrl : null,
          input.revision.kind === "web_page" || input.revision.kind === "youtube_transcript"
            ? input.revision.retrievedAt
            : null,
          input.revision.kind === "youtube_transcript" ? input.revision.videoId : null,
          input.revision.kind === "youtube_transcript" ? input.revision.videoUrl : null,
          input.revision.kind === "youtube_transcript" ? input.revision.transcriptLanguage : null,
          input.revision.kind === "youtube_transcript" ? input.revision.transcriptKind : null,
          input.revision.kind === "folder_synthesis" ? input.revision.folderId : null,
          input.revision.kind === "folder_synthesis" ? input.revision.folderRevisionId : null,
          input.revision.kind === "folder_synthesis" ? input.revision.instructions : null,
          input.revision.kind === "folder_synthesis" ? input.revision.providerId : null,
          input.revision.kind === "folder_synthesis" ? input.revision.modelId ?? null : null,
          input.revision.contentHash,
          input.revision.mediaType,
          input.revision.sizeBytes,
          input.revision.searchExcerpt,
          `${input.revision.title}\n${researchSearchProjection(input.searchText)}`,
          input.revision.createdBy,
          input.revision.createdAt,
        ],
      );
      for (const analysis of input.analyses ?? []) {
        const inserted = await tx.query(
          `INSERT INTO research_folder_synthesis_member
           (project_id, synthesis_revision_id, folder_revision_id, ordinal, source_id, source_revision_id,
            file_name, content_hash, input_characters, processed_characters, truncated, summary)
           SELECT $1,$2,$3,ordinal,source_id,source_revision_id,file_name,content_hash,$8,$9,$10,$11
           FROM research_folder_member
           WHERE project_id=$1 AND folder_revision_id=$3 AND ordinal=$4 AND source_id=$5
             AND source_revision_id=$6 AND file_name=$7 AND content_hash=$12`,
          [
            input.source.projectId,
            input.revision.id,
            input.revision.kind === "folder_synthesis" ? input.revision.folderRevisionId : "",
            analysis.ordinal,
            analysis.sourceId,
            analysis.sourceRevisionId,
            analysis.fileName,
            analysis.inputCharacters,
            analysis.processedCharacters,
            analysis.truncated,
            analysis.summary,
            analysis.contentHash,
          ],
        );
        if (inserted.rowCount !== 1) {
          throw new ResearchSourceStoreError(
            "invalid_record",
            `Folder Synthesis member ${analysis.ordinal} does not match the pinned Folder revision`,
          );
        }
      }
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

  async listFolderSyntheses(
    projectId: string,
    folderId: string,
    limit = 100,
  ): Promise<ResearchSourceRecord[]> {
    requiredString(projectId, "projectId");
    requiredString(folderId, "folderId");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new ResearchSourceStoreError("invalid_record", "list limit must be between 1 and 200");
    }
    const result = await this.client.query(
      `${CURRENT_SELECT}
       WHERE s.project_id = $1 AND r.kind = 'folder_synthesis' AND r.folder_id = $2
       ORDER BY s.updated_at DESC, s.source_id LIMIT $3`,
      [projectId, folderId, limit],
    );
    return result.rows.map(pairFromRow);
  }

  async listFolderSynthesisAnalyses(
    projectId: string,
    synthesisRevisionId: string,
  ): Promise<ResearchFolderSynthesisMemberAnalysis[]> {
    requiredString(projectId, "projectId");
    requiredString(synthesisRevisionId, "synthesisRevisionId");
    const result = await this.client.query(
      `SELECT ordinal, source_id, source_revision_id, file_name, content_hash, input_characters,
              processed_characters, truncated, summary
       FROM research_folder_synthesis_member
       WHERE project_id = $1 AND synthesis_revision_id = $2 ORDER BY ordinal`,
      [projectId, synthesisRevisionId],
    );
    try {
      return validateResearchFolderSynthesisAnalyses(result.rows.map((row) => ({
        ordinal: Number(row.ordinal),
        sourceId: String(row.source_id),
        sourceRevisionId: String(row.source_revision_id),
        fileName: String(row.file_name),
        contentHash: String(row.content_hash),
        inputCharacters: int8ToSafeNumber(row.input_characters, "research_folder_synthesis_member.input_characters"),
        processedCharacters: int8ToSafeNumber(row.processed_characters, "research_folder_synthesis_member.processed_characters"),
        truncated: row.truncated,
        summary: String(row.summary),
      })));
    } catch (error) {
      throw new ResearchSourceStoreError("corrupt_record", error instanceof Error ? error.message : String(error));
    }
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

  async readContent(projectId: string, sourceId: string, actorId: string): Promise<ResearchSourceContent | undefined> {
    requiredString(actorId, "actorId");
    const record = await this.getCurrent(projectId, sourceId);
    if (record === undefined) return undefined;
    return contentForRecord(this.client, record, actorId);
  }

  async readRevisionContent(
    projectId: string,
    sourceId: string,
    revisionId: string,
    actorId: string,
  ): Promise<ResearchSourceContent | undefined> {
    requiredString(projectId, "projectId");
    requiredString(sourceId, "sourceId");
    requiredString(revisionId, "revisionId");
    requiredString(actorId, "actorId");
    const result = await this.client.query(EXACT_REVISION_SELECT, [projectId, sourceId, revisionId]);
    if (result.rows[0] === undefined) return undefined;
    return contentForRecord(this.client, pairFromRow(result.rows[0]), actorId);
  }

  async readText(projectId: string, sourceId: string, actorId: string): Promise<(ResearchSourceRecord & { text: string }) | undefined> {
    const content = await this.readContent(projectId, sourceId, actorId);
    if (content === undefined) return undefined;
    if (content.revision.kind !== "note") throw new ResearchSourceStoreError("invalid_record", "Research source is not a Note");
    return {
      source: content.source,
      revision: content.revision,
      text: new TextDecoder().decode(content.bytes),
    };
  }
}
