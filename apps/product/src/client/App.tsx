import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, type Dispatch, type FormEvent } from "react";
import { ArrowUpRight, GitBranch, History, LayoutDashboard, LogOut, Package, Plus, Search, Sparkles, Users } from "lucide-react";
import { diagramTypeForIntent } from "@societas/prototype-artifacts";
import type { ArtifactReferencePin, ProjectContextRevision } from "@societas/project-context";

import { nextClientId } from "./client-id";
import type { AuthUser } from "./auth-client";
import { createLifecycleApi, LifecycleApiError, type CandidateSet, type LifecycleApi } from "./lifecycle-api";
import { createRendererSpikeSnapshot, prototypeSize, type CanvasOrganizationRequest, type EntryPreset, type GenerationPhase, type WorkspaceSnapshot } from "./model";
import { initialOperatorState, operatorReducer } from "./operator-state";
import { createFixtureProductAdapter, createHttpProductAdapter, createLlmProductAdapter, ProductApiError, type ArtifactRestoreResult, type ProductAdapter } from "./product-adapter";
import { isCanvasDesktop } from "./desktop-runtime";
import type { ProjectMemoryDraft, ProjectMemoryStatus, PromptSubmission, WorkspaceView } from "./WorkspaceShell";
import { createWorkflowApi, type WorkflowApi } from "./workflow-api";
import { createInitialWorkspaceState, currentPrototype, nextAutomaticPrototypeAnchor, workspaceReducer, type WorkspaceState } from "./workspace-state";
import { loadWorkspaceAccess, type WorkspaceAccess } from "./workspace-access";

const WorkspaceShell = lazy(() => import("./WorkspaceShell").then((module) => ({ default: module.WorkspaceShell })));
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
  return new URLSearchParams(window.location.search).get("view") === "workflow" ? "workflow" : "canvas";
}

function recommendedPreset(intent: string): EntryPreset | undefined {
  const normalized = intent.toLowerCase();
  if (normalized.includes("mobile") || normalized.includes("ios") || normalized.includes("android")) return "mobile";
  if (normalized.includes("web") || normalized.includes("dashboard") || normalized.includes("website")) return "web";
  if (diagramTypeForIntent(intent) !== undefined || normalized.includes("diagram") || intent.includes("图")) return "custom";
  return undefined;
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
}: {
  state: ReturnType<typeof createInitialWorkspaceState>;
  dispatch: Dispatch<Parameters<typeof workspaceReducer>[1]>;
  onCreate(event: FormEvent<HTMLFormElement>): void;
  onOpenSession(): void;
  onOpenWorkflow(): void;
  authUser?: AuthUser;
  onSignOut?(): Promise<void>;
}) {
  const hasSession = state.prototypes.length > 0;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  const sessionMatches = hasSession && state.projectName.toLowerCase().includes(sessionQuery.trim().toLowerCase());
  const workspaceOwner = authUser?.displayName ?? "Personal";
  const workspaceLabel = authUser === undefined ? "Personal workspace" : `${workspaceOwner}'s workspace`;
  const recentCreatedAt = state.history.at(-1)?.createdAt;
  return (
    <main className="home-shell antialiased">
      <a className="skip-link" href="#home-main">Skip to main content</a>
      <aside className="session-sidebar">
        <header className="brand-lockup">
          <span className="brand-symbol"><Sparkles size={16} /></span>
          <span><strong>Canvas</strong><small>Agent workspace</small></span>
        </header>
        <div className="workspace-switcher" aria-label={workspaceLabel}>
          <span>{workspaceOwner.slice(0, 1).toUpperCase()}</span><strong>{workspaceLabel}</strong>
        </div>
        <div className="session-actions">
          <label className="session-search"><Search size={15} /><input type="search" name="session-search" autoComplete="off" value={sessionQuery} onChange={(event) => setSessionQuery(event.target.value)} placeholder="Search…" aria-label="Search sessions" /></label>
          <button className="new-session" type="button" aria-label="New session" title="New session" onClick={() => { dispatch({ type: "setIntent", value: "" }); window.requestAnimationFrame(() => composerRef.current?.focus()); }}><Plus size={17} /></button>
        </div>
        <div className="session-heading"><History size={14} /><span>Recent canvases</span></div>
        <div className="session-list">
          {sessionMatches ? <button className="session-card" type="button" onClick={onOpenSession}><strong>{state.projectName}</strong><span>{state.prototypes.length} prototypes</span></button> : <p>{hasSession ? "No sessions match this search." : "No sessions yet. Start with a prompt."}</p>}
        </div>
        <nav className="home-navigation" aria-label="Workspace sections">
          <button type="button" disabled title="No shared canvases yet"><Users size={15} /><span>Shared with me</span></button>
          <button type="button" disabled={!hasSession} onClick={onOpenSession}><LayoutDashboard size={15} /><span>All canvases</span></button>
          <button type="button" disabled={!hasSession} onClick={onOpenSession}><Package size={15} /><span>Deliverables</span></button>
          <button type="button" disabled={state.projectId === undefined} onClick={onOpenWorkflow}><GitBranch size={15} /><span>Automations</span></button>
        </nav>
        {authUser === undefined ? null : <div className="session-account"><span>{authUser.displayName.slice(0, 1)}</span><div><strong>{authUser.displayName}</strong><small>{authUser.email}</small></div><button type="button" onClick={() => void onSignOut?.()} aria-label="Sign out"><LogOut size={14} /></button></div>}
      </aside>
      <section className="home-main" id="home-main">
        <div className="home-intro">
          <h1>Start your Canvas workspace</h1>
          <p>Describe the outcome. Canvas coordinates the work and turns the result into an editable workspace.</p>
        </div>
        <form className="home-composer" onSubmit={onCreate}>
          <textarea ref={composerRef} required name="creation-prompt" autoComplete="off" rows={1} value={state.intent} onChange={(event) => dispatch({ type: "setIntent", value: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.currentTarget.form?.requestSubmit(); }} placeholder="Tell Canvas what you need to get done…" aria-label="Creation prompt" />
          <button type="submit" disabled={state.intent.trim() === ""} aria-label="Create session"><span>Enter</span><ArrowUpRight size={17} /></button>
        </form>
        <div className="prompt-starters">
          <div className="prompt-examples">
            {["Compare AI coding agents", "Visualize multi-agent orchestration", "Explain ReAct loop failure modes", "Design an MCP server integration", "Map permission trust tiers"].map((example) => <button type="button" key={example} onClick={() => dispatch({ type: "setIntent", value: example })}><Sparkles size={13} />{example}</button>)}
          </div>
        </div>
        <section className="home-recent" aria-labelledby="home-recent-title">
          <header><h2 id="home-recent-title">Recent</h2><span>{hasSession ? "1 canvas" : "No canvases"}</span></header>
          {hasSession ? <button className="home-recent-card" type="button" onClick={onOpenSession}>
            <span className="recent-card-preview" aria-hidden="true"><i /><i /><i /><i /></span>
            <span className="recent-card-copy"><strong>{state.projectName}</strong><small>{state.prototypes.length} editable surface{state.prototypes.length === 1 ? "" : "s"}</small><span className="recent-card-owner"><i>{workspaceOwner.slice(0, 1).toUpperCase()}</i><span>{workspaceOwner}</span>{recentCreatedAt === undefined ? null : <time dateTime={recentCreatedAt}>{HOME_DATE_FORMATTER.format(new Date(recentCreatedAt))}</time>}</span></span>
          </button> : <p>New canvases will appear here after your first agent run.</p>}
        </section>
      </section>
    </main>
  );
}

export function App({ adapter: injectedAdapter, lifecycleApi: injectedLifecycleApi, workflowApi, initialSnapshot, authUser, initialWorkspaceAccess, onSignOut }: AppProps) {
  const adapter = useMemo(
    () => injectedAdapter ?? (isCanvasDesktop()
      ? createFixtureProductAdapter()
      : import.meta.env.DEV
        ? createLlmProductAdapter()
        : createHttpProductAdapter()),
    [injectedAdapter],
  );
  const lifecycleApi = useMemo(() => injectedLifecycleApi ?? createLifecycleApi(), [injectedLifecycleApi]);
  const workflows = useMemo(() => workflowApi ?? createWorkflowApi(), [workflowApi]);
  const rendererSnapshot = useMemo(() => rendererSpikeSnapshot(), []);
  const initial = initialSnapshot ?? rendererSnapshot;
  const [state, dispatch] = useReducer(workspaceReducer, initial, createInitialWorkspaceState);
  const [operator, dispatchOperator] = useReducer(operatorReducer, initialOperatorState);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(initialWorkspaceView);
  const [projectContext, setProjectContext] = useState<ProjectContextRevision>();
  const [projectMemoryStatus, setProjectMemoryStatus] = useState<ProjectMemoryStatus>("idle");
  const [projectMemoryMessage, setProjectMemoryMessage] = useState<string>();
  const [canvasOrganizationPending, setCanvasOrganizationPending] = useState(false);
  const [canvasOrganizationMessage, setCanvasOrganizationMessage] = useState<string>();
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccess | undefined>(initialWorkspaceAccess);
  const [workspaceAccessMessage, setWorkspaceAccessMessage] = useState<string>();
  const warnBeforeWorkspaceUnload = shouldWarnBeforeWorkspaceUnload(state);
  const effectiveWorkspaceAccess = useMemo<WorkspaceAccess | undefined>(() => (
    workspaceAccess?.projectId === state.projectId ? workspaceAccess : undefined
  ) ?? (
    (import.meta.env.DEV || isCanvasDesktop()) && authUser === undefined && state.projectId !== undefined
      ? {
          projectId: state.projectId,
          actor: { actorId: "development-local", email: "local@development.invalid", displayName: "Local Developer" },
          role: "owner",
          capabilities: { read: true, edit: true, comment: true, manageMembers: true },
        }
      : undefined
  ), [authUser, state.projectId, workspaceAccess]);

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
      || ((import.meta.env.DEV || isCanvasDesktop()) && authUser === undefined)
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
    void adapter.loadWorkspace().then((snapshot) => {
      dispatch({ type: "sessionLoaded", snapshot });
    }, () => undefined);
  }, [adapter, initialSnapshot, rendererSnapshot]);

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

  const createWorkspace = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const intent = state.intent.trim();
    if (intent === "") return;
    const preset = recommendedPreset(intent) ?? "web";
    const inferredDiagramType = diagramTypeForIntent(intent);
    const placeholderId = nextClientId("prototype");
    const anchor = { x: 0, y: 0 };
    const request = {
      intent,
      preset,
      ...(preset !== "custom" ? {} : {
        customOutput: "software-diagram" as const,
        ...(inferredDiagramType === undefined ? {} : { diagramType: inferredDiagramType }),
      }),
      placeholderId,
      anchor,
      onProgress: (phase: GenerationPhase) => dispatch({ type: "generationProgressed", placeholderId, phase }),
    };
    setWorkspaceView("canvas");
    dispatch({ type: "enterWorkspace", placeholderId, anchor });
    void adapter.createWorkspace(request).then(
      (snapshot) => afterNextPaint(() => dispatch({ type: "workspaceLoaded", placeholderId, snapshot })),
      (error: unknown) => dispatch({ type: "workspaceFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }),
    );
  };

  const rejectLifecycle = (error: unknown) => {
    dispatchOperator({
      type: "rejected",
      code: error instanceof LifecycleApiError ? error.code : "agent_request_failed",
      message: error instanceof Error ? error.message : "Canvas Agent request failed.",
    });
  };

  const monitorTask = async (boardId: string, taskId: string) => {
    let afterSequence = 0;
    for (let poll = 0; poll < 240; poll += 1) {
      const [taskAttempt, events, orchestrationRuns] = await Promise.all([
        lifecycleApi.getTask(boardId, taskId),
        lifecycleApi.listEvents(boardId, taskId, afterSequence),
        lifecycleApi.listOrchestrationRuns(boardId, taskId),
      ]);
      dispatchOperator({ type: "taskLoaded", taskAttempt });
      dispatchOperator({ type: "eventsLoaded", events: events.events, nextAfterSequence: events.nextAfterSequence, append: true });
      dispatchOperator({ type: "orchestrationRunsLoaded", runs: orchestrationRuns });
      afterSequence = events.nextAfterSequence ?? afterSequence;
      const status = taskAttempt.task.task.status;
      if (status === "ready" || status === "ready_with_partial_candidates") {
        const candidateSets = await lifecycleApi.listCandidateSets(boardId, taskId);
        dispatchOperator({ type: "candidateSetsLoaded", candidateSets });
        dispatch({
          type: "conversationAdded",
          entry: { id: nextClientId("conversation"), role: "assistant", text: `Canvas Agent prepared ${candidateSets.length} reviewable Candidate${candidateSets.length === 1 ? "" : "s"}.`, createdAt: new Date().toISOString() },
        });
        return;
      }
      if (status === "failed" || status === "timed_out" || status === "cancelled") return;
      await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
    }
    throw new Error("Canvas Agent did not finish within the monitoring window.");
  };

  const submitAgentTask = (
    prompt: string,
    artifactReferences: ArtifactReferencePin[],
    selected: NonNullable<ReturnType<typeof currentPrototype>>,
  ) => {
    const boardId = state.boardId;
    const boardRevision = state.boardRevision;
    const contextRevisionId = state.contextRevisionId;
    const semanticScope = state.promptScope === "page" || state.promptScope === "selection";
    if (
      boardId === undefined
      || boardRevision === undefined
      || contextRevisionId === undefined
      || selected.boardElementId === undefined
      || (state.promptScope === "page" && state.selection.pageId === undefined)
      || (state.promptScope === "selection" && state.selection.nodeIds.length === 0)
    ) return false;
    dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() } });
    dispatchOperator({ type: "context", boardId });
    dispatchOperator({ type: "busy", action: "create" });
    void lifecycleApi.createTask(boardId, {
      capability: semanticScope ? "prototype-edit" : "layout",
      structuredIntent: {
        goal: prompt,
        scope: state.promptScope,
        artifactRevisionId: selected.artifactRevisionId,
        pageId: state.selection.pageId,
        semanticObjectIds: state.selection.nodeIds,
        artifactReferences,
      },
      selectionProjection: {
        selectedElementIds: [selected.boardElementId],
        ...(semanticScope ? {
          selectedArtifactRevisionId: selected.artifactRevisionId,
          ...(state.selection.pageId === undefined ? {} : { selectedPageId: state.selection.pageId }),
          selectedSemanticObjectIds: state.selection.nodeIds,
        } : {}),
        pinnedContextRevisionId: contextRevisionId,
        allowedOperationTypes: [semanticScope ? "replaceArtifactRevision" : "transformElements"],
      },
      contextRevisionId,
      baseBoardRevision: boardRevision,
      visibility: "private",
      idempotencyKey: nextClientId("agent-task"),
    }).then(async (created) => {
      dispatchOperator({ type: "taskLoaded", taskAttempt: created });
      await monitorTask(boardId, created.task.task.id);
    }).catch(rejectLifecycle);
    return true;
  };

  const submitPrompt = ({ prompt, artifactReferences }: PromptSubmission) => {
    const selected = currentPrototype(state);
    if (
      selected !== undefined
      && (state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection")
      && submitAgentTask(prompt, artifactReferences, selected)
    ) return;
    const selectedSize = selected === undefined ? { width: 520, height: 360 } : prototypeSize(selected);
    const placeholderId = nextClientId("prototype");
    const preferredAnchor = selected === undefined
      ? { x: (640 - state.viewport.x) / state.viewport.zoom, y: (300 - state.viewport.y) / state.viewport.zoom }
      : { x: selected.x + selectedSize.width + 96, y: selected.y };
    const anchor = state.promptScope === "generate-here"
      ? preferredAnchor
      : nextAutomaticPrototypeAnchor(state.prototypes, preferredAnchor, selectedSize);
    dispatch({ type: "generationStarted", placeholderId, anchor, label: "Generating draft" });
    void adapter.generate({
      prompt,
      scope: state.promptScope,
      placeholderId,
      anchor,
      ...(selected === undefined ? {} : { currentPrototype: selected }),
      selectedNodeIds: state.selection.nodeIds,
      contextRevisionId: state.contextRevisionId,
      artifactReferences,
      onProgress: (phase) => dispatch({ type: "generationProgressed", placeholderId, phase }),
    }).then(
      (prototype) => afterNextPaint(() => dispatch({
        type: "generationResolved",
        placeholderId,
        prototype,
        prompt: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() },
        response: { id: nextClientId("conversation"), role: "assistant", text: `Created ${prototype.title} as an editable Draft.`, createdAt: new Date().toISOString() },
      })),
      (error: unknown) => dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }),
    );
  };

  const generateVariants = () => {
    const selected = currentPrototype(state);
    if (selected === undefined || selected.artifactRevisionId === undefined || state.projectId === undefined) return;
    const size = prototypeSize(selected);
    const planned = [...state.prototypes];
    let preferredAnchor = { x: selected.x + size.width + 96, y: selected.y };
    void (async () => {
      try {
        const { models } = await workflows.listModels(state.projectId!);
        if (models.length < 2) throw new Error("Cross-model variants require at least two enabled models.");
        const variants = models.slice(0, 2).map((model) => {
          const placeholderId = nextClientId("variant");
          const anchor = nextAutomaticPrototypeAnchor(planned, preferredAnchor, size);
          planned.push({ ...selected, id: placeholderId, x: anchor.x, y: anchor.y });
          preferredAnchor = { x: anchor.x + size.width + 96, y: anchor.y };
          dispatch({ type: "generationStarted", placeholderId, anchor, label: `Generating with ${model.displayName}` });
          return { model, placeholderId, anchor };
        });
        for (const { model, placeholderId, anchor } of variants) {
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
              onProgress: (phase) => dispatch({ type: "generationProgressed", placeholderId, phase }),
            });
            afterNextPaint(() => dispatch({
              type: "generationResolved",
              placeholderId,
              prototype,
              prompt: { id: nextClientId("conversation"), role: "user", text: `Generate ${model.displayName} variant`, createdAt: new Date().toISOString() },
              response: { id: nextClientId("conversation"), role: "assistant", text: `${prototype.title} is ready on independent ${model.displayName} lineage.`, createdAt: new Date().toISOString() },
            }));
          } catch (error) {
            dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Variant generation failed." });
          }
        }
      } catch (error) {
        dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "assistant", text: error instanceof Error ? error.message : "Variant models could not be loaded.", createdAt: new Date().toISOString() } });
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
      dispatch({ type: "workspaceReconciled", snapshot });
    }, (error: unknown) => {
      setCanvasOrganizationMessage(error instanceof Error ? error.message : "Canvas organization could not be saved.");
      if (error instanceof ProductApiError && error.status === 409) {
        void adapter.loadWorkspace().then((snapshot) => dispatch({
          type: "workspaceReconciled",
          snapshot: { ...snapshot, projectName: state.projectName, intent: state.intent, conversations: structuredClone(state.conversations) },
        }), () => undefined);
      }
    }).finally(() => setCanvasOrganizationPending(false));
  };

  const restoreArtifactRevision = async (
    artifactId: string,
    sourceRevisionId: string,
    expectedCurrentRevisionId: string,
  ): Promise<ArtifactRestoreResult> => {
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
      dispatch({ type: "workspaceReconciled", snapshot: restored.workspace });
      return restored;
    } catch (error) {
      dispatch({ type: "setSyncStatus", status: "error" });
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
    const boardId = state.boardId;
    if (boardId === undefined) return;
    dispatchOperator({ type: "candidateActionBusy", candidateSetId: candidate.id, action: "preview" });
    void lifecycleApi.previewCandidate(boardId, candidate.id).then(
      (preview) => dispatchOperator({ type: "candidatePreviewLoaded", candidateSetId: candidate.id, preview }),
      (error) => dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: error instanceof LifecycleApiError ? error.code : "candidate_preview_failed", message: error instanceof Error ? error.message : "Candidate preview failed." }),
    );
  };

  const applyCandidate = (candidate: CandidateSet) => {
    const boardId = state.boardId;
    if (boardId === undefined) return;
    dispatchOperator({ type: "candidateActionBusy", candidateSetId: candidate.id, action: "apply" });
    void lifecycleApi.applyCandidate(boardId, candidate.id, {
      idempotencyKey: nextClientId("candidate-apply"),
      expectedBaseBoardSequence: candidate.baseBoardSequence,
    }).then(async (result) => {
      if (result.status === "conflict") {
        dispatchOperator({ type: "candidateConflict", candidateSetId: candidate.id, report: result.report });
        return;
      }
      dispatchOperator({ type: "candidateApplied", candidateSetId: candidate.id, transactionId: result.transactionId, appliedRevisionIds: result.appliedRevisionIds });
      dispatch({ type: "workspaceReconciled", snapshot: await adapter.loadWorkspace() });
      dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "assistant", text: "Applied the reviewed Candidate to the Canvas.", createdAt: new Date().toISOString() } });
    }).catch((error) => dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: error instanceof LifecycleApiError ? error.code : "candidate_apply_failed", message: error instanceof Error ? error.message : "Candidate apply failed." }));
  };

  const retryAgentTask = () => {
    if (operator.selected === undefined || state.boardId === undefined) return;
    dispatchOperator({ type: "busy", action: "retry" });
    void lifecycleApi.retryTask(state.boardId, operator.selected.task.task.id, operator.selected.task.version).then(async (retried) => {
      dispatchOperator({ type: "taskLoaded", taskAttempt: retried });
      await monitorTask(state.boardId!, retried.task.task.id);
    }).catch(rejectLifecycle);
  };

  const cancelAgentTask = () => {
    if (operator.selected === undefined || state.boardId === undefined) return;
    dispatchOperator({ type: "busy", action: "cancel" });
    void lifecycleApi.cancelTask(state.boardId, operator.selected.task.task.id, operator.selected.task.version).then(
      (cancelled) => dispatchOperator({ type: "taskLoaded", taskAttempt: cancelled }),
      rejectLifecycle,
    );
  };

  const inspectAgentArtifact = (runId: string, artifactRef: string) => {
    if (operator.taskId === "" || operator.orchestrationArtifacts[artifactRef]?.busy) return;
    dispatchOperator({ type: "orchestrationArtifactBusy", artifactRef });
    void lifecycleApi.readOrchestrationArtifact(operator.boardId, operator.taskId, runId, artifactRef).then(
      (result) => dispatchOperator({ type: "orchestrationArtifactLoaded", artifactRef, result }),
      (error: unknown) => dispatchOperator({
        type: "orchestrationArtifactRejected",
        artifactRef,
        code: error instanceof LifecycleApiError ? error.code : "agent_artifact_failed",
        message: error instanceof Error ? error.message : "Agent artifact could not be loaded.",
      }),
    );
  };

  const saveProjectContext = (draft: ProjectMemoryDraft) => {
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
      setProjectContext(saved);
      dispatch({ type: "workspaceReconciled", snapshot: await adapter.loadWorkspace() });
      setProjectMemoryStatus("saved");
      setProjectMemoryMessage(`Saved revision ${saved.revisionNumber} and rebound the Canvas.`);
    }).catch(async (error: unknown) => {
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
        setProjectContext(latestContext);
        dispatch({ type: "workspaceReconciled", snapshot: latestWorkspace });
      } catch {
        setProjectMemoryMessage("Project Memory changed and the latest revision could not be reloaded.");
      }
    });
  };

  if (state.stage === "entry") return <IntentEntry state={state} dispatch={dispatch} authUser={authUser} onSignOut={onSignOut} onCreate={createWorkspace} onOpenSession={() => { setWorkspaceView("canvas"); dispatch({ type: "openSession" }); }} onOpenWorkflow={() => { setWorkspaceView("workflow"); dispatch({ type: "openSession" }); }} />;
  return <Suspense fallback={<div className="session-loading">Opening Canvas…</div>}><WorkspaceShell state={state} operator={operator} view={workspaceView} authUser={authUser} workspaceAccess={effectiveWorkspaceAccess} workspaceAccessMessage={workspaceAccessMessage} onSignOut={onSignOut} projectContext={projectContext} projectMemoryStatus={projectMemoryStatus} projectMemoryMessage={projectMemoryMessage} canvasOrganizationPending={canvasOrganizationPending} canvasOrganizationMessage={canvasOrganizationMessage} workflowApi={workflows} dispatch={dispatch} onViewChange={setWorkspaceView} onHome={() => { if (typeof window !== "undefined") { const url = new URL(window.location.href); url.searchParams.delete("view"); window.history.replaceState(window.history.state, "", url); } setWorkspaceView("canvas"); dispatch({ type: "returnHome" }); }} onPrompt={submitPrompt} onSaveProjectContext={saveProjectContext} onReloadProjectContext={reloadProjectContext} onOrganizeCanvas={organizeCanvas} onLoadArtifactHistory={adapter.loadArtifactHistory} onRestoreArtifactRevision={restoreArtifactRevision} onGenerateVariants={generateVariants} onKeep={keepSelected} onRevert={revertSelected} onPreviewCandidate={previewCandidate} onApplyCandidate={applyCandidate} onRetryAgentTask={retryAgentTask} onCancelAgentTask={cancelAgentTask} onInspectAgentArtifact={inspectAgentArtifact} /></Suspense>;
}
