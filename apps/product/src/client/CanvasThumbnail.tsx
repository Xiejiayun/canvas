import { useEffect, useMemo, useRef, useState } from "react";
import { ImageOff, LayoutDashboard, LoaderCircle, PenLine } from "lucide-react";
import { renderHtmlPrototypeHtml, renderUiPrototypeHtml } from "@societas/prototype-artifacts";
import { diagramToSvg } from "./diagram-export";
import { htmlDesignPages } from "./html-design-pages";
import { htmlAppFrameState } from "./html-app-frame-state";
import { prototypeDocumentForContext } from "./product-adapter";
import { prototypePreviewHtml } from "./preview-html";
import { isNativePrototype, type Prototype, type Size, type WorkspaceSnapshot } from "./model";
import type { HomeNativeThumbnailResolver, HomePreviewIdentity } from "./native-home-preview";
import { NativeCanvasThumbnail, type NativePreviewRetryListener } from "./NativeCanvasThumbnail";
import "./canvas-thumbnail.css";

interface ThumbnailPage extends Size {
  id: string;
  kind: Prototype["kind"];
  html?: string;
  image?: string;
  channel?: string;
}

function previewPages(prototype: Prototype | undefined, channel: string): ThumbnailPage[] {
  if (prototype === undefined) return [];
  if (prototype.kind === "diagram") return [{ id: prototype.id, kind: prototype.kind, width: prototype.width, height: prototype.height, image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagramToSvg(prototype))}` }];
  if (prototype.kind === "blank") return [{ id: prototype.id, kind: prototype.kind, width: prototype.width, height: prototype.height, html: prototypePreviewHtml(prototype) }];
  if (prototype.kind !== "mobile" && prototype.kind !== "web") return [];
  const document = prototypeDocumentForContext(prototype);
  const limit = prototype.kind === "mobile" ? 3 : 1;
  if (document.kind === "html") {
    const paths = document.purpose === "design" ? htmlDesignPages(document).slice(0, limit) : [document.entrypoint];
    return paths.map((path, index) => {
      const pageChannel = `${channel}:${prototype.kind}:${index}`;
      return { id: path, kind: prototype.kind, ...document.defaultViewport, channel: pageChannel, html: renderHtmlPrototypeHtml({ ...document, entrypoint: path }, { runtimeChannel: pageChannel }) };
    });
  }
  if (document.kind !== "ui") return [];
  const firstPageId = document.pages[prototype.activePageId] === undefined ? document.pageOrder[0]! : prototype.activePageId;
  return [firstPageId, ...document.pageOrder.filter((id) => id !== firstPageId)].slice(0, limit).map((id) => {
    const page = document.pages[id]!;
    return { id, kind: prototype.kind, width: page.width, height: page.height, html: renderUiPrototypeHtml(document, { embedded: true, initialPageId: id }) };
  });
}

/** A read-only cover, using the same source and renderers as the open Canvas. */
export function CanvasThumbnail({ sessionId, title, prototypeCount, prototypeKind, prototypes, workspaceIdentity, nativeThumbnailSource, onNativePreviewRetry, loadSessionPreview, locale = "en", activityLabel }: {
  sessionId: string;
  title: string;
  prototypeCount: number;
  prototypeKind?: Prototype["kind"];
  prototypes?: Prototype[];
  workspaceIdentity?: HomePreviewIdentity;
  nativeThumbnailSource?: HomeNativeThumbnailResolver;
  onNativePreviewRetry?: NativePreviewRetryListener;
  locale?: "en" | "zh";
  activityLabel?: string;
  loadSessionPreview?(sessionId: string): Promise<WorkspaceSnapshot | undefined>;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [channel] = useState(() => globalThis.crypto.randomUUID());
  const [failedPages, setFailedPages] = useState<ThumbnailPage[]>();
  const [visible, setVisible] = useState(false);
  const [available, setAvailable] = useState<Size>({ width: 300, height: 212 });
  const [loaded, setLoaded] = useState<{ snapshot?: WorkspaceSnapshot; failed?: boolean }>();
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
      if (!cancelled) setLoaded(snapshot === undefined ? { failed: true } : { snapshot });
    }, () => { if (!cancelled) setLoaded({ failed: true }); });
    return () => { cancelled = true; };
  }, [visible, sessionId, prototypeCount, prototypes, loadSessionPreview]);
  const content = prototypes ?? loaded?.snapshot?.prototypes;
  const identity = prototypes === undefined ? loaded?.snapshot : workspaceIdentity;
  const selected = content?.find(item => (prototypeKind === undefined || item.kind === prototypeKind) && (item.status === "draft" || item.status === "kept") && (item.kind !== "blank" || item.nodes.length > 0));
  const nativeSource = useMemo(() => !visible || !isNativePrototype(selected) || selected.artifactRevisionId === undefined || identity === undefined
    ? undefined : nativeThumbnailSource?.(sessionId, identity), [visible, selected, identity, nativeThumbnailSource, sessionId]);
  const preview = useMemo(() => {
    if (!visible || content === undefined) return { pages: [] };
    try { return { pages: previewPages(selected, channel) }; }
    catch { return { pages: [], failed: true }; }
  }, [visible, content, channel, selected]);
  const { pages } = preview;
  const nativeKind = isNativePrototype(selected) ? selected.kind : undefined;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      for (const page of pages) {
        if (page.channel !== undefined && htmlAppFrameState(event, frames.current.get(page.id)?.contentWindow ?? null, page.channel)?.status === "error") setFailedPages(pages);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [pages]);
  const mobile = pages[0]?.kind === "mobile";
  const stackOffset = mobile ? 52 : 0;
  const width = Math.max(1, ...pages.map((page, index) => page.width + index * stackOffset));
  const height = Math.max(1, ...pages.map((page, index) => page.height + index * stackOffset / 2));
  // Mobile covers show a recognizable first screen. The lower content is intentionally
  // cropped; additional real pages sit behind it without shrinking the main page.
  const scale = Math.max(0, mobile
    ? Math.min(1, 188 / Math.max(1, pages[0]!.width), (available.width - 52) / width)
    : Math.min(1, (available.width - 28) / width, (available.height - 24) / height));
  const status = loaded?.failed || preview.failed || failedPages === pages || content === undefined && loadSessionPreview === undefined && prototypeCount > 0
    ? "unavailable"
    : activityLabel !== undefined ? "activity"
      : prototypeCount === 0 ? "empty"
      : nativeKind !== undefined ? "native"
      : content === undefined || !visible ? "loading" : "pending";
  const messages = locale === "zh"
    ? { unavailable: "预览暂不可用", empty: "尚未生成 · 继续创作", loading: "正在加载预览…", pending: "预览准备中", activity: `${activityLabel} · 打开查看`, native: `${nativeKind === "poster" ? "海报" : "3D 场景"} · 打开查看` }
    : { unavailable: "Preview unavailable", empty: "Empty canvas", loading: "Loading preview…", pending: "No preview yet", activity: `${activityLabel} · Open to review`, native: `${nativeKind === "poster" ? "Poster" : "3D scene"} · Open to view` };
  const StatusIcon = status === "unavailable" ? ImageOff : status === "loading" ? LoaderCircle : status === "empty" ? PenLine : LayoutDashboard;
  return <span ref={container} className={`recent-card-preview recent-card-preview-${nativeKind ?? pages[0]?.kind ?? "empty"}`} aria-hidden="true">
    {nativeSource !== undefined && isNativePrototype(selected) ? <NativeCanvasThumbnail key={selected.artifactRevisionId} sessionId={sessionId} prototype={selected} source={nativeSource} locale={locale} onRetryAvailable={onNativePreviewRetry} />
      : pages.length === 0 || failedPages === pages ? <span className={`recent-card-preview-status recent-card-preview-status-${status}`}><StatusIcon size={24} /><span>{messages[status]}</span></span>
      : <span className="recent-card-preview-fit" inert style={{ width: width * scale, height: height * scale }}>
        <span className="recent-card-preview-pages" style={{ width, height, transform: `scale(${scale})` }}>
          {pages.map((page, index) => <span className="recent-card-preview-page" key={page.id} style={{ width: page.width, height: page.height, left: index * stackOffset, top: index * stackOffset / 2, zIndex: pages.length - index }}>
            {page.image === undefined
              ? <iframe ref={(frame) => { if (frame === null) frames.current.delete(page.id); else frames.current.set(page.id, frame); }} title={`${title} thumbnail · ${page.id}`} srcDoc={page.html} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} inert onError={() => setFailedPages(pages)} onLoad={() => { if (page.channel !== undefined) frames.current.get(page.id)?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel: page.channel }, "*"); }} />
              : <img src={page.image} alt="" draggable={false} onError={() => setFailedPages(pages)} />}
          </span>)}
        </span>
      </span>}
  </span>;
}
