import assert from "node:assert/strict";
import { GenerationFailure } from "../src/generation-failure.js";
import { test } from "node:test";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { emptyNativeGenerationDocument } from "../src/native-artifact-generation.js";

import { generateDemoPrototype } from "@societas/prototype-artifacts";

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

test("personal workflows use only the actor's encrypted model and fence removed or replaced connections", async () => {
  const store = new MemoryStore(), cipher = new ModelCredentialCipher(Buffer.alloc(32, 8));
  const { modelCredentialAad } = await import("../src/model-connection.js");
  const seed = (actorId: string, key: string) => {
    const connection: StoredUserModelConnection = { tenantId: "tenant", actorId, version: 1, protocol: "openai-responses", baseUrl: "http://127.0.0.1:18181/v1", model: `model-${actorId}`, timeoutMs: 5_000, verifiedAt: "2026-11-04T00:00:00Z", createdAt: "2026-11-04T00:00:00Z", updatedAt: "2026-11-04T00:00:00Z" };
    connection.credentialEnvelope = cipher.encrypt(key, modelCredentialAad({ tenantId: "tenant", actorId, protocol: connection.protocol, baseUrl: connection.baseUrl }));
    store.values.set(store.key("tenant", actorId), connection);
  };
  seed("one", "fixture-key-one"); seed("two", "fixture-key-two");
  const calls: Array<{ model: string; authorization: string | null }> = [];
  let replaceDuringResponse = false;
  const service = new UserModelConnectionService(store, { tenantId: "tenant", cipher, allowLoopbackHttp: true, fetchImpl: async (_url, init) => {
    calls.push({ model: JSON.parse(String(init?.body)).model, authorization: new Headers(init?.headers).get("authorization") });
    if (replaceDuringResponse) seed("one", "fixture-key-replaced-during-response");
    return Response.json({ output: [{ content: [{ type: "output_text", text: '{"items":["Account task"]}' }] }] });
  } });
  const request = () => ({ prompt: "Tasks", context: [], maxItems: 3, signal: new AbortController().signal });
  for (const actor of ["one", "two"]) assert.deepEqual((await (await service.workflowProvidersFor(actor)).listProvider.generate(request())).items, ["Account task"]);
  assert.deepEqual(calls, [{ model: "model-one", authorization: "Bearer fixture-key-one" }, { model: "model-two", authorization: "Bearer fixture-key-two" }]);
  await assert.rejects(service.workflowProvidersFor("outsider"), /Connect an account model/);
  const removed = await service.workflowProvidersFor("one");
  store.values.delete(store.key("tenant", "one"));
  await assert.rejects(removed.listProvider.generate(request()), /connection changed/);
  seed("one", "fixture-key-recreated");
  await assert.rejects(removed.listProvider.generate(request()), /connection changed/);
  assert.equal(calls.length, 2, "A cached provider cannot invoke removed or recreated credentials");
  replaceDuringResponse = true;
  await assert.rejects((await service.workflowProvidersFor("one")).listProvider.generate(request()), /connection changed/);
  assert.equal(calls.length, 3, "An old completed response is rejected rather than delivered under the new connection");
});

test("account 3D planning and isolated research re-resolve the requesting actor, even after connection removal", async () => {
  const signal = new AbortController().signal, subject = "LACK 304.499.08";
  let active = true, calls = 0;
  const service = new UserModelConnectionService(new MemoryStore(), { tenantId: "tenant-1", allowLoopbackHttp: true,
    copilot: { async resolveWorkflowModel() { return undefined; }, async deactivate() {}, async resolveProvider(actorId) {
      if (!active || actorId !== "owner") return undefined;
      return { id: "controlled-plan", async generate() { throw new Error("unused"); },
        async planScene(input) { calls++; assert.equal(input.signal, signal); return { action: "search", subject }; },
        async researchScene(input) { calls++; assert.equal(input.signal, signal); return [{ title: "Controlled", url: "https://catalog.example.com/table", excerpt: "550 mm" }]; } };
    } } });
  const provider = service.providerFor("owner"), searchInput = { subject, signal, interactiveApproval: true };
  assert.deepEqual(await provider.planScene!({ intent: subject, context: "", version: 1, search: "required", references: [], signal }), { action: "search", subject });
  assert.equal((await provider.researchScene!(searchInput))[0]?.excerpt, "550 mm");
  await assert.rejects(service.providerFor("other").researchScene!(searchInput), /Model connection is required/);
  active = false;
  await assert.rejects(provider.researchScene!(searchInput), /Model connection is required/);
  assert.equal(calls, 2);
});

test("account native review resolves only the requesting actor and preserves the exact image and cancellation signal", async () => {
  const controller = new AbortController(); let calls = 0;
  const request = { document: emptyNativeGenerationDocument({ kind: "scene", prototypeId: "review", intent: "Room", now: "2026-11-02T00:00:00.000Z" }),
    intent: "Review the entire room", selection: { kind: "scene" as const, viewId: "default" as const }, signal: controller.signal,
    image: { mediaType: "image/png" as const, base64: "controlled image bytes forwarded unchanged", width: 1024, height: 768 } };
  const service = new UserModelConnectionService(new MemoryStore(), { tenantId: "tenant-1", allowLoopbackHttp: true,
    copilot: { async resolveWorkflowModel() { return undefined; }, async deactivate() {}, async resolveProvider(actorId) {
      if (actorId !== "review-owner") return undefined;
      return { id: "controlled-review", async generate() { throw new Error("unused"); }, async reviewNative(input) { calls++; assert.equal(input, request); return { approved: false, feedback: "The view is clipped." }; } };
    } } });
  assert.deepEqual(await service.providerFor("review-owner").reviewNative!(request), { approved: false, feedback: "The view is clipped." });
  await assert.rejects(service.providerFor("outsider").reviewNative!(request), /Model connection is required/);
  assert.equal(calls, 1);
});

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
      name: "Account Running App", preset: "mobile", defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html",
      files: [{ path: "index.html", content: '<!doctype html><html><body><h1>Run with purpose</h1><p>A plan shaped around recovery.</p><button id="start">Start run</button><output id="status"></output><script>document.querySelector("#start").onclick=()=>{document.querySelector("#status").textContent="Your run has started"};</script></body></html>' }],
    };
    const review = { approved: true, feedback: "The run starts and the confirmation remains readable.", probes: JSON.stringify(body).includes("requested interactions have now run") ? [] : [1280, 390].map(width => ({ entrypoint: "index.html", width, type: "click", selector: "#start", value: null, key: null, expect: { selector: "#status", state: "text", value: "Your run has started" } })) };
    const text = body["text"] === undefined ? "OK" : JSON.stringify(isHtmlDesignRequest(body) ? htmlDesignBriefFixture() : (body["text"] as { format?: { name?: string } }).format?.name === "canvas_html_visual_review" ? review : artifact);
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
    htmlAppInspector: htmlInspectorFixture(),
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
  assert.equal((generated.body as { document?: { kind?: string } }).document?.kind, "html");
  const other = await handler({ method: "GET", path: "/api/account/model-connection" }, { ...identity, actorId: "google:user-2" });
  assert.equal(other.statusCode, 404);
});

test("retained account generation pins the saved OpenAI selection and preserves unbound clients", async () => {
  const store = new MemoryStore();
  let selected = false, calls = 0;
  const fetcher = modelFetch();
  const service = new UserModelConnectionService(store, { tenantId: "tenant-1", allowLoopbackHttp: true, htmlAppInspector: htmlInspectorFixture(),
    fetchImpl: async (...args) => { calls++; return fetcher(...args); },
    copilot: { async resolveWorkflowModel() { return undefined; }, async deactivate() {}, async resolveProvider() {
      return selected ? { ...deterministicPrototypeGenerationProvider, async generate(input) { calls++; return deterministicPrototypeGenerationProvider.generate(input); } } : undefined;
    } },
  });
  const connection = await service.save(identity.actorId, 0, { protocol: "openai-responses", baseUrl: "http://127.0.0.1:18181/v1", model: "gpt-test", timeoutMs: 180_000 });
  const expectedConnection = { source: "openai", version: connection.version, model: connection.model, timeoutMs: connection.timeoutMs,
    protocol: connection.protocol, baseUrl: connection.baseUrl, updatedAt: connection.updatedAt };
  const input = { intent: "Build a running app", prototypeId: "pinned-model", artifactKind: "mobile", expectedConnection };
  calls = 0;
  for (const changes of [{ version: connection.version + 1 }, { model: "another-model" }, { timeoutMs: 90_000 }, { protocol: "openai-chat-completions" }, { baseUrl: "https://another.example/v1" }, { updatedAt: "2026-10-01T00:00:00Z" }]) {
    await assert.rejects(service.generate(identity.actorId, { ...input, expectedConnection: { ...expectedConnection, ...changes } }), GenerationFailure);
  }
  selected = true;
  await assert.rejects(service.generate(identity.actorId, input), GenerationFailure);
  selected = false;
  await assert.rejects(service.generate(identity.actorId, { ...input, expectedConnection: { source: "github-copilot", version: 1, model: "gpt-test", timeoutMs: 180_000, updatedAt: connection.updatedAt } }), GenerationFailure);
  await assert.rejects(service.generate("different-actor", input), GenerationFailure);
  assert.equal(calls, 0, "No changed selection or account may invoke either provider");
  assert.equal((await service.generate(identity.actorId, input)).providerId, "account-model-connection");
  assert.ok(calls > 0);
  const before = calls;
  assert.equal((await service.generate(identity.actorId, { intent: input.intent, prototypeId: "legacy-model", artifactKind: "mobile" })).providerId, "account-model-connection");
  assert.ok(calls > before, "Existing clients without an expected connection remain compatible");
  const handler = createUserModelConnectionHandler(service);
  const beforeInvalid = calls;
  for (const expected of [{ ...expectedConnection, apiKey: "forbidden-fixture-key" }, { ...expectedConnection, version: 0 }, { ...expectedConnection, baseUrl: "https://user:password@example.test/v1" }, { source: "github-copilot", version: 1, model: "m", timeoutMs: 5000, updatedAt: connection.updatedAt, baseUrl: "https://example.test" }]) {
    assert.equal((await handler({ method: "POST", path: "/api/account/model-connection/generate", body: { ...input, expectedConnection: expected } }, identity)).statusCode, 400);
  }
  assert.equal(calls, beforeInvalid);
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
    tenantId: "tenant-1", allowLoopbackHttp: true, fetchImpl: modelFetch(), htmlAppInspector: htmlInspectorFixture(),
    copilot: {
      resolveWorkflowModel: async () => undefined,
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
    copilot: { resolveWorkflowModel: async () => undefined, resolveProvider: async () => undefined, deactivate: async () => { deactivated = true; } },
  });
  await assert.rejects(service.save(identity.actorId, 0, { protocol: "openai-responses", baseUrl: "http://127.0.0.1:18181/v1", model: "gpt-test", timeoutMs: 180_000 }), /HTTP 401/u);
  assert.equal(deactivated, false);
});

test("account generation accepts canonical local edits without durable Board records and rejects invalid scope before the provider", async () => {
  const store = new MemoryStore();
  const document = generateDemoPrototype({ kind: "web", prototypeId: "desktop-local", intent: "Dashboard", now: "2026-09-13T00:00:00Z" });
  if (document.kind !== "ui") throw new Error("UI required");
  document.sourceFiles = [{ path: "src/dashboard.tsx", content: "export const retained = true;" }];
  const observed: unknown[] = [];
  const service = new UserModelConnectionService(store, { tenantId: "tenant-1", allowLoopbackHttp: false, copilot: { resolveWorkflowModel: async () => undefined, deactivate: async () => {}, resolveProvider: async () => ({ id: "github-copilot", generate: async (input) => { observed.push(input.artifactEdit); return { document, providerId: "github-copilot" }; } }) } });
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
    htmlAppInspector: htmlInspectorFixture(),
    tenantId: "tenant-1", allowLoopbackHttp: true,
    copilot: {
      resolveWorkflowModel: async () => undefined,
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
