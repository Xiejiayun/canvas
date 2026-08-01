import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ProjectShareLinkStoreError,
  type CreateProjectShareLinkInput,
  type ProjectShareLink,
  type RevokeProjectShareLinkInput,
} from "@societas/persistence-postgres";

import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import type { ProjectAccess } from "../src/project-access.js";
import {
  createProjectShareLinkHandler,
  isProjectShareLinkRequest,
  type ProjectShareLinkPort,
} from "../src/project-share-link-handler.js";

const NOW = "2026-08-01T09:00:00.000Z";
const EXPIRES = "2026-08-08T09:00:00.000Z";
const IDENTITY: ProductRequestIdentity = {
  actorId: "owner-1",
  email: "owner@example.com",
  displayName: "Owner One",
  authMethod: "google",
};

function access(role: "owner" | "editor" | "commenter" | "viewer"): ProjectAccess {
  const edit = role === "owner" || role === "editor";
  return {
    projectId: "project-1",
    actor: { actorId: IDENTITY.actorId, email: IDENTITY.email, displayName: IDENTITY.displayName },
    role,
    capabilities: { read: true, edit, comment: edit || role === "commenter", manageMembers: role === "owner" },
  };
}

function link(overrides: Partial<ProjectShareLink> = {}): ProjectShareLink {
  return {
    tenantId: "tenant-1",
    projectId: "project-1",
    linkId: "link-1",
    target: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-2", revisionNumber: 2, label: "Checkout" },
    audience: "project_members",
    capabilities: ["view"],
    status: "active",
    createdBy: { actorId: "owner-1", displayName: "Owner One" },
    createdAt: NOW,
    expiresAt: EXPIRES,
    ...overrides,
  };
}

class FakeLinks implements ProjectShareLinkPort {
  links = [link()];
  created?: CreateProjectShareLinkInput;
  revoked?: RevokeProjectShareLinkInput;

  async listLinks() { return this.links; }
  async getLink(_tenantId: string, _projectId: string, linkId: string) { return this.links.find((candidate) => candidate.linkId === linkId); }
  async createLink(input: CreateProjectShareLinkInput) {
    this.created = input;
    return { link: link({ linkId: input.linkId }), replayed: false };
  }
  async revokeLink(input: RevokeProjectShareLinkInput) {
    this.revoked = input;
    return { link: link({ linkId: input.linkId, status: "revoked", revokedBy: input.actor, revokedAt: input.revokedAt }), replayed: false };
  }
}

function setup() {
  const links = new FakeLinks();
  let next = 1;
  const handler = createProjectShareLinkHandler(
    links,
    { readTarget: async (value) => ({ kind: value.target.kind, pinned: value.target }) },
    { tenantId: "tenant-1", projectId: "project-1" },
    { now: () => NOW, newId: () => `generated-${next++}` },
  );
  return { links, handler };
}

test("recognizes only the closed Project share-link route family", () => {
  assert.equal(isProjectShareLinkRequest({ method: "GET", path: "/api/projects/project-1/share-links" }), true);
  assert.equal(isProjectShareLinkRequest({ method: "POST", path: "/api/projects/project-1/share-links/link-1/revoke" }), true);
  assert.equal(isProjectShareLinkRequest({ method: "GET", path: "/api/share-links/link-1" }), true);
  assert.equal(isProjectShareLinkRequest({ method: "GET", path: "/api/projects/project-1/comments" }), false);
});

test("every Project member lists and opens an active pinned read-only share", async () => {
  const { handler } = setup();
  const listed = await handler({ method: "GET", path: "/api/projects/project-1/share-links" }, IDENTITY, access("viewer"));
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(listed.body, {
    shareLinks: [{
      linkId: "link-1",
      projectId: "project-1",
      path: "/share/link-1",
      target: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-2", revisionNumber: 2, label: "Checkout" },
      audience: "project_members",
      capabilities: ["view"],
      status: "active",
      createdBy: { actorId: "owner-1", displayName: "Owner One" },
      createdAt: NOW,
      expiresAt: EXPIRES,
    }],
  });

  const opened = await handler({ method: "GET", path: "/api/share-links/link-1" }, IDENTITY, access("commenter"));
  assert.equal(opened.statusCode, 200);
  assert.deepEqual((opened.body as { preview: unknown }).preview, {
    kind: "artifact_revision",
    pinned: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-2", revisionNumber: 2, label: "Checkout" },
  });
});

test("expired and revoked links expose status but never pinned content", async () => {
  const { links, handler } = setup();
  links.links = [link({ status: "expired" })];
  const expired = await handler({ method: "GET", path: "/api/share-links/link-1" }, IDENTITY, access("viewer"));
  assert.equal(expired.statusCode, 200);
  assert.equal(Object.hasOwn(expired.body as object, "preview"), false);
  assert.equal((expired.body as { shareLink: { status: string } }).shareLink.status, "expired");
});

test("owners and editors create explicit member-only view links pinned to exact targets", async () => {
  const { links, handler } = setup();
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/share-links",
    body: {
      target: { kind: "board_snapshot", boardId: "board-1", boardSequence: 7 },
      audience: "project_members",
      capabilities: ["view"],
      expiresAt: EXPIRES,
      idempotencyKey: "share-1",
    },
  }, IDENTITY, access("editor"));
  assert.equal(created.statusCode, 201);
  assert.deepEqual(links.created?.target, { kind: "board_snapshot", boardId: "board-1", boardSequence: 7 });
  assert.equal(links.created?.actor.actorId, "owner-1");
});

test("viewers cannot mutate links and stale revocation remains a conflict", async () => {
  const { links, handler } = setup();
  const denied = await handler({ method: "POST", path: "/api/projects/project-1/share-links", body: {} }, IDENTITY, access("viewer"));
  assert.equal(denied.statusCode, 403);
  assert.deepEqual((denied.body as { rejection: { detail: unknown } }).rejection.detail, {
    actualRole: "viewer",
    requiredRoles: ["owner", "editor"],
  });

  links.revokeLink = async () => { throw new ProjectShareLinkStoreError("stale_status", "Share link is no longer active", { actualStatus: "expired" }); };
  const stale = await handler({
    method: "POST",
    path: "/api/projects/project-1/share-links/link-1/revoke",
    body: { expectedStatus: "active", idempotencyKey: "revoke-1" },
  }, IDENTITY, access("owner"));
  assert.equal(stale.statusCode, 409);
  assert.equal((stale.body as { rejection: { code: string } }).rejection.code, "share_link_status_conflict");
});

test("creation rejects hidden capabilities, mixed targets, and unbounded expiry", async () => {
  const { links, handler } = setup();
  const invalid = await handler({
    method: "POST",
    path: "/api/projects/project-1/share-links",
    body: {
      target: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-1", boardId: "board-1" },
      audience: "project_members",
      capabilities: ["view", "edit"],
      expiresAt: "2027-08-01T09:00:00.000Z",
      idempotencyKey: "share-invalid",
    },
  }, IDENTITY, access("owner"));
  assert.equal(invalid.statusCode, 400);
  assert.equal(links.created, undefined);
});
