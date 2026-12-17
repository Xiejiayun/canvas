import { getHtmlContentTargets, renderHtmlPrototypeHtml, updateHtmlContent, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import { isHtmlPrototype } from "./model";
import { prototypePreviewHtml } from "./preview-html";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";
import { HtmlAppCanvas } from "./HtmlAppCanvas";
import { HtmlAppEditor } from "./HtmlAppEditor";
import { HtmlAppEditingProvider } from "./HtmlAppEditingProvider";
import { HtmlContentEditor } from "./HtmlContentEditor";
import { HtmlAppEditingContext, type HtmlAppEditFrame } from "./html-app-editing";
import { ArtifactHistoryDrawer, CanvasToolDock, PreviewModal } from "./WorkspaceShell";
import type { CanvasDesktopBridge } from "./desktop-runtime";
import { deterministicZip } from "../../../../packages/product-runtime/src/deterministic-zip";
import { htmlSourceZip } from "./html-source-export";

const NOW = "2026-09-14T10:00:00.000Z";
function app(preset: "web" | "mobile" = "web"): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "app-1", name: "Studio 海岸", preset,
    defaultViewport: preset === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 900 }, entrypoint: "index.html",
    files: [
      { path: "index.html", content: '<!doctype html>\r\n<html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"></head><body><main><h1>Studio 海岸</h1><img alt="Wave" src="wave.svg"><button id="reserve">Reserve</button><output id="status"></output></main><script src="app.js"></script></body></html>\r\n' },
      { path: "styles.css", content: "main { display: grid; grid-template-columns: 1fr 2fr; gap: 24px; }\r\n@media(max-width:600px){main{grid-template-columns:1fr}}\r\n" },
      { path: "app.js", content: 'document.querySelector("#reserve").onclick = () => { document.querySelector("#status").textContent = "Reserved ✓"; };\n' },
      { path: "wave.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 50 Q50 0 100 50" fill="none" stroke="blue"/></svg>' },
    ], sourceFiles: [{ path: "notes.md", content: "Design notes\r\n" }], createdAt: NOW, updatedAt: NOW };
}
function prototype(document = app()) {
  const result = prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "draft", document });
  if (!isHtmlPrototype(result)) throw new Error("Expected an HTML App");
  return result;
}
function state() { return createInitialWorkspaceState({ projectId: "project-1", projectName: "Studio", intent: "Booking", prototypes: [prototype()], conversations: [] }); }

describe("native HTML App client lifecycle", () => {
  it.each(["web", "mobile"] as const)("roundtrips every byte of the %s App and its sidecars without creating a node source", (preset) => {
    const document = app(preset);
    const client = prototype(document);
    expect(client.kind).toBe(preset);
    expect(client.pages).toHaveLength(1);
    expect(client.pages[0]?.nodes).toEqual([]);
    expect(prototypeDocumentForContext(client)).toEqual(document);
    expect(prototypePreviewHtml(client)).toBe(renderHtmlPrototypeHtml(document));
  });

  it("queues canonical source edits and viewport changes for save, with undo restoring exact files", () => {
    const initial = state();
    const html = { ...prototype().html, files: app().files.map((file) => file.path === "styles.css" ? { ...file, content: file.content + "h1{font-size:64px}\n" } : file) };
    const edited = workspaceReducer(initial, { type: "updateHtmlSource", prototypeId: "app-1", html });
    expect(edited.pendingSavePrototypeIds).toEqual(["app-1"]);
    expect(prototypeDocumentForContext(edited.prototypes[0]!)).toEqual({ ...app(), ...html });
    const resized = workspaceReducer(edited, { type: "resizeHtmlViewport", prototypeId: "app-1", viewport: { width: 390, height: 844 } });
    expect(prototypeDocumentForContext(resized.prototypes[0]!)).toEqual({ ...app(), ...html, defaultViewport: { width: 390, height: 844 } });
    const undone = workspaceReducer(workspaceReducer(resized, { type: "undo" }), { type: "undo" });
    expect(prototypeDocumentForContext(undone.prototypes[0]!)).toEqual(app());
  });

  it("retries a failed save even when the source has not changed again", () => {
    const initial = state();
    initial.pendingSavePrototypeIds = ["app-1"];
    initial.saveErrorPrototypeIds = ["app-1"];
    const retry = workspaceReducer(initial, { type: "updateHtmlSource", prototypeId: "app-1", html: prototype().html });
    expect(retry.saveErrorPrototypeIds).toEqual([]);
    expect(retry.pendingSavePrototypeIds).toEqual(["app-1"]);
  });

  it("can change one viewport dimension while preserving the legal 4096px dimension", () => {
    const initial = state();
    initial.prototypes = [prototype({ ...app(), defaultViewport: { width: 4096, height: 900 } })];
    const resized = workspaceReducer(initial, { type: "resizeHtmlViewport", prototypeId: "app-1", viewport: { width: 4096, height: 844 } });
    expect(prototypeDocumentForContext(resized.prototypes[0]!)).toMatchObject({ defaultViewport: { width: 4096, height: 844 } });
    expect(resized.pendingSavePrototypeIds).toEqual(["app-1"]);
  });

  it("exports local source ZIP bytes identical to the server archive with original paths and UTF-8 content", () => {
    const document = app();
    const expected = deterministicZip(document.files.map((file) => ({ path: file.path, bytes: Buffer.from(file.content) })));
    expect(Buffer.from(htmlSourceZip(document))).toEqual(expected.bytes);
    expect(expected.entries).toEqual(["app.js", "index.html", "styles.css", "wave.svg"]);
  });

  it("saves, keeps and reloads HTML through the durable API with exact canonical source", async () => {
    let document = app();
    let revisionNumber = 1;
    let status = "draft";
    const requests: Record<string, unknown>[] = [];
    const currentRevision = () => ({ revisionId: `revision-${revisionNumber}`, revisionNumber, status, document });
    const adapter = createHttpProductAdapter({ projectId: "project-1", now: () => NOW, fetch: async (url, init) => {
      if (init?.body !== undefined) {
        const body = JSON.parse(String(init.body)) as { document: HtmlPrototypeDocument };
        requests.push(body);
        document = body.document;
        revisionNumber++;
        if (url.endsWith("/keep")) status = "kept";
        return { ok: true, status: 200, json: async () => ({ draft: currentRevision(), boardId: "board-1", boardRevision: revisionNumber, contextRevisionId: "context-1" }) };
      }
      return { ok: true, status: 200, json: async () => ({ boardId: "board-1", board: { boardRevision: revisionNumber, contextRevisionId: "context-1" }, prototypes: [{ elementId: "element-1", transform: { x: 64, y: 96 }, revision: currentRevision() }] }) };
    } });
    const original = prototype();
    original.html.files[2]!.content += "// source edit ✓\r\n";
    original.x = 64; original.y = 96;
    const saved = await adapter.saveDraft(original);
    const kept = await adapter.keep(saved.prototype);
    const loaded = await adapter.loadWorkspace();
    expect(requests).toHaveLength(2);
    expect(requests.every((body) => body["uiExperienceVersion"] === undefined)).toBe(true);
    expect(prototypeDocumentForContext(loaded.prototypes[0]!)).toEqual(prototypeDocumentForContext(original));
    expect(kept.status).toBe("kept");
    expect(loaded.prototypes[0]).toMatchObject({ x: 64, y: 96, artifactRevisionId: "revision-3" });
  });

  it.each(["http", "desktop"] as const)("sends exact HTML to a %s model edit and preserves HTML in the response", async (transport) => {
    const input = prototype();
    const document = app();
    document.files[2]!.content += "// Updated interaction\n";
    const sent: unknown[] = [];
    const adapter = transport === "desktop" ? createDesktopProductAdapter({ models: { generatePrototype: async (request: unknown) => { sent.push(request); return { document, providerId: "test" }; } } } as unknown as CanvasDesktopBridge)
      : createLlmProductAdapter({ fetch: async (_url, init) => { sent.push(JSON.parse(String(init?.body))); return { ok: true, status: 200, json: async () => ({ document }) }; } });
    const { prototype: edited } = await adapter.generate({ prompt: "Improve the reservation interaction", scope: "prototype", placeholderId: "edit-1", anchor: { x: 0, y: 0 }, currentPrototype: input, selectedNodeIds: [] });
    expect(sent[0]).toMatchObject({ prototypeId: "app-1", artifactKind: "web", artifactEdit: { document: app(), scope: "prototype", semanticObjectIds: [] } });
    expect(prototypeDocumentForContext(edited)).toEqual(document);
  });

  it("renders an opaque-origin App on Canvas and in Preview, with visible source editing and accurate history downloads", async () => {
    const input = prototype();
    const canvas = renderToStaticMarkup(<HtmlAppCanvas prototype={input} focused onInteract={vi.fn()} />);
    expect(canvas).toContain('sandbox="allow-scripts allow-forms"');
    expect(canvas).not.toContain("allow-same-origin");
    expect(canvas).toContain("grid-template-columns");
    expect(canvas).toContain("Reserved");
    const preview = renderToStaticMarkup(<PreviewModal prototype={input} onClose={vi.fn()} />);
    expect(preview).toContain('aria-label="Preview viewport"');
    expect(preview).toContain('sandbox="allow-scripts allow-forms"');
    const editor = renderToStaticMarkup(<HtmlAppEditor prototype={input} readOnly={false} saveStatus="saved" projectId="project-1" onClose={vi.fn()} onPreview={vi.fn()} onSave={vi.fn()} onResize={vi.fn()} />);
    expect(editor).toContain('aria-label="Page content"');
    expect(editor).toContain('aria-label="Text content"');
    expect(editor).toContain('title="Editable App content"');
    expect(editor).toContain("Save changes");
    expect(editor).toContain(">Source</button>");
    expect(editor).toContain(">Settings</button>");
    const history = await createHttpProductAdapter({ projectId: "project-1", fetch: async () => ({ ok: true, status: 200, json: async () => ({ schemaVersion: 1, artifact: { artifactId: "app-1", projectId: "project-1", kind: "html", currentRevisionId: "revision-1", createdBy: "human-1", createdAt: NOW }, revisions: [{ revisionId: "revision-1", artifactId: "app-1", projectId: "project-1", revisionNumber: 1, status: "draft", document: app(), contentHash: "a".repeat(64), createdBy: "human-1", createdAt: NOW }] }) }) }).loadArtifactHistory("app-1");
    expect(prototypeDocumentForContext(history.revisions[0]!.prototype)).toEqual(app());
    const markup = renderToStaticMarkup(<ArtifactHistoryDrawer projectId="project-1" history={history} status="ready" restoreStatus="idle" onSelect={vi.fn()} onPreview={vi.fn()} onRequestRestore={vi.fn()} onCancelRestore={vi.fn()} onConfirmRestore={vi.fn()} onReload={vi.fn()} onClose={vi.fn()} />);
    expect(markup).toContain("Source ZIP");
    expect(markup).toContain("4 source files");
    expect(markup).not.toContain("export.pptx");
    expect(markup).not.toContain("React ZIP");
  });

  it("makes node insertion unavailable for HTML Apps and keeps prototype AI editing available", () => {
    const initial = state();
    const markup = renderToStaticMarkup(<CanvasToolDock state={initial} selected={initial.prototypes[0]} readOnly={false} draftActionPending={false} modifierLabel="Ctrl" dispatch={vi.fn()} onFocusPrompt={vi.fn()} onAddNode={vi.fn()} onKeep={vi.fn()} onRevert={vi.fn()} onReview={vi.fn()} />);
    expect(markup).toContain('aria-label="Add text" disabled=""');
    expect(markup).toContain('aria-label="Edit App"');
    expect(markup).toContain("<span>Edit App</span>");
    expect(markup).not.toContain('aria-label="Ask Canvas" disabled');
    expect(workspaceReducer(initial, { type: "setPromptScope", scope: "page" }).promptScope).toBe("prototype");
    expect(workspaceReducer(initial, { type: "addNode", node: { id: "node", kind: "text", label: "orphan", x: 0, y: 0, width: 100, height: 20, fill: "white", color: "black" } })).toBe(initial);
  });

  it("keeps content edits in canonical source through undo/redo without changing scripts or assets", () => {
    const initial = state();
    const html = prototype().html;
    const entry = html.files.find((file) => file.path === html.entrypoint)!;
    const heading = getHtmlContentTargets(entry.content).find((target) => target.tagName === "h1")!;
    const editedSource = updateHtmlContent(entry.content, heading.id, { text: "Edited 海岸 & <Studio>", styles: { color: "#123456", fontSize: "48px" } });
    const edited = workspaceReducer(initial, { type: "updateHtmlSource", prototypeId: "app-1", html: { ...html, files: html.files.map((file) => file.path === html.entrypoint ? { ...file, content: editedSource } : file) } });
    const document = prototypeDocumentForContext(edited.prototypes[0]!);
    expect(document.kind).toBe("html");
    if (document.kind !== "html") throw new Error("Expected HTML");
    expect(document.files.filter((file) => file.path !== html.entrypoint)).toEqual(app().files.filter((file) => file.path !== html.entrypoint));
    expect(document.files[0]!.content).toContain("Edited 海岸 &amp; &lt;Studio&gt;");
    expect(edited.pendingSavePrototypeIds).toContain("app-1");
    const undone = workspaceReducer(edited, { type: "undo" });
    expect(prototypeDocumentForContext(undone.prototypes[0]!)).toEqual(app());
    expect(prototypeDocumentForContext(workspaceReducer(undone, { type: "redo" }).prototypes[0]!)).toEqual(document);
  });

  it("makes the content editor read-only for viewers", () => {
    const editor = renderToStaticMarkup(<HtmlAppEditor prototype={prototype()} readOnly saveStatus="saved" onClose={vi.fn()} onPreview={vi.fn()} onSave={vi.fn()} onResize={vi.fn()} />);
    expect(editor).toMatch(/aria-label="Text content"[^>]*readOnly=""/u);
    expect(editor).toMatch(/aria-label="Text color"[^>]*readOnly=""/u);
    expect(editor).toMatch(/aria-label="Text alignment"[^>]*disabled=""/u);
    expect(editor).toMatch(/disabled=""[^>]*>[^]*?Save changes/u);
    expect(editor).not.toContain("allow-same-origin");
  });

  it("exposes embedded Preview toggle in inline mode and reflects computed bold on headings", () => {
    const input = prototype();
    const inlineEditor = renderToStaticMarkup(
      <HtmlAppEditingProvider prototypeId={input.id}>
        <HtmlAppEditor prototype={input} readOnly={false} saveStatus="saved" projectId="project-1" onAskCanvas={vi.fn()} onClose={vi.fn()} onPreview={vi.fn()} onSave={vi.fn()} onResize={vi.fn()} />
      </HtmlAppEditingProvider>,
    );
    expect(inlineEditor).toContain('aria-label="Show embedded preview"');
    expect(inlineEditor).toContain('aria-label="Hide editing controls"');
    expect(inlineEditor).toContain('class="html-app-header-actions"');

    const entry = input.html.files[0]!;
    const heading = getHtmlContentTargets(entry.content).find((target) => target.tagName === "h1")!;
    const liveEditor = renderToStaticMarkup(
      <HtmlAppEditingContext.Provider value={{
        prototypeId: input.id,
        register: () => () => undefined,
        receive: () => undefined,
        send: () => undefined,
        preserveSource: () => undefined,
        content: {
          pagePath: "index.html",
          ids: [heading.id],
          selectedId: heading.id,
          selectedElement: {
            id: heading.id,
            tagName: "h1",
            text: heading.text,
            style: {},
            computedStyle: { fontWeight: "700", fontSize: "32px", color: "rgb(23, 32, 51)", textAlign: "left" },
          },
          computedStyles: {
            [heading.id]: { fontWeight: "700", fontSize: "32px", color: "rgb(23, 32, 51)", textAlign: "left" },
          },
        },
      }}>
        <HtmlContentEditor prototype={input} html={input.html} inline readOnly={false} onChange={vi.fn()} />
      </HtmlAppEditingContext.Provider>,
    );
    expect(liveEditor).toMatch(/aria-label="Bold text"[^>]*checked=""/u);
    expect(liveEditor).toContain('placeholder="32"');
    expect(liveEditor).toContain("From page style (left)");
  });

  it("replays pending live content patches when an HtmlAppEditFrame remounts and registers", async () => {
    const { useContext } = await import("react");
    let captured: import("./html-app-editing").HtmlAppEditingActions | undefined;
    function Capture() {
      captured = useContext(HtmlAppEditingContext);
      return null;
    }
    renderToStaticMarkup(
      <HtmlAppEditingProvider prototypeId="app-1"><Capture /></HtmlAppEditingProvider>,
    );
    expect(captured).toBeDefined();
    const firstMessages: Record<string, unknown>[] = [];
    const firstFrame: HtmlAppEditFrame = {
      send: (msg) => firstMessages.push(msg),
      preserveSource: vi.fn(),
    };
    const unregisterFirst = captured!.register("app-1", firstFrame);
    captured!.send({ type: "canvas-html-content-select", id: "content-2-0" });
    captured!.send({
      type: "canvas-html-content-patch",
      pagePath: "index.html",
      changes: [{ id: "content-2-0", text: "Updated while mounted", styles: { color: "#123456" } }],
    });
    // Simulate React Flow unmounting the frame while panning, followed by another live edit while unmounted
    unregisterFirst();
    captured!.send({
      type: "canvas-html-content-patch",
      pagePath: "index.html",
      changes: [{ id: "content-2-0", text: "Updated while offscreen" }],
    });

    const remountMessages: Record<string, unknown>[] = [];
    const secondFramePreserve = vi.fn();
    captured!.register("app-1", {
      send: (msg) => remountMessages.push(msg),
      preserveSource: secondFramePreserve,
    });
    expect(remountMessages).toContainEqual({ type: "canvas-html-edit-mode", enabled: true });
    expect(remountMessages).toContainEqual({
      type: "canvas-html-content-patch",
      pagePath: "index.html",
      changes: [{ id: "content-2-0", text: "Updated while offscreen", styles: { color: "#123456" } }],
    });
    expect(remountMessages).toContainEqual({ type: "canvas-html-content-select", id: "content-2-0" });

    // Because patches were replayed onto the remounted frame, preserveSource marks it synchronized!
    captured!.preserveSource(prototype().html);
    expect(secondFramePreserve).toHaveBeenCalledTimes(1);
  });

  it("exposes iPhone device frame pickers only for mobile HTML Apps and hides them on web HTML Apps", () => {
    const webApp = prototype(app("web"));
    const mobileApp = prototype({ ...app("mobile"), defaultViewport: { width: 393, height: 852 }, deviceFrame: "iphone-16" });

    const webPreview = renderToStaticMarkup(<PreviewModal prototype={webApp} onClose={vi.fn()} />);
    expect(webPreview).not.toContain('aria-label="Preview device"');

    const mobilePreview = renderToStaticMarkup(<PreviewModal prototype={mobileApp} onClose={vi.fn()} />);
    expect(mobilePreview).toContain('aria-label="Preview device"');

    // Even if onDeviceFrame is passed, HtmlAppEditor Settings hides iPhone frames on web and shows them on mobile
    const webSettings = renderToStaticMarkup(
      <HtmlAppEditor prototype={webApp} initialMode="settings" readOnly={false} saveStatus="saved" onClose={vi.fn()} onPreview={vi.fn()} onSave={vi.fn()} onResize={vi.fn()} onDeviceFrame={vi.fn()} />,
    );
    expect(webSettings).not.toContain("iPhone frames");
    expect(webSettings).not.toContain('aria-label="Device frame"');

    const mobileSettings = renderToStaticMarkup(
      <HtmlAppEditor prototype={mobileApp} initialMode="settings" readOnly={false} saveStatus="saved" onClose={vi.fn()} onPreview={vi.fn()} onSave={vi.fn()} onResize={vi.fn()} onDeviceFrame={vi.fn()} />,
    );
    expect(mobileSettings).toContain("iPhone frames");
    expect(mobileSettings).toContain('aria-label="Device frame"');
  });
});
