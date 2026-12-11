import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, House, ImagePlus, Layers, LayoutGrid, LoaderCircle, LogOut, Menu, PanelsTopLeft, Plus, RefreshCw, Search, Settings2, Smartphone, Star, Trash2, Workflow, X } from "lucide-react";
import { version as canvasVersion } from "../../../../package.json";
import type { AuthUser } from "./auth-client";
import { CanvasBrandIcon } from "./CanvasBrandIcon";
import { CanvasThumbnail } from "./CanvasThumbnail";
import { SharedNativeThumbnailStoreProvider } from "./NativeArtifactThumbnails";
import type { HomeNativeThumbnailResolver } from "./native-home-preview";
import type { NativePreviewRetryListener } from "./NativeCanvasThumbnail";
import { CanvasDeleteDialog } from "./CanvasDeleteDialog";
import { GenerationImageAttachments, type GenerationImageAttachmentsProps } from "./GenerationImageAttachments";
import { GenerationOutputControl, type GenerationOutputChoice } from "./GenerationPurposeControl";
import type { GenerationImageAttachment } from "./generation-image-attachments";
import { canvasActivityLabel, canvasCategoryCounts, canvasUpdatedLabel, compactCanvasTitle, readCanvasFavorites, writeCanvasFavorites, type HomeCategory, type HomeSession } from "./home-library";
import type { Prototype, WorkspaceSnapshot } from "./model";
import type { WorkspaceState, workspaceReducer } from "./workspace-state";
import { recoverableLazy } from "./recoverable-lazy";
import "./home.css";

const FirstUseExampleDialog = recoverableLazy(() => import("./FirstUseExampleDialog").then(module => ({ default: module.FirstUseExampleDialog })), { title: "交互示例", modal: true, onDismiss: props => props.onClose() });

export interface HomePageProps {
  state: WorkspaceState;
  dispatch: Dispatch<Parameters<typeof workspaceReducer>[1]>;
  onCreate(event: FormEvent<HTMLFormElement>): void;
  onOpenSession(sessionId?: string): void;
  onDeleteSession?(sessionId: string): Promise<void>;
  authUser?: AuthUser;
  onSignOut?(): Promise<void>;
  sessions?: HomeSession[];
  activeSessionId?: string;
  onNewSession?(): void;
  onOpenSettings?(): void;
  modelConfigured?: boolean;
  onConnectGoogle?(): void;
  sessionsLoading?: boolean;
  sessionsMessage?: string;
  onReloadSessions?(): void;
  loadSessionPreview?(sessionId: string): Promise<WorkspaceSnapshot | undefined>;
  nativeThumbnailSource?: HomeNativeThumbnailResolver;
  openingSession?: boolean;
  preparingSubmission?: boolean;
  submissionRecovery?: ReactNode;
  images?: GenerationImageAttachment[];
  onImagesChange?(images: GenerationImageAttachment[]): void;
  onImagesBusyChange?(busy: boolean): void;
  imageUpload?: GenerationImageAttachmentsProps["upload"];
  imagesBusy?: boolean;
  purpose?: GenerationOutputChoice;
  onPurposeChange?(purpose: GenerationOutputChoice): void;
  libraryScope?: string;
}

type LibraryView = "home" | "all" | "favorites";
const viewLabels: Record<LibraryView, string> = { home: "首页", all: "全部画布", favorites: "已收藏" };
const categoryLabels: Record<HomeCategory, string> = { all: "全部", app: "App 设计", web: "网站", diagram: "图表", poster: "海报", scene: "3D 场景" };
const examples = [
  { label: "设计移动 App", icon: Smartphone, prompt: "设计一款 iOS 跑步 App，包含运动数据、路线记录和训练计划，风格清爽自然。" },
  { label: "制作品牌网站", icon: PanelsTopLeft, prompt: "为独立咖啡品牌设计一个网站，呈现品牌故事、产品系列和门店信息。" },
  { label: "探索设计方向", icon: Layers, prompt: "为一款 TODO App 探索三种视觉方向，方便比较和选择。" },
  { label: "绘制架构图", icon: Workflow, prompt: "绘制一个清晰的应用架构图，展示前端、API、服务与数据库的关系。" },
];
const EMPTY_CATEGORY_COUNTS = canvasCategoryCounts([]);
const previewKey = (session: HomeSession) => {
  const activity = session.generationActivity;
  return `${session.sessionId}\u0000${session.updatedAt}\u0000${session.prototypeCount}\u0000${activity === undefined ? "" : `${activity.running}:${activity.interrupted}:${activity.failed}`}`;
};
const PREVIEW_CACHE_MAX_ENTRIES = 64;
const PREVIEW_CACHE_TTL_MS = 2 * 60_000;
const MAX_CONCURRENT_PREVIEW_LOADS = 4;

interface CachedPreviewEntry {
  snapshot: WorkspaceSnapshot | undefined;
  storedAt: number;
}

const HomeProjectCard = memo(function HomeProjectCard({ session, sessionPreviewKey, previewAttempt, category, categoryCounts, isFavorite, openingSession, nativeThumbnailSource, onNativePreviewRetry, nativePreviewRetry, workspaceIdentity, prototypes, loadPreview, onOpenSession, onToggleFavorite, onRequestDelete }: {
  session: HomeSession;
  sessionPreviewKey: string;
  previewAttempt: number;
  category: HomeCategory;
  categoryCounts: ReturnType<typeof canvasCategoryCounts> | null | undefined;
  isFavorite: boolean;
  openingSession: boolean;
  nativeThumbnailSource?: HomeNativeThumbnailResolver;
  onNativePreviewRetry: NativePreviewRetryListener;
  nativePreviewRetry?: () => void;
  workspaceIdentity?: { projectId: string; boardId?: string };
  prototypes?: Prototype[];
  loadPreview?: (sessionId: string) => Promise<WorkspaceSnapshot | undefined>;
  onOpenSession(sessionId?: string): void;
  onToggleFavorite(sessionId: string): void;
  onRequestDelete?: (session: HomeSession) => void;
}) {
  const knownCategories = categoryCounts == null ? [] : (Object.keys(categoryCounts) as Exclude<HomeCategory, "all">[]).filter(key => categoryCounts[key] > 0);
  const matchingCount = category !== "all" && knownCategories.length > 1 ? categoryCounts?.[category] : undefined;
  const kindLabel = matchingCount !== undefined ? `含 ${matchingCount} 个${category === "app" ? " App" : categoryLabels[category]}` : knownCategories.length === 1 ? categoryLabels[knownCategories[0]!] : knownCategories.length > 1 ? "混合内容" : undefined;
  const activityLabel = canvasActivityLabel(session.generationActivity);
  const compactTitle = compactCanvasTitle(session.title);
  const updatedLabel = canvasUpdatedLabel(session.updatedAt);
  return <article className="home-project"><button className="home-recent-card" type="button" title={session.title} disabled={openingSession} onClick={() => onOpenSession(session.sessionId)}><CanvasThumbnail key={`${sessionPreviewKey}:${previewAttempt}`} sessionId={session.sessionId} title={session.title} prototypeCount={session.prototypeCount} activityLabel={activityLabel} prototypeKind={category === "all" ? undefined : category === "app" ? "mobile" : category} locale="zh" nativeThumbnailSource={nativeThumbnailSource} onNativePreviewRetry={onNativePreviewRetry} workspaceIdentity={workspaceIdentity} prototypes={prototypes} loadSessionPreview={loadPreview} /><span className="recent-card-copy"><strong>{compactTitle}</strong><span className="recent-card-meta">{kindLabel === undefined ? null : <><span>{kindLabel}</span><span aria-hidden="true">·</span></>}<span>{session.prototypeCount === 0 ? activityLabel === undefined ? "尚未生成" : "暂无成品" : `${matchingCount === undefined ? "" : "共 "}${session.prototypeCount} 个作品`}</span>{updatedLabel === "" ? null : <><span aria-hidden="true">·</span><time dateTime={session.updatedAt}>{updatedLabel}</time></>}</span>{activityLabel === undefined ? null : <span className={`recent-card-activity${session.generationActivity?.failed ? " is-failed" : session.generationActivity?.running ? " is-running" : " is-interrupted"}`}>{activityLabel}</span>}</span></button>{nativePreviewRetry === undefined ? null : <button type="button" className="home-preview-retry" aria-label={`重新生成预览 ${compactTitle}`} onClick={nativePreviewRetry}><RefreshCw size={14} aria-hidden="true" />重新生成预览</button>}<div className="home-project-actions"><button type="button" className="home-favorite" aria-pressed={isFavorite} aria-label={`${isFavorite ? "取消收藏" : "收藏"} ${compactTitle}`} title={isFavorite ? "取消收藏" : "收藏画布"} onClick={() => onToggleFavorite(session.sessionId)}><Star size={16} aria-hidden="true" /></button>{onRequestDelete === undefined ? null : <button type="button" className="home-delete" aria-label={`删除 ${compactTitle}`} title="删除画布" disabled={openingSession} onClick={() => onRequestDelete(session)}><Trash2 size={16} aria-hidden="true" /></button>}</div></article>;
});

export function HomePage(props: HomePageProps) {
  const scope = `${props.authUser?.actorId ?? props.authUser?.email ?? "local"}:${props.libraryScope ?? props.state.projectId ?? "personal"}`;
  return <HomeScreen key={scope} {...props} preferenceScope={scope} />;
}

function HomeScreen({ preparingSubmission = false, submissionRecovery, state, dispatch, onCreate, onOpenSession, onDeleteSession, authUser, onSignOut, sessions, activeSessionId, onNewSession, onOpenSettings, modelConfigured, onConnectGoogle, sessionsLoading = false, sessionsMessage, onReloadSessions, loadSessionPreview, nativeThumbnailSource, openingSession = false, images = [], onImagesChange, onImagesBusyChange, imageUpload, imagesBusy = false, purpose = "auto", onPurposeChange, preferenceScope }: HomePageProps & { preferenceScope: string }) {
  const [exampleOpen, setExampleOpen] = useState(false);
  const exampleButton = useRef<HTMLButtonElement>(null);
  const exampleFocus = useRef<"opener" | "composer" | undefined>(undefined);
  const [view, setView] = useState<LibraryView>("home");
  const [category, setCategory] = useState<HomeCategory>("all");
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [favorites, setFavorites] = useState(() => readCanvasFavorites(preferenceScope));
  const [notice, setNotice] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<HomeSession>();
  const [metadata, setMetadata] = useState<Record<string, ReturnType<typeof canvasCategoryCounts> | null>>({});
  const [previewAttempts, setPreviewAttempts] = useState<Record<string, number>>({});
  const [nativePreviewRetries, setNativePreviewRetries] = useState<Record<string, () => void>>({});
  const onNativePreviewRetry = useCallback<NativePreviewRetryListener>((sessionId, retry) => {
    setNativePreviewRetries(previous => {
      if (previous[sessionId] === retry) return previous;
      const next = { ...previous };
      if (retry === undefined) delete next[sessionId]; else next[sessionId] = retry;
      return next;
    });
  }, []);
  const previewRequests = useRef(new Map<string, Promise<WorkspaceSnapshot | undefined>>());
  const previewCache = useRef(new Map<string, CachedPreviewEntry>());
  const previewInFlightCount = useRef(0);
  const previewWaitQueue = useRef<Array<() => void>>([]);
  const mounted = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const main = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (exampleOpen || exampleFocus.current === undefined) return;
    // Native dialog cleanup can run after a requestAnimationFrame callback.
    // Restore focus only after React has closed the dismissed modal.
    const target = exampleFocus.current === "composer" ? composer.current : exampleButton.current;
    exampleFocus.current = undefined;
    target?.focus();
  }, [exampleOpen]);
  const hasSession = state.prototypes.length > 0;
  const currentSessionId = activeSessionId ?? state.boardId ?? state.projectId;
  // A catalog refresh can observe completion before the open workspace does.
  const currentPreviewReady = useMemo(() => state.prototypes.every(prototype => prototype.status === "draft" || prototype.status === "kept"), [state.prototypes]);
  const availableSessions = useMemo<HomeSession[]>(() => sessions ?? (hasSession && state.projectId !== undefined ? [{ sessionId: currentSessionId ?? state.projectId, title: state.projectName, updatedAt: state.history.at(-1)?.createdAt ?? "", prototypeCount: state.prototypes.length }] : []), [sessions, hasSession, state.projectId, currentSessionId, state.projectName, state.history, state.prototypes.length]);
  const availableSessionsRef = useRef(availableSessions);
  useLayoutEffect(() => { availableSessionsRef.current = availableSessions; }, [availableSessions]);
  const sessionPreviewKeys = useMemo(() => {
    const keys = new Map<string, string>();
    for (let i = 0; i < availableSessions.length; i += 1) {
      const session = availableSessions[i]!;
      keys.set(session.sessionId, previewKey(session));
    }
    return keys;
  }, [availableSessions]);
  const currentCategoryCounts = useMemo(() => canvasCategoryCounts(state.prototypes), [state.prototypes]);
  const workspaceIdentity = useMemo(
    () => state.projectId === undefined ? undefined : { projectId: state.projectId, boardId: state.boardId },
    [state.boardId, state.projectId],
  );
  useEffect(() => {
    const activeKeys = new Set(sessionPreviewKeys.values());
    const activeIds = new Set(sessionPreviewKeys.keys());
    const timer = window.setTimeout(() => {
      setMetadata(previous => {
        const entries = Object.entries(previous);
        if (entries.every(([key]) => activeKeys.has(key))) return previous;
        return Object.fromEntries(entries.filter(([key]) => activeKeys.has(key)));
      });
      setPreviewAttempts(previous => {
        const entries = Object.entries(previous);
        if (entries.every(([key]) => activeKeys.has(key))) return previous;
        return Object.fromEntries(entries.filter(([key]) => activeKeys.has(key)));
      });
      setNativePreviewRetries(previous => {
        const entries = Object.entries(previous);
        if (entries.every(([sessionId]) => activeIds.has(sessionId))) return previous;
        return Object.fromEntries(entries.filter(([sessionId]) => activeIds.has(sessionId)));
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [sessionPreviewKeys]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (notice === undefined) return; const timer = window.setTimeout(() => setNotice(undefined), 4500); return () => window.clearTimeout(timer); }, [notice]);
  useEffect(() => {
    if (!menuOpen) return;
    const focusFrame = window.requestAnimationFrame(() => sidebar.current?.querySelector<HTMLButtonElement>("button")?.focus());
    const viewport = window.matchMedia("(max-width: 680px)");
    const closeOnDesktop = () => { if (!viewport.matches) setMenuOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenuOpen(false);
      window.requestAnimationFrame(() => menuButton.current?.focus());
    };
    viewport.addEventListener("change", closeOnDesktop);
    window.addEventListener("keydown", closeOnEscape);
    return () => { window.cancelAnimationFrame(focusFrame); viewport.removeEventListener("change", closeOnDesktop); window.removeEventListener("keydown", closeOnEscape); };
  }, [menuOpen]);

  const loadPreview = useCallback((sessionId: string) => {
    const summary = availableSessionsRef.current.find(session => session.sessionId === sessionId);
    if (summary === undefined || loadSessionPreview === undefined) return Promise.resolve(undefined);
    const key = previewKey(summary);
    const cached = previewCache.current.get(key);
    if (cached !== undefined) {
      if (Date.now() - cached.storedAt < PREVIEW_CACHE_TTL_MS) {
        // Refresh LRU recency.
        previewCache.current.delete(key);
        previewCache.current.set(key, cached);
        if (mounted.current) {
          setMetadata(previous => previous[key] !== undefined ? previous : { ...previous, [key]: cached.snapshot === undefined ? null : canvasCategoryCounts(cached.snapshot.prototypes) });
        }
        return Promise.resolve(cached.snapshot);
      }
      previewCache.current.delete(key);
    }
    let request = previewRequests.current.get(key);
    if (request === undefined) {
      const execute = async (): Promise<WorkspaceSnapshot | undefined> => {
        if (previewInFlightCount.current >= MAX_CONCURRENT_PREVIEW_LOADS) {
          await new Promise<void>(resolve => { previewWaitQueue.current.push(resolve); });
        }
        previewInFlightCount.current += 1;
        try {
          const snapshot = await loadSessionPreview(sessionId);
          if (previewCache.current.size >= PREVIEW_CACHE_MAX_ENTRIES) {
            const oldestKey = previewCache.current.keys().next().value;
            if (oldestKey !== undefined) previewCache.current.delete(oldestKey);
          }
          previewCache.current.set(key, { snapshot, storedAt: Date.now() });
          if (mounted.current) {
            setMetadata(previous => ({ ...previous, [key]: snapshot === undefined ? null : canvasCategoryCounts(snapshot.prototypes) }));
          }
          return snapshot;
        } catch {
          if (previewCache.current.size >= PREVIEW_CACHE_MAX_ENTRIES) {
            const oldestKey = previewCache.current.keys().next().value;
            if (oldestKey !== undefined) previewCache.current.delete(oldestKey);
          }
          previewCache.current.set(key, { snapshot: undefined, storedAt: Date.now() });
          if (mounted.current) setMetadata(previous => ({ ...previous, [key]: null }));
          return undefined;
        } finally {
          previewInFlightCount.current -= 1;
          previewWaitQueue.current.shift()?.();
          if (previewRequests.current.get(key) === request) previewRequests.current.delete(key);
        }
      };
      request = execute();
      previewRequests.current.set(key, request);
    }
    return request;
  }, [loadSessionPreview]);

  const categoryCountsFor = useCallback((session: HomeSession) => {
    if (session.prototypeCount === 0) return EMPTY_CATEGORY_COUNTS;
    if (session.sessionId === currentSessionId && currentPreviewReady && session.prototypeCount === state.prototypes.length) {
      return currentCategoryCounts;
    }
    if (session.categoryCounts !== undefined) return session.categoryCounts;
    return metadata[sessionPreviewKeys.get(session.sessionId) ?? previewKey(session)];
  }, [currentSessionId, currentPreviewReady, state.prototypes.length, currentCategoryCounts, metadata, sessionPreviewKeys]);
  useEffect(() => {
    if (category === "all" || loadSessionPreview === undefined) return;
    let cancelled = false;
    const pending = availableSessions.filter(session => categoryCountsFor(session) === undefined);
    if (pending.length === 0) return;
    const worker = async () => { while (!cancelled) { const session = pending.shift(); if (session === undefined) return; await loadPreview(session.sessionId); } };
    void Promise.all([worker(), worker(), worker()]);
    return () => { cancelled = true; };
  }, [category, availableSessions, categoryCountsFor, loadPreview, loadSessionPreview]);

  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const overview = view === "home" && category === "all" && !normalizedQuery;
  const { matching, visible, loadingCategories, unavailableCategories, failedPreviews, favoriteCount, shortcuts, recentShortcuts } = useMemo(() => {
    const nextMatching: HomeSession[] = [];
    const nextUnknown: HomeSession[] = [];
    const nextFailed: HomeSession[] = [];
    const nextShortcuts: HomeSession[] = [];
    let nextLoadingCategories = false;
    let nextFavoriteCount = 0;
    for (let i = 0; i < availableSessions.length; i += 1) {
      const session = availableSessions[i]!;
      const isFav = favoriteSet.has(session.sessionId);
      if (isFav) {
        nextFavoriteCount += 1;
        if (nextShortcuts.length < 4) nextShortcuts.push(session);
      }
      const key = sessionPreviewKeys.get(session.sessionId) ?? previewKey(session);
      if (metadata[key] === null) nextFailed.push(session);
      const counts = category === "all" ? undefined : categoryCountsFor(session);
      if (category !== "all" && counts == null) {
        nextUnknown.push(session);
        if (loadSessionPreview !== undefined && metadata[key] === undefined) nextLoadingCategories = true;
      }
      if ((view !== "favorites" || isFav)
        && (!normalizedQuery || session.title.toLocaleLowerCase().includes(normalizedQuery))
        && (category === "all" || (counts?.[category] ?? 0) > 0)) {
        nextMatching.push(session);
      }
    }
    return {
      matching: nextMatching,
      visible: overview ? nextMatching.slice(0, 6) : nextMatching,
      unknownCategories: nextUnknown,
      loadingCategories: nextLoadingCategories,
      unavailableCategories: nextUnknown.length > 0 && !nextLoadingCategories,
      failedPreviews: nextFailed,
      favoriteCount: nextFavoriteCount,
      shortcuts: nextShortcuts,
      recentShortcuts: nextShortcuts.length > 0 ? nextShortcuts : availableSessions.slice(0, 4),
    };
  }, [availableSessions, category, categoryCountsFor, favoriteSet, loadSessionPreview, metadata, normalizedQuery, overview, sessionPreviewKeys, view]);
  const navigate = (next: LibraryView) => { setView(next); setCategory("all"); setQuery(""); setMenuOpen(false); main.current?.scrollTo({ top: 0 }); };
  const focusComposer = () => { navigate("home"); window.requestAnimationFrame(() => composer.current?.focus()); };
  const retryPreviews = () => {
    const keys = failedPreviews.map(session => sessionPreviewKeys.get(session.sessionId) ?? previewKey(session));
    const keySet = new Set(keys);
    keys.forEach(key => {
      previewRequests.current.delete(key);
      previewCache.current.delete(key);
    });
    setMetadata(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !keySet.has(key))));
    setPreviewAttempts(previous => ({ ...previous, ...Object.fromEntries(keys.map(key => [key, (previous[key] ?? 0) + 1])) }));
  };
  const startNew = () => { navigate("home"); onNewSession?.(); window.requestAnimationFrame(() => composer.current?.focus()); };
  const toggleFavorite = useCallback((sessionId: string) => {
    setFavorites(current => {
      const next = current.includes(sessionId) ? current.filter(id => id !== sessionId) : [...current, sessionId];
      if (!writeCanvasFavorites(preferenceScope, next)) setNotice("当前浏览器无法保存收藏，本次使用仍可用。");
      return next;
    });
  }, [preferenceScope]);
  const requestDelete = useMemo(() => onDeleteSession === undefined ? undefined : (session: HomeSession) => setDeleteTarget(session), [onDeleteSession]);
  const cardLoadPreview = loadSessionPreview === undefined ? undefined : loadPreview;
  const closeExample = (returnToComposer = false) => { exampleFocus.current = returnToComposer ? "composer" : "opener"; setExampleOpen(false); };
  const submit = (event: FormEvent<HTMLFormElement>) => { if (openingSession || preparingSubmission || imagesBusy || !state.intent.trim()) { event.preventDefault(); return; } onCreate(event); };

  return <div className={`home-shell${menuOpen ? " home-menu-open" : ""}`}>
    <a className="skip-link" href="#home-main">跳转到主要内容</a>
    {menuOpen ? <button type="button" className="home-menu-backdrop" aria-label="关闭导航菜单" onClick={() => { setMenuOpen(false); menuButton.current?.focus(); }} /> : null}
    <aside ref={sidebar} className="session-sidebar" id="home-sidebar" aria-label="工作空间导航" role={menuOpen ? "dialog" : undefined} aria-modal={menuOpen || undefined} onKeyDown={event => {
      if (!menuOpen) return;
      if (event.key === "Escape") { event.preventDefault(); setMenuOpen(false); window.requestAnimationFrame(() => menuButton.current?.focus()); }
      if (event.key === "Tab") {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    }}>
      {menuOpen ? <button type="button" className="home-sidebar-close" aria-label="关闭导航菜单" onClick={() => { setMenuOpen(false); window.requestAnimationFrame(() => menuButton.current?.focus()); }}><X size={18} aria-hidden="true" /></button> : null}
      <button type="button" className="brand-lockup" onClick={() => navigate("home")} aria-label="Canvas 首页"><CanvasBrandIcon size={34} /><strong>Canvas</strong><span className="brand-version">v{canvasVersion}</span></button>
      <button className="new-session" type="button" disabled={openingSession || imagesBusy} onClick={startNew}><Plus size={17} aria-hidden="true" />新建画布</button>
      <nav className="home-navigation" aria-label="画布库">
        {([ ["home", House], ["all", LayoutGrid], ["favorites", Star] ] as const).map(([key, Icon]) => <button type="button" key={key} onClick={() => navigate(key)} aria-current={view === key ? "page" : undefined}><Icon size={17} aria-hidden="true" /><span>{viewLabels[key]}</span>{key === "home" ? null : <small>{key === "all" ? availableSessions.length : favoriteCount}</small>}</button>)}
      </nav>
      {recentShortcuts.length === 0 ? null : <section className="home-shortcuts" aria-label="快捷访问"><h2>{shortcuts.length > 0 ? "已收藏的画布" : "快捷访问"}</h2><div className="session-list">{recentShortcuts.map(session => <button className="session-card" type="button" key={session.sessionId} title={session.title} disabled={openingSession} aria-current={session.sessionId === activeSessionId ? "page" : undefined} onClick={() => onOpenSession(session.sessionId)}><span className="session-color-dot" aria-hidden="true" /><strong>{compactCanvasTitle(session.title)}</strong></button>)}</div></section>}
      <div className="home-sidebar-bottom">
        {onOpenSettings === undefined ? null : <button className="home-secondary-nav" type="button" onClick={onOpenSettings}><Settings2 size={17} aria-hidden="true" /><span>模型设置</span>{modelConfigured === false ? <span className="home-setup-dot" aria-label="需要配置模型" /> : null}</button>}
        {authUser === undefined ? onConnectGoogle === undefined ? <p className="home-local-note">个人工作空间</p> : <button className="session-google-connect" type="button" onClick={onConnectGoogle}><span>G</span><div><strong>使用 Google 登录</strong><small>访问你的个人工作空间</small></div><ArrowUpRight size={15} aria-hidden="true" /></button> : <div className="session-account"><span className="home-avatar">{authUser.displayName.slice(0, 1).toUpperCase()}</span><div><strong>{authUser.displayName}</strong><small title={authUser.email}>个人工作空间</small></div><button type="button" onClick={() => void onSignOut?.()} aria-label="Sign out" title="退出登录"><LogOut size={16} aria-hidden="true" /></button></div>}
      </div>
    </aside>
    <main className={`home-main${view === "home" ? " home-start" : ""}${overview ? " home-overview" : ""}`} id="home-main" ref={main} inert={menuOpen}>
      <header className="home-topbar"><div className="home-breadcrumb"><button ref={menuButton} className="home-menu-toggle" type="button" aria-controls="home-sidebar" aria-expanded={menuOpen} aria-label={menuOpen ? "收起导航菜单" : "展开导航菜单"} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X size={20} /> : <Menu size={20} />}</button><span className="home-mobile-brand"><CanvasBrandIcon size={25} />Canvas</span><span className="home-desktop-breadcrumb">工作空间<span>/</span><strong>{viewLabels[view]}</strong></span></div><span className="home-account-label">{authUser === undefined ? "个人工作空间" : authUser.displayName}</span></header>
      {view !== "home" ? null : <section className="home-hero" aria-labelledby="home-title">
        <div className="home-intro"><h1 id="home-title">今天，想做点什么？</h1></div>
        <form className="home-composer" onSubmit={submit} aria-busy={openingSession || imagesBusy || preparingSubmission}>
          <textarea ref={composer} required name="creation-prompt" autoComplete="off" rows={3} value={state.intent} disabled={openingSession} onChange={event => dispatch({ type: "setIntent", value: event.target.value })} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); if (!imagesBusy && !openingSession) event.currentTarget.form?.requestSubmit(); } }} placeholder="描述你的想法，或添加一张参考图…" aria-label="Creation prompt" />
          <div className="home-composer-toolbar">
            {onImagesChange === undefined ? <span /> : <GenerationImageAttachments images={images} onChange={onImagesChange} onBusyChange={onImagesBusyChange} upload={imageUpload} disabled={openingSession} pasteTargetRef={composer} compact locale="zh" />}
            {onPurposeChange === undefined ? null : <GenerationOutputControl value={purpose} onChange={onPurposeChange} disabled={openingSession || imagesBusy} compact locale="zh" />}
            <button className="home-create" type="submit" disabled={!state.intent.trim() || openingSession || imagesBusy || preparingSubmission} aria-label="Create session" title="开始创建 · Ctrl / ⌘ + Enter" aria-keyshortcuts="Control+Enter Meta+Enter">{openingSession || preparingSubmission ? <LoaderCircle size={16} className="home-spinner" aria-hidden="true" /> : null}<span>{imagesBusy ? "准备图片…" : openingSession ? "正在打开…" : preparingSubmission ? "正在保留输入…" : "开始创建"}</span><ArrowUpRight size={17} aria-hidden="true" /></button>
          </div>
        </form>
        <div className="prompt-examples" aria-label="创作灵感">{examples.map(({ label, icon: Icon, prompt }) => <button type="button" key={label} disabled={openingSession} onClick={() => { dispatch({ type: "setIntent", value: prompt }); composer.current?.focus(); }}><Icon size={14} aria-hidden="true" />{label}</button>)}</div>
        <button ref={exampleButton} type="button" className={`home-example-entry${availableSessions.length > 0 ? " home-example-compact" : ""}`} disabled={openingSession} onClick={() => setExampleOpen(true)}><Smartphone size={availableSessions.length > 0 ? 16 : 20} aria-hidden="true" /><span><strong>先试试交互示例</strong><small>无需连接模型 · 体验跑步 App 原型</small></span><ArrowUpRight size={16} aria-hidden="true" /></button>
      </section>}
      {submissionRecovery}
      <section className="home-recent" aria-labelledby="home-recent-title">
        <header><div><h2 id="home-recent-title">{normalizedQuery ? "搜索结果" : view === "home" ? "最近的画布" : viewLabels[view]}</h2><span className="home-catalog-count">{availableSessions.length}</span></div>{view !== "home" ? null : <button type="button" className="home-view-all" onClick={() => navigate("all")}>查看全部<ArrowRight size={15} aria-hidden="true" /></button>}</header>
        {view !== "favorites" ? null : <p className="home-library-description">收藏保存在此设备上，方便下次继续。</p>}
        <div className="home-library-toolbar"><div className="home-category-tabs" role="group" aria-label="作品类型">{(Object.keys(categoryLabels) as HomeCategory[]).map(key => <button type="button" key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>{categoryLabels[key]}</button>)}</div><label className="session-search"><Search size={16} aria-hidden="true" /><input type="search" name="session-search" autoComplete="off" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索画布…" aria-label="Search sessions" /></label></div>
        {sessionsMessage === undefined ? null : <div className="home-catalog-error" role="alert"><span>{sessionsMessage}</span>{onReloadSessions === undefined ? null : <button type="button" onClick={onReloadSessions}>重试</button>}</div>}
        {openingSession ? <p className="home-loading" role="status"><LoaderCircle size={15} className="home-spinner" aria-hidden="true" />正在打开画布…</p> : sessionsLoading || loadingCategories ? <p className="home-loading" role="status"><LoaderCircle size={15} className="home-spinner" aria-hidden="true" />{sessionsLoading ? "正在加载画布…" : "正在读取作品类型…"}</p> : null}
        {unavailableCategories || failedPreviews.length > 0 ? <div className="home-catalog-warning" role="status"><span>{category === "all" ? `有 ${failedPreviews.length} 个画布的预览暂时不可用，仍可点击打开。` : "部分画布暂时无法识别类型，可在“全部”中查看。"}</span><span>{failedPreviews.length === 0 ? null : <button type="button" onClick={retryPreviews}>重试读取</button>}{category === "all" ? null : <button type="button" onClick={() => setCategory("all")}>查看全部</button>}</span></div> : null}
        <p className="sr-only" role="status">{matching.length} 个匹配的画布，当前显示 {visible.length} 个</p>
        {visible.length > 0 ? <SharedNativeThumbnailStoreProvider><div className="home-recent-grid">{visible.map(session => {
          const key = sessionPreviewKeys.get(session.sessionId) ?? previewKey(session);
          return <HomeProjectCard key={session.sessionId} session={session} sessionPreviewKey={key} previewAttempt={previewAttempts[key] ?? 0} category={category} categoryCounts={categoryCountsFor(session)} isFavorite={favoriteSet.has(session.sessionId)} openingSession={openingSession} nativeThumbnailSource={nativeThumbnailSource} onNativePreviewRetry={onNativePreviewRetry} nativePreviewRetry={nativePreviewRetries[session.sessionId]} workspaceIdentity={workspaceIdentity} prototypes={currentPreviewReady && session.prototypeCount === state.prototypes.length && session.sessionId === currentSessionId ? state.prototypes : undefined} loadPreview={cardLoadPreview} onOpenSession={onOpenSession} onToggleFavorite={toggleFavorite} onRequestDelete={requestDelete} />;
        })}</div></SharedNativeThumbnailStoreProvider> : sessionsLoading || loadingCategories || sessionsMessage !== undefined ? null : <div className="home-empty"><span className="home-empty-icon">{normalizedQuery ? <Search size={27} /> : view === "favorites" ? <Star size={27} /> : <ImagePlus size={27} />}</span><h3>{normalizedQuery ? "没有找到匹配的画布" : view === "favorites" ? "把常用画布放在手边" : availableSessions.length > 0 ? "这个类型下还没有作品" : "第一个想法，从这里开始"}</h3><p>{normalizedQuery ? "试试其他关键词，或查看全部画布。" : view === "favorites" ? "点击画布旁的星标，下次更快找到它。" : availableSessions.length > 0 ? "切换其他类型，继续发现你的作品。" : "描述你想创作的内容，生成的作品会保存在这里。"}</p><button type="button" onClick={() => availableSessions.length > 0 ? navigate("all") : focusComposer()}>{availableSessions.length > 0 ? "查看全部画布" : "开始一个想法"}<ArrowRight size={15} aria-hidden="true" /></button></div>}
      </section>
      <footer className="home-footer"><span>每个想法，都可以继续生长。</span><span>Canvas v{canvasVersion}</span></footer>
    </main>
    {deleteTarget === undefined || onDeleteSession === undefined ? null : <CanvasDeleteDialog session={deleteTarget} onDelete={onDeleteSession} onClose={() => setDeleteTarget(undefined)} onDeleted={() => {
      const next = favorites.filter(id => id !== deleteTarget.sessionId);
      setFavorites(next);
      writeCanvasFavorites(preferenceScope, next);
      previewRequests.current.delete(previewKey(deleteTarget));
      previewCache.current.delete(previewKey(deleteTarget));
      setDeleteTarget(undefined);
      setNotice("画布已删除。");
      window.requestAnimationFrame(() => main.current?.querySelector<HTMLButtonElement>(".home-recent-card, .home-empty button")?.focus());
    }} />}
    {exampleOpen ? <FirstUseExampleDialog onClose={() => closeExample()} onReturn={() => closeExample(true)} /> : null}
    {notice === undefined ? null : <div className="home-notice" role="status">{notice}</div>}
  </div>;
}
