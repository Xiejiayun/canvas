import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PostgresGitHubCopilotConnectionStore,
  PostgresUserModelConnectionStore,
  UserModelConnectionStoreError,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

export function registerGitHubCopilotConnectionContracts(harness: PostgresContractHarness): void {
  test("GitHub Copilot connections preserve OpenAI settings and isolate credential refresh from model selection", async () => {
    await harness.withDatabase(async ({ client }) => {
      const now = new Date().toISOString();
      const copilot = new PostgresGitHubCopilotConnectionStore(client);
      const openai = new PostgresUserModelConnectionStore(client);
      const previous = await openai.save({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 0,
        protocol: "openai-responses", baseUrl: "https://models.example.com/v1", model: "openai-model", timeoutMs: 180_000,
        credentialEnvelope: { ciphertext: "original-secret" }, verifiedAt: now, updatedAt: now });
      const connected = await copilot.connect({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 0,
        githubUser: { id: "123", login: "member" }, credentialEnvelope: { ciphertext: "encrypted-oauth" }, now });
      assert.equal(connected.version, 1);
      assert.equal(connected.model, "");
      assert.equal(connected.selected, false);
      assert.equal(await copilot.get("tenant-1", "actor-2"), undefined);
      assert.equal(await copilot.get("tenant-2", "actor-1"), undefined);
      const selected = await copilot.saveSettings({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 1,
        expectedAuthorizationId: connected.authorizationId,
        model: "copilot-model", timeoutMs: 60_000, verifiedAt: now });
      assert.equal(selected.version, 2);
      assert.equal(selected.selected, true);
      assert.equal(await copilot.replaceCredential("tenant-1", "actor-1", selected.credentialVersion, { ciphertext: "fresh" }), true);
      assert.equal(await copilot.replaceCredential("tenant-1", "actor-1", selected.credentialVersion, { ciphertext: "stale" }), false);
      const refreshed = await copilot.get("tenant-1", "actor-1");
      assert.equal(refreshed?.version, 2);
      assert.deepEqual(refreshed?.credentialEnvelope, { ciphertext: "fresh" });
      assert.equal(refreshed?.selected, true);
      await assert.rejects(() => copilot.disconnect("tenant-1", "actor-1", 1), (error: unknown) =>
        error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");
      await copilot.deactivate("tenant-1", "actor-1");
      const inactive = await copilot.get("tenant-1", "actor-1");
      assert.equal(inactive?.selected, false);
      assert.equal(inactive?.model, "copilot-model");
      await copilot.disconnect("tenant-1", "actor-1", inactive!.version);
      const reconnected = await copilot.connect({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 0,
        githubUser: { id: "456", login: "new-member" }, credentialEnvelope: { ciphertext: "new-auth" }, now });
      assert.notEqual(reconnected.credentialVersion, refreshed?.credentialVersion);
      await assert.rejects(() => copilot.saveSettings({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 1,
        expectedAuthorizationId: connected.authorizationId, model: "stale-probe", timeoutMs: 60_000, verifiedAt: now }),
      (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");
      assert.equal(await copilot.replaceCredential("tenant-1", "actor-1", refreshed!.credentialVersion, { ciphertext: "late-refresh" }), false);
      assert.deepEqual(await openai.get("tenant-1", "actor-1"), previous);
    });
  });

  test("GitHub Copilot OAuth attempts require the actor and browser, expire, and can only be consumed once", async () => {
    await harness.withDatabase(async ({ client }) => {
      const store = new PostgresGitHubCopilotConnectionStore(client);
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      const attempt = { tenantId: "tenant-1", actorId: "actor-1", stateHash: "state-hash", browserTokenHash: "browser-hash",
        codeVerifier: "a".repeat(43), expectedVersion: 0, expiresAt };
      await store.createAttempt(attempt);
      assert.equal(await store.consumeAttempt("tenant-2", "state-hash", "browser-hash", "actor-1", now), undefined);
      assert.equal(await store.consumeAttempt("tenant-1", "state-hash", "wrong-browser", "actor-1", now), undefined);
      assert.equal(await store.consumeAttempt("tenant-1", "state-hash", "browser-hash", "actor-2", now), undefined);
      const results = await Promise.all([
        store.consumeAttempt("tenant-1", "state-hash", "browser-hash", "actor-1", now),
        store.consumeAttempt("tenant-1", "state-hash", "browser-hash", "actor-1", now),
      ]);
      assert.equal(results.filter((item) => item !== undefined).length, 1);
      assert.deepEqual(results.find((item) => item !== undefined), { ...attempt, expectedAuthorizationId: null });
      await store.createAttempt({ ...attempt, stateHash: "expired" });
      assert.equal(await store.consumeAttempt("tenant-1", "expired", "browser-hash", "actor-1", expiresAt), undefined);
      await store.createAttempt({ ...attempt, stateHash: "cancelled" });
      await store.disconnect("tenant-1", "actor-1", 0);
      assert.equal(await store.consumeAttempt("tenant-1", "cancelled", "browser-hash", "actor-1", now), undefined);
      const original = await store.connect({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 0,
        githubUser: { id: "123", login: "member" }, credentialEnvelope: { ciphertext: "original" }, now });
      await store.createAttempt({ ...attempt, stateHash: "pending-reauthorization", expectedVersion: original.version });
      const consumed = await store.consumeAttempt("tenant-1", "pending-reauthorization", "browser-hash", "actor-1", now);
      assert.equal(consumed?.expectedAuthorizationId, original.authorizationId);
      await store.disconnect("tenant-1", "actor-1", 1);
      await store.connect({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: 0,
        githubUser: { id: "456", login: "replacement" }, credentialEnvelope: { ciphertext: "replacement" }, now });
      await assert.rejects(() => store.connect({ tenantId: "tenant-1", actorId: "actor-1", expectedVersion: consumed!.expectedVersion,
        expectedAuthorizationId: consumed!.expectedAuthorizationId, githubUser: { id: "123", login: "member" },
        credentialEnvelope: { ciphertext: "late-oauth-callback" }, now }),
      (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");
    });
  });

  test("GitHub Copilot rejects stale browser versions after disconnecting and recreating the connection", async () => {
    await harness.withDatabase(async ({ client }) => {
      const store = new PostgresGitHubCopilotConnectionStore(client);
      const now = new Date().toISOString();
      const actor = { tenantId: "tenant-1", actorId: "actor-1" };
      const first = await store.connect({ ...actor, expectedVersion: 0,
        githubUser: { id: "123", login: "first-account" }, credentialEnvelope: { ciphertext: "first" }, now });
      const staleTab = await store.saveSettings({ ...actor, expectedVersion: first.version,
        expectedAuthorizationId: first.authorizationId, model: "first-model", timeoutMs: 60_000, verifiedAt: now });
      await store.disconnect(actor.tenantId, actor.actorId, staleTab.version);
      const second = await store.connect({ ...actor, expectedVersion: 0,
        githubUser: { id: "456", login: "second-account" }, credentialEnvelope: { ciphertext: "second" }, now });
      const selected = await store.saveSettings({ ...actor, expectedVersion: second.version,
        expectedAuthorizationId: second.authorizationId, model: "second-model", timeoutMs: 90_000, verifiedAt: now });
      assert.ok(second.version > staleTab.version);
      assert.ok(selected.version > second.version);
      const conflict = (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record";
      await assert.rejects(() => store.disconnect(actor.tenantId, actor.actorId, staleTab.version), conflict);
      await assert.rejects(() => store.saveSettings({ ...actor, expectedVersion: staleTab.version,
        expectedAuthorizationId: selected.authorizationId, model: "stale-browser-model", timeoutMs: 30_000, verifiedAt: now }), conflict);
      assert.deepEqual(await store.get(actor.tenantId, actor.actorId), selected);
      const reauthorized = await store.connect({ ...actor, expectedVersion: selected.version,
        githubUser: second.githubUser, credentialEnvelope: { ciphertext: "reauthorized" }, now });
      assert.ok(reauthorized.version > selected.version);
      await store.deactivate(actor.tenantId, actor.actorId);
      const inactive = await store.get(actor.tenantId, actor.actorId);
      assert.ok(inactive !== undefined && inactive.version > reauthorized.version);
      assert.equal(inactive.selected, false);
    });
  });
}
