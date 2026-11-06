import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopModelService } from "./desktop-model-service";
import { ModelSettingsStore, type CredentialCipher } from "./model-settings";
import { AccountModelClient } from "./account-model-client";
import { DesktopCopilotService } from "./desktop-copilot-service";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import type { HtmlAppInspector } from "@societas/product-runtime";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../../packages/product-runtime/test/fixtures/html-design.js";
import { UI_UX_PRO_MAX_LICENSE } from "../../../../packages/product-runtime/src/ui-ux-pro-max-data.js";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(value, "utf8"),
  decrypt: (value) => value.toString("utf8"),
};
const referenceImage = { revisionId: "image-revision", name: "Design reference", role: "reference" as const, mediaType: "image/png" as const,
  base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/y1IAAAAASUVORK5CYII=", width: 1, height: 1 };

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("DesktopModelService", () => {
  it.each(["openai", "github-copilot"] as const)("pins the original account %s selection without silently choosing a local model", async (source) => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-model-binding-")); directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "https://local.example/v1", model: "local-model", timeoutMs: 30_000 });
    settings.setAccountSource(true, source === "github-copilot" ? "github-copilot" : undefined);
    let actor = "original-actor", outage = false, version = 7, generated = 0;
    const calls: unknown[] = [];
    const updatedAt = "2026-11-06T00:00:00.000Z";
    const fetcher: typeof fetch = async (url, init) => {
      if (outage) return new Response(null, { status: 503 });
      if (String(url).endsWith("/github-copilot")) return Response.json({ enabled: true, connection: { selected: source === "github-copilot", authorized: true, version, model: "original-model", timeoutMs: 30_000, updatedAt } });
      if (String(url).endsWith("/model-connection")) return Response.json({ connection: { protocol: "openai-responses", baseUrl: "https://account-model.example/v1", model: "original-model", timeoutMs: 30_000, version, updatedAt, verifiedAt: updatedAt, hasApiKey: true } });
      generated++; calls.push(JSON.parse(String(init?.body)));
      return Response.json({ document: generateDemoPrototype({ kind: "diagram", prototypeId: "bound", intent: "Flow", now: updatedAt }), providerId: "account" });
    };
    const account = new AccountModelClient("https://canvas.example.com", async () => "google-fixture-token", fetcher, () => actor);
    const copilot = new DesktopCopilotService("https://canvas.example.com", async () => "google-fixture-token", settings, async () => undefined, fetcher, () => actor);
    const service = new DesktopModelService(settings, async () => { throw new Error("A local model must not run"); }, account, copilot);
    const binding = await service.captureGenerationBinding();
    expect(binding).toMatchObject({ source: "account", actorId: actor, connection: { source, version: 7, model: "original-model" } });
    await service.validateGenerationBinding(binding);
    await service.generatePrototype({ intent: "Flow", prototypeId: "bound", artifactKind: "diagram" }, undefined, undefined, undefined, binding);
    expect(calls[0]).toMatchObject({ expectedConnection: binding.connection });
    expect(generated).toBe(1);
    version++;
    await expect(service.validateGenerationBinding(binding)).rejects.toThrow(/original model connection changed/);
    outage = true;
    await expect(service.captureGenerationBinding()).rejects.toThrow();
    expect(settings.usesAccountSource()).toBe(true);
    actor = "different-actor";
    expect(() => service.assertGenerationBinding(binding)).toThrow(/account changed/);
    expect(generated).toBe(1);
  });

  it("reviews local HTML generation through the injected desktop inspector and publishes review progress", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-inspection-")); directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "https://local-model.example/v1", model: "design-model", timeoutMs: 30_000, apiKey: "local-model-secret" });
    const inspections: Parameters<HtmlAppInspector["inspect"]>[0][] = [];
    const inspector: HtmlAppInspector = { inspect: async input => {
      inspections.push(input);
      return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport,
        screenshots: [{ label: "initial", mediaType: "image/png", base64: "AA==", bytes: 1, sha256: `sha256:${"a".repeat(64)}`, ...input.viewport }], interactiveControls: 0, findings: [], probes: [], rendererVersion: "mock-inspector" };
    } };
    const source = { name: "Local App", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: '<!doctype html><html lang="en"><head><title>Local App</title></head><body><h1>Clear priorities</h1></body></html>' }] };
    const requests: Array<Record<string, unknown>> = [];
    const service = new DesktopModelService(settings, async (_url, init) => {
      const payload = JSON.parse(String(init?.body)); requests.push(payload);
      const content = isHtmlDesignRequest(payload) ? htmlDesignBriefFixture({ purpose: "design", primaryTask: "Read the page's clear priorities.", criticalStates: ["The complete priorities page"] })
        : payload.text.format.name === "canvas_html_page_plan" ? { pages: [{ id: "priorities", title: "Priorities", entrypoint: "index.html", contentBrief: { goal: "Make the priorities easy to read.", requiredContent: ["Clear priorities"], composition: "Lead with the priorities heading in a readable page layout." } }] }
        : payload.text.format.name === "canvas_html_app" ? source : { approved: true, feedback: "The rendered page is readable and complete.", probes: [] };
      return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] });
    }, undefined, undefined, inspector);
    const progress: PrototypeGenerationProgress[] = [];
    const result = await service.generatePrototype({ intent: "A clear page of priorities", prototypeId: "local-reviewed", artifactKind: "web", purpose: "design", referenceImages: [referenceImage] }, update => progress.push(update));
    expect(inspections.map(input => input.viewport.width)).toEqual([1280, 390]);
    expect(inspections.every(input => input.html.includes("Clear priorities") && !input.html.includes("local-model-secret"))).toBe(true);
    expect(requests).toHaveLength(4);
    expect(requests.map(request => (request.text as { format: { name: string } }).format.name)).toEqual(["canvas_html_design_brief", "canvas_html_page_plan", "canvas_html_app", "canvas_html_visual_review"]);
    expect(JSON.stringify(requests[0])).toContain(referenceImage.base64);
    expect(JSON.stringify(requests[3])).toContain("input_image");
    expect(progress.some(update => update.steps.some(step => step.id === "review" && step.status === "active"))).toBe(true);
    expect(result.progress?.steps.find(step => step.id === "review")?.status).toBe("complete");
    expect(result.document).toMatchObject({ ...source, kind: "html", purpose: "design", files: [
      ...source.files,
      { path: "canvas-assets/ui-ux-pro-max-LICENSE.txt", content: UI_UX_PRO_MAX_LICENSE },
    ] });
  });

  it("sends validated local image bytes to account generation without pretending they are durable Project pins", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-images-")); directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher); settings.setAccountSource(true);
    let body: unknown;
    const document = generateDemoPrototype({ kind: "diagram", prototypeId: "account-image", intent: "Architecture", now: "2026-09-14" });
    const account = new AccountModelClient("https://canvas.example.com", async () => "google-access", async (_url, init) => {
      body = JSON.parse(String(init?.body)); return Response.json({ document, providerId: "account" });
    });
    const service = new DesktopModelService(settings, fetch, account);
    await service.generatePrototype({ intent: "Use this visual reference", prototypeId: "account-image", artifactKind: "diagram", referenceImages: [referenceImage] });
    expect(body).toMatchObject({ referenceImages: [referenceImage] });
    expect(body).not.toHaveProperty("imageReferences");
    await expect(service.generatePrototype({ intent: "Use the selected reference", prototypeId: "account-image", artifactKind: "diagram", imageReferences: [{ revisionId: "different", name: referenceImage.name, role: "asset" }], referenceImages: [referenceImage] })).rejects.toThrow("must match");
  });

  it("rejects unavailable or invalid local image bytes before invoking the model", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-invalid-images-")); directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "https://local-model.example/v1", model: "design-model", timeoutMs: 30_000 });
    const service = new DesktopModelService(settings, async () => { throw new Error("Model must not be called"); });
    const input = { intent: "Use this reference", prototypeId: "invalid-image", artifactKind: "web" };
    await expect(service.generatePrototype({ ...input, imageReferences: [{ revisionId: referenceImage.revisionId, name: referenceImage.name, role: "reference" }] })).rejects.toThrow("Image data is unavailable");
    await expect(service.generatePrototype({ ...input, referenceImages: [{ ...referenceImage, width: 2 }] })).rejects.toThrow("dimensions");
  });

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

it("preserves Design and Prototype across Desktop account generation and rejects UI Auto at the boundary", async () => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-purpose-")); directories.push(directory);
  const settings = new ModelSettingsStore(directory, cipher); settings.setAccountSource(true);
  const requests: Record<string, unknown>[] = [];
  const account = new AccountModelClient("https://canvas.example.com", async () => "google-access", async (_url, init) => {
    requests.push(JSON.parse(String(init?.body))); return Response.json({ document: {}, providerId: "account" });
  });
  const service = new DesktopModelService(settings, fetch, account);
  const input = { intent: "Design the pages", prototypeId: "purpose", artifactKind: "web" };
  await service.generatePrototype(input);
  for (const purpose of ["design", "prototype"]) await service.generatePrototype({ ...input, purpose });
  expect(requests).toEqual([input, { ...input, purpose: "design" }, { ...input, purpose: "prototype" }]);
  for (const purpose of ["auto", null, "interactive"]) await expect(service.generatePrototype({ ...input, purpose })).rejects.toThrow("purpose");
  expect(requests).toHaveLength(3);
});
