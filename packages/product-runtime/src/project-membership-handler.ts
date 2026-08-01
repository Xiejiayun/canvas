import {
  ProjectMembershipStoreError,
  type ChangeProjectMembershipInput,
  type ProjectAccessRequest,
  type ProjectMembership,
  type ProjectMembershipRole,
  type RequestProjectAccessInput,
  type ResolveProjectAccessInput,
  type StoreMutationResult,
} from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectAccess, ProjectAccessAuthorizer } from "./project-access.js";

export interface ProjectMembershipManagementPort {
  listMemberships(tenantId: string, projectId: string): Promise<ProjectMembership[]>;
  listAccessRequests(tenantId: string, projectId: string): Promise<ProjectAccessRequest[]>;
  listAccessRequestsForActor(
    tenantId: string,
    projectId: string,
    actorId: string,
  ): Promise<ProjectAccessRequest[]>;
  requestAccess(input: RequestProjectAccessInput): Promise<StoreMutationResult<ProjectAccessRequest>>;
  resolveAccessRequest(input: ResolveProjectAccessInput): Promise<StoreMutationResult<ProjectAccessRequest>>;
  changeMembership(input: ChangeProjectMembershipInput): Promise<StoreMutationResult<{
    operation: "set_role" | "remove";
    previous: ProjectMembership;
    membership?: ProjectMembership;
  }>>;
}

export interface ProjectMembershipHandlerIdentitySource {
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

type MembershipRoute =
  | { kind: "workspace_access" }
  | { kind: "request_access"; projectId: string }
  | { kind: "own_requests"; projectId: string }
  | { kind: "all_requests"; projectId: string }
  | { kind: "resolve_request"; projectId: string; requestId: string }
  | { kind: "members"; projectId: string }
  | { kind: "change_role"; projectId: string; actorId: string }
  | { kind: "remove_member"; projectId: string; actorId: string };

const NO_STORE = { "cache-control": "no-store" } as const;
const ROLES = ["owner", "editor", "commenter", "viewer"] as const;
const REQUESTED_ROLES = ["editor", "commenter", "viewer"] as const;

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
  const allowed = new Set(["method", "path", "body"]);
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.has(key))) return undefined;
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

function route(path: string, method: string): MembershipRoute | undefined {
  const pathname = path.split("?", 1)[0];
  if (pathname === "/api/workspace-access") return { kind: "workspace_access" };
  const projectMatch = /^\/api\/projects\/([^/]+)\/(access-requests|members)(?:\/([^/]+))?(?:\/(resolve|role|remove))?$/u.exec(pathname ?? "");
  const projectId = projectMatch?.[1] === undefined ? undefined : decoded(projectMatch[1]);
  if (projectId === undefined || projectMatch === null) return undefined;
  const collection = projectMatch[2];
  const subject = projectMatch[3];
  const action = projectMatch[4];
  if (collection === "access-requests") {
    if (subject === undefined && action === undefined) {
      return method === "POST"
        ? { kind: "request_access", projectId }
        : { kind: "all_requests", projectId };
    }
    if (subject === "me" && action === undefined) return { kind: "own_requests", projectId };
    const requestId = subject === undefined ? undefined : decoded(subject);
    return requestId !== undefined && action === "resolve"
      ? { kind: "resolve_request", projectId, requestId }
      : undefined;
  }
  if (collection === "members") {
    if (subject === undefined && action === undefined) return { kind: "members", projectId };
    const actorId = subject === undefined ? undefined : decoded(subject);
    if (actorId === undefined) return undefined;
    if (action === "role") return { kind: "change_role", projectId, actorId };
    if (action === "remove") return { kind: "remove_member", projectId, actorId };
  }
  return undefined;
}

export function isProjectMembershipManagementRequest(raw: unknown): boolean {
  const request = envelope(raw);
  if (request === undefined) return false;
  if (route(request.path, request.method) !== undefined) return true;
  const pathname = request.path.split("?", 1)[0] ?? "";
  return pathname === "/api/workspace-access"
    || /^\/api\/projects\/[^/]+\/(?:access-requests|members)(?:\/|$)/u.test(pathname);
}

function closedBody(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("Request body must be an object.");
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new TypeError("Request body contains an unsupported field.");
  }
  return value;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 240) {
    throw new TypeError(`${field} must be a bounded non-empty string.`);
  }
  return value.trim();
}

function role(value: unknown, field: string): ProjectMembershipRole {
  const result = text(value, field) as ProjectMembershipRole;
  if (!ROLES.includes(result)) throw new TypeError(`${field} is invalid.`);
  return result;
}

function requestedRole(value: unknown): Exclude<ProjectMembershipRole, "owner"> {
  const result = text(value, "requestedRole") as Exclude<ProjectMembershipRole, "owner">;
  if (!REQUESTED_ROLES.includes(result)) throw new TypeError("requestedRole is invalid.");
  return result;
}

function requiredMethod(request: RequestEnvelope, expected: "GET" | "POST"): HandlerResponse | undefined {
  return request.method === expected
    ? undefined
    : rejection(405, "method_not_allowed", `This route requires ${expected}.`);
}

function hidden(): HandlerResponse {
  return rejection(404, "resource_not_found", "Resource not found.");
}

function ownerOnly(access: ProjectAccess | undefined): HandlerResponse | undefined {
  if (access === undefined) return hidden();
  return access.role === "owner"
    ? undefined
    : rejection(403, "insufficient_project_role", "Only a Project owner can manage members.", {
      actualRole: access.role,
      requiredRoles: ["owner"],
    });
}

function storeError(error: ProjectMembershipStoreError): HandlerResponse {
  switch (error.code) {
    case "invalid_record":
      return rejection(400, "invalid_request", error.message);
    case "forbidden":
      return rejection(403, "insufficient_project_role", error.message);
    case "missing_record":
      return hidden();
    case "already_member":
      return rejection(409, "already_project_member", error.message);
    case "pending_request_exists":
      return rejection(409, "pending_access_request_exists", error.message, error.detail);
    case "last_owner":
      return rejection(409, "last_project_owner", error.message);
    case "conflicting_record":
      return rejection(409, "conflicting_request", error.message, error.detail);
  }
}

function accessRequestView(request: ProjectAccessRequest) {
  return {
    projectId: request.projectId,
    requestId: request.requestId,
    requesterActorId: request.requesterActorId,
    email: request.email,
    displayName: request.displayName,
    requestedRole: request.requestedRole,
    status: request.status,
    createdAt: request.createdAt,
    ...(request.resolvedAt === undefined ? {} : { resolvedAt: request.resolvedAt }),
    ...(request.resolvedBy === undefined ? {} : { resolvedBy: request.resolvedBy }),
    ...(request.resolvedRole === undefined ? {} : { resolvedRole: request.resolvedRole }),
  };
}

function membershipView(membership: ProjectMembership) {
  return {
    projectId: membership.projectId,
    actorId: membership.actorId,
    email: membership.email,
    displayName: membership.displayName,
    role: membership.role,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
  };
}

export function createProjectMembershipHandler(
  memberships: ProjectMembershipManagementPort,
  authorizer: Pick<ProjectAccessAuthorizer, "resolve">,
  config: { tenantId: string; projectId: string },
  identitySource: ProjectMembershipHandlerIdentitySource,
) {
  return async (raw: unknown, identity: ProductRequestIdentity): Promise<HandlerResponse> => {
    const request = envelope(raw);
    const target = request === undefined ? undefined : route(request.path, request.method);
    if (request === undefined) return rejection(400, "invalid_request", "Request must be a closed HTTP envelope.");
    if (target === undefined) return hidden();
    if (identity.authMethod === "service") return hidden();
    if ("projectId" in target && target.projectId !== config.projectId) return hidden();

    try {
      const access = await authorizer.resolve(identity);
      if (target.kind === "workspace_access") {
        const methodError = requiredMethod(request, "GET");
        if (methodError !== undefined) return methodError;
        const accessRequests = await memberships.listAccessRequestsForActor(
          config.tenantId,
          config.projectId,
          identity.actorId,
        );
        return {
          statusCode: 200,
          body: {
            projectId: config.projectId,
            membership: access ?? null,
            accessRequests: accessRequests.map(accessRequestView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "own_requests") {
        const methodError = requiredMethod(request, "GET");
        if (methodError !== undefined) return methodError;
        return {
          statusCode: 200,
          body: {
            accessRequests: (await memberships.listAccessRequestsForActor(
              config.tenantId,
              config.projectId,
              identity.actorId,
            )).map(accessRequestView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "request_access") {
        const methodError = requiredMethod(request, "POST");
        if (methodError !== undefined) return methodError;
        if (access !== undefined) return rejection(409, "already_project_member", "Actor is already a Project member.");
        const body = closedBody(request.body, ["requestedRole", "idempotencyKey"]);
        const result = await memberships.requestAccess({
          tenantId: config.tenantId,
          projectId: config.projectId,
          requestId: identitySource.newId(),
          requesterActorId: identity.actorId,
          email: identity.email,
          displayName: identity.displayName,
          requestedRole: requestedRole(body["requestedRole"]),
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          createdAt: identitySource.now(),
        });
        return {
          statusCode: result.replayed ? 200 : 201,
          body: { accessRequest: accessRequestView(result.value), replayed: result.replayed },
          headers: NO_STORE,
        };
      }

      const authorizationError = ownerOnly(access);
      if (authorizationError !== undefined) return authorizationError;
      if (target.kind === "all_requests") {
        const methodError = requiredMethod(request, "GET");
        if (methodError !== undefined) return methodError;
        return {
          statusCode: 200,
          body: {
            accessRequests: (await memberships.listAccessRequests(config.tenantId, config.projectId))
              .map(accessRequestView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "members") {
        const methodError = requiredMethod(request, "GET");
        if (methodError !== undefined) return methodError;
        return {
          statusCode: 200,
          body: {
            members: (await memberships.listMemberships(config.tenantId, config.projectId))
              .map(membershipView),
          },
          headers: NO_STORE,
        };
      }
      if (target.kind === "resolve_request") {
        const methodError = requiredMethod(request, "POST");
        if (methodError !== undefined) return methodError;
        const body = closedBody(request.body, ["decision", "role", "idempotencyKey"]);
        if (body["decision"] !== "approve" && body["decision"] !== "deny") {
          throw new TypeError("decision must be approve or deny.");
        }
        const selectedRole = body["role"] === undefined ? undefined : role(body["role"], "role");
        if ((body["decision"] === "approve") !== (selectedRole !== undefined)) {
          throw new TypeError("approve requires role and deny forbids role.");
        }
        const result = await memberships.resolveAccessRequest({
          tenantId: config.tenantId,
          projectId: config.projectId,
          requestId: target.requestId,
          resolverActorId: identity.actorId,
          decision: body["decision"],
          ...(selectedRole === undefined ? {} : { role: selectedRole }),
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          resolvedAt: identitySource.now(),
        });
        return { statusCode: 200, body: { accessRequest: accessRequestView(result.value), replayed: result.replayed }, headers: NO_STORE };
      }
      if (target.kind === "change_role") {
        const methodError = requiredMethod(request, "POST");
        if (methodError !== undefined) return methodError;
        const body = closedBody(request.body, ["expectedRole", "role", "idempotencyKey"]);
        const result = await memberships.changeMembership({
          tenantId: config.tenantId,
          projectId: config.projectId,
          ownerActorId: identity.actorId,
          subjectActorId: target.actorId,
          expectedRole: role(body["expectedRole"], "expectedRole"),
          operation: "set_role",
          role: role(body["role"], "role"),
          idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
          changedAt: identitySource.now(),
        });
        return {
          statusCode: 200,
          body: {
            change: {
              operation: result.value.operation,
              previous: membershipView(result.value.previous),
              ...(result.value.membership === undefined ? {} : { membership: membershipView(result.value.membership) }),
            },
            replayed: result.replayed,
          },
          headers: NO_STORE,
        };
      }
      const methodError = requiredMethod(request, "POST");
      if (methodError !== undefined) return methodError;
      const body = closedBody(request.body, ["expectedRole", "idempotencyKey"]);
      const result = await memberships.changeMembership({
        tenantId: config.tenantId,
        projectId: config.projectId,
        ownerActorId: identity.actorId,
        subjectActorId: target.actorId,
        expectedRole: role(body["expectedRole"], "expectedRole"),
        operation: "remove",
        idempotencyKey: text(body["idempotencyKey"], "idempotencyKey"),
        changedAt: identitySource.now(),
      });
      return {
        statusCode: 200,
        body: {
          change: { operation: result.value.operation, previous: membershipView(result.value.previous) },
          replayed: result.replayed,
        },
        headers: NO_STORE,
      };
    } catch (error) {
      if (error instanceof ProjectMembershipStoreError) return storeError(error);
      if (error instanceof TypeError) return rejection(400, "invalid_request", error.message);
      throw error;
    }
  };
}
