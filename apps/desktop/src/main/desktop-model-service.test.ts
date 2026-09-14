import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopModelService } from "./desktop-model-service";
import { ModelSettingsStore, type CredentialCipher } from "./model-settings";
import { AccountModelClient } from "./account-model-client";
import { generateDemoPrototype } from "@societas/prototype-artifacts";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(value, "utf8"),
  decrypt: (value) => value.toString("utf8"),
};

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("DesktopModelService", () => {
  it("sends canonical local document edits to the account provider without creating a server workspace", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-edit-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.setAccountSource(true);
    const document = generateDemoPrototype({ kind: "diagram", prototypeId: "local-diagram", intent: "Architecture", now: "2026-09-13T00:00:00Z" });
    if (document.kind !== "diagram") throw new Error("Diagram required");
    document.sourceFiles = [{ path: "src/architecture.ts", content: "export const original = true;" }];
    const artifactEdit = { document, scope: "selection" as const, semanticObjectIds: [document.nodeOrder[0]!] };
    const calls: Array<{ url: string; body: unknown }> = [];
    const account = new AccountModelClient("https://canvas.example.com", async () => "google-access", async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json({ document, providerId: "github-copilot" });
    });
    const service = new DesktopModelService(settings, fetch, account);
    const input = { intent: "Rename the selected service", prototypeId: document.prototypeId, artifactKind: "diagram", artifactEdit };
    const result = await service.generatePrototype(input);
    expect(result.document).toEqual(document);
    expect(calls).toEqual([{ url: "https://canvas.example.com/api/account/model-connection/generate", body: input }]);
    await expect(service.generatePrototype({ ...input, artifactEdit: { ...artifactEdit, semanticObjectIds: ["missing"] } })).rejects.toThrow("existing selected objects");
    await expect(service.generatePrototype({ ...input, artifactEdit: { ...artifactEdit, document: { ...document, prototypeId: "other" } } })).rejects.toThrow("identity or kind");
    await expect(service.generatePrototype({ ...input, onInteraction: "untrusted" })).rejects.toThrow("unsupported field");
    expect(calls).toHaveLength(1);
  });

  it("uses canonical edit validation for a local model and rejects changes outside the selection", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-edit-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "http://127.0.0.1:11434/v1", model: "local", timeoutMs: 30_000 });
    const document = generateDemoPrototype({ kind: "diagram", prototypeId: "local-diagram", intent: "Architecture", now: "2026-09-13T00:00:00Z" });
    if (document.kind !== "diagram") throw new Error("Diagram required");
    document.sourceFiles = [{ path: "src/architecture.ts", content: "export const original = true;" }];
    const selectedId = document.nodeOrder[0]!;
    const artifactEdit = { document, scope: "selection" as const, semanticObjectIds: [selectedId] };
    const candidate = structuredClone(document);
    candidate.nodes[selectedId]!.label = "Edited service";
    delete candidate.sourceFiles;
    let outsideScope = false;
    const requests: string[] = [];
    const service = new DesktopModelService(settings, async (_url, init) => {
      const payload = JSON.parse(String(init?.body));
      requests.push(payload.input);
      expect(payload.input).toContain(`Selected object IDs: ["${selectedId}"]`);
      expect(payload.text.format.schema.properties.prototypeId).toBeDefined();
      const returned = structuredClone(candidate);
      if (outsideScope) returned.nodes[document.nodeOrder[1]!]!.label = "Unauthorized edit";
      return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(returned) }] }] });
    });
    const input = { intent: "Rename the selected service", prototypeId: document.prototypeId, artifactKind: "diagram", artifactEdit };
    const result = await service.generatePrototype(input);
    expect(result.document).toMatchObject({ prototypeId: document.prototypeId, sourceFiles: document.sourceFiles, nodes: { [selectedId]: { id: selectedId, label: "Edited service" } } });
    outsideScope = true;
    await expect(service.generatePrototype(input)).rejects.toMatchObject({ code: "generation_artifact_invalid", diagnostic: { stage: "artifact_validation", attempt: 2 } });
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContain("outside the selection");
  });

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
