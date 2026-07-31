import { createHash } from "node:crypto";

import {
  RESEARCH_FILE_MEDIA_TYPES,
  type ResearchFileMediaType,
  type ResearchSourceRecord,
  type ResearchSourceSearchResult,
} from "@societas/research-sources";
import {
  ResearchSourceStoreError,
  researchNoteExcerpt,
  type IngestResearchFileInput,
  type IngestResearchNoteInput,
  type IngestResearchWebPageInput,
  type IngestResearchYouTubeTranscriptInput,
  type ResearchSourceContent,
} from "@societas/persistence-postgres";
import { ResearchUrlImportError, SafeHttpResearchUrlImporter, type ResearchUrlImporter } from "./research-url-importer.js";
import { DirectYouTubeTranscriptImporter, YouTubeTranscriptImportError, type YouTubeTranscriptImporter } from "./youtube-transcript-importer.js";

export interface ResearchSourcePort {
  ingestNote(input: IngestResearchNoteInput): Promise<ResearchSourceRecord>;
  ingestFile(input: IngestResearchFileInput): Promise<ResearchSourceRecord>;
  ingestWebPage(input: IngestResearchWebPageInput): Promise<ResearchSourceRecord>;
  ingestYouTubeTranscript(input: IngestResearchYouTubeTranscriptInput): Promise<ResearchSourceRecord>;
  list(projectId: string, limit?: number): Promise<ResearchSourceRecord[]>;
  search(projectId: string, query: string, limit?: number): Promise<ResearchSourceSearchResult[]>;
  readContent(projectId: string, sourceId: string, actorId: string): Promise<ResearchSourceContent | undefined>;
}

export interface ResearchSourceHandlerConfig {
  projectId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
  now(): string;
  newId(): string;
}

type HandlerResponse = { statusCode: number; body: unknown };
type ParsedRoute = { projectId: string; sourceId?: string; query?: string; limit?: number };

class ResearchSourceRequestError extends Error {}

function rejection(statusCode: number, code: string, message: string): HandlerResponse {
  return { statusCode, body: { rejection: { code, message } } };
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ResearchSourceRequestError(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  const unexpected = Object.keys(value).find((field) => !fields.includes(field));
  if (unexpected !== undefined) throw new ResearchSourceRequestError(`${path}.${unexpected} is not allowed`);
}

function requiredString(value: unknown, path: string, maximum: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) throw new ResearchSourceRequestError(`${path} must be a non-empty string of at most ${maximum} characters`);
  return value;
}

function parsedRoute(path: string): ParsedRoute | undefined {
  let url: URL;
  try {
    url = new URL(path, "http://canvas.local");
  } catch {
    return undefined;
  }
  const match = /^\/api\/projects\/([^/]+)\/research-sources(?:\/([^/]+))?$/u.exec(url.pathname);
  if (match === null) return undefined;
  try {
    const projectId = decodeURIComponent(match[1]!);
    const sourceId = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
    if (projectId.length === 0 || sourceId === "") return undefined;
    const query = url.searchParams.get("query")?.trim() || undefined;
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? undefined : Number(rawLimit);
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)) return undefined;
    return { projectId, ...(sourceId === undefined ? {} : { sourceId }), ...(query === undefined ? {} : { query }), ...(limit === undefined ? {} : { limit }) };
  } catch {
    return undefined;
  }
}

function contentHash(text: string): string {
  return `sha256:${createHash("sha256").update(new TextEncoder().encode(text)).digest("hex")}`;
}

function bytesHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function canonicalBase64(value: unknown, path: string): Uint8Array {
  const encoded = requiredString(value, path, 7_000_000);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
    throw new ResearchSourceRequestError(`${path} must be canonical base64`);
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new ResearchSourceRequestError(`${path} must be canonical base64`);
  return new Uint8Array(bytes);
}

function utf8Text(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ResearchSourceRequestError(`${path} must encode valid UTF-8 text`);
  }
}

function fileMediaType(value: unknown): ResearchFileMediaType | undefined {
  return typeof value === "string" && RESEARCH_FILE_MEDIA_TYPES.includes(value as ResearchFileMediaType)
    ? value as ResearchFileMediaType
    : undefined;
}

export function createResearchSourceHandler(
  port: ResearchSourcePort,
  config: ResearchSourceHandlerConfig,
  urlImporter: ResearchUrlImporter = new SafeHttpResearchUrlImporter(),
  youtubeImporter: YouTubeTranscriptImporter = new DirectYouTubeTranscriptImporter(),
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    try {
      const request = record(raw, "request");
      exact(request, ["method", "path", "body"], "request");
      const method = requiredString(request["method"], "request.method", 12);
      const path = requiredString(request["path"], "request.path", 2_048);
      const route = parsedRoute(path);
      if (route === undefined || route.projectId !== config.projectId || !config.authorizeProject(route.projectId)) {
        return rejection(404, "research_source_not_found", "Research source was not found");
      }
      if (method === "GET") {
        if (request["body"] !== undefined) return rejection(400, "invalid_research_source_request", "GET requests cannot contain a body");
        if (route.sourceId !== undefined) {
          const content = await port.readContent(route.projectId, route.sourceId, config.actorId);
          if (content === undefined) return rejection(404, "research_source_not_found", "Research source was not found");
          if (content.revision.kind === "note") {
            return { statusCode: 200, body: { source: content.source, revision: content.revision, text: utf8Text(content.bytes, "Research source bytes") } };
          }
          return {
            statusCode: 200,
            body: {
              source: content.source,
              revision: content.revision,
              contentBase64: Buffer.from(content.bytes).toString("base64"),
            },
          };
        }
        const sources = route.query === undefined
          ? await port.list(route.projectId, route.limit)
          : await port.search(route.projectId, route.query, route.limit === undefined ? undefined : Math.min(route.limit, 100));
        return { statusCode: 200, body: { sources } };
      }
      if (method !== "POST" || route.sourceId !== undefined) return rejection(405, "method_not_allowed", "Research sources support collection POST and GET reads");
      const body = record(request["body"], "request.body");
      if (body["kind"] !== "note" && body["kind"] !== "file" && body["kind"] !== "web_page" && body["kind"] !== "youtube_transcript") {
        return rejection(422, "research_source_kind_unsupported", "Research source kind is unsupported");
      }
      if (body["kind"] === "note") {
        exact(body, ["kind", "title", "text", "idempotencyKey"], "request.body");
        const title = requiredString(body["title"], "request.body.title", 120).trim();
        const text = requiredString(body["text"], "request.body.text", 1_000_000);
        const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey", 240).trim();
        const bytes = new TextEncoder().encode(text);
        const createdAt = config.now();
        const sourceId = config.newId();
        const revisionId = config.newId();
        const source = await port.ingestNote({
          source: {
            id: sourceId,
            projectId: route.projectId,
            kind: "note",
            title,
            currentRevisionId: revisionId,
            currentRevisionNumber: 1,
            createdBy: config.actorId,
            createdAt,
            updatedAt: createdAt,
          },
          revision: {
            id: revisionId,
            sourceId,
            projectId: route.projectId,
            revisionNumber: 1,
            kind: "note",
            title,
            contentHash: contentHash(text),
            mediaType: "text/plain;charset=utf-8",
            sizeBytes: bytes.byteLength,
            searchExcerpt: researchNoteExcerpt(text),
            createdBy: config.actorId,
            createdAt,
          },
          actorId: config.actorId,
          idempotencyKey,
          text,
        });
        return { statusCode: 201, body: source };
      }
      if (body["kind"] === "file") {
        exact(body, ["kind", "fileName", "mediaType", "contentBase64", "idempotencyKey"], "request.body");
        const fileName = requiredString(body["fileName"], "request.body.fileName", 120).trim();
        const mediaType = fileMediaType(body["mediaType"]);
        if (mediaType === undefined) return rejection(422, "research_file_media_type_unsupported", "File ingestion supports plain text, Markdown, CSV, and JSON");
        const bytes = canonicalBase64(body["contentBase64"], "request.body.contentBase64");
        const searchableText = utf8Text(bytes, "request.body.contentBase64");
        const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey", 240).trim();
        const createdAt = config.now();
        const sourceId = config.newId();
        const revisionId = config.newId();
        const source = await port.ingestFile({
          source: {
            id: sourceId,
            projectId: route.projectId,
            kind: "file",
            title: fileName,
            currentRevisionId: revisionId,
            currentRevisionNumber: 1,
            createdBy: config.actorId,
            createdAt,
            updatedAt: createdAt,
          },
          revision: {
            id: revisionId,
            sourceId,
            projectId: route.projectId,
            revisionNumber: 1,
            kind: "file",
            title: fileName,
            fileName,
            contentHash: bytesHash(bytes),
            mediaType,
            sizeBytes: bytes.byteLength,
            searchExcerpt: researchNoteExcerpt(searchableText),
            createdBy: config.actorId,
            createdAt,
          },
          actorId: config.actorId,
          idempotencyKey,
          bytes,
        });
        return { statusCode: 201, body: source };
      }
      if (body["kind"] === "web_page") {
      exact(body, ["kind", "url", "idempotencyKey"], "request.body");
      const requestedUrl = requiredString(body["url"], "request.body.url", 2_048);
      const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey", 240).trim();
      const imported = await urlImporter.importWebPage(requestedUrl);
      const createdAt = config.now();
      const sourceId = config.newId();
      const revisionId = config.newId();
      const source = await port.ingestWebPage({
        source: {
          id: sourceId,
          projectId: route.projectId,
          kind: "web_page",
          title: imported.title,
          currentRevisionId: revisionId,
          currentRevisionNumber: 1,
          createdBy: config.actorId,
          createdAt,
          updatedAt: createdAt,
        },
        revision: {
          id: revisionId,
          sourceId,
          projectId: route.projectId,
          revisionNumber: 1,
          kind: "web_page",
          title: imported.title,
          requestedUrl: imported.requestedUrl,
          resolvedUrl: imported.resolvedUrl,
          retrievedAt: createdAt,
          contentHash: bytesHash(imported.bytes),
          mediaType: "text/html;charset=utf-8",
          sizeBytes: imported.bytes.byteLength,
          searchExcerpt: researchNoteExcerpt(imported.searchText),
          createdBy: config.actorId,
          createdAt,
        },
        actorId: config.actorId,
        idempotencyKey,
        bytes: imported.bytes,
        searchText: imported.searchText,
      });
      return { statusCode: 201, body: source };
      }
      exact(body, ["kind", "url", "language", "idempotencyKey"], "request.body");
      const requestedUrl = requiredString(body["url"], "request.body.url", 2_048);
      const language = body["language"] === undefined ? undefined : requiredString(body["language"], "request.body.language", 35);
      const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey", 240).trim();
      const imported = await youtubeImporter.importTranscript(requestedUrl, language);
      const createdAt = config.now();
      const sourceId = config.newId();
      const revisionId = config.newId();
      const source = await port.ingestYouTubeTranscript({
        source: { id: sourceId, projectId: route.projectId, kind: "youtube_transcript", title: imported.title, currentRevisionId: revisionId, currentRevisionNumber: 1, createdBy: config.actorId, createdAt, updatedAt: createdAt },
        revision: { id: revisionId, sourceId, projectId: route.projectId, revisionNumber: 1, kind: "youtube_transcript", title: imported.title, videoId: imported.videoId, videoUrl: imported.videoUrl, transcriptLanguage: imported.language, transcriptKind: imported.transcriptKind, retrievedAt: createdAt, contentHash: bytesHash(imported.bytes), mediaType: "text/plain;charset=utf-8", sizeBytes: imported.bytes.byteLength, searchExcerpt: researchNoteExcerpt(imported.searchText), createdBy: config.actorId, createdAt },
        actorId: config.actorId, idempotencyKey, ...(language === undefined ? {} : { preferredLanguage: language }), bytes: imported.bytes, searchText: imported.searchText,
      });
      return { statusCode: 201, body: source };
    } catch (error) {
      if (error instanceof ResearchSourceStoreError) {
        const status = error.code === "conflicting_record" ? 409 : error.code === "corrupt_record" ? 500 : 422;
        return rejection(status, `research_source_${error.code}`, error.message);
      }
      if (error instanceof ResearchUrlImportError) {
        const status = error.code === "invalid_url" ? 400
          : error.code === "response_too_large" ? 413
            : error.code === "fetch_failed" ? 502
              : 422;
        return rejection(status, `research_url_${error.code}`, error.message);
      }
      if (error instanceof YouTubeTranscriptImportError) return rejection(error.code === "invalid_url" ? 400 : 422, `research_youtube_${error.code}`, error.message);
      if (error instanceof ResearchSourceRequestError) return rejection(400, "invalid_research_source_request", error.message);
      throw error;
    }
  };
}
