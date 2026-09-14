import {
  CanvasCommentStoreError,
  type CanvasCommentAnchor,
  type CanvasCommentMutationResult,
  type CanvasCommentStatus,
  type CanvasCommentThread,
  type ChangeCanvasCommentStatusInput,
  type CreateCanvasCommentThreadInput,
  type MarkOrphanedCanvasCommentsInput,
  type ReplyCanvasCommentInput,
} from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";

export interface CanvasCommentPort {
  listThreads(tenantId: string, projectId: string, boardId?: string): Promise<CanvasCommentThread[]>;
  createThread(input: CreateCanvasCommentThreadInput): Promise<CanvasCommentMutationResult>;
  reply(input: ReplyCanvasCommentInput): Promise<CanvasCommentMutationResult>;
  changeStatus(input: ChangeCanvasCommentStatusInput): Promise<CanvasCommentMutationResult>;
  markMissingElementAnchorsOrphaned(input: MarkOrphanedCanvasCommentsInput): Promise<number>;
}

export interface CanvasCommentHandlerIdentitySource {
  now(): string;
  newId(): string;
}

export interface CanvasCommentHandlerConfig {
  tenantId: string;
  projectId: string;
  boardId?: string;
  getLiveElementIds(): Promise<readonly string[] | undefined>;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

type CommentRoute =
  | { kind: "threads"; projectId: string }
  | { kind: "reply"; projectId: string; threadId: string }
  | { kind: "status"; projectId: string; threadId: string };

const NO_STORE = { "cache-control": "no-store" } as const;

function rejection(statusCode: number, code: string, message: string, detail?: Record<string, unknown>): HandlerResponse {
  return {
    statusCode,
    body: { rejection: { code, message, ...(detail === undefined ? {} : { detail }) } },
    headers: NO_STORE,
  };
}

function envelope(raw: unknown): RequestEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => key !== "method" && key !== "path" && key !== "body")) return undefined;
  if (typeof value["method"] !== "string" || typeof value["path"] !== "string") return undefined;
  return {
    method: value["method"].toUpperCase(),
    path: value["path"],
    ...(value["body"] === undefined ? {} : { body: value["body"] }),
  };
}

function decoded(value: string): string | undefined {
  try {
    const result = decodeURIComponent(value);
    return result.length > 0 && result.length <= 240 && !result.includes("/") ? result : undefined;
  } catch {
    return undefined;
  }
}

function route(path: string): CommentRoute | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const match = /^\/api\/projects\/([^/]+)\/comments(?:\/([^/]+)\/(replies|status))?$/u.exec(pathname);
  const projectId = match?.[1] === undefined ? undefined : decoded(match[1]);
  if (match === null || projectId === undefined) return undefined;
  if (match[2] === undefined && match[3] === undefined) return { kind: "threads", projectId };
  const threadId = match[2] === undefined ? undefined : decoded(match[2]);
  if (threadId === undefined) return undefined;
  return match[3] === "replies"
    ? { kind: "reply", projectId, threadId }
    : match[3] === "status"
      ? { kind: "status", projectId, threadId }
      : undefined;
}

export function isCanvasCommentRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path) !== undefined) return true;
  return /^\/api\/projects\/[^/]+\/comments(?:\/|$)/u.test(request.path.split("?", 1)[0] ?? "");
}

function closedBody(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("Request body must be an object.");
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new TypeError("Request body contains an unsupported field.");
  }
  return value;
}

function text(value: unknown, field: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new TypeError(`${field} must be a bounded non-empty string.`);
  }
  return value.trim();
}

function coordinate(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < -1_000_000 || value > 1_000_000) {
    throw new TypeError(`${field} must be a finite canvas coordinate.`);
  }
  return value;
}

function anchor(raw: unknown): CanvasCommentAnchor {
  const value = closedBody(raw, ["kind", "elementId", "localPoint", "x", "y"]);
  if (value["kind"] === "coordinate") {
    if (value["elementId"] !== undefined || value["localPoint"] !== undefined) throw new TypeError("Coordinate anchors cannot include an element.");
    return { kind: "coordinate", x: coordinate(value["x"], "anchor.x"), y: coordinate(value["y"], "anchor.y") };
  }
  if (value["kind"] !== "element") throw new TypeError("anchor.kind must be element or coordinate.");
  if (value["x"] !== undefined || value["y"] !== undefined) throw new TypeError("Element anchors cannot include board coordinates.");
  const localPoint = value["localPoint"];
  if (localPoint === undefined) return { kind: "element", elementId: text(value["elementId"], "anchor.elementId") };
  const point = closedBody(localPoint, ["x", "y"]);
  return {
    kind: "element",
    elementId: text(value["elementId"], "anchor.elementId"),
    localPoint: { x: coordinate(point["x"], "anchor.localPoint.x"), y: coordinate(point["y"], "anchor.localPoint.y") },
  };
}

function status(value: unknown, field: string): CanvasCommentStatus {
  if (value !== "open" && value !== "resolved") throw new TypeError(`${field} must be open or resolved.`);
  return value;
}

function threadView(thread: CanvasCommentThread) {
  return {
    threadId: thread.threadId,
    anchor: thread.anchor,
    status: thread.status,
    orphaned: thread.orphaned,
    createdBy: thread.createdBy,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    ...(thread.resolvedBy === undefined ? {} : { resolvedBy: thread.resolvedBy }),
    ...(thread.resolvedAt === undefined ? {} : { resolvedAt: thread.resolvedAt }),
    messages: thread.messages,
  };
}

function commentPermission(access: ProjectAccess): HandlerResponse | undefined {
  return access.capabilities.comment
    ? undefined
    : rejection(403, "insufficient_project_role", "This workspace role cannot write comments.", {
        actualRole: access.role,
        requiredRoles: ["owner", "editor", "commenter"],
      });
}

function storeError(error: CanvasCommentStoreError): HandlerResponse {
  if (error.code === "missing_record") return rejection(404, "comment_not_found", error.message);
  if (error.code === "stale_status") return rejection(409, "comment_status_conflict", error.message, error.detail);
  if (error.code === "orphaned_thread") return rejection(409, "comment_anchor_orphaned", error.message);
  if (error.code === "conflicting_record") return rejection(409, "idempotency_conflict", error.message);
  return rejection(400, "invalid_comment", error.message, error.detail);
}

export function createCanvasCommentHandler(
  comments: CanvasCommentPort,
  config: CanvasCommentHandlerConfig,
  identitySource: CanvasCommentHandlerIdentitySource,
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    const request = envelope(raw);
    if (request === undefined) return rejection(400, "invalid_request", "Request envelope is invalid.");
    const target = route(request.path);
    if (target === undefined) return rejection(404, "resource_not_found", "Resource not found.");
    if (target.projectId !== config.projectId || access.projectId !== config.projectId) return rejection(404, "resource_not_found", "Resource not found.");
    try {
      if (target.kind === "threads" && request.method === "GET") {
        const liveElementIds = await config.getLiveElementIds();
        if (liveElementIds !== undefined) {
          await comments.markMissingElementAnchorsOrphaned({
            tenantId: config.tenantId,
            projectId: config.projectId,
            ...(config.boardId === undefined ? {} : { boardId: config.boardId }),
            liveElementIds,
            actor: { actorId: "system:board", displayName: "Canvas" },
            occurredAt: identitySource.now(),
            newEventId: identitySource.newId,
          });
        }
        return {
          statusCode: 200,
          body: { comments: (await comments.listThreads(config.tenantId, config.projectId, config.boardId)).map(threadView) },
          headers: NO_STORE,
        };
      }
      const permissionError = commentPermission(access);
      if (permissionError !== undefined) return permissionError;
      const actor = { actorId: identity.actorId, displayName: identity.displayName };
      if (target.kind === "threads") {
        if (request.method !== "POST") return rejection(405, "method_not_allowed", "Method not allowed.", { allowed: ["GET", "POST"] });
        const body = closedBody(request.body, ["anchor", "body", "idempotencyKey"]);
        const decodedAnchor = anchor(body["anchor"]);
        if (decodedAnchor.kind === "element") {
          const liveElementIds = await config.getLiveElementIds();
          if (liveElementIds === undefined || !liveElementIds.includes(decodedAnchor.elementId)) {
            return rejection(409, "comment_anchor_missing", "The selected canvas element no longer exists.", { elementId: decodedAnchor.elementId });
          }
        }
        const createdAt = identitySource.now();
        const result = await comments.createThread({
          tenantId: config.tenantId,
          projectId: config.projectId,
          ...(config.boardId === undefined ? {} : { boardId: config.boardId }),
          threadId: identitySource.newId(),
          messageId: identitySource.newId(),
          eventId: identitySource.newId(),
          actor,
          anchor: decodedAnchor,
          body: text(body["body"], "body", 4_000),
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          createdAt,
        });
        return { statusCode: result.replayed ? 200 : 201, body: { comment: threadView(result.thread), replayed: result.replayed }, headers: NO_STORE };
      }
      if (request.method !== "POST") return rejection(405, "method_not_allowed", "Method not allowed.", { allowed: ["POST"] });
      if (target.kind === "reply") {
        const body = closedBody(request.body, ["body", "expectedStatus", "idempotencyKey"]);
        if (body["expectedStatus"] !== "open") throw new TypeError("expectedStatus must be open.");
        const createdAt = identitySource.now();
        const result = await comments.reply({
          tenantId: config.tenantId,
          projectId: config.projectId,
          ...(config.boardId === undefined ? {} : { boardId: config.boardId }),
          threadId: target.threadId,
          messageId: identitySource.newId(),
          eventId: identitySource.newId(),
          actor,
          body: text(body["body"], "body", 4_000),
          expectedStatus: "open",
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          createdAt,
        });
        return { statusCode: 200, body: { comment: threadView(result.thread), replayed: result.replayed }, headers: NO_STORE };
      }
      const body = closedBody(request.body, ["expectedStatus", "status", "idempotencyKey"]);
      const expectedStatus = status(body["expectedStatus"], "expectedStatus");
      const nextStatus = status(body["status"], "status");
      if (expectedStatus === nextStatus) throw new TypeError("status must change.");
      const result = await comments.changeStatus({
        tenantId: config.tenantId,
        projectId: config.projectId,
        ...(config.boardId === undefined ? {} : { boardId: config.boardId }),
        threadId: target.threadId,
        eventId: identitySource.newId(),
        actor,
        expectedStatus,
        status: nextStatus,
        idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
        changedAt: identitySource.now(),
      });
      return { statusCode: 200, body: { comment: threadView(result.thread), replayed: result.replayed }, headers: NO_STORE };
    } catch (error) {
      if (error instanceof CanvasCommentStoreError) return storeError(error);
      if (error instanceof TypeError) return rejection(400, "invalid_request", error.message);
      throw error;
    }
  };
}
