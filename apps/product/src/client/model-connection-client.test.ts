import { describe, expect, it, vi } from "vitest";

import { createBrowserModelConnectionClient, saveModelConnection } from "./model-connection-client";
import type { AccountModelSettings, ModelConnectionApi } from "./desktop-runtime";

const DRAFT = { protocol: "openai-responses" as const, baseUrl: "https://provider.example.com/v1", model: "new-model", timeoutMs: 180_000 };
const ACCOUNT: AccountModelSettings = { ...DRAFT, hasApiKey: true, version: 3, verifiedAt: "2026-09-13T00:00:00.000Z", updatedAt: "2026-09-13T00:00:00.000Z" };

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
});
