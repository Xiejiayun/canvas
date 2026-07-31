import { createHash } from "node:crypto";

import type { ResearchSourceRecord, ResearchSourceSearchResult } from "@societas/research-sources";
import { ResearchSourceStoreError, researchNoteExcerpt, type IngestResearchNoteInput } from "@societas/persistence-postgres";

export interface ResearchSourcePort {
  ingestNote(input: IngestResearchNoteInput): Promise<ResearchSourceRecord>;
  list(projectId: string, limit?: number): Promise<ResearchSourceRecord[]>;
  search(projectId: string, query: string, limit?: number): Promise<ResearchSourceSearchResult[]>;
  readText(projectId: string, sourceId: string, actorId: string): Promise<(ResearchSourceRecord & { text: string }) | undefined>;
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

export function createResearchSourceHandler(port: ResearchSourcePort, config: ResearchSourceHandlerConfig) {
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
          const source = await port.readText(route.projectId, route.sourceId, config.actorId);
          return source === undefined ? rejection(404, "research_source_not_found", "Research source was not found") : { statusCode: 200, body: source };
        }
        const sources = route.query === undefined
          ? await port.list(route.projectId, route.limit)
          : await port.search(route.projectId, route.query, route.limit === undefined ? undefined : Math.min(route.limit, 100));
        return { statusCode: 200, body: { sources } };
      }
      if (method !== "POST" || route.sourceId !== undefined) return rejection(405, "method_not_allowed", "Research sources support collection POST and GET reads");
      const body = record(request["body"], "request.body");
      exact(body, ["kind", "title", "text", "idempotencyKey"], "request.body");
      if (body["kind"] !== "note") return rejection(422, "research_source_kind_unsupported", "Only Note ingestion is available in this batch");
      const title = requiredString(body["title"], "request.body.title", 120).trim();
      const text = requiredString(body["text"], "request.body.text", 1_000_000);
      const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey", 240).trim();
      const createdAt = config.now();
      const sourceId = config.newId();
      const revisionId = config.newId();
      const bytes = new TextEncoder().encode(text);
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
    } catch (error) {
      if (error instanceof ResearchSourceStoreError) {
        const status = error.code === "conflicting_record" ? 409 : error.code === "corrupt_record" ? 500 : 422;
        return rejection(status, `research_source_${error.code}`, error.message);
      }
      if (error instanceof ResearchSourceRequestError) return rejection(400, "invalid_research_source_request", error.message);
      throw error;
    }
  };
}
