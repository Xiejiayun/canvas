import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, type Dispatch, type FormEvent } from "react";
import { ArrowUpRight, GitBranch, History, LayoutDashboard, LogOut, Package, Plus, Search, Settings2, Sparkles, Users } from "lucide-react";
import { diagramTypeForIntent } from "@societas/prototype-artifacts";
import type { ArtifactReferencePin, ProjectContextRevision } from "@societas/project-context";
import { version as canvasVersion } from "../../../../package.json";

import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { PendingGenerationInteraction } from "./GenerationInteractionCard";
import { loadTaskInteractions, replaceTaskInteractions } from "./generation-interactions-client";
import { nextClientId } from "./client-id";
import type { AuthUser } from "./auth-client";
import { createLifecycleApi, LifecycleApiError, type AgentTask, type CandidateSet, type LifecycleApi } from "./lifecycle-api";
import { createRendererSpikeSnapshot, generationPlaceholderForKind, isHtmlPrototype, prototypeSize, type CanvasOrganizationRequest, type EntryPreset, type GenerationProgressUpdate, type Prototype, type WorkspaceSnapshot } from "./model";
import { initialOperatorState, operatorReducer } from "./operator-state";
import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, ProductApiError, type ArtifactRestoreResult, type ProductAdapter } from "./product-adapter";
import { isCanvasDesktop, type DesktopAccountState, type DesktopSessionSummary } from "./desktop-runtime";
import { createBrowserModelConnectionClient } from "./model-connection-client";
import { createGitHubCopilotClient, preserveGitHubCopilotSettingsIntent, readGitHubCopilotCallback, type GitHubCopilotCallback, type GitHubCopilotState } from "./github-copilot-client";
import type { ProjectMemoryDraft, ProjectMemoryStatus, PromptSubmission, WorkspaceView } from "./WorkspaceShell";
import { createWorkflowApi, type WorkflowApi } from "./workflow-api";
import { createInitialWorkspaceState, currentPrototype, nextAutomaticPrototypeAnchor, workspaceReducer, type WorkspaceState } from "./workspace-state";
import { loadWorkspaceAccess, type WorkspaceAccess } from "./workspace-access";
import { clearWorkspaceBrowserCache } from "./workspace-browser-cache";
import { CanvasBrandIcon } from "./CanvasBrandIcon";
import { GenerationImageAttachments, type GenerationImageAttachmentsProps } from "./GenerationImageAttachments";
import { GenerationPurposeControl, type GenerationPurposeChoice } from "./GenerationPurposeControl";
import { generationImageReferences, type GenerationImageAttachment, type GenerationImageReference } from "./generation-image-attachments";
import { createCanvasSessionsClient, withBoardScope, type CanvasSession } from "./canvas-sessions";
import { CanvasThumbnail } from "./CanvasThumbnail";

const WorkspaceShell = lazy(() => import("./WorkspaceShell").then((module) => ({ default: module.WorkspaceShell })));
const ModelConnectionDialog = lazy(() => import("./ModelConnectionDialog").then((module) => ({ default: module.ModelConnectionDialog })));
const DesktopAccountDialog = lazy(() => import("./DesktopAccountDialog").then((module) => ({ default: module.DesktopAccountDialog })));
const DRAFT_AUTOSAVE_DELAY_MS = 600;
const HOME_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

interface AppProps {
  adapter?: ProductAdapter;
  lifecycleApi?: LifecycleApi;
  workflowApi?: WorkflowApi;
  initialSnapshot?: WorkspaceSnapshot;
  authUser?: AuthUser;
  initialWorkspaceAccess?: WorkspaceAccess;
  onSignOut?(): Promise<void>;
  onConnectGoogle?(): void;
}

interface DesktopSaveCandidate {
  sessionId: string;
  projectId: string;
  serialized: string;
  snapshot: WorkspaceSnapshot;
}

// eslint-disable-next-line react-refresh/only-export-components -- acceptance boundary is unit-tested without rendering the app entrypoint
export function rendererAcceptanceSnapshot(mode: string, url: URL): WorkspaceSnapshot | undefined {
  if (mode !== "renderer-acceptance") return undefined;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
  return url.searchParams.has("rendererSpike") ? createRendererSpikeSnapshot() : undefined;
}

function rendererSpikeSnapshot(): WorkspaceSnapshot | undefined {
  if (typeof window === "undefined") return undefined;
  return rendererAcceptanceSnapshot(import.meta.env.MODE, new URL(window.location.href));
}

// eslint-disable-next-line react-refresh/only-export-components -- acceptance boundary is unit-tested without rendering the app entrypoint
export function rendererAcceptanceWorkspaceAccess(mode: string, url: URL): WorkspaceAccess | undefined {
  const snapshot = rendererAcceptanceSnapshot(mode, url);
  if (snapshot === undefined) return undefined;
  return {
    projectId: snapshot.projectId,
    actor: { actorId: "renderer-acceptance", email: "renderer-acceptance@loopback.invalid", displayName: "Renderer Acceptance" },
    role: "owner",
    capabilities: { read: true, edit: true, comment: true, manageMembers: true },
  };
}

function initialWorkspaceView(): WorkspaceView {
  if (typeof window === "undefined") return "canvas";
  if (isCanvasDesktop()) return "canvas";
  return new URLSearchParams(window.location.search).get("view") === "workflow" ? "workflow" : "canvas";
}

// eslint-disable-next-line react-refresh/only-export-components -- prompt routing has direct regression coverage
export function recommendedPreset(intent: string): EntryPreset | undefined {
  const normalized = intent.toLowerCase();
  if (diagramTypeForIntent(intent) !== undefined || normalized.includes("diagram")) return "custom";
  if (normalized.includes("mobile") || normalized.includes("ios") || normalized.includes("android") || /手机|移动端|安卓|小程序/u.test(intent)) return "mobile";
  if (normalized.includes("web") || normalized.includes("dashboard") || normalized.includes("website")) return "web";
  if (/\bapp\b/.test(normalized)) return "mobile";
  if (/网页|网站|页面|界面|设计稿|原型|落地页|仪表盘|\bui\b|\bscreens?\b|\bwireframes?\b|\bmockups?\b|page design/u.test(normalized)) return "web";
  if (intent.includes("图")) return "custom";
  return undefined;
}

// eslint-disable-next-line react-refresh/only-export-components -- edit targets are checked before either local or queued generation
export function scopedPromptTargetError(state: WorkspaceState): string | undefined {
  if (state.promptScope !== "prototype" && state.promptScope !== "page" && state.promptScope !== "selection") return undefined;
  const selected = currentPrototype(state);
  if (selected === undefined) return "Select an artifact before asking Canvas to edit it.";
  if (selected.status !== "draft" && selected.status !== "kept") return "Wait for the selected artifact to finish generating before editing it.";
  if (state.promptScope === "prototype") return undefined;
  if (isHtmlPrototype(selected)) return "Choose the whole App scope to edit HTML source.";
  const page = selected.kind === "mobile" || selected.kind === "web"
    ? selected.pages.find((candidate) => candidate.id === (state.selection.pageId ?? selected.activePageId))
    : undefined;
  if (state.promptScope === "page" || selected.kind === "mobile" || selected.kind === "web") {
    if (page === undefined) return "Select an existing page before asking Canvas to edit it.";
  }
  if (state.promptScope === "selection") {
    const nodes = page?.nodes ?? (selected.kind === "diagram" || selected.kind === "blank" ? selected.nodes : []);
    if (state.selection.nodeIds.length === 0 || state.selection.nodeIds.some((id) => !nodes.some((node) => node.id === id))) {
      return "Select existing objects before asking Canvas to edit the selection.";
    }
  }
  return undefined;
}

// eslint-disable-next-line react-refresh/only-export-components -- candidate scope is verified independently from asynchronous UI loading
export function artifactRevisionCandidateTargets(candidate: CandidateSet, task: AgentTask | undefined): string[] | undefined {
  if (task?.id !== candidate.taskId) return undefined;
  const projection = task.selectionProjection;
  return projection.allowedOperationTypes.length > 0 && projection.allowedOperationTypes.every((operation) => operation === "replaceArtifactRevision")
    ? projection.selectedElementIds
    : undefined;
}

function afterNextPaint(callback: () => void): void {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") callback();
  else window.requestAnimationFrame(() => callback());
}

// eslint-disable-next-line react-refresh/only-export-components -- navigation safety is unit-tested independently from the browser hook
export function shouldWarnBeforeWorkspaceUnload(state: Pick<WorkspaceState, "stage" | "syncStatus">): boolean {
  return state.stage === "workspace" && state.syncStatus !== "saved";
}

export function IntentEntry({
  state,
  dispatch,
  onCreate,
  onOpenSession,
  onOpenWorkflow,
  authUser,
  onSignOut,
  sessions,
  activeSessionId,
  onNewSession,
  onOpenSettings,
  modelConfigured,
  onConnectGoogle,
  sessionsLoading = false,
  sessionsMessage,
  onReloadSessions,
  loadSessionPreview,
  openingSession = false,
  images = [], onImagesChange, onImagesBusyChange, imageUpload, imagesBusy = false,
  purpose = "auto", onPurposeChange,
}: {
  state: ReturnType<typeof createInitialWorkspaceState>;
  dispatch: Dispatch<Parameters<typeof workspaceReducer>[1]>;
  onCreate(event: FormEvent<HTMLFormElement>): void;
  onOpenSession(sessionId?: string): void;
  onOpenWorkflow?(): void;
  authUser?: AuthUser;
  onSignOut?(): Promise<void>;
  sessions?: Array<Pick<DesktopSessionSummary, "sessionId" | "title" | "updatedAt" | "prototypeCount">>;
  activeSessionId?: string;
  onNewSession?(): void;
  onOpenSettings?(): void;
  modelConfigured?: boolean;
  onConnectGoogle?(): void;
  sessionsLoading?: boolean;
  sessionsMessage?: string;
  onReloadSessions?(): void;
  loadSessionPreview?(sessionId: string): Promise<WorkspaceSnapshot | undefined>;
  openingSession?: boolean;
  images?: GenerationImageAttachment[];
  onImagesChange?(images: GenerationImageAttachment[]): void;
  onImagesBusyChange?(busy: boolean): void;
  imageUpload?: GenerationImageAttachmentsProps["upload"];
  imagesBusy?: boolean;
  purpose?: GenerationPurposeChoice;
  onPurposeChange?(purpose: GenerationPurposeChoice): void;
}) {
  const hasSession = state.prototypes.length > 0;
  const failedInitialGeneration = state.boardId !== undefined && state.boardRevision === undefined
    && state.busyGenerationIds.length === 0 && hasSession && state.prototypes.every((prototype) => prototype.status === "failed");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  const workspaceOwner = authUser?.displayName ?? "Personal";
  const recentCreatedAt = state.history.at(-1)?.createdAt;
  const availableSessions = sessions ?? (hasSession && state.projectId !== undefined ? [{
    sessionId: state.projectId,
    projectId: state.projectId,
    title: state.projectName,
    updatedAt: recentCreatedAt ?? "",
    prototypeCount: state.prototypes.length,
    conversationCount: state.conversations.length,
    localRevision: 0,
  }] : []);
  const normalizedQuery = sessionQuery.trim().toLowerCase();
  const matchingSessions = availableSessions.filter((session) => session.title.toLowerCase().includes(normalizedQuery));
  const newSession = () => {
    onNewSession?.();
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };
  return (
    <main className="home-shell antialiased">
      <a className="skip-link" href="#home-main">Skip to main content</a>
      <aside className="session-sidebar">
        <header className="brand-lockup">
          <span className="brand-symbol"><CanvasBrandIcon size={36} /></span>
          <span><span className="brand-title"><strong>Canvas</strong><span className="brand-version" aria-label={`Canvas version ${canvasVersion}`}>v{canvasVersion}</span></span><small>Agent workspace</small></span>
        </header>
        <div className="session-actions">
          <label className="session-search"><Search size={15} /><input type="search" name="session-search" autoComplete="off" value={sessionQuery} onChange={(event) => setSessionQuery(event.target.value)} placeholder="Search…" aria-label="Search sessions" /></label>
          <button className="new-session" type="button" aria-label="New session" title="New session" disabled={openingSession} onClick={newSession}><Plus size={17} /></button>
        </div>
        <div className="session-heading"><History size={14} /><span>Recent canvases</span></div>
        <div className="session-list">
          {matchingSessions.map((session) => <button className="session-card" type="button" key={session.sessionId} disabled={openingSession} aria-current={session.sessionId === activeSessionId ? "page" : undefined} onClick={() => onOpenSession(session.sessionId)}><strong>{session.title}</strong><span>{session.prototypeCount} prototype{session.prototypeCount === 1 ? "" : "s"}</span></button>)}
          {sessionsLoading ? <p role="status">Loading canvases…</p> : matchingSessions.length === 0 ? <p>{availableSessions.length > 0 ? "No sessions match this search." : sessionsMessage === undefined ? "No sessions yet. Start with a prompt." : "The canvas list is unavailable."}</p> : null}
          {sessionsMessage === undefined ? null : <div role="alert"><p>{sessionsMessage}</p>{onReloadSessions === undefined ? null : <button type="button" onClick={onReloadSessions}>Try again</button>}</div>}
          {openingSession ? <p role="status">Opening canvas…</p> : null}
        </div>
        <nav className="home-navigation" aria-label="Workspace sections">
          <button type="button" disabled title="No shared canvases yet"><Users size={15} /><span>Shared with me</span></button>
          <button type="button" disabled={!hasSession} onClick={() => onOpenSession(activeSessionId)}><LayoutDashboard size={15} /><span>All canvases</span></button>
          <button type="button" disabled={!hasSession} onClick={() => onOpenSession(activeSessionId)}><Package size={15} /><span>Deliverables</span></button>
          <button type="button" disabled={state.projectId === undefined || onOpenWorkflow === undefined} title={onOpenWorkflow === undefined ? "Automations require the connected server runtime" : undefined} onClick={onOpenWorkflow}><GitBranch size={15} /><span>Automations</span></button>
          {onOpenSettings === undefined ? null : <button type="button" onClick={onOpenSettings}><Settings2 size={15} /><span>Model settings{modelConfigured === false ? " · Setup required" : ""}</span></button>}
        </nav>
        {authUser === undefined
          ? onConnectGoogle === undefined ? null : <button className="session-google-connect" type="button" onClick={onConnectGoogle}><span>G</span><div><strong>Continue with Google</strong><small>Optional · sessions stay local</small></div><ArrowUpRight size={14} /></button>
          : <div className="session-account"><span>{authUser.displayName.slice(0, 1)}</span><div><strong>{authUser.displayName}</strong><small>{authUser.email}</small></div><button type="button" onClick={() => void onSignOut?.()} aria-label="Sign out"><LogOut size={14} /></button></div>}
      </aside>
      <section className="home-main" id="home-main">
        <div className="home-intro">
          <h1>Start your Canvas workspace</h1>
          <p>Describe the outcome. Canvas coordinates the work and turns the result into an editable workspace.</p>
        </div>
        <form className="home-composer" onSubmit={onCreate}>
          <textarea ref={composerRef} required name="creation-prompt" autoComplete="off" rows={1} value={state.intent} onChange={(event) => dispatch({ type: "setIntent", value: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.currentTarget.form?.requestSubmit(); }} placeholder="Tell Canvas what you need to get done…" aria-label="Creation prompt" />
          {onPurposeChange === undefined ? null : <GenerationPurposeControl value={purpose} onChange={onPurposeChange} disabled={openingSession} />}
          <button type="submit" disabled={state.intent.trim() === "" || openingSession || imagesBusy} aria-label="Create session"><span>Enter</span><ArrowUpRight size={17} /></button>
          {onImagesChange === undefined ? null : <GenerationImageAttachments images={images} onChange={onImagesChange} onBusyChange={onImagesBusyChange} upload={imageUpload} disabled={openingSession} pasteTargetRef={composerRef} />}
        </form>
        <div className="prompt-starters">
          <div className="prompt-examples">
            {["Compare AI coding agents", "Visualize multi-agent orchestration", "Explain ReAct loop failure modes", "Design an MCP server integration", "Map permission trust tiers"].map((example) => <button type="button" key={example} onClick={() => dispatch({ type: "setIntent", value: example })}><Sparkles size={13} />{example}</button>)}
          </div>
        </div>
        <section className="home-recent" aria-labelledby="home-recent-title">
          <header><h2 id="home-recent-title">Recent</h2><span>{availableSessions.length === 0 ? "No canvases" : `${availableSessions.length} canvas${availableSessions.length === 1 ? "" : "es"}`}</span></header>
          {availableSessions.length > 0 ? <div className="home-recent-grid">{availableSessions.slice(0, 6).map((session) => <button className="home-recent-card" type="button" key={session.sessionId} disabled={openingSession} onClick={() => onOpenSession(session.sessionId)}>
            <CanvasThumbnail key={`${session.sessionId}:${session.updatedAt}`} sessionId={session.sessionId} title={session.title} prototypeCount={session.prototypeCount} prototypes={!failedInitialGeneration && session.sessionId === (activeSessionId ?? state.boardId ?? state.projectId) ? state.prototypes : undefined} loadSessionPreview={loadSessionPreview} />
            <span className="recent-card-copy"><strong>{session.title}</strong><small>{session.prototypeCount} editable surface{session.prototypeCount === 1 ? "" : "s"}</small><span className="recent-card-owner"><i>{workspaceOwner.slice(0, 1).toUpperCase()}</i><span>{workspaceOwner}</span>{session.updatedAt === "" ? null : <time dateTime={session.updatedAt}>{HOME_DATE_FORMATTER.format(new Date(session.updatedAt))}</time>}</span></span>
          </button>)}</div> : <p>New canvases will appear here after your first agent run.</p>}
        </section>
      </section>
    </main>
  );
}

export function App(props: AppProps) {
  if (!isCanvasDesktop() && props.authUser !== undefined && props.initialWorkspaceAccess?.actor.actorId !== props.authUser.actorId) {
    return <main className="session-loading">Checking workspace access…</main>;
  }
  const scope = isCanvasDesktop() ? "desktop" : JSON.stringify([props.authUser?.actorId ?? null, props.initialWorkspaceAccess?.projectId ?? null]);
  const initialSnapshot = !isCanvasDesktop() && props.authUser !== undefined && props.initialSnapshot?.projectId !== props.initialWorkspaceAccess?.projectId ? undefined : props.initialSnapshot;
  return <AccountWorkspace key={scope} {...props} initialSnapshot={initialSnapshot} />;
}

// eslint-disable-next-line react-refresh/only-export-components -- shared request metadata is tested without mounting the asynchronous task monitor
export function prototypeEditSelection(selected: Prototype, selection: WorkspaceState["selection"]): { pageId?: string; semanticObjectIds: string[] } {
  if (isHtmlPrototype(selected)) return { semanticObjectIds: [] };
  const pageId = selection.pageId ?? (selected.kind === "mobile" || selected.kind === "web" ? selected.activePageId : undefined);
  return { ...(pageId === undefined ? {} : { pageId }), semanticObjectIds: selection.nodeIds };
}

function AccountWorkspace({ adapter: injectedAdapter, lifecycleApi: injectedLifecycleApi, workflowApi, initialSnapshot, authUser, initialWorkspaceAccess, onSignOut, onConnectGoogle }: AppProps) {
  const accountActorId = authUser?.actorId;
  const accountProjectId = initialWorkspaceAccess?.projectId;
  const webProjectId = accountActorId === undefined ? accountProjectId ?? "project-demo" : accountProjectId!;
  const usesWebCanvases = authUser !== undefined && !isCanvasDesktop() && injectedAdapter === undefined;
  const [webConnection, setWebConnection] = useState(() => ({
    adapter: createHttpProductAdapter({ projectId: webProjectId, boardId: typeof window === "undefined" ? undefined : new URL(window.location.href).searchParams.get("canvasId") ?? undefined }),
    manualLoad: false,
  }));
  const canvasSessions = useMemo(() => createCanvasSessionsClient(webProjectId), [webProjectId]);
  const loadSessionPreview = useCallback(async (sessionId: string): Promise<WorkspaceSnapshot | undefined> => {
    if (isCanvasDesktop()) return (await window.canvasDesktop!.sessions.read(sessionId))?.snapshot;
    if (usesWebCanvases) return createHttpProductAdapter({ projectId: webProjectId, boardId: sessionId }).loadWorkspace();
    return undefined;
  }, [usesWebCanvases, webProjectId]);
  const [webSessions, setWebSessions] = useState<CanvasSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(usesWebCanvases);
  const [sessionsMessage, setSessionsMessage] = useState<string>();
  const [navigationMessage, setNavigationMessage] = useState<string>();
  const [openingSession, setOpeningSession] = useState(false);
  const canvasListRequest = useRef(0);
  const canvasNavigationRequest = useRef(0);
  const [desktopAccountState, setDesktopAccountState] = useState<DesktopAccountState>();
  const effectiveAuthUser = authUser ?? desktopAccountState?.account;
  const browserModels = useMemo(() => createBrowserModelConnectionClient(fetch, { development: import.meta.env.DEV }), []);
  const browserCopilotApi = useMemo(() => createGitHubCopilotClient(), []);
  const copilotApi = isCanvasDesktop() ? window.canvasDesktop!.copilot : browserCopilotApi;
  const [copilotAccountState, setCopilotAccountState] = useState<{ actorId: string; state: GitHubCopilotState }>();
  const copilotState = copilotAccountState?.actorId === effectiveAuthUser?.actorId ? copilotAccountState?.state : undefined;
  const setCopilotState = useCallback((value: GitHubCopilotState | undefined) => {
    setCopilotAccountState(value === undefined || effectiveAuthUser === undefined ? undefined : { actorId: effectiveAuthUser.actorId, state: value });
  }, [effectiveAuthUser]);
  const [copilotCallback, setCopilotCallback] = useState<GitHubCopilotCallback | undefined>(() => {
    if (typeof window === "undefined" || isCanvasDesktop()) return undefined;
    const url = new URL(window.location.href);
    try { return readGitHubCopilotCallback(url, window.sessionStorage).callback; }
    catch { return readGitHubCopilotCallback(url).callback; }
  });
  const copilotSelected = effectiveAuthUser !== undefined && copilotState?.enabled === true && copilotState.connection.authorized && copilotState.connection.selected && Boolean(copilotState.connection.model?.trim());
  browserModels.setAccountEnabled(authUser !== undefined);
  const modelApi = isCanvasDesktop() ? window.canvasDesktop!.models : browserModels;
  const adapter = useMemo(
    () => injectedAdapter ?? (isCanvasDesktop()
      ? createDesktopProductAdapter(window.canvasDesktop!)
      : accountActorId === undefined
        ? createLlmProductAdapter({
            connection: () => browserModels.generationConnection(),
            endpoint: import.meta.env.DEV ? "/api/dev/prototype-generation" : "/api/local/prototype-generation",
          })
        : webConnection.adapter),
    [accountActorId, browserModels, injectedAdapter, webConnection],
  );
  const lifecycleApi = useMemo(() => injectedLifecycleApi ?? createLifecycleApi(), [injectedLifecycleApi]);
  const rendererSnapshot = useMemo(() => rendererSpikeSnapshot(), []);
  const initial = initialSnapshot ?? rendererSnapshot;
  const [state, dispatch] = useReducer(workspaceReducer, initial, createInitialWorkspaceState);
  const [entryImages, setEntryImages] = useState<GenerationImageAttachment[]>([]), [entryImagesBusy, setEntryImagesBusy] = useState(false);
  const [entryPurpose, setEntryPurpose] = useState<GenerationPurposeChoice>("auto");
  useEffect(() => {
    if (accountActorId === undefined || accountProjectId === undefined || isCanvasDesktop()) return;
    return () => {
      canvasListRequest.current += 1;
      canvasNavigationRequest.current += 1;
      try { clearWorkspaceBrowserCache(accountProjectId, window.localStorage); } catch { /* Storage may be unavailable. */ }
      try { preserveGitHubCopilotSettingsIntent(window.sessionStorage, false); } catch { /* Storage may be unavailable. */ }
    };
  }, [accountActorId, accountProjectId]);
  const failedInitialGeneration = state.boardId !== undefined && state.boardRevision === undefined
    && state.busyGenerationIds.length === 0 && state.prototypes.length > 0 && state.prototypes.every((prototype) => prototype.status === "failed");
  const pendingCanvasChanges = state.busyGenerationIds.length > 0 || state.boardId !== undefined && state.syncStatus !== "saved" && !failedInitialGeneration;
  const workflows = useMemo(() => workflowApi ?? createWorkflowApi((path, init) => fetch(typeof path === "string" ? withBoardScope(path, usesWebCanvases ? state.boardId : undefined) : path, init)), [workflowApi, usesWebCanvases, state.boardId]);
  const uploadGenerationImage = useCallback((file: File) => workflows.uploadImage(webProjectId, file, nextClientId("generation-image")), [workflows, webProjectId]);
  const reloadCanvasSessions = useCallback(() => {
    const request = ++canvasListRequest.current;
    return canvasSessions.list().then((sessions) => {
      if (request === canvasListRequest.current) {
        setWebSessions(sessions);
        setSessionsMessage(undefined);
      }
    }, (error: unknown) => {
      if (request === canvasListRequest.current) setSessionsMessage(error instanceof Error ? error.message : "Canvases could not be loaded.");
    }).finally(() => {
      if (request === canvasListRequest.current) setSessionsLoading(false);
    });
  }, [canvasSessions]);
  useEffect(() => {
    if (!usesWebCanvases || state.stage !== "entry") return;
    void reloadCanvasSessions();
    return () => { canvasListRequest.current += 1; };
  }, [usesWebCanvases, state.stage, reloadCanvasSessions]);
  const [operator, dispatchOperator] = useReducer(operatorReducer, initialOperatorState);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(initialWorkspaceView);
  const [generationInteractions, setGenerationInteractions] = useState<PendingGenerationInteraction[]>([]);
  const cancellingInteractions = useRef(new Set<string>());
  const answeredTaskInteractions = useRef(new Set<string>());
  const taskMonitors = useRef(new Map<string, AbortController>());
  const candidateApplyRequest = useRef(0);
  const candidateApplyInFlight = useRef<number | undefined>(undefined);
  useEffect(() => () => { candidateApplyRequest.current += 1; candidateApplyInFlight.current = undefined; }, [adapter]);
  const receiveGenerationInteraction = (placeholderId: string, interaction: GenerationInteraction) => {
    setWorkspaceView("canvas");
    setGenerationInteractions((current) => [...current.filter((pending) => pending.interaction.id !== interaction.id), { placeholderId, interaction }]);
  };
  const respondToGenerationInteraction = async (id: string, response: GenerationInteractionResponse) => {
    if (adapter.respondToGenerationInteraction === undefined) throw new Error("This connection cannot answer generation requests.");
    await adapter.respondToGenerationInteraction(id, response);
    if (generationInteractions.some((pending) => pending.interaction.id === id && pending.taskId !== undefined)) answeredTaskInteractions.current.add(id);
    setGenerationInteractions((current) => current.filter((pending) => pending.interaction.id !== id));
  };
  useEffect(() => {
    const ended = generationInteractions.filter((pending) => pending.placeholderId !== undefined && !state.busyGenerationIds.includes(pending.placeholderId) && !cancellingInteractions.current.has(pending.interaction.id));
    if (ended.length === 0) return;
    const ids = new Set(ended.map((pending) => pending.interaction.id));
    for (const id of ids) cancellingInteractions.current.add(id);
    void Promise.allSettled(ended.map((pending) => adapter.respondToGenerationInteraction?.(pending.interaction.id, { kind: "cancel" }))).then(() => {
      setGenerationInteractions((current) => current.filter((pending) => !ids.has(pending.interaction.id)));
      for (const id of ids) cancellingInteractions.current.delete(id);
    });
  }, [adapter, generationInteractions, state.busyGenerationIds]);
  useEffect(() => {
    const monitors = taskMonitors.current;
    return () => { for (const controller of monitors.values()) controller.abort(); monitors.clear(); };
  }, [adapter]);
  const [projectContext, setProjectContext] = useState<ProjectContextRevision>();
  const [projectMemoryStatus, setProjectMemoryStatus] = useState<ProjectMemoryStatus>("idle");
  const [projectMemoryMessage, setProjectMemoryMessage] = useState<string>();
  const [canvasOrganizationPending, setCanvasOrganizationPending] = useState(false);
  const [canvasOrganizationMessage, setCanvasOrganizationMessage] = useState<string>();
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccess | undefined>(initialWorkspaceAccess);
  const [workspaceAccessMessage, setWorkspaceAccessMessage] = useState<string>();
  const [desktopSessions, setDesktopSessions] = useState<DesktopSessionSummary[]>([]);
  const [activeDesktopSessionId, setActiveDesktopSessionId] = useState<string>();
  const [modelSettingsOpen, setModelSettingsOpen] = useState(copilotCallback !== undefined);
  const [modelConfigured, setModelConfigured] = useState<boolean>();
  const modelSettingsRequest = useRef(0);
  const effectiveModelConfigured = copilotSelected || modelConfigured;
  const onCopilotChanged = useCallback((value: GitHubCopilotState | undefined) => {
    setCopilotState(value);
    if (!isCanvasDesktop()) return;
    const request = ++modelSettingsRequest.current;
    void window.canvasDesktop!.models.getSettings().then((settings) => { if (request === modelSettingsRequest.current) setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== ""); }, () => { if (request === modelSettingsRequest.current) setModelConfigured(false); });
  }, [setCopilotState]);
  const [desktopAccountOpen, setDesktopAccountOpen] = useState(false);
  const openModelSettings = useCallback(() => {
    setCopilotCallback(undefined);
    setDesktopAccountOpen(false);
    setModelSettingsOpen(true);
  }, []);
  const openDesktopAccount = useCallback(() => {
    setModelSettingsOpen(false);
    setDesktopAccountOpen(true);
  }, []);
  const activeDesktopProjectId = useRef<string | undefined>(undefined);
  const lastPersistedDesktopSnapshot = useRef<string | undefined>(undefined);
  const scheduledDesktopSnapshot = useRef<string | undefined>(undefined);
  const latestDesktopSave = useRef<DesktopSaveCandidate | undefined>(undefined);
  const desktopSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const desktopSessionLoadRequest = useRef(0);
  const warnBeforeWorkspaceUnload = !isCanvasDesktop() && shouldWarnBeforeWorkspaceUnload(state);
  const invalidateCanvasNavigation = useCallback(() => {
    candidateApplyRequest.current += 1;
    candidateApplyInFlight.current = undefined;
    for (const controller of taskMonitors.current.values()) controller.abort();
    taskMonitors.current.clear();
    answeredTaskInteractions.current.clear();
    setGenerationInteractions([]);
    dispatchOperator({ type: "context", boardId: "" });
    setCanvasOrganizationPending(false);
    setCanvasOrganizationMessage(undefined);
    setProjectContext(undefined);
    setProjectMemoryStatus("idle");
    setProjectMemoryMessage(undefined);
    return ++canvasNavigationRequest.current;
  }, []);
  const desktopBridge = typeof window === "undefined" ? undefined : window.canvasDesktop;
  const effectiveSignOut = authUser !== undefined
    ? onSignOut
    : desktopAccountState?.account === undefined || desktopBridge === undefined
      ? undefined
      : async () => { setDesktopAccountState(await desktopBridge.accounts.disconnect()); };
  const effectiveWorkspaceAccess = useMemo<WorkspaceAccess | undefined>(() => (
    workspaceAccess?.projectId === state.projectId ? workspaceAccess : undefined
  ) ?? (
    authUser === undefined && state.projectId !== undefined
      ? {
          projectId: state.projectId,
          actor: effectiveAuthUser === undefined
            ? { actorId: "development-local", email: "local@development.invalid", displayName: "Local Developer" }
            : { actorId: effectiveAuthUser.actorId, email: effectiveAuthUser.email, displayName: effectiveAuthUser.displayName },
          role: "owner",
          capabilities: { read: true, edit: true, comment: true, manageMembers: true },
        }
      : undefined
  ), [authUser, effectiveAuthUser, state.projectId, workspaceAccess]);

  const persistDesktopSession = useCallback((candidate: DesktopSaveCandidate): Promise<void> => {
    const desktop = window.canvasDesktop;
    if (desktop === undefined) return Promise.resolve();
    if (
      candidate.serialized === lastPersistedDesktopSnapshot.current
      || candidate.serialized === scheduledDesktopSnapshot.current
    ) return desktopSaveQueue.current;
    scheduledDesktopSnapshot.current = candidate.serialized;
    const operation = desktopSaveQueue.current.catch(() => undefined).then(async () => {
      await desktop.sessions.save({ sessionId: candidate.sessionId, snapshot: candidate.snapshot });
      const sessions = await desktop.sessions.list();
      lastPersistedDesktopSnapshot.current = candidate.serialized;
      if (scheduledDesktopSnapshot.current === candidate.serialized) scheduledDesktopSnapshot.current = undefined;
      setDesktopSessions(sessions);
    }).catch((error: unknown) => {
      if (scheduledDesktopSnapshot.current === candidate.serialized) scheduledDesktopSnapshot.current = undefined;
      throw error;
    });
    desktopSaveQueue.current = operation;
    return operation;
  }, []);

  const flushDesktopSession = useCallback(async (): Promise<void> => {
    const candidate = latestDesktopSave.current;
    if (candidate !== undefined) await persistDesktopSession(candidate);
    await desktopSaveQueue.current;
  }, [persistDesktopSession]);

  useEffect(() => window.canvasDesktop?.lifecycle.onBeforeClose(flushDesktopSession), [flushDesktopSession]);

  useEffect(() => {
    let active = true;
    const request = ++modelSettingsRequest.current;
    void modelApi.getSettings().then((settings) => {
      if (active && request === modelSettingsRequest.current) setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== "");
    }, () => { if (active && request === modelSettingsRequest.current) setModelConfigured(false); });
    return () => { active = false; modelSettingsRequest.current += 1; };
  }, [effectiveAuthUser, modelApi]);

  useEffect(() => {
    if (effectiveAuthUser === undefined) return;
    let active = true;
    void copilotApi.getConnection().then((value) => { if (active) onCopilotChanged(value); }, () => { if (active) onCopilotChanged(undefined); });
    return () => { active = false; };
  }, [effectiveAuthUser, copilotApi, onCopilotChanged]);

  useEffect(() => {
    if (typeof window === "undefined" || isCanvasDesktop() || copilotCallback === undefined) return;
    try { preserveGitHubCopilotSettingsIntent(window.sessionStorage, "settings" in copilotCallback && effectiveAuthUser === undefined); } catch { /* Storage can be disabled. */ }
  }, [copilotCallback, effectiveAuthUser]);

  useEffect(() => {
    if (typeof window === "undefined" || isCanvasDesktop()) return;
    const current = new URL(window.location.href);
    const { cleanUrl } = readGitHubCopilotCallback(current);
    if (cleanUrl.href !== current.href) window.history.replaceState(window.history.state, "", cleanUrl);
  }, []);

  useEffect(() => {
    const desktop = window.canvasDesktop;
    if (desktop === undefined) return;
    let active = true;
    void desktop.accounts.getState().then((state) => { if (active) setDesktopAccountState(state); }, () => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (state.stage !== "workspace") return;
    url.searchParams.set("view", workspaceView);
    window.history.replaceState(window.history.state, "", url);
  }, [state.stage, workspaceView]);

  useEffect(() => {
    if (typeof window === "undefined" || !warnBeforeWorkspaceUnload) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [warnBeforeWorkspaceUnload]);

  useEffect(() => {
    if (typeof window === "undefined" || state.stage !== "entry" || state.prototypes.length === 0) return;
    const requestedView = new URLSearchParams(window.location.search).get("view");
    if (requestedView === "canvas" || requestedView === "workflow") dispatch({ type: "openSession" });
  }, [state.prototypes.length, state.stage]);

  useEffect(() => {
    if (
      state.projectId === undefined
      || initialWorkspaceAccess?.projectId === state.projectId
      || authUser === undefined
    ) return;
    let active = true;
    void loadWorkspaceAccess(state.projectId).then((access) => {
      if (!active) return;
      setWorkspaceAccess(access);
      setWorkspaceAccessMessage(undefined);
    }, (error: unknown) => {
      if (!active) return;
      setWorkspaceAccess(undefined);
      setWorkspaceAccessMessage(error instanceof Error ? error.message : "Workspace access could not be loaded.");
    });
    return () => { active = false; };
  }, [authUser, initialWorkspaceAccess?.projectId, state.projectId]);

  const reloadProjectContext = useCallback(() => {
    setProjectMemoryStatus("loading");
    setProjectMemoryMessage(undefined);
    void adapter.loadProjectContext().then((context) => {
      setProjectContext(context);
      setProjectMemoryStatus("saved");
    }, (error: unknown) => {
      setProjectMemoryStatus("error");
      setProjectMemoryMessage(error instanceof Error ? error.message : "Project Memory could not be loaded.");
    });
  }, [adapter]);

  useEffect(() => {
    if (state.stage !== "workspace" || state.projectId === undefined || state.contextRevisionId === undefined) return;
    if (projectContext?.id === state.contextRevisionId) return;
    let active = true;
    void adapter.loadProjectContext().then((context) => {
      if (!active) return;
      setProjectContext(context);
      setProjectMemoryStatus("saved");
      setProjectMemoryMessage(undefined);
    }, (error: unknown) => {
      if (!active) return;
      setProjectMemoryStatus("error");
      setProjectMemoryMessage(error instanceof Error ? error.message : "Project Memory could not be loaded.");
    });
    return () => { active = false; };
  }, [adapter, projectContext?.id, state.contextRevisionId, state.projectId, state.stage]);

  useEffect(() => {
    if (state.boardId !== undefined) dispatchOperator({ type: "context", boardId: state.boardId });
  }, [state.boardId]);

  useEffect(() => {
    if (initialSnapshot !== undefined || rendererSnapshot !== undefined) return;
    const desktop = window.canvasDesktop;
    if (desktop !== undefined) {
      let active = true;
      const requestId = ++desktopSessionLoadRequest.current;
      void desktop.sessions.list().then(async (sessions) => {
        if (!active || requestId !== desktopSessionLoadRequest.current) return;
        setDesktopSessions(sessions);
        const latest = sessions[0];
        if (latest === undefined) return;
        const record = await desktop.sessions.read(latest.sessionId);
        if (!active || requestId !== desktopSessionLoadRequest.current || record === undefined) return;
        activeDesktopProjectId.current = record.projectId;
        const serialized = JSON.stringify(record.snapshot);
        lastPersistedDesktopSnapshot.current = serialized;
        scheduledDesktopSnapshot.current = undefined;
        latestDesktopSave.current = { sessionId: record.sessionId, projectId: record.projectId, serialized, snapshot: record.snapshot };
        setActiveDesktopSessionId(record.sessionId);
        dispatch({ type: "sessionLoaded", snapshot: record.snapshot });
      });
      return () => { active = false; };
    }
    if (usesWebCanvases && webConnection.manualLoad) return;
    let active = true;
    const request = canvasNavigationRequest.current;
    void adapter.loadWorkspace().then((snapshot) => {
      if (!active || request !== canvasNavigationRequest.current) return;
      dispatch({ type: "sessionLoaded", snapshot });
      if (usesWebCanvases && new URL(window.location.href).searchParams.get("view") === "canvas") dispatch({ type: "openSession" });
    }, (error: unknown) => {
      if (active && request === canvasNavigationRequest.current && usesWebCanvases) setNavigationMessage(error instanceof Error ? error.message : "Canvas could not be opened.");
    });
    return () => { active = false; };
  }, [adapter, initialSnapshot, rendererSnapshot, usesWebCanvases, webConnection.manualLoad]);

  useEffect(() => {
    const desktop = window.canvasDesktop;
    if (
      desktop === undefined
      || state.projectId === undefined
      || state.busyGenerationIds.length > 0
    ) return;
    const snapshot: WorkspaceSnapshot = {
      projectId: state.projectId,
      ...(state.boardId === undefined ? {} : { boardId: state.boardId }),
      ...(state.boardRevision === undefined ? {} : { boardRevision: state.boardRevision }),
      ...(state.contextRevisionId === undefined ? {} : { contextRevisionId: state.contextRevisionId }),
      projectName: state.projectName,
      intent: state.intent,
      prototypes: structuredClone(state.prototypes),
      frames: structuredClone(state.frames),
      conversations: structuredClone(state.conversations),
    };
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastPersistedDesktopSnapshot.current) return;
    if (activeDesktopSessionId === undefined || activeDesktopProjectId.current !== state.projectId) {
      activeDesktopProjectId.current = state.projectId;
      setActiveDesktopSessionId(window.crypto.randomUUID());
      return;
    }
    const candidate = { sessionId: activeDesktopSessionId, projectId: state.projectId, serialized, snapshot };
    latestDesktopSave.current = candidate;
    const timer = window.setTimeout(() => {
      void persistDesktopSession(candidate).catch(() => undefined);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeDesktopSessionId, persistDesktopSession, state.boardId, state.boardRevision, state.busyGenerationIds.length, state.contextRevisionId, state.conversations, state.frames, state.intent, state.projectId, state.projectName, state.prototypes]);

  useEffect(() => {
    if (effectiveWorkspaceAccess?.capabilities.edit !== true) return;
    if (state.saveInFlight !== undefined) return;
    const prototypeId = state.pendingSavePrototypeIds.find((id) => !state.saveErrorPrototypeIds.includes(id));
    if (prototypeId === undefined) return;
    const prototype = state.prototypes.find((item) => item.id === prototypeId);
    const editSequence = state.editSequenceByPrototype[prototypeId];
    if (prototype?.artifactRevisionId === undefined || editSequence === undefined) return;
    const timer = window.setTimeout(() => {
      dispatch({ type: "saveDraftStarted", prototypeId, editSequence });
      void adapter.saveDraft(structuredClone(prototype)).then(
        (saved) => dispatch({ type: "saveDraftResolved", prototypeId, editSequence, ...saved }),
        () => dispatch({ type: "saveDraftFailed", prototypeId, editSequence }),
      );
    }, DRAFT_AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [adapter, effectiveWorkspaceAccess, state.editSequenceByPrototype, state.pendingSavePrototypeIds, state.prototypes, state.saveErrorPrototypeIds, state.saveInFlight]);

  const startWorkspace = (intent: string, preset: EntryPreset) => {
    if (openingSession || entryImagesBusy) return;
    if (usesWebCanvases && pendingCanvasChanges) {
      setNavigationMessage("Open the current canvas and finish saving it before starting another canvas.");
      return;
    }
    if (effectiveModelConfigured !== true) {
      openModelSettings();
      return;
    }
    if (intent === "") return;
    candidateApplyRequest.current += 1;
    candidateApplyInFlight.current = undefined;
    const inferredDiagramType = diagramTypeForIntent(intent);
    const placeholderId = nextClientId("prototype");
    const navigationRequest = usesWebCanvases ? invalidateCanvasNavigation() : canvasNavigationRequest.current;
    const anchor = { x: 0, y: 0 };
    const request = {
      intent,
      ...(entryPurpose === "auto" ? {} : { purpose: entryPurpose }),
      ...(entryImages.length === 0 ? {} : { referenceImages: entryImages, imageReferences: generationImageReferences(entryImages) }),
      preset,
      ...(preset !== "custom" ? {} : {
        customOutput: "software-diagram" as const,
        ...(inferredDiagramType === undefined ? {} : { diagramType: inferredDiagramType }),
      }),
      placeholderId,
      anchor,
      onProgress: (phase: GenerationProgressUpdate) => dispatch({ type: "generationProgressed", placeholderId, phase }),
      onInteraction: (interaction: GenerationInteraction) => { if (navigationRequest === canvasNavigationRequest.current) receiveGenerationInteraction(placeholderId, interaction); },
    };
    setWorkspaceView("canvas");
    dispatch({ type: "enterWorkspace", placeholderId, anchor, kind: preset === "custom" ? inferredDiagramType ?? "diagram" : preset });
    let createdCanvasId: string | undefined;
    const create = async () => {
      if (!usesWebCanvases) return adapter.createWorkspace(request);
      const canvas = await canvasSessions.create({ canvasId: window.crypto.randomUUID(), title: intent.trim().slice(0, 42) || "Untitled canvas", intent });
      if (navigationRequest !== canvasNavigationRequest.current) return undefined;
      createdCanvasId = canvas.canvasId;
      const scoped = createHttpProductAdapter({ projectId: webProjectId, boardId: canvas.canvasId });
      setWebConnection({ adapter: scoped, manualLoad: true });
      dispatch({ type: "canvasCreated", placeholderId, projectId: webProjectId, boardId: canvas.canvasId });
      const url = new URL(window.location.href);
      url.searchParams.set("canvasId", canvas.canvasId);
      window.history.replaceState(window.history.state, "", url);
      setWebSessions((sessions) => [canvas, ...sessions.filter((item) => item.canvasId !== canvas.canvasId)]);
      return scoped.createWorkspace(request);
    };
    void create().then(
      (snapshot) => afterNextPaint(() => { if (snapshot !== undefined && navigationRequest === canvasNavigationRequest.current) dispatch({ type: "workspaceLoaded", placeholderId, snapshot }); }),
      (error: unknown) => {
        if (navigationRequest !== canvasNavigationRequest.current) return;
        const message = error instanceof Error ? error.message : "Generation failed.";
        if (usesWebCanvases && createdCanvasId === undefined) {
          dispatch({ type: "newSession" });
          dispatch({ type: "setIntent", value: intent });
          setNavigationMessage(message);
          const url = new URL(window.location.href);
          url.searchParams.delete("view");
          window.history.replaceState(window.history.state, "", url);
        } else dispatch({ type: "workspaceFailed", placeholderId, message });
      },
    );
  };
  const createWorkspace = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const intent = state.intent.trim();
    startWorkspace(intent, entryPurpose === "auto" ? recommendedPreset(intent) ?? "web" : recommendedPreset(intent) === "mobile" ? "mobile" : "web");
  };

  const rejectLifecycle = (error: unknown) => {
    dispatchOperator({
      type: "rejected",
      code: error instanceof LifecycleApiError ? error.code : "agent_request_failed",
      message: error instanceof Error ? error.message : "Canvas Agent request failed.",
    });
  };

  const monitorTask = async (boardId: string, taskId: string) => {
    taskMonitors.current.get(taskId)?.abort();
    const controller = new AbortController();
    taskMonitors.current.set(taskId, controller);
    const seenInteractions = new Set<string>();
    let afterSequence = 0;
    try {
      while (!controller.signal.aborted) {
        const [taskAttempt, events, orchestrationRuns, interactions] = await Promise.all([
          lifecycleApi.getTask(boardId, taskId, controller.signal),
          lifecycleApi.listEvents(boardId, taskId, afterSequence, controller.signal),
          lifecycleApi.listOrchestrationRuns(boardId, taskId, controller.signal),
          loadTaskInteractions(taskId, controller.signal),
        ]);
        controller.signal.throwIfAborted();
        for (const interaction of interactions) seenInteractions.add(interaction.id);
        setGenerationInteractions((current) => replaceTaskInteractions(current, taskId, interactions, answeredTaskInteractions.current));
        if (interactions.length > 0) setWorkspaceView("canvas");
        dispatchOperator({ type: "taskLoaded", taskAttempt });
        dispatchOperator({ type: "eventsLoaded", events: events.events, nextAfterSequence: events.nextAfterSequence, append: true });
        dispatchOperator({ type: "orchestrationRunsLoaded", runs: orchestrationRuns });
        afterSequence = events.nextAfterSequence ?? afterSequence;
        const status = taskAttempt.task.task.status;
        if (status === "ready" || status === "ready_with_partial_candidates") {
          const candidateSets = await lifecycleApi.listCandidateSets(boardId, taskId, controller.signal);
          controller.signal.throwIfAborted();
          dispatchOperator({ type: "candidateSetsLoaded", candidateSets });
          dispatch({
            type: "conversationAdded",
            entry: { id: nextClientId("conversation"), role: "assistant", text: `Canvas Agent prepared ${candidateSets.length} reviewable Candidate${candidateSets.length === 1 ? "" : "s"}.`, createdAt: new Date().toISOString() },
          });
          return;
        }
        if (status === "failed" || status === "timed_out" || status === "cancelled") return;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1_000));
      }
      controller.signal.throwIfAborted();
    } catch (error) {
      if (taskMonitors.current.get(taskId) === controller) throw error;
    } finally {
      if (taskMonitors.current.get(taskId) === controller) {
        taskMonitors.current.delete(taskId);
        setGenerationInteractions((current) => current.filter((pending) => pending.taskId !== taskId));
        for (const id of seenInteractions) answeredTaskInteractions.current.delete(id);
      }
    }
  };

  const submitAgentTask = (
    prompt: string,
    artifactReferences: ArtifactReferencePin[],
    selected: NonNullable<ReturnType<typeof currentPrototype>>,
    imageReferences: GenerationImageReference[] = [],
    purpose?: "design" | "prototype",
  ) => {
    const navigation = canvasNavigationRequest.current;
    const boardId = state.boardId;
    const boardRevision = state.boardRevision;
    const contextRevisionId = state.contextRevisionId;
    const { pageId, semanticObjectIds } = prototypeEditSelection(selected, state.selection);
    const semanticScope = state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection";
    if (
      boardId === undefined
      || boardRevision === undefined
      || contextRevisionId === undefined
      || selected.boardElementId === undefined
      || (semanticScope && selected.artifactRevisionId === undefined)
      || (state.promptScope === "page" && pageId === undefined)
      || (state.promptScope === "selection" && state.selection.nodeIds.length === 0)
    ) return false;
    dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() } });
    dispatchOperator({ type: "context", boardId });
    dispatchOperator({ type: "busy", action: "create" });
    void lifecycleApi.createTask(boardId, {
      capability: semanticScope ? "prototype-edit" : "layout",
      structuredIntent: {
        goal: prompt,
        ...(purpose === undefined ? {} : { purpose }),
        scope: state.promptScope,
        artifactRevisionId: selected.artifactRevisionId,
        pageId,
        semanticObjectIds,
        artifactReferences,
        ...(imageReferences.length === 0 ? {} : { imageReferences }),
      },
      selectionProjection: {
        selectedElementIds: [selected.boardElementId],
        ...(semanticScope ? {
          selectedArtifactRevisionId: selected.artifactRevisionId,
          ...(pageId === undefined ? {} : { selectedPageId: pageId }),
          selectedSemanticObjectIds: semanticObjectIds,
        } : {}),
        pinnedContextRevisionId: contextRevisionId,
        allowedOperationTypes: [semanticScope ? "replaceArtifactRevision" : "transformElements"],
      },
      contextRevisionId,
      baseBoardRevision: boardRevision,
      visibility: "private",
      idempotencyKey: nextClientId("agent-task"),
    }).then(async (created) => {
      if (navigation !== canvasNavigationRequest.current) return;
      dispatchOperator({ type: "taskLoaded", taskAttempt: created });
      await monitorTask(boardId, created.task.task.id);
    }).catch((error: unknown) => { if (navigation === canvasNavigationRequest.current) rejectLifecycle(error); });
    return true;
  };

  const submitPrompt = ({ prompt, artifactReferences, referenceImages = [], purpose }: PromptSubmission) => {
    const navigation = canvasNavigationRequest.current;
    const targetError = scopedPromptTargetError(state);
    if (targetError !== undefined) {
      dispatchOperator({ type: "rejected", code: "invalid_edit_target", message: targetError });
      return;
    }
    const selected = currentPrototype(state);
    if (
      selected !== undefined
      && (state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection")
      && submitAgentTask(prompt, artifactReferences, selected, generationImageReferences(referenceImages), purpose)
    ) return;
    const localEdit = selected !== undefined && (state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection") ? selected : undefined;
    const preset = recommendedPreset(prompt);
    const artifactKind = preset === "mobile" || preset === "web" ? preset : purpose === undefined ? diagramTypeForIntent(prompt) ?? "diagram" : "web";
    const presentation = localEdit === undefined
      ? generationPlaceholderForKind(artifactKind)
      : { label: localEdit.title, size: prototypeSize(localEdit) };
    const selectedSize = selected === undefined ? presentation.size : prototypeSize(selected);
    const placeholderId = nextClientId("prototype");
    const preferredAnchor = selected === undefined
      ? { x: (640 - state.viewport.x) / state.viewport.zoom, y: (300 - state.viewport.y) / state.viewport.zoom }
      : { x: selected.x + selectedSize.width + 96, y: selected.y };
    const anchor = state.promptScope === "generate-here"
      ? preferredAnchor
      : nextAutomaticPrototypeAnchor(state.prototypes, preferredAnchor, presentation.size);
    dispatch({ type: "generationStarted", placeholderId, anchor, label: presentation.label, size: presentation.size });
    void adapter.generate({
      prompt,
      ...(purpose === undefined ? {} : { purpose }),
      ...(localEdit === undefined ? { artifactKind } : {}),
      scope: state.promptScope,
      placeholderId,
      anchor,
      ...(selected === undefined ? {} : { currentPrototype: selected }),
      selectedNodeIds: state.selection.nodeIds,
      pageId: state.selection.pageId ?? ((selected?.kind === "mobile" || selected?.kind === "web") ? selected.activePageId : undefined),
      contextRevisionId: state.contextRevisionId,
      artifactReferences,
      ...(referenceImages.length === 0 ? {} : { referenceImages, imageReferences: generationImageReferences(referenceImages) }),
      onProgress: (phase) => { if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationProgressed", placeholderId, phase }); },
      onInteraction: (interaction) => { if (navigation === canvasNavigationRequest.current) receiveGenerationInteraction(placeholderId, interaction); },
    }).then(
      (prototype) => afterNextPaint(() => { if (navigation === canvasNavigationRequest.current) dispatch({
        ...(localEdit === undefined ? { type: "generationResolved" as const } : { type: "artifactEditResolved" as const, basePrototype: localEdit }),
        placeholderId,
        prototype,
        prompt: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() },
        response: { id: nextClientId("conversation"), role: "assistant", text: localEdit === undefined ? `Created ${prototype.title} as an editable Draft.` : `Updated ${prototype.title}. You can undo this edit.`, createdAt: new Date().toISOString() },
      }); }),
      (error: unknown) => { if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }); },
    );
  };

  const generateVariants = () => {
    const navigation = canvasNavigationRequest.current;
    const selected = currentPrototype(state);
    if (selected === undefined || selected.artifactRevisionId === undefined || state.projectId === undefined) return;
    const size = prototypeSize(selected);
    const planned = [...state.prototypes];
    let preferredAnchor = { x: selected.x + size.width + 96, y: selected.y };
    void (async () => {
      try {
        const { models } = await workflows.listModels(state.projectId!);
        if (navigation !== canvasNavigationRequest.current) return;
        if (models.length < 2) throw new Error("Cross-model variants require at least two enabled models.");
        const variants = models.slice(0, 2).map((model) => {
          const placeholderId = nextClientId("variant");
          const anchor = nextAutomaticPrototypeAnchor(planned, preferredAnchor, size);
          planned.push({ ...selected, id: placeholderId, x: anchor.x, y: anchor.y });
          preferredAnchor = { x: anchor.x + size.width + 96, y: anchor.y };
          dispatch({ type: "generationStarted", placeholderId, anchor, label: `${selected.title} · ${model.displayName}`, size });
          return { model, placeholderId, anchor };
        });
        for (const { model, placeholderId, anchor } of variants) {
          if (navigation !== canvasNavigationRequest.current) return;
          try {
            const prototype = await adapter.generate({
              prompt: `Create an independent ${model.displayName} variant of ${selected.title}`,
              scope: "prototype",
              placeholderId,
              anchor,
              currentPrototype: selected,
              selectedNodeIds: [],
              contextRevisionId: state.contextRevisionId,
              artifactReferences: [],
              createVariant: true,
              modelId: model.modelId,
              variantBaseRevisionId: selected.artifactRevisionId,
              onProgress: (phase) => { if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationProgressed", placeholderId, phase }); },
              onInteraction: (interaction) => { if (navigation === canvasNavigationRequest.current) receiveGenerationInteraction(placeholderId, interaction); },
            });
            if (navigation !== canvasNavigationRequest.current) return;
            afterNextPaint(() => { if (navigation === canvasNavigationRequest.current) dispatch({
              type: "generationResolved",
              placeholderId,
              prototype,
              prompt: { id: nextClientId("conversation"), role: "user", text: `Generate ${model.displayName} variant`, createdAt: new Date().toISOString() },
              response: { id: nextClientId("conversation"), role: "assistant", text: `${prototype.title} is ready on independent ${model.displayName} lineage.`, createdAt: new Date().toISOString() },
            }); });
          } catch (error) {
            if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Variant generation failed." });
          }
        }
      } catch (error) {
        if (navigation === canvasNavigationRequest.current) dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "assistant", text: error instanceof Error ? error.message : "Variant models could not be loaded.", createdAt: new Date().toISOString() } });
      }
    })();
  };

  const keepSelected = () => {
    const selected = currentPrototype(state);
    if (selected === undefined || state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0) return;
    dispatch({ type: "setSyncStatus", status: "saving" });
    void adapter.keep(selected).then(
      (kept) => dispatch({ type: "keepSelected", artifactRevisionId: kept.artifactRevisionId, version: kept.version }),
      () => dispatch({ type: "setSyncStatus", status: "error" }),
    );
  };

  const organizeCanvas = (request: CanvasOrganizationRequest): void => {
    if (canvasOrganizationPending || state.projectId === undefined) return;
    const navigation = canvasNavigationRequest.current;
    setCanvasOrganizationPending(true);
    setCanvasOrganizationMessage(undefined);
    const current: WorkspaceSnapshot = {
      projectId: state.projectId,
      ...(state.boardId === undefined ? {} : { boardId: state.boardId }),
      ...(state.boardRevision === undefined ? {} : { boardRevision: state.boardRevision }),
      ...(state.contextRevisionId === undefined ? {} : { contextRevisionId: state.contextRevisionId }),
      projectName: state.projectName,
      intent: state.intent,
      prototypes: structuredClone(state.prototypes),
      frames: structuredClone(state.frames),
      conversations: structuredClone(state.conversations),
    };
    void adapter.organize(request, current).then((snapshot) => {
      if (navigation !== canvasNavigationRequest.current) return;
      dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
    }, (error: unknown) => {
      if (navigation !== canvasNavigationRequest.current) return;
      setCanvasOrganizationMessage(error instanceof Error ? error.message : "Canvas organization could not be saved.");
      if (error instanceof ProductApiError && error.status === 409) {
        void adapter.loadWorkspace().then((snapshot) => {
          if (navigation === canvasNavigationRequest.current) dispatch({
            type: "workspaceReconciled",
            basePrototypes: state.prototypes,
            snapshot: { ...snapshot, projectName: state.projectName, intent: state.intent, conversations: structuredClone(state.conversations) },
          });
        }, () => undefined);
      }
    }).finally(() => { if (navigation === canvasNavigationRequest.current) setCanvasOrganizationPending(false); });
  };

  const restoreArtifactRevision = async (
    artifactId: string,
    sourceRevisionId: string,
    expectedCurrentRevisionId: string,
  ): Promise<ArtifactRestoreResult> => {
    const navigation = canvasNavigationRequest.current;
    if (
      state.projectId === undefined
      || state.saveInFlight !== undefined
      || state.pendingSavePrototypeIds.length > 0
      || state.hasLocalOnlyChanges
    ) throw new Error("Save or discard local Canvas changes before restoring a historical revision.");
    const current: WorkspaceSnapshot = {
      projectId: state.projectId,
      ...(state.boardId === undefined ? {} : { boardId: state.boardId }),
      ...(state.boardRevision === undefined ? {} : { boardRevision: state.boardRevision }),
      ...(state.contextRevisionId === undefined ? {} : { contextRevisionId: state.contextRevisionId }),
      projectName: state.projectName,
      intent: state.intent,
      prototypes: structuredClone(state.prototypes),
      frames: structuredClone(state.frames),
      conversations: structuredClone(state.conversations),
    };
    dispatch({ type: "setSyncStatus", status: "saving" });
    try {
      const restored = await adapter.restoreArtifactRevision(
        artifactId,
        sourceRevisionId,
        expectedCurrentRevisionId,
        current,
      );
      if (navigation === canvasNavigationRequest.current) dispatch({ type: "workspaceReconciled", snapshot: restored.workspace, basePrototypes: state.prototypes });
      return restored;
    } catch (error) {
      if (navigation === canvasNavigationRequest.current) dispatch({ type: "setSyncStatus", status: "error" });
      throw error;
    }
  };

  const revertSelected = () => {
    const selected = currentPrototype(state);
    if (selected === undefined || state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0) return;
    dispatch({ type: "setSyncStatus", status: "saving" });
    void adapter.discard(selected).then(
      () => dispatch({ type: "revertSelected" }),
      () => dispatch({ type: "setSyncStatus", status: "error" }),
    );
  };

  const previewCandidate = (candidate: CandidateSet) => {
    const navigation = canvasNavigationRequest.current;
    const boardId = state.boardId;
    if (boardId === undefined) return;
    dispatchOperator({ type: "candidateActionBusy", candidateSetId: candidate.id, action: "preview" });
    void lifecycleApi.previewCandidate(boardId, candidate.id).then(
      (preview) => { if (navigation === canvasNavigationRequest.current) dispatchOperator({ type: "candidatePreviewLoaded", candidateSetId: candidate.id, preview }); },
      (error) => { if (navigation === canvasNavigationRequest.current) dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: error instanceof LifecycleApiError ? error.code : "candidate_preview_failed", message: error instanceof Error ? error.message : "Candidate preview failed." }); },
    );
  };

  const applyCandidate = (candidate: CandidateSet) => {
    if (candidateApplyInFlight.current !== undefined) return;
    const boardId = state.boardId;
    if (boardId === undefined) return;
    const task = operator.selected?.task.task;
    if (task?.id !== candidate.taskId || task.boardId !== boardId || task.projectId !== state.projectId) return;
    if (state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0 || state.hasLocalOnlyChanges || state.busyGenerationIds.length > 0) {
      dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: "local_changes_pending", message: "Save or discard local Canvas changes before applying a Candidate." });
      return;
    }
    const targetElementIds = artifactRevisionCandidateTargets(candidate, task);
    const basePrototypes = targetElementIds === undefined ? undefined : structuredClone(state.prototypes.filter((prototype) => prototype.boardElementId !== undefined && targetElementIds.includes(prototype.boardElementId)));
    if (basePrototypes?.length === 0) return;
    const requestId = ++candidateApplyRequest.current;
    candidateApplyInFlight.current = requestId;
    dispatchOperator({ type: "candidateActionBusy", candidateSetId: candidate.id, action: "apply" });
    void lifecycleApi.applyCandidate(boardId, candidate.id, {
      idempotencyKey: nextClientId("candidate-apply"),
      expectedBaseBoardSequence: candidate.baseBoardSequence,
    }).then(async (result) => {
      if (requestId !== candidateApplyRequest.current) return;
      if (result.status === "conflict") {
        dispatchOperator({ type: "candidateConflict", candidateSetId: candidate.id, report: result.report });
        return;
      }
      dispatchOperator({ type: "candidateApplied", candidateSetId: candidate.id, transactionId: result.transactionId, appliedRevisionIds: result.appliedRevisionIds });
      const snapshot = await adapter.loadWorkspace();
      if (requestId !== candidateApplyRequest.current || snapshot.projectId !== state.projectId || snapshot.boardId !== boardId) return;
      const response = { id: nextClientId("conversation"), role: "assistant" as const, text: "Applied the reviewed Candidate to the Canvas.", createdAt: new Date().toISOString() };
      if (basePrototypes !== undefined) dispatch({ type: "artifactRevisionsReconciled", snapshot, basePrototypes, response });
      else {
        dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
        dispatch({ type: "conversationAdded", entry: response });
      }
    }).catch((error) => {
      if (requestId === candidateApplyRequest.current) dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: error instanceof LifecycleApiError ? error.code : "candidate_apply_failed", message: error instanceof Error ? error.message : "Candidate apply failed." });
    }).finally(() => {
      if (candidateApplyInFlight.current === requestId) candidateApplyInFlight.current = undefined;
    });
  };

  const retryAgentTask = () => {
    const navigation = canvasNavigationRequest.current;
    if (operator.selected === undefined || state.boardId === undefined) return;
    dispatchOperator({ type: "busy", action: "retry" });
    void lifecycleApi.retryTask(state.boardId, operator.selected.task.task.id, operator.selected.task.version).then(async (retried) => {
      if (navigation !== canvasNavigationRequest.current) return;
      dispatchOperator({ type: "taskLoaded", taskAttempt: retried });
      await monitorTask(state.boardId!, retried.task.task.id);
    }).catch((error: unknown) => { if (navigation === canvasNavigationRequest.current) rejectLifecycle(error); });
  };

  const cancelAgentTask = () => {
    const navigation = canvasNavigationRequest.current;
    if (operator.selected === undefined || state.boardId === undefined) return;
    dispatchOperator({ type: "busy", action: "cancel" });
    void lifecycleApi.cancelTask(state.boardId, operator.selected.task.task.id, operator.selected.task.version).then(
      (cancelled) => { if (navigation === canvasNavigationRequest.current) dispatchOperator({ type: "taskLoaded", taskAttempt: cancelled }); },
      (error: unknown) => { if (navigation === canvasNavigationRequest.current) rejectLifecycle(error); },
    );
  };

  const inspectAgentArtifact = (runId: string, artifactRef: string) => {
    const navigation = canvasNavigationRequest.current;
    if (operator.taskId === "" || operator.orchestrationArtifacts[artifactRef]?.busy) return;
    dispatchOperator({ type: "orchestrationArtifactBusy", artifactRef });
    void lifecycleApi.readOrchestrationArtifact(operator.boardId, operator.taskId, runId, artifactRef).then(
      (result) => { if (navigation === canvasNavigationRequest.current) dispatchOperator({ type: "orchestrationArtifactLoaded", artifactRef, result }); },
      (error: unknown) => { if (navigation === canvasNavigationRequest.current) dispatchOperator({
        type: "orchestrationArtifactRejected",
        artifactRef,
        code: error instanceof LifecycleApiError ? error.code : "agent_artifact_failed",
        message: error instanceof Error ? error.message : "Agent artifact could not be loaded.",
      }); },
    );
  };

  const saveProjectContext = (draft: ProjectMemoryDraft) => {
    const navigation = canvasNavigationRequest.current;
    if (projectContext === undefined || state.boardRevision === undefined) {
      setProjectMemoryStatus("error");
      setProjectMemoryMessage("Project Memory is not ready to save.");
      return;
    }
    setProjectMemoryStatus("saving");
    setProjectMemoryMessage(undefined);
    void adapter.saveProjectContext({
      ...draft,
      expectedRevisionNumber: projectContext.revisionNumber,
      expectedBoardRevision: state.boardRevision,
      idempotencyKey: nextClientId("project-memory"),
    }).then(async (saved) => {
      if (navigation !== canvasNavigationRequest.current) return;
      const snapshot = await adapter.loadWorkspace();
      if (navigation !== canvasNavigationRequest.current) return;
      setProjectContext(saved);
      dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
      setProjectMemoryStatus("saved");
      setProjectMemoryMessage(`Saved revision ${saved.revisionNumber} and rebound the Canvas.`);
    }).catch(async (error: unknown) => {
      if (navigation !== canvasNavigationRequest.current) return;
      const conflict = error instanceof ProductApiError && error.status === 409;
      setProjectMemoryStatus(conflict ? "conflict" : "error");
      setProjectMemoryMessage(conflict
        ? "Project Memory or the Canvas changed. The latest revision was loaded; review it before saving again."
        : error instanceof Error ? error.message : "Project Memory could not be saved.");
      if (!conflict) return;
      try {
        const [latestContext, latestWorkspace] = await Promise.all([
          adapter.loadProjectContext(),
          adapter.loadWorkspace(),
        ]);
        if (navigation !== canvasNavigationRequest.current) return;
        setProjectContext(latestContext);
        dispatch({ type: "workspaceReconciled", snapshot: latestWorkspace, basePrototypes: state.prototypes });
      } catch {
        if (navigation === canvasNavigationRequest.current) setProjectMemoryMessage("Project Memory changed and the latest revision could not be reloaded.");
      }
    });
  };

  const openSession = (sessionId?: string) => {
    if (usesWebCanvases && sessionId !== undefined) {
      if (openingSession) return;
      if (sessionId === state.boardId && !failedInitialGeneration) {
        setNavigationMessage(undefined);
        setWorkspaceView("canvas");
        dispatch({ type: "openSession" });
        return;
      }
      if (pendingCanvasChanges) {
        setNavigationMessage("Open the current canvas and finish saving it before switching canvases.");
        return;
      }
      const request = invalidateCanvasNavigation();
      const scoped = createHttpProductAdapter({ projectId: webProjectId, boardId: sessionId });
      setOpeningSession(true);
      setNavigationMessage(undefined);
      void scoped.loadWorkspace().then((snapshot) => {
        if (request !== canvasNavigationRequest.current) return;
        setWebConnection({ adapter: scoped, manualLoad: true });
        setProjectContext(undefined);
        setWorkspaceView("canvas");
        dispatch({ type: "newSession" });
        dispatch({ type: "sessionLoaded", snapshot });
        dispatch({ type: "openSession" });
        const url = new URL(window.location.href);
        url.searchParams.set("canvasId", sessionId);
        window.history.replaceState(window.history.state, "", url);
      }, (error: unknown) => {
        if (request === canvasNavigationRequest.current) setNavigationMessage(error instanceof Error ? error.message : "Canvas could not be opened.");
      }).finally(() => { if (request === canvasNavigationRequest.current) setOpeningSession(false); });
      return;
    }
    const desktop = window.canvasDesktop;
    if (desktop === undefined || sessionId === undefined) {
      setWorkspaceView("canvas");
      dispatch({ type: "openSession" });
      return;
    }
    candidateApplyRequest.current += 1;
    candidateApplyInFlight.current = undefined;
    const requestId = ++desktopSessionLoadRequest.current;
    void flushDesktopSession().then(() => desktop.sessions.read(sessionId)).then((record) => {
      if (requestId !== desktopSessionLoadRequest.current || record === undefined) return;
      activeDesktopProjectId.current = record.projectId;
      const serialized = JSON.stringify(record.snapshot);
      lastPersistedDesktopSnapshot.current = serialized;
      scheduledDesktopSnapshot.current = undefined;
      latestDesktopSave.current = { sessionId: record.sessionId, projectId: record.projectId, serialized, snapshot: record.snapshot };
      setActiveDesktopSessionId(record.sessionId);
      setWorkspaceView("canvas");
      dispatch({ type: "sessionLoaded", snapshot: record.snapshot });
      dispatch({ type: "openSession" });
    });
  };

  const newSession = useCallback(() => {
    if (usesWebCanvases) {
      if (openingSession) return;
      if (pendingCanvasChanges) {
        setNavigationMessage("Open the current canvas and finish saving it before starting another canvas.");
        return;
      }
      invalidateCanvasNavigation();
      setNavigationMessage(undefined);
      const url = new URL(window.location.href);
      url.searchParams.delete("canvasId");
      url.searchParams.delete("view");
      window.history.replaceState(window.history.state, "", url);
      setProjectContext(undefined);
      setWorkspaceView("canvas");
      dispatch({ type: "newSession" });
      return;
    }
    candidateApplyRequest.current += 1;
    candidateApplyInFlight.current = undefined;
    desktopSessionLoadRequest.current += 1;
    void flushDesktopSession().then(() => {
      activeDesktopProjectId.current = undefined;
      lastPersistedDesktopSnapshot.current = undefined;
      scheduledDesktopSnapshot.current = undefined;
      latestDesktopSave.current = undefined;
      setActiveDesktopSessionId(undefined);
      setWorkspaceView("canvas");
      dispatch({ type: "newSession" });
    });
  }, [flushDesktopSession, usesWebCanvases, openingSession, pendingCanvasChanges, invalidateCanvasNavigation]);

  useEffect(() => {
    const lifecycle = window.canvasDesktop?.lifecycle;
    if (lifecycle === undefined) return;
    const dispose = [
      lifecycle.onNewSession(() => {
        setModelSettingsOpen(false);
        setDesktopAccountOpen(false);
        newSession();
      }),
      lifecycle.onOpenModelSettings(openModelSettings),
      lifecycle.onOpenAccount(openDesktopAccount),
    ];
    lifecycle.ready();
    return () => dispose.forEach((cleanup) => cleanup());
  }, [newSession, openDesktopAccount, openModelSettings]);

  const content = state.stage === "entry"
    ? <IntentEntry loadSessionPreview={isCanvasDesktop() || usesWebCanvases ? loadSessionPreview : undefined} purpose={entryPurpose} onPurposeChange={setEntryPurpose} images={entryImages} onImagesChange={setEntryImages} onImagesBusyChange={setEntryImagesBusy} imagesBusy={entryImagesBusy} imageUpload={usesWebCanvases ? uploadGenerationImage : undefined} state={state} dispatch={dispatch} authUser={effectiveAuthUser} onSignOut={effectiveSignOut} sessions={isCanvasDesktop() ? desktopSessions : usesWebCanvases ? webSessions.map((session) => ({ sessionId: session.canvasId, title: session.title, updatedAt: session.updatedAt, prototypeCount: session.prototypeCount })) : undefined} activeSessionId={isCanvasDesktop() ? activeDesktopSessionId : state.boardId} sessionsLoading={usesWebCanvases && sessionsLoading} sessionsMessage={navigationMessage ?? sessionsMessage} onReloadSessions={usesWebCanvases ? () => { setSessionsLoading(true); setSessionsMessage(undefined); setNavigationMessage(undefined); void reloadCanvasSessions(); } : undefined} openingSession={openingSession} modelConfigured={effectiveModelConfigured} onConnectGoogle={isCanvasDesktop() ? openDesktopAccount : onConnectGoogle} onCreate={createWorkspace} onNewSession={newSession} onOpenSettings={openModelSettings} onOpenSession={openSession} onOpenWorkflow={isCanvasDesktop() ? undefined : () => { setWorkspaceView("workflow"); dispatch({ type: "openSession" }); }} />
    : <Suspense fallback={<div className="session-loading">Opening Canvas…</div>}><WorkspaceShell generationImageUpload={usesWebCanvases ? uploadGenerationImage : undefined} generationInteractions={generationInteractions} onGenerationInteractionResponse={respondToGenerationInteraction} state={state} operator={operator} view={workspaceView} authUser={effectiveAuthUser} workspaceAccess={effectiveWorkspaceAccess} workspaceAccessMessage={workspaceAccessMessage} onSignOut={effectiveSignOut} onOpenDesktopAccount={isCanvasDesktop() ? openDesktopAccount : undefined} onOpenDesktopSettings={isCanvasDesktop() ? openModelSettings : undefined} projectContext={projectContext} projectMemoryStatus={projectMemoryStatus} projectMemoryMessage={projectMemoryMessage} canvasOrganizationPending={canvasOrganizationPending} canvasOrganizationMessage={canvasOrganizationMessage} workflowApi={workflows} dispatch={dispatch} onViewChange={setWorkspaceView} onHome={() => { if (typeof window !== "undefined") { const url = new URL(window.location.href); url.searchParams.delete("view"); window.history.replaceState(window.history.state, "", url); } if (usesWebCanvases) setSessionsLoading(true); setWorkspaceView("canvas"); dispatch({ type: "returnHome" }); }} onPrompt={submitPrompt} onSaveProjectContext={saveProjectContext} onReloadProjectContext={reloadProjectContext} onOrganizeCanvas={organizeCanvas} onLoadArtifactHistory={adapter.loadArtifactHistory} onRestoreArtifactRevision={restoreArtifactRevision} onGenerateVariants={generateVariants} onKeep={keepSelected} onRevert={revertSelected} onPreviewCandidate={previewCandidate} onApplyCandidate={applyCandidate} onRetryAgentTask={retryAgentTask} onCancelAgentTask={cancelAgentTask} onInspectAgentArtifact={inspectAgentArtifact} /></Suspense>;
  return <>{content}{!modelSettingsOpen ? null : <Suspense fallback={null}><ModelConnectionDialog key={effectiveAuthUser?.actorId ?? "anonymous"} open models={modelApi} accountAvailable={effectiveAuthUser !== undefined} accountOnly={!isCanvasDesktop() && authUser !== undefined} copilot={copilotApi} desktop={isCanvasDesktop()} accountId={effectiveAuthUser?.actorId} accountEmail={effectiveAuthUser?.email} onConnectAccount={isCanvasDesktop() ? openDesktopAccount : onConnectGoogle} copilotState={copilotState} copilotCallback={copilotCallback} onCopilotChanged={onCopilotChanged} onSaved={(settings) => { modelSettingsRequest.current += 1; setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== ""); }} onClose={() => { setModelSettingsOpen(false); if (!isCanvasDesktop()) { try { preserveGitHubCopilotSettingsIntent(window.sessionStorage, false); } catch { /* Storage can be disabled. */ } } }} /></Suspense>}{!isCanvasDesktop() || !desktopAccountOpen ? null : <Suspense fallback={null}><DesktopAccountDialog open onState={setDesktopAccountState} onClose={() => setDesktopAccountOpen(false)} /></Suspense>}</>;
}
