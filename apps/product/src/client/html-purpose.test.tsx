import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import type { CanvasDesktopBridge } from "./desktop-runtime";
import { htmlDesignPages, htmlDesignPagePath, htmlDesignPreviewDocument } from "./html-design-pages";
import { HtmlDesignPagePicker } from "./HtmlDesignPagePicker";
import { HtmlAppCanvas } from "./HtmlAppCanvas";
import { HtmlContentEditor } from "./HtmlContentEditor";
import { GenerationOutputControl, GenerationPurposeControl } from "./GenerationPurposeControl";
import { generationOutputSelection } from "./generation-output";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

const document: HtmlPrototypeDocument = { schemaVersion: 1, kind: "html", prototypeId: "design", name: "Page designs", preset: "web", purpose: "design", entrypoint: "index.html", defaultViewport: { width: 1280, height: 800 }, createdAt: "2026-09-14", updatedAt: "2026-09-14",
  files: [{ path: "index.html", content: '<!doctype html><html><body><h1>Home design</h1></body></html>' }, { path: "details.html", content: '<!doctype html><html><body><h1>Details design</h1></body></html>' }, { path: "app.css", content: "body{color:#333}" }] };
const revision = { revisionId: "revision-design", revisionNumber: 1, status: "draft", document };
const generation = { boardId: "board", boardRevision: 1, contextRevisionId: "context", drafts: [{ generationId: "generation", revision, placement: { elementId: "element", transform: { x: 0, y: 0 } } }] };
const response = (body: unknown) => ({ ok: true, status: 200, json: async () => structuredClone(body) });

it("keeps the optional purpose through local, Desktop and durable generation, projection, save and reload", async () => {
  for (const purpose of [undefined, "design", "prototype"] as const) {
    const seen: Record<string, unknown>[] = [];
    const local = createLlmProductAdapter({ fetch: async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return response({ document, providerId: "test" }); } });
    const desktop = createDesktopProductAdapter({ models: { generatePrototype: async (input: unknown) => { seen.push(input as Record<string, unknown>); return { document, providerId: "test" }; } } } as CanvasDesktopBridge);
    const durable = createHttpProductAdapter({ fetch: async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return response(generation); } });
    const request = { prompt: "Create these pages", artifactKind: "web" as const, scope: "canvas" as const, placeholderId: "design", anchor: { x: 0, y: 0 }, selectedNodeIds: [], ...(purpose === undefined ? {} : { purpose }) };
    for (const adapter of [local, desktop, durable]) {
      const { prototype } = await adapter.generate(request);
      expect(prototypeDocumentForContext(prototype)).toMatchObject({ purpose: "design", entrypoint: "index.html", files: document.files });
      await adapter.createWorkspace({ intent: request.prompt, preset: "web", placeholderId: "design", anchor: request.anchor, ...(purpose === undefined ? {} : { purpose }) });
    }
    expect(seen).toHaveLength(6);
    for (const body of seen) if (purpose === undefined) expect(body).not.toHaveProperty("purpose"); else expect(body.purpose).toBe(purpose);
  }
  const prototype = prototypeFromRevisionResponse(revision);
  let saved: unknown;
  const durable = createHttpProductAdapter({ fetch: async (_url, init) => { saved = JSON.parse(String(init?.body)).document; return response({ ...generation, draft: { ...revision, document: saved } }); } });
  const reloaded = (await durable.saveDraft(prototype)).prototype;
  expect(saved).toMatchObject({ purpose: "design", entrypoint: "index.html", files: document.files });
  expect(prototypeDocumentForContext(reloaded)).toEqual(saved);
  const legacy = { ...document };
  delete legacy.purpose;
  expect(prototypeDocumentForContext(prototypeFromRevisionResponse({ ...revision, document: legacy }))).not.toHaveProperty("purpose");
});

it("selects canonical Design pages without changing saved source, viewport geometry, or dirty state", () => {
  const before = structuredClone(document);
  expect(htmlDesignPages(document)).toEqual(["index.html", "details.html"]);
  expect(htmlDesignPagePath(document, "app.css")).toBe("index.html");
  expect(htmlDesignPreviewDocument(document, "details.html")).toMatchObject({ entrypoint: "details.html", files: document.files });
  expect(htmlDesignPreviewDocument({ ...document, purpose: "prototype" }, "details.html").entrypoint).toBe("index.html");
  const prototype = prototypeFromRevisionResponse(revision);
  const state = createInitialWorkspaceState({ projectId: "project", projectName: "Design", intent: "Design", prototypes: [prototype], conversations: [] });
  const selected = workspaceReducer(state, { type: "setActivePage", prototypeId: prototype.id, pageId: "details.html" });
  expect(selected.pendingSavePrototypeIds).toEqual(state.pendingSavePrototypeIds);
  expect(selected.prototypes[0]?.kind).toBe("web");
  const current = selected.prototypes[0];
  if (current?.kind !== "web" || current.html === undefined) throw new Error("Expected HTML projection");
  expect(prototypeDocumentForContext(current)).toEqual(document);
  const canvas = renderToStaticMarkup(<HtmlAppCanvas prototype={current} focused onInteract={() => undefined} />);
  expect(canvas).toContain("width:1280px;height:800px");
  const editor = renderToStaticMarkup(<HtmlContentEditor prototype={current} html={current.html} readOnly={false} onChange={() => undefined} />);
  expect(editor).toContain('<option value="details.html" selected="">');
  expect(renderToStaticMarkup(<HtmlDesignPagePicker html={document} selected="details.html" onChange={() => undefined} />)).toContain('aria-label="Design page"');
  expect(renderToStaticMarkup(<HtmlDesignPagePicker html={{ ...document, purpose: undefined }} onChange={() => undefined} />)).toBe("");
  expect(document).toEqual(before);
});

it("offers Auto, Design and Prototype with a clear Auto preservation explanation", () => {
  expect(renderToStaticMarkup(<GenerationPurposeControl value="auto" onChange={() => undefined} />)).toContain("New Apps default to interactive prototypes");
  expect(renderToStaticMarkup(<GenerationPurposeControl value="auto" locale="zh" onChange={() => undefined} />)).toContain("新 App 默认生成交互原型");
  const markup = renderToStaticMarkup(<GenerationPurposeControl value="auto" savedPurpose="design" onChange={() => undefined} />);
  expect(markup).toContain('value="auto" selected=""');
  expect(markup).toContain('value="design"');
  expect(markup).toContain('value="prototype"');
  expect(markup).toContain("Keep this App as Design");
  expect(renderToStaticMarkup(<GenerationPurposeControl value="auto" savedPurpose="design" locale="zh" onChange={() => undefined} />)).toContain("保持当前视觉设计稿");
});

it("offers native output choices and honors explicit selection ahead of automatic routing", () => {
  const markup = renderToStaticMarkup(<GenerationOutputControl value="scene" locale="zh" onChange={() => undefined} />);
  expect(markup).toContain('aria-label="Output type"');
  expect(markup).toContain('value="scene" selected=""');
  expect(markup).toContain("3D 场景（Scene）");
  expect(markup).toContain("海报（Poster）");
  expect(markup).toContain("网页 / App 设计稿");
  expect(generationOutputSelection("scene", "web")).toEqual({ kind: "scene" });
  expect(generationOutputSelection("poster", "scene")).toEqual({ kind: "poster" });
  expect(generationOutputSelection("auto", "scene")).toEqual({ kind: "scene" });
  expect(generationOutputSelection("auto", "poster")).toEqual({ kind: "poster" });
  expect(generationOutputSelection("design", "scene")).toEqual({ kind: "web", purpose: "design" });
  expect(generationOutputSelection("prototype", "mobile")).toEqual({ kind: "mobile", purpose: "prototype" });
});
