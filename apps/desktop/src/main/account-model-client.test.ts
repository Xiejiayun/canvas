import { describe, expect, it, vi } from "vitest";

import { AccountModelClient, CanvasAccountChangedError } from "./account-model-client";

const DRAFT = { protocol: "openai-responses" as const, baseUrl: "https://models.example.com/v1", model: "model-1", timeoutMs: 180_000 };
const CONNECTION = { ...DRAFT, version: 7, hasApiKey: true, verifiedAt: "2026-09-04T00:00:00.000Z", updatedAt: "2026-09-04T00:00:00.000Z" };
const GENERATION = { intent: "Build a running app", prototypeId: "prototype-1", artifactKind: "mobile" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe("AccountModelClient", () => {
  it("streams account-owned TODOs before the artifact and rejects updates after account changes", async () => {
    let actor = "account-a";
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const progress = { steps: [{ id: "search", label: "Search official documentation", status: "active" }], sources: [] };
    const updates = vi.fn();
    const client = new AccountModelClient("https://canvas.example.com", async () => "account-token", async (_input, init) => {
      expect(new Headers(init?.headers).get("accept")).toBe("application/x-ndjson");
      return new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { "content-type": "application/x-ndjson" } });
    }, () => actor);
    const pending = client.generatePrototype(GENERATION, updates).catch((error: unknown) => error);
    await vi.waitFor(() => expect(controller).toBeDefined());
    controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "progress", progress })}\n`));
    await vi.waitFor(() => expect(updates).toHaveBeenCalledTimes(1));
    actor = "account-b";
    controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "progress", progress })}\n`));
    expect(await pending).toBeInstanceOf(CanvasAccountChangedError);
    expect(updates).toHaveBeenCalledTimes(1);
  });

  it("authenticates account settings and generation without exposing a saved provider key", async () => {
    const calls: Array<{ url: string; authorization: string | null; body?: unknown }> = [];
    const connection = { version: 1, protocol: "openai-responses", baseUrl: "https://models.example.com/v1", model: "model-1", timeoutMs: 180_000, hasApiKey: true, verifiedAt: "2026-09-04T00:00:00.000Z", updatedAt: "2026-09-04T00:00:00.000Z" };
    const client = new AccountModelClient("https://canvas.example.com", async () => "google-access", (async (input, init) => {
      calls.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      if (String(input).endsWith("/generate")) return new Response(JSON.stringify({ document: { kind: "ui" }, providerId: "account-model-connection" }), { status: 200 });
      return new Response(JSON.stringify({ connection }), { status: 200 });
    }) as typeof fetch);

    expect(await client.getSettings()).toEqual(connection);
    expect(await client.generatePrototype({ intent: "Build a running app", prototypeId: "prototype-1", artifactKind: "mobile" })).toEqual({ document: { kind: "ui" }, providerId: "account-model-connection" });
    expect(calls.every((call) => call.authorization === "Bearer google-access")).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("provider-secret");
  });

  it.each(["resolved", "rejected"] as const)("stops a request when the account changes while its Google token is %s", async (outcome) => {
    let actor = "account-a";
    const token = deferred<string>();
    const fetcher = vi.fn<typeof fetch>();
    const client = new AccountModelClient("https://canvas.example.com", () => token.promise, fetcher, () => actor);
    const pending = client.generatePrototype(GENERATION).catch((error: unknown) => error);
    actor = "account-b";
    if (outcome === "resolved") token.resolve("old-account-token");
    else token.reject(new Error("Old account refresh failed"));
    expect(await pending).toBeInstanceOf(CanvasAccountChangedError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["response", "network-error"] as const)("rejects an old account's %s after the HTTP request has started", async (outcome) => {
    let actor = "account-a";
    const started = deferred<void>();
    const response = deferred<Response>();
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer account-a-token");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      started.resolve();
      return response.promise;
    });
    const client = new AccountModelClient("https://canvas.example.com", async () => "account-a-token", fetcher, () => actor);
    const pending = client.getSettings().catch((error: unknown) => error);
    await started.promise;
    actor = "account-b";
    if (outcome === "response") response.resolve(Response.json({ connection: CONNECTION }));
    else response.reject(new Error("Old account request failed"));
    expect(await pending).toBeInstanceOf(CanvasAccountChangedError);
  });

  it.each(["read", "save", "test", "generate"] as const)("rejects a delayed %s body without overwriting the new account's cached settings", async (operation) => {
    let actor = "account-a";
    const bodyStarted = deferred<void>();
    const body = deferred<unknown>();
    const slowResponse = new Response(null, { status: 200 });
    vi.spyOn(slowResponse, "json").mockImplementation(async () => { bodyStarted.resolve(); return body.promise; });
    let first = true;
    const deleteVersions: number[] = [];
    const secondConnection = { ...CONNECTION, model: "account-b-model", version: 3 };
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      if (first) { first = false; return slowResponse; }
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer account-b-token");
      if (init?.method === "DELETE") {
        deleteVersions.push((JSON.parse(String(init.body)) as { expectedVersion: number }).expectedVersion);
        return new Response(null, { status: 204 });
      }
      return Response.json({ connection: secondConnection });
    });
    const client = new AccountModelClient("https://canvas.example.com", async () => `${actor}-token`, fetcher, () => actor);
    const operations = {
      read: () => client.getSettings(),
      save: () => client.saveSettings(DRAFT),
      test: () => client.testConnection(DRAFT),
      generate: () => client.generatePrototype(GENERATION),
    };
    const pending = operations[operation]().catch((error: unknown) => error);
    await bodyStarted.promise;
    actor = "account-b";
    expect(await client.getSettings()).toEqual(secondConnection);
    body.resolve(operation === "generate" ? { document: { privateAccount: "account-a" }, providerId: "github-copilot" }
      : operation === "test" ? { ok: true, models: ["account-a-model"], message: "Verified" }
      : { connection: CONNECTION });
    expect(await pending).toBeInstanceOf(CanvasAccountChangedError);
    await client.removeSettings();
    expect(deleteVersions).toEqual([secondConnection.version]);
  });

  it("loads the current account's version before removal after an account switch", async () => {
    let actor = "account-a";
    const calls: Array<{ method: string; authorization: string | null; expectedVersion?: number }> = [];
    const client = new AccountModelClient("https://canvas.example.com", async () => `${actor}-token`, async (_input, init) => {
      const authorization = new Headers(init?.headers).get("authorization");
      const method = init?.method ?? "GET";
      const expectedVersion = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as { expectedVersion: number }).expectedVersion;
      calls.push({ method, authorization, ...(expectedVersion === undefined ? {} : { expectedVersion }) });
      if (method === "DELETE") return new Response(null, { status: 204 });
      return Response.json({ connection: { ...CONNECTION, version: authorization === "Bearer account-a-token" ? 7 : 3 } });
    }, () => actor);
    await client.getSettings();
    actor = "account-b";
    await client.removeSettings();
    expect(calls).toEqual([
      { method: "GET", authorization: "Bearer account-a-token" },
      { method: "GET", authorization: "Bearer account-b-token" },
      { method: "DELETE", authorization: "Bearer account-b-token", expectedVersion: 3 },
    ]);
  });

  it("never reuses another account's cached expected version for a save", async () => {
    let actor = "account-a";
    let savedVersion: number | undefined;
    const client = new AccountModelClient("https://canvas.example.com", async () => `${actor}-token`, async (_input, init) => {
      if (init?.method === "PUT") savedVersion = (JSON.parse(String(init.body)) as { expectedVersion: number }).expectedVersion;
      return Response.json({ connection: CONNECTION });
    }, () => actor);
    await client.getSettings();
    actor = "account-b";
    await client.saveSettings(DRAFT);
    expect(savedVersion).toBe(0);
  });
});


it("returns account-owned interaction answers over the authenticated response route", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let actor = "actor-a";
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).includes("generation-interactions")) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer google-access");
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    }
    return new Response(new ReadableStream<Uint8Array>({ start(value) { stream = value; } }), { headers: { "content-type": "application/x-ndjson" } });
  };
  const client = new AccountModelClient("https://canvas.example.com", async () => "google-access", fetcher, () => actor);
  const updates = vi.fn();
  const pending = client.generatePrototype(GENERATION, undefined, undefined, updates).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stream).toBeDefined());
  const interaction = { id: "question-1", expiresAt: "2099-01-01T00:00:00Z", kind: "question", question: "Pick one", choices: ["Web"], allowFreeform: false };
  stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "interaction", interaction })}\n`));
  await vi.waitFor(() => expect(updates).toHaveBeenCalledWith(interaction));
  await client.respondToGenerationInteraction(interaction.id, { kind: "answer", answer: "Web", wasFreeform: false });
  expect(calls).toEqual([{ url: "https://canvas.example.com/api/account/generation-interactions/question-1", body: { kind: "answer", answer: "Web", wasFreeform: false } }]);
  await expect(client.respondToGenerationInteraction(interaction.id, { kind: "answer", answer: "Web", wasFreeform: false })).rejects.toThrow(/no longer active/);
  stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: "interaction", interaction: { ...interaction, id: "question-2" } })}\n`));
  await vi.waitFor(() => expect(updates).toHaveBeenCalledTimes(2));
  actor = "actor-b";
  await expect(client.respondToGenerationInteraction("question-2", { kind: "answer", answer: "Web", wasFreeform: false })).rejects.toBeInstanceOf(CanvasAccountChangedError);
  expect(calls).toHaveLength(1);
  stream.close();
  expect(await pending).toBeInstanceOf(CanvasAccountChangedError);
});
