import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { AlertCircle, LoaderCircle, RotateCcw } from "lucide-react";
import { subscribeFrameChannel } from "./frame-message-bus";
import { htmlAppFrameState, type HtmlAppFrameState } from "./html-app-frame-state";
import { HtmlAppEditingActionsContext, htmlAppSourceKey } from "./html-app-editing";
import "./html-app.css";

export const HtmlAppFrame = memo(function HtmlAppFrame({ document, title, className = "", style, tabIndex, children, editPrototypeId, onEscape }: {
  document: HtmlPrototypeDocument;
  title: string;
  className?: string;
  style?: CSSProperties;
  tabIndex?: number;
  children?: ReactNode;
  editPrototypeId?: string;
  /** Opt-in modal dismissal from an unconsumed Escape inside the sandbox. */
  onEscape?(): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const editing = useContext(HtmlAppEditingActionsContext);
  const [channel, setChannel] = useState(() => globalThis.crypto.randomUUID());
  const [received, setReceived] = useState<{ source: string; generation: number; state: HtmlAppFrameState }>();
  const onEscapeRef = useRef(onEscape);
  const receiveRef = useRef(editing?.receive);
  const reconcileRef = useRef(editing?.reconcile);
  useEffect(() => {
    onEscapeRef.current = onEscape;
    receiveRef.current = editing?.receive;
    reconcileRef.current = editing?.reconcile;
  }, [editing?.receive, editing?.reconcile, onEscape]);
  const forwardEscape = onEscape !== undefined;
  const prepared = useMemo(() => {
    try { return { html: renderHtmlPrototypeHtml(document, { runtimeChannel: channel, forwardEscape, ...(editPrototypeId === undefined ? {} : { liveContentEditor: true }) }) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "This App source could not be prepared." }; }
  }, [document, channel, editPrototypeId, forwardEscape]);
  // Content controls already patched the running page. Acknowledging that exact
  // saved source must not replace its iframe and reset the App's runtime state.
  const [rendered, setRendered] = useState<{ prepared: string | undefined; source: string | undefined; channel: string; generation: number; acceptedSource?: string }>({ prepared: prepared.html, source: prepared.html, channel, generation: 0 });
  let source = rendered.source;
  let generation = rendered.generation;
  if (rendered.prepared !== prepared.html || rendered.channel !== channel) {
    const preserve = rendered.channel === channel && prepared.html !== undefined && rendered.acceptedSource === htmlAppSourceKey(document);
    source = preserve ? rendered.source : prepared.html;
    if (!preserve) generation++;
    setRendered({ prepared: prepared.html, source, channel, generation });
  }
  const state: HtmlAppFrameState = prepared.error !== undefined ? { status: "error", message: prepared.error }
    : received !== undefined && received.source === source && received.generation === generation ? received.state : { status: "loading" };
  useEffect(() => {
    if (source === undefined) return;
    const unsubscribe = subscribeFrameChannel(channel, (event) => {
      const contentWindow = frame.current?.contentWindow ?? null;
      if (contentWindow === null || event.source !== contentWindow) return;
      const escapeHandler = onEscapeRef.current;
      if (escapeHandler !== undefined && event.data?.type === "canvas-html-escape") { escapeHandler(); return; }
      if (editPrototypeId !== undefined) {
        const message = event.data;
        if (message?.type === "canvas-html-content-state" && typeof message.pagePath === "string" && Array.isArray(message.ids) && message.ids.every((id: unknown) => typeof id === "string")) {
          receiveRef.current?.(editPrototypeId, {
            pagePath: message.pagePath,
            ids: message.ids,
            ...(typeof message.selectedId === "string" ? { selectedId: message.selectedId } : {}),
            ...(message.selectedElement && typeof message.selectedElement === "object" ? { selectedElement: message.selectedElement } : {}),
            ...(message.computedStyles && typeof message.computedStyles === "object" ? { computedStyles: message.computedStyles } : {}),
            ...(Array.isArray(message.elements) ? { elements: message.elements } : {}),
          });
          return;
        }
      }
      const next = htmlAppFrameState(event, contentWindow, channel);
      if (next !== undefined) {
        setReceived(current => {
          if (next.status === "ready" && editPrototypeId !== undefined && (current === undefined || current.source !== source || current.generation !== generation || current.state.status !== "ready")) {
            reconcileRef.current?.(editPrototypeId);
          }
          return { source, generation, state: next };
        });
      }
    });
    frame.current?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel }, "*");
    return unsubscribe;
  }, [source, channel, generation, editPrototypeId]);
  const register = editing?.register;
  const editEnabled = editPrototypeId !== undefined && editing?.prototypeId === editPrototypeId;
  useEffect(() => {
    if (editPrototypeId === undefined || register === undefined || source === undefined) return;
    return register(editPrototypeId, {
      send: message => frame.current?.contentWindow?.postMessage({ ...message, channel }, "*"),
      preserveSource: html => setRendered(current => ({ ...current, acceptedSource: htmlAppSourceKey(html) })),
    });
  }, [register, editPrototypeId, source, channel, generation]);
  useEffect(() => {
    if (editPrototypeId === undefined || source === undefined) return;
    frame.current?.contentWindow?.postMessage({ type: "canvas-html-edit-mode", channel, enabled: editEnabled }, "*");
  }, [editPrototypeId, editEnabled, source, channel, generation]);
  const retry = useCallback(() => setChannel(globalThis.crypto.randomUUID()), []);
  return <div className={`html-app-frame ${className}`.trim()} style={style} data-app-state={state.status} aria-busy={state.status === "loading"}>
    {source === undefined ? null : <iframe key={generation} ref={frame} title={title} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" srcDoc={source} tabIndex={state.status === "ready" ? tabIndex : -1} inert={state.status !== "ready"} aria-hidden={state.status !== "ready" || undefined}
      onLoad={() => { frame.current?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel }, "*"); if (editPrototypeId !== undefined) frame.current?.contentWindow?.postMessage({ type: "canvas-html-edit-mode", channel, enabled: editEnabled }, "*"); }}
      onError={() => setReceived({ source, generation, state: { status: "error", message: "The App preview could not load. Try reloading it." } })} />}
    {state.status === "ready" ? null : <div className={`html-app-frame-status ${state.status}`} role={state.status === "error" ? "alert" : "status"}>
      {state.status === "error" ? <AlertCircle size={22} aria-hidden="true" /> : <LoaderCircle className="html-app-frame-spinner" size={22} aria-hidden="true" />}
      <strong>{state.status === "error" ? "This App needs attention" : "Loading App…"}</strong>
      <p>{state.status === "error" ? state.message : "Preparing the page and its local resources."}</p>
      {state.status === "error" ? <p className="html-app-frame-help">Reload to try again. If this keeps happening, update the App source or ask Canvas to fix it.</p> : null}
      <button type="button" onClick={retry}><RotateCcw size={15} aria-hidden="true" />Reload App</button>
    </div>}
    {children}
  </div>;
});
