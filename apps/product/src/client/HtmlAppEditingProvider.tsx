import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { HtmlAppEditingActionsContext, HtmlAppEditingContentContext, HtmlAppEditingContext, type HtmlAppContentState, type HtmlAppEditFrame, type HtmlAppSource } from "./html-app-editing";

/** Connect the content controls to the App already running on the canvas. */
export function HtmlAppEditingProvider({ prototypeId, children }: { prototypeId?: string; children: ReactNode }) {
  const frames = useRef(new Map<string, HtmlAppEditFrame>());
  const draftFrames = useRef(new Map<string, HtmlAppEditFrame | null>());
  const [received, setReceived] = useState<Record<string, HtmlAppContentState>>({});
  const register = useCallback((id: string, frame: HtmlAppEditFrame) => {
    frames.current.set(id, frame);
    return () => { if (frames.current.get(id) === frame) frames.current.delete(id); };
  }, []);
  const receive = useCallback((id: string, content: HtmlAppContentState) => {
    setReceived(current => JSON.stringify(current[id]) === JSON.stringify(content) ? current : { ...current, [id]: content });
  }, []);
  const send = useCallback((message: Record<string, unknown>) => {
    if (prototypeId === undefined) return;
    const frame = frames.current.get(prototypeId);
    if (message["type"] === "canvas-html-content-patch") {
      // A reloaded App has lost prior live patches; its next save must render
      // the full saved source instead of acknowledging a partially patched DOM.
      const original = draftFrames.current.get(prototypeId);
      draftFrames.current.set(prototypeId, original === undefined || original === frame ? frame ?? null : null);
    }
    frame?.send(message);
    if (message["type"] === "canvas-html-content-commit" || message["type"] === "canvas-html-content-reset") draftFrames.current.delete(prototypeId);
  }, [prototypeId]);
  const preserveSource = useCallback((source: HtmlAppSource) => {
    if (prototypeId === undefined) return;
    const frame = frames.current.get(prototypeId);
    if (frame !== undefined && draftFrames.current.get(prototypeId) === frame) frame.preserveSource(source);
  }, [prototypeId]);
  const actions = useMemo(() => ({ prototypeId, register, receive, send, preserveSource }), [prototypeId, register, receive, send, preserveSource]);
  const content = prototypeId === undefined ? undefined : received[prototypeId];
  const combined = useMemo(() => ({ ...actions, content }), [actions, content]);
  return <HtmlAppEditingActionsContext.Provider value={actions}>
    <HtmlAppEditingContentContext.Provider value={content}>
      <HtmlAppEditingContext.Provider value={combined}>{children}</HtmlAppEditingContext.Provider>
    </HtmlAppEditingContentContext.Provider>
  </HtmlAppEditingActionsContext.Provider>;
}
