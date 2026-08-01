import {
  ProjectApiTokenStoreError,
  type CreateProjectApiTokenInput,
  type ProjectApiToken,
  type ProjectApiTokenScope,
  type RevokeProjectApiTokenInput,
} from "@societas/persistence-postgres";
import { randomUUID } from "node:crypto";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess } from "./project-access.js";
import { hashProjectApiTokenSecret, mintProjectApiTokenSecret } from "./project-api-token.js";

const COLLECTION_PATH = /^\/api\/projects\/([^/]+)\/api-tokens$/u;
const REVOKE_PATH = /^\/api\/projects\/([^/]+)\/api-tokens\/([^/]+)\/revoke$/u;
const NO_STORE = { "cache-control": "no-store" } as const;

export interface ProjectApiTokenPort {
  listTokens(tenantId: string, projectId: string, now: string): Promise<ProjectApiToken[]>;
  createToken(input: CreateProjectApiTokenInput): Promise<ProjectApiToken>;
  revokeToken(input: RevokeProjectApiTokenInput): Promise<ProjectApiToken>;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
}

function rejection(statusCode: number, code: string, message: string, detail?: Record<string, unknown>): HandlerResponse {
  return {
    statusCode,
    body: { rejection: { code, message, ...(detail === undefined ? {} : { detail }) } },
    headers: NO_STORE,
  };
}

function envelope(raw: unknown): RequestEnvelope | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !["method", "path", "body"].includes(key))) return undefined;
  if (typeof input["method"] !== "string" || typeof input["path"] !== "string") return undefined;
  return {
    method: input["method"].toUpperCase(),
    path: input["path"],
    ...(input["body"] === undefined ? {} : { body: input["body"] }),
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

function route(path: string): { kind: "collection"; projectId: string } | { kind: "revoke"; projectId: string; tokenId: string } | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const collection = COLLECTION_PATH.exec(pathname);
  if (collection !== null) {
    const projectId = decoded(collection[1]!);
    return projectId === undefined ? undefined : { kind: "collection", projectId };
  }
  const revoke = REVOKE_PATH.exec(pathname);
  if (revoke === null) return undefined;
  const projectId = decoded(revoke[1]!);
  const tokenId = decoded(revoke[2]!);
  return projectId === undefined || tokenId === undefined ? undefined : { kind: "revoke", projectId, tokenId };
}

export function isProjectApiTokenRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path) !== undefined) return true;
  return /^\/api\/projects\/[^/]+\/api-tokens(?:\/|$)/u.test(request.path.split("?", 1)[0] ?? "");
}

function closedBody(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("Request body must be an object.");
  const input = raw as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new TypeError("Request body contains an unsupported field.");
  }
  return input;
}

function text(value: unknown, field: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new TypeError(`${field} must be a bounded non-empty string.`);
  }
  return value.trim();
}

function tokenScope(value: unknown): ProjectApiTokenScope {
  const result = text(value, "scope", 16);
  if (result !== "read" && result !== "write") throw new TypeError("scope must be read or write.");
  return result;
}

function tokenView(token: ProjectApiToken) {
  return {
    projectId: token.projectId,
    tokenId: token.tokenId,
    name: token.name,
    scope: token.scope,
    status: token.status,
    createdBy: token.createdBy,
    createdAt: token.createdAt,
    expiresAt: token.expiresAt,
    ...(token.lastUsedAt === undefined ? {} : { lastUsedAt: token.lastUsedAt }),
    ...(token.revokedBy === undefined ? {} : { revokedBy: token.revokedBy }),
    ...(token.revokedAt === undefined ? {} : { revokedAt: token.revokedAt }),
  };
}

function storeError(error: ProjectApiTokenStoreError): HandlerResponse {
  switch (error.code) {
    case "invalid_record":
      return rejection(400, "invalid_request", error.message);
    case "missing_record":
    case "missing_creator":
      return rejection(404, "resource_not_found", "Resource not found.");
    case "quota_exceeded":
      return rejection(409, "api_token_quota_exceeded", error.message);
    case "stale_status":
      return rejection(409, "api_token_not_active", error.message, error.detail);
    case "conflicting_record":
      return rejection(409, "api_token_conflict", error.message);
  }
}

export function createProjectApiTokenHandler(
  tokens: ProjectApiTokenPort,
  config: { tenantId: string; projectId: string },
  identitySource: { now(): string; newId(): string; newSecret(): string } = {
    now: () => new Date().toISOString(),
    newId: randomUUID,
    newSecret: mintProjectApiTokenSecret,
  },
) {
  return async (raw: unknown, identity: ProductRequestIdentity, access: ProjectAccess): Promise<HandlerResponse> => {
    const request = envelope(raw);
    const target = request === undefined ? undefined : route(request.path);
    if (request === undefined) return rejection(400, "invalid_request", "Request must be a closed HTTP envelope.");
    if (target === undefined || target.projectId !== config.projectId || access.projectId !== target.projectId) {
      return rejection(404, "resource_not_found", "Resource not found.");
    }
    if (identity.authMethod === "service" || identity.authMethod === "api_token") {
      return rejection(404, "resource_not_found", "Resource not found.");
    }
    if (access.role !== "owner") {
      return rejection(403, "insufficient_project_role", "Only a Project owner can manage API tokens.", {
        actualRole: access.role,
        requiredRoles: ["owner"],
      });
    }
    try {
      if (target.kind === "collection" && request.method === "GET") {
        return {
          statusCode: 200,
          body: { apiTokens: (await tokens.listTokens(config.tenantId, config.projectId, identitySource.now())).map(tokenView) },
          headers: NO_STORE,
        };
      }
      if (target.kind === "collection" && request.method === "POST") {
        const body = closedBody(request.body, ["name", "scope", "expiresAt"]);
        const createdAt = identitySource.now();
        const expiresAt = text(body["expiresAt"], "expiresAt", 80);
        const lifetime = Date.parse(expiresAt) - Date.parse(createdAt);
        if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > 365 * 24 * 60 * 60 * 1_000) {
          throw new TypeError("expiresAt must be after creation and no more than 365 days later.");
        }
        const secret = identitySource.newSecret();
        const token = await tokens.createToken({
          tenantId: config.tenantId,
          projectId: config.projectId,
          tokenId: identitySource.newId(),
          tokenHash: hashProjectApiTokenSecret(secret),
          name: text(body["name"], "name", 80),
          scope: tokenScope(body["scope"]),
          createdBy: identity.actorId,
          createdAt,
          expiresAt,
        });
        return { statusCode: 201, body: { apiToken: tokenView(token), secret }, headers: NO_STORE };
      }
      if (target.kind === "revoke" && request.method === "POST") {
        const body = closedBody(request.body, ["expectedStatus"]);
        if (body["expectedStatus"] !== "active") throw new TypeError("expectedStatus must be active.");
        const token = await tokens.revokeToken({
          tenantId: config.tenantId,
          projectId: config.projectId,
          tokenId: target.tokenId,
          expectedStatus: "active",
          revokedBy: identity.actorId,
          revokedAt: identitySource.now(),
        });
        return { statusCode: 200, body: { apiToken: tokenView(token) }, headers: NO_STORE };
      }
      return rejection(405, "method_not_allowed", "Method not allowed.");
    } catch (error) {
      if (error instanceof ProjectApiTokenStoreError) return storeError(error);
      if (error instanceof TypeError) return rejection(400, "invalid_request", error.message);
      throw error;
    }
  };
}
