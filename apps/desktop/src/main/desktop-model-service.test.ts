import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopModelService } from "./desktop-model-service";
import { LocalSessionStore } from "./local-session-store";
import { ModelSettingsStore, type CredentialCipher } from "./model-settings";
import { AccountModelClient } from "./account-model-client";
import { DesktopCopilotService } from "./desktop-copilot-service";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { builtinFontsForVersion, elementBase, initialPosterScene, applyOperations as applyPosterOperations } from "@societas/poster-core";
import { createEmptyDocument, applyOperations as applySceneOperations } from "@societas/scene-core";
import type { PosterArtifactDocument, SceneArtifactDocument } from "@societas/editable-artifact-contracts";
import type { HtmlAppInspector } from "@societas/product-runtime";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../../packages/product-runtime/test/fixtures/html-design.js";
import { UI_UX_PRO_MAX_LICENSE } from "../../../../packages/product-runtime/src/ui-ux-pro-max-data.js";
import { fixtureResponse, subject, tableOperations, tablePlan, tableSearchReceipt } from "../../../../scripts/test-support/scene-modeling.js";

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

describe("DesktopModelService local-model interactions and native AI editing", () => {
  const structuredOutput = (payload: unknown) => Response.json({
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(payload) }] }],
  });

  it("forwards web_search permission and clarify() question interactions during local-model 3D Scene generation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-local-scene-interactions-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "http://127.0.0.1:11434/v1", model: "local-scene-model", timeoutMs: 30_000 });
    const store = new LocalSessionStore(":memory:");
    try {
      store.save({
        sessionId: "scene-session",
        snapshot: { projectId: "project-scene", projectName: "Scene test", intent: "", prototypes: [], conversations: [] },
      });
      let askedClarification = false;
      const operations: string[] = [];
      const service = new DesktopModelService(settings, async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const formatName = body.text?.format?.name ?? "web_search";
        operations.push(formatName);
        if (formatName === "web_search") {
          expect(body.input).toBe(subject);
          return Response.json(tableSearchReceipt());
        }
        if (formatName === "canvas_scene_plan") {
          const planInput = JSON.parse(String(body.input));
          if (planInput.search === "required") {
            return structuredOutput({ decision: { action: "search", subject } });
          }
          if (!planInput.clarification) {
            askedClarification = true;
            return structuredOutput({ decision: { action: "clarify", question: "请确认桌面采用哑光白色饰面？" } });
          }
          expect(planInput.clarification).toBe("确认哑光白色饰面");
          return structuredOutput({ decision: { action: "build", plan: tablePlan } });
        }
        expect(formatName).toBe("canvas_native_edit");
        return structuredOutput(fixtureResponse(tableOperations()));
      }, undefined, undefined, undefined, store);

      const seenInteractions: GenerationInteraction[] = [];
      const result = await service.generatePrototype(
        {
          sessionId: "scene-session",
          prototypeId: "research-table",
          artifactKind: "scene",
          intent: `先查官网，按实际尺寸制作“${subject}”白色边桌。`,
        },
        undefined,
        undefined,
        (interaction) => {
          seenInteractions.push(interaction);
          queueMicrotask(() => {
            if (interaction.kind === "permission") {
              void service.respondToGenerationInteraction(interaction.id, { kind: "permission", approved: true });
            } else {
              void service.respondToGenerationInteraction(interaction.id, { kind: "answer", answer: "确认哑光白色饰面", wasFreeform: true });
            }
          });
        },
      );

      expect(askedClarification).toBe(true);
      expect(seenInteractions.map(item => item.kind)).toEqual(["permission", "question"]);
      expect(operations).toEqual(["canvas_scene_plan", "web_search", "canvas_scene_plan", "canvas_scene_plan", "canvas_native_edit"]);
      expect(result.document).toMatchObject({ kind: "scene", prototypeId: "research-table" });
      expect(result.resourceSessionId).toBe("scene-session");
      await expect(service.respondToGenerationInteraction(seenInteractions[0]!.id, { kind: "cancel" })).rejects.toThrow(/not configured|no longer active/u);
    } finally {
      store.close();
    }
  });

  it("edits saved Poster and Scene revisions via editNativePrototype with scoped validation and optional atomic commit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-local-native-edit-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({ protocol: "openai-responses", baseUrl: "http://127.0.0.1:11434/v1", model: "local-native-editor", timeoutMs: 30_000 });
    const store = new LocalSessionStore(":memory:");
    const now = "2026-12-16T00:00:00.000Z";
    try {
      store.save({
        sessionId: "native-edit-session",
        snapshot: { projectId: "project-native-edit", projectName: "Native edit", intent: "", prototypes: [], conversations: [] },
      });

      const posterScene = initialPosterScene(4);
      posterScene.fonts = structuredClone(builtinFontsForVersion(4));
      const posterWithHeadline = applyPosterOperations(posterScene, [{
        type: "addElement",
        pageId: "page-1",
        elementId: "headline",
        element: {
          ...elementBase("Headline", 600, 120),
          blendMode: "normal",
          type: "text",
          text: "Original title",
          defaultStyle: {
            fontId: "noto-bold",
            fontSize: 64,
            fill: "#172B28",
            letterSpacing: 0,
            italic: false,
            underline: false,
            strikethrough: false,
          },
          runs: [{
            start: 0,
            end: "Original title".length,
            style: {
              fontId: "noto-bold",
              fontSize: 64,
              fill: "#172B28",
              letterSpacing: 0,
              italic: false,
              underline: false,
              strikethrough: false,
            },
          }],
          paragraph: { lineHeight: 1.2, align: "left", verticalAlign: "top" },
          flow: { kind: "box" },
        },
      }]);
      const posterDoc: PosterArtifactDocument = {
        schemaVersion: 1,
        kind: "poster",
        prototypeId: "poster-1",
        name: "Launch Poster",
        createdAt: now,
        updatedAt: now,
        content: { format: "canvas-poster/1", scene: posterWithHeadline, resources: {} },
      };
      const createdPoster = await store.nativeArtifacts.mutate({
        sessionId: "native-edit-session",
        mutation: {
          operation: "create",
          mutationId: randomUUID(),
          clientTimestamp: now,
          document: posterDoc,
          resources: [],
          placement: { placementId: "poster-placement", x: 0, y: 0, width: 540, height: 720 },
        },
      });

      const nodeA = "11111111-1111-4111-8111-111111111111";
      const nodeB = "22222222-2222-4222-8222-222222222222";
      const matId = "33333333-3333-4333-8333-333333333333";
      const sceneContent = applySceneOperations(createEmptyDocument(), [
        {
          type: "createNode",
          id: nodeA,
          node: {
            kind: "primitive",
            name: "Selected Cube",
            parentId: null,
            order: 0,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            geometry: { type: "box", width: 1, height: 1, depth: 1 },
            materialId: matId,
          },
          material: { name: "Mat", type: "standard", baseColor: "#cccccc", roughness: 0.5, metalness: 0 },
        },
        {
          type: "createNode",
          id: nodeB,
          node: {
            kind: "primitive",
            name: "Unselected Cube",
            parentId: null,
            order: 1,
            visible: true,
            locked: false,
            transform: { position: [2, 0.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            geometry: { type: "box", width: 1, height: 1, depth: 1 },
            materialId: matId,
          },
        },
      ]).document;
      const sceneDoc: SceneArtifactDocument = {
        schemaVersion: 1,
        kind: "scene",
        prototypeId: "scene-1",
        name: "Two Cubes",
        createdAt: now,
        updatedAt: now,
        content: sceneContent,
      };
      const createdScene = await store.nativeArtifacts.mutate({
        sessionId: "native-edit-session",
        mutation: {
          operation: "create",
          mutationId: randomUUID(),
          clientTimestamp: now,
          document: sceneDoc,
          resources: [],
          placement: { placementId: "scene-placement", x: 700, y: 0, width: 960, height: 640 },
        },
      });

      let violateSceneSelection = false;
      const service = new DesktopModelService(settings, async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.text.format.name).toBe("canvas_native_edit");
        if (String(body.input).includes('"prototypeId":"poster-1"')) {
          return structuredOutput({
            summary: "Updated poster headline",
            operationsJson: JSON.stringify([{ type: "updateText", elementId: "headline", text: "Updated Desktop Headline" }]),
          });
        }
        const targetNode = violateSceneSelection ? nodeB : nodeA;
        return structuredOutput({
          summary: "Moved selected cube",
          operationsJson: JSON.stringify([{ type: "setTransform", id: targetNode, transform: { position: [0, 1.5, 0] } }]),
        });
      }, undefined, undefined, undefined, store);

      const progressUpdates: PrototypeGenerationProgress[] = [];
      const posterEdited = await service.editNativePrototype(
        {
          sessionId: "native-edit-session",
          artifactId: "poster-1",
          revisionId: createdPoster.revision!.revisionId,
          goal: "Update the headline text",
          scope: "page",
          pageId: "page-1",
          objectIds: [],
          commit: {
            mutationId: "edit-poster-1",
            clientTimestamp: now,
            target: {
              placementId: "poster-placement",
              artifactId: "poster-1",
              revisionId: createdPoster.revision!.revisionId,
              elementRevision: createdPoster.placement!.elementRevision,
            },
          },
        },
        update => progressUpdates.push(update),
      );
      expect(posterEdited.summary).toBe("Updated poster headline");
      expect(posterEdited.mutationResult?.revision?.revisionNumber).toBe(2);
      expect((posterEdited.document as PosterArtifactDocument).content.scene.elements["headline"]).toMatchObject({ text: "Updated Desktop Headline" });
      expect(progressUpdates.at(-1)?.steps.every(step => step.status === "complete")).toBe(true);

      // Historical revision must be rejected before editing
      await expect(service.editNativePrototype({
        sessionId: "native-edit-session",
        artifactId: "poster-1",
        revisionId: createdPoster.revision!.revisionId,
        goal: "Edit old revision",
        scope: "document",
      })).rejects.toThrow(/current artifact head/u);

      // Scoped Scene selection edit succeeds when touching only selected node
      const sceneEdited = await service.editNativePrototype({
        sessionId: "native-edit-session",
        artifactId: "scene-1",
        revisionId: createdScene.revision!.revisionId,
        intent: "Raise the selected cube",
        scope: "selection",
        objectIds: [nodeA],
      });
      expect((sceneEdited.document as SceneArtifactDocument).content.scene.nodes[nodeA]?.transform.position).toEqual([0, 1.5, 0]);
      expect(sceneEdited.mutationResult).toBeUndefined();

      // Out-of-scope Scene edit is rejected
      violateSceneSelection = true;
      await expect(service.editNativePrototype({
        sessionId: "native-edit-session",
        artifactId: "scene-1",
        revisionId: createdScene.revision!.revisionId,
        intent: "Move unselected cube",
        scope: "selection",
        objectIds: [nodeA],
      })).rejects.toThrow();
    } finally {
      store.close();
    }
  });
});
