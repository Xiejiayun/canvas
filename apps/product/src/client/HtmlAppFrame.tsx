import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { AlertCircle, LoaderCircle, RotateCcw } from "lucide-react";
import { htmlAppFrameState, type HtmlAppFrameState } from "./html-app-frame-state";
import "./html-app.css";

export function HtmlAppFrame({ document, title, className = "", style, tabIndex, children }: {
  document: HtmlPrototypeDocument;
  title: string;
  className?: string;
  style?: CSSProperties;
  tabIndex?: number;
  children?: ReactNode;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [channel, setChannel] = useState(() => globalThis.crypto.randomUUID());
  const [received, setReceived] = useState<{ source: string; state: HtmlAppFrameState }>();
  const prepared = useMemo(() => {
    try { return { html: renderHtmlPrototypeHtml(document, { runtimeChannel: channel }) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "This App source could not be prepared." }; }
  }, [document, channel]);
  const source = prepared.html;
  const state: HtmlAppFrameState = prepared.error !== undefined ? { status: "error", message: prepared.error }
    : received !== undefined && received.source === source ? received.state : { status: "loading" };
  useEffect(() => {
    if (source === undefined) return;
    const receive = (event: MessageEvent) => {
      const next = htmlAppFrameState(event, frame.current?.contentWindow ?? null, channel);
      if (next !== undefined) setReceived({ source, state: next });
    };
    window.addEventListener("message", receive);
    frame.current?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel }, "*");
    return () => window.removeEventListener("message", receive);
  }, [source, channel]);
  const retry = () => setChannel(globalThis.crypto.randomUUID());
  return <div className={`html-app-frame ${className}`.trim()} style={style} data-app-state={state.status} aria-busy={state.status === "loading"}>
    {source === undefined ? null : <iframe key={source} ref={frame} title={title} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" srcDoc={source} tabIndex={state.status === "ready" ? tabIndex : -1} inert={state.status !== "ready"} aria-hidden={state.status !== "ready" || undefined}
      onLoad={() => frame.current?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel }, "*")}
      onError={() => setReceived({ source, state: { status: "error", message: "The App preview could not load. Try reloading it." } })} />}
    {state.status === "ready" ? null : <div className={`html-app-frame-status ${state.status}`} role={state.status === "error" ? "alert" : "status"}>
      {state.status === "error" ? <AlertCircle size={22} aria-hidden="true" /> : <LoaderCircle className="html-app-frame-spinner" size={22} aria-hidden="true" />}
      <strong>{state.status === "error" ? "This App needs attention" : "Loading App…"}</strong>
      <p>{state.status === "error" ? state.message : "Preparing the page and its local resources."}</p>
      {state.status === "error" ? <p className="html-app-frame-help">Reload to try again. If this keeps happening, update the App source or ask Canvas to fix it.</p> : null}
      <button type="button" onClick={retry}><RotateCcw size={15} aria-hidden="true" />Reload App</button>
    </div>}
    {children}
  </div>;
}
