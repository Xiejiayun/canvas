import { describe, expect, it, vi } from "vitest";

import { createBrowserModelConnectionClient, saveModelConnection } from "./model-connection-client";
import type { AccountModelSettings, ModelConnectionApi } from "./desktop-runtime";

const DRAFT = { protocol: "openai-responses" as const, baseUrl: "https://provider.example.com/v1", model: "new-model", timeoutMs: 180_000 };
const ACCOUNT: AccountModelSettings = { ...DRAFT, hasApiKey: true, version: 3, verifiedAt: "2026-09-13T00:00:00.000Z", updatedAt: "2026-09-13T00:00:00.000Z" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe("browser model connection client", () => {
  it("keeps anonymous credentials only in memory and sends them to the local test route", async () => {
    const requests: Array<{ input: string; body: unknown }> = [];
    const client = createBrowserModelConnectionClient((async (input, init) => {
      requests.push({ input: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true, models: ["model-1"], message: "Verified" }), { status: 200 });
    }) as typeof fetch, { development: true });
    const draft = {
      protocol: "openai-responses" as const,
      baseUrl: "http://127.0.0.1:18181/v1",
      model: "model-1",
      timeoutMs: 180_000,
      apiKey: "secret",
    };

    await client.testConnection(draft);
    await client.saveSettings(draft);

    expect(requests).toEqual([{
      input: "/api/dev/model-connection/test",
      body: { connection: draft },
    }]);
    expect(await client.getSettings()).toEqual({ ...draft, apiKey: undefined, hasApiKey: true });
    expect(client.generationConnection()).toEqual(draft);
    expect(client.configured()).toBe(true);
    expect(Object.keys(globalThis)).not.toContain("localStorage");
  });

  it("uses server account settings and probes in development even when an older local model exists", async () => {
    const requests: Array<{ path: string; method?: string; body?: unknown }> = [];
    const client = createBrowserModelConnectionClient((async (input, init) => {
      requests.push({ path: String(input), method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return Response.json(String(input).endsWith("/test") ? { ok: true, models: [DRAFT.model], message: "Verified" } : { connection: ACCOUNT });
    }) as typeof fetch, { development: true });
    await client.saveSettings({ ...DRAFT, model: "old-local-model", apiKey: "old-local-key" });
    client.setAccountEnabled(true);
    expect(await client.getSettings()).toEqual(ACCOUNT);
    await client.testConnection(DRAFT);
    expect(requests).toEqual([
      { path: "/api/account/model-connection", method: undefined, body: undefined },
      { path: "/api/account/model-connection/test", method: "POST", body: { connection: DRAFT } },
    ]);
    client.setAccountEnabled(false);
    expect((await client.getSettings()).model).toBe("old-local-model");
  });

  it("saves the selected account model to the server before switching away from Copilot", async () => {
    const calls: string[] = [];
    const client = createBrowserModelConnectionClient((async (path, init) => {
      expect(path).toBe("/api/account/model-connection");
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toEqual({ expectedVersion: 0, connection: DRAFT });
      calls.push("account saved");
      return Response.json({ connection: ACCOUNT });
    }) as typeof fetch);
    client.setAccountEnabled(true);
    const saved = await saveModelConnection(client, DRAFT, "account", async () => { calls.push("Copilot deactivated"); });
    expect(saved).toEqual(ACCOUNT);
    expect(calls).toEqual(["account saved", "Copilot deactivated"]);
    expect(client.configured()).toBe(true);
    expect(() => client.generationConnection()).toThrow("Configure and save a model connection");
  });

  it.each(["account", "local"] as const)("keeps Copilot selected when the %s save fails", async (scope) => {
    const deactivate = vi.fn(async () => undefined);
    const localSave = vi.fn<ModelConnectionApi["saveSettings"]>().mockRejectedValue(new Error("Save failed"));
    const accountSave = vi.fn<NonNullable<ModelConnectionApi["saveAccountSettings"]>>().mockRejectedValue(new Error("Save failed"));
    const api: ModelConnectionApi = { getSettings: async () => ACCOUNT, testConnection: async () => ({ ok: true, models: [DRAFT.model], message: "Verified" }), saveSettings: localSave, saveAccountSettings: accountSave };
    await expect(saveModelConnection(api, DRAFT, scope, deactivate)).rejects.toThrow("Save failed");
    expect(deactivate).not.toHaveBeenCalled();
    expect(scope === "account" ? accountSave : localSave).toHaveBeenCalledOnce();
    expect(scope === "account" ? localSave : accountSave).not.toHaveBeenCalled();
  });

  it("does not silently fall back to local saving when account persistence is unavailable", async () => {
    const api = createBrowserModelConnectionClient();
    const localSave = vi.spyOn(api, "saveSettings");
    const deactivate = vi.fn(async () => undefined);
    await expect(saveModelConnection({ ...api, saveAccountSettings: undefined }, DRAFT, "account", deactivate)).rejects.toThrow("Account model settings are unavailable");
    expect(localSave).not.toHaveBeenCalled();
    expect(deactivate).not.toHaveBeenCalled();
  });

  it("does not use local memory as configured account state after the server connection is removed", async () => {
    const client = createBrowserModelConnectionClient((async () => new Response(null, { status: 404 })) as typeof fetch);
    await client.saveSettings(DRAFT);
    client.setAccountEnabled(true);
    expect((await client.getSettings()).model).toBe("");
    expect(client.configured()).toBe(false);
  });

  it.each(["read", "save", "remove"] as const)("ignores a delayed account %s after switching directly to another account", async operation => {
    const held = deferred<Response>();
    const second = { ...ACCOUNT, model: "second-account-model", version: 8 };
    const requests: Array<{ method: string; body?: unknown }> = [];
    let holding = false, current = ACCOUNT;
    const client = createBrowserModelConnectionClient((async (_path, init) => {
      const method = init?.method ?? "GET";
      requests.push({ method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (holding) { holding = false; return held.promise; }
      return Response.json({ connection: current });
    }) as typeof fetch);
    client.setAccountEnabled(true, "account-one");
    await client.getSettings();
    holding = true;
    const deactivate = vi.fn(async () => undefined);
    const pending = operation === "read" ? client.getSettings() : operation === "save"
      ? saveModelConnection(client, DRAFT, "account", deactivate) : client.removeAccountSettings!();
    const rejected = expect(pending).rejects.toThrow("account changed");
    client.setAccountEnabled(true, "account-two");
    expect(client.configured()).toBe(false);
    current = second;
    expect(await client.getSettings()).toEqual(second);
    held.resolve(operation === "remove" ? new Response(null, { status: 204 }) : Response.json({ connection: ACCOUNT }));
    await rejected;
    expect(deactivate).not.toHaveBeenCalled();
    expect(client.configured()).toBe(true);
    await client.saveAccountSettings!(DRAFT);
    expect(requests.at(-1)).toEqual({ method: "PUT", body: { expectedVersion: second.version, connection: DRAFT } });
  });

  it("rejects an old probe after signing out and back into the same account", async () => {
    const held = deferred<Response>();
    const client = createBrowserModelConnectionClient((async () => held.promise) as typeof fetch);
    client.setAccountEnabled(true, "account-one");
    const pending = client.testConnection(DRAFT);
    const rejected = expect(pending).rejects.toThrow("account changed");
    client.setAccountEnabled(false);
    client.setAccountEnabled(true, "account-one");
    held.resolve(Response.json({ ok: true, models: [DRAFT.model], message: "Verified old request" }));
    await rejected;
    expect(client.configured()).toBe(false);
  });

  it("does not invalidate an active request when the same account rerenders", async () => {
    const held = deferred<Response>();
    const client = createBrowserModelConnectionClient((async () => held.promise) as typeof fetch);
    client.setAccountEnabled(true, "account-one");
    const pending = client.getAccountSettings!();
    client.setAccountEnabled(true, "account-one");
    held.resolve(Response.json({ connection: ACCOUNT }));
    expect(await pending).toEqual(ACCOUNT);
    expect(client.configured()).toBe(true);
  });

  it("does not restore an older connection when an initial read returns after a save", async () => {
    const held = deferred<Response>();
    const next = { ...ACCOUNT, model: "saved-model", version: ACCOUNT.version + 1 };
    const versions: number[] = [];
    let holdRead = false;
    const client = createBrowserModelConnectionClient((async (_path, init) => {
      if (init?.method === "PUT") { versions.push(JSON.parse(String(init.body)).expectedVersion); return Response.json({ connection: next }); }
      if (holdRead) return held.promise;
      return Response.json({ connection: ACCOUNT });
    }) as typeof fetch);
    client.setAccountEnabled(true, "account-one");
    await client.getSettings();
    holdRead = true;
    const pending = client.getAccountSettings!();
    const rejected = expect(pending).rejects.toThrow("connection changed");
    await client.saveAccountSettings!({ ...DRAFT, model: next.model });
    held.resolve(Response.json({ connection: ACCOUNT }));
    await rejected;
    await client.saveAccountSettings!(DRAFT);
    expect(versions).toEqual([ACCOUNT.version, next.version]);
  });

  it.each(["save", "remove"] as const)("does not apply a delayed %s receipt over a newer connection in the same account", async operation => {
    const held = deferred<Response>();
    const firstSave = { ...ACCOUNT, version: ACCOUNT.version + 1 };
    const final = { ...ACCOUNT, model: "latest-model", version: operation === "remove" ? 1 : firstSave.version + 1 };
    const versions: number[] = [];
    let current: AccountModelSettings | undefined = ACCOUNT, holding = false;
    const client = createBrowserModelConnectionClient((async (_path, init) => {
      if (init?.method === "PUT") versions.push(JSON.parse(String(init.body)).expectedVersion);
      if (holding) { holding = false; return held.promise; }
      return current ? Response.json({ connection: current }) : new Response(null, { status: 404 });
    }) as typeof fetch);
    client.setAccountEnabled(true, "account-one");
    await client.getSettings();
    holding = true;
    const deactivate = vi.fn(async () => undefined);
    const pending = operation === "save" ? saveModelConnection(client, DRAFT, "account", deactivate) : client.removeAccountSettings!();
    const rejected = expect(pending).rejects.toThrow("connection changed");
    // The first operation committed, but its response has not arrived. A newly
    // opened dialog reads that state and saves a later connection.
    current = operation === "remove" ? undefined : firstSave;
    await client.getSettings();
    current = final;
    await client.saveAccountSettings!({ ...DRAFT, model: final.model });
    held.resolve(operation === "remove" ? new Response(null, { status: 204 }) : Response.json({ connection: firstSave }));
    await rejected;
    expect(deactivate).not.toHaveBeenCalled();
    expect(client.configured()).toBe(true);
    await client.saveAccountSettings!(DRAFT);
    expect(versions.at(-1)).toBe(final.version);
  });
});
