import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  HtmlAppEditingActionsContext,
  HtmlAppEditingContentContext,
  HtmlAppEditingContext,
  type HtmlAppContentPatch,
  type HtmlAppContentState,
  type HtmlAppEditFrame,
  type HtmlAppSource,
} from "./html-app-editing";

type PendingDraftPatches = Map<string, Map<string, HtmlAppContentPatch>>;

function mergeDraftPatches(
  store: Map<string, PendingDraftPatches>,
  prototypeId: string,
  pagePath: string,
  changes: readonly unknown[],
): void {
  const byPage = store.get(prototypeId) ?? new Map<string, Map<string, HtmlAppContentPatch>>();
  const patches = byPage.get(pagePath) ?? new Map<string, HtmlAppContentPatch>();
  for (const raw of changes) {
    if (!raw || typeof raw !== "object") continue;
    const change = raw as Record<string, unknown>;
    if (typeof change["id"] !== "string" || !change["id"]) continue;
    const previous = patches.get(change["id"]) ?? { id: change["id"] };
    const nextStyles = change["styles"] && typeof change["styles"] === "object"
      ? { ...previous.styles, ...(change["styles"] as HtmlAppContentPatch["styles"]) }
      : previous.styles;
    patches.set(change["id"], {
      id: change["id"],
      ...(typeof change["text"] === "string" ? { text: change["text"] } : previous.text !== undefined ? { text: previous.text } : {}),
      ...(nextStyles !== undefined ? { styles: nextStyles } : {}),
    });
  }
  if (patches.size > 0) {
    byPage.set(pagePath, patches);
    store.set(prototypeId, byPage);
  }
}

function clearDraftPatches(store: Map<string, PendingDraftPatches>, prototypeId: string, pagePath: string, ids: readonly unknown[]): void {
  const byPage = store.get(prototypeId);
  const patches = byPage?.get(pagePath);
  if (!byPage || !patches) return;
  for (const id of ids) {
    if (typeof id === "string") patches.delete(id);
  }
  if (patches.size === 0) byPage.delete(pagePath);
  if (byPage.size === 0) store.delete(prototypeId);
}

/** Connect the content controls to the App already running on the canvas. */
export function HtmlAppEditingProvider({ prototypeId, children }: { prototypeId?: string; children: ReactNode }) {
  const frames = useRef(new Map<string, HtmlAppEditFrame>());
  const draftFrames = useRef(new Map<string, HtmlAppEditFrame | null>());
  const draftPatches = useRef(new Map<string, PendingDraftPatches>());
  const selectedTargets = useRef(new Map<string, string>());
  const [received, setReceived] = useState<Record<string, HtmlAppContentState>>({});

  const replayToFrame = useCallback((id: string, frame: HtmlAppEditFrame, active: boolean) => {
    frame.send({ type: "canvas-html-edit-mode", enabled: active });
    const byPage = draftPatches.current.get(id);
    if (byPage && byPage.size > 0) {
      for (const [pagePath, patches] of byPage) {
        if (patches.size > 0) {
          frame.send({ type: "canvas-html-content-patch", pagePath, changes: Array.from(patches.values()) });
        }
      }
      draftFrames.current.set(id, frame);
    }
    const selectedId = selectedTargets.current.get(id);
    if (active && selectedId) {
      frame.send({ type: "canvas-html-content-select", id: selectedId });
    }
  }, []);

  const register = useCallback((id: string, frame: HtmlAppEditFrame) => {
    frames.current.set(id, frame);
    replayToFrame(id, frame, prototypeId === id);
    return () => {
      if (frames.current.get(id) === frame) frames.current.delete(id);
    };
  }, [prototypeId, replayToFrame]);

  const reconcile = useCallback((id: string) => {
    const frame = frames.current.get(id);
    if (frame !== undefined) replayToFrame(id, frame, prototypeId === id);
  }, [prototypeId, replayToFrame]);

  const receive = useCallback((id: string, content: HtmlAppContentState) => {
    if (content.selectedId !== undefined) selectedTargets.current.set(id, content.selectedId);
    else selectedTargets.current.delete(id);
    setReceived(current => JSON.stringify(current[id]) === JSON.stringify(content) ? current : { ...current, [id]: content });
  }, []);

  const send = useCallback((message: Record<string, unknown>) => {
    if (prototypeId === undefined) return;
    const frame = frames.current.get(prototypeId);
    if (message["type"] === "canvas-html-content-select" && typeof message["id"] === "string") {
      selectedTargets.current.set(prototypeId, message["id"]);
    }
    if (message["type"] === "canvas-html-content-patch") {
      if (typeof message["pagePath"] === "string" && Array.isArray(message["changes"])) {
        mergeDraftPatches(draftPatches.current, prototypeId, message["pagePath"], message["changes"]);
      }
      // If a frame is mounted, record it as synchronized; if unmounted (e.g. panned
      // offscreen), `register`/`reconcile` will replay `draftPatches` on remount.
      draftFrames.current.set(prototypeId, frame ?? null);
    }
    frame?.send(message);
    if (message["type"] === "canvas-html-content-commit") {
      draftPatches.current.delete(prototypeId);
      draftFrames.current.delete(prototypeId);
    } else if (message["type"] === "canvas-html-content-reset") {
      if (typeof message["pagePath"] === "string" && Array.isArray(message["ids"])) {
        clearDraftPatches(draftPatches.current, prototypeId, message["pagePath"], message["ids"]);
      } else {
        draftPatches.current.delete(prototypeId);
      }
      if (!draftPatches.current.has(prototypeId)) draftFrames.current.delete(prototypeId);
    }
  }, [prototypeId]);

  const preserveSource = useCallback((source: HtmlAppSource) => {
    if (prototypeId === undefined) return;
    const frame = frames.current.get(prototypeId);
    if (frame !== undefined && draftFrames.current.get(prototypeId) === frame) frame.preserveSource(source);
  }, [prototypeId]);

  const actions = useMemo(() => ({ prototypeId, register, receive, reconcile, send, preserveSource }), [prototypeId, register, receive, reconcile, send, preserveSource]);
  const content = prototypeId === undefined ? undefined : received[prototypeId];
  const combined = useMemo(() => ({ ...actions, content }), [actions, content]);
  return <HtmlAppEditingActionsContext.Provider value={actions}>
    <HtmlAppEditingContentContext.Provider value={content}>
      <HtmlAppEditingContext.Provider value={combined}>{children}</HtmlAppEditingContext.Provider>
    </HtmlAppEditingContentContext.Provider>
  </HtmlAppEditingActionsContext.Provider>;
}
