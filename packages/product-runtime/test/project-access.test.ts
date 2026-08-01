import assert from "node:assert/strict";
import { test } from "node:test";

import type { ProjectMembership } from "@societas/persistence-postgres";

import {
  ProjectAccessAuthorizer,
  projectAccessDeniedResponse,
  type ProjectMembershipPort,
} from "../src/project-access.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";

const NOW = "2026-08-01T09:00:00.000Z";
const CONFIG = {
  tenantId: "tenant-1",
  projectId: "project-1",
  agentActorId: "agent-1",
  nodeEnv: "production" as const,
  devAuthEnabled: false,
  workspaceOwnerEmails: ["owner@example.com"],
};

function identity(actorId: string, email = `${actorId}@example.com`): ProductRequestIdentity {
  return { actorId, email, displayName: actorId, authMethod: "google" };
}

function membership(actorId: string, role: ProjectMembership["role"]): ProjectMembership {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    actorId,
    email: `${actorId}@example.com`,
    displayName: actorId,
    role,
    createdBy: "owner",
    createdAt: NOW,
    updatedBy: "owner",
    updatedAt: NOW,
  };
}

class MemoryMemberships implements ProjectMembershipPort {
  readonly values = new Map<string, ProjectMembership>();
  bootstrapCalls = 0;

  async getMembership(_tenantId: string, _projectId: string, actorId: string) {
    return this.values.get(actorId);
  }

  async bootstrapOwner(input: Parameters<ProjectMembershipPort["bootstrapOwner"]>[0]) {
    this.bootstrapCalls += 1;
    const value = membership(input.actorId, "owner");
    this.values.set(input.actorId, value);
    return value;
  }
}

test("configured production owner bootstraps once with complete owner capabilities", async () => {
  const memberships = new MemoryMemberships();
  const authorizer = new ProjectAccessAuthorizer(memberships, CONFIG, () => NOW);
  const owner = identity("owner", "OWNER@example.com");
  const first = await authorizer.authorize({ method: "POST" }, owner);
  const second = await authorizer.authorize({ method: "GET" }, owner);

  assert.equal(first.status, "allowed");
  assert.equal(second.status, "allowed");
  assert.equal(memberships.bootstrapCalls, 1);
  if (first.status === "allowed") {
    assert.deepEqual(first.access.capabilities, { read: true, edit: true, comment: true, manageMembers: true });
  }
});

test("viewer and commenter can read while current mutation paths fail closed", async () => {
  const memberships = new MemoryMemberships();
  memberships.values.set("viewer", membership("viewer", "viewer"));
  memberships.values.set("commenter", membership("commenter", "commenter"));
  const authorizer = new ProjectAccessAuthorizer(memberships, CONFIG, () => NOW);

  assert.equal((await authorizer.authorize({ method: "GET" }, identity("viewer"))).status, "allowed");
  const viewerWrite = await authorizer.authorize({ method: "POST" }, identity("viewer"));
  assert.equal(viewerWrite.status, "forbidden");
  assert.equal(projectAccessDeniedResponse(viewerWrite).statusCode, 403);
  const commenter = await authorizer.authorize({ method: "POST" }, identity("commenter"));
  assert.equal(commenter.status, "forbidden");
  const read = await authorizer.resolve(identity("commenter"));
  assert.deepEqual(read?.capabilities, { read: true, edit: false, comment: true, manageMembers: false });
});

test("unknown humans and mismatched service principals remain hidden", async () => {
  const memberships = new MemoryMemberships();
  const authorizer = new ProjectAccessAuthorizer(memberships, CONFIG, () => NOW);
  const unknown = await authorizer.authorize({ method: "GET" }, identity("unknown"));
  assert.equal(unknown.status, "not_found");
  assert.equal(projectAccessDeniedResponse(unknown).statusCode, 404);
  assert.equal(await authorizer.resolve({ ...identity("service"), authMethod: "service" }), undefined);
  assert.equal((await authorizer.resolve({ ...identity("agent-1"), authMethod: "service" }))?.role, "editor");
});
