import {
  ProjectShareLinkStoreError,
  type CreateProjectShareLinkInput,
  type ProjectShareLink,
  type ProjectShareLinkMutationResult,
  type RevokeProjectShareLinkInput,
} from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";

export interface ProjectShareLinkPort {
  listLinks(tenantId: string, projectId: string, now: string): Promise<ProjectShareLink[]>;
  getLink(tenantId: string, projectId: string, linkId: string, now: string): Promise<ProjectShareLink | undefined>;
  createLink(input: CreateProjectShareLinkInput): Promise<ProjectShareLinkMutationResult>;
  revokeLink(input: RevokeProjectShareLinkInput): Promise<ProjectShareLinkMutationResult>;
}

export interface ProjectShareLinkPreviewPort {
  readTarget(link: ProjectShareLink): Promise<unknown | undefined>;
}

export interface ProjectShareLinkHandlerConfig {
  tenantId: string;
  projectId: string;
}

export interface ProjectShareLinkIdentitySource {
  now(): string;
  newId(): string;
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

type ShareLinkRoute =
  | { kind: "collection"; projectId: string }
  | { kind: "revoke"; projectId: string; linkId: string }
  | { kind: "shared_view"; linkId: string };

const NO_STORE = { "cache-control": "private, no-store" } as const;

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

function decoded(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const result = decodeURIComponent(value);
    return result.length > 0 && result.length <= 240 && !result.includes("/") ? result : undefined;
  } catch {
    return undefined;
  }
}

function route(path: string): ShareLinkRoute | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const shared = /^\/api\/share-links\/([^/]+)$/u.exec(pathname);
  if (shared !== null) {
    const linkId = decoded(shared[1]);
    return linkId === undefined ? undefined : { kind: "shared_view", linkId };
  }
  const project = /^\/api\/projects\/([^/]+)\/share-links(?:\/([^/]+)\/revoke)?$/u.exec(pathname);
  if (project === null) return undefined;
  const projectId = decoded(project[1]);
  if (projectId === undefined) return undefined;
  const linkId = decoded(project[2]);
  return project[2] === undefined
    ? { kind: "collection", projectId }
    : linkId === undefined ? undefined : { kind: "revoke", projectId, linkId };
}

export function isProjectShareLinkRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path) !== undefined) return true;
  const pathname = request.path.split("?", 1)[0] ?? "";
  return /^\/api\/(?:share-links|projects\/[^/]+\/share-links)(?:\/|$)/u.test(pathname);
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

function target(value: unknown): CreateProjectShareLinkInput["target"] {
  const record = closedBody(value, ["kind", "artifactId", "revisionId", "boardId", "boardSequence"]);
  if (record["kind"] === "artifact_revision") {
    if (record["boardId"] !== undefined || record["boardSequence"] !== undefined) throw new TypeError("Target mixes artifact and Canvas fields.");
    return {
      kind: "artifact_revision",
      artifactId: text(record["artifactId"], "target.artifactId"),
      revisionId: text(record["revisionId"], "target.revisionId"),
    };
  }
  if (record["kind"] !== "board_snapshot" || record["artifactId"] !== undefined || record["revisionId"] !== undefined) {
    throw new TypeError("target.kind must be artifact_revision or board_snapshot.");
  }
  if (!Number.isSafeInteger(record["boardSequence"]) || (record["boardSequence"] as number) < 0) {
    throw new TypeError("target.boardSequence must be a non-negative safe integer.");
  }
  return {
    kind: "board_snapshot",
    boardId: text(record["boardId"], "target.boardId"),
    boardSequence: record["boardSequence"] as number,
  };
}

function linkView(link: ProjectShareLink) {
  return {
    linkId: link.linkId,
    projectId: link.projectId,
    path: `/share/${encodeURIComponent(link.linkId)}`,
    target: link.target,
    audience: link.audience,
    capabilities: link.capabilities,
    status: link.status,
    createdBy: link.createdBy,
    createdAt: link.createdAt,
    expiresAt: link.expiresAt,
    ...(link.revokedBy === undefined ? {} : { revokedBy: link.revokedBy }),
    ...(link.revokedAt === undefined ? {} : { revokedAt: link.revokedAt }),
  };
}

function managePermission(access: ProjectAccess): HandlerResponse | undefined {
  return access.capabilities.edit
    ? undefined
    : rejection(403, "insufficient_project_role", "Only Project owners and editors can manage share links.", {
        actualRole: access.role,
        requiredRoles: ["owner", "editor"],
      });
}

function storeError(error: ProjectShareLinkStoreError): HandlerResponse {
  if (error.code === "missing_record") return rejection(404, "share_link_not_found", error.message);
  if (error.code === "missing_target") return rejection(404, "share_target_not_found", error.message);
  if (error.code === "stale_status") return rejection(409, "share_link_status_conflict", error.message, error.detail);
  if (error.code === "conflicting_record") return rejection(409, "idempotency_conflict", error.message);
  return rejection(400, "invalid_share_link", error.message, error.detail);
}

export function createProjectShareLinkHandler(
  links: ProjectShareLinkPort,
  previews: ProjectShareLinkPreviewPort,
  config: ProjectShareLinkHandlerConfig,
  identitySource: ProjectShareLinkIdentitySource,
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    const request = envelope(raw);
    if (request === undefined) return rejection(400, "invalid_request", "Request envelope is invalid.");
    const targetRoute = route(request.path);
    if (targetRoute === undefined) return rejection(404, "resource_not_found", "Resource not found.");
    if (access.projectId !== config.projectId || ("projectId" in targetRoute && targetRoute.projectId !== config.projectId)) {
      return rejection(404, "resource_not_found", "Resource not found.");
    }
    try {
      if (targetRoute.kind === "shared_view") {
        if (request.method !== "GET") return rejection(405, "method_not_allowed", "Method not allowed.", { allowed: ["GET"] });
        const now = identitySource.now();
        const link = await links.getLink(config.tenantId, config.projectId, targetRoute.linkId, now);
        if (link === undefined) return rejection(404, "share_link_not_found", "Share link was not found.");
        if (link.status !== "active") return { statusCode: 200, body: { shareLink: linkView(link) }, headers: NO_STORE };
        const preview = await previews.readTarget(link);
        return preview === undefined
          ? rejection(409, "share_target_unavailable", "The pinned share target is unavailable.")
          : { statusCode: 200, body: { shareLink: linkView(link), preview }, headers: NO_STORE };
      }
      if (targetRoute.kind === "collection" && request.method === "GET") {
        const now = identitySource.now();
        return {
          statusCode: 200,
          body: { shareLinks: (await links.listLinks(config.tenantId, config.projectId, now)).map(linkView) },
          headers: NO_STORE,
        };
      }
      const permissionError = managePermission(access);
      if (permissionError !== undefined) return permissionError;
      const actor = { actorId: identity.actorId, displayName: identity.displayName };
      if (targetRoute.kind === "collection") {
        if (request.method !== "POST") return rejection(405, "method_not_allowed", "Method not allowed.", { allowed: ["GET", "POST"] });
        const body = closedBody(request.body, ["target", "audience", "capabilities", "expiresAt", "idempotencyKey"]);
        if (body["audience"] !== "project_members") throw new TypeError("audience must be project_members.");
        if (!Array.isArray(body["capabilities"]) || body["capabilities"].length !== 1 || body["capabilities"][0] !== "view") {
          throw new TypeError("capabilities must contain only view.");
        }
        const createdAt = identitySource.now();
        const expiresAt = text(body["expiresAt"], "expiresAt", 80);
        const lifetime = Date.parse(expiresAt) - Date.parse(createdAt);
        if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > 90 * 24 * 60 * 60 * 1_000) {
          throw new TypeError("expiresAt must be after creation and no more than 90 days later.");
        }
        const result = await links.createLink({
          tenantId: config.tenantId,
          projectId: config.projectId,
          linkId: identitySource.newId(),
          target: target(body["target"]),
          audience: "project_members",
          actor,
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          createdAt,
          expiresAt,
        });
        return {
          statusCode: result.replayed ? 200 : 201,
          body: { shareLink: linkView(result.link), replayed: result.replayed },
          headers: NO_STORE,
        };
      }
      if (request.method !== "POST") return rejection(405, "method_not_allowed", "Method not allowed.", { allowed: ["POST"] });
      const body = closedBody(request.body, ["expectedStatus", "idempotencyKey"]);
      if (body["expectedStatus"] !== "active") throw new TypeError("expectedStatus must be active.");
      const result = await links.revokeLink({
        tenantId: config.tenantId,
        projectId: config.projectId,
        linkId: targetRoute.linkId,
        expectedStatus: "active",
        actor,
        idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
        revokedAt: identitySource.now(),
      });
      return { statusCode: 200, body: { shareLink: linkView(result.link), replayed: result.replayed }, headers: NO_STORE };
    } catch (error) {
      if (error instanceof ProjectShareLinkStoreError) return storeError(error);
      if (error instanceof TypeError) return rejection(400, "invalid_request", error.message);
      throw error;
    }
  };
}
