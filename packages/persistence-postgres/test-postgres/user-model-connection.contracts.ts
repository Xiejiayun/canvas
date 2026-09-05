import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PostgresUserModelConnectionStore,
  UserModelConnectionStoreError,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-09-04T00:00:00.000Z";
const UPDATED_AT = "2026-09-04T01:00:00.000Z";

export function registerUserModelConnectionContracts(harness: PostgresContractHarness): void {
  test("user model connections are isolated, versioned, and deleted within actor scope", async () => {
    await harness.withDatabase(async ({ client }) => {
      const store = new PostgresUserModelConnectionStore(client);
      const first = await store.save({
        tenantId: "tenant-1",
        actorId: "actor-1",
        expectedVersion: 0,
        protocol: "openai-responses",
        baseUrl: "https://models.example.com/v1",
        model: "model-1",
        timeoutMs: 180_000,
        credentialEnvelope: { version: 1, ciphertext: "opaque" },
        verifiedAt: CREATED_AT,
        updatedAt: CREATED_AT,
      });

      assert.equal(first.version, 1);
      assert.equal((await store.get("tenant-1", "actor-2")), undefined);
      await assert.rejects(() => store.save({
        tenantId: first.tenantId,
        actorId: first.actorId,
        expectedVersion: 0,
        protocol: first.protocol,
        baseUrl: first.baseUrl,
        model: "stale",
        timeoutMs: first.timeoutMs,
        ...(first.credentialEnvelope === undefined ? {} : { credentialEnvelope: first.credentialEnvelope }),
        verifiedAt: first.verifiedAt,
        updatedAt: UPDATED_AT,
      }), (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");

      const second = await store.save({
        tenantId: first.tenantId,
        actorId: first.actorId,
        expectedVersion: 1,
        protocol: first.protocol,
        baseUrl: first.baseUrl,
        model: "model-2",
        timeoutMs: first.timeoutMs,
        ...(first.credentialEnvelope === undefined ? {} : { credentialEnvelope: first.credentialEnvelope }),
        verifiedAt: first.verifiedAt,
        updatedAt: UPDATED_AT,
      });
      assert.equal(second.version, 2);
      assert.equal(second.model, "model-2");
      assert.equal((await store.get("tenant-1", "actor-1"))?.credentialEnvelope !== undefined, true);

      await assert.rejects(() => store.delete("tenant-1", "actor-1", 1), (error: unknown) =>
        error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");
      await store.delete("tenant-1", "actor-1", 2);
      assert.equal(await store.get("tenant-1", "actor-1"), undefined);
    });
  });
}
