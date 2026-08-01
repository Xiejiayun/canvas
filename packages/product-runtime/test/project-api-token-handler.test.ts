import assert from "node:assert/strict";
import test from "node:test";

import type {
  CreateProjectApiTokenInput,
  ProjectApiToken,
  RevokeProjectApiTokenInput,
} from "@societas/persistence-postgres";

import {
  createProjectApiTokenHandler,
  hashProjectApiTokenSecret,
  isProjectApiTokenRequest,
  mintProjectApiTokenSecret,
  type ProjectApiTokenPort,
} from "../src/index.js";
import type { ProductRequestIdentity } from "../src/google-auth-store.js";
import type { ProjectAccess } from "../src/project-access.js";

const NOW = "2026-08-02T03:00:00.000Z";
const EXPIRES = "2026-09-01T03:00:00.000Z";
const owner: ProductRequestIdentity = {
  actorId: "owner-1",
  email: "owner@example.test",
  displayName: "Owner",
  authMethod: "google",
};

function access(role: ProjectAccess["role"]): ProjectAccess {
  const edit = role === "owner" || role === "editor";
  return {
    projectId: "project-1",
    actor: { actorId: owner.actorId, email: owner.email, displayName: owner.displayName },
    role,
    capabilities: { read: true, edit, comment: edit || role === "commenter", manageMembers: role === "owner" },
  };
}

class MemoryTokens implements ProjectApiTokenPort {
  readonly values = new Map<string, ProjectApiToken>();
  lastCreate?: CreateProjectApiTokenInput;

  async listTokens(_tenantId: string, _projectId: string) {
    return [...this.values.values()].map((value) => structuredClone(value));
  }

  async createToken(input: CreateProjectApiTokenInput) {
    this.lastCreate = structuredClone(input);
    const token: ProjectApiToken = {
      tenantId: input.tenantId,
      projectId: input.projectId,
      tokenId: input.tokenId,
      name: input.name,
      scope: input.scope,
      status: "active",
      createdBy: input.createdBy,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
    };
    this.values.set(token.tokenId, token);
    return structuredClone(token);
  }

  async revokeToken(input: RevokeProjectApiTokenInput) {
    const current = this.values.get(input.tokenId);
    if (current === undefined) throw new Error("missing test token");
    const revoked: ProjectApiToken = { ...current, status: "revoked", revokedBy: input.revokedBy, revokedAt: input.revokedAt };
    this.values.set(revoked.tokenId, revoked);
    return structuredClone(revoked);
  }
}

test("Project API token helpers mint a closed secret and canonical digest", () => {
  const secret = mintProjectApiTokenSecret(() => Buffer.alloc(32, 7));
  assert.match(secret, /^canvas_pat_[A-Za-z0-9_-]{43}$/u);
  assert.match(hashProjectApiTokenSecret(secret), /^sha256:[0-9a-f]{64}$/u);
  assert.throws(() => hashProjectApiTokenSecret("canvas_pat_short"), /malformed/u);
});

test("Project owner creates, lists, and revokes an API token whose secret is returned once", async () => {
  const tokens = new MemoryTokens();
  const secret = mintProjectApiTokenSecret(() => Buffer.alloc(32, 9));
  const handler = createProjectApiTokenHandler(
    tokens,
    { tenantId: "tenant-1", projectId: "project-1" },
    { now: () => NOW, newId: () => "token-1", newSecret: () => secret },
  );
  const created = await handler({
    method: "POST",
    path: "/api/projects/project-1/api-tokens",
    body: { name: "CI", scope: "write", expiresAt: EXPIRES },
  }, owner, access("owner"));
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.body, {
    apiToken: {
      projectId: "project-1",
      tokenId: "token-1",
      name: "CI",
      scope: "write",
      status: "active",
      createdBy: "owner-1",
      createdAt: NOW,
      expiresAt: EXPIRES,
    },
    secret,
  });
  assert.equal(tokens.lastCreate?.tokenHash, hashProjectApiTokenSecret(secret));
  assert.equal(JSON.stringify(tokens.lastCreate).includes(secret), false);

  const listed = await handler({ method: "GET", path: "/api/projects/project-1/api-tokens" }, owner, access("owner"));
  assert.equal(listed.statusCode, 200);
  assert.equal(JSON.stringify(listed.body).includes(secret), false);
  const revoked = await handler({
    method: "POST",
    path: "/api/projects/project-1/api-tokens/token-1/revoke",
    body: { expectedStatus: "active" },
  }, owner, access("owner"));
  assert.equal((revoked.body as { apiToken: { status: string } }).apiToken.status, "revoked");
});

test("Project API token management fails closed across role, identity, scope, route, and body", async () => {
  const tokens = new MemoryTokens();
  const handler = createProjectApiTokenHandler(
    tokens,
    { tenantId: "tenant-1", projectId: "project-1" },
    { now: () => NOW, newId: () => "token-1", newSecret: () => mintProjectApiTokenSecret(() => Buffer.alloc(32, 1)) },
  );
  const request = {
    method: "POST",
    path: "/api/projects/project-1/api-tokens",
    body: { name: "CI", scope: "admin", expiresAt: EXPIRES },
  };
  assert.equal((await handler(request, owner, access("owner"))).statusCode, 400);
  assert.equal((await handler({ ...request, body: { name: "CI", scope: "read", expiresAt: EXPIRES } }, owner, access("editor"))).statusCode, 403);
  assert.equal((await handler({ ...request, body: { name: "CI", scope: "read", expiresAt: EXPIRES } }, {
    ...owner,
    authMethod: "api_token",
    apiTokenId: "token-other",
    apiTokenProjectId: "project-1",
    apiTokenScope: "write",
  }, access("owner"))).statusCode, 404);
  assert.equal((await handler({ method: "GET", path: "/api/projects/project-other/api-tokens" }, owner, access("owner"))).statusCode, 404);
  assert.equal(isProjectApiTokenRequest({ method: "GET", path: "/api/projects/project-1/api-tokens" }), true);
  assert.equal(isProjectApiTokenRequest({ method: "GET", path: "/api/projects/project-1/api-tokens-extra" }), false);
});
