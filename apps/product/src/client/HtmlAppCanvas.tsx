import { useMemo } from "react";
import { type UiPrototype } from "./model";
import { DeviceFrame } from "./DeviceFrame";
import { prototypeDocumentForContext } from "./product-adapter";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { htmlDesignPreviewDocument } from "./html-design-pages";
import "./html-app.css";

export function HtmlAppCanvas({ prototype, focused, onInteract }: { prototype: UiPrototype; focused: boolean; onInteract(): void }) {
  const viewport = prototype.defaultViewport ?? { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 };
  const result = useMemo(() => {
    try { const document = prototypeDocumentForContext(prototype); if (document.kind !== "html") throw new Error("Expected an HTML App."); return { document: htmlDesignPreviewDocument(document, prototype.activePageId) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "This App cannot be rendered." }; }
  }, [prototype]);
  if (result.document === undefined) return <div className="html-app-canvas" style={viewport}><p role="alert">{result.error}</p></div>;
  return <DeviceFrame deviceFrame={prototype.deviceFrame} viewport={viewport}><HtmlAppFrame editPrototypeId={prototype.html?.purpose === "design" ? undefined : prototype.id} className="html-app-canvas nodrag nopan nowheel" style={viewport} document={result.document} title={`${prototype.title} App`} tabIndex={focused ? 0 : -1}>
    {focused ? null : <button type="button" className="html-app-activate" aria-label={`Interact with ${prototype.title}`} onClick={onInteract}><span>Interact with App</span></button>}
  </HtmlAppFrame></DeviceFrame>;
}
