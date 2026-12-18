import { memo, useMemo } from "react";
import { type UiPrototype } from "./model";
import { DeviceFrame } from "./DeviceFrame";
import { prototypeDocumentForContext } from "./product-adapter";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { htmlDesignPreviewDocument } from "./html-design-pages";
import "./html-app.css";

type PreviewCacheEntry = { document?: ReturnType<typeof htmlDesignPreviewDocument>; error?: string };

const documentCache = new WeakMap<UiPrototype, PreviewCacheEntry>();
const htmlBundleCache = new WeakMap<NonNullable<UiPrototype["html"]>, Map<string, PreviewCacheEntry>>();

function cachedPreviewDocument(prototype: UiPrototype): PreviewCacheEntry {
  const directHit = documentCache.get(prototype);
  if (directHit !== undefined) return directHit;
  const htmlBundle = prototype.html;
  if (htmlBundle !== undefined) {
    const byPage = htmlBundleCache.get(htmlBundle);
    const bundleHit = byPage?.get(prototype.activePageId);
    if (bundleHit !== undefined) {
      documentCache.set(prototype, bundleHit);
      return bundleHit;
    }
  }
  let computed: PreviewCacheEntry;
  try {
    const document = prototypeDocumentForContext(prototype);
    if (document.kind !== "html") throw new Error("Expected an HTML App.");
    computed = { document: htmlDesignPreviewDocument(document, prototype.activePageId) };
  } catch (error) {
    computed = { error: error instanceof Error ? error.message : "This App cannot be rendered." };
  }
  documentCache.set(prototype, computed);
  if (htmlBundle !== undefined) {
    let byPage = htmlBundleCache.get(htmlBundle);
    if (byPage === undefined) {
      byPage = new Map<string, PreviewCacheEntry>();
      htmlBundleCache.set(htmlBundle, byPage);
    }
    byPage.set(prototype.activePageId, computed);
  }
  return computed;
}

export const HtmlAppCanvas = memo(function HtmlAppCanvas({ prototype, focused, onInteract }: { prototype: UiPrototype; focused: boolean; onInteract(): void }) {
  const firstPageWidth = prototype.pages[0]?.width ?? 390;
  const firstPageHeight = prototype.pages[0]?.height ?? 844;
  const viewport = useMemo(
    () => prototype.defaultViewport ?? { width: firstPageWidth, height: firstPageHeight },
    [prototype.defaultViewport, firstPageWidth, firstPageHeight],
  );
  const result = useMemo(() => cachedPreviewDocument(prototype), [prototype]);
  if (result.document === undefined) return <div className="html-app-canvas html-app-canvas-error" style={viewport}><p className="html-app-canvas-error-message" role="alert">{result.error}</p></div>;
  return <DeviceFrame deviceFrame={prototype.deviceFrame} viewport={viewport}><HtmlAppFrame editPrototypeId={prototype.html?.purpose === "design" ? undefined : prototype.id} className="html-app-canvas nodrag nopan nowheel" style={viewport} document={result.document} title={`${prototype.title} App`} tabIndex={focused ? 0 : -1}>
    {focused ? null : <button type="button" className="html-app-activate" aria-label={`Interact with ${prototype.title}`} onClick={onInteract}><span>Interact with App</span></button>}
  </HtmlAppFrame></DeviceFrame>;
});
