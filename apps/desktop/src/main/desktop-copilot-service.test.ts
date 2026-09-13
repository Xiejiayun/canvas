import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopCopilotService } from "./desktop-copilot-service";
import { DesktopModelService } from "./desktop-model-service";
import { AccountModelClient } from "./account-model-client";
import { ModelSettingsStore } from "./model-settings";

const directories: string[] = [];
const cipher = { isAvailable: () => true, encrypt: (value: string) => Buffer.from(value), decrypt: (value: Buffer) => value.toString() };
const draft = { model: "gpt-4.1", timeoutMs: 180_000 };
const local = { protocol: "openai-responses" as const, baseUrl: "http://127.0.0.1:11434/v1", model: "local-model", timeoutMs: 30_000 };
const state = { enabled: true, connection: { version: 2, authorized: true, selected: true, ...draft } };
function settings() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-desktop-copilot-"));
  directories.push(directory);
  return { directory, store: new ModelSettingsStore(directory, cipher) };
}
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("desktop Copilot account connection", () => {
  it("opens only the fixed Canvas settings URL without putting credentials in browser URLs", async () => {
    const { store } = settings();
    const token = vi.fn(async () => "private-google-access");
    const open = vi.fn(async () => undefined);
    const service = new DesktopCopilotService("https://canvas.example.com", token, store, open);
    await expect(service.startAuthorization()).resolves.toBeUndefined();
    expect(open).toHaveBeenCalledWith("https://canvas.example.com/?copilotSettings=1");
    expect(token).not.toHaveBeenCalled();
  });

  it("uses main-process bearer requests for discovery, test, save and disconnect", async () => {
    const { store } = settings();
    const calls: { path: string; init?: RequestInit }[] = [];
    const service = new DesktopCopilotService("https://canvas.example.com", async () => "private-google-access", store, async () => undefined, async (url, init) => {
      calls.push({ path: new URL(String(url)).pathname, init });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (String(url).endsWith("/models")) return Response.json({ models: [{ id: draft.model, name: "GPT 4.1" }] });
      if (String(url).endsWith("/test")) return Response.json({ ok: true, models: [draft.model], message: "Verified" });
      return Response.json(state);
    });
    expect(await service.getModels()).toEqual([{ id: draft.model, name: "GPT 4.1" }]);
    expect(await service.testConnection(draft)).toMatchObject({ ok: true });
    expect(await service.saveConnection(1, draft)).toEqual(state);
    expect(store.usesCopilotSource()).toBe(true);
    await service.disconnect(2);
    expect(store.usesAccountSource()).toBe(false);
    expect(calls.map((call) => call.path)).toEqual(["/api/account/github-copilot/models", "/api/account/github-copilot/test", "/api/account/github-copilot", "/api/account/github-copilot"]);
    for (const { init } of calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer private-google-access");
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
    }
    expect(JSON.parse(calls[2]!.init!.body as string)).toEqual({ expectedVersion: 1, connection: draft });
  });

  it("keeps Copilot selected after restart without an OpenAI account row and routes generation to the server", async () => {
    const { directory, store } = settings();
    store.save(local);
    const calls: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      calls.push(String(url));
      return String(url).endsWith("/generate")
        ? Response.json({ providerId: "github-copilot", document: { id: "generated" } })
        : String(url).includes("github-copilot") ? Response.json(state) : new Response(null, { status: 404 });
    };
    const service = new DesktopCopilotService("https://canvas.example.com", async () => "google", store, async () => undefined, fetcher);
    expect((await service.getConnection()).connection.selected).toBe(false);
    await service.saveConnection(1, draft);
    const restored = new ModelSettingsStore(directory, cipher);
    const copilot = new DesktopCopilotService("https://canvas.example.com", async () => "google", restored, async () => undefined, fetcher);
    const account = new AccountModelClient("https://canvas.example.com", async () => "google", fetcher);
    const desktop = new DesktopModelService(restored, fetcher, account, copilot);
    expect((await desktop.getSettings()).model).toBe("");
    expect(restored.usesCopilotSource()).toBe(true);
    expect((await copilot.getConnection()).connection.selected).toBe(true);
    expect(await desktop.generatePrototype({ prototypeId: "p1", intent: "Build a page", artifactKind: "web" })).toMatchObject({ providerId: "github-copilot" });
    expect(calls.at(-1)).toBe("https://canvas.example.com/api/account/model-connection/generate");
    desktop.saveSettings(local);
    expect(restored.usesAccountSource()).toBe(false);
    expect((await copilot.getConnection()).connection.selected).toBe(false);
    expect(await desktop.getSettings()).toMatchObject(local);
  });

  it("preserves a selected Copilot source through outages and failed disconnects", async () => {
    const { store } = settings();
    store.save(local);
    store.setAccountSource(true, "github-copilot");
    const offline: typeof fetch = async () => { throw new Error("offline"); };
    const copilot = new DesktopCopilotService("https://canvas.example.com", async () => "google", store, async () => undefined, offline);
    const desktop = new DesktopModelService(store, offline, new AccountModelClient("https://canvas.example.com", async () => "google", offline), copilot);
    expect((await desktop.getSettings()).model).toBe("");
    await expect(copilot.disconnect(2)).rejects.toThrow("offline");
    expect(store.usesCopilotSource()).toBe(true);
    await expect(desktop.generatePrototype({ prototypeId: "p1", intent: "Build a page", artifactKind: "web" })).rejects.toThrow("offline");
  });

  it("follows an account provider change made on the website instead of keeping a stale Copilot selection", async () => {
    const { store } = settings();
    store.save(local);
    store.setAccountSource(true, "github-copilot");
    const accountSettings = { ...local, baseUrl: "https://models.example.com/v1", model: "account-openai", version: 3, hasApiKey: true, verifiedAt: "2026-09-13T00:00:00Z", updatedAt: "2026-09-13T00:00:00Z" };
    const fetcher: typeof fetch = async (url) => String(url).includes("github-copilot")
      ? Response.json({ ...state, connection: { ...state.connection, selected: false } })
      : Response.json({ connection: accountSettings });
    const copilot = new DesktopCopilotService("https://canvas.example.com", async () => "google", store, async () => undefined, fetcher);
    const desktop = new DesktopModelService(store, fetcher, new AccountModelClient("https://canvas.example.com", async () => "google", fetcher), copilot);
    expect(await desktop.getSettings()).toEqual(accountSettings);
    expect(store.usesAccountSource()).toBe(true);
    expect(store.usesCopilotSource()).toBe(false);
  });

  it("discards a stale account response before changing the local provider", async () => {
    const { store } = settings();
    let actor = "actor-a";
    const service = new DesktopCopilotService("https://canvas.example.com", async () => "google", store, async () => undefined, async () => {
      actor = "actor-b";
      return Response.json(state);
    }, () => actor);
    await expect(service.saveConnection(1, draft)).rejects.toThrow("account changed");
    expect(store.usesAccountSource()).toBe(false);
  });

  it("also fences account changes while a response body is being read", async () => {
    const { store } = settings();
    let actor = "actor-a";
    const service = new DesktopCopilotService("https://canvas.example.com", async () => "google", store, async () => undefined, async () => {
      const response = Response.json(state);
      Object.defineProperty(response, "json", { value: async () => { actor = "actor-b"; return state; } });
      return response;
    }, () => actor);
    await expect(service.getConnection()).rejects.toThrow("account changed");
    expect(store.usesAccountSource()).toBe(false);
  });
});
