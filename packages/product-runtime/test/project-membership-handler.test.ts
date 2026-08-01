import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ProjectMembershipStoreError,
  type ChangeProjectMembershipInput,
  type ProjectAccessRequest,
  type ProjectMembership,
  type RequestProjectAccessInput,
  type ResolveProjectAccessInput,
} from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import {
  createProjectMembershipHandler,
  isProjectMembershipManagementRequest,
  type ProjectMembershipManagementPort,
} from "../src/project-membership-handler.js";
import type { ProjectAccess } from "../src/project-access.js";

const NOW = "2026-08-01T09:00:00.000Z";
const CONFIG = { tenantId: "tenant-1", projectId: "project-1" };

function identity(actorId: string, authMethod: ProductRequestIdentity["authMethod"] = "google"): ProductRequestIdentity {
  return { actorId, email: `${actorId}@example.com`, displayName: actorId, authMethod };
}

function membership(actorId: string, role: ProjectMembership["role"]): ProjectMembership {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId,
    email: `${actorId}@example.com`,
    displayName: actorId,
    role,
    createdBy: "owner-1",
    createdAt: NOW,
    updatedBy: "owner-1",
    updatedAt: NOW,
  };
}

function access(actorId: string, role: ProjectMembership["role"]): ProjectAccess {
  const edit = role === "owner" || role === "editor";
  return {
    projectId: "project-1",
    actor: { actorId, email: `${actorId}@example.com`, displayName: actorId },
    role,
    capabilities: {
      read: true,
      edit,
      comment: edit || role === "commenter",
      manageMembers: role === "owner",
    },
  };
}

function requestRecord(actorId = "outsider"): ProjectAccessRequest {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    requestId: "request-server",
    requesterActorId: actorId,
    email: `${actorId}@example.com`,
    displayName: actorId,
    requestedRole: "editor",
    status: "pending",
    createdAt: NOW,
  };
}

class MemoryMembershipManagement implements ProjectMembershipManagementPort {
  members = [membership("owner-1", "owner")];
  requests = [requestRecord()];
  requested?: RequestProjectAccessInput;
  resolved?: ResolveProjectAccessInput;
  changed?: ChangeProjectMembershipInput;
  replayed = false;
  failure?: ProjectMembershipStoreError;

  async listMemberships() { return structuredClone(this.members); }
  async listAccessRequests() { return structuredClone(this.requests); }
  async listAccessRequestsForActor(_tenantId: string, _projectId: string, actorId: string) {
    return structuredClone(this.requests.filter((request) => request.requesterActorId === actorId));
  }
  async requestAccess(input: RequestProjectAccessInput) {
    if (this.failure !== undefined) throw this.failure;
    this.requested = input;
    return { value: { ...requestRecord(input.requesterActorId), requestId: input.requestId }, replayed: this.replayed };
  }
  async resolveAccessRequest(input: ResolveProjectAccessInput) {
    if (this.failure !== undefined) throw this.failure;
    this.resolved = input;
    return {
      value: {
        ...requestRecord(),
        status: input.decision === "approve" ? "approved" as const : "denied" as const,
        resolvedAt: input.resolvedAt,
        resolvedBy: input.resolverActorId,
        ...(input.role === undefined ? {} : { resolvedRole: input.role }),
      },
      replayed: this.replayed,
    };
  }
  async changeMembership(input: ChangeProjectMembershipInput) {
    if (this.failure !== undefined) throw this.failure;
    this.changed = input;
    const previous = membership(input.subjectActorId, input.expectedRole);
    return {
      value: {
        operation: input.operation,
        previous,
        ...(input.operation === "set_role" ? { membership: { ...previous, role: input.role! } } : {}),
      },
      replayed: this.replayed,
    };
  }
}

function fixture(accessByActor: Record<string, ProjectAccess | undefined> = {}) {
  const port = new MemoryMembershipManagement();
  const handler = createProjectMembershipHandler(
    port,
    { resolve: async (principal) => accessByActor[principal.actorId] },
    CONFIG,
    { now: () => NOW, newId: () => "request-server" },
  );
  return { port, handler };
}

test("workspace access reveals only the authenticated actor's membership and request history", async () => {
  const { handler } = fixture();
  const response = await handler({ method: "GET", path: "/api/workspace-access" }, identity("outsider"));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    projectId: "project-1",
    membership: null,
    accessRequests: [{
      projectId: "project-1",
      requestId: "request-server",
      requesterActorId: "outsider",
      email: "outsider@example.com",
      displayName: "outsider",
      requestedRole: "editor",
      status: "pending",
      createdAt: NOW,
    }],
  });

  const other = await handler({ method: "GET", path: "/api/workspace-access" }, identity("someone-else"));
  assert.deepEqual((other.body as { accessRequests: unknown[] }).accessRequests, []);
  assert.equal(isProjectMembershipManagementRequest({ method: "GET", path: "/api/projects/project-1/workspace" }), false);
  assert.equal(isProjectMembershipManagementRequest({ method: "GET", path: "/api/workspace-access" }), true);
});

test("nonmembers create access requests from server-owned identity while owner-only data stays hidden", async () => {
  const { port, handler } = fixture();
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/access-requests",
    body: { requestedRole: "commenter", idempotencyKey: "request-once" },
  }, identity("outsider"));
  assert.equal(created.statusCode, 201);
  assert.deepEqual(port.requested, {
    tenantId: "tenant-1",
    projectId: "project-1",
    requestId: "request-server",
    requesterActorId: "outsider",
    email: "outsider@example.com",
    displayName: "outsider",
    requestedRole: "commenter",
    idempotencyKey: "request-once",
    createdAt: NOW,
  });
  assert.equal((await handler({ method: "GET", path: "/api/projects/project-1/members" }, identity("outsider"))).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/projects/project-2/access-requests/me" }, identity("outsider"))).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/workspace-access" }, identity("agent", "service"))).statusCode, 404);
});

test("owners list, resolve, change, and remove while non-owner members receive a closed denial", async () => {
  const { port, handler } = fixture({
    "owner-1": access("owner-1", "owner"),
    viewer: access("viewer", "viewer"),
  });
  assert.equal((await handler({ method: "GET", path: "/api/projects/project-1/members" }, identity("owner-1"))).statusCode, 200);
  assert.equal((await handler({ method: "GET", path: "/api/projects/project-1/access-requests" }, identity("viewer"))).statusCode, 403);

  const approved = await handler({
    method: "POST",
    path: "/api/projects/project-1/access-requests/request-server/resolve",
    body: { decision: "approve", role: "viewer", idempotencyKey: "approve-once" },
  }, identity("owner-1"));
  assert.equal(approved.statusCode, 200);
  assert.equal(port.resolved?.role, "viewer");

  await handler({
    method: "POST",
    path: "/api/projects/project-1/members/viewer/role",
    body: { expectedRole: "viewer", role: "editor", idempotencyKey: "promote-once" },
  }, identity("owner-1"));
  assert.equal(port.changed?.operation, "set_role");
  assert.equal(port.changed?.role, "editor");

  await handler({
    method: "POST",
    path: "/api/projects/project-1/members/viewer/remove",
    body: { expectedRole: "editor", idempotencyKey: "remove-once" },
  }, identity("owner-1"));
  assert.equal(port.changed?.operation, "remove");
});

test("the handler closes payloads and maps durable conflicts without leaking internal failures", async () => {
  const { port, handler } = fixture({ "owner-1": access("owner-1", "owner") });
  const malformed = await handler({
    method: "POST",
    path: "/api/projects/project-1/access-requests/request-server/resolve",
    body: { decision: "deny", role: "viewer", idempotencyKey: "bad" },
  }, identity("owner-1"));
  assert.equal(malformed.statusCode, 400);

  port.failure = new ProjectMembershipStoreError("last_owner", "The last Project owner cannot be removed or demoted");
  const protectedOwner = await handler({
    method: "POST",
    path: "/api/projects/project-1/members/owner-1/remove",
    body: { expectedRole: "owner", idempotencyKey: "unsafe" },
  }, identity("owner-1"));
  assert.equal(protectedOwner.statusCode, 409);
  assert.equal((protectedOwner.body as { rejection: { code: string } }).rejection.code, "last_project_owner");

  port.failure = new ProjectMembershipStoreError("pending_request_exists", "pending", { requestId: "existing" });
  const duplicate = await handler({
    method: "POST",
    path: "/api/projects/project-1/access-requests",
    body: { requestedRole: "viewer", idempotencyKey: "another" },
  }, identity("outsider"));
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual((duplicate.body as { rejection: { detail: unknown } }).rejection.detail, { requestId: "existing" });
});
