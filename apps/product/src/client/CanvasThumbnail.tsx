import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ImageOff, LayoutDashboard, LoaderCircle, PenLine } from "lucide-react";
import { diagramToSvg } from "./diagram-export";
import { subscribeFrameChannel } from "./frame-message-bus";
import { htmlDesignPages } from "./html-design-pages";
import { htmlAppFrameState } from "./html-app-frame-state";
import { prototypeDocumentForContext } from "./product-adapter";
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

interface ThumbnailRenderers {
  renderHtmlPrototypeHtml: typeof import("@societas/prototype-artifacts").renderHtmlPrototypeHtml;
  renderUiPrototypeHtml: typeof import("@societas/prototype-artifacts").renderUiPrototypeHtml;
  prototypePreviewHtml: typeof import("./preview-html").prototypePreviewHtml;
}

let cachedRenderers: ThumbnailRenderers | undefined;
let renderersPromise: Promise<ThumbnailRenderers> | undefined;

function loadThumbnailRenderers(): Promise<ThumbnailRenderers> {
  if (cachedRenderers !== undefined) return Promise.resolve(cachedRenderers);
  if (renderersPromise === undefined) {
    renderersPromise = Promise.all([
      import("@societas/prototype-artifacts"),
      import("./preview-html"),
    ]).then(([artifacts, preview]) => {
      cachedRenderers = {
        renderHtmlPrototypeHtml: artifacts.renderHtmlPrototypeHtml,
        renderUiPrototypeHtml: artifacts.renderUiPrototypeHtml,
        prototypePreviewHtml: preview.prototypePreviewHtml,
      };
      return cachedRenderers;
    }, (error: unknown) => {
      renderersPromise = undefined;
      throw error;
    });
  }
  return renderersPromise;
}

function needsLazyRenderer(prototype: Prototype | undefined): boolean {
  return prototype !== undefined && (prototype.kind === "mobile" || prototype.kind === "web" || prototype.kind === "blank");
}

function previewPages(prototype: Prototype | undefined, channel: string, renderers: ThumbnailRenderers | undefined): ThumbnailPage[] {
  if (prototype === undefined) return [];
  if (prototype.kind === "diagram") return [{ id: prototype.id, kind: prototype.kind, width: prototype.width, height: prototype.height, image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(diagramToSvg(prototype))}` }];
  if (renderers === undefined) return [];
  if (prototype.kind === "blank") return [{ id: prototype.id, kind: prototype.kind, width: prototype.width, height: prototype.height, html: renderers.prototypePreviewHtml(prototype) }];
  if (prototype.kind !== "mobile" && prototype.kind !== "web") return [];
  const document = prototypeDocumentForContext(prototype);
  const limit = prototype.kind === "mobile" ? 3 : 1;
  if (document.kind === "html") {
    const paths = document.purpose === "design" ? htmlDesignPages(document).slice(0, limit) : [document.entrypoint];
    return paths.map((path, index) => {
      const pageChannel = `${channel}:${prototype.kind}:${index}`;
      return { id: path, kind: prototype.kind, ...document.defaultViewport, channel: pageChannel, html: renderers.renderHtmlPrototypeHtml({ ...document, entrypoint: path }, { runtimeChannel: pageChannel }) };
    });
  }
  if (document.kind !== "ui") return [];
  const firstPageId = document.pages[prototype.activePageId] === undefined ? document.pageOrder[0]! : prototype.activePageId;
  return [firstPageId, ...document.pageOrder.filter((id) => id !== firstPageId)].slice(0, limit).map((id) => {
    const page = document.pages[id]!;
    return { id, kind: prototype.kind, width: page.width, height: page.height, html: renderers.renderUiPrototypeHtml(document, { embedded: true, initialPageId: id }) };
  });
}

type VisibilityListener = () => void;
type ActiveListener = (active: boolean) => void;
type SizeListener = (size: Size) => void;

const visibilityCallbacks = new WeakMap<Element, VisibilityListener>();
let sharedVisibilityObserver: IntersectionObserver | undefined;
const activeCallbacks = new WeakMap<Element, ActiveListener>();
let sharedActiveObserver: IntersectionObserver | undefined;

function observeThumbnailVisibility(element: Element, onVisible: VisibilityListener): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisible();
    return () => {};
  }
  if (sharedVisibilityObserver === undefined) {
    sharedVisibilityObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callback = visibilityCallbacks.get(entry.target);
        visibilityCallbacks.delete(entry.target);
        sharedVisibilityObserver?.unobserve(entry.target);
        callback?.();
      }
    }, { rootMargin: "160px" });
  }
  visibilityCallbacks.set(element, onVisible);
  sharedVisibilityObserver.observe(element);
  return () => {
    visibilityCallbacks.delete(element);
    sharedVisibilityObserver?.unobserve(element);
  };
}

function observeThumbnailActive(element: Element, onChange: ActiveListener): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onChange(true);
    return () => {};
  }
  if (sharedActiveObserver === undefined) {
    sharedActiveObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        activeCallbacks.get(entry.target)?.(entry.isIntersecting);
      }
    }, { rootMargin: "600px" });
  }
  activeCallbacks.set(element, onChange);
  sharedActiveObserver.observe(element);
  return () => {
    activeCallbacks.delete(element);
    sharedActiveObserver?.unobserve(element);
  };
}

const sizeCallbacks = new WeakMap<Element, SizeListener>();
let sharedResizeObserver: ResizeObserver | undefined;

function observeThumbnailSize(element: Element, onResize: SizeListener): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  if (sharedResizeObserver === undefined) {
    sharedResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        sizeCallbacks.get(entry.target)?.({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
  }
  sizeCallbacks.set(element, onResize);
  sharedResizeObserver.observe(element);
  return () => {
    sizeCallbacks.delete(element);
    sharedResizeObserver?.unobserve(element);
  };
}

/** A read-only cover, using the same source and renderers as the open Canvas. */
export const CanvasThumbnail = memo(function CanvasThumbnail({ sessionId, title, prototypeCount, prototypeKind, prototypes, workspaceIdentity, nativeThumbnailSource, onNativePreviewRetry, loadSessionPreview, locale = "en", activityLabel, readOnly = false }: {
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
  readOnly?: boolean;
  loadSessionPreview?(sessionId: string): Promise<WorkspaceSnapshot | undefined>;
}) {
  const container = useRef<HTMLSpanElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const [channel] = useState(() => globalThis.crypto.randomUUID());
  const [failedPages, setFailedPages] = useState<ThumbnailPage[]>();
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(true);
  const [available, setAvailable] = useState<Size>({ width: 300, height: 212 });
  const [loaded, setLoaded] = useState<{ snapshot?: WorkspaceSnapshot; failed?: boolean }>();
  const [renderers, setRenderers] = useState<ThumbnailRenderers | undefined>(() => cachedRenderers);
  const [rendererFailed, setRendererFailed] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const stopResize = observeThumbnailSize(element, (next) => {
      setAvailable((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
    });
    const stopVisibility = observeThumbnailVisibility(element, () => setVisible(true));
    const stopActive = observeThumbnailActive(element, (next) => setActive(next));
    return () => {
      stopResize();
      stopVisibility();
      stopActive();
    };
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
  const identityProjectId = prototypes === undefined ? loaded?.snapshot?.projectId : workspaceIdentity?.projectId;
  const identityBoardId = prototypes === undefined ? loaded?.snapshot?.boardId : workspaceIdentity?.boardId;
  const selected = useMemo(
    () => content?.find(item => (prototypeKind === undefined || item.kind === prototypeKind) && (item.status === "draft" || item.status === "kept") && (item.kind !== "blank" || item.nodes.length > 0)),
    [content, prototypeKind],
  );
  const requiresRenderer = visible && needsLazyRenderer(selected);
  useEffect(() => {
    if (!requiresRenderer || renderers !== undefined) return;
    let cancelled = false;
    void loadThumbnailRenderers().then(
      (loadedRenderers) => { if (!cancelled) setRenderers(loadedRenderers); },
      () => { if (!cancelled) setRendererFailed(true); },
    );
    return () => { cancelled = true; };
  }, [requiresRenderer, renderers]);
  const nativeSource = useMemo(() => !visible || !isNativePrototype(selected) || selected.artifactRevisionId === undefined || identityProjectId === undefined
    ? undefined : nativeThumbnailSource?.(sessionId, { projectId: identityProjectId, boardId: identityBoardId }), [visible, selected, identityProjectId, identityBoardId, nativeThumbnailSource, sessionId]);
  const preview = useMemo(() => {
    if (!visible || !active || content === undefined) return { pages: [] };
    if (needsLazyRenderer(selected) && renderers === undefined) return { pages: [] };
    try { return { pages: previewPages(selected, channel, renderers) }; }
    catch { return { pages: [], failed: true }; }
  }, [visible, active, content, channel, selected, renderers]);
  const { pages } = preview;
  const nativeKind = isNativePrototype(selected) ? selected.kind : undefined;
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    for (const page of pages) {
      if (page.channel === undefined) continue;
      const pageChannel = page.channel;
      cleanups.push(subscribeFrameChannel(pageChannel, (event) => {
        if (htmlAppFrameState(event, frames.current.get(page.id)?.contentWindow ?? null, pageChannel)?.status === "error") {
          setFailedPages(pages);
        }
      }));
    }
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [pages]);
  const { stackOffset, width, height, scale } = useMemo(() => {
    const mobile = pages[0]?.kind === "mobile";
    const offset = mobile ? 52 : 0;
    let maxW = 1;
    let maxH = 1;
    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i]!;
      maxW = Math.max(maxW, page.width + i * offset);
      maxH = Math.max(maxH, page.height + i * offset / 2);
    }
    // Mobile covers show a recognizable first screen. The lower content is intentionally
    // cropped; additional real pages sit behind it without shrinking the main page.
    const nextScale = Math.max(0, mobile
      ? Math.min(1, 188 / Math.max(1, pages[0]!.width), (available.width - 52) / maxW)
      : Math.min(1, (available.width - 28) / maxW, (available.height - 24) / maxH));
    return { stackOffset: offset, width: maxW, height: maxH, scale: nextScale };
  }, [available.height, available.width, pages]);
  const status = loaded?.failed || rendererFailed || preview.failed || failedPages === pages || content === undefined && loadSessionPreview === undefined && prototypeCount > 0
    ? "unavailable"
    : activityLabel !== undefined ? "activity"
      : prototypeCount === 0 ? "empty"
      : nativeKind !== undefined ? "native"
      : content === undefined || !visible || !active || (requiresRenderer && renderers === undefined) ? "loading" : "pending";
  const messages = locale === "zh"
    ? { unavailable: "预览暂不可用", empty: readOnly ? "尚未生成 · 打开查看" : "尚未生成 · 继续创作", loading: "正在加载预览…", pending: "预览准备中", activity: `${activityLabel} · 打开查看`, native: `${nativeKind === "poster" ? "海报" : "3D 场景"} · 打开查看` }
    : { unavailable: "Preview unavailable", empty: "Empty canvas", loading: "Loading preview…", pending: "No preview yet", activity: `${activityLabel} · Open to review`, native: `${nativeKind === "poster" ? "Poster" : "3D scene"} · Open to view` };
  const StatusIcon = status === "unavailable" ? ImageOff : status === "loading" ? LoaderCircle : status === "empty" && !readOnly ? PenLine : LayoutDashboard;
  return <span ref={container} className={`recent-card-preview recent-card-preview-${nativeKind ?? pages[0]?.kind ?? "empty"}`} aria-hidden="true">
    {nativeSource !== undefined && isNativePrototype(selected) ? <NativeCanvasThumbnail key={selected.artifactRevisionId} sessionId={sessionId} prototype={selected} source={nativeSource} locale={locale} onRetryAvailable={onNativePreviewRetry} />
      : pages.length === 0 || failedPages === pages ? <span className={`recent-card-preview-status recent-card-preview-status-${status}`}><StatusIcon size={24} /><span>{messages[status]}</span></span>
      : <span className="recent-card-preview-fit" inert style={{ width: width * scale, height: height * scale }}>
        <span className="recent-card-preview-pages" style={{ width, height, transform: `scale(${scale})` }}>
          {pages.map((page, index) => <span className="recent-card-preview-page" key={page.id} style={{ width: page.width, height: page.height, left: index * stackOffset, top: index * stackOffset / 2, zIndex: pages.length - index }}>
            {page.image === undefined
              ? <iframe ref={(frame) => { if (frame === null) frames.current.delete(page.id); else frames.current.set(page.id, frame); }} title={`${title} thumbnail · ${page.id}`} srcDoc={page.html} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" tabIndex={-1} inert onError={() => setFailedPages(pages)} onLoad={() => { if (page.channel !== undefined) frames.current.get(page.id)?.contentWindow?.postMessage({ type: "canvas-html-request-state", channel: page.channel }, "*"); }} />
              : <img src={page.image} alt="" draggable={false} onError={() => setFailedPages(pages)} />}
          </span>)}
        </span>
      </span>}
  </span>;
});
