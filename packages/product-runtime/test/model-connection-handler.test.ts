import assert from "node:assert/strict";
import { GenerationFailure } from "../src/generation-failure.js";
import { test } from "node:test";

import type { StoredUserModelConnection } from "@societas/persistence-postgres";

import {
  createUserModelConnectionHandler,
  ModelCredentialCipher,
  UserModelConnectionService,
  deterministicPrototypeGenerationProvider,
} from "../src/index.js";

class MemoryStore {
  readonly values = new Map<string, StoredUserModelConnection>();
  key(tenantId: string, actorId: string) { return `${tenantId}\u0000${actorId}`; }
  async get(tenantId: string, actorId: string) { return structuredClone(this.values.get(this.key(tenantId, actorId))); }
  async save(input: Omit<StoredUserModelConnection, "version" | "createdAt"> & { expectedVersion: number }) {
    const key = this.key(input.tenantId, input.actorId);
    const current = this.values.get(key);
    if ((current?.version ?? 0) !== input.expectedVersion) throw new Error("conflict");
    const value: StoredUserModelConnection = {
      tenantId: input.tenantId,
      actorId: input.actorId,
      version: input.expectedVersion + 1,
      protocol: input.protocol,
      baseUrl: input.baseUrl,
      model: input.model,
      timeoutMs: input.timeoutMs,
      ...(input.credentialEnvelope === undefined ? {} : { credentialEnvelope: structuredClone(input.credentialEnvelope) }),
      verifiedAt: input.verifiedAt,
      createdAt: current?.createdAt ?? input.updatedAt,
      updatedAt: input.updatedAt,
    };
    this.values.set(key, value);
    return structuredClone(value);
  }
  async delete(tenantId: string, actorId: string, expectedVersion: number) {
    const key = this.key(tenantId, actorId);
    if (this.values.get(key)?.version !== expectedVersion) throw new Error("conflict");
    this.values.delete(key);
  }
}

const identity = {
  actorId: "google:user-1",
  email: "user@example.com",
  displayName: "User",
  authMethod: "google" as const,
};

function modelFetch(): typeof fetch {
  return (async (input, init) => {
    if (String(input).endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "gpt-test" }] }), { status: 200 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const artifact = {
      name: "Account Running App",
      preset: "mobile",
      experience: {
        version: 1, platform: "mobile-web", layout: "responsive", language: "en", designSystemRevisionId: null,
        tokens: [{ name: "text", value: "#111827" }, { name: "background", value: "#ffffff" }],
        brief: { originalPrompt: "Plan a run", audience: "Runners (inferred)", primaryTask: "Start a run", artDirection: "Clear, calm fitness interface (inferred)", assumptions: ["This is a local running simulation."] },
        flows: [{ name: "Start a run", entryPageKey: "home", completionPageKey: "running" }], initialState: [],
      },
      pageOrderKeys: ["home"],
      pages: [{
        key: "home",
        name: "Home",
        width: 390,
        height: 844,
        rootNodeKeys: ["root"],
        nodes: [
          { key: "root", type: "container", parentKey: null, x: 0, y: 0, width: 390, height: 844, layout: "vertical", childKeys: ["title", "copy", "action"], fill: "#ffffff", gap: 16, padding: 24 },
          { key: "title", type: "text", parentKey: "root", x: 24, y: 32, width: 342, height: 60, text: "Run with purpose", fontSize: 32, color: "#111827" },
          { key: "copy", type: "text", parentKey: "root", x: 24, y: 112, width: 342, height: 52, text: "A plan shaped around recovery.", fontSize: 18, color: "#4b5563" },
          { key: "action", type: "button", parentKey: "root", x: 24, y: 190, width: 342, height: 48, label: "Start run", navigateToPageKey: "running" },
        ],
      }, {
        key: "running", name: "Running", width: 390, height: 844, state: "success", nodes: [
          { key: "root", type: "container", parentKey: null, x: 0, y: 0, width: 390, height: 844, layout: "vertical", fill: "#ffffff", gap: 16, padding: 24 },
          { key: "title", type: "text", parentKey: "root", x: 24, y: 32, width: 342, height: 60, text: "Your run has started", fontSize: 32, color: "#111827" },
          { key: "copy", type: "text", parentKey: "root", x: 24, y: 112, width: 342, height: 52, text: "Local simulation only. No location data is recorded.", fontSize: 18, color: "#4b5563" },
          { key: "action", type: "button", parentKey: "root", x: 24, y: 190, width: 342, height: 48, label: "Return to plan", navigateToPageKey: "home" },
        ],
      }],
    };
    const text = body["text"] === undefined ? "OK" : JSON.stringify(artifact);
    return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text }] }] }), { status: 200 });
  }) as typeof fetch;
}

test("account model connection saves encrypted credentials and returns only redacted metadata", async () => {
  const store = new MemoryStore();
  const service = new UserModelConnectionService(store, {
    tenantId: "tenant-1",
    cipher: new ModelCredentialCipher(Buffer.alloc(32, 9)),
    allowLoopbackHttp: false,
    fetchImpl: modelFetch(),
    now: () => "2026-09-04T00:00:00.000Z",
    resolveHost: async () => [{ address: "8.8.8.8", family: 4 }],
  });
  const handler = createUserModelConnectionHandler(service);

  const saved = await handler({
    method: "PUT",
    path: "/api/account/model-connection",
    body: {
      expectedVersion: 0,
      connection: {
        protocol: "openai-responses",
        baseUrl: "https://models.example.com/v1",
        model: "gpt-test",
        timeoutMs: 180_000,
        apiKey: "provider-secret",
      },
    },
  }, identity);

  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.body, {
    connection: {
      version: 1,
      protocol: "openai-responses",
      baseUrl: "https://models.example.com/v1",
      model: "gpt-test",
      timeoutMs: 180_000,
      hasApiKey: true,
      verifiedAt: "2026-09-04T00:00:00.000Z",
      updatedAt: "2026-09-04T00:00:00.000Z",
    },
  });
  const durable = store.values.get(store.key("tenant-1", identity.actorId));
  assert.notEqual(durable?.credentialEnvelope?.["ciphertext"], "provider-secret");
  assert.equal(JSON.stringify(saved.body).includes("provider-secret"), false);

  const read = await handler({ method: "GET", path: "/api/account/model-connection" }, identity);
  assert.deepEqual(read.body, saved.body);
  const generated = await handler({
    method: "POST",
    path: "/api/account/model-connection/generate",
    body: { intent: "Build a running app", prototypeId: "account-prototype", artifactKind: "mobile" },
  }, identity);
  assert.equal(generated.statusCode, 200);
  assert.equal((generated.body as { providerId?: string }).providerId, "account-model-connection");
  assert.equal((generated.body as { document?: { kind?: string } }).document?.kind, "ui");
  const other = await handler({ method: "GET", path: "/api/account/model-connection" }, { ...identity, actorId: "google:user-2" });
  assert.equal(other.statusCode, 404);
});

test("account generation preserves typed failures and sanitizes provider TypeErrors", async () => {
  for (const error of [new GenerationFailure("generation_timeout", { provider: "copilot-sdk", stage: "task", model: "gpt-test", timeoutMs: 180000, elapsedMs: 180000 }), new TypeError("private-provider-token")]) {
    const service = new UserModelConnectionService(new MemoryStore(), { tenantId: "tenant-1", allowLoopbackHttp: false });
    service.providerFor = () => ({ id: "provider", async generate() { throw error; } });
    const handler = createUserModelConnectionHandler(service);
    const result = await handler({ method: "POST", path: "/api/account/model-connection/generate", body: { intent: "Run", prototypeId: "local-run", artifactKind: "mobile" } }, identity);
    assert.equal(result.statusCode, 502);
    assert.equal((result.body as { rejection: { code: string } }).rejection.code, error instanceof GenerationFailure ? "generation_timeout" : "generation_provider_failed");
    assert.doesNotMatch(JSON.stringify(result), /private-provider-token/);
    const invalid = await handler({ method: "POST", path: "/api/account/model-connection/generate", body: { intent: "", prototypeId: "local-run", artifactKind: "mobile" } }, identity);
    assert.equal(invalid.statusCode, 400);
  }
});

test("account model connection routes require a signed-in human identity", async () => {
  const service = new UserModelConnectionService(new MemoryStore(), {
    tenantId: "tenant-1",
    cipher: new ModelCredentialCipher(Buffer.alloc(32, 9)),
    allowLoopbackHttp: false,
    fetchImpl: modelFetch(),
    now: () => "2026-09-04T00:00:00.000Z",
    resolveHost: async () => [{ address: "8.8.8.8", family: 4 }],
  });
  const handler = createUserModelConnectionHandler(service);

  assert.equal((await handler({ method: "GET", path: "/api/account/model-connection" }, undefined)).statusCode, 401);
  assert.equal((await handler({ method: "GET", path: "/api/account/model-connection" }, { ...identity, authMethod: "service" })).statusCode, 404);
});

test("account generation uses selected Copilot without an OpenAI row and switches back after saving OpenAI", async () => {
  const store = new MemoryStore();
  let selected = true;
  const service = new UserModelConnectionService(store, {
    tenantId: "tenant-1", allowLoopbackHttp: true, fetchImpl: modelFetch(),
    copilot: {
      resolveProvider: async (actorId) => {
        assert.equal(actorId, identity.actorId);
        return selected ? { id: "github-copilot", generate: async (input) => ({ ...await deterministicPrototypeGenerationProvider.generate(input), providerId: "github-copilot" }) } : undefined;
      },
      deactivate: async (actorId) => { assert.equal(actorId, identity.actorId); selected = false; },
    },
  });
  const input = { intent: "A mobile running app", prototypeId: "prototype-1", artifactKind: "mobile" };
  assert.equal((await service.generate(identity.actorId, input)).providerId, "github-copilot");
  assert.equal(store.values.size, 0);
  await service.save(identity.actorId, 0, { protocol: "openai-responses", baseUrl: "http://127.0.0.1:18181/v1", model: "gpt-test", timeoutMs: 180_000 });
  assert.equal(selected, false);
  assert.equal((await service.generate(identity.actorId, input)).providerId, "account-model-connection");
  selected = true;
  assert.equal((await service.generate(identity.actorId, input)).providerId, "github-copilot");
  assert.equal((await service.get(identity.actorId))?.model, "gpt-test");
});

test("a failed OpenAI save keeps Copilot selected", async () => {
  let deactivated = false;
  const service = new UserModelConnectionService(new MemoryStore(), {
    tenantId: "tenant-1", allowLoopbackHttp: true,
    fetchImpl: async () => new Response("", { status: 401 }),
    copilot: { resolveProvider: async () => undefined, deactivate: async () => { deactivated = true; } },
  });
  await assert.rejects(service.save(identity.actorId, 0, { protocol: "openai-responses", baseUrl: "http://127.0.0.1:18181/v1", model: "gpt-test", timeoutMs: 180_000 }), /HTTP 401/u);
  assert.equal(deactivated, false);
});

test("account generation accepts canonical local edits without durable Board records and rejects invalid scope before the provider", async () => {
  const store = new MemoryStore();
  const document = (await deterministicPrototypeGenerationProvider.generate({ kind: "web", prototypeId: "desktop-local", intent: "Dashboard", now: "2026-09-13T00:00:00Z" })).document;
  if (document.kind !== "ui") throw new Error("UI required");
  document.sourceFiles = [{ path: "src/dashboard.tsx", content: "export const retained = true;" }];
  const observed: unknown[] = [];
  const service = new UserModelConnectionService(store, { tenantId: "tenant-1", allowLoopbackHttp: false, copilot: { deactivate: async () => {}, resolveProvider: async () => ({ id: "github-copilot", generate: async (input) => { observed.push(input.artifactEdit); return { document, providerId: "github-copilot" }; } }) } });
  const handler = createUserModelConnectionHandler(service);
  const pageId = document.pageOrder[0]!;
  const nodeId = Object.keys(document.pages[pageId]!.nodes)[0]!;
  const request = { method: "POST", path: "/api/account/model-connection/generate", body: { intent: "Improve this local artifact", prototypeId: document.prototypeId, artifactKind: "web", artifactEdit: { document, scope: "selection", pageId, semanticObjectIds: [nodeId] } } };
  for (const scope of ["prototype", "page", "selection"]) {
    const artifactEdit = { ...request.body.artifactEdit, scope };
    const result = await handler({ ...request, body: { ...request.body, artifactEdit } }, identity);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(observed.at(-1), artifactEdit);
  }
  for (const artifactEdit of [
    { ...request.body.artifactEdit, scope: "canvas" },
    { ...request.body.artifactEdit, pageId: "missing" },
    { ...request.body.artifactEdit, semanticObjectIds: ["missing"] },
    { ...request.body.artifactEdit, semanticObjectIds: ["constructor"] },
    { ...request.body.artifactEdit, pageId: "constructor" },
    { ...request.body.artifactEdit, document: { ...document, prototypeId: "other" } },
    { ...request.body.artifactEdit, onInteraction: "untrusted" },
  ]) assert.equal((await handler({ ...request, body: { ...request.body, artifactEdit } }, identity)).statusCode, 400);
  assert.equal(observed.length, 3);
  assert.equal(store.values.size, 0);
});

test("account Copilot generation forwards trusted progress, user interactions, and abort signals through the closed handler", async () => {
  const controller = new AbortController();
  const progress = {
    steps: [{ id: "research", label: "Research the requested app", status: "complete" as const }],
    sources: [{ title: "Source", url: "https://example.com/research" }],
  };
  const observed: unknown[] = [];
  let providerCalls = 0;
  const service = new UserModelConnectionService(new MemoryStore(), {
    tenantId: "tenant-1", allowLoopbackHttp: true,
    copilot: {
      deactivate: async () => {},
      resolveProvider: async (actorId) => {
        assert.equal(actorId, identity.actorId);
        return {
          id: "github-copilot",
          generate: async (input) => {
            providerCalls++;
            assert.equal(input.signal, controller.signal);
            assert.deepEqual(await input.onInteraction?.({ kind: "question", question: "Which platform?" }), { kind: "answer", answer: "Web", wasFreeform: true });
            input.onProgress?.(progress);
            return { ...await deterministicPrototypeGenerationProvider.generate(input), providerId: "github-copilot", progress };
          },
        };
      },
    },
  });
  const handler = createUserModelConnectionHandler(service);
  const request = { method: "POST", path: "/api/account/model-connection/generate", body: { intent: "Research and build", prototypeId: "prototype-1", artifactKind: "web" } };
  const response = await handler(request, identity, controller.signal, (event) => observed.push(event), async (question) => {
    assert.equal(question.kind, "question");
    return { kind: "answer", answer: "Web", wasFreeform: true };
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual((response.body as { progress: unknown }).progress, progress);
  assert.deepEqual(observed, [progress]);
  assert.equal((await handler({ ...request, onProgress: "untrusted" }, identity)).statusCode, 400);
  assert.equal((await handler({ ...request, body: { ...request.body, onInteraction: "untrusted" } }, identity)).statusCode, 400);
  assert.equal((await handler({ ...request, body: { ...request.body, onProgress: "untrusted" } }, identity)).statusCode, 400);
  assert.equal((await handler(request)).statusCode, 401);
  assert.equal(providerCalls, 1);
});
