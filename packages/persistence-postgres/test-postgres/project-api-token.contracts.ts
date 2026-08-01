import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresProjectApiTokenStore,
  PostgresProjectMembershipStore,
  ProjectApiTokenStoreError,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-02T02:00:00.000Z";
const EXPIRES_AT = "2026-09-01T02:00:00.000Z";

async function seedOwner(client: SqlClient) {
  return new PostgresProjectMembershipStore(client).bootstrapOwner({
    tenantId: "tenant-api",
    projectId: "project-api",
    actorId: "actor-owner",
    email: "owner@example.test",
    displayName: "API Owner",
    createdAt: CREATED_AT,
    mode: "configured-owner",
  });
}

export function registerProjectApiTokenContracts(harness: PostgresContractHarness): void {
  test("[AT01] API tokens authenticate by digest, expose no secret, and revoke durably", async () => {
    await harness.withDatabase(async ({ client }) => {
      await seedOwner(client);
      const store = new PostgresProjectApiTokenStore(client);
      const created = await store.createToken({
        tenantId: "tenant-api",
        projectId: "project-api",
        tokenId: "token-1",
        tokenHash: `sha256:${"a".repeat(64)}`,
        name: "CI deployment",
        scope: "write",
        createdBy: "actor-owner",
        createdAt: CREATED_AT,
        expiresAt: EXPIRES_AT,
      });
      assert.deepEqual(created, {
        tenantId: "tenant-api",
        projectId: "project-api",
        tokenId: "token-1",
        name: "CI deployment",
        scope: "write",
        status: "active",
        createdBy: "actor-owner",
        createdAt: CREATED_AT,
        expiresAt: EXPIRES_AT,
      });
      assert.equal(JSON.stringify(await store.listTokens("tenant-api", "project-api", CREATED_AT)).includes("aaaa"), false);

      assert.deepEqual(await store.authenticateToken(`sha256:${"a".repeat(64)}`, "2026-08-02T02:01:00.000Z"), {
        projectId: "project-api",
        tokenId: "token-1",
        scope: "write",
        actorId: "actor-owner",
        email: "owner@example.test",
        displayName: "API Owner",
        expiresAt: EXPIRES_AT,
      });
      assert.equal((await store.listTokens("tenant-api", "project-api", "2026-08-02T02:01:00.000Z"))[0]?.lastUsedAt, "2026-08-02T02:01:00.000Z");
      await store.authenticateToken(`sha256:${"a".repeat(64)}`, "2026-08-02T02:10:00.000Z");
      assert.equal((await store.listTokens("tenant-api", "project-api", "2026-08-02T02:10:00.000Z"))[0]?.lastUsedAt, "2026-08-02T02:01:00.000Z");
      await store.authenticateToken(`sha256:${"a".repeat(64)}`, "2026-08-02T02:16:00.000Z");
      assert.equal((await store.listTokens("tenant-api", "project-api", "2026-08-02T02:16:00.000Z"))[0]?.lastUsedAt, "2026-08-02T02:16:00.000Z");

      const revoked = await store.revokeToken({
        tenantId: "tenant-api",
        projectId: "project-api",
        tokenId: "token-1",
        expectedStatus: "active",
        revokedBy: "actor-owner",
        revokedAt: "2026-08-02T02:17:00.000Z",
      });
      assert.equal(revoked.status, "revoked");
      assert.equal(await store.authenticateToken(`sha256:${"a".repeat(64)}`, "2026-08-02T02:18:00.000Z"), undefined);

      await store.createToken({
        tenantId: "tenant-api",
        projectId: "project-api",
        tokenId: "membership-bound",
        tokenHash: `sha256:${"f".repeat(64)}`,
        name: "membership bound",
        scope: "read",
        createdBy: "actor-owner",
        createdAt: CREATED_AT,
        expiresAt: EXPIRES_AT,
      });
      await client.query(
        "DELETE FROM project_membership WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3",
        ["tenant-api", "project-api", "actor-owner"],
      );
      assert.deepEqual(await store.listTokens("tenant-api", "project-api", CREATED_AT), []);
      assert.equal(await store.authenticateToken(`sha256:${"f".repeat(64)}`, CREATED_AT), undefined);
    });
  });

  test("[AT02] API token scope, expiry, creator membership, and quota fail closed", async () => {
    await harness.withDatabase(async ({ client }) => {
      await seedOwner(client);
      const store = new PostgresProjectApiTokenStore(client);
      await assert.rejects(
        store.createToken({
          tenantId: "tenant-api",
          projectId: "project-api",
          tokenId: "bad-scope",
          tokenHash: `sha256:${"b".repeat(64)}`,
          name: "bad",
          scope: "admin" as "read",
          createdBy: "actor-owner",
          createdAt: CREATED_AT,
          expiresAt: EXPIRES_AT,
        }),
        (error: unknown) => error instanceof ProjectApiTokenStoreError && error.code === "invalid_record",
      );
      await assert.rejects(
        store.createToken({
          tenantId: "tenant-api",
          projectId: "project-api",
          tokenId: "missing-member",
          tokenHash: `sha256:${"c".repeat(64)}`,
          name: "missing",
          scope: "read",
          createdBy: "actor-missing",
          createdAt: CREATED_AT,
          expiresAt: EXPIRES_AT,
        }),
        (error: unknown) => error instanceof ProjectApiTokenStoreError && error.code === "missing_creator",
      );
      await store.createToken({
        tenantId: "tenant-api",
        projectId: "project-api",
        tokenId: "expired",
        tokenHash: `sha256:${"d".repeat(64)}`,
        name: "expired later",
        scope: "read",
        createdBy: "actor-owner",
        createdAt: CREATED_AT,
        expiresAt: "2026-08-02T02:01:00.000Z",
      });
      assert.equal(await store.authenticateToken(`sha256:${"d".repeat(64)}`, "2026-08-02T02:01:00.000Z"), undefined);

      for (let index = 0; index < 49; index += 1) {
        await store.createToken({
          tenantId: "tenant-api",
          projectId: "project-api",
          tokenId: `quota-${index}`,
          tokenHash: `sha256:${index.toString(16).padStart(64, "0")}`,
          name: `quota ${index}`,
          scope: "read",
          createdBy: "actor-owner",
          createdAt: CREATED_AT,
          expiresAt: EXPIRES_AT,
        });
      }
      await assert.rejects(
        store.createToken({
          tenantId: "tenant-api",
          projectId: "project-api",
          tokenId: "quota-overflow",
          tokenHash: `sha256:${"e".repeat(64)}`,
          name: "quota overflow",
          scope: "read",
          createdBy: "actor-owner",
          createdAt: CREATED_AT,
          expiresAt: EXPIRES_AT,
        }),
        (error: unknown) => error instanceof ProjectApiTokenStoreError && error.code === "quota_exceeded",
      );
    });
  });
}
