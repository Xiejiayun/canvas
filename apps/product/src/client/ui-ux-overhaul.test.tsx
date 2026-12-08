import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";

import { ErrorBoundary } from "./ErrorBoundary";
import { DesktopAccountDialog } from "./DesktopAccountDialog";
import { ModelConnectionDialog } from "./ModelConnectionDialog";
import { subscribeFrameChannel } from "./frame-message-bus";
import { HtmlAppEditingActionsContext, HtmlAppEditingContentContext } from "./html-app-editing";
import { HtmlAppEditingProvider } from "./HtmlAppEditingProvider";
import { isNativePrototype, type NativePrototype } from "./model";
import { NativeThumbnailQueue, type NativeThumbnailStore } from "./native-thumbnail-cache";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { recoverableLazy } from "./recoverable-lazy";
import { sourceFilesZip } from "./source-files-zip";
import { sameProjectPresenceMembers } from "./use-project-presence";
import { createBufferedDraftController, createBufferedDraftRegistry } from "./buffered-draft-registry";
import { BufferedDelimitedTextarea, WorkflowBlockInspector } from "./WorkflowStudio";
import { createWorkflowBlock } from "./workflow-editor";
import {
  CanvasToolDock,
  ProjectMemoryDrawer,
} from "./WorkspaceShell";
import {
  initialMemoryRawDrafts,
  materializeMemoryDraft,
  resolveWorkspaceShortcut,
  type ProjectMemoryDraft,
  type WorkspaceShortcutContext,
} from "./workspace-shell-helpers";
import { createInitialWorkspaceState } from "./workspace-state";
import type { ProjectContextRevision } from "@societas/project-context";
import type { ProjectMemberPresence } from "./project-presence";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { ModelConnectionApi } from "./desktop-runtime";

const NOW = "2026-12-08T00:00:00.000Z";
const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);

function makeShortcutContext(overrides: Partial<WorkspaceShortcutContext> = {}): WorkspaceShortcutContext {
  return {
    view: "canvas",
    htmlEditorOpen: false,
    anyOverlayOpen: false,
    hasOpenDetails: false,
    readOnly: false,
    canComment: true,
    hasSelectedPrototype: true,
    isEditableTarget: false,
    isInteractiveControlTarget: false,
    ...overrides,
  };
}

function makeNative(revisionId: string, placementId: string): NativePrototype {
  const prototype = prototypeFromRevisionResponse({
    revisionId,
    revisionNumber: 1,
    status: "kept",
    document: {
      schemaVersion: 1,
      kind: "scene",
      prototypeId: `scene-${revisionId}`,
      name: `Scene ${revisionId}`,
      createdAt: NOW,
      updatedAt: NOW,
      content: createEmptyDocument(),
    },
  });
  if (!isNativePrototype(prototype)) throw new Error("expected native prototype");
  return { ...prototype, id: placementId };
}

describe("multiline & delimited input buffering", () => {
  it("preserves raw edits while typing and trims/deduplicates only on materialize/commit in ProjectMemoryDrawer", () => {
    const context: ProjectContextRevision = {
      id: "ctx-1",
      projectId: "proj-1",
      revisionNumber: 3,
      projectGoals: ["Goal A"],
      targetAudiences: ["Designers"],
      brandVoice: ["Clear"],
      semanticRationale: [{ id: "rat-1", topic: "Layout", rationale: "Keep focus", sourceRefs: ["doc-1"] }],
      accessibilityPolicy: {
        minimumContrastRatio: 4.5,
        minimumTargetSizePx: 44,
        requireKeyboardNavigation: true,
        respectReducedMotion: true,
        requireAltText: true,
      },
      forbiddenPatterns: ["No blinking"],
      createdAt: NOW,
      createdBy: "actor-1",
    };

    const markup = renderToStaticMarkup(
      <ProjectMemoryDrawer context={context} status="idle" onClose={() => undefined} onSave={() => undefined} onReload={() => undefined} />,
    );
    expect(markup).toContain("Project Memory");
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain("Goal A");
    expect(markup).toContain("doc-1");

    const baseDraft: ProjectMemoryDraft = {
      projectGoals: context.projectGoals,
      targetAudiences: context.targetAudiences,
      brandVoice: context.brandVoice,
      semanticRationale: context.semanticRationale,
      accessibilityPolicy: context.accessibilityPolicy,
      forbiddenPatterns: context.forbiddenPatterns,
    };
    const raw = initialMemoryRawDrafts(baseDraft);
    expect(raw.projectGoals).toBe("Goal A");
    expect(raw.rationaleSources["rat-1"]).toBe("doc-1");

    // Simulate user typing trailing newlines, extra spaces, trailing commas, and duplicates:
    const dirtyRaw = {
      ...raw,
      projectGoals: "Goal A\n  Goal B  \n\nGoal A\n",
      forbiddenPatterns: "  No blinking  \nNo auto-play \n",
      rationaleSources: { "rat-1": "doc-1,  doc-2 , , doc-1, " },
    };
    const materialized = materializeMemoryDraft(baseDraft, dirtyRaw);
    expect(materialized.projectGoals).toEqual(["Goal A", "Goal B"]);
    expect(materialized.forbiddenPatterns).toEqual(["No blinking", "No auto-play"]);
    expect(materialized.semanticRationale[0]?.sourceRefs).toEqual(["doc-1", "doc-2"]);
  });

  it("renders BufferedDelimitedTextarea with raw multiline text and narrow-viewport close button in WorkflowBlockInspector", () => {
    const html = renderToStaticMarkup(
      <BufferedDelimitedTextarea
        resetKey="table:rows"
        externalValue={"a\tb\nc\td"}
        disabled={false}
        rows={4}
        allowTabIndent
        onCommit={() => undefined}
      />,
    );
    expect(html).toContain("a\tb\nc\td");

    const tableBlock = createWorkflowBlock("table", "table-1", 0);
    const inspectorHtml = renderToStaticMarkup(
      <WorkflowBlockInspector
        block={tableBlock}
        disabled={false}
        models={[]}
        projectId="proj-1"
        imageCapability={{ enabled: false }}
        uploadingImage={false}
        researchSources={[]}
        onChange={() => undefined}
        onDelete={() => undefined}
        onExpandList={() => undefined}
        onUploadImage={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(inspectorHtml).toContain("workflow-inspector-close");
    expect(inspectorHtml).toContain('aria-label="Close inspector"');
    expect(inspectorHtml).toContain("Manual rows (tab-separated)");

    const browserBlock = createWorkflowBlock("browser", "browser-1", 1);
    const browserHtml = renderToStaticMarkup(
      <WorkflowBlockInspector
        block={browserBlock}
        disabled={false}
        models={[]}
        projectId="proj-1"
        imageCapability={{ enabled: false }}
        uploadingImage={false}
        researchSources={[]}
        onChange={() => undefined}
        onDelete={() => undefined}
        onExpandList={() => undefined}
        onUploadImage={() => undefined}
      />,
    );
    expect(browserHtml).toContain("Allowed domains");

    const researchBlock = createWorkflowBlock("deep-research", "research-1", 2);
    const researchHtml = renderToStaticMarkup(
      <WorkflowBlockInspector
        block={researchBlock}
        disabled={false}
        models={[]}
        projectId="proj-1"
        imageCapability={{ enabled: false }}
        uploadingImage={false}
        researchSources={[]}
        onChange={() => undefined}
        onDelete={() => undefined}
        onExpandList={() => undefined}
        onUploadImage={() => undefined}
      />,
    );
    expect(researchHtml).toContain("Allowed Web domains");
    expect(researchHtml).toContain("Blocked Web domains");
    expect(researchHtml).toContain("Research categories");
  });

  it("flushes buffered workflow drafts to their originating block when switching same-kind blocks and on direct Save", () => {
    const committed: Array<{ blockId: string; raw: string }> = [];
    const controller = createBufferedDraftController();
    const registry = createBufferedDraftRegistry();

    const commitBlockA = (raw: string) => committed.push({ blockId: "list-a", raw });
    const commitBlockB = (raw: string) => committed.push({ blockId: "list-b", raw });

    const unregisterA = registry.register("list-a:list-items", () => {
      controller.flush("list-a:list-items");
    });

    // User edits Block A without blurring, then switches directly to same-kind Block B.
    controller.update("list-a:list-items", "alpha\nbeta\n", commitBlockA);
    expect(controller.hasPending("list-a:list-items")).toBe(true);

    // Switching from Block A to Block B flushes Block A into Block A's commit callback, NEVER Block B's.
    controller.flush("list-a:list-items");
    unregisterA();
    expect(committed).toEqual([{ blockId: "list-a", raw: "alpha\nbeta\n" }]);
    expect(controller.hasPending("list-a:list-items")).toBe(false);

    // User edits Block B and clicks Save directly without blurring first.
    const unregisterB = registry.register("list-b:list-items", () => {
      controller.flush("list-b:list-items");
    });
    controller.update("list-b:list-items", "gamma\ndelta", commitBlockB);
    expect(controller.hasPending("list-b:list-items")).toBe(true);

    registry.flushAll();
    expect(committed).toEqual([
      { blockId: "list-a", raw: "alpha\nbeta\n" },
      { blockId: "list-b", raw: "gamma\ndelta" },
    ]);
    expect(controller.hasPending()).toBe(false);
    unregisterB();
  });
});

describe("global keyboard shortcut scoping", () => {
  const key = (keyName: string, mods: Partial<Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">> = {}) => ({
    key: keyName,
    metaKey: mods.metaKey ?? false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    shiftKey: mods.shiftKey ?? false,
  });

  it("gates canvas editing shortcuts when any modal, drawer, or preview overlay is open", () => {
    const overlayCtx = makeShortcutContext({ anyOverlayOpen: true });
    expect(resolveWorkspaceShortcut(key("Delete"), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Backspace"), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Enter"), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("v"), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("c"), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("z", { metaKey: true }), overlayCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("d", { ctrlKey: true }), overlayCtx)).toBeUndefined();

    // Escape, Cmd/Ctrl+F, and Cmd/Ctrl+K still work through overlays.
    expect(resolveWorkspaceShortcut(key("Escape"), overlayCtx)).toBe("escape");
    expect(resolveWorkspaceShortcut(key("f", { ctrlKey: true }), overlayCtx)).toBe("open-organizer");
    expect(resolveWorkspaceShortcut(key("k", { metaKey: true }), overlayCtx)).toBe("focus-prompt");
  });

  it("prioritizes closing open <details> menus on Escape before the drawer cascade", () => {
    expect(resolveWorkspaceShortcut(key("Escape"), makeShortcutContext({ hasOpenDetails: true }))).toBe("close-details");
    expect(resolveWorkspaceShortcut(key("Escape"), makeShortcutContext({ hasOpenDetails: false }))).toBe("escape");
  });

  it("ignores Enter, Delete, and Backspace when focus is on an interactive button/summary/link", () => {
    const interactiveCtx = makeShortcutContext({ isInteractiveControlTarget: true });
    expect(resolveWorkspaceShortcut(key("Enter"), interactiveCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Delete"), interactiveCtx)).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Backspace"), interactiveCtx)).toBeUndefined();
  });

  it("allows canvas shortcuts when no overlay is open and focus is on canvas", () => {
    const ctx = makeShortcutContext();
    expect(resolveWorkspaceShortcut(key("Enter"), ctx)).toBe("focus-prototype");
    expect(resolveWorkspaceShortcut(key("Delete"), ctx)).toBe("delete-selection");
    expect(resolveWorkspaceShortcut(key("Backspace"), ctx)).toBe("delete-selection");
    expect(resolveWorkspaceShortcut(key("v"), ctx)).toBe("tool-select");
    expect(resolveWorkspaceShortcut(key("c"), ctx)).toBe("place-comment");
    expect(resolveWorkspaceShortcut(key("z", { metaKey: true }), ctx)).toBe("undo");
    expect(resolveWorkspaceShortcut(key("z", { metaKey: true, shiftKey: true }), ctx)).toBe("redo");
    expect(resolveWorkspaceShortcut(key("y", { ctrlKey: true }), ctx)).toBe("redo");
    expect(resolveWorkspaceShortcut(key("d", { ctrlKey: true }), ctx)).toBe("duplicate-selection");
  });

  it("respects read-only, non-canvas views, and editable targets", () => {
    expect(resolveWorkspaceShortcut(key("Delete"), makeShortcutContext({ readOnly: true }))).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("z", { ctrlKey: true }), makeShortcutContext({ readOnly: true }))).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("c"), makeShortcutContext({ canComment: false }))).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Delete"), makeShortcutContext({ isEditableTarget: true }))).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("Escape"), makeShortcutContext({ view: "workflow" }))).toBeUndefined();
    expect(resolveWorkspaceShortcut(key("k", { metaKey: true }), makeShortcutContext({ htmlEditorOpen: true }))).toBe("focus-prompt");
    expect(resolveWorkspaceShortcut(key("Delete"), makeShortcutContext({ htmlEditorOpen: true }))).toBeUndefined();
  });
});

describe("read-only & dialog reachability", () => {
  it("keeps Ask Canvas enabled in CanvasToolDock for read-only viewers", () => {
    const state = createInitialWorkspaceState();
    const html = renderToStaticMarkup(
      <CanvasToolDock
        state={state}
        readOnly
        contentReadOnly
        draftActionPending={false}
        modifierLabel="Ctrl"
        dispatch={() => undefined}
        onAddNode={() => undefined}
        onFocusPrompt={() => undefined}
        onKeep={() => undefined}
        onRevert={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="Ask Canvas"');
    expect(html).not.toMatch(/aria-label="Ask Canvas"[^>]*disabled/u);
  });

  it("keeps Close buttons enabled while DesktopAccountDialog and ModelConnectionDialog are loading", () => {
    const accountHtml = renderToStaticMarkup(
      <DesktopAccountDialog open onClose={() => undefined} onState={() => undefined} />,
    );
    expect(accountHtml).toContain("<dialog");
    expect(accountHtml).toContain('aria-label="Close account settings"');
    expect(accountHtml).not.toMatch(/aria-label="Close account settings"[^>]*disabled/u);

    const models: ModelConnectionApi = {
      getSettings: async () => new Promise(() => undefined),
      testConnection: async () => ({ ok: true, message: "ok", models: [] }),
      saveSettings: async () => ({ protocol: "openai-responses", baseUrl: "", model: "", timeoutMs: 180_000, hasApiKey: false }),
    };
    const modelHtml = renderToStaticMarkup(
      <ModelConnectionDialog open desktop models={models} onClose={() => undefined} />,
    );
    expect(modelHtml).toContain("<dialog");
    expect(modelHtml).toContain('aria-label="Close model settings"');
    expect(modelHtml).not.toMatch(/aria-label="Close model settings"[^>]*disabled/u);
  });
});

describe("ErrorBoundary and recoverableLazy", () => {
  it("renders children normally and renders accessible retry/dismiss alert state when an error is derived", () => {
    const okMarkup = renderToStaticMarkup(
      <ErrorBoundary title="Workflow">
        <p>Healthy panel</p>
      </ErrorBoundary>,
    );
    expect(okMarkup).toContain("Healthy panel");

    const derived = ErrorBoundary.getDerivedStateFromError(new Error("boom"));
    expect(derived.error?.message).toBe("boom");

    const onDismiss = vi.fn();
    const onRetry = vi.fn();
    const boundary = new ErrorBoundary({ title: "Workflow", onDismiss, onRetry, children: <p>Recovered</p> });
    boundary.state = { error: derived.error, retryCount: 0 };
    const errorMarkup = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(errorMarkup).toContain('role="alert"');
    expect(errorMarkup).toContain("Workflow遇到渲染错误");
    expect(errorMarkup).toContain("重试");
    expect(errorMarkup).toContain("关闭");
    expect(errorMarkup).toContain("重新加载页面");
  });

  it("renders a visible loading notice before a recoverableLazy chunk resolves", () => {
    const LazyPanel = recoverableLazy(
      () => new Promise<{ default: () => null }>(() => undefined),
      { title: "Workflow Studio", onDismiss: () => undefined },
    );
    const markup = renderToStaticMarkup(<LazyPanel />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain("正在加载Workflow Studio…");
  });
});

describe("performance, memory, and messaging primitives", () => {
  it("exports lightweight ZIP bytes from source-files-zip without importing prototype-artifacts runtime", () => {
    const bytes = sourceFilesZip([{ path: "index.html", content: "<h1>Hi</h1>" }]);
    // ZIP local file header signature PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
  });

  it("evicts least-recently-used thumbnails and revokes blob URLs in NativeThumbnailQueue", async () => {
    const blobs = new Map<string, Blob>();
    const store: NativeThumbnailStore = {
      read: vi.fn(async (key) => blobs.get(key)),
      write: vi.fn(async (key, blob) => { blobs.set(key, blob); }),
      dispose: vi.fn(),
    };
    const port: NativeArtifactPort = { read: vi.fn(), stage: vi.fn(), mutate: vi.fn() };
    let urlCounter = 0;
    const createUrl = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:thumb-${++urlCounter}`);
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const queue = new NativeThumbnailQueue(
      { actorId: "actor-1", projectId: "proj-1" },
      port,
      store,
      async () => SAMPLE_PNG,
      { maxStates: 2, ownsStore: false },
    );

    try {
      const n1 = makeNative("r1", "p1");
      const n2 = makeNative("r2", "p2");
      const n3 = makeNative("r3", "p3");
      queue.request(n1);
      await vi.waitFor(() => expect(queue.get(queue.key(n1)!).status).toBe("ready"));
      queue.request(n2);
      await vi.waitFor(() => expect(queue.get(queue.key(n2)!).status).toBe("ready"));
      queue.request(n3);
      await vi.waitFor(() => expect(queue.get(queue.key(n3)!).status).toBe("ready"));

      // First entry was evicted when capacity (2) was exceeded and its object URL revoked.
      expect(queue.get(queue.key(n1)!).status).toBe("idle");
      expect(revokeUrl).toHaveBeenCalledWith("blob:thumb-1");
      expect(createUrl).toHaveBeenCalledTimes(3);
    } finally {
      queue.dispose();
      // Shared store must NOT be disposed when ownsStore is false.
      expect(store.dispose).not.toHaveBeenCalled();
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });

  it("compares project presence member lists structurally to avoid unnecessary React node rebuilds", () => {
    const member = (overrides: Partial<ProjectMemberPresence> = {}): ProjectMemberPresence => ({
      actorId: "actor-1",
      displayName: "Ada",
      role: "editor",
      activity: "active",
      selection: { prototypeId: "proto-1", nodeIds: ["n1", "n2"] },
      viewport: { x: 10, y: 20, zoom: 1 },
      cursor: { x: 100, y: 200 },
      updatedAt: NOW,
      sessionCount: 1,
      ...overrides,
    });
    expect(sameProjectPresenceMembers([member()], [member()])).toBe(true);
    expect(sameProjectPresenceMembers([member()], [member({ updatedAt: "2026-12-08T00:01:00.000Z" })])).toBe(true);
    expect(sameProjectPresenceMembers([member()], [member({ cursor: { x: 101, y: 200 } })])).toBe(false);
    expect(sameProjectPresenceMembers([member()], [member({ selection: { prototypeId: "proto-1", nodeIds: ["n1"] } })])).toBe(false);
    expect(sameProjectPresenceMembers([member()], [member({ activity: "idle" })])).toBe(false);
    expect(sameProjectPresenceMembers([member()], [])).toBe(false);
  });

  it("routes window messages by channel in subscribeFrameChannel and cleans up window listener", () => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const addEventListener = vi.fn((type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.add(fn);
    });
    const removeEventListener = vi.fn((type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.delete(fn);
    });
    vi.stubGlobal("window", { addEventListener, removeEventListener });

    try {
      const a = vi.fn();
      const b = vi.fn();
      const unsubA = subscribeFrameChannel("chan-a", a);
      const unsubB = subscribeFrameChannel("chan-b", b);
      expect(addEventListener).toHaveBeenCalledTimes(1);

      const dispatch = (data: unknown) => {
        for (const fn of listeners) fn({ data } as MessageEvent);
      };
      dispatch({ channel: "chan-a", value: 1 });
      dispatch({ channel: "chan-b", value: 2 });
      dispatch({ channel: "chan-c", value: 3 });
      dispatch(null);

      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);

      unsubA();
      expect(removeEventListener).not.toHaveBeenCalled();
      unsubB();
      expect(removeEventListener).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("splits HtmlAppEditingProvider into separate actions and content contexts", () => {
    let seenActions: unknown;
    let seenContent: unknown;
    const html = renderToStaticMarkup(
      <HtmlAppEditingProvider prototypeId="proto-1">
        <HtmlAppEditingActionsContext.Consumer>
          {(actions) => {
            seenActions = actions;
            return <HtmlAppEditingContentContext.Consumer>
              {(content) => {
                seenContent = content;
                return <span>{actions?.prototypeId ?? "none"}</span>;
              }}
            </HtmlAppEditingContentContext.Consumer>;
          }}
        </HtmlAppEditingActionsContext.Consumer>
      </HtmlAppEditingProvider>,
    );
    expect(html).toContain("proto-1");
    expect(seenActions).toBeDefined();
    expect(seenContent).toBeUndefined();
  });
});
