import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { describe, expect, it, vi } from "vitest";

import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse, workspaceSnapshotFromBody } from "./product-adapter";
import { generationPlaceholderForKind, type GenerationProgressUpdate } from "./model";
import type { CanvasDesktopBridge } from "./desktop-runtime";
import type { PrototypeGenerationProgress } from "./generation-progress";
import { emptyNativeGenerationDocument } from "../../../../packages/product-runtime/src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../../scripts/test-support/native-generation.js";
import { createInitialWorkspaceState, prototypeMutationTarget, workspaceReducer } from "./workspace-state";

const revision = {
  revisionId: "revision-1",
  revisionNumber: 1,
  status: "draft",
  document: {
    kind: "ui",
    prototypeId: "artifact-1",
    name: "Mobile wellness",
    preset: "mobile",
    defaultViewport: { width: 390, height: 844 },
    pageOrder: ["page-1"],
    pages: {
      "page-1": {
        id: "page-1",
        name: "Home",
        width: 390,
        height: 844,
        rootNodeIds: ["root"],
        nodes: {
          heading: { id: "heading", type: "text", parentId: "root", x: 24, y: 24, width: 320, height: 50, text: "Welcome", fontSize: 30 },
          card: { id: "card", type: "container", parentId: "root", x: 24, y: 120, width: 342, height: 160, layout: "vertical", childIds: ["card-title"], fill: "#ffffff", gap: 8, padding: 16 },
          "card-title": { id: "card-title", type: "text", parentId: "card", x: 40, y: 140, width: 280, height: 36, text: "Daily momentum", fontSize: 20, color: "#202432" },
          hero: { id: "hero", type: "image", parentId: "root", x: 24, y: 310, width: 342, height: 180, alt: "Wellness activity summary", assetId: "asset-hero" },
          next: { id: "next", type: "button", parentId: "root", x: 24, y: 760, width: 342, height: 48, label: "Continue", navigateToPageId: "page-1" },
          root: { id: "root", type: "container", x: 0, y: 0, width: 390, height: 844, layout: "free", childIds: ["heading", "card", "hero", "next"], fill: "#f8fafc" },
        },
      },
    },
  },
};

const diagramRevision = {
  revisionId: "revision-diagram",
  revisionNumber: 1,
  status: "draft",
  document: {
    schemaVersion: 1,
    kind: "diagram",
    prototypeId: "artifact-diagram",
    name: "Online ordering deployment",
    diagramType: "deployment",
    nodeOrder: ["runtime", "database"],
    nodes: {
      runtime: { id: "runtime", type: "service", label: "App Runtime", x: 80, y: 80, width: 180, height: 86 },
      database: { id: "database", type: "database", label: "Managed Database", x: 360, y: 80, width: 180, height: 86 },
    },
    edgeOrder: ["sql"],
    edges: {
      sql: { id: "sql", sourceNodeId: "runtime", targetNodeId: "database", kind: "dependency", label: "SQL" },
    },
    createdAt: "2026-07-22T08:00:00.000Z",
    updatedAt: "2026-07-22T08:00:00.000Z",
  },
};

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => structuredClone(body) };
}

const generationMeta = { boardId: "board-demo", boardRevision: 7, contextRevisionId: "context-demo" };

it.each(["scene", "poster"] as const)("routes %s from home and Canvas and preserves its native document", async kind => {
  const prompt = kind === "scene" ? "创建一张3D的户型图，200平" : "创建一张艺术展海报";
  const seed = emptyNativeGenerationDocument({ kind, intent: prompt, prototypeId: "native", now: "2026-11-02T00:00:00.000Z" });
  const document = nativeGenerationFixture({ document: seed, intent: prompt, now: seed.createdAt, editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
  for (const transport of ["http", "local"] as const) {
    const sent: Record<string, unknown>[] = [];
    const fetch = async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return response(transport === "http" ? { ...generationMeta, drafts: [{ generationId: "native-generation", revision: { revisionId: "native-r1", revisionNumber: 1, status: "draft", document }, placement: { elementId: "native-placement", elementRevision: 1 } }] } : { document, providerId: "fixture" });
    };
    const adapter = transport === "http" ? createHttpProductAdapter({ fetch }) : createLlmProductAdapter({ fetch });
    const snapshot = await adapter.createWorkspace({ intent: prompt, preset: "custom", customOutput: "software-diagram", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const result = await adapter.generate({ prompt, scope: "canvas", placeholderId: "pending-2", anchor: { x: 100, y: 0 }, selectedNodeIds: [] });
    expect(sent.map(body => body[transport === "http" ? "kind" : "artifactKind"])).toEqual([kind, kind]);
    expect(snapshot.prototypes[0]).toMatchObject({ kind, document });
    expect(result.prototype).toMatchObject({ kind, document });
  }
});

it("rejects a diagram returned for a requested native artifact", async () => {
  const adapter = createLlmProductAdapter({ fetch: async () => response({ document: diagramRevision.document }) });
  await expect(adapter.generate({ prompt: "创建3D户型图", scope: "canvas", placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] })).rejects.toThrow("native type");
});

it.each(["scene", "poster"] as const)("opens a saved %s for manual editing and retains failed checks through completion and reload", async kind => {
  const now = "2026-11-03T00:00:00.000Z", generationId = "takeover-run", placeholderId = "takeover-pending";
  const document = emptyNativeGenerationDocument({ kind, intent: "Saved native draft", prototypeId: "takeover-artifact", now });
  const progress: PrototypeGenerationProgress = { steps: [{ id: "create", label: "Create", status: "complete" }, { id: "review", label: "Check rendering", status: "failed" }], sources: [],
    warnings: [{ code: "generation_native_manual_takeover", message: "Manual editing was requested. Unfinished checks have not been completed; review the draft before relying on it." }] };
  const saved = { generationId, revision: { revisionId: "takeover-revision", revisionNumber: 1, status: "draft", document }, placement: { elementId: "takeover-placement", elementRevision: 1, transform: { x: 10, y: 20 } } };
  const result = { ...generationMeta, generation: { generationId, status: "completed", completion: "manual", progress }, drafts: [saved] };
  const fetcher = vi.fn(async () => response(result, 201)), adapter = createHttpProductAdapter({ projectId: "project-demo", boardId: "board-demo", fetch: fetcher });
  const opened = await adapter.takeOverGeneration!(generationId);
  expect(fetcher).toHaveBeenCalledWith("/api/projects/project-demo/generations/takeover-run/takeover?boardId=board-demo", expect.objectContaining({ method: "POST", body: "{}" }));
  expect(opened.prototype).toMatchObject({ kind, generationSteps: progress.steps, generationLabel: "Saved for manual editing", generationProgress: 50 });
  const run = { generationId, prototypeId: document.prototypeId, idempotencyKey: placeholderId, status: "failed", canResume: true, hasNativeDraft: true, intent: "Saved native draft", kind, createdAt: now, updatedAt: now, anchor: { x: 10, y: 20 }, pagePreviews: [], progress: { ...progress, warnings: [] } };
  const body = { boardId: "board-demo", board: { boardRevision: 7, contextRevisionId: "context-demo" }, prototypes: [], generations: [run] };
  let state = createInitialWorkspaceState(workspaceSnapshotFromBody(body, "project-demo"));
  state = workspaceReducer(state, { type: "generationResumed", placeholderId, mode: "manual" });
  expect(state.prototypes[0]?.generationLabel).toBe("Opening the saved draft");
  state = workspaceReducer(state, { type: "generationResolved", placeholderId, ...opened,
    prompt: { id: "prompt", role: "user", text: run.intent, createdAt: now }, response: { id: "response", role: "assistant", text: "Manual draft", createdAt: now } });
  expect(state.prototypes[0]).toMatchObject({ status: "draft", generationLabel: "Saved for manual editing", generationProgress: 50, generationSteps: progress.steps });
  const reloaded = workspaceSnapshotFromBody({ ...body, prototypes: [{ ...saved.placement, revision: saved.revision }], generations: [{ ...run, status: "completed", canResume: false, progress }] }, "project-demo");
  expect(reloaded.prototypes[0]).toMatchObject({ generationLabel: "Saved for manual editing", generationSteps: progress.steps });
  expect(reloaded.conversations.at(-1)?.text).toContain("manual editing");
  expect((await adapter.resumeGeneration!({ generationId })).prototype.generationSteps).toEqual(progress.steps);
  result.generation.progress = { ...progress, warnings: [] };
  await expect(adapter.takeOverGeneration!(generationId)).rejects.toThrow("missing its review warning");
});
const completedWithWarnings: PrototypeGenerationProgress = {
  steps: [{ id: "search", label: "Search references", status: "skipped" }, { id: "build", label: "Build the draft", status: "complete" }], sources: [],
  warnings: [{ code: "generation_web_search_incomplete", message: "Web search did not complete. Online information could not be verified.", stepId: "search" }],
};

it.each([["local", "search"], ["http", "search"], ["desktop", "search"], ["http", "previous-search"]] as const)("accepts an artifact through %s generation with a warning for %s", async (transport, stepId) => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "warning-output", intent: "Build a dashboard", now: "2026-09-16T00:00:00Z" });
  const progress = { ...completedWithWarnings, warnings: completedWithWarnings.warnings!.map((warning) => ({ ...warning, stepId })) };
  const result = { document, providerId: "fixture", progress };
  const durableResult = { ...generationMeta, generation: { progress }, drafts: [{ generationId: "warning-run", revision: { revisionId: "warning-revision", revisionNumber: 1, status: "draft", document }, placement: { elementId: "placed", transform: { x: 0, y: 0 } } }] };
  const bridge = { models: { generatePrototype: async () => result } } as unknown as CanvasDesktopBridge;
  const adapter = transport === "desktop" ? createDesktopProductAdapter(bridge) : transport === "http" ? createHttpProductAdapter({ fetch: async () => response(durableResult, 201) }) : createLlmProductAdapter({ fetch: async () => response(result) });
  const { prototype } = await adapter.generate({ prompt: "Build a dashboard", artifactKind: "web", scope: "canvas", placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] });
  expect(prototype).toMatchObject({ status: "draft", generationSteps: progress.steps, generationWarnings: progress.warnings, generationLabel: "Completed with warnings", generationProgress: 100 });
});

it.each(["pending", "active", "failed"] as const)("rejects an artifact whose final TODO remains %s", async (status) => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "incomplete-output", intent: "Build a dashboard", now: "2026-09-16T00:00:00Z" });
  const progress = { ...completedWithWarnings, steps: completedWithWarnings.steps.map((step) => step.id === "build" ? { ...step, status } : step) };
  const adapter = createLlmProductAdapter({ fetch: async () => response({ document, providerId: "fixture", progress }) });
  await expect(adapter.generate({ prompt: "Build a dashboard", artifactKind: "web", scope: "canvas", placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] })).rejects.toThrow("Generation returned before its TODO plan was completed.");
});

describe("durable generation recovery", () => {
  const createdAt = "2026-09-15T00:00:00.000Z";
  const document = { schemaVersion: 1 as const, kind: "html" as const, prototypeId: "saved-artifact", name: "Coffee home", preset: "web" as const, defaultViewport: { width: 1200, height: 760 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body>Saved coffee page</body></html>" }], createdAt, updatedAt: createdAt };
  const progress = { steps: [{ id: "build", label: "Build coffee pages", status: "active" as const }], sources: [], pages: [{ id: "home", title: "Coffee home", entrypoint: "index.html", status: "complete" as const }, { id: "menu", title: "Menu", entrypoint: "menu.html", status: "pending" as const }] };
  const saved = { generationId: "saved-run", prototypeId: document.prototypeId, idempotencyKey: "local-placeholder", status: "interrupted", canResume: true, intent: "Build a coffee website", kind: "web", scope: "project", anchor: { x: 12, y: 34 }, createdAt, updatedAt: createdAt, progress, pagePreviews: [{ pageId: "home", document }] };
  const body = { boardId: "board-demo", board: { boardRevision: 7, contextRevisionId: "context-demo" }, prototypes: [], generations: [saved] };

  it("distinguishes a saved native candidate from an input-only checkpoint", () => {
    for (const hasNativeDraft of [false, true]) {
      const snapshot = workspaceSnapshotFromBody({ ...body, generations: [{ ...saved, kind: "scene", hasCheckpoint: true, hasNativeDraft, pagePreviews: [] }] }, "project-demo");
      expect(snapshot.prototypes[0]?.generationRecovery).toMatchObject({ hasCheckpoint: true, hasNativeDraft });
    }
  });

  it("preserves skipped steps and warnings through refresh and resumed completion", async () => {
    const interrupted = { ...saved, progress: { ...completedWithWarnings, pages: progress.pages, steps: completedWithWarnings.steps.map((step) => step.id === "build" ? { ...step, status: "active" as const } : step) } };
    const snapshot = workspaceSnapshotFromBody({ ...body, generations: [interrupted] }, "project-demo");
    expect(snapshot.prototypes[0]?.generationWarnings).toEqual(completedWithWarnings.warnings);
    const adapter = createHttpProductAdapter({ projectId: "project-demo", boardId: "board-demo", fetch: async () => response({ ...generationMeta, generation: { progress: completedWithWarnings }, drafts: [{ generationId: saved.generationId, revision: { revisionId: "saved-revision", revisionNumber: 1, status: "draft", document }, placement: { elementId: "placed", transform: saved.anchor } }] }, 201) });
    let state = workspaceReducer(createInitialWorkspaceState(snapshot), { type: "generationResumed", placeholderId: saved.idempotencyKey });
    const { prototype } = await adapter.resumeGeneration!({ generationId: saved.generationId, onProgress: (phase) => { state = workspaceReducer(state, { type: "generationProgressed", placeholderId: saved.idempotencyKey, phase }); } });
    state = workspaceReducer(state, { type: "generationResolved", placeholderId: saved.idempotencyKey, prototype, prompt: { id: "prompt", role: "user", text: saved.intent, createdAt }, response: { id: "reply", role: "assistant", text: "Created draft", createdAt } });
    expect(state.prototypes[0]?.generationWarnings).toEqual(completedWithWarnings.warnings);
    expect(state.conversations.at(-1)?.generationProgress).toEqual(completedWithWarnings);
    const refreshed = workspaceSnapshotFromBody({ ...body, prototypes: [{ elementId: "placed", transform: saved.anchor, revision: { revisionId: "saved-revision", revisionNumber: 1, status: "draft", document } }], generations: [{ ...saved, status: "completed", progress: completedWithWarnings }] }, "project-demo");
    expect(refreshed.prototypes[0]?.generationWarnings).toEqual(completedWithWarnings.warnings);
    expect(refreshed.conversations.at(-1)?.generationProgress).toEqual(completedWithWarnings);
  });

  it("restores saved pages and prompts without declaring the browser busy, then reconciles lease and completion", () => {
    const snapshot = workspaceSnapshotFromBody(body, "project-demo");
    let state = createInitialWorkspaceState(snapshot);
    expect(state.prototypes).toHaveLength(1);
    expect(state.prototypes[0]).toMatchObject({ id: "local-placeholder", status: "interrupted", generationId: "saved-run", x: 12, y: 34, generationRecovery: { canResume: true, intent: saved.intent } });
    expect(state.prototypes[0]?.generationPages?.[0]?.document).toEqual(document);
    expect(state.conversations).toEqual([{ id: "saved-run:prompt", role: "user", text: saved.intent, createdAt }]);
    expect(state.busyGenerationIds).toEqual([]);
    expect(state.syncStatus).toBe("saved");
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot: { ...snapshot, prototypes: [] }, basePrototypes: state.prototypes });
    expect(state.prototypes[0]?.generationPages?.[0]?.document).toEqual(document);
    const running = workspaceSnapshotFromBody({ ...body, generations: [{ ...saved, status: "running", canResume: false }] }, "project-demo");
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot: running, basePrototypes: state.prototypes });
    expect(state.prototypes[0]?.generationRecovery).toMatchObject({ status: "running", canResume: false });
    expect(state.busyGenerationIds).toEqual([]);
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
    expect(state.prototypes[0]?.generationRecovery?.canResume).toBe(true);
    const completed = workspaceSnapshotFromBody({ ...body, prototypes: [{ elementId: "placed", transform: saved.anchor, revision: { revisionId: "saved-revision", revisionNumber: 1, status: "draft", document } }], generations: [{ ...saved, status: "completed", canResume: false }] }, "project-demo");
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot: completed, basePrototypes: state.prototypes });
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot: completed, basePrototypes: state.prototypes });
    expect(state.prototypes).toHaveLength(1);
    expect(state.prototypes[0]).toMatchObject({ id: "placed", artifactId: document.prototypeId, status: "draft" });
    expect(state.conversations.map((entry) => entry.id)).toEqual(["saved-run:prompt", "saved-run:result"]);
  });

  it("reconciles the original disconnected placeholder and resumes its scoped stream while retaining pages across another failure", async () => {
    let state = workspaceReducer(createInitialWorkspaceState({ projectId: "project-demo", boardId: "board-demo", boardRevision: 7, projectName: "Coffee", intent: saved.intent, prototypes: [], conversations: [] }), { type: "generationStarted", placeholderId: saved.idempotencyKey, anchor: saved.anchor, label: "Coffee" });
    state = workspaceReducer(state, { type: "generationFailed", placeholderId: saved.idempotencyKey, message: "Server disconnected" });
    state = workspaceReducer(state, { type: "workspaceReconciled", snapshot: workspaceSnapshotFromBody(body, "project-demo"), basePrototypes: state.prototypes });
    expect(state.prototypes).toHaveLength(1);
    const pages = state.prototypes[0]?.generationPages;
    state = workspaceReducer(state, { type: "generationResumed", placeholderId: saved.idempotencyKey });
    expect(state.prototypes[0]?.generationPages).toBe(pages);
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: saved.idempotencyKey, phase: { steps: [], sources: [], pages: [] } });
    expect(state.prototypes[0]?.generationPages?.[0]?.document).toEqual(document);
    state = workspaceReducer(state, { type: "generationFailed", placeholderId: saved.idempotencyKey, message: "Server unavailable again" });
    expect(state.prototypes[0]?.generationPages?.[0]?.document).toEqual(document);
    expect(state.prototypes[0]?.generationRecovery?.canResume).toBe(true);
    const completeProgress = { ...progress, steps: progress.steps.map((step) => ({ ...step, status: "complete" as const })) };
    const resumedMeta = { ...generationMeta, boardRevision: 8, contextRevisionId: "context-after-resume" };
    const fetcher = vi.fn(async () => new Response(`${JSON.stringify({ type: "progress", progress: completeProgress })}\n${JSON.stringify({ type: "result", statusCode: 201, body: { ...resumedMeta, drafts: [{ generationId: saved.generationId, revision: { revisionId: "saved-revision", revisionNumber: 1, status: "draft", document }, placement: { elementId: "placed", transform: saved.anchor } }] } })}\n`, { headers: { "content-type": "application/x-ndjson" } }));
    const adapter = createHttpProductAdapter({ projectId: "project-demo", boardId: "board-demo", fetch: fetcher });
    state = workspaceReducer(state, { type: "generationResumed", placeholderId: saved.idempotencyKey });
    const result = await adapter.resumeGeneration!({ generationId: saved.generationId, onProgress: (phase) => { state = workspaceReducer(state, { type: "generationProgressed", placeholderId: saved.idempotencyKey, phase }); } });
    expect(fetcher).toHaveBeenCalledWith("/api/projects/project-demo/generations/saved-run/resume?boardId=board-demo", expect.objectContaining({ method: "POST", body: "{}" }));
    expect(result).toMatchObject({ ...resumedMeta, prototype: { id: "placed", artifactId: document.prototypeId, artifactRevisionId: "saved-revision" } });
    const action = { type: "generationResolved" as const, placeholderId: saved.idempotencyKey, ...result, prompt: { id: "prompt", role: "user" as const, text: saved.intent, createdAt }, response: { id: "reply", role: "assistant" as const, text: "Resumed", createdAt } };
    state = workspaceReducer(state, action);
    state = workspaceReducer(state, action);
    expect(state.prototypes).toHaveLength(1);
    expect(state.prototypes[0]?.generationRecovery).toBeUndefined();
    expect(state.prototypes[0]?.generationPages).toBeUndefined();
    expect(state.busyGenerationIds).toEqual([]);
    expect(state.conversations.map((entry) => entry.id)).toEqual(["saved-run:prompt", "saved-run:result"]);
    expect(state).toMatchObject(resumedMeta);
  });
});

it("forwards actual attached images locally and only immutable image pins to durable generation", async () => {
  const image = { revisionId: "image-revision:1", name: "Reference.png", role: "asset" as const, mediaType: "image/png" as const, base64: "AQID", width: 1, height: 1 };
  const imageReferences = [{ revisionId: image.revisionId, name: image.name, role: image.role }];
  const document = generateDemoPrototype({ kind: "web", prototypeId: "image-app", intent: "Use this photo", now: "2026-09-14T00:00:00Z" });
  const request = { prompt: "Use this photo", artifactKind: "web" as const, scope: "canvas" as const, placeholderId: "image-app", anchor: { x: 0, y: 0 }, selectedNodeIds: [], referenceImages: [image], imageReferences };
  const local = createLlmProductAdapter({ fetch: async (_url, init) => { expect(JSON.parse(String(init?.body)).referenceImages).toEqual([image]); return response({ document, providerId: "fixture" }); } });
  const durable = createHttpProductAdapter({ fetch: async (_url, init) => { const body = JSON.parse(String(init?.body)); expect(body.imageReferences).toEqual(imageReferences); expect(body.referenceImages).toBeUndefined(); return response({ ...generationMeta, drafts: [{ generationId: "generation-image", revision: { revisionId: "image-output", revisionNumber: 1, status: "draft", document }, placement: { elementId: "image-element", transform: request.anchor } }] }, 201); } });
  await local.generate(request); await durable.generate(request);
  await local.createWorkspace({ intent: request.prompt, preset: "web", placeholderId: "image-app", anchor: request.anchor, referenceImages: [image], imageReferences });
  await durable.createWorkspace({ intent: request.prompt, preset: "web", placeholderId: "image-app", anchor: request.anchor, referenceImages: [image], imageReferences });
});

it("loads the selected canvas with durable metadata and rejects another board", async () => {
  const body = { boardId: "canvas-1", board: { boardRevision: 2, contextRevisionId: "context-1" }, prototypes: [], canvas: { canvasId: "canvas-1", projectId: "project-1", title: "Saved title", intent: "Saved prompt" } };
  const fetcher = vi.fn(async () => response(body));
  const adapter = createHttpProductAdapter({ projectId: "project-1", boardId: "canvas-1", fetch: fetcher });
  expect(await adapter.loadWorkspace()).toMatchObject({ boardId: "canvas-1", projectName: "Saved title", intent: "Saved prompt" });
  expect(fetcher).toHaveBeenCalledWith("/api/projects/project-1/workspace?boardId=canvas-1", { headers: { "x-canvas-artifact-capabilities": JSON.stringify({ protocolVersion: 1, documentVersions: { ui: [1], html: [1], diagram: [1], blank: [1], poster: [1], scene: [1] }, sceneContentVersions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }) } });
  body.canvas.intent = "";
  expect((await adapter.loadWorkspace()).intent).toBe("");
  body.boardId = "another-board";
  await expect(adapter.loadWorkspace()).rejects.toThrow("another scope");
});

it("sends If-None-Match on repeated workspace reads and reuses the cached snapshot on 304", async () => {
  const body = { boardId: "canvas-1", board: { boardRevision: 2, contextRevisionId: "context-1" }, prototypes: [], canvas: { canvasId: "canvas-1", projectId: "project-1", title: "Cached title", intent: "Cached prompt" } };
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", etag: '"ws-v2"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  const adapter = createHttpProductAdapter({ projectId: "project-1", boardId: "canvas-1", fetch: fetcher });
  const first = await adapter.loadWorkspace();
  const second = await adapter.loadWorkspace();
  expect(first).toMatchObject({ boardId: "canvas-1", projectName: "Cached title" });
  expect(second).toMatchObject({ boardId: "canvas-1", projectName: "Cached title" });
  expect((fetcher.mock.calls[1]![1]?.headers as Record<string, string>)["if-none-match"]).toBe('"ws-v2"');
});

it.each(["web", "mobile"] as const)("sends the %s output selected for the chat placeholder through both model transports", async (artifactKind) => {
  const prompt = "Create a dashboard with 图片";
  const presentation = generationPlaceholderForKind(artifactKind);
  const document = generateDemoPrototype({ kind: artifactKind, prototypeId: "planned-output", intent: prompt, now: "2026-09-14T00:00:00Z" });
  const request = { prompt, artifactKind, scope: "canvas" as const, placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] };
  const state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: request.placeholderId, anchor: request.anchor, label: presentation.label, size: presentation.size });
  expect(state.prototypes[0]?.title).toBe(presentation.label);
  const local = createLlmProductAdapter({ fetch: async (_url, init) => {
    expect(JSON.parse(String(init?.body)).artifactKind).toBe(artifactKind);
    return response({ document, providerId: "test-model" });
  } });
  const http = createHttpProductAdapter({ fetch: async (_url, init) => {
    expect(JSON.parse(String(init?.body)).kind).toBe(artifactKind);
    return response({ ...generationMeta, drafts: [{ generationId: "generation-1", revision: { revisionId: "planned-revision", revisionNumber: 1, status: "draft", document }, placement: { elementId: "planned-element", transform: request.anchor } }] }, 201);
  } });
  expect((await local.generate(request)).prototype.kind).toBe(artifactKind);
  expect((await http.generate(request)).prototype.kind).toBe(artifactKind);
});
const workspaceMeta = { boardId: "board-demo", board: { boardRevision: 7, contextRevisionId: "context-demo" } };

describe("HTTP product adapter", () => {
  it.each(["json", "stream"] as const)("retains the committed board metadata when %s generation completes", async (transport) => {
    const committed = { boardId: "board-demo", boardRevision: 8, contextRevisionId: "context-after-generation" };
    const body = { ...committed, drafts: [{ generationId: "generation-2", revision: diagramRevision, placement: { elementId: "element-2", transform: { x: 520, y: 40 } } }] };
    const adapter = createHttpProductAdapter({ projectId: "project-demo", boardId: "board-demo", fetch: async () => transport === "json"
      ? response(body, 201)
      : new Response(`${JSON.stringify({ type: "result", statusCode: 201, body })}\n`, { headers: { "content-type": "application/x-ndjson" } }),
    });

    const result = await adapter.generate({ prompt: "Create another architecture diagram", scope: "canvas", placeholderId: "generation-2", anchor: { x: 520, y: 40 }, selectedNodeIds: [] });

    expect(result).toMatchObject({ ...committed, prototype: { id: "element-2", artifactId: "artifact-diagram", artifactRevisionId: "revision-diagram", boardElementId: "element-2", x: 520, y: 40 } });
  });

  it("routes each private workspace's reads and generation to its server-assigned project and selected canvas", async () => {
    const paths: string[] = [];
    const adapters = ["personal:a", "personal:b"].map((projectId) => createHttpProductAdapter({ projectId, boardId: `canvas:${projectId}`, fetch: async (path) => {
      paths.push(path);
      return new URL(path, "http://canvas.test").pathname.endsWith("/workspace")
        ? response({ ...workspaceMeta, boardId: `canvas:${projectId}`, prototypes: [] })
        : response({ ...generationMeta, boardId: `canvas:${projectId}`, drafts: [{ generationId: `${projectId}:generation`, revision, placement: { elementId: `${projectId}:element`, transform: { x: 0, y: 0 } } }] }, 201);
    } }));
    const workspaces = await Promise.all(adapters.map((adapter) => adapter.loadWorkspace()));
    expect(workspaces.map((workspace) => workspace.projectId)).toEqual(["personal:a", "personal:b"]);
    const generated = await Promise.all(adapters.map((adapter, index) => adapter.createWorkspace({ intent: "Create a private mobile app", preset: "mobile", placeholderId: `request-${index}`, anchor: { x: 0, y: 0 } })));
    expect(generated.map((workspace) => workspace.projectId)).toEqual(["personal:a", "personal:b"]);
    expect(generated.map((workspace) => workspace.boardId)).toEqual(["canvas:personal:a", "canvas:personal:b"]);
    expect(paths).toEqual(["/api/projects/personal%3Aa/workspace?boardId=canvas%3Apersonal%3Aa", "/api/projects/personal%3Ab/workspace?boardId=canvas%3Apersonal%3Ab", "/api/projects/personal%3Aa/generations?boardId=canvas%3Apersonal%3Aa", "/api/projects/personal%3Ab/generations?boardId=canvas%3Apersonal%3Ab"]);
  });

  it("saves Undo and Redo content against the latest durable revision while enforcing compare-and-swap", async () => {
    let head = { ...structuredClone(diagramRevision), status: "kept", document: { ...structuredClone(diagramRevision.document), sourceFiles: [{ path: "qa-notes.txt", content: "Keep source bytes" }] } };
    const requestedRevisions: string[] = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      if (input.endsWith("/workspace")) return response({ ...workspaceMeta, prototypes: [{ elementId: "element-1", transform: { x: 5, y: 6 }, width: 960, height: 620, revision: head }] });
      const requestedRevision = decodeURIComponent(input.match(/\/drafts\/([^/]+)\/save$/u)![1]!);
      requestedRevisions.push(requestedRevision);
      if (requestedRevision !== head.revisionId) return response({ code: "stale_revision", message: "Save must use the current revision." }, 409);
      const sent = JSON.parse(String(init?.body));
      const nextNumber = head.revisionNumber + 1;
      head = { ...head, revisionId: `revision-${nextNumber}`, revisionNumber: nextNumber, status: "draft", document: { ...sent.document, updatedAt: `2026-07-22T08:0${nextNumber}:00.000Z` } };
      return response({ ...generationMeta, boardRevision: 7 + nextNumber, draft: head });
    } });
    let state = createInitialWorkspaceState(await adapter.loadWorkspace());
    const prototypeId = state.prototypes[0]!.id;
    const originalLabel = head.document.nodes.runtime.label;
    const save = async () => {
      const prototype = state.prototypes[0]!;
      const editSequence = state.editSequenceByPrototype[prototypeId]!;
      const target = prototypeMutationTarget(state, prototype);
      state = workspaceReducer(state, { type: "saveDraftStarted", target, prototypeId, editSequence });
      state = workspaceReducer(state, { type: "saveDraftResolved", target, prototypeId, editSequence, ...await adapter.saveDraft(prototype) });
      expect(state.syncStatus).toBe("saved");
      expect(state.prototypes[0]).toMatchObject({ artifactRevisionId: head.revisionId, artifactUpdatedAt: head.document.updatedAt, status: "draft", version: head.revisionNumber });
    };
    state = workspaceReducer(state, { type: "updateDiagramNode", nodeId: "runtime", label: "Manual QA" });
    await save();
    expect(head.document.nodes.runtime.label).toBe("Manual QA");
    state = workspaceReducer(state, { type: "undo" });
    await save();
    expect(head.document.nodes.runtime.label).toBe(originalLabel);
    state = workspaceReducer(state, { type: "redo" });
    await save();
    expect(head.document.nodes.runtime.label).toBe("Manual QA");
    state = workspaceReducer(state, { type: "undo" });
    await save();
    expect(head.document.nodes.runtime.label).toBe(originalLabel);
    expect(requestedRevisions).toEqual(["revision-diagram", "revision-2", "revision-3", "revision-4"]);
    expect(head.document.sourceFiles).toEqual([{ path: "qa-notes.txt", content: "Keep source bytes" }]);
  });

  it("waits for the streamed model plan before showing TODOs and retains its sources", async () => {
    const progress = { steps: [{ id: "official-docs", label: "Search official GitHub architecture docs", status: "complete" as const }], sources: [{ title: "GitHub docs", url: "https://docs.github.com/" }] };
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const adapter = createHttpProductAdapter({ fetch: async (_input, init) => {
      expect(new Headers(init?.headers).get("accept")).toBe("application/x-ndjson");
      return new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { "content-type": "application/x-ndjson" } });
    } });
    let state = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 } });
    const updates = vi.fn((phase: GenerationProgressUpdate) => {
      state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase });
    });
    const pending = adapter.createWorkspace({ intent: "Research GitHub docs and draw the architecture", preset: "mobile", placeholderId: "pending", anchor: { x: 0, y: 0 }, onProgress: updates });
    expect(state.prototypes[0]?.generationSteps).toBeUndefined();
    expect(state.prototypes[0]?.generationProgress).toBeUndefined();
    const send = (event: unknown) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`));
    send({ type: "progress", progress: { steps: [], sources: [] } });
    await vi.waitFor(() => expect(updates).toHaveBeenCalledWith({ steps: [], sources: [] }));
    expect(state.prototypes[0]?.generationSteps).toEqual([]);
    const activeProgress = { ...progress, steps: progress.steps.map((step) => ({ ...step, status: "active" as const })), sources: [] };
    send({ type: "progress", progress: activeProgress });
    await vi.waitFor(() => expect(updates).toHaveBeenCalledWith(activeProgress));
    expect(state.prototypes[0]?.generationSteps).toEqual(activeProgress.steps);
    expect(state.prototypes[0]?.generationLabel).toBe(activeProgress.steps[0]!.label);
    send({ type: "result", statusCode: 201, body: { ...generationMeta, generation: { progress }, drafts: [{ generationId: "generation-1", revision, placement: { elementId: "element-1", transform: { x: 0, y: 0 } } }] } });
    controller.close();
    const snapshot = await pending;
    expect(snapshot.prototypes[0]?.generationSteps).toEqual(progress.steps);
    expect(snapshot.prototypes[0]?.generationSources).toEqual(progress.sources);
    expect(state.prototypes[0]?.generationSteps).toEqual(progress.steps);
    expect(state.prototypes[0]?.generationLabel).toBe("Completed");
  });

  it("maps the entry preset to a durable generation and decodes its Draft", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({
      fetch: async (input, init) => {
        calls.push({ input, init });
        return response({ ...generationMeta, drafts: [{ generationId: "generation-1", revision, placement: { elementId: "element-1", transform: { x: 12, y: 34 }, width: 390, height: 844 } }] }, 201);
      },
      now: () => "2026-07-17T08:00:00.000Z",
    });

    const snapshot = await adapter.createWorkspace({ intent: "Mobile wellness", preset: "mobile", placeholderId: "create-1", anchor: { x: 12, y: 34 } });
    const sent = JSON.parse(String(calls[0]?.init?.body));

    expect(sent).toEqual({ idempotencyKey: "create-1", intent: "Mobile wellness", kind: "mobile", scope: "project", anchor: { x: 12, y: 34 }, artifactReferences: [] });
    expect(snapshot).toMatchObject({ boardId: "board-demo", boardRevision: 7, contextRevisionId: "context-demo" });
    expect(snapshot.prototypes[0]).toMatchObject({ id: "element-1", artifactId: "artifact-1", boardElementId: "element-1", artifactRevisionId: "revision-1", generationId: "generation-1", kind: "mobile", status: "draft", x: 12, y: 34 });
    expect(snapshot.prototypes[0]?.kind === "mobile" ? snapshot.prototypes[0].pages[0]?.nodes[0]?.kind : undefined).toBe("container");
  });

  it("sends a concrete model route and decodes durable variant lineage", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const variantRevision = {
      ...revision,
      revisionId: "revision-variant",
      document: { ...revision.document, prototypeId: "artifact-variant", name: "Model Two variant" },
      variant: {
        branchId: "prototype-variant-2",
        baseArtifactRevisionId: "revision-1",
        baseContentHash: "sha256:base",
        modelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
      },
    };
    let requestNumber = 0;
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      requestNumber += 1;
      const payload = requestNumber === 1 ? revision : variantRevision;
      return response({ ...generationMeta, drafts: [{ generationId: `generation-${requestNumber}`, revision: payload, placement: { elementId: `element-${requestNumber}`, transform: { x: 0, y: 0 }, width: 390, height: 844 } }] }, 201);
    } });
    const base = (await adapter.createWorkspace({ intent: "Base", preset: "mobile", placeholderId: "base-1", anchor: { x: 0, y: 0 } })).prototypes[0]!;
    const { prototype: variant } = await adapter.generate({
      prompt: "Independent direction",
      scope: "prototype",
      placeholderId: "variant-2",
      anchor: { x: 500, y: 0 },
      currentPrototype: base,
      selectedNodeIds: [],
      contextRevisionId: "context-demo",
      artifactReferences: [],
      createVariant: true,
      modelId: "model-2",
      variantBaseRevisionId: "revision-1",
    });

    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      modelId: "model-2",
      variantBaseRevisionId: "revision-1",
    });
    expect(variant).toMatchObject({
      id: "element-2",
      artifactId: "artifact-variant",
      artifactRevisionId: "revision-variant",
      variantBranchId: "prototype-variant-2",
      variantBaseRevisionId: "revision-1",
      variantModelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
    });
  });

  it("loads durable workspace placements and uses revision ids for Save, Keep, and discard", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      if (input.endsWith("/workspace")) return response({ ...workspaceMeta, prototypes: [{ elementId: "element-1", transform: { x: 5, y: 6 }, width: 390, height: 844, revision }] });
      return response({ ...generationMeta, draft: { ...revision, status: "kept" } });
    } });

    const snapshot = await adapter.loadWorkspace();
    const prototype = snapshot.prototypes[0];
    if (prototype === undefined) throw new Error("Expected recovered prototype");
    const saved = await adapter.saveDraft(prototype);
    await adapter.keep(prototype);
    await adapter.discard(prototype);

    expect(calls.map((call) => call.input)).toEqual([
      "/api/projects/project-demo/workspace",
      "/api/projects/project-demo/drafts/revision-1/save",
      "/api/projects/project-demo/drafts/revision-1/keep",
      "/api/projects/project-demo/drafts/revision-1/discard",
    ]);
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      document: { prototypeId: "artifact-1" },
      placement: { x: 5, y: 6, locked: false },
    });
    expect(JSON.parse(String(calls[2]?.init?.body))).toMatchObject({
      placement: { x: 5, y: 6, locked: false },
    });
    expect(saved).toMatchObject({
      prototype: { boardElementId: "element-1", artifactRevisionId: "revision-1" },
      boardId: "board-demo",
      boardRevision: 7,
      contextRevisionId: "context-demo",
    });
  });

  it("decodes one closed immutable artifact history with exact lineage", async () => {
    const calls: string[] = [];
    const createdAt = "2026-07-17T08:00:00.000Z";
    const firstDocument = structuredClone({ schemaVersion: 1, ...revision.document, createdAt, updatedAt: createdAt });
    delete (firstDocument.pages["page-1"]!.nodes.next as { navigateToPageId?: string }).navigateToPageId;
    const secondDocument = {
      ...firstDocument,
      name: "Mobile wellness refined",
      updatedAt: "2026-07-17T09:00:00.000Z",
    };
    const first = {
      ...revision,
      revisionNumber: 2,
      artifactId: "artifact-1",
      projectId: "project-demo",
      document: firstDocument,
      contentHash: "a".repeat(64),
      createdBy: "human-1",
      createdAt,
    };
    const second = {
      ...first,
      revisionId: "revision-2",
      revisionNumber: 3,
      parentRevisionId: "revision-1",
      status: "kept",
      document: secondDocument,
      contentHash: `sha256:${"b".repeat(64)}`,
      createdAt: secondDocument.updatedAt,
    };
    const historyBody = {
      schemaVersion: 1,
      artifact: {
        artifactId: "artifact-1",
        projectId: "project-demo",
        kind: "ui",
        currentRevisionId: "revision-2",
        createdBy: "human-1",
        createdAt,
      },
      revisions: [first, second],
    };
    const adapter = createHttpProductAdapter({ fetch: async (input) => {
      calls.push(input);
      return response(historyBody);
    } });

    const history = await adapter.loadArtifactHistory("artifact-1");

    expect(calls).toEqual(["/api/projects/project-demo/artifacts/artifact-1/revisions"]);
    expect(history).toMatchObject({ artifactId: "artifact-1", currentRevisionId: "revision-2", kind: "ui" });
    expect(history.revisions.map((item) => ({
      revisionId: item.revisionId,
      parentRevisionId: item.parentRevisionId,
      title: item.prototype.title,
    }))).toEqual([
      { revisionId: "revision-1", parentRevisionId: undefined, title: "Mobile wellness" },
      { revisionId: "revision-2", parentRevisionId: "revision-1", title: "Mobile wellness refined" },
    ]);

    historyBody.artifact.currentRevisionId = "revision-1";
    await expect(adapter.loadArtifactHistory("artifact-1")).rejects.toThrow("current head");
    historyBody.artifact.currentRevisionId = "revision-2";
    historyBody.revisions[1]!.document.prototypeId = "artifact-outside-scope";
    await expect(adapter.loadArtifactHistory("artifact-1")).rejects.toThrow("outside the requested scope");
  });

  it("restores a unique legacy placement and rejects a mismatched pin", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const createdAt = "2026-07-17T08:00:00.000Z";
    const firstDocument = structuredClone({ schemaVersion: 1, ...revision.document, createdAt, updatedAt: createdAt });
    delete (firstDocument.pages["page-1"]!.nodes.next as { navigateToPageId?: string }).navigateToPageId;
    const currentDocument = { ...firstDocument, name: "Mobile wellness refined", updatedAt: "2026-07-17T09:00:00.000Z" };
    const first = { ...revision, artifactId: "artifact-1", projectId: "project-demo", document: firstDocument, contentHash: "a".repeat(64), createdBy: "human-1", createdAt };
    const currentRevision = { ...first, revisionId: "revision-2", revisionNumber: 2, parentRevisionId: "revision-1", status: "kept", document: currentDocument, contentHash: "b".repeat(64), createdAt: currentDocument.updatedAt };
    const restoredRevision = { ...first, revisionId: "revision-3", revisionNumber: 3, parentRevisionId: "revision-2", restoredFromRevisionId: "revision-1", status: "kept", createdBy: "human-2", createdAt: "2026-07-17T10:00:00.000Z" };
    const restoredBody = {
      schemaVersion: 1,
      artifact: { artifactId: "artifact-1", projectId: "project-demo", kind: "ui", currentRevisionId: "revision-3", createdBy: "human-1", createdAt },
      revision: restoredRevision,
      revisions: [first, currentRevision, restoredRevision],
      boardId: "board-demo",
      board: { boardRevision: 8, contextRevisionId: "context-demo" },
      prototypes: [
        { elementId: "element-1", transform: { x: 5, y: 6 }, width: 390, height: 844, revision: restoredRevision },
      ],
      frames: [],
    };
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response(restoredBody);
    } });
    const current = {
      projectId: "project-demo",
      boardId: "board-demo",
      boardRevision: 7,
      contextRevisionId: "context-demo",
      projectName: "Existing project",
      intent: "Keep local context",
      prototypes: workspaceSnapshotFromBody({ ...restoredBody, prototypes: [{ ...restoredBody.prototypes[0], revision: currentRevision }] }, "project-demo").prototypes,
      frames: [],
      conversations: [],
    };

    const result = await adapter.restoreArtifactRevision("artifact-1", "revision-1", "revision-2", current);

    expect(calls[0]?.input).toBe("/api/projects/project-demo/artifacts/artifact-1/revisions/revision-1/restore");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ expectedCurrentRevisionId: "revision-2" });
    expect(result).toMatchObject({
      restoredRevisionId: "revision-3",
      history: { currentRevisionId: "revision-3" },
      workspace: { boardRevision: 8, projectName: "Existing project", intent: "Keep local context" },
    });
    expect(result.history.revisions[2]?.restoredFromRevisionId).toBe("revision-1");
    expect(result.workspace.prototypes.map((prototype) => prototype.artifactRevisionId)).toEqual(["revision-3"]);

    restoredBody.prototypes[0]!.revision = currentRevision as unknown as typeof restoredRevision;
    await expect(adapter.restoreArtifactRevision("artifact-1", "revision-1", "revision-2", current)).rejects.toThrow("repin every restored Canvas placement");
  });

  it("round-trips durable Frame organization and parent/bookmark placement metadata", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const organizedBody = {
      ...workspaceMeta,
      prototypes: [{ elementId: "element-1", parentId: "frame-1", bookmarked: true, transform: { x: 40, y: 72 }, width: 390, height: 844, revision }],
      frames: [{ elementId: "frame-1", name: "Launch flow", transform: { x: 80, y: 40 }, width: 470, height: 956, locked: false, collapsed: true, bookmarked: true, childElementIds: ["element-1"] }],
    };
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response(organizedBody);
    } });
    const current = {
      projectId: "project-demo",
      boardId: "board-demo",
      boardRevision: 7,
      contextRevisionId: "context-demo",
      projectName: "Existing project",
      intent: "Keep local context",
      prototypes: [],
      frames: [],
      conversations: [],
    };
    const request = {
      action: "update_frame" as const,
      idempotencyKey: "collapse-1",
      expectedBoardRevision: 7,
      clientTimestamp: "2026-07-31T08:00:00.000Z",
      frameId: "frame-1",
      fields: { collapsed: true },
    };

    const organized = await adapter.organize(request, current);

    expect(calls[0]?.input).toBe("/api/projects/project-demo/canvas-organization");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(request);
    expect(organized).toMatchObject({ projectName: "Existing project", intent: "Keep local context" });
    expect(organized.frames).toEqual([{ id: "frame-1", name: "Launch flow", x: 80, y: 40, width: 470, height: 956, locked: false, collapsed: true, bookmarked: true, childElementIds: ["element-1"] }]);
    expect(organized.prototypes[0]).toMatchObject({ boardElementId: "element-1", frameId: "frame-1", bookmarked: true, x: 40, y: 72 });
  });

  it("uses the requested kind for canvas generation instead of inheriting the selected prototype", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response({ ...generationMeta, drafts: [{ generationId: "generation-2", revision, placement: { elementId: "element-2", transform: { x: 20, y: 30 }, width: 390, height: 844 } }] }, 201);
    } });
    const selected = (await adapter.createWorkspace({ intent: "Mobile wellness", preset: "mobile", placeholderId: "create-2", anchor: { x: 0, y: 0 } })).prototypes[0];
    if (selected === undefined) throw new Error("Expected selected prototype");

    await adapter.generate({
      prompt: "Create a platform architecture diagram",
      scope: "canvas",
      placeholderId: "generation-2",
      anchor: { x: 20, y: 30 },
      currentPrototype: selected,
      selectedNodeIds: [],
      contextRevisionId: "context-demo",
      artifactReferences: [{ label: "Mobile wellness", boardElementId: "element-1", artifactRevisionId: "revision-1" }],
    });

    const sent = JSON.parse(String(calls[1]?.init?.body));
    expect(sent).toMatchObject({
      kind: "architecture",
      scope: "project",
      contextRevisionId: "context-demo",
      artifactReferences: [{ label: "Mobile wellness", boardElementId: "element-1", artifactRevisionId: "revision-1" }],
    });
  });

  it("loads and saves a closed Project Memory revision", async () => {
    const context = {
      id: "context-4",
      projectId: "project-demo",
      revisionNumber: 4,
      parentRevisionId: "context-3",
      projectGoals: ["Keep evidence visible"],
      targetAudiences: ["Product teams"],
      brandVoice: ["Direct"],
      semanticRationale: [],
      accessibilityPolicy: {
        minimumContrastRatio: 4.5,
        requireKeyboardNavigation: true,
        respectReducedMotion: true,
        minimumTargetSizePx: 44,
        requireAltText: true,
      },
      forbiddenPatterns: ["Dark patterns"],
      createdBy: "human-demo",
      createdAt: "2026-07-31T08:00:00.000Z",
    };
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response({ context });
    } });

    expect(await adapter.loadProjectContext()).toEqual(context);
    await adapter.saveProjectContext({
      expectedRevisionNumber: 4,
      expectedBoardRevision: 7,
      idempotencyKey: "memory-save-5",
      projectGoals: context.projectGoals,
      targetAudiences: context.targetAudiences,
      brandVoice: context.brandVoice,
      semanticRationale: context.semanticRationale,
      accessibilityPolicy: context.accessibilityPolicy,
      forbiddenPatterns: context.forbiddenPatterns,
    });

    expect(calls.map((call) => call.input)).toEqual([
      "/api/projects/project-demo/context",
      "/api/projects/project-demo/context",
    ]);
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      expectedRevisionNumber: 4,
      expectedBoardRevision: 7,
      idempotencyKey: "memory-save-5",
      projectGoals: ["Keep evidence visible"],
    });
  });

  it("routes the latest UML diagram intents to their durable generation kinds", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response({ ...generationMeta, drafts: [{ generationId: "generation-uml", revision, placement: { elementId: "element-uml", transform: { x: 0, y: 0 }, width: 390, height: 844 } }] }, 201);
    } });

    await adapter.createWorkspace({ intent: "Create a UML composite structure diagram", preset: "custom", customOutput: "software-diagram", placeholderId: "uml-1", anchor: { x: 0, y: 0 } });
    const sent = JSON.parse(String(calls[0]?.init?.body));

    expect(sent).toMatchObject({ kind: "composite-structure", scope: "project" });
  });

  it("round-trips UI hierarchy, typography, image metadata, and navigation through Keep", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      if (input.endsWith("/workspace")) return response({ ...workspaceMeta, prototypes: [{ elementId: "element-1", transform: { x: 5, y: 6 }, width: 390, height: 844, revision }] });
      return response({ draft: { ...revision, status: "kept" } });
    } });

    const snapshot = await adapter.loadWorkspace();
    const prototype = snapshot.prototypes[0];
    if (prototype === undefined) throw new Error("Expected recovered prototype");
    await adapter.keep(prototype);
    const sent = JSON.parse(String(calls[1]?.init?.body));
    const page = sent.document.pages["page-1"];

    expect(page.rootNodeIds).toEqual(["root"]);
    expect(page.nodes.root).toMatchObject({ childIds: ["heading", "card", "hero", "next"], layout: "free" });
    expect(page.nodes.card).toMatchObject({ parentId: "root", childIds: ["card-title"], layout: "vertical", gap: 8, padding: 16 });
    expect(page.nodes["card-title"]).toMatchObject({ parentId: "card", text: "Daily momentum", fontSize: 20 });
    expect(page.nodes.hero).toMatchObject({ parentId: "root", alt: "Wellness activity summary", assetId: "asset-hero" });
    expect(page.nodes.next).toMatchObject({ parentId: "root", navigateToPageId: "page-1" });
  });

  it("round-trips input controls without converting them to buttons", async () => {
    const inputRevision = structuredClone(revision);
    const inputNodes = inputRevision.document.pages["page-1"]!.nodes as Record<string, Record<string, unknown>>;
    inputNodes["search"] = {
      id: "search",
      type: "input",
      parentId: "root",
      x: 24,
      y: 680,
      width: 342,
      height: 48,
      placeholder: "Search projects",
    };
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      if (input.endsWith("/workspace")) return response({ ...workspaceMeta, prototypes: [{ elementId: "element-1", transform: { x: 5, y: 6 }, width: 390, height: 844, revision: inputRevision }] });
      return response({ ...generationMeta, draft: inputRevision });
    } });

    const prototype = (await adapter.loadWorkspace()).prototypes[0];
    if (prototype === undefined) throw new Error("Expected recovered prototype");
    await adapter.saveDraft(prototype);
    const sent = JSON.parse(String(calls[1]?.init?.body));

    expect(sent.document.pages["page-1"].nodes.search).toEqual({
      id: "search",
      type: "input",
      parentId: "root",
      x: 24,
      y: 680,
      width: 342,
      height: 48,
      placeholder: "Search projects",
    });
  });

  it("round-trips UML diagram type, database shape, and relationship kind through Keep", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      if (input.endsWith("/workspace")) return response({ ...workspaceMeta, prototypes: [{ elementId: "element-diagram", transform: { x: 5, y: 6 }, width: 960, height: 620, revision: diagramRevision }] });
      return response({ draft: { ...diagramRevision, status: "kept" } });
    } });

    const snapshot = await adapter.loadWorkspace();
    const prototype = snapshot.prototypes[0];
    if (prototype?.kind !== "diagram") throw new Error("Expected recovered Diagram");
    expect(prototype.diagramType).toBe("deployment");
    expect(prototype.nodes[1]?.shape).toBe("database");
    expect(prototype.edges[0]?.kind).toBe("dependency");

    await adapter.keep(prototype);
    const sent = JSON.parse(String(calls[1]?.init?.body));
    expect(sent.document).toMatchObject({ diagramType: "deployment" });
    expect(sent.document.nodes.database.type).toBe("database");
    expect(sent.document.edges.sql.kind).toBe("dependency");
  });
});

describe("desktop product adapter", () => {
  it("acknowledges durable preparation before resuming and retains the full original presentation", async () => {
    const document = generateDemoPrototype({ kind: "diagram", prototypeId: "retained-artifact", intent: "Architecture", now: "2026-11-06T00:00:00Z" });
    let accept!: () => void;
    const acknowledgement = new Promise<void>(resolve => { accept = resolve; });
    const prepare = vi.fn(async (input: Record<string, unknown>) => ({ id: input.submissionId, input, state: "prepared" }));
    const resume = vi.fn(async () => ({ status: "completed", replayed: true, result: { document, providerId: "controlled" } }));
    const generatePrototype = vi.fn();
    const onDesktopPrepared = vi.fn(() => acknowledgement);
    const adapter = createDesktopProductAdapter({ models: { retainedGeneration: { prepare, resume }, generatePrototype } } as unknown as CanvasDesktopBridge);
    const request = { prompt: "Architecture", scope: "generate-here" as const, desktopSessionId: "original-session", desktopSubmissionId: "independent-submission", desktopExpectedAccountId: null,
      placeholderId: "retained-artifact", anchor: { x: 123, y: 456 }, selectedNodeIds: [], contextRevisionId: "original-context", artifactReferences: [{ label: "Original source", boardElementId: "source", artifactRevisionId: "source-revision" }], onDesktopPrepared };
    const pending = adapter.generate(request);
    await vi.waitFor(() => expect(onDesktopPrepared).toHaveBeenCalledTimes(1));
    expect(resume).not.toHaveBeenCalled(); expect(generatePrototype).not.toHaveBeenCalled();
    expect(prepare.mock.calls[0]![0]).toMatchObject({ submissionId: request.desktopSubmissionId, expectedAccountId: null, generation: { sessionId: "original-session", prototypeId: "retained-artifact", intent: "Architecture" }, presentation: { surface: "canvas", request: { anchor: { x: 123, y: 456 }, contextRevisionId: "original-context", artifactReferences: request.artifactReferences } } });
    expect(JSON.stringify(prepare.mock.calls[0]![0])).not.toContain("onDesktopPrepared");
    accept();
    expect((await pending).prototype).toMatchObject({ generationId: "independent-submission", x: 123, y: 456 });
    expect(resume).toHaveBeenCalledWith({ sessionId: "original-session", submissionId: "independent-submission" }, expect.any(Function), expect.any(Function));
    expect(generatePrototype).not.toHaveBeenCalled();
  });

  it("does not resume when preparation or its observer fails, and never bypasses unknown receipts", async () => {
    const prepare = vi.fn(async () => ({ id: "submission" }));
    const resume = vi.fn(async () => ({ status: "unconfirmed", message: "Original result unconfirmed" }));
    const generatePrototype = vi.fn();
    const adapter = createDesktopProductAdapter({ models: { retainedGeneration: { prepare, resume }, generatePrototype } } as unknown as CanvasDesktopBridge);
    const request = { prompt: "Architecture diagram", scope: "canvas" as const, desktopSessionId: "original-session", desktopSubmissionId: "submission", placeholderId: "artifact", anchor: { x: 0, y: 0 }, selectedNodeIds: [] };
    prepare.mockRejectedValueOnce(new Error("Storage unavailable"));
    await expect(adapter.generate(request)).rejects.toThrow("Storage unavailable");
    await expect(adapter.generate({ ...request, onDesktopPrepared: () => { throw new Error("Navigation changed"); } })).rejects.toThrow("Navigation changed");
    expect(resume).not.toHaveBeenCalled();
    await expect(adapter.generate(request)).rejects.toThrow("Original result unconfirmed");
    expect(resume).toHaveBeenCalledTimes(1); expect(generatePrototype).not.toHaveBeenCalled();
  });

  it("preserves generated native resource receipts for the requested Canvas session", async () => {
    const document = emptyNativeGenerationDocument({ kind: "scene", intent: "Scene", prototypeId: "scene", now: "2026-11-04T00:00:00.000Z" });
    const resource = { kind: "canvas-resource", hash: `sha256:${"a".repeat(64)}`, mediaType: "model/gltf-binary", sizeBytes: 120 };
    const generatedResources = [{ resource, binding: { hash: resource.hash, source: { kind: "upload", uploadId: "generated-glb" } } }];
    const generatePrototype = vi.fn(async () => ({ document, providerId: "controlled", resourceSessionId: "local-session", generatedResources }));
    const adapter = createDesktopProductAdapter({ models: { generatePrototype } } as unknown as CanvasDesktopBridge);
    const result = await adapter.generate({ desktopSessionId: "local-session", prompt: "Scene", artifactKind: "scene", scope: "canvas", placeholderId: "scene", anchor: { x: 0, y: 0 }, selectedNodeIds: [] });
    expect(generatePrototype).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "local-session" }), expect.any(Function), expect.any(Function));
    expect(result).toMatchObject({ resourceSessionId: "local-session", generatedResources, prototype: { kind: "scene" } });
    expect(result.prototype).not.toHaveProperty("generatedResources");
  });

  it.each([undefined, "another-session"])("rejects generated resource receipts without the matching request session (%s)", async desktopSessionId => {
    const document = emptyNativeGenerationDocument({ kind: "scene", intent: "Scene", prototypeId: "scene", now: "2026-11-04T00:00:00.000Z" });
    const adapter = createDesktopProductAdapter({ models: { generatePrototype: async () => ({ document, providerId: "controlled", resourceSessionId: "local-session", generatedResources: [] }) } } as unknown as CanvasDesktopBridge);
    await expect(adapter.generate({ desktopSessionId, prompt: "Scene", artifactKind: "scene", scope: "canvas", placeholderId: "scene", anchor: { x: 0, y: 0 }, selectedNodeIds: [] })).rejects.toThrow("different Canvas session");
  });

  it("rejects a resource receipt bound to a different content hash", async () => {
    const document = emptyNativeGenerationDocument({ kind: "scene", intent: "Scene", prototypeId: "scene", now: "2026-11-04T00:00:00.000Z" });
    const resource = { kind: "canvas-resource", hash: `sha256:${"a".repeat(64)}`, mediaType: "model/gltf-binary", sizeBytes: 120 };
    const generatedResources = [{ resource, binding: { hash: `sha256:${"b".repeat(64)}`, source: { kind: "upload", uploadId: "generated-glb" } } }];
    const adapter = createDesktopProductAdapter({ models: { generatePrototype: async () => ({ document, providerId: "controlled", resourceSessionId: "local-session", generatedResources }) } } as unknown as CanvasDesktopBridge);
    await expect(adapter.generate({ desktopSessionId: "local-session", prompt: "Scene", artifactKind: "scene", scope: "canvas", placeholderId: "scene", anchor: { x: 0, y: 0 }, selectedNodeIds: [] })).rejects.toThrow("does not match its content");
  });

  it.each(["prototype", "page", "selection"] as const)("sends canonical %s edits with original IDs and source files through Desktop IPC", async (scope) => {
    const document = generateDemoPrototype({ kind: "web", prototypeId: "local-original", intent: "Build a dashboard", now: "2026-09-13T00:00:00Z" });
    if (document.kind !== "ui") throw new Error("UI fixture required");
    document.sourceFiles = [{ path: "src/page.tsx", content: "export const source = 'original';" }];
    const original = prototypeFromRevisionResponse({ revisionId: "development:local-original", revisionNumber: 3, status: "draft", document });
    original.x = 71; original.y = 92; original.locked = true;
    if (original.kind !== "web") throw new Error("Web fixture required");
    const pageId = original.pages[1]?.id ?? original.pages[0]!.id;
    original.activePageId = pageId;
    const nodeId = original.pages.find((page) => page.id === pageId)!.nodes[0]!.id;
    let sent: unknown;
    const bridge = { models: { generatePrototype: async (input: unknown) => { sent = input; return { document, providerId: "github-copilot" }; } } } as unknown as CanvasDesktopBridge;
    const { prototype: result } = await createDesktopProductAdapter(bridge).generate({ prompt: "Improve the selected content", scope, pageId, placeholderId: "progress-only", anchor: { x: 700, y: 900 }, currentPrototype: original, selectedNodeIds: scope === "selection" ? [nodeId] : [] });
    expect(sent).toEqual({ intent: "Improve the selected content", prototypeId: original.id, artifactKind: "web", artifactEdit: { document: prototypeDocumentForContext(original), scope, ...(scope === "prototype" ? {} : { pageId }), semanticObjectIds: scope === "selection" ? [nodeId] : [] } });
    expect(result).toMatchObject({ id: original.id, x: 71, y: 92, locked: true, version: 4, artifactRevisionId: original.artifactRevisionId, activePageId: pageId, sourceFiles: document.sourceFiles });
    expect(result.kind === "web" ? result.pages.map((page) => page.id) : []).toEqual(document.pageOrder);
  });

  it("rejects stale scoped targets before sending local data to the model", async () => {
    const document = generateDemoPrototype({ kind: "web", prototypeId: "local-original", intent: "Build a dashboard", now: "2026-09-13T00:00:00Z" });
    const original = prototypeFromRevisionResponse({ revisionId: "local-revision", revisionNumber: 1, status: "draft", document });
    const send = vi.fn();
    const bridge = { models: { generatePrototype: send } } as unknown as CanvasDesktopBridge;
    await expect(createDesktopProductAdapter(bridge).generate({ prompt: "Edit", scope: "selection", placeholderId: "pending", anchor: { x: 0, y: 0 }, currentPrototype: original, selectedNodeIds: ["missing"] })).rejects.toThrow("existing selected objects");
    expect(send).not.toHaveBeenCalled();
  });

  it("forwards IPC progress while waiting for the model and retains the accepted plan", async () => {
    const document = generateDemoPrototype({ kind: "diagram", prototypeId: "desktop-result", intent: "Architecture diagram", now: "2026-09-13T00:00:00.000Z" });
    const progress: PrototypeGenerationProgress = { steps: [{ id: "diagram", label: "Draw the requested service architecture", status: "complete" }], sources: [] };
    let finish!: (result: { document: unknown; providerId: string }) => void;
    const bridge = { models: { generatePrototype: async (_input: unknown, onProgress?: (value: PrototypeGenerationProgress) => void) => {
      onProgress?.(progress);
      return new Promise<{ document: unknown; providerId: string }>((resolve) => { finish = resolve; });
    } } } as unknown as CanvasDesktopBridge;
    const updates = vi.fn();
    const pending = createDesktopProductAdapter(bridge).generate({ prompt: "Architecture diagram", scope: "canvas", placeholderId: "desktop-result", anchor: { x: 0, y: 0 }, selectedNodeIds: [], onProgress: updates });
    await vi.waitFor(() => expect(updates).toHaveBeenCalledWith(progress));
    finish({ document, providerId: "github-copilot" });
    expect((await pending).prototype.generationSteps).toEqual(progress.steps);
  });
});

describe("development LLM product adapter", () => {
  it.each(["Use native web search and create an architecture diagram", "请联网搜索并画架构图"])("routes an explicit researched diagram before generic web terms: %s", async (prompt) => {
    let sent: unknown;
    const adapter = createLlmProductAdapter({ fetch: async (_input, init) => {
      sent = JSON.parse(String(init?.body));
      return response({ document: diagramRevision.document, providerId: "github-copilot" });
    } });
    await adapter.generate({ prompt, scope: "canvas", placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] });
    expect(sent).toMatchObject({ artifactKind: "architecture" });
  });

  it.each(["mobile", "web"] as const)("routes %s creation through the configured LLM", async (preset) => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const prototypeId = `llm-${preset}`;
    const document = generateDemoPrototype({
      kind: preset,
      prototypeId,
      intent: `${preset} product generated by the model`,
      now: "2026-07-22T08:00:00.000Z",
    });
    const adapter = createLlmProductAdapter({
      fetch: async (input, init) => {
        calls.push({ input, init });
        return response({ document, providerId: "aerial-local" });
      },
      now: () => "2026-07-22T08:00:00.000Z",
    });

    const snapshot = await adapter.createWorkspace({
      intent: `${preset} product generated by the model`,
      preset,
      placeholderId: prototypeId,
      anchor: { x: 12, y: 24 },
    });

    expect(calls[0]?.input).toBe("/api/dev/prototype-generation");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      intent: `${preset} product generated by the model`,
      prototypeId,
      artifactKind: preset,
    });
    expect(snapshot.prototypes[0]).toMatchObject({ id: prototypeId, kind: preset, x: 12, y: 24 });
  });

  it("turns validated LLM Diagram data into the editable client model", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const phases: GenerationProgressUpdate[] = [];
    const adapter = createLlmProductAdapter({
      fetch: async (input, init) => {
        calls.push({ input, init });
        return response({ document: diagramRevision.document, providerId: "aerial-local" });
      },
      now: () => "2026-07-22T08:00:00.000Z",
    });

    const snapshot = await adapter.createWorkspace({
      intent: "Show how the online ordering system is deployed",
      preset: "custom",
      customOutput: "software-diagram",
      placeholderId: "llm-diagram",
      anchor: { x: 12, y: 24 },
      onProgress: (phase) => phases.push(phase),
    });

    expect(calls[0]?.input).toBe("/api/dev/prototype-generation");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ intent: "Show how the online ordering system is deployed", prototypeId: "llm-diagram", artifactKind: "diagram" });
    const prototype = snapshot.prototypes[0];
    expect(prototype).toMatchObject({ kind: "diagram", diagramType: "deployment", x: 12, y: 24, width: 960, height: 620 });
    expect(prototype?.kind === "diagram" ? prototype.nodes[1]?.shape : undefined).toBe("database");
    expect(snapshot.conversations[1]?.text).toContain("deployment");
    expect(phases).toEqual(["structuring", "validating", "rendering"]);
  });
});


it("retains generated source files through editable prototypes and validated context documents", () => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "source-artifact", intent: "Build a web page", now: "2026-09-13T00:00:00Z" });
  document.sourceFiles = [{ path: "src/page.tsx", content: "export default function Page() { return <main>Canvas</main>; }" }];
  const prototype = prototypeFromRevisionResponse({ revisionId: "source-revision", revisionNumber: 1, status: "draft", document });
  expect(prototype.sourceFiles).toEqual(document.sourceFiles);
  expect(prototypeDocumentForContext(prototype).sourceFiles).toEqual(document.sourceFiles);
});

it("forwards desktop questions and sends their answers through the bridge", async () => {
  const document = generateDemoPrototype({ kind: "diagram", prototypeId: "question-result", intent: "Architecture diagram", now: "2026-09-13T00:00:00Z" });
  const interaction = { id: "question-1", expiresAt: "2099-01-01T00:00:00Z", kind: "question" as const, question: "Choose the architecture" };
  const answer = { kind: "answer" as const, answer: "Three tiers", wasFreeform: true };
  let finish!: () => void;
  const responses = vi.fn(async () => { finish(); });
  const bridge = { models: {
    respondToGenerationInteraction: responses,
    generatePrototype: async (_input: unknown, _onProgress: unknown, onInteraction?: (value: typeof interaction) => void) => {
      await new Promise<void>((resolve) => { finish = resolve; onInteraction?.(interaction); });
      return { document, providerId: "github-copilot" };
    },
  } } as unknown as CanvasDesktopBridge;
  const adapter = createDesktopProductAdapter(bridge);
  const received = vi.fn();
  const pending = adapter.generate({ prompt: "Architecture diagram", scope: "canvas", placeholderId: "question-result", anchor: { x: 0, y: 0 }, selectedNodeIds: [], onInteraction: received });
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith(interaction));
  await adapter.respondToGenerationInteraction!(interaction.id, answer);
  expect(responses).toHaveBeenCalledWith(interaction.id, answer);
  expect((await pending).prototype.kind).toBe("diagram");
});

it("preserves expanded width and height when an LLM edit grows a diagram", async () => {
  const current = prototypeFromRevisionResponse(diagramRevision);
  if (current.kind !== "diagram") throw new Error("expected diagram");
  current.width = 960;
  current.height = 620;
  const expandedDoc = {
    ...diagramRevision.document,
    nodes: {
      ...diagramRevision.document.nodes,
      edgeWorker: { id: "edgeWorker", type: "service" as const, label: "Edge Worker", x: 1180, y: 780, width: 220, height: 100 },
    },
    nodeOrder: [...diagramRevision.document.nodeOrder, "edgeWorker"],
  };
  const adapter = createLlmProductAdapter({
    fetch: async () => response({ document: expandedDoc, providerId: "aerial-local" }),
    now: () => "2026-07-22T09:00:00.000Z",
  });
  const edited = await adapter.generate({
    prompt: "Add an Edge Worker service node",
    scope: "prototype",
    placeholderId: "edit-diagram",
    anchor: { x: 0, y: 0 },
    currentPrototype: current,
    selectedNodeIds: [],
  });
  expect(edited.prototype.kind).toBe("diagram");
  if (edited.prototype.kind === "diagram") {
    expect(edited.prototype.width).toBeGreaterThan(current.width);
    expect(edited.prototype.height).toBeGreaterThan(current.height);
  }
});
