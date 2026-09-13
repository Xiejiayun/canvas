import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopModelService } from "./desktop-model-service";
import { ModelSettingsStore, type CredentialCipher } from "./model-settings";
import { AccountModelClient } from "./account-model-client";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(value, "utf8"),
  decrypt: (value) => value.toString("utf8"),
};

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("DesktopModelService", () => {
  it("discovers a model and verifies the configured Chat Completions endpoint", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const calls: Array<{ url: string; authorization: string | null; body?: unknown }> = [];
    const service = new DesktopModelService(
      new ModelSettingsStore(directory, cipher),
      (async (input, init) => {
        const url = String(input);
        calls.push({
          url,
          authorization: new Headers(init?.headers).get("authorization"),
          ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
        });
        return url.endsWith("/models")
          ? new Response(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a" }, { id: "model-a" }] }), { status: 200 })
          : new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 });
      }) as typeof fetch,
    );

    const result = await service.testConnection({
      protocol: "openai-chat-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "",
      timeoutMs: 30_000,
    });

    expect(calls).toEqual([
      { url: "http://127.0.0.1:11434/v1/models", authorization: null },
      {
        url: "http://127.0.0.1:11434/v1/chat/completions",
        authorization: null,
        body: {
          model: "model-b",
          messages: [{ role: "user", content: "Reply with OK." }],
          max_tokens: 32,
        },
      },
    ]);
    expect(result.models).toEqual(["model-b", "model-a"]);
    expect(result.message).toContain("Verified");
  });

  it("never reuses a stored key for a different endpoint", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({
      protocol: "openai-responses",
      baseUrl: "https://trusted.example.com/v1",
      model: "trusted-model",
      timeoutMs: 30_000,
      apiKey: "trusted-secret",
    });
    const authorizations: Array<string | null> = [];
    const service = new DesktopModelService(settings, (async (input, init) => {
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return String(input).endsWith("/models")
        ? new Response(JSON.stringify({ data: [] }), { status: 200 })
        : new Response(JSON.stringify({ output: [] }), { status: 200 });
    }) as typeof fetch);

    await service.testConnection({
      protocol: "openai-responses",
      baseUrl: "https://different.example.com/v1",
      model: "different-model",
      timeoutMs: 30_000,
    });

    expect(authorizations).toEqual([null, null]);
  });

  it("rejects a false-positive model listing when the configured generation endpoint is unauthorized", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const service = new DesktopModelService(
      new ModelSettingsStore(directory, cipher),
      (async (input) => String(input).endsWith("/models")
        ? new Response(JSON.stringify({ data: [{ id: "gpt-5.6-sol" }] }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: "Unauthorized" } }), { status: 401 })) as typeof fetch,
    );

    await expect(service.testConnection({
      protocol: "openai-responses",
      baseUrl: "http://127.0.0.1:18181/v1",
      model: "gpt-5.6-sol",
      timeoutMs: 30_000,
    })).rejects.toThrow("generation endpoint returned HTTP 401");
  });

  it("returns the encrypted local connection when the selected account source is offline", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({
      protocol: "openai-responses",
      baseUrl: "https://local-fallback.example.com/v1",
      model: "local-fallback",
      timeoutMs: 30_000,
      apiKey: "local-secret",
    });
    settings.setAccountSource(true);
    const account = new AccountModelClient("https://canvas.example.com", async () => "google-access", (async () => {
      throw new Error("offline");
    }) as typeof fetch);
    const service = new DesktopModelService(settings, fetch, account);

    await expect(service.getSettings()).resolves.toMatchObject({ model: "local-fallback", hasApiKey: true });
    expect(settings.usesAccountSource()).toBe(false);
    expect(settings.resolve().apiKey).toBe("local-secret");
  });

  it("does not clear the new account's Copilot selection when an old settings request finishes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.setAccountSource(true);
    let actor = "account-a";
    const account = new AccountModelClient("https://canvas.example.com", async () => "google-access", async () => {
      actor = "account-b";
      settings.setAccountSource(true, "github-copilot");
      return new Response(null, { status: 404 });
    }, () => actor);
    const service = new DesktopModelService(settings, fetch, account);
    await expect(service.getSettings()).rejects.toThrow("Canvas account changed");
    expect(settings.usesCopilotSource()).toBe(true);
  });
});
