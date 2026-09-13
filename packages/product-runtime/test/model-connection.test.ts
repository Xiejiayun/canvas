import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ModelCredentialCipher,
  assertPublicModelEndpoint,
  modelCredentialAad,
  normalizeModelConnectionDraft,
} from "../src/model-connection.js";

test("normalizes one closed OpenAI-compatible model connection", () => {
  assert.deepEqual(normalizeModelConnectionDraft({
    protocol: "openai-responses",
    baseUrl: "https://models.example.com/v1/",
    model: "gpt-example",
    timeoutMs: 180_000,
    apiKey: " secret ",
  }, { requireModel: true, allowLoopbackHttp: false }), {
    protocol: "openai-responses",
    baseUrl: "https://models.example.com/v1",
    model: "gpt-example",
    timeoutMs: 180_000,
    apiKey: "secret",
  });

  assert.deepEqual(normalizeModelConnectionDraft({
    protocol: "openai-chat-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "local-model",
    timeoutMs: 30_000,
  }, { requireModel: true, allowLoopbackHttp: true }), {
    protocol: "openai-chat-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "local-model",
    timeoutMs: 30_000,
  });
});

test("hosted model endpoints reject private DNS results", async () => {
  await assert.rejects(() => assertPublicModelEndpoint(
    "https://models.example.com/v1",
    async () => [{ address: "127.0.0.1", family: 4 }],
  ), /public network addresses/u);
  await assert.doesNotReject(() => assertPublicModelEndpoint(
    "https://models.example.com/v1",
    async () => [{ address: "8.8.8.8", family: 4 }],
  ));
});

test("rejects unsafe, ambiguous, and open model connection drafts", () => {
  const base = { protocol: "openai-responses", model: "model", timeoutMs: 30_000 };
  for (const value of [
    { ...base, baseUrl: "http://models.example.com/v1" },
    { ...base, baseUrl: "https://user:secret@models.example.com/v1" },
    { ...base, baseUrl: "https://models.example.com/v1?key=secret" },
    { ...base, baseUrl: "https://models.example.com/v1#fragment" },
    { ...base, baseUrl: "https://models.example.com/v1", extra: true },
    { ...base, baseUrl: "https://models.example.com/v1", apiKey: "key", clearApiKey: true },
  ]) {
    assert.throws(() => normalizeModelConnectionDraft(value, { requireModel: true, allowLoopbackHttp: false }));
  }
});

test("encrypts a model key with actor-bound authenticated data and rejects tampering", () => {
  const cipher = new ModelCredentialCipher(Buffer.alloc(32, 7));
  const aad = modelCredentialAad({
    tenantId: "tenant-1",
    actorId: "actor-1",
    protocol: "openai-responses",
    baseUrl: "https://models.example.com/v1",
  });
  const envelope = cipher.encrypt("provider-secret", aad);

  assert.equal(cipher.decrypt(envelope, aad), "provider-secret");
  assert.equal("provider-secret" in envelope, false);
  assert.throws(() => cipher.decrypt(envelope, modelCredentialAad({
    tenantId: "tenant-1",
    actorId: "actor-2",
    protocol: "openai-responses",
    baseUrl: "https://models.example.com/v1",
  })));
  const tamperedCiphertext = Buffer.from(envelope.ciphertext, "base64url");
  tamperedCiphertext[0] = tamperedCiphertext[0]! ^ 1;
  assert.throws(() => cipher.decrypt({ ...envelope, ciphertext: tamperedCiphertext.toString("base64url") }, aad));
});
