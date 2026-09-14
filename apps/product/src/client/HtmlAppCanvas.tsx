import { useMemo } from "react";
import { prototypeSize, type UiPrototype } from "./model";
import { prototypePreviewHtml } from "./preview-html";
import "./html-app.css";

export function HtmlAppCanvas({ prototype, focused, onInteract }: { prototype: UiPrototype; focused: boolean; onInteract(): void }) {
  const result = useMemo(() => {
    try { return { html: prototypePreviewHtml(prototype) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "This App cannot be rendered." }; }
  }, [prototype]);
  return <div className="html-app-canvas nodrag nopan nowheel" style={prototypeSize(prototype)}>
    {result.error === undefined ? <iframe title={`${prototype.title} App`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" srcDoc={result.html} tabIndex={focused ? 0 : -1} /> : <p role="alert">{result.error}</p>}
    {focused ? null : <button type="button" className="html-app-activate" aria-label={`Interact with ${prototype.title}`} onClick={onInteract}><span>Interact with App</span></button>}
  </div>;
}
