import { useEffect, useMemo, useRef, useState } from "react";
import { LayoutDashboard } from "lucide-react";
import { renderHtmlPrototypeHtml, renderUiPrototypeHtml } from "@societas/prototype-artifacts";
import { diagramToSvg } from "./diagram-export";
import { htmlDesignPages } from "./html-design-pages";
import { htmlAppFrameState } from "./html-app-frame-state";
import { prototypeDocumentForContext } from "./product-adapter";
import { prototypePreviewHtml } from "./preview-html";
import type { Prototype, Size, WorkspaceSnapshot } from "./model";

interface ThumbnailPage extends Size {
  id: string;
  html?: string;
  image?: string;
  channel?: string;
}

function previewPages(prototypes: Prototype[], channel: string): ThumbnailPage[] {
  const prototype = prototypes.find((item) => (item.status === "draft" || item.status === "kept") && (item.kind !== "blank" || item.nodes.length > 0));
  if (prototype === undefined) return [];
  if (prototype.kind === "diagram") return [{ id: prototype.id, width: prototype.width, height: prototype.height, image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagramToSvg(prototype))}` }];
  if (prototype.kind === "blank") return [{ id: prototype.id, width: prototype.width, height: prototype.height, html: prototypePreviewHtml(prototype) }];
  const document = prototypeDocumentForContext(prototype);
  const limit = prototype.kind === "mobile" ? 3 : 1;
  if (document.kind === "html") {
    const paths = document.purpose === "design" ? htmlDesignPages(document).slice(0, limit) : [document.entrypoint];
    return paths.map((path, index) => {
      const pageChannel = `${channel}:${index}`;
      return { id: path, ...document.defaultViewport, channel: pageChannel, html: renderHtmlPrototypeHtml({ ...document, entrypoint: path }, { runtimeChannel: pageChannel }) };
    });
  }
  if (document.kind !== "ui") return [];
  const firstPageId = document.pages[prototype.activePageId] === undefined ? document.pageOrder[0]! : prototype.activePageId;
  return [firstPageId, ...document.pageOrder.filter((id) => id !== firstPageId)].slice(0, limit).map((id) => {
    const page = document.pages[id]!;
    return { id, width: page.width, height: page.height, html: renderUiPrototypeHtml(document, { embedded: true, initialPageId: id }) };
  });
}

/** A read-only cover, using the same source and renderers as the open Canvas. */
export function CanvasThumbnail({ sessionId, title, prototypeCount, prototypes, loadSessionPreview }: {
  sessionId: string;
  title: string;
  prototypeCount: number;
  prototypes?: Prototype[];
  loadSessionPreview?(sessionId: string): Promise<WorkspaceSnapshot | undefined>;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [channel] = useState(() => globalThis.crypto.randomUUID());
  const [failedPages, setFailedPages] = useState<ThumbnailPage[]>();
  const [visible, setVisible] = useState(false);
  const [available, setAvailable] = useState<Size>({ width: 300, height: 164 });
  const [loaded, setLoaded] = useState<{ prototypes?: Prototype[]; failed?: boolean }>();
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setAvailable({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    resize.observe(element);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: "160px" });
    observer.observe(element);
    return () => { resize.disconnect(); observer.disconnect(); };
  }, []);
  useEffect(() => {
    if (!visible || prototypes !== undefined || prototypeCount === 0 || loadSessionPreview === undefined) return;
    let cancelled = false;
    void loadSessionPreview(sessionId).then((snapshot) => {
      if (!cancelled) setLoaded(snapshot === undefined ? { failed: true } : { prototypes: snapshot.prototypes });
    }, () => { if (!cancelled) setLoaded({ failed: true }); });
    return () => { cancelled = true; };
  }, [visible, sessionId, prototypeCount, prototypes, loadSessionPreview]);
  const content = prototypes ?? loaded?.prototypes;
  const preview = useMemo(() => {
    if (!visible || content === undefined) return { pages: [] };
    try { return { pages: previewPages(content, channel) }; }
    catch { return { pages: [], failed: true }; }
  }, [visible, content, channel]);
  const { pages } = preview;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      for (const page of pages) {
        if (page.channel !== undefined && htmlAppFrameState(event, frames.current.get(page.id)?.contentWindow ?? null, page.channel)?.status === "error") setFailedPages(pages);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [pages]);
  const gap = 36;
  const width = pages.reduce((total, page) => total + page.width, 0) + Math.max(0, pages.length - 1) * gap;
  const height = Math.max(1, ...pages.map((page) => page.height));
  const scale = Math.max(0, Math.min(1, (available.width - 28) / Math.max(1, width), (available.height - 24) / height));
  const message = loaded?.failed || preview.failed || failedPages === pages || content === undefined && loadSessionPreview === undefined && prototypeCount > 0
    ? "Preview unavailable"
    : prototypeCount === 0 || content?.length === 0 ? "Empty canvas"
      : content === undefined || !visible ? "Loading preview…" : "No preview yet";
  return <span ref={container} className="recent-card-preview" aria-hidden="true">
    {pages.length === 0 || failedPages === pages ? <span className="recent-card-preview-status"><LayoutDashboard size={24} /><span>{message}</span></span>
      : <span className="recent-card-preview-fit" inert style={{ width: width * scale, height: height * scale }}>
        <span className="recent-card-preview-pages" style={{ width, height, gap, transform: `scale(${scale})` }}>
          {pages.map((page) => <span className="recent-card-preview-page" key={page.id} style={{ width: page.width, height: page.height }}>
            {page.image === undefined
              ? <iframe ref={(frame) => { if (frame === null) frames.current.delete(page.id); else frames.current.set(page.id, frame); }} title={`${title} thumbnail · ${page.id}`} srcDoc={page.html} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} inert onError={() => setFailedPages(pages)} onLoad={() => { if (page.channel !== undefined) frames.current.get(page.id)?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel: page.channel }, "*"); }} />
              : <img src={page.image} alt="" draggable={false} onError={() => setFailedPages(pages)} />}
          </span>)}
        </span>
      </span>}
  </span>;
}
