import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  UserModelConnectionStoreError,
  type ConnectGitHubCopilotInput,
  type SaveGitHubCopilotSettingsInput,
  type StoredGitHubCopilotConnection,
} from "@societas/persistence-postgres";
import { generateDemoPrototype } from "@societas/prototype-artifacts";

import {
  GitHubCopilotConnectionService,
  githubCopilotCredentialAad,
  type GitHubCopilotConnectionServiceOptions,
  type GitHubCopilotConnectionStorePort,
  type GitHubCopilotCredential,
  type GitHubCopilotSdkPort,
} from "../src/github-copilot-connection.js";
import { ModelCredentialCipher } from "../src/model-connection.js";
import { UserModelConnectionService } from "../src/model-connection-handler.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { emptyNativeGenerationDocument } from "../src/native-artifact-generation.js";

const NOW = "2026-09-13T00:00:00.000Z";
const FUTURE = "2026-09-13T02:00:00.000Z";
const cipher = new ModelCredentialCipher(Buffer.alloc(32, 7));

class MemoryStore implements GitHubCopilotConnectionStorePort {
  readonly values = new Map<string, StoredGitHubCopilotConnection>();
  #nextVersion = 0;
  key(tenantId: string, actorId: string) { return JSON.stringify([tenantId, actorId]); }
  async get(tenantId: string, actorId: string) { return structuredClone(this.values.get(this.key(tenantId, actorId))); }
  async connect(input: ConnectGitHubCopilotInput) {
    const key = this.key(input.tenantId, input.actorId);
    const current = this.values.get(key);
    if ((current?.version ?? 0) !== input.expectedVersion) throw new UserModelConnectionStoreError("conflicting_record", "conflict");
    if (input.expectedAuthorizationId !== undefined && (current?.authorizationId ?? null) !== input.expectedAuthorizationId) throw new UserModelConnectionStoreError("conflicting_record", "conflict");
    const sameUser = current?.githubUser.id === input.githubUser.id;
    const saved: StoredGitHubCopilotConnection = {
      tenantId: input.tenantId, actorId: input.actorId, version: ++this.#nextVersion, authorizationId: randomUUID(), credentialVersion: randomUUID(),
      githubUser: structuredClone(input.githubUser), credentialEnvelope: structuredClone(input.credentialEnvelope),
      selected: sameUser ? current!.selected : false, model: sameUser ? current!.model : "",
      timeoutMs: sameUser ? current!.timeoutMs : 180_000,
      ...(sameUser && current?.verifiedAt !== undefined ? { verifiedAt: current.verifiedAt } : {}),
      createdAt: current?.createdAt ?? input.now, updatedAt: input.now,
    };
    this.values.set(key, saved);
    return structuredClone(saved);
  }
  async saveSettings(input: SaveGitHubCopilotSettingsInput) {
    const key = this.key(input.tenantId, input.actorId);
    const current = this.values.get(key);
    if (current?.version !== input.expectedVersion || current.authorizationId !== input.expectedAuthorizationId) throw new UserModelConnectionStoreError("conflicting_record", "conflict");
    const saved = { ...current, version: ++this.#nextVersion, selected: true, model: input.model, timeoutMs: input.timeoutMs, verifiedAt: input.verifiedAt, updatedAt: input.verifiedAt };
    this.values.set(key, saved);
    return structuredClone(saved);
  }
  async replaceCredential(tenantId: string, actorId: string, expectedCredentialVersion: string, credentialEnvelope: Record<string, unknown>) {
    const current = this.values.get(this.key(tenantId, actorId));
    if (current?.credentialVersion !== expectedCredentialVersion) return false;
    current.credentialVersion = randomUUID();
    current.credentialEnvelope = structuredClone(credentialEnvelope);
    return true;
  }
  async disconnect(tenantId: string, actorId: string, expectedVersion: number) {
    const key = this.key(tenantId, actorId);
    if ((this.values.get(key)?.version ?? 0) !== expectedVersion) throw new UserModelConnectionStoreError("conflicting_record", "conflict");
    this.values.delete(key);
  }
  async deactivate(tenantId: string, actorId: string) {
    const current = this.values.get(this.key(tenantId, actorId));
    if (current?.selected === true) { current.selected = false; current.version = ++this.#nextVersion; }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(options: Partial<GitHubCopilotConnectionServiceOptions> = {}, store = new MemoryStore()) {
  const tokens: string[] = [];
  const sdk: GitHubCopilotSdkPort = {
    async listModels(input) { tokens.push(await input.tokenProvider()); return [{ id: "model-1", name: "Model One" }]; },
    async testConnection(input) { tokens.push(await input.tokenProvider()); },
    createProvider(input) {
      return {
        id: "github-copilot",
        async generate(request) {
          tokens.push(await input.tokenProvider());
          return { providerId: "github-copilot", document: generateDemoPrototype(request) };
        },
        async reviewNative() { tokens.push(await input.tokenProvider()); return { approved: true, feedback: "Controlled review fixture" }; },
      };
    },
  };
  const service = new GitHubCopilotConnectionService(store, { tenantId: "tenant-1", cipher, now: () => NOW, sdk, htmlAppInspector: htmlInspectorFixture(), ...options });
  return { service, store, tokens, sdk };
}

async function connect(service: GitHubCopilotConnectionService, credential: GitHubCopilotCredential = { accessToken: "private-access" }, version = 0) {
  return service.connect("actor-1", { githubUser: { id: "123", login: "owner" }, credential }, version);
}

test("retained Copilot generation rejects changes before obtaining a model token", async () => {
  const { service, tokens } = fixture();
  const connected = await connect(service);
  const saved = await service.save("actor-1", connected.version, { model: "model-1", timeoutMs: 90_000 });
  const expected = { version: saved.version, model: saved.model!, timeoutMs: saved.timeoutMs, updatedAt: saved.updatedAt! };
  const before = tokens.length;
  for (const changes of [{ version: saved.version + 1 }, { model: "model-2" }, { timeoutMs: 60_000 }, { updatedAt: FUTURE }]) {
    await assert.rejects(service.resolveProvider("actor-1", { ...expected, ...changes }), /original.*connection changed/);
  }
  assert.equal(tokens.length, before);
  const provider = await service.resolveProvider("actor-1", expected);
  assert.ok(provider);
  await provider.generate({ kind: "diagram", prototypeId: "pinned", intent: "Flow", now: NOW });
  assert.equal(tokens.length, before + 1);
  await service.save("actor-1", saved.version, { model: "model-1", timeoutMs: 60_000 });
  const afterSave = tokens.length;
  await assert.rejects(provider.generate({ kind: "diagram", prototypeId: "pinned", intent: "Flow", now: NOW }), /connection changed/);
  assert.equal(tokens.length, afterSave);
});

test("structured Copilot workflows bind the selected authorization and reject late results after disconnection", async () => {
  const base = fixture(), tokens: string[] = [];
  let disconnectDuringRequest = false;
  const { service } = fixture({ sdk: { ...base.sdk, createWorkflowModel(options) { return { id: "github-copilot", async generate(input) {
    tokens.push(await options.tokenProvider());
    if (disconnectDuringRequest) await service.disconnect("actor-1", (await service.status("actor-1")).version);
    return input.parse({ items: ["Owned task"] });
  } }; } } });
  await connect(service); await service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 });
  const { createStructuredWorkflowProviders } = await import("../src/workflow-structured-provider.js");
  const model = await service.resolveWorkflowModel("actor-1"); assert.ok(model);
  assert.equal(await service.resolveWorkflowModel("outsider"), undefined);
  const request = () => ({ prompt: "Tasks", context: [], maxItems: 2, signal: new AbortController().signal });
  assert.deepEqual((await createStructuredWorkflowProviders(model).listProvider.generate(request())).items, ["Owned task"]);
  disconnectDuringRequest = true;
  await assert.rejects(createStructuredWorkflowProviders(model).listProvider.generate(request()), /connection changed/);
  await assert.rejects(createStructuredWorkflowProviders(model).listProvider.generate(request()), /connection changed/);
  assert.deepEqual(tokens, ["private-access", "private-access"]);
});

test("Copilot status is redacted and actor-bound, and selection requires real generation", async () => {
  const { service, store, tokens } = fixture();
  assert.deepEqual(await service.status("actor-1"), { version: 0, authorized: false, selected: false, model: "", timeoutMs: 180_000 });
  const connected = await connect(service);
  assert.equal(connected.authorized, true);
  assert.equal(connected.selected, false);
  assert.equal(JSON.stringify(connected).includes("private-access"), false);
  assert.equal(JSON.stringify([...store.values.values()]).includes("private-access"), false);
  assert.equal((await service.status("actor-2")).authorized, false);
  assert.equal(await service.resolveProvider("actor-1"), undefined);
  const tested = await service.test("actor-1", { model: "", timeoutMs: 180_000 });
  assert.deepEqual(tested.models, ["model-1"]);
  assert.equal(tested.model, "model-1");
  assert.equal((await service.status("actor-1")).selected, false);
  const saved = await service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 });
  assert.equal(saved.version, 2);
  assert.equal(saved.selected, true);
  const provider = await service.resolveProvider("actor-1");
  assert.ok(provider);
  const generated = await provider.generate({ kind: "mobile", prototypeId: "prototype-1", intent: "Create a running app", now: NOW });
  assert.equal(generated.document.kind, "ui");
  assert.ok(tokens.length >= 5 && tokens.every((token) => token === "private-access"));
  await service.deactivate("actor-1");
  assert.equal(await service.resolveProvider("actor-1"), undefined);
  assert.equal((await service.status("actor-1")).authorized, true);
  assert.equal((await service.status("actor-1")).model, "model-1");
});

test("Copilot preserves credentials on false-positive model listing and sanitizes SDK failures", async () => {
  const base = fixture();
  const { service } = fixture({ sdk: { ...base.sdk, async testConnection() { throw new Error("upstream private-access"); } } }, base.store);
  await connect(service);
  await assert.rejects(() => service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 }), (error: unknown) =>
    error instanceof Error && /generation test failed/u.test(error.message) && !error.message.includes("private-access"));
  assert.equal((await service.status("actor-1")).selected, false);
  assert.equal((await service.status("actor-1")).version, 1);
  await assert.rejects(() => service.test("actor-1", { model: "not-authorized", timeoutMs: 60_000 }), /available/u);
  await assert.rejects(() => service.test("actor-1", { model: "model-1", timeoutMs: 60_000, accessToken: "injected" }), /unsupported/u);
});

test("Copilot credentials cannot be copied across actor or tenant boundaries", async () => {
  const { service, store } = fixture();
  await connect(service);
  const original = await store.get("tenant-1", "actor-1");
  assert.ok(original);
  assert.throws(() => cipher.decrypt(original.credentialEnvelope, githubCopilotCredentialAad("tenant-2", "actor-1")));
  store.values.set(store.key("tenant-1", "actor-2"), { ...original, actorId: "actor-2" });
  await assert.rejects(() => service.status("actor-2"), /Connect GitHub again/u);
});

test("two Google actors refresh and generate with only their own Copilot credentials", async () => {
  let now = NOW;
  const entered = { a: deferred<void>(), b: deferred<void>() };
  const refreshed = { a: deferred<GitHubCopilotCredential>(), b: deferred<GitHubCopilotCredential>() };
  const refreshes: string[] = [];
  const generations: Array<{ prototypeId: string; token: string }> = [];
  const base = fixture();
  const { service, store } = fixture({
    now: () => now,
    async refreshCredential(credential) {
      const actor = credential.refreshToken === "refresh-a" ? "a" : credential.refreshToken === "refresh-b" ? "b" : undefined;
      assert.ok(actor, "Only the requesting actor's refresh credential is accepted");
      refreshes.push(actor);
      entered[actor].resolve();
      return refreshed[actor].promise;
    },
    sdk: {
      ...base.sdk,
      createProvider(options) {
        return {
          id: "github-copilot",
          async generate(input) {
            generations.push({ prototypeId: input.prototypeId, token: await options.tokenProvider() });
            return { providerId: "github-copilot", document: generateDemoPrototype(input) };
          },
        };
      },
    },
  });
  const fallbackReads: string[] = [];
  const models = new UserModelConnectionService({
    async get(tenantId, actorId) { assert.equal(tenantId, "tenant-1"); fallbackReads.push(actorId); return undefined; },
    async save() { throw new Error("Unexpected model connection save"); },
    async delete() { throw new Error("Unexpected model connection deletion"); },
  }, {
    tenantId: "tenant-1", cipher, allowLoopbackHttp: false, copilot: service,
    fetchImpl: async () => { throw new Error("No shared provider may be called"); },
  });
  for (const actor of ["a", "b"] as const) {
    const connection = await service.connect(`google:${actor}`, {
      githubUser: { id: actor === "a" ? "101" : "202", login: `github-${actor}` },
      credential: { accessToken: `original-${actor}`, expiresAt: FUTURE, refreshToken: `refresh-${actor}` },
    }, 0);
    await service.save(`google:${actor}`, connection.version, { model: "model-1", timeoutMs: 60_000 });
  }
  now = FUTURE;
  const generate = (actor: string, suffix: string) => models.generate(`google:${actor}`, {
    intent: "Create an architecture diagram", prototypeId: `${actor}-${suffix}`, artifactKind: "diagram",
  });
  const pending = [generate("a", "1"), generate("b", "1"), generate("a", "2"), generate("b", "2")];
  await Promise.all([entered.a.promise, entered.b.promise]);
  refreshed.b.resolve({ accessToken: "fresh-b" });
  refreshed.a.resolve({ accessToken: "fresh-a" });
  const results = await Promise.all(pending);
  assert.ok(results.every((result) => result.providerId === "github-copilot"));
  assert.deepEqual(refreshes.sort(), ["a", "b"]);
  assert.deepEqual([...generations].sort((a, b) => a.prototypeId.localeCompare(b.prototypeId)), [
    { prototypeId: "a-1", token: "fresh-a" }, { prototypeId: "a-2", token: "fresh-a" },
    { prototypeId: "b-1", token: "fresh-b" }, { prototypeId: "b-2", token: "fresh-b" },
  ]);
  assert.deepEqual(fallbackReads, []);

  const second = await store.get("tenant-1", "google:b");
  await service.disconnect("google:a", (await service.status("google:a")).version);
  await assert.rejects(generate("a", "disconnected"));
  await assert.rejects(generate("unconnected", "missing"));
  await generate("b", "after-disconnect");
  assert.deepEqual(await store.get("tenant-1", "google:b"), second);
  assert.deepEqual(generations.at(-1), { prototypeId: "b-after-disconnect", token: "fresh-b" });
  assert.equal(generations.length, 5);
  assert.deepEqual(fallbackReads, ["google:a", "google:unconnected"]);
});

test("concurrent calls refresh once without changing the public settings version", async () => {
  const entered = deferred<void>();
  const completion = deferred<GitHubCopilotCredential>();
  let refreshes = 0;
  const { service, store, tokens } = fixture({
    async refreshCredential() { refreshes += 1; entered.resolve(); return completion.promise; },
  });
  await connect(service, { accessToken: "expired-access", expiresAt: NOW, refreshToken: "refresh-secret" });
  const previous = await store.get("tenant-1", "actor-1");
  const first = service.listModels("actor-1");
  await entered.promise;
  const second = service.listModels("actor-1");
  completion.resolve({ accessToken: "fresh-access", expiresAt: FUTURE, refreshToken: "new-refresh" });
  await Promise.all([first, second]);
  assert.equal(refreshes, 1);
  assert.deepEqual(tokens, ["fresh-access", "fresh-access"]);
  assert.equal((await service.status("actor-1")).version, 1);
  assert.notEqual((await store.get("tenant-1", "actor-1"))?.credentialVersion, previous?.credentialVersion);
});

test("refresh across server instances uses the persisted winner rather than a stale token", async () => {
  const store = new MemoryStore();
  const enteredA = deferred<void>();
  const enteredB = deferred<void>();
  const resultA = deferred<GitHubCopilotCredential>();
  const resultB = deferred<GitHubCopilotCredential>();
  const first = fixture({ async refreshCredential() { enteredA.resolve(); return resultA.promise; } }, store);
  const second = fixture({ async refreshCredential() { enteredB.resolve(); return resultB.promise; } }, store);
  await connect(first.service, { accessToken: "expired", expiresAt: NOW, refreshToken: "refresh" });
  const pendingA = first.service.listModels("actor-1");
  const pendingB = second.service.listModels("actor-1");
  await Promise.all([enteredA.promise, enteredB.promise]);
  resultA.resolve({ accessToken: "winner", expiresAt: FUTURE });
  await pendingA;
  resultB.resolve({ accessToken: "loser", expiresAt: FUTURE });
  await pendingB;
  assert.deepEqual(first.tokens, ["winner"]);
  assert.deepEqual(second.tokens, ["winner"]);
});

test("a refresh cannot resurrect a disconnected account or overwrite a new authorization", async () => {
  for (const reconnect of [false, true]) {
    const entered = deferred<void>();
    const completion = deferred<GitHubCopilotCredential>();
    const { service, store, tokens } = fixture({ async refreshCredential() { entered.resolve(); return completion.promise; } });
    await connect(service, { accessToken: "expired", expiresAt: NOW, refreshToken: "refresh" });
    const pending = service.listModels("actor-1");
    const outcome = pending.then(() => "ok", () => "failed");
    await entered.promise;
    await service.disconnect("actor-1", 1);
    if (reconnect) await connect(service, { accessToken: "new-authorization" });
    completion.resolve({ accessToken: "stale-refresh", expiresAt: FUTURE });
    assert.equal(await outcome, reconnect ? "ok" : "failed");
    if (reconnect) assert.deepEqual(tokens, ["new-authorization"]);
    else assert.equal(await store.get("tenant-1", "actor-1"), undefined);
  }
});

test("expired authorization without a usable refresh token is reported as disconnected access", async () => {
  const { service, tokens } = fixture();
  await connect(service, { accessToken: "expired", expiresAt: NOW });
  assert.equal((await service.status("actor-1")).authorized, false);
  await assert.rejects(() => service.listModels("actor-1"), /authorization/u);
  assert.deepEqual(tokens, []);
});

test("an already-resolved provider cannot generate under a replacement account authorization", async () => {
  const { service } = fixture();
  await connect(service);
  await service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 });
  const provider = await service.resolveProvider("actor-1");
  assert.ok(provider);
  await service.disconnect("actor-1", 2);
  const reconnected = await connect(service, { accessToken: "replacement-authorization" });
  await service.save("actor-1", reconnected.version, { model: "model-1", timeoutMs: 60_000 });
  await assert.rejects(() => provider.generate({ kind: "mobile", prototypeId: "prototype-1", intent: "Build an app", now: NOW }), /connection changed/u);
});

test("an already-resolved native reviewer cannot use a changed model selection or replacement authorization", async () => {
  for (const reconnect of [false, true]) {
    const { service, tokens } = fixture();
    await connect(service); await service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 });
    const provider = await service.resolveProvider("actor-1"); assert.ok(provider?.reviewNative);
    const request = { document: emptyNativeGenerationDocument({ kind: "scene", prototypeId: "review", intent: "Room", now: NOW }), intent: "Review room", selection: { kind: "scene" as const, viewId: "default" as const },
      image: { mediaType: "image/png" as const, base64: "controlled authorization fixture", width: 1024, height: 768 } };
    assert.equal((await provider.reviewNative(request)).approved, true);
    if (reconnect) {
      await service.disconnect("actor-1", 2);
      const connected = await connect(service, { accessToken: "replacement-authorization" });
      await service.save("actor-1", connected.version, { model: "model-1", timeoutMs: 60_000 });
    } else await service.save("actor-1", 2, { model: "model-1", timeoutMs: 90_000 });
    const before = tokens.length;
    await assert.rejects(provider.reviewNative(request), /connection changed/u);
    assert.equal(tokens.length, before, "no new model request may use the stale reviewer");
  }
});

test("stale browser save and disconnect requests cannot change a replacement GitHub account", async () => {
  const { service, tokens } = fixture();
  const original = await connect(service);
  const staleTab = await service.save("actor-1", original.version, { model: "model-1", timeoutMs: 60_000 });
  await service.disconnect("actor-1", staleTab.version);
  const replacement = await service.connect("actor-1", {
    githubUser: { id: "456", login: "replacement" }, credential: { accessToken: "replacement-authorization" },
  }, 0);
  const selected = await service.save("actor-1", replacement.version, { model: "model-1", timeoutMs: 90_000 });
  assert.ok(replacement.version > staleTab.version);
  assert.ok(selected.version > replacement.version);
  const callsBefore = tokens.length;
  const conflict = (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record";
  await assert.rejects(() => service.disconnect("actor-1", staleTab.version), conflict);
  await assert.rejects(() => service.save("actor-1", staleTab.version, { model: "model-1", timeoutMs: 30_000 }), conflict);
  assert.equal(tokens.length, callsBefore);
  assert.deepEqual(await service.status("actor-1"), selected);
});

test("saving cannot select a model verified under an authorization that changed during its probe", async () => {
  for (const reconnect of [false, true]) {
    const base = fixture();
    const entered = deferred<void>();
    const finish = deferred<void>();
    const { service } = fixture({ sdk: { ...base.sdk, async testConnection() { entered.resolve(); await finish.promise; } } }, base.store);
    await connect(service);
    const saving = service.save("actor-1", 1, { model: "model-1", timeoutMs: 60_000 });
    await entered.promise;
    if (reconnect) await service.disconnect("actor-1", 1);
    await connect(service, { accessToken: "replacement" }, reconnect ? 0 : 1);
    finish.resolve();
    await assert.rejects(() => saving, (error: unknown) => error instanceof UserModelConnectionStoreError && error.code === "conflicting_record");
    assert.equal((await service.status("actor-1")).selected, false);
  }
});
