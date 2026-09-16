import { generateDemoPrototype, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { describe, expect, it } from "vitest";
import { type Prototype, type UiPrototype, type WorkspaceSnapshot } from "./model";
import { createLlmProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import { createInitialWorkspaceState, workspaceReducer, type WorkspaceState } from "./workspace-state";

const now = "2026-09-15T00:00:00.000Z";

function htmlDocument(): HtmlPrototypeDocument {
  return {
    schemaVersion: 1, kind: "html", prototypeId: "phone", name: "Reading", preset: "mobile", purpose: "prototype",
    defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html",
    files: [
      { path: "index.html", content: '<!doctype html><html><body><h1>Read</h1><a href="saved.html">Saved</a></body></html>' },
      { path: "saved.html", content: "<!doctype html><html><body><h1>Saved articles</h1></body></html>" },
    ],
    sourceFiles: [{ path: "README.md", content: "Keep the original source." }], createdAt: now, updatedAt: now,
  };
}

function prototype(kind: "ui" | "html"): UiPrototype {
  const document = kind === "html" ? htmlDocument() : generateDemoPrototype({ kind: "mobile", prototypeId: "phone", intent: "Reading", now });
  return prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "kept", document }) as UiPrototype;
}

function snapshot(prototype: Prototype): WorkspaceSnapshot {
  return { projectId: "project", boardId: "board", projectName: "Devices", intent: "Reading", prototypes: [prototype], conversations: [] };
}

function selected(state: WorkspaceState): UiPrototype {
  return state.prototypes[0] as UiPrototype;
}

describe("device frame selection", () => {
  it.each(["ui", "html"] as const)("replaces a %s frame, persists/reloads its exact model and supports undo/redo", (kind) => {
    const initial = createInitialWorkspaceState(snapshot(prototype(kind)));
    const first = workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-13" });
    const replaced = workspaceReducer(first, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-16-pro-max" });
    expect(selected(replaced)).toMatchObject({ deviceFrame: "iphone-16-pro-max", defaultViewport: { width: 440, height: 956 } });
    expect(replaced.pendingSavePrototypeIds).toEqual(["phone"]);
    expect(replaced.editSequenceByPrototype["phone"]).toBe(2);
    const document = JSON.parse(JSON.stringify(prototypeDocumentForContext(selected(replaced))));
    const loaded = prototypeFromRevisionResponse({ revisionId: "revision-2", revisionNumber: 2, status: "draft", document });
    const reloaded = createInitialWorkspaceState(snapshot(loaded));
    expect(selected(reloaded)).toMatchObject({ deviceFrame: "iphone-16-pro-max", defaultViewport: { width: 440, height: 956 } });
    const undone = workspaceReducer(replaced, { type: "undo" });
    expect(selected(undone)).toMatchObject({ deviceFrame: "iphone-13", defaultViewport: { width: 390, height: 844 } });
    expect(selected(workspaceReducer(undone, { type: "redo" }))).toEqual(selected(replaced));
    const reloadedChange = workspaceReducer(reloaded, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-se-3" });
    expect(selected(workspaceReducer(reloadedChange, { type: "undo" })).deviceFrame).toBe("iphone-16-pro-max");
    const duplicated = workspaceReducer(reloaded, { type: "duplicateSelection", idSuffix: "copy" });
    expect(duplicated.prototypes.at(-1)).toMatchObject({ id: "phone:copy", deviceFrame: "iphone-16-pro-max" });
  });

  it("retains different model identities that share a viewport without rewriting UI content", () => {
    const initial = createInitialWorkspaceState(snapshot(prototype("ui")));
    const pages = structuredClone(selected(initial).pages);
    const first = workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-12" });
    const second = workspaceReducer(first, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-13-pro" });
    expect(selected(second).deviceFrame).toBe("iphone-13-pro");
    expect(selected(second).pages).toEqual(pages);
    expect(second.past).toHaveLength(2);
    expect(workspaceReducer(second, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-13-pro" })).toBe(second);
    const smaller = workspaceReducer(second, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-se-2" });
    expect(selected(smaller).pages.map((page) => page.nodes)).toEqual(pages.map((page) => page.nodes));
    expect(selected(smaller).pages.every((page) => page.width === 375 && page.height === 667)).toBe(true);
  });

  it("preserves HTML files, purpose, active page and source sidecars while replacing/removing a frame", () => {
    const original = prototype("html");
    original.activePageId = "saved.html";
    const initial = createInitialWorkspaceState(snapshot(original));
    const framed = workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-se-3" });
    expect(selected(framed).html).toEqual(original.html);
    expect(selected(framed).sourceFiles).toEqual(original.sourceFiles);
    expect(selected(framed).activePageId).toBe("saved.html");
    const unframed = workspaceReducer(framed, { type: "setDeviceFrame", prototypeId: "phone" });
    expect(selected(unframed).deviceFrame).toBeUndefined();
    expect(selected(unframed).defaultViewport).toEqual({ width: 375, height: 667 });
    expect(selected(unframed).pages).toEqual(selected(framed).pages);
    const document = prototypeDocumentForContext(selected(unframed));
    expect(document).toMatchObject({ files: original.html!.files, purpose: "prototype", sourceFiles: original.sourceFiles });
    expect(document).not.toHaveProperty("deviceFrame");
  });

  it("clears the selected frame only when a custom HTML viewport no longer matches", () => {
    const initial = createInitialWorkspaceState(snapshot(prototype("html")));
    const framed = workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-16" });
    const same = workspaceReducer(framed, { type: "resizeHtmlViewport", prototypeId: "phone", viewport: { width: 393, height: 852 } });
    expect(selected(same).deviceFrame).toBe("iphone-16");
    const custom = workspaceReducer(same, { type: "resizeHtmlViewport", prototypeId: "phone", viewport: { width: 410, height: 852 } });
    expect(selected(custom).deviceFrame).toBeUndefined();
    expect(selected(custom).html).toEqual(selected(initial).html);
    expect(selected(workspaceReducer(custom, { type: "undo" })).deviceFrame).toBe("iphone-16");
  });

  it("ignores unknown models, locked prototypes and generation placeholders", () => {
    const initial = createInitialWorkspaceState(snapshot(prototype("html")));
    expect(workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "future-device" })).toBe(initial);
    expect(workspaceReducer(initial, { type: "setDeviceFrame", prototypeId: "missing", deviceFrame: "iphone-16" })).toBe(initial);
    for (const change of [{ locked: true }, { status: "generating" as const }, { status: "failed" as const }]) {
      const state = createInitialWorkspaceState(snapshot({ ...prototype("html"), ...change }));
      expect(workspaceReducer(state, { type: "setDeviceFrame", prototypeId: "phone", deviceFrame: "iphone-16" })).toBe(state);
    }
  });

  it("does not restore a stale frame from the previous local prototype after an AI viewport edit", async () => {
    const current = { ...prototype("html"), deviceFrame: "iphone-13" };
    const edited = { ...htmlDocument(), defaultViewport: { width: 800, height: 900 } };
    const adapter = createLlmProductAdapter({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ document: edited, providerId: "test" }) }) });
    const { prototype: generated } = await adapter.generate({ prompt: "Use a wider viewport", scope: "prototype", currentPrototype: current, placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [] });
    expect(generated).toMatchObject({ defaultViewport: { width: 800, height: 900 } });
    expect((generated as UiPrototype).deviceFrame).toBeUndefined();
  });
});
