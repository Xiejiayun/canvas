import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type FormEvent } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { recoverableLazy } from "./recoverable-lazy";
import { diagramTypeForIntent } from "@societas/prototype-artifacts/light";
import { nativeKindForIntent, nativeGenerationSize, isNativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import { persistDesktopNativeGeneration } from "./desktop-native-generation";
import { desktopSessionSnapshot } from "./desktop-session-snapshot";
import type { ArtifactReferencePin, ProjectContextRevision } from "@societas/project-context";

import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { PendingGenerationInteraction } from "./GenerationInteractionCard";
import { loadTaskInteractions, replaceTaskInteractions } from "./generation-interactions-client";
import { nextClientId } from "./client-id";
import { createBoardHistoryApi, type BoardHistoryEntry } from "./board-history";
import { createDesktopResourceLibraryApi, createResourceLibraryApi, resourceReconciliation, type ResourceAction } from "./resource-library";
import type { AuthUser } from "./auth-client";
import { createLifecycleApi, LifecycleApiError, type AgentTask, type CandidateSet, type CreateTaskInput, type LifecycleApi } from "./lifecycle-api";
import { createRendererSpikeSnapshot, normalizeWorkspaceSnapshot, generationPlaceholderForKind, isHistoricalPrototype, isHtmlPrototype, isNativePrototype, prototypeSize, type CanvasOrganizationRequest, type EntryPreset, type EntryRequest, type GenerationProgressUpdate, type Prototype, type WorkspaceSnapshot } from "./model";
import { initialOperatorState, operatorReducer } from "./operator-state";
import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, ProductApiError, type ArtifactRestoreResult, type ProductAdapter } from "./product-adapter";
import { isCanvasDesktop, type CanvasDesktopBridge, type DesktopAccountState, type DesktopSessionSummary, type DesktopSessionRecord } from "./desktop-runtime";
import { createBrowserModelConnectionClient } from "./model-connection-client";
import { createGitHubCopilotClient, preserveGitHubCopilotSettingsIntent, readGitHubCopilotCallback, type GitHubCopilotCallback, type GitHubCopilotState } from "./github-copilot-client";
import type { ProjectMemoryDraft, ProjectMemoryStatus, PromptSubmission, PromptSubmissionAcknowledgement, WorkspaceLeaveGuard, WorkspaceView } from "./WorkspaceShell";
import { createWorkflowApi, type WorkflowApi } from "./workflow-api";
import { canReloadFailedInitialGeneration, createInitialWorkspaceState, currentPrototype, scopedPromptTargetError, nextAutomaticPrototypeAnchor, prototypeMutationTarget, workspaceReducer, type WorkspaceState } from "./workspace-state";
import { loadWorkspaceAccess, type WorkspaceAccess } from "./workspace-access";
import { clearWorkspaceBrowserCache } from "./workspace-browser-cache";
import type { GenerationOutputChoice } from "./GenerationPurposeControl";
import { generationOutputSelection } from "./generation-output";
import { generationImageReferences, type GenerationImageAttachment } from "./generation-image-attachments";
import { createCanvasSessionsClient, withBoardScope, type CanvasSession } from "./canvas-sessions";
import { HomePage as IntentEntry } from "./HomePage";
import { createNativeArtifactHttpPort } from "./native-artifact-api";
import { createHomeNativeThumbnailResolver } from "./native-home-preview";
import { createBrowserNativeDraftStore, createDesktopNativeDraftStore } from "./native-artifact-drafts";
import { createDesktopNativeArtifactPort, type NativeArtifactWorkspace } from "./native-artifact-workspace";
import type { ArtifactPlacementMutation, ArtifactPlacementMutationResult, NativeArtifactDocument } from "@societas/editable-artifact-contracts/browser";
import type { SceneToPosterAttempt } from "./scene-to-poster";
import { nativeEditSubmission, type NativeEditRequest } from "./native-edit-request";
import { createCandidateApplyAttempt } from "./candidate-apply-attempt";
import { variantGenerationUnavailableReason, variantSourceStillCurrent } from "./variant-generation";
import { useHomeSubmissionRecovery, type HomeRecoveryCallbacks } from "./use-home-submission-recovery";
import { SubmissionRecoveryPanel } from "./SubmissionRecoveryPanel";
import { localizeSubmissionError } from "./submission-error-locale";
import { sameSubmissionDraft, type SubmissionRecoveryRecord } from "./submission-recovery-store";
import { guardSessionSignOut, SessionDraftReporter, useWorkspaceDraftGuard } from "./use-workspace-draft-guard";
import type { AgentTaskObservation } from "./agent-submission-recovery";
import { useAgentSubmissionRecovery } from "./use-agent-submission-recovery";
import { useGenerationSubmissionRecovery, type GenerationRecoveryCallbacks } from "./use-generation-submission-recovery";
import { useDesktopSubmissionRecovery } from "./use-desktop-submission-recovery";
import { DesktopSubmissionRecoveryPanel } from "./DesktopSubmissionRecoveryPanel";
import type { DesktopGenerationRecord } from "../../../desktop/src/shared/generation-recovery";
import type { LocalNativeEditInput, LocalNativeEditResult } from "../../../desktop/src/shared/artifact-storage";
import type { PrototypeGenerationProgress } from "./generation-progress";
export { HomePage as IntentEntry } from "./HomePage";

type DesktopNativeEditFn = (
  input: LocalNativeEditInput,
  onProgress?: (progress: PrototypeGenerationProgress) => void,
  onInteraction?: (interaction: GenerationInteraction) => void,
) => Promise<LocalNativeEditResult>;

function getDesktopNativeEdit(): DesktopNativeEditFn | undefined {
  const models = window.canvasDesktop?.models as { editNative?: DesktopNativeEditFn } | undefined;
  return typeof models?.editNative === "function" ? models.editNative.bind(models) : undefined;
}

const WorkspaceShell = recoverableLazy(() => import("./WorkspaceShell").then((module) => ({ default: module.WorkspaceShell })), { title: "工作台", dismissLabel: "返回首页", onDismiss: props => props.onHome() });
const ModelConnectionDialog = recoverableLazy(() => import("./ModelConnectionDialog").then((module) => ({ default: module.ModelConnectionDialog })), { title: "模型设置", modal: true, onDismiss: props => props.onClose() });
const DesktopAccountDialog = recoverableLazy(() => import("./DesktopAccountDialog").then((module) => ({ default: module.DesktopAccountDialog })), { title: "账号设置", modal: true, onDismiss: props => props.onClose() });
const DRAFT_AUTOSAVE_DELAY_MS = 600;
const MAX_CACHED_DESKTOP_BASES = 32;
const MAX_CACHED_NATIVE_EDIT_ATTEMPTS = 32;
const MAX_CACHED_ATTEMPTS = 32;
const MAX_CACHED_PREVIEWS = 48;

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function waitForVisibilityOrDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: number | undefined;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const arm = () => {
      if (document.hidden || settled) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(finish, delayMs);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      } else {
        finish();
      }
    };
    signal.addEventListener("abort", finish, { once: true });
    document.addEventListener("visibilitychange", onVisibility);
    if (!document.hidden) arm();
  });
}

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
  expectedAccountId: string | null;
  workspaceSessionId: string;
}

// eslint-disable-next-line react-refresh/only-export-components -- verifies session creation precedes every desktop generation
export async function createDesktopWorkspace(bridge: CanvasDesktopBridge, adapter: ProductAdapter, request: EntryRequest, sessionId: string, onSaved?: (session: DesktopSessionRecord) => void): Promise<WorkspaceSnapshot> {
  const projectId = `project:${request.placeholderId}`;
  const initial = { projectId, projectName: request.intent.trim().slice(0, 42) || "Untitled project", intent: request.intent, prototypes: [], conversations: [] };
  const savedSession = await bridge.sessions.save({ sessionId, ...(request.desktopExpectedAccountId === undefined ? {} : { expectedAccountId: request.desktopExpectedAccountId }), expectedLocalRevision: 0, snapshot: initial });
  onSaved?.({ ...savedSession, snapshot: initial });
  const { generatedResources, resourceSessionId, ...snapshot } = await adapter.createWorkspace({ ...request, desktopSessionId: sessionId });
  if (request.desktopSubmissionId !== undefined && bridge.models.retainedGeneration?.deliver !== undefined) {
    const current = await bridge.sessions.read(sessionId);
    if (current === undefined) throw new Error("The original Canvas is unavailable; its generation record is retained.");
    const delivered = await bridge.models.retainedGeneration.deliver({ sessionId, submissionId: request.desktopSubmissionId, expectedLocalRevision: current.localRevision });
    return normalizeWorkspaceSnapshot(delivered.session.snapshot);
  }
  const prototype = snapshot.prototypes[0];
  if (snapshot.projectId !== projectId || prototype === undefined) throw new Error("Generation returned a different Canvas or no document.");
  if (prototype.kind !== "poster" && prototype.kind !== "scene") {
    if (request.artifactKind === "poster" || request.artifactKind === "scene") throw new Error("Native generation returned a different document type.");
    return snapshot;
  }
  const saved = await persistDesktopNativeGeneration(bridge, sessionId, prototype, { generatedResources, resourceSessionId });
  return { ...snapshot, boardId: saved.boardId, boardRevision: saved.boardRevision, prototypes: [saved.prototype] };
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
  if (nativeKindForIntent(intent) !== undefined) return "custom";
  if (diagramTypeForIntent(intent) !== undefined || normalized.includes("diagram")) return "custom";
  // Match a mobile deliverable before broader Web terms; responsive requirements
  // and phone-number fields do not change an explicitly requested website.
  if (/\b(?:mobile|ios|android)(?:\s+[\w-]+){0,2}\s+(?:apps?|applications?|screens?|interfaces?|websites?|pages?)\b|(?:手机(?!号|验证)(?:端)?|移动端|安卓)[\p{Script=Han}]{0,4}(?:应用|页面|网页|网站|界面|原型)|小程序/iu.test(intent)) return "mobile";
  if (/\b(?:web|website|dashboard|landing page)\b|网页|网站|落地页|仪表盘/iu.test(intent)) return "web";
  if (/\b(?:mobile|ios|android)\b|手机端|移动端|安卓/u.test(normalized)) return "mobile";
  if (/\bapp\b/.test(normalized)) return "mobile";
  if (/网页|网站|页面|界面|设计稿|原型|落地页|仪表盘|\bui\b|\bscreens?\b|\bwireframes?\b|\bmockups?\b|page design/u.test(normalized)) return "web";
  if (intent.includes("图")) return "custom";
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
export function shouldWarnBeforeWorkspaceUnload(state: Pick<WorkspaceState, "stage" | "syncStatus"> & { busyGenerationIds?: readonly string[] }): boolean {
  return state.stage === "workspace" && (state.syncStatus !== "saved" || (state.busyGenerationIds?.length ?? 0) > 0);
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
  const previewInFlight = useRef(new Map<string, Promise<WorkspaceSnapshot | undefined>>());
  const previewCache = useRef(new Map<string, { snapshot: WorkspaceSnapshot; storedAt: number }>());
  const previewAdapters = useRef(new Map<string, ProductAdapter>());
  useEffect(() => {
    previewInFlight.current.clear();
    previewCache.current.clear();
    previewAdapters.current.clear();
  }, [webProjectId, usesWebCanvases]);
  const loadSessionPreview = useCallback(async (sessionId: string, revisionKey: string): Promise<WorkspaceSnapshot | undefined> => {
    const cacheKey = JSON.stringify([isCanvasDesktop() ? "desktop" : webProjectId, revisionKey]);
    const existing = previewInFlight.current.get(cacheKey);
    if (existing !== undefined) return existing;
    const cached = previewCache.current.get(cacheKey);
    if (cached !== undefined) {
      if (Date.now() - cached.storedAt < 30_000) {
        previewCache.current.delete(cacheKey);
        previewCache.current.set(cacheKey, cached);
        return cached.snapshot;
      }
      previewCache.current.delete(cacheKey);
    }
    const operation = (async (): Promise<WorkspaceSnapshot | undefined> => {
      if (isCanvasDesktop()) {
        const record = await window.canvasDesktop!.sessions.read(sessionId);
        if (record === undefined) return undefined;
        if (record.sessionId !== sessionId || record.snapshot.projectId !== record.projectId) throw new Error("预览响应属于另一画布。");
        return normalizeWorkspaceSnapshot(record.snapshot);
      }
      if (usesWebCanvases) {
        const adapterKey = JSON.stringify([webProjectId, sessionId]);
        let previewAdapter = previewAdapters.current.get(adapterKey);
        if (previewAdapter === undefined) {
          previewAdapter = createHttpProductAdapter({ projectId: webProjectId, boardId: sessionId });
          setBoundedMapEntry(previewAdapters.current, adapterKey, previewAdapter, MAX_CACHED_PREVIEWS);
        }
        const snapshot = await previewAdapter.loadWorkspace();
        if (snapshot !== undefined && (snapshot.projectId !== webProjectId || snapshot.boardId !== sessionId)) throw new Error("预览响应属于另一画布。");
        return snapshot;
      }
      return undefined;
    })().then((snapshot) => {
      if (snapshot !== undefined && previewInFlight.current.get(cacheKey) === operation) {
        setBoundedMapEntry(previewCache.current, cacheKey, { snapshot, storedAt: Date.now() }, MAX_CACHED_PREVIEWS);
      }
      return snapshot;
    }).finally(() => {
      if (previewInFlight.current.get(cacheKey) === operation) previewInFlight.current.delete(cacheKey);
    });
    previewInFlight.current.set(cacheKey, operation);
    return operation;
  }, [usesWebCanvases, webProjectId]);
  const [webSessions, setWebSessions] = useState<CanvasSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(usesWebCanvases);
  const [sessionsMessage, setSessionsMessage] = useState<string>();
  const [navigationMessage, setNavigationMessage] = useState<string>();
  const [openingSession, setOpeningSession] = useState(false);
  const canvasListRequest = useRef(0);
  const canvasNavigationRequest = useRef(0);
  const nextCanvasNavigation = useCallback(() => {
    // The previous read's finally block no longer owns Home once its request
    // is invalidated. Release the controls even if that read never settles.
    setOpeningSession(false);
    return ++canvasNavigationRequest.current;
  }, []);
  const generationOpenRequest = useRef(0);
  const [desktopAccountState, setDesktopAccountState] = useState<DesktopAccountState>();
  const effectiveAuthUser = authUser ?? desktopAccountState?.account;
  const currentDesktopActor = useRef<string | null>(effectiveAuthUser?.actorId ?? null);
  useLayoutEffect(() => { currentDesktopActor.current = effectiveAuthUser?.actorId ?? null; }, [effectiveAuthUser?.actorId]);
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
  browserModels.setAccountEnabled(authUser !== undefined, authUser?.actorId);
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
  const boardHistory = useMemo(() => ({ sessionId: state.sessionId, api: usesWebCanvases && state.projectId !== undefined && state.boardId !== undefined ? createBoardHistoryApi(state.projectId, state.boardId) : undefined }), [usesWebCanvases, state.projectId, state.boardId, state.sessionId]).api;
  const [resourceMutationSession, setResourceMutationSession] = useState<string>();
  const resourceMutationLock = useRef<string | undefined>(undefined);
  const nativeCreateAttempts = useRef(new Map<string, { mutation: ArtifactPlacementMutation; receipt?: ArtifactPlacementMutationResult }>());
  const sceneToPosterAttempts = useRef(new Map<string, SceneToPosterAttempt>());
  const nativeEditAttempts = useRef(new Map<string, ReturnType<typeof nativeEditSubmission>>());
  const resourceMutationPending = resourceMutationSession === state.sessionId;
  const recoveryWorkspace = useRef(state);
  const resumingGenerations = useRef(new Set<string>());
  useLayoutEffect(() => { recoveryWorkspace.current = state; }, [state]);
  const [entryImages, setEntryImages] = useState<GenerationImageAttachment[]>([]), [entryImagesBusy, setEntryImagesBusy] = useState(false);
  const [entryPurpose, setEntryPurpose] = useState<GenerationOutputChoice>("auto");
  // The next Home brief is independent of the workspace a prior request loads.
  const [entryIntent, setEntryIntent] = useState("");
  const [entryPreparationError, setEntryPreparationError] = useState<string>();
  // The same Home visit survives a session check. Only navigation should
  // discard a preparation failure that still belongs to the current draft.
  const homeVisit = useRef(0);
  // Match the normalized brief retained for retry, including during preparation.
  const entryBrief = entryIntent.trim();
  const draft = useMemo(() => ({ intent: entryBrief, images: entryImages, output: entryPurpose }), [entryBrief, entryImages, entryPurpose]);
  const entryDraft = useRef(draft);
  useLayoutEffect(() => { entryDraft.current = draft; }, [draft]);
  const [submittedEntry, setSubmittedEntry] = useState<{ draft: typeof draft; id?: string }>();
  const entryAtRisk = entryImagesBusy || (entryBrief !== "" || entryImages.length > 0) && submittedEntry?.draft !== draft;
  const draftReporter = useContext(SessionDraftReporter);
  useLayoutEffect(() => {
    draftReporter?.home(entryAtRisk);
    if (state.stage === "entry") draftReporter?.workspace(false);
  }, [entryAtRisk, draftReporter, state.stage]);
  useWorkspaceDraftGuard(draftReporter === undefined && entryAtRisk);
  const activeHomeSubmission = useRef<string | undefined>(undefined);
  const dispatchEntry = useCallback((action: Parameters<typeof workspaceReducer>[1]) => {
    if (action.type === "setIntent") {
      setEntryPreparationError(undefined);
      // Keep an unchanged retained draft retryable, but do not carry its output
      // override into a new brief. A fresh explicit choice belongs to that brief.
      if (submittedEntry !== undefined && action.value.trim() !== submittedEntry.draft.intent) {
        setSubmittedEntry(undefined);
        setEntryPurpose("auto");
      }
      setEntryIntent(action.value);
    }
    else dispatch(action);
  }, [submittedEntry]);
  const changeEntryPurpose = useCallback((value: GenerationOutputChoice) => {
    setSubmittedEntry(undefined);
    setEntryPurpose(value);
  }, []);
  useLayoutEffect(() => {
    if (accountActorId === undefined || accountProjectId === undefined || isCanvasDesktop()) return;
    return () => {
      canvasListRequest.current += 1;
      nextCanvasNavigation();
    };
  }, [accountActorId, accountProjectId, nextCanvasNavigation]);
  useEffect(() => {
    if (accountActorId === undefined || accountProjectId === undefined || isCanvasDesktop()) return;
    return () => {
      try { clearWorkspaceBrowserCache(accountProjectId, window.localStorage); } catch { /* Storage may be unavailable. */ }
      try { preserveGitHubCopilotSettingsIntent(window.sessionStorage, false); } catch { /* Storage may be unavailable. */ }
    };
  }, [accountActorId, accountProjectId]);
  const failedInitialGeneration = canReloadFailedInitialGeneration(state);
  const pendingCanvasChanges = state.busyGenerationIds.length > 0 || state.boardId !== undefined && state.syncStatus !== "saved" && !failedInitialGeneration;
  const workflows = useMemo(() => workflowApi ?? createWorkflowApi((path, init) => fetch(typeof path === "string" ? withBoardScope(path, usesWebCanvases ? state.boardId : undefined) : path, init)), [workflowApi, usesWebCanvases, state.boardId]);
  const uploadGenerationImage = useCallback((file: File) => workflows.uploadImage(webProjectId, file, nextClientId("generation-image")), [workflows, webProjectId]);
  const reloadCanvasSessions = useCallback(() => {
    const request = ++canvasListRequest.current;
    return canvasSessions.list().then((sessions) => {
      if (request === canvasListRequest.current) {
        previewCache.current.clear();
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
  const retainedCanvas = useRef<CanvasSession | undefined>(undefined);
  useEffect(() => {
    const listed = state.boardId === undefined ? undefined : webSessions.find(session => session.canvasId === state.boardId);
    const previous = retainedCanvas.current;
    if (listed === undefined || previous?.canvasId !== listed.canvasId || previous.updatedAt === listed.updatedAt) {
      retainedCanvas.current = listed;
      return;
    }
    const current = recoveryWorkspace.current;
    if (current.stage !== "entry" || current.syncStatus !== "saved" || current.busyGenerationIds.length > 0) return;
    let cancelled = false;
    void adapter.loadWorkspace().then(snapshot => {
      const latest = recoveryWorkspace.current;
      if (cancelled || latest.sessionId !== current.sessionId || latest.syncStatus !== "saved" || latest.busyGenerationIds.length > 0) return;
      retainedCanvas.current = listed;
      dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: current.prototypes, expectedSessionId: current.sessionId });
    }, (error: unknown) => {
      if (!cancelled) setSessionsMessage(error instanceof Error ? error.message : "当前画布刷新失败，请重试。");
    });
    return () => { cancelled = true; };
  }, [adapter, state.boardId, webSessions]);
  const hasRunningCanvas = webSessions.some(session => (session.generationActivity?.running ?? 0) > 0);
  useEffect(() => {
    if (!usesWebCanvases || state.stage !== "entry") return;
    let pending = false;
    let lastRefreshAt = Date.now();
    const refresh = (force = false) => {
      if (pending || document.hidden) return;
      if (!force && Date.now() - lastRefreshAt < 2_000) return;
      pending = true;
      lastRefreshAt = Date.now();
      void reloadCanvasSessions().finally(() => { pending = false; });
    };
    let timer: number | undefined;
    const startPolling = () => {
      if (!hasRunningCanvas || timer !== undefined || document.hidden) return;
      timer = window.setInterval(() => refresh(true), 5_000);
    };
    const stopPolling = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        refresh();
        startPolling();
      }
    };
    startPolling();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopPolling();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [usesWebCanvases, state.stage, hasRunningCanvas, reloadCanvasSessions]);
  const [operator, dispatchOperator] = useReducer(operatorReducer, initialOperatorState);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(initialWorkspaceView);
  const [generationInteractions, setGenerationInteractions] = useState<PendingGenerationInteraction[]>([]);
  const activeNativeEditIds = useRef(new Set<string>());
  const cancellingInteractions = useRef(new Set<string>());
  const answeredTaskInteractions = useRef(new Set<string>());
  const taskMonitors = useRef(new Map<string, AbortController>());
  const candidateApplyRequest = useRef(0);
  const candidateApplyInFlight = useRef<number | undefined>(undefined);
  const candidateApplyAttempts = useRef(new Map<string, ReturnType<typeof createCandidateApplyAttempt>>());
  useEffect(() => () => { candidateApplyRequest.current += 1; candidateApplyInFlight.current = undefined; }, [adapter]);
  const receiveGenerationInteraction = useCallback((placeholderId: string, interaction: GenerationInteraction) => {
    setWorkspaceView("canvas");
    setGenerationInteractions((current) => [...current.filter((pending) => pending.interaction.id !== interaction.id), { placeholderId, interaction }]);
  }, []);
  useEffect(() => {
    const ended = generationInteractions.filter((pending) => pending.placeholderId !== undefined && !state.busyGenerationIds.includes(pending.placeholderId) && !activeNativeEditIds.current.has(pending.placeholderId) && !cancellingInteractions.current.has(pending.interaction.id));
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
  const projectContextRead = useRef<Promise<ProjectContextRevision> | undefined>(undefined);
  const [projectMemoryStatus, setProjectMemoryStatus] = useState<ProjectMemoryStatus>("idle");
  const [projectMemoryMessage, setProjectMemoryMessage] = useState<string>();
  const [canvasOrganizationPending, setCanvasOrganizationPending] = useState(false);
  const [canvasOrganizationMessage, setCanvasOrganizationMessage] = useState<string>();
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceAccess | undefined>(initialWorkspaceAccess);
  const [workspaceAccessMessage, setWorkspaceAccessMessage] = useState<string>();
  const [desktopSessions, setDesktopSessions] = useState<DesktopSessionSummary[]>([]);
  // Keep both identity fields in the same render. A mutable project ref can
  // otherwise make an older autosave effect invent a new ID during navigation.
  const [activeDesktopSession, setActiveDesktopSession] = useState<{ sessionId: string; projectId: string }>();
  const activeDesktopSessionId = activeDesktopSession?.sessionId;
  const activeDesktopProjectId = activeDesktopSession?.projectId;
  const [desktopRecoveryRevision, setDesktopRecoveryRevision] = useState(0);
  const [desktopRecoveryBusy, setDesktopRecoveryBusy] = useState<string>();
  const desktopRecoveryLock = useRef(false);
  const [desktopRecoveryMessage, setDesktopRecoveryMessage] = useState<{ accountId: string | null; text: string }>();
  const desktopRecoveryKey = useMemo(() => {
    if (!isCanvasDesktop()) return "";
    return `${desktopRecoveryRevision}|${state.stage}|${desktopSessions.map(session => `${session.sessionId}:${session.localRevision}`).join(",")}`;
  }, [desktopRecoveryRevision, desktopSessions, state.stage]);
  const desktopRecovery = useDesktopSubmissionRecovery(effectiveAuthUser?.actorId ?? null,
    state.stage === "entry" ? undefined : activeDesktopSessionId,
    desktopRecoveryKey);
  const resourceLibrary = useMemo(() => ({ sessionId: state.sessionId, api: isCanvasDesktop()
    ? state.projectId === undefined || activeDesktopSessionId === undefined || window.canvasDesktop?.artifacts === undefined ? undefined : createDesktopResourceLibraryApi(state.projectId, activeDesktopSessionId, window.canvasDesktop.artifacts)
    : usesWebCanvases && state.projectId !== undefined && state.boardId !== undefined ? createResourceLibraryApi(state.projectId, state.boardId) : undefined }), [activeDesktopSessionId, usesWebCanvases, state.projectId, state.boardId, state.sessionId]).api;
  const [modelSettingsOpen, setModelSettingsOpen] = useState(copilotCallback !== undefined);
  const webModelSettingsOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (modelSettingsOpen || isCanvasDesktop()) return;
    const opener = webModelSettingsOpener.current;
    webModelSettingsOpener.current = null;
    if (opener?.isConnected) opener.focus();
  }, [modelSettingsOpen]);
  const [modelConfigured, setModelConfigured] = useState<boolean>();
  const modelSettingsRequest = useRef(0);
  const effectiveModelConfigured = copilotSelected || modelConfigured;
  const onCopilotChanged = useCallback((value: GitHubCopilotState | undefined, refreshDesktopModels = true) => {
    setCopilotState(value);
    if (!refreshDesktopModels || !isCanvasDesktop()) return;
    const request = ++modelSettingsRequest.current;
    void window.canvasDesktop!.models.getSettings().then((settings) => { if (request === modelSettingsRequest.current) setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== ""); }, () => { if (request === modelSettingsRequest.current) setModelConfigured(false); });
  }, [setCopilotState]);
  const [desktopAccountOpen, setDesktopAccountOpen] = useState(false);
  const openModelSettings = useCallback(() => {
    // Capture before the lazy-loading dialog temporarily takes keyboard focus.
    if (!isCanvasDesktop()) webModelSettingsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCopilotCallback(undefined);
    setDesktopAccountOpen(false);
    setModelSettingsOpen(true);
  }, []);
  const openDesktopAccount = useCallback(() => {
    setModelSettingsOpen(false);
    setDesktopAccountOpen(true);
  }, []);
  const lastPersistedDesktopSnapshot = useRef<string | undefined>(undefined);
  const scheduledDesktopSnapshot = useRef<string | undefined>(undefined);
  const latestDesktopSave = useRef<DesktopSaveCandidate | undefined>(undefined);
  const desktopSaveBases = useRef(new Map<string, WorkspaceSnapshot>());
  const desktopSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const desktopSessionLoadRequest = useRef(0);
  const warnBeforeWorkspaceUnload = !isCanvasDesktop() && shouldWarnBeforeWorkspaceUnload(state);
  const invalidateCanvasNavigation = useCallback(() => {
    homeVisit.current += 1;
    setEntryPreparationError(undefined);
    candidateApplyRequest.current += 1;
    candidateApplyInFlight.current = undefined;
    for (const controller of taskMonitors.current.values()) controller.abort();
    taskMonitors.current.clear();
    answeredTaskInteractions.current.clear();
    setGenerationInteractions([]);
    dispatchOperator({ type: "context", boardId: "" });
    setCanvasOrganizationPending(false);
    setCanvasOrganizationMessage(undefined);
    projectContextRead.current = undefined;
    setProjectContext(undefined);
    setProjectMemoryStatus("idle");
    setProjectMemoryMessage(undefined);
    return nextCanvasNavigation();
  }, [nextCanvasNavigation]);
  const desktopBridge = typeof window === "undefined" ? undefined : window.canvasDesktop;
  const effectiveSignOut = authUser !== undefined
    ? onSignOut === undefined ? undefined : guardSessionSignOut(onSignOut, draftReporter === undefined && entryAtRisk)
    : desktopAccountState?.account === undefined || desktopBridge === undefined
      ? undefined
      : async () => { setDesktopAccountState(await desktopBridge.accounts.disconnect()); };
  const effectiveWorkspaceAccess = useMemo<WorkspaceAccess | undefined>(() => {
    // Account access may change without remounting the same project. Use the
    // current supplied membership instead of the initial state snapshot.
    const access = initialWorkspaceAccess?.projectId === state.projectId ? initialWorkspaceAccess : workspaceAccess;
    if (access?.projectId === state.projectId && (authUser === undefined || access?.actor.actorId === authUser.actorId)) return access;
    if (authUser !== undefined || state.projectId === undefined) return undefined;
    return {
      projectId: state.projectId,
      actor: effectiveAuthUser === undefined
        ? { actorId: "development-local", email: "local@development.invalid", displayName: "Local Developer" }
        : { actorId: effectiveAuthUser.actorId, email: effectiveAuthUser.email, displayName: effectiveAuthUser.displayName },
      role: "owner",
      capabilities: { read: true, edit: true, comment: true, manageMembers: true },
    };
  }, [authUser, effectiveAuthUser, initialWorkspaceAccess, state.projectId, workspaceAccess]);
  const homeAccess = initialWorkspaceAccess?.projectId === webProjectId ? initialWorkspaceAccess : workspaceAccess;
  const homeCanEdit = homeAccess?.projectId === webProjectId && homeAccess.actor.actorId === accountActorId && homeAccess.capabilities.edit;
  const homeReadOnly = usesWebCanvases && !homeCanEdit;
  const homeRecovery = useHomeSubmissionRecovery({ enabled: usesWebCanvases, actorId: accountActorId, projectId: webProjectId, canEdit: homeCanEdit });
  const reconcileHomeSessions = homeRecovery.reconcileSessions;
  useEffect(() => {
    if (!usesWebCanvases || !homeCanEdit || webSessions.length === 0) return;
    void reconcileHomeSessions(webSessions);
  }, [usesWebCanvases, homeCanEdit, webSessions, reconcileHomeSessions]);
  const webSubmissionCanEdit = effectiveWorkspaceAccess?.actor.actorId === accountActorId && effectiveWorkspaceAccess?.projectId === state.projectId && effectiveWorkspaceAccess?.capabilities.edit === true;
  const generationRecovery = useGenerationSubmissionRecovery({ enabled: usesWebCanvases,
    scope: accountActorId === undefined || state.projectId === undefined || state.boardId === undefined ? undefined : { actorId: accountActorId, projectId: state.projectId, boardId: state.boardId },
    canEdit: webSubmissionCanEdit,
    reconcileUnconfirmed: unconfirmedIds => dispatch({ type: "generationSubmissionsListed", sessionId: state.sessionId, unconfirmedIds }),
  });
  const respondToGenerationInteraction = async (id: string, response: GenerationInteractionResponse) => {
    if (adapter.respondToGenerationInteraction === undefined) throw new Error("This connection cannot answer generation requests.");
    await adapter.respondToGenerationInteraction(id, response);
    homeRecovery.interactionAnswered(id);
    generationRecovery.interactionAnswered(id);
    if (generationInteractions.some((pending) => pending.interaction.id === id && pending.taskId !== undefined)) answeredTaskInteractions.current.add(id);
    setGenerationInteractions((current) => current.filter((pending) => pending.interaction.id !== id));
  };

  const persistDesktopSession = useCallback((candidate: DesktopSaveCandidate): Promise<void> => {
    const desktop = window.canvasDesktop;
    if (desktop === undefined) return Promise.resolve();
    if (
      candidate.serialized === lastPersistedDesktopSnapshot.current
      || candidate.serialized === scheduledDesktopSnapshot.current
    ) return desktopSaveQueue.current;
    scheduledDesktopSnapshot.current = candidate.serialized;
    const operation = desktopSaveQueue.current.catch(() => undefined).then(async () => {
      if (currentDesktopActor.current !== candidate.expectedAccountId) throw new Error("账号已改变，原画布的修改没有写入其他账号。");
      const base = desktopSaveBases.current.get(candidate.sessionId);
      if (desktop.sessions.saveChanges !== undefined && base !== undefined) {
        const saved = await desktop.sessions.saveChanges({ sessionId: candidate.sessionId, baseSnapshot: base, snapshot: candidate.snapshot, expectedAccountId: candidate.expectedAccountId });
        if (currentDesktopActor.current !== candidate.expectedAccountId) return;
        setBoundedMapEntry(desktopSaveBases.current, candidate.sessionId, candidate.snapshot, MAX_CACHED_DESKTOP_BASES);
        dispatch({ type: "desktopSnapshotSaved", snapshot: normalizeWorkspaceSnapshot(saved.snapshot), baseSnapshot: candidate.snapshot, expectedSessionId: candidate.workspaceSessionId });
      } else {
        await desktop.sessions.save({ sessionId: candidate.sessionId, snapshot: candidate.snapshot, expectedAccountId: candidate.expectedAccountId, ...(desktop.sessions.saveChanges === undefined ? {} : { expectedLocalRevision: 0 }) });
        if (currentDesktopActor.current !== candidate.expectedAccountId) return;
        setBoundedMapEntry(desktopSaveBases.current, candidate.sessionId, candidate.snapshot, MAX_CACHED_DESKTOP_BASES);
      }
      const sessions = await desktop.sessions.list();
      if (currentDesktopActor.current !== candidate.expectedAccountId) return;
      lastPersistedDesktopSnapshot.current = candidate.serialized;
      if (scheduledDesktopSnapshot.current === candidate.serialized) scheduledDesktopSnapshot.current = undefined;
      setDesktopSessions(sessions);
    }).catch((error: unknown) => {
      if (scheduledDesktopSnapshot.current === candidate.serialized) scheduledDesktopSnapshot.current = undefined;
      if (currentDesktopActor.current === candidate.expectedAccountId) dispatch({ type: "desktopSaveFailed", expectedSessionId: candidate.workspaceSessionId, message: error instanceof Error ? error.message : "本机保存失败，当前修改仍保留。" });
      throw error;
    });
    desktopSaveQueue.current = operation;
    return operation;
  }, []);

  const pendingDesktopSave = useRef<(() => DesktopSaveCandidate | undefined) | undefined>(undefined);

  const flushDesktopSession = useCallback(async (): Promise<void> => {
    const built = pendingDesktopSave.current?.();
    pendingDesktopSave.current = undefined;
    if (built !== undefined) latestDesktopSave.current = built;
    const candidate = latestDesktopSave.current;
    if (candidate !== undefined) await persistDesktopSession(candidate);
    await desktopSaveQueue.current;
  }, [persistDesktopSession]);

  const refreshDesktopRecovery = () => { setDesktopRecoveryRevision(value => value + 1); };

  useEffect(() => window.canvasDesktop?.lifecycle.onBeforeClose(flushDesktopSession), [flushDesktopSession]);

  useEffect(() => {
    let active = true;
    const request = ++modelSettingsRequest.current;
    const modelPromise = modelApi.getSettings().then((settings) => {
      if (active && request === modelSettingsRequest.current) setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== "");
    }, () => { if (active && request === modelSettingsRequest.current) setModelConfigured(false); });
    const copilotPromise = effectiveAuthUser === undefined
      ? Promise.resolve()
      : copilotApi.getConnection().then((value) => { if (active) onCopilotChanged(value, false); }, () => { if (active) onCopilotChanged(undefined, false); });
    void Promise.allSettled([modelPromise, copilotPromise]);
    return () => { active = false; modelSettingsRequest.current += 1; };
  }, [effectiveAuthUser, modelApi, copilotApi, onCopilotChanged]);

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

  // The drawer can open while the workspace is already fetching the same memory.
  const loadProjectContext = useCallback(() => {
    if (projectContextRead.current !== undefined) return;
    const request = adapter.loadProjectContext();
    projectContextRead.current = request;
    void request.then((context) => {
      if (projectContextRead.current !== request) return;
      setProjectContext(context);
      setProjectMemoryStatus("saved");
      setProjectMemoryMessage(undefined);
    }, (error: unknown) => {
      if (projectContextRead.current !== request) return;
      setProjectMemoryStatus("error");
      setProjectMemoryMessage(error instanceof Error ? error.message : "Project Memory could not be loaded.");
    }).finally(() => {
      if (projectContextRead.current === request) projectContextRead.current = undefined;
    });
  }, [adapter]);

  const reloadProjectContext = useCallback(() => {
    setProjectMemoryStatus("loading");
    setProjectMemoryMessage(undefined);
    loadProjectContext();
  }, [loadProjectContext]);

  const needsProjectContext = state.contextRevisionId !== undefined && projectContext?.id !== state.contextRevisionId;
  const savingProjectContext = projectMemoryStatus === "saving";
  useEffect(() => () => { projectContextRead.current = undefined; }, [adapter, state.projectId, state.contextRevisionId]);
  useEffect(() => {
    if (state.stage === "workspace" && state.projectId !== undefined && needsProjectContext && !savingProjectContext) loadProjectContext();
  }, [loadProjectContext, needsProjectContext, savingProjectContext, state.contextRevisionId, state.projectId, state.stage]);

  useEffect(() => {
    if (state.boardId !== undefined) dispatchOperator({ type: "context", boardId: state.boardId });
  }, [state.boardId]);

  const hasSavedGeneration = state.prototypes.some((prototype) => prototype.generationRecovery !== undefined || prototype.status === "failed");
  useEffect(() => {
    if (!hasSavedGeneration || adapter.resumeGeneration === undefined || state.stage !== "workspace" || state.boardId === undefined || state.busyGenerationIds.length > 0) return;
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const navigation = canvasNavigationRequest.current;
    const schedule = () => {
      if (!active || document.hidden) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 5_000);
    };
    const refresh = async () => {
      if (!active || document.hidden || inFlight) return;
      inFlight = true;
      const basePrototypes = recoveryWorkspace.current.prototypes;
      try {
        const snapshot = await adapter.loadWorkspace();
        if (active && navigation === canvasNavigationRequest.current) dispatch({ type: "workspaceReconciled", snapshot, basePrototypes });
      } catch { /* Retain saved pages while the server is unavailable; retry after it returns. */ }
      finally { inFlight = false; }
      schedule();
    };
    const onVisibility = () => {
      if (!active) return;
      if (document.hidden) {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      } else if (!inFlight && timer === undefined) {
        void refresh();
      }
    };
    if (!document.hidden) void refresh();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [adapter, hasSavedGeneration, state.boardId, state.busyGenerationIds.length, state.stage]);

  useEffect(() => {
    if (initialSnapshot !== undefined || rendererSnapshot !== undefined) return;
    const desktop = window.canvasDesktop;
    if (desktop !== undefined) {
      let active = true;
      const requestId = ++desktopSessionLoadRequest.current;
      void desktop.sessions.list().then(async (sessions) => {
        if (!active || requestId !== desktopSessionLoadRequest.current) return;
        setDesktopSessions(sessions);
        setSessionsMessage(undefined);
        const latest = sessions[0];
        if (latest === undefined) return;
        const record = await desktop.sessions.read(latest.sessionId);
        if (!active || requestId !== desktopSessionLoadRequest.current || record === undefined) return;
        const serialized = JSON.stringify(record.snapshot);
        lastPersistedDesktopSnapshot.current = serialized;
        scheduledDesktopSnapshot.current = undefined;
        setBoundedMapEntry(desktopSaveBases.current, record.sessionId, normalizeWorkspaceSnapshot(record.snapshot), MAX_CACHED_DESKTOP_BASES);
        latestDesktopSave.current = { sessionId: record.sessionId, projectId: record.projectId, serialized, snapshot: normalizeWorkspaceSnapshot(record.snapshot), expectedAccountId: currentDesktopActor.current, workspaceSessionId: "" };
        setActiveDesktopSession({ sessionId: record.sessionId, projectId: record.projectId });
        dispatch({ type: "sessionLoaded", snapshot: normalizeWorkspaceSnapshot(record.snapshot) });
      }).catch((error: unknown) => {
        if (!active || requestId !== desktopSessionLoadRequest.current) return;
        setSessionsMessage(error instanceof Error ? error.message : "无法读取本机画布列表，请稍后重试。");
      });
      return () => { active = false; };
    }
    if (usesWebCanvases && (webConnection.manualLoad || !new URL(window.location.href).searchParams.has("canvasId"))) return;
    let active = true;
    const request = canvasNavigationRequest.current;
    void adapter.loadWorkspace().then((snapshot) => {
      if (!active || request !== canvasNavigationRequest.current) return;
      dispatch({ type: "sessionLoaded", snapshot });
      if (usesWebCanvases && ["canvas", "workflow"].includes(new URL(window.location.href).searchParams.get("view") ?? "")) dispatch({ type: "openSession" });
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
      || state.desktopSaveMessage !== undefined
      || activeDesktopSessionId === undefined
      || activeDesktopProjectId !== state.projectId
    ) {
      pendingDesktopSave.current = undefined;
      return;
    }
    const projectId = state.projectId;
    const expectedAccountId = effectiveAuthUser?.actorId ?? null;
    const workspaceSessionId = state.sessionId;
    const buildCandidate = (): DesktopSaveCandidate | undefined => {
      const current = recoveryWorkspace.current;
      if (current.projectId !== projectId || current.sessionId !== workspaceSessionId || current.desktopSaveMessage !== undefined) return undefined;
      const snapshot = desktopSessionSnapshot(current);
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastPersistedDesktopSnapshot.current) {
        if (current.syncStatus === "local") dispatch({ type: "setSyncStatus", status: "saved" });
        return undefined;
      }
      // Loading and creation own the saved session identity. While their state
      // settles, autosave must never invent a replacement for that session.
      return { sessionId: activeDesktopSessionId, projectId, serialized, snapshot, expectedAccountId, workspaceSessionId };
    };
    pendingDesktopSave.current = buildCandidate;
    const timer = window.setTimeout(() => {
      pendingDesktopSave.current = undefined;
      const candidate = buildCandidate();
      if (candidate === undefined) return;
      latestDesktopSave.current = candidate;
      void persistDesktopSession(candidate).catch(() => undefined);
    }, 500);
    return () => {
      window.clearTimeout(timer);
      if (pendingDesktopSave.current === buildCandidate) pendingDesktopSave.current = undefined;
    };
  }, [
    activeDesktopProjectId,
    activeDesktopSessionId,
    effectiveAuthUser?.actorId,
    persistDesktopSession,
    state.boardId,
    state.boardRevision,
    state.contextRevisionId,
    state.conversations,
    state.desktopSaveMessage,
    state.frames,
    state.intent,
    state.projectId,
    state.projectName,
    state.prototypes,
    state.sessionId,
    state.syncStatus,
  ]);

  useEffect(() => {
    if (effectiveWorkspaceAccess?.capabilities.edit !== true) return;
    if (state.saveInFlight !== undefined) return;
    const prototypeId = state.pendingSavePrototypeIds.find((id) => !state.saveErrorPrototypeIds.includes(id));
    if (prototypeId === undefined) return;
    const prototype = state.prototypes.find((item) => item.id === prototypeId);
    const editSequence = state.editSequenceByPrototype[prototypeId];
    if (prototype?.artifactRevisionId === undefined || editSequence === undefined) return;
    const target = prototypeMutationTarget({ sessionId: state.sessionId, projectId: state.projectId, boardId: state.boardId, editSequenceByPrototype: state.editSequenceByPrototype }, prototype);
    const timer = window.setTimeout(() => {
      dispatch({ type: "saveDraftStarted", prototypeId, editSequence, target });
      void adapter.saveDraft(structuredClone(prototype)).then(
        (saved) => dispatch({ type: "saveDraftResolved", prototypeId, editSequence, target, ...saved }),
        () => dispatch({ type: "saveDraftFailed", prototypeId, editSequence, target }),
      );
    }, DRAFT_AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [adapter, effectiveWorkspaceAccess, state.sessionId, state.projectId, state.boardId, state.editSequenceByPrototype, state.pendingSavePrototypeIds, state.prototypes, state.saveErrorPrototypeIds, state.saveInFlight]);

  const homeRecoveryCallbacks = (): HomeRecoveryCallbacks => {
    let visit = homeVisit.current;
    let foreground = false;
    let inPlace = false;
    let sending = false;
    let canvasId: string | undefined;
    let prepared: SubmissionRecoveryRecord;
    const ownsNavigation = () => foreground && visit === homeVisit.current && activeHomeSubmission.current === prepared.id;
    return {
      retained(record) {
        const current = entryDraft.current;
        if (current.intent === record.draft.prompt && sameSubmissionDraft(record.draft, {
          prompt: current.intent, images: current.images, outputChoice: current.output, artifactReferences: [],
        })) setSubmittedEntry({ draft: current, id: record.id });
      },
      prepared(record, request) {
        prepared = record;
        // A navigation during local preparation must not reopen the old request.
        if (visit !== homeVisit.current) return;
        foreground = true;
        activeHomeSubmission.current = record.id;
        setNavigationMessage(undefined);
        setWorkspaceView("canvas");
        // A recovery card can already be inside its own canvas. Keep that
        // session's composer, selection and any other work mounted.
        inPlace = state.stage === "workspace" && state.projectId === webProjectId && state.boardId !== undefined
          && state.boardId === record.checkpoint.canvasId && state.boardId === request.canvas.canvasId;
        if (inPlace) return;
        invalidateCanvasNavigation();
        visit = homeVisit.current;
        dispatch({ type: "setIntent", value: request.canvas.intent });
        dispatch({ type: "enterWorkspace", placeholderId: record.id, anchor: request.generation.anchor, kind: request.generation.artifactKind });
      },
      canvasReady(id, record) {
        canvasId = id;
        void reloadCanvasSessions();
        if (!ownsNavigation() || inPlace) return;
        setWebConnection({ adapter: createHttpProductAdapter({ projectId: webProjectId, boardId: id }), manualLoad: true });
        dispatch({ type: "canvasCreated", placeholderId: record.id, projectId: webProjectId, boardId: id });
        const url = new URL(window.location.href);
        url.searchParams.set("canvasId", id);
        window.history.replaceState(window.history.state, "", url);
      },
      generating(request) {
        if (!ownsNavigation() || !inPlace) return;
        sending = true;
        const { anchor, artifactKind } = request.generation;
        const { label, size } = generationPlaceholderForKind(artifactKind, request.canvas.intent);
        dispatch({ type: "generationStarted", placeholderId: prepared.id, anchor, label, size, kind: artifactKind, retryHomeOnBoard: request.canvas.canvasId });
      },
      progress(phase) { if (ownsNavigation()) dispatch({ type: "generationProgressed", placeholderId: prepared.id, phase }); },
      interaction(value) { if (ownsNavigation()) receiveGenerationInteraction(prepared.id, value); },
      completed({ record, result, snapshot: observedSnapshot }, request) {
        void reloadCanvasSessions();
        if (!ownsNavigation()) return;
        const snapshot: WorkspaceSnapshot | undefined = result === undefined ? observedSnapshot : {
          projectId: webProjectId, boardId: result.boardId, boardRevision: result.boardRevision, contextRevisionId: result.contextRevisionId,
          projectName: request.canvas.title, intent: request.canvas.intent, prototypes: [result.prototype],
          conversations: [
            { id: `${result.prototype.generationId}:prompt`, role: "user", text: request.canvas.intent, createdAt: prepared.createdAt },
            { id: `${result.prototype.generationId}:result`, role: "assistant", text: isNativeGenerationKind(result.prototype.kind) ? `Created an editable ${result.prototype.kind === "scene" ? "3D Scene" : "Poster"}.` : `Created a durable ${result.prototype.kind} Draft.`, createdAt: new Date().toISOString() },
          ],
        };
        if (snapshot?.projectId !== webProjectId || snapshot.boardId !== request.canvas.canvasId) throw new Error("恢复的画布与原提交不一致，请重新打开原画布。");
        activeHomeSubmission.current = undefined;
        if (inPlace) {
          const generationId = record.checkpoint.generationId;
          if (result === undefined) dispatch({ type: "generationSubmissionObserved", sessionId: state.sessionId, placeholderId: record.id, snapshot, basePrototypes: state.prototypes,
            open: generationId === undefined ? undefined : { generationId, selectionAtStart: state.selection },
          });
          else dispatch({ type: "generationResolved", placeholderId: record.id, ...result, prompt: snapshot.conversations[0]!, response: snapshot.conversations[1]! });
          return;
        }
        const scoped = createHttpProductAdapter({ projectId: webProjectId, boardId: request.canvas.canvasId });
        setWebConnection({ adapter: scoped, manualLoad: true });
        const url = new URL(window.location.href);
        url.searchParams.set("canvasId", request.canvas.canvasId);
        window.history.replaceState(window.history.state, "", url);
        const recovered = snapshot.prototypes.some((prototype) => prototype.generationRecovery !== undefined);
        dispatch({ type: recovered ? "homeSubmissionObserved" : "workspaceLoaded", placeholderId: prepared.id, snapshot });
      },
      unconfirmed(record, message, options) {
        if (!ownsNavigation()) return;
        const completed = record.checkpoint.phase === "completed";
        const dismissed = options?.dismissed === true;
        if (inPlace) {
          activeHomeSubmission.current = undefined;
          if (sending) dispatch({ type: "workspaceFailed", placeholderId: record.id, message });
          if (dismissed) setNavigationMessage(message);
          return;
        }
        if (!completed && !dismissed) dispatch({ type: "workspaceFailed", placeholderId: record.id, message });
        if (completed || dismissed || canvasId === undefined) {
          // A saved result that failed to open or a deleted canvas must return
          // cleanly to Home rather than stranding an empty workspace placeholder.
          activeHomeSubmission.current = undefined;
          dispatch({ type: "newSession" });
          if (!options?.accessChanged && (dismissed || record.checkpoint.message !== message)) setNavigationMessage(message);
          const url = new URL(window.location.href);
          url.searchParams.delete("view");
          url.searchParams.delete("canvasId");
          window.history.replaceState(window.history.state, "", url);
        }
      },
    };
  };

  const retryHomeSubmission = (record: SubmissionRecoveryRecord) => {
    if (openingSession || homeRecovery.preparing || pendingCanvasChanges || !homeCanEdit) return;
    if (record.checkpoint.phase !== "completed" && !homeRecovery.runningIds.includes(record.id) && effectiveModelConfigured !== true) { openModelSettings(); return; }
    void homeRecovery.resume(record, homeRecoveryCallbacks()).catch((error: unknown) => {
      setNavigationMessage(localizeSubmissionError(error, "原提交暂时无法恢复。"));
    });
  };

  const dismissHomeSubmission = (record: SubmissionRecoveryRecord) => {
    if (openingSession || homeRecovery.preparing || pendingCanvasChanges || !homeCanEdit) return;
    void homeRecovery.dismiss(record).then(() => {
      setSubmittedEntry(previous => previous?.id === record.id ? undefined : previous);
    }).catch((error: unknown) => {
      setNavigationMessage(localizeSubmissionError(error, "暂时无法移除该恢复记录。"));
    });
  };

  const startWorkspace = (intent: string, allowUnreadableHomeRecords = false) => {
    if (homeReadOnly || openingSession || entryImagesBusy || homeRecovery.preparing || desktopRecoveryLock.current) return;
    if (usesWebCanvases && pendingCanvasChanges) {
      setNavigationMessage("请先打开当前画布并完成保存，再创建新画布。");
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
    const inferredPreset = recommendedPreset(intent) ?? "web";
    const selectedOutput = generationOutputSelection(entryPurpose, inferredPreset === "custom" ? nativeKindForIntent(intent) ?? inferredDiagramType ?? "diagram" : inferredPreset);
    const preset: EntryPreset = selectedOutput.kind === "web" || selectedOutput.kind === "mobile" ? selectedOutput.kind : "custom";
    const nativeKind = selectedOutput.kind === "poster" || selectedOutput.kind === "scene" ? selectedOutput.kind : undefined;
    const markEntryOutputSubmitted = () => {
      if (entryDraft.current === draft) setSubmittedEntry({ draft });
    };
    if (usesWebCanvases) {
      const visit = homeVisit.current;
      setEntryPreparationError(undefined);
      void homeRecovery.start({ prompt: intent, images: entryImages, artifactReferences: [], outputChoice: entryPurpose }, async () => {
        const context = await createHttpProductAdapter({ projectId: webProjectId }).loadProjectContext();
        if (context.projectId !== webProjectId) throw new Error("项目上下文属于另一工作空间，原输入仍保留。");
        return {
          canvas: { canvasId: window.crypto.randomUUID(), title: intent.slice(0, 42) || "Untitled canvas", intent },
          generation: {
            prompt: intent, artifactKind: selectedOutput.kind, scope: "canvas", placeholderId: nextClientId("prototype"), anchor: { x: 0, y: 0 },
            contextRevisionId: context.id, selectedNodeIds: [],
            ...(selectedOutput.purpose === undefined ? {} : { purpose: selectedOutput.purpose }),
            ...(entryImages.length === 0 ? {} : { referenceImages: entryImages, imageReferences: generationImageReferences(entryImages) }),
          },
        };
      }, homeRecoveryCallbacks(), { allowUnreadableHomeRecords }).catch((error: unknown) => {
        if (visit === homeVisit.current) setEntryPreparationError(localizeSubmissionError(error, "未能保留本次提交，原输入仍在。"));
      });
      return;
    }
    const placeholderId = nextClientId("prototype");
    const navigationRequest = canvasNavigationRequest.current;
    const desktopSubmissionId = isCanvasDesktop() ? nextClientId("submission") : undefined;
    const desktopExpectedAccountId = effectiveAuthUser?.actorId ?? null;
    const anchor = { x: 0, y: 0 };
    const request = {
      intent,
      ...(desktopSubmissionId === undefined ? {} : { desktopSubmissionId, desktopExpectedAccountId }),
      ...(nativeKind === undefined ? {} : { artifactKind: nativeKind }),
      ...(selectedOutput.purpose === undefined ? {} : { purpose: selectedOutput.purpose }),
      ...(entryImages.length === 0 ? {} : { referenceImages: entryImages, imageReferences: generationImageReferences(entryImages) }),
      preset,
      ...(preset !== "custom" ? {} : {
        customOutput: "software-diagram" as const,
        ...(inferredDiagramType === undefined ? {} : { diagramType: inferredDiagramType }),
      }),
      placeholderId,
      anchor,
      onDesktopPrepared: async (record: import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord) => {
        if (navigationRequest !== canvasNavigationRequest.current || currentDesktopActor.current !== desktopExpectedAccountId) throw new Error("画布或账号已改变；原请求已保留，本次没有开始生成。");
        markEntryOutputSubmitted();
        refreshDesktopRecovery();
        setActiveDesktopSession({ sessionId: record.scope.sessionId, projectId: record.scope.projectId });
        setDesktopSessions(await window.canvasDesktop!.sessions.list());
        if (navigationRequest !== canvasNavigationRequest.current || currentDesktopActor.current !== desktopExpectedAccountId) throw new Error("画布或账号已改变；原请求已保留，本次没有开始生成。");
      },
      onProgress: (phase: GenerationProgressUpdate) => { if (navigationRequest === canvasNavigationRequest.current) dispatch({ type: "generationProgressed", placeholderId, phase }); },
      onInteraction: (interaction: GenerationInteraction) => { if (navigationRequest === canvasNavigationRequest.current) receiveGenerationInteraction(placeholderId, interaction); },
    };
    if (!isCanvasDesktop() || window.canvasDesktop?.models.retainedGeneration === undefined) markEntryOutputSubmitted();
    setWorkspaceView("canvas");
    dispatch({ type: "setIntent", value: intent });
    dispatch({ type: "enterWorkspace", placeholderId, anchor, kind: selectedOutput.kind });
    const create = async () => {
      if (isCanvasDesktop()) {
        const sessionId = window.crypto.randomUUID();
        const snapshot = await createDesktopWorkspace(window.canvasDesktop!, adapter, request, sessionId, saved => { desktopSaveBases.current.set(saved.sessionId, saved.snapshot); });
        if (navigationRequest === canvasNavigationRequest.current) { setActiveDesktopSession({ sessionId, projectId: snapshot.projectId }); }
        return snapshot;
      }
      return adapter.createWorkspace(request);
    };
    void create().then(
      (snapshot) => afterNextPaint(() => { if (snapshot !== undefined && navigationRequest === canvasNavigationRequest.current) dispatch({ type: "workspaceLoaded", placeholderId, snapshot }); }),
      (error: unknown) => {
        if (navigationRequest !== canvasNavigationRequest.current) return;
        const message = error instanceof Error ? error.message : "Generation failed.";
        dispatch({ type: "workspaceFailed", placeholderId, message });
      },
    ).finally(refreshDesktopRecovery);
  };
  const createWorkspace = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const intent = entryIntent.trim();
    startWorkspace(intent);
  };

  const rejectLifecycle = (error: unknown) => {
    dispatchOperator({
      type: "rejected",
      code: error instanceof LifecycleApiError ? error.code : "agent_request_failed",
      message: error instanceof Error ? error.message : "Canvas Agent request failed.",
    });
  };

  const monitorTask = async (boardId: string, taskId: string): Promise<AgentTaskObservation> => {
    taskMonitors.current.get(taskId)?.abort();
    const controller = new AbortController();
    taskMonitors.current.set(taskId, controller);
    const seenInteractions = new Set<string>();
    let afterSequence = 0;
    try {
      while (!controller.signal.aborted) {
        if (typeof document !== "undefined" && document.hidden) {
          await waitForVisibilityOrDelay(1_000, controller.signal);
          continue;
        }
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
            entry: { id: `agent-result:${taskId}:${taskAttempt.task.currentAttemptNumber}`, role: "assistant", text: `Canvas Agent prepared ${candidateSets.length} reviewable Candidate${candidateSets.length === 1 ? "" : "s"}.`, createdAt: new Date().toISOString() },
          });
          return "terminal";
        }
        if (status === "failed" || status === "timed_out" || status === "cancelled") return "terminal";
        await waitForVisibilityOrDelay(1_000, controller.signal);
      }
      controller.signal.throwIfAborted();
      return "interrupted";
    } catch (error) {
      if (taskMonitors.current.get(taskId) === controller) throw error;
      return "interrupted";
    } finally {
      if (taskMonitors.current.get(taskId) === controller) {
        taskMonitors.current.delete(taskId);
        setGenerationInteractions((current) => current.filter((pending) => pending.taskId !== taskId));
        for (const id of seenInteractions) answeredTaskInteractions.current.delete(id);
      }
    }
  };

  const agentRecovery = useAgentSubmissionRecovery({
    enabled: usesWebCanvases && state.stage === "workspace",
    scope: accountActorId === undefined || state.projectId === undefined || state.boardId === undefined ? undefined : { actorId: accountActorId, projectId: state.projectId, boardId: state.boardId },
    canEdit: webSubmissionCanEdit,
    createTask: lifecycleApi.createTask,
    observeTask: monitorTask,
    started(record) {
      const id = `${record.id}:prompt`;
      if (!state.conversations.some(entry => entry.id === id)) dispatch({ type: "conversationAdded", entry: { id, role: "user", text: record.draft.prompt, createdAt: record.createdAt } });
      dispatchOperator({ type: "context", boardId: record.scope.boardId! });
      dispatchOperator({ type: "busy", action: record.checkpoint.taskId === undefined ? "create" : "load" });
    },
    retainedFailure(taskId) {
      if (taskId !== undefined && taskMonitors.current.has(taskId)) return;
      if (taskId !== undefined) setGenerationInteractions(current => current.filter(pending => pending.taskId !== taskId));
      dispatchOperator({ type: "idle", disconnectedTaskId: taskId });
    },
    rejected: rejectLifecycle,
  });

  const submitAgentTask = async (
    prompt: string,
    artifactReferences: ArtifactReferencePin[],
    selected: NonNullable<ReturnType<typeof currentPrototype>>,
    referenceImages: GenerationImageAttachment[] = [],
    purpose?: "design" | "prototype",
  ): Promise<PromptSubmissionAcknowledgement | false | void> => {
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
    const imageReferences = generationImageReferences(referenceImages);
    const input: CreateTaskInput = {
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
    };
    if (usesWebCanvases) {
      const pageLabel = selected.kind === "mobile" || selected.kind === "web" ? selected.pages.find(page => page.id === pageId)?.name : undefined;
      return agentRecovery.start(input, { prompt, images: referenceImages, artifactReferences: artifactReferences.map(pin => ({ ...pin })), ...(purpose === undefined ? {} : { outputChoice: purpose }),
        target: { label: selected.title, boardElementId: selected.boardElementId,
          ...(selected.artifactRevisionId === undefined ? {} : { artifactRevisionId: selected.artifactRevisionId }),
          ...(pageId === undefined ? {} : { pageId, ...(pageLabel === undefined ? {} : { pageLabel }) }),
        },
      });
    }
    dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() } });
    dispatchOperator({ type: "context", boardId });
    dispatchOperator({ type: "busy", action: "create" });
    try {
      const created = await lifecycleApi.createTask(boardId, input);
      if (navigation !== canvasNavigationRequest.current) return;
      dispatchOperator({ type: "taskLoaded", taskAttempt: created });
      void monitorTask(boardId, created.task.task.id).catch((error: unknown) => { if (navigation === canvasNavigationRequest.current) rejectLifecycle(error); });
      return { retained: true };
    } catch (error) {
      if (navigation === canvasNavigationRequest.current) rejectLifecycle(error);
      throw error;
    }
  };

  const generationRecoveryCallbacks = (openRequest?: number): GenerationRecoveryCallbacks => {
    const basePrototypes = state.prototypes;
    return {
      sending(record, request) {
        const presentation = generationPlaceholderForKind(request.artifactKind, request.prompt);
        dispatch({ type: "generationStarted", placeholderId: record.id, anchor: request.anchor, label: presentation.label, size: presentation.size, kind: request.artifactKind, retainedSubmission: true });
      },
      progress(record, phase) { dispatch({ type: "generationProgressed", placeholderId: record.id, phase }); },
      interaction(record, interaction) { receiveGenerationInteraction(record.id, interaction); },
      completed({ record, result, snapshot }) {
        if (snapshot !== undefined) {
          const generationId = record.checkpoint.generationId;
          dispatch({ type: "generationSubmissionObserved", sessionId: state.sessionId, placeholderId: record.id, snapshot, basePrototypes,
            open: openRequest === generationOpenRequest.current && generationId !== undefined ? { generationId, selectionAtStart: state.selection } : undefined,
          });
        } else if (result !== undefined) dispatch({ type: "generationResolved", placeholderId: record.id, ...result,
          prompt: { id: `${record.id}:prompt`, role: "user", text: record.draft.prompt, createdAt: record.createdAt },
          response: { id: `${record.id}:result`, role: "assistant", text: `Created ${result.prototype.title} as an editable ${result.prototype.kind === "scene" ? "3D Scene" : result.prototype.kind === "poster" ? "Poster" : "Draft"}.`, createdAt: new Date().toISOString() },
        });
      },
      failed(record, message) {
        if (record.checkpoint.phase !== "completed") dispatch({ type: "generationFailed", placeholderId: record.id, message });
      },
    };
  };

  const submitPrompt = async ({ prompt, artifactReferences, referenceImages = [], purpose, artifactKind: selectedKind }: PromptSubmission): Promise<PromptSubmissionAcknowledgement | void> => {
    if (desktopRecoveryLock.current) throw new Error("正在恢复原提交，请等待处理完成。当前输入仍保留。");
    const navigation = canvasNavigationRequest.current;
    const selected = currentPrototype(state);
    if (
      selected !== undefined
      && isNativePrototype(selected)
      && state.promptScope === "prototype"
      && !isHistoricalPrototype(selected)
      && (selected.status === "draft" || selected.status === "kept")
      && selected.artifactRevisionId !== undefined
      && selected.boardElementId === selected.id
      && nativeArtifacts?.edit !== undefined
    ) {
      return nativeArtifacts.edit({
        placementId: selected.id,
        artifactId: selected.artifactId,
        revisionId: selected.artifactRevisionId,
        goal: prompt.trim(),
        scope: "document",
        objectIds: [],
      });
    }
    const targetError = scopedPromptTargetError(state);
    if (targetError !== undefined) {
      dispatchOperator({ type: "rejected", code: "invalid_edit_target", message: targetError });
      return;
    }
    if (
      selected !== undefined
      && (state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection")
    ) {
      const acknowledgement = await submitAgentTask(prompt, artifactReferences, selected, referenceImages, purpose);
      if (acknowledgement !== false) return acknowledgement;
    }
    const localEdit = selected !== undefined && (state.promptScope === "prototype" || state.promptScope === "page" || state.promptScope === "selection") ? selected : undefined;
    const preset = recommendedPreset(prompt);
    const { kind: artifactKind } = generationOutputSelection(selectedKind ?? purpose ?? "auto", nativeKindForIntent(prompt) ?? (preset === "mobile" || preset === "web" ? preset : diagramTypeForIntent(prompt) ?? "diagram"));
    const presentation = localEdit === undefined
      ? generationPlaceholderForKind(artifactKind, prompt)
      : { label: localEdit.title, size: prototypeSize(localEdit), kind: localEdit.kind };
    const selectedSize = selected === undefined ? presentation.size : prototypeSize(selected);
    const placeholderId = nextClientId("prototype");
    const preferredAnchor = selected === undefined
      ? { x: (640 - state.viewport.x) / state.viewport.zoom, y: (300 - state.viewport.y) / state.viewport.zoom }
      : { x: selected.x + selectedSize.width + 96, y: selected.y };
    const anchor = state.promptScope === "generate-here"
      ? preferredAnchor
      : nextAutomaticPrototypeAnchor(state.prototypes, preferredAnchor, presentation.size);
    if (usesWebCanvases && (state.promptScope === "canvas" || state.promptScope === "generate-here")) {
      if (state.contextRevisionId === undefined) throw new Error("请等待原画布上下文载入后再提交。");
      const pageId = state.selection.pageId ?? ((selected?.kind === "mobile" || selected?.kind === "web") ? selected.activePageId : undefined);
      return generationRecovery.start({ prompt, artifactKind, scope: state.promptScope, placeholderId, anchor,
        contextRevisionId: state.contextRevisionId, selectedNodeIds: [...state.selection.nodeIds],
        ...(selected === undefined ? {} : { currentPrototype: structuredClone(selected) }),
        ...(pageId === undefined ? {} : { pageId }),
        artifactReferences: structuredClone(artifactReferences), ...(purpose === undefined ? {} : { purpose }),
        ...(referenceImages.length === 0 ? {} : { referenceImages: structuredClone(referenceImages), imageReferences: generationImageReferences(referenceImages) }),
      }, { prompt, images: referenceImages, artifactReferences: artifactReferences.map(pin => ({ ...pin })), outputChoice: selectedKind ?? purpose ?? "auto" }, generationRecoveryCallbacks());
    }
    const desktopRetention = isCanvasDesktop() && window.canvasDesktop?.models.retainedGeneration !== undefined;
    const desktopSubmissionId = isCanvasDesktop() ? nextClientId("submission") : undefined;
    const desktopExpectedAccountId = effectiveAuthUser?.actorId ?? null;
    let acknowledge!: (value: PromptSubmissionAcknowledgement) => void, rejectPreparation!: (reason: unknown) => void;
    const preparation = desktopRetention ? new Promise<PromptSubmissionAcknowledgement>((resolve, reject) => { acknowledge = resolve; rejectPreparation = reject; }) : undefined;
    if (!desktopRetention) dispatch({ type: "generationStarted", placeholderId, anchor, label: presentation.label, size: presentation.size, kind: presentation.kind });
    const generate = async () => {
      if (isCanvasDesktop()) {
        if (activeDesktopSessionId === undefined || state.projectId === undefined || activeDesktopProjectId !== state.projectId) throw new Error("Wait for the Canvas to finish saving before generating native content.");
        // The autosave effect may not have run for this session yet. Persist the
        // captured Canvas before the model can stage session-owned resources.
        const snapshot = desktopSessionSnapshot(state);
        const candidate = { sessionId: activeDesktopSessionId, projectId: state.projectId, serialized: JSON.stringify(snapshot), snapshot, expectedAccountId: desktopExpectedAccountId, workspaceSessionId: state.sessionId };
        latestDesktopSave.current = candidate;
        await persistDesktopSession(candidate);
      }
      return adapter.generate({
        prompt,
        ...(isCanvasDesktop() && activeDesktopSessionId !== undefined ? { desktopSessionId: activeDesktopSessionId } : {}),
        ...(desktopSubmissionId === undefined ? {} : { desktopSubmissionId, desktopExpectedAccountId }),
        ...(preparation === undefined ? {} : { onDesktopPrepared: () => {
          if (navigation !== canvasNavigationRequest.current || currentDesktopActor.current !== desktopExpectedAccountId) throw new Error("画布或账号已改变；原请求已保留，本次没有开始生成。");
          dispatch({ type: "generationStarted", placeholderId, anchor, label: presentation.label, size: presentation.size, kind: presentation.kind, retainedSubmission: true });
          refreshDesktopRecovery();
          acknowledge({ retained: true });
        } }),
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
      });
    };
    const operation = generate().then(async generated => {
      const { generatedResources, resourceSessionId, ...result } = generated;
      const recovery = window.canvasDesktop?.models.retainedGeneration;
      if (desktopSubmissionId !== undefined && activeDesktopSessionId !== undefined && recovery?.deliver !== undefined) {
        const current = recoveryWorkspace.current;
        const baseSnapshot = current.projectId === state.projectId && current.sessionId === state.sessionId ? desktopSessionSnapshot(current) : desktopSessionSnapshot(state);
        if (current.sessionId === state.sessionId && currentDesktopActor.current === desktopExpectedAccountId) {
          await persistDesktopSession({ sessionId: activeDesktopSessionId, projectId: baseSnapshot.projectId, serialized: JSON.stringify(baseSnapshot), snapshot: baseSnapshot, expectedAccountId: desktopExpectedAccountId, workspaceSessionId: state.sessionId });
        }
        const saved = await window.canvasDesktop!.sessions.read(activeDesktopSessionId);
        if (saved === undefined) throw new Error("The original Canvas is unavailable; the generated result is retained.");
        const delivered = await recovery.deliver({ sessionId: activeDesktopSessionId, submissionId: desktopSubmissionId, expectedLocalRevision: saved.localRevision });
        if (navigation === canvasNavigationRequest.current && currentDesktopActor.current === desktopExpectedAccountId) dispatch({ type: "desktopSnapshotSaved", baseSnapshot, snapshot: normalizeWorkspaceSnapshot(delivered.session.snapshot), expectedSessionId: state.sessionId, completedPlaceholderId: placeholderId });
        setDesktopSessions(await window.canvasDesktop!.sessions.list());
        return { ...result, desktopDelivered: true as const };
      }
      if (isCanvasDesktop() && (result.prototype.kind === "poster" || result.prototype.kind === "scene")) {
        if (activeDesktopSessionId === undefined) throw new Error("Wait for the Canvas to finish saving before generating native content.");
        await desktopSaveQueue.current;
        return persistDesktopNativeGeneration(window.canvasDesktop!, activeDesktopSessionId, result.prototype, { generatedResources, resourceSessionId });
      }
      return result;
    }).then(
      (result) => { if ("desktopDelivered" in result) return { retained: true } as const; afterNextPaint(() => { if (navigation === canvasNavigationRequest.current) dispatch({
        ...(localEdit === undefined ? { type: "generationResolved" as const } : { type: "artifactEditResolved" as const, basePrototype: localEdit }),
        placeholderId,
        ...result,
        prompt: { id: nextClientId("conversation"), role: "user", text: prompt, createdAt: new Date().toISOString() },
        response: { id: nextClientId("conversation"), role: "assistant", text: localEdit === undefined ? `Created ${result.prototype.title} as an editable ${result.prototype.kind === "scene" ? "3D Scene" : result.prototype.kind === "poster" ? "Poster" : "Draft"}.` : `Updated ${result.prototype.title}. You can undo this edit.`, createdAt: new Date().toISOString() },
      }); }); return { retained: true } as const; },
      (error: unknown) => { if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Generation failed." }); throw error; },
    );
    if (preparation !== undefined) { void operation.then(acknowledge, rejectPreparation).finally(refreshDesktopRecovery); return preparation; }
    return operation;
  };

  const resumeGeneration = (placeholderId: string) => {
    const pending = state.prototypes.find((prototype) => prototype.id === placeholderId);
    const recovery = pending?.generationRecovery;
    if (adapter.resumeGeneration === undefined || pending?.generationId === undefined || !recovery?.canResume
      || effectiveWorkspaceAccess?.capabilities.edit !== true || state.busyGenerationIds.length > 0 || resumingGenerations.current.has(pending.generationId)) return;
    const generationId = pending.generationId;
    const navigation = canvasNavigationRequest.current;
    resumingGenerations.current.add(generationId);
    dispatch({ type: "generationResumed", placeholderId });
    void adapter.resumeGeneration({
      generationId,
      onProgress: (phase) => { if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationProgressed", placeholderId, phase }); },
      onInteraction: (interaction) => { if (navigation === canvasNavigationRequest.current) receiveGenerationInteraction(placeholderId, interaction); },
    }).then((result) => {
      if (navigation !== canvasNavigationRequest.current) return;
      dispatch({ type: "generationResolved", placeholderId, ...result,
        prompt: { id: `${generationId}:prompt`, role: "user", text: recovery.intent, createdAt: recovery.createdAt },
        response: { id: `${generationId}:result`, role: "assistant", text: `Resumed and completed ${result.prototype.title}.`, createdAt: new Date().toISOString() },
      });
      void adapter.loadWorkspace().then((snapshot) => {
        if (navigation === canvasNavigationRequest.current) dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
      }).catch(() => undefined);
    }, (error: unknown) => {
      if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Generation could not be resumed. Saved progress is preserved." });
    }).finally(() => { resumingGenerations.current.delete(generationId); });
  };

  const takeOverGeneration = async (placeholderId: string): Promise<string | undefined> => {
    const pending = state.prototypes.find(prototype => prototype.id === placeholderId), recovery = pending?.generationRecovery;
    if (adapter.takeOverGeneration === undefined || pending?.generationId === undefined || !recovery?.canResume || !recovery.hasNativeDraft
      || effectiveWorkspaceAccess?.capabilities.edit !== true || state.busyGenerationIds.length > 0 || resumingGenerations.current.has(pending.generationId)) return;
    const generationId = pending.generationId, navigation = canvasNavigationRequest.current;
    resumingGenerations.current.add(generationId);
    dispatch({ type: "generationResumed", placeholderId, mode: "manual" });
    try {
      const result = await adapter.takeOverGeneration(generationId);
      if (navigation !== canvasNavigationRequest.current) return;
      dispatch({ type: "generationResolved", placeholderId, ...result,
        prompt: { id: `${generationId}:prompt`, role: "user", text: recovery.intent, createdAt: recovery.createdAt },
        response: { id: `${generationId}:result`, role: "assistant", text: "Saved the existing draft for manual editing. Review its unfinished checks before using it.", createdAt: new Date().toISOString() },
      });
      return result.prototype.id;
    } catch (error) {
      if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "The saved draft could not be opened. Reload the canvas to check its saved state." });
    } finally { resumingGenerations.current.delete(generationId); }
  };

  const [variantGenerationSession, setVariantGenerationSession] = useState<string>();
  const variantGenerationAttempt = useRef<{ sessionId: string } | undefined>(undefined);
  const variantWorkPending = resourceMutationPending || canvasOrganizationPending || savingProjectContext || needsProjectContext
    || operator.busy !== undefined || ["created", "planning", "queued", "running"].includes(operator.selected?.task.task.status ?? "")
    || Object.values(operator.candidateActions).some(action => action.busy === "apply");
  const variantContext = useRef({ state, canEdit: effectiveWorkspaceAccess?.capabilities.edit === true, pending: variantWorkPending });
  // Model discovery may finish after another UI commit. Read the committed
  // source and admission conditions before creating placeholders or requests.
  useLayoutEffect(() => { variantContext.current = { state, canEdit: effectiveWorkspaceAccess?.capabilities.edit === true, pending: variantWorkPending }; }, [effectiveWorkspaceAccess, state, variantWorkPending]);
  const generateVariants = (isEditorReady: () => boolean = () => true) => {
    const navigation = canvasNavigationRequest.current;
    const selected = currentPrototype(state);
    if (selected === undefined || selected.artifactRevisionId === undefined || state.projectId === undefined
      || isCanvasDesktop() || !variantContext.current.canEdit || variantContext.current.pending
      || variantGenerationAttempt.current?.sessionId === state.sessionId || variantGenerationUnavailableReason(state) !== undefined
      || resourceMutationLock.current === state.sessionId || candidateApplyInFlight.current !== undefined || !isEditorReady()) return;
    const attempt = { sessionId: state.sessionId };
    variantGenerationAttempt.current = attempt;
    setVariantGenerationSession(state.sessionId);
    const sourceSize = prototypeSize(selected);
    // A resized source does not change the dimensions of newly generated cards.
    const size = isNativeGenerationKind(selected.kind) ? nativeGenerationSize(selected.kind) : sourceSize;
    const planned = [...state.prototypes];
    let preferredAnchor = { x: selected.x + sourceSize.width + 96, y: selected.y };
    void (async () => {
      try {
        const { models } = await workflows.listModels(state.projectId!);
        if (navigation !== canvasNavigationRequest.current) return;
        const latest = variantContext.current;
        if (!latest.canEdit || latest.pending || !isEditorReady() || !variantSourceStillCurrent(state, latest.state)
          || variantGenerationUnavailableReason(latest.state) !== undefined || resourceMutationLock.current === state.sessionId || candidateApplyInFlight.current !== undefined) {
          throw new Error("The source or Canvas changed while models were loading. Choose the saved source and try again.");
        }
        if (models.length < 2) throw new Error("Cross-model variants require at least two enabled models.");
        const variants = models.slice(0, 2).map((model) => {
          const placeholderId = nextClientId("variant");
          const anchor = nextAutomaticPrototypeAnchor(planned, preferredAnchor, size);
          planned.push({ ...selected, ...size, id: placeholderId, artifactId: placeholderId, boardElementId: undefined, x: anchor.x, y: anchor.y });
          preferredAnchor = { x: anchor.x + size.width + 96, y: anchor.y };
          dispatch({ type: "generationStarted", placeholderId, anchor, label: `${selected.title} · ${model.displayName}`, size, kind: selected.kind });
          return { model, placeholderId, anchor };
        });
        for (const { model, placeholderId, anchor } of variants) {
          if (navigation !== canvasNavigationRequest.current) return;
          try {
            const result = await adapter.generate({
              prompt: `Create an independent ${model.displayName} variant of ${selected.title}`,
              scope: "prototype",
              ...(isHtmlPrototype(selected) ? { purpose: selected.html.purpose ?? "prototype" } : {}),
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
              ...result,
              prompt: { id: nextClientId("conversation"), role: "user", text: `Generate ${model.displayName} variant`, createdAt: new Date().toISOString() },
              response: { id: nextClientId("conversation"), role: "assistant", text: `${result.prototype.title} is ready on independent ${model.displayName} lineage.`, createdAt: new Date().toISOString() },
            }); });
          } catch (error) {
            if (navigation === canvasNavigationRequest.current) dispatch({ type: "generationFailed", placeholderId, message: error instanceof Error ? error.message : "Variant generation failed." });
          }
        }
      } catch (error) {
        if (navigation === canvasNavigationRequest.current) dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "system", text: error instanceof Error ? error.message : "Variant models could not be loaded.", createdAt: new Date().toISOString() } });
      } finally {
        if (variantGenerationAttempt.current === attempt) { variantGenerationAttempt.current = undefined; setVariantGenerationSession(undefined); }
      }
    })();
  };

  const keepSelected = () => {
    const selected = currentPrototype(state);
    if (selected === undefined || state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0) return;
    dispatch({ type: "setSyncStatus", status: "saving" });
    const target = prototypeMutationTarget(state, selected);
    void adapter.keep(selected).then(
      (kept) => dispatch(kept.id === target.prototypeId && kept.artifactId === target.artifactId
        ? { type: "keepSelected", target, artifactRevisionId: kept.artifactRevisionId, version: kept.version }
        : { type: "prototypeMutationFailed", target }),
      () => dispatch({ type: "prototypeMutationFailed", target }),
    );
  };

  const mutateBoardHistory = async (entry: BoardHistoryEntry): Promise<void> => {
    if (boardHistory === undefined || effectiveWorkspaceAccess?.capabilities.edit !== true) throw new Error("This canvas is read only.");
    if (candidateApplyInFlight.current !== undefined) throw new Error("Wait for the Candidate to finish applying before changing canvas history.");
    if (resourceMutationLock.current === state.sessionId || canvasOrganizationPending) throw new Error("Wait for the current placement change to finish.");
    if (state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0 || state.hasLocalOnlyChanges || state.saveErrorPrototypeIds.length > 0) throw new Error("Save or discard local changes before changing canvas history.");
    const sessionId = state.sessionId;
    const navigation = canvasNavigationRequest.current;
    resourceMutationLock.current = sessionId;
    setResourceMutationSession(sessionId);
    try {
      const mutationId = await boardHistory.mutate(entry);
      const snapshot = await adapter.loadWorkspace();
      if (navigation !== canvasNavigationRequest.current || recoveryWorkspace.current.sessionId !== sessionId) return;
      dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes, expectedSessionId: sessionId, clearHistory: true });
      boardHistory.completeMutation(mutationId);
    } finally {
      if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined;
      setResourceMutationSession((current) => current === sessionId ? undefined : current);
    }
  };

  const mutateResource = async (action: ResourceAction): Promise<void> => {
    if (resourceLibrary === undefined || effectiveWorkspaceAccess?.capabilities.edit !== true) throw new Error("This canvas is read only.");
    if (resourceMutationLock.current === state.sessionId || canvasOrganizationPending) throw new Error("Wait for the current placement change to finish.");
    if (state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0 || state.hasLocalOnlyChanges || state.saveErrorPrototypeIds.length > 0) throw new Error("Save or discard local changes before changing a placement.");
    if ("target" in action) {
      const current = state.prototypes.find((prototype) => prototype.id === action.target.id);
      if (current === undefined || current.artifactId !== action.target.artifactId || current.artifactRevisionId !== action.target.artifactRevisionId || current.elementRevision !== action.target.elementRevision) throw new Error("This placement has changed. Select it again before retrying.");
    }
    const sessionId = state.sessionId;
    const navigation = canvasNavigationRequest.current;
    resourceMutationLock.current = sessionId;
    setResourceMutationSession(sessionId);
    try {
      // Append below all placements, including children positioned inside frames.
      // The new resource may be wider than any currently mounted card.
      const anchor = { x: 120, y: 80 + Math.max(40, ...state.frames.map((frame) => frame.y + frame.height), ...state.prototypes.map((prototype) => prototype.y + (state.frames.find((frame) => frame.id === prototype.frameId)?.y ?? 0) + prototypeSize(prototype).height + 42)) };
      if (isCanvasDesktop()) await flushDesktopSession();
      const receipt = await resourceLibrary.mutate(action, anchor);
      const snapshot = isCanvasDesktop() && activeDesktopSessionId !== undefined ? (await syncDesktopStoredRecord(activeDesktopSessionId))?.snapshot : await adapter.loadWorkspace();
      if (snapshot === undefined || snapshot.boardId !== (state.boardId ?? activeDesktopSessionId) || (snapshot.boardRevision ?? -1) < receipt.boardRevision) throw new Error("The placement was saved, but this canvas has not refreshed yet. Retry the same action to reload it.");
      if (navigation !== canvasNavigationRequest.current || recoveryWorkspace.current.sessionId !== sessionId) return;
      dispatch(resourceReconciliation(state, snapshot, action, receipt));
      resourceLibrary.completeMutation(receipt.mutationId);
    } finally {
      if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined;
      setResourceMutationSession((current) => current === sessionId ? undefined : current);
    }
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
    const selected = currentPrototype(state);
    if (selected === undefined || selected.artifactId !== artifactId) throw new Error("Select the placement to restore.");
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
        selected.id,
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
    const target = prototypeMutationTarget(state, selected);
    void adapter.discard(selected).then(
      () => dispatch({ type: "revertSelected", target }),
      () => dispatch({ type: "prototypeMutationFailed", target }),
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
    if (resourceMutationLock.current === state.sessionId || canvasOrganizationPending) {
      dispatchOperator({ type: "candidateActionRejected", candidateSetId: candidate.id, code: "placement_change_pending", message: "Wait for the current placement or history change to finish before applying a Candidate." });
      return;
    }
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
    const attemptKey = JSON.stringify([state.sessionId, candidate.id, candidate.baseBoardSequence]);
    let attempt = candidateApplyAttempts.current.get(attemptKey);
    if (attempt === undefined) {
      attempt = createCandidateApplyAttempt(lifecycleApi, boardId, candidate.id, { idempotencyKey: nextClientId("candidate-apply"), expectedBaseBoardSequence: candidate.baseBoardSequence });
      setBoundedMapEntry(candidateApplyAttempts.current, attemptKey, attempt, MAX_CACHED_ATTEMPTS);
    }
    void attempt.run().then(async (result) => {
      if (requestId !== candidateApplyRequest.current) return;
      if (result.status === "conflict") {
        dispatchOperator({ type: "candidateConflict", candidateSetId: candidate.id, report: result.report });
        return;
      }
      const snapshot = await adapter.loadWorkspace();
      if (requestId !== candidateApplyRequest.current) return;
      if (snapshot.projectId !== state.projectId || snapshot.boardId !== boardId) throw new Error("The Candidate was accepted, but Canvas returned a different workspace. Retry Apply to refresh the same transaction.");
      const response = { id: nextClientId("conversation"), role: "assistant" as const, text: "Applied the reviewed Candidate to the Canvas.", createdAt: new Date().toISOString() };
      if (basePrototypes !== undefined) dispatch({ type: "artifactRevisionsReconciled", snapshot, basePrototypes, response });
      else {
        dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes });
        dispatch({ type: "conversationAdded", entry: response });
      }
      dispatchOperator({ type: "candidateApplied", candidateSetId: candidate.id, transactionId: result.transactionId, appliedRevisionIds: result.appliedRevisionIds });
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
    projectContextRead.current = undefined;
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
      const runningSubmission = homeRecovery.runningRecordForCanvas(sessionId);
      if (runningSubmission !== undefined) {
        retryHomeSubmission(runningSubmission);
        return;
      }
      if (sessionId === state.boardId && !failedInitialGeneration) {
        generationRecovery.attachCurrent(generationRecoveryCallbacks());
        setNavigationMessage(undefined);
        setWorkspaceView("canvas");
        dispatch({ type: "openSession" });
        return;
      }
      if (pendingCanvasChanges) {
        setNavigationMessage("请先打开当前画布并完成保存，再切换画布。");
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
    invalidateCanvasNavigation();
    void flushDesktopSession().then(() => desktop.sessions.read(sessionId)).then((record) => {
      if (requestId !== desktopSessionLoadRequest.current || record === undefined) return;
      const serialized = JSON.stringify(record.snapshot);
      lastPersistedDesktopSnapshot.current = serialized;
      scheduledDesktopSnapshot.current = undefined;
      setBoundedMapEntry(desktopSaveBases.current, record.sessionId, normalizeWorkspaceSnapshot(record.snapshot), MAX_CACHED_DESKTOP_BASES);
      latestDesktopSave.current = { sessionId: record.sessionId, projectId: record.projectId, serialized, snapshot: normalizeWorkspaceSnapshot(record.snapshot), expectedAccountId: currentDesktopActor.current, workspaceSessionId: state.sessionId };
      setActiveDesktopSession({ sessionId: record.sessionId, projectId: record.projectId });
      setNavigationMessage(undefined);
      setWorkspaceView("canvas");
      dispatch({ type: "sessionLoaded", snapshot: normalizeWorkspaceSnapshot(record.snapshot) });
      dispatch({ type: "openSession" });
    }).catch((error: unknown) => {
      if (requestId === desktopSessionLoadRequest.current) {
        setNavigationMessage(error instanceof Error ? error.message : "无法打开本机画布，请重试。");
      }
    });
  };

  const deleteSession = async (sessionId: string) => {
    if (openingSession) throw new Error("正在打开画布，请稍后重试。");
    const deletingCurrent = sessionId === (isCanvasDesktop() ? activeDesktopSessionId : state.boardId);
    if (deletingCurrent && (state.busyGenerationIds.length > 0 || state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0)) {
      throw new Error("这个画布正在生成或保存，请完成后再删除。");
    }
    if (usesWebCanvases) {
      await canvasSessions.delete(sessionId);
      void homeRecovery.dismissCanvas(sessionId);
      canvasListRequest.current += 1;
      setWebSessions(current => current.filter(session => session.canvasId !== sessionId));
      setSessionsLoading(false);
      setSessionsMessage(undefined);
      setNavigationMessage(undefined);
    } else {
      const desktop = window.canvasDesktop;
      if (desktop === undefined) return;
      await flushDesktopSession();
      await desktop.sessions.archive(sessionId);
      setDesktopSessions(current => current.filter(session => session.sessionId !== sessionId));
    }
    if (!deletingCurrent) return;
    invalidateCanvasNavigation();
    desktopSessionLoadRequest.current += 1;
    lastPersistedDesktopSnapshot.current = undefined;
    scheduledDesktopSnapshot.current = undefined;
    latestDesktopSave.current = undefined;
    setActiveDesktopSession(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete("canvasId");
    url.searchParams.delete("view");
    window.history.replaceState(window.history.state, "", url);
    setWorkspaceView("canvas");
    dispatch({ type: "newSession" });
  };

  const returnHome = () => {
    const retainedInitialRequest = usesWebCanvases && activeHomeSubmission.current !== undefined && state.busyGenerationIds.includes(activeHomeSubmission.current);
    const url = new URL(window.location.href);
    if (isCanvasDesktop()) invalidateCanvasNavigation();
    url.searchParams.delete("view");
    if (retainedInitialRequest) {
      // The durable request can finish in the background. Release only its
      // initial placeholder so it cannot block or replace a newer Home draft.
      invalidateCanvasNavigation();
      url.searchParams.delete("canvasId");
    }
    activeHomeSubmission.current = undefined;
    window.history.replaceState(window.history.state, "", url);
    if (usesWebCanvases) setSessionsLoading(true);
    setWorkspaceView("canvas");
    dispatch({ type: retainedInitialRequest ? "newSession" : "returnHome" });
  };

  const leaveWorkspaceRef = useRef<WorkspaceLeaveGuard | null>(null);
  const newSession = useCallback(() => {
    if (homeReadOnly || openingSession || entryImagesBusy) return false;
    if (usesWebCanvases && pendingCanvasChanges) {
      setNavigationMessage("请先打开当前画布并完成保存，再创建新画布。");
      return false;
    }
    if (entryAtRisk && !window.confirm("新建画布会丢弃首页尚未提交的文字和图片。确定新建吗？")) return false;
    const resetEntry = () => {
      setEntryPreparationError(undefined);
      setSubmittedEntry(undefined);
      setEntryIntent(""); setEntryImages([]); setEntryPurpose("auto");
      dispatch({ type: "newSession" });
    };
    if (usesWebCanvases) {
      invalidateCanvasNavigation();
      setNavigationMessage(undefined);
      const url = new URL(window.location.href);
      url.searchParams.delete("canvasId");
      url.searchParams.delete("view");
      window.history.replaceState(window.history.state, "", url);
      setProjectContext(undefined);
      setWorkspaceView("canvas");
      resetEntry();
      return;
    }
    const request = ++desktopSessionLoadRequest.current;
    const original = entryDraft.current;
    const { sessionId, stage } = recoveryWorkspace.current;
    const resetDesktopSession = () => {
      invalidateCanvasNavigation();
      lastPersistedDesktopSnapshot.current = undefined;
      scheduledDesktopSnapshot.current = undefined;
      latestDesktopSave.current = undefined;
      setActiveDesktopSession(undefined);
      setNavigationMessage(undefined);
      setWorkspaceView("canvas");
      setModelSettingsOpen(false);
      setDesktopAccountOpen(false);
      resetEntry();
    };
    void flushDesktopSession().then(() => {
      const current = recoveryWorkspace.current;
      if (request !== desktopSessionLoadRequest.current || entryDraft.current !== original || current.sessionId !== sessionId || current.stage !== stage) return;
      // Input may have changed during the save. Only the mounted workspace
      // can authorize leaving with its latest chat, workflow or editor draft.
      if (stage === "workspace") leaveWorkspaceRef.current?.(resetDesktopSession);
      else resetDesktopSession();
    }).catch((error: unknown) => {
      setNavigationMessage(error instanceof Error ? error.message : "保存当前画布失败，无法新建空白画布。");
    });
  }, [flushDesktopSession, usesWebCanvases, homeReadOnly, openingSession, entryImagesBusy, entryAtRisk, pendingCanvasChanges, invalidateCanvasNavigation]);

  useEffect(() => {
    const lifecycle = window.canvasDesktop?.lifecycle;
    if (lifecycle === undefined) return;
    const dispose = [
      lifecycle.onNewSession(newSession),
      lifecycle.onOpenModelSettings(openModelSettings),
      lifecycle.onOpenAccount(openDesktopAccount),
    ];
    lifecycle.ready();
    return () => dispose.forEach((cleanup) => cleanup());
  }, [newSession, openDesktopAccount, openModelSettings]);

  const nativePort = useMemo(() => {
    if (isCanvasDesktop()) return window.canvasDesktop?.artifacts === undefined || activeDesktopSessionId === undefined ? undefined : createDesktopNativeArtifactPort(window.canvasDesktop.artifacts, activeDesktopSessionId);
    return usesWebCanvases && state.projectId !== undefined && state.boardId !== undefined ? createNativeArtifactHttpPort(state.projectId, state.boardId) : undefined;
  }, [activeDesktopSessionId, state.boardId, state.projectId, usesWebCanvases]);
  const homeNativeThumbnails = useMemo(() => {
    if (isCanvasDesktop()) return window.canvasDesktop?.artifacts === undefined ? undefined : createHomeNativeThumbnailResolver({ mode: "desktop", actorId: effectiveAuthUser?.actorId ?? "desktop:local", api: window.canvasDesktop.artifacts });
    return usesWebCanvases && accountActorId !== undefined ? createHomeNativeThumbnailResolver({ mode: "web", actorId: accountActorId, projectId: webProjectId }) : undefined;
  }, [accountActorId, effectiveAuthUser?.actorId, usesWebCanvases, webProjectId]);
  const nativeStore = useMemo(() => isCanvasDesktop() && window.canvasDesktop?.artifacts !== undefined ? createDesktopNativeDraftStore(window.canvasDesktop.artifacts) : createBrowserNativeDraftStore(), []);
  const nativeHandlerRefs = useRef({
    adapter,
    agentRecovery,
    effectiveWorkspaceAccess,
    rejectLifecycle,
    resourceLibrary,
    webSubmissionCanEdit,
  });
  useLayoutEffect(() => {
    nativeHandlerRefs.current = {
      adapter,
      agentRecovery,
      effectiveWorkspaceAccess,
      rejectLifecycle,
      resourceLibrary,
      webSubmissionCanEdit,
    };
  });
  const syncDesktopStoredRecord = useCallback(async (sessionId: string) => {
    const desktop = window.canvasDesktop;
    if (desktop === undefined) return undefined;
    const record = await desktop.sessions.read(sessionId);
    if (record !== undefined) {
      const normalized = normalizeWorkspaceSnapshot(record.snapshot);
      const serialized = JSON.stringify(record.snapshot);
      lastPersistedDesktopSnapshot.current = serialized;
      scheduledDesktopSnapshot.current = undefined;
      setBoundedMapEntry(desktopSaveBases.current, record.sessionId, normalized, MAX_CACHED_DESKTOP_BASES);
      latestDesktopSave.current = { sessionId: record.sessionId, projectId: record.projectId, serialized, snapshot: normalized, expectedAccountId: currentDesktopActor.current, workspaceSessionId: recoveryWorkspace.current.sessionId };
      void desktop.sessions.list().then((sessions) => {
        if (currentDesktopActor.current === record.accountId || record.accountId === undefined) setDesktopSessions(sessions);
      }, () => undefined);
    }
    return record;
  }, []);

  const refreshNative = useCallback(async (receipt: ArtifactPlacementMutationResult, createdFrom?: WorkspaceState) => {
    const captured = createdFrom ?? recoveryWorkspace.current;
    if (recoveryWorkspace.current.sessionId !== captured.sessionId) throw new Error("新文档已保存，画布已切换，请返回原画布查看。");
    const snapshot = isCanvasDesktop() && activeDesktopSessionId !== undefined
      ? (await syncDesktopStoredRecord(activeDesktopSessionId))?.snapshot
      : await nativeHandlerRefs.current.adapter.loadWorkspace();
    if (snapshot === undefined || (snapshot.boardRevision ?? -1) < receipt.boardRevision) throw new Error("版本已提交，画布尚未刷新；请重试保存以读取同一事务结果。");
    if (snapshot.projectId !== captured.projectId || snapshot.boardId !== captured.boardId) throw new Error("保存后的响应属于另一画布，已保留本次回执。请重试刷新。");
    if (recoveryWorkspace.current.sessionId !== captured.sessionId) throw new Error("保存完成后画布已切换，请重新打开原画布查看版本。");
    dispatch({
      type: "workspaceReconciled", snapshot, basePrototypes: captured.prototypes, expectedSessionId: captured.sessionId,
      ...(createdFrom !== undefined && receipt.placement !== null
        ? { newPlacement: { prototypeId: receipt.placement.id, focus: true, selectionAtStart: createdFrom.selection } }
        : {}),
    });
  }, [activeDesktopSessionId, syncDesktopStoredRecord]);
  const nativeActorId = effectiveAuthUser?.actorId ?? "desktop:local";
  const nativeBoardId = state.boardId ?? activeDesktopSessionId;
  const desktopNativeEdit = isCanvasDesktop() ? getDesktopNativeEdit() : undefined;
  const nativeArtifacts = useMemo<NativeArtifactWorkspace | undefined>(() => {
    if (nativePort === undefined || state.projectId === undefined || nativeBoardId === undefined) return undefined;
    const projectId = state.projectId;
    const boardId = nativeBoardId;
    return {
      scope: { actorId: nativeActorId, projectId, boardId, ...(activeDesktopSessionId === undefined ? {} : { desktopSessionId: activeDesktopSessionId }) },
      store: nativeStore,
      port: nativePort,
      saved: receipt => refreshNative(receipt),
      ...(usesWebCanvases ? { async edit(request: NativeEditRequest) {
        const current = recoveryWorkspace.current;
        const handlers = nativeHandlerRefs.current;
        if (!handlers.webSubmissionCanEdit || accountActorId === undefined || current.projectId === undefined || current.boardId === undefined || resourceMutationLock.current === current.sessionId || current.saveInFlight !== undefined || current.pendingSavePrototypeIds.length > 0) throw new Error("请等待画布同步完成，再请求 AI 编辑。");
        const sessionId = current.sessionId, navigation = canvasNavigationRequest.current, key = JSON.stringify([accountActorId, sessionId, request]);
        const scope = { actorId: accountActorId, projectId: current.projectId, boardId: current.boardId };
        resourceMutationLock.current = sessionId; setResourceMutationSession(sessionId);
        try {
          let attempt = nativeEditAttempts.current.get(key);
          if (attempt === undefined) {
            const snapshot = await handlers.adapter.loadWorkspace();
            if (snapshot.projectId !== current.projectId || snapshot.boardId !== current.boardId || recoveryWorkspace.current.sessionId !== sessionId) throw new Error("画布已切换，请重新打开目标文档。");
            const target = snapshot.prototypes.find(prototype => prototype.id === request.placementId);
            attempt = nativeEditSubmission(request, target, snapshot.boardRevision, snapshot.contextRevisionId, nextClientId("native-edit"));
            setBoundedMapEntry(nativeEditAttempts.current, key, attempt, MAX_CACHED_NATIVE_EDIT_ATTEMPTS);
            dispatch({ type: "workspaceReconciled", snapshot, basePrototypes: current.prototypes, expectedSessionId: sessionId });
          }
          if (navigation !== canvasNavigationRequest.current || recoveryWorkspace.current.sessionId !== sessionId) throw new Error("画布已切换，请返回原画布继续提交。");
          const acknowledgement = await handlers.agentRecovery.start(attempt.input, attempt.draft, scope);
          if (acknowledgement?.retained !== true) throw new Error("正在保留另一项提交，请稍后重试。原编辑要求仍保留。");
          return acknowledgement;
        } catch (error) { handlers.rejectLifecycle(error); throw error; }
        finally { if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined; setResourceMutationSession(currentSession => currentSession === sessionId ? undefined : currentSession); }
      } } : desktopNativeEdit !== undefined && activeDesktopSessionId !== undefined ? { async edit(request: NativeEditRequest) {
        if (desktopRecoveryLock.current) throw new Error("正在恢复原提交，请等待处理完成。当前输入仍保留。");
        const current = recoveryWorkspace.current;
        const handlers = nativeHandlerRefs.current;
        if (handlers.effectiveWorkspaceAccess?.capabilities.edit !== true || current.projectId === undefined || resourceMutationLock.current === current.sessionId || current.saveInFlight !== undefined || current.pendingSavePrototypeIds.length > 0) {
          throw new Error("请等待画布保存完成，再请求 AI 编辑。");
        }
        const sessionId = current.sessionId;
        const navigation = canvasNavigationRequest.current;
        const expectedAccountId = currentDesktopActor.current;
        resourceMutationLock.current = sessionId;
        setResourceMutationSession(sessionId);
        activeNativeEditIds.current.add(request.placementId);
        try {
          await flushDesktopSession();
          const stored = await syncDesktopStoredRecord(activeDesktopSessionId);
          if (stored === undefined || stored.snapshot.projectId !== current.projectId || recoveryWorkspace.current.sessionId !== sessionId || currentDesktopActor.current !== expectedAccountId) {
            throw new Error("画布或账号已切换，请重新打开目标文档。");
          }
          const normalized = normalizeWorkspaceSnapshot(stored.snapshot);
          const target = normalized.prototypes.find(prototype => prototype.id === request.placementId);
          if (target === undefined || !isNativePrototype(target) || target.boardElementId !== request.placementId || target.artifactId !== request.artifactId || target.artifactRevisionId !== request.revisionId || target.elementRevision === undefined) {
            throw new Error("目标文档版本已变化，请重新打开后再请求 AI 编辑。");
          }
          if (isHistoricalPrototype(target)) {
            throw new Error("历史版本需先从资源库另存为独立资源后再请求 AI 编辑。");
          }
          const result = await desktopNativeEdit(
            {
              sessionId: activeDesktopSessionId,
              artifactId: request.artifactId,
              revisionId: request.revisionId,
              goal: request.goal,
              scope: request.scope,
              ...(request.pageId === undefined ? {} : { pageId: request.pageId }),
              objectIds: request.objectIds,
              commit: {
                mutationId: nextClientId("desktop-native-edit"),
                clientTimestamp: new Date().toISOString(),
                target: {
                  placementId: request.placementId,
                  artifactId: request.artifactId,
                  revisionId: request.revisionId,
                  elementRevision: target.elementRevision,
                },
              },
            },
            undefined,
            interaction => {
              if (navigation === canvasNavigationRequest.current) receiveGenerationInteraction(request.placementId, interaction);
            },
          );
          if (result.mutationResult === undefined) throw new Error("本机原生 AI 编辑尚未提交保存回执，请重试。");
          await refreshNative(result.mutationResult);
          if (navigation === canvasNavigationRequest.current && recoveryWorkspace.current.sessionId === sessionId) {
            const now = new Date().toISOString();
            dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "user", text: request.goal, createdAt: now } });
            dispatch({ type: "conversationAdded", entry: { id: nextClientId("conversation"), role: "assistant", text: result.summary || `Updated ${result.document.name}.`, createdAt: now } });
            dispatch({ type: "selectPrototype", prototypeId: request.placementId });
          }
          return { retained: true };
        } finally {
          activeNativeEditIds.current.delete(request.placementId);
          setGenerationInteractions(pending => pending.filter(item => item.placeholderId !== request.placementId));
          if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined;
          setResourceMutationSession(currentSession => currentSession === sessionId ? undefined : currentSession);
        }
      } } : {}),
      async fromScene(source) {
        const current = recoveryWorkspace.current;
        const handlers = nativeHandlerRefs.current;
        if (handlers.resourceLibrary === undefined || handlers.effectiveWorkspaceAccess?.capabilities.edit !== true || resourceMutationLock.current === current.sessionId || current.saveInFlight !== undefined || current.pendingSavePrototypeIds.length > 0) throw new Error("请等待当前保存完成，再从已保存场景创建海报。");
        const viewId = source.viewId ?? "default";
        const sessionId = current.sessionId, key = JSON.stringify([nativeActorId, current.projectId, current.boardId, activeDesktopSessionId, sessionId, source.artifactId, source.revisionId, viewId]);
        resourceMutationLock.current = sessionId; setResourceMutationSession(sessionId);
        try {
          let attempt = sceneToPosterAttempts.current.get(key);
          if (attempt === undefined) {
            const revision = await handlers.resourceLibrary.readRevision({ artifactId: source.artifactId, revisionId: source.revisionId });
            const { createSceneToPosterAttempt } = await import("./scene-to-poster");
            const latest = recoveryWorkspace.current;
            const anchor = { x: 120, y: 80 + Math.max(40, ...latest.prototypes.map(prototype => prototype.y + (latest.frames.find(frame => frame.id === prototype.frameId)?.y ?? 0) + prototypeSize(prototype).height + 42), ...latest.frames.map(frame => frame.y + frame.height)) };
            attempt = createSceneToPosterAttempt({ source: revision, port: nativePort, viewId, placement: { placementId: nextClientId("placement"), ...anchor, width: 640, height: 480 } });
            setBoundedMapEntry(sceneToPosterAttempts.current, key, attempt, MAX_CACHED_ATTEMPTS);
          }
          const receipt = await attempt.run();
          await refreshNative(receipt);
          if (receipt.placement === null) throw new Error("场景海报已保存，但未返回画布实例。请重试刷新。");
          sceneToPosterAttempts.current.delete(key);
          dispatch({ type: "selectPrototype", prototypeId: receipt.placement.id });
          dispatch({ type: "focusPrototype", prototypeId: receipt.placement.id });
          return receipt.placement.id;
        } finally { if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined; setResourceMutationSession(currentSession => currentSession === sessionId ? undefined : currentSession); }
      },
      async create(kind) {
        const current = recoveryWorkspace.current;
        const handlers = nativeHandlerRefs.current;
        if (handlers.effectiveWorkspaceAccess?.capabilities.edit !== true || resourceMutationLock.current === current.sessionId || current.saveInFlight !== undefined || current.pendingSavePrototypeIds.length > 0) throw new Error("请等待当前保存完成，再创建原生文档。");
        const sessionId = current.sessionId, key = `${sessionId}:${kind}`;
        resourceMutationLock.current = sessionId; setResourceMutationSession(sessionId);
        try {
          let attempt = nativeCreateAttempts.current.get(key);
          if (attempt === undefined) {
            const timestamp = new Date().toISOString(), artifactId = nextClientId(kind), base = { schemaVersion: 1 as const, prototypeId: artifactId, name: kind === "poster" ? "Untitled Poster" : "Untitled Scene", createdAt: timestamp, updatedAt: timestamp };
            let document: NativeArtifactDocument;
            if (kind === "poster") {
              const { builtinFontsForVersion, initialPosterScene } = await import("@societas/poster-core");
              const posterScene = initialPosterScene(4);
              posterScene.fonts = structuredClone(builtinFontsForVersion(4));
              document = { ...base, kind, content: { format: "canvas-poster/1", scene: posterScene, resources: {} } };
            } else {
              const { createEmptySpaceDocument } = await import("@societas/scene-core");
              document = { ...base, kind, content: createEmptySpaceDocument() };
            }
            const latest = recoveryWorkspace.current;
            const anchor = { x: 120, y: 80 + Math.max(40, ...latest.prototypes.map(prototype => prototype.y + (latest.frames.find(frame => frame.id === prototype.frameId)?.y ?? 0) + prototypeSize(prototype).height + 42), ...latest.frames.map(frame => frame.y + frame.height)) };
            attempt = { mutation: { operation: "create", mutationId: nextClientId("native-create"), clientTimestamp: timestamp, document, resources: [], placement: { placementId: nextClientId("placement"), ...anchor, width: 720, height: 480 } } };
            setBoundedMapEntry(nativeCreateAttempts.current, key, attempt, MAX_CACHED_ATTEMPTS);
          }
          const receipt = attempt.receipt ??= await nativePort.mutate(attempt.mutation);
          await refreshNative(receipt, current);
          nativeCreateAttempts.current.delete(key);
        } finally { if (resourceMutationLock.current === sessionId) resourceMutationLock.current = undefined; setResourceMutationSession(currentSession => currentSession === sessionId ? undefined : currentSession); }
      },
    };
  }, [accountActorId, activeDesktopSessionId, desktopNativeEdit, flushDesktopSession, nativeActorId, nativeBoardId, nativePort, nativeStore, receiveGenerationInteraction, refreshNative, state.projectId, syncDesktopStoredRecord, usesWebCanvases]);

  const continueDesktopSubmission = async (original: DesktopGenerationRecord, resolution?: "copy", newAttempt = false) => {
    const desktop = window.canvasDesktop, recovery = desktop?.models.retainedGeneration;
    if (desktop === undefined || recovery?.deliver === undefined || desktopRecoveryLock.current) return;
    desktopRecoveryLock.current = true;
    setDesktopRecoveryBusy(original.id);
    const accountId = currentDesktopActor.current;
    let runningPlaceholderId: string | undefined;
    let recoverySessionId = activeDesktopSessionId;
    let navigation = canvasNavigationRequest.current;
    const currentVisit = () => navigation === canvasNavigationRequest.current && accountId === currentDesktopActor.current;
    const report = (text: string) => { if (currentVisit()) setDesktopRecoveryMessage({ accountId, text }); };
    setDesktopRecoveryMessage(undefined);
    try {
      // Save the current visit before opening another Canvas. A failed merge
      // leaves both the local edits and the retained result available.
      await flushDesktopSession();
      if (!currentVisit()) return;
      const lookup = { sessionId: original.scope.sessionId, submissionId: original.id };
      let record = await recovery.read(lookup);
      if (!currentVisit()) return;
      if (newAttempt) {
        if (recovery.prepareNewAttempt === undefined) throw new Error("当前版本不能创建独立重试，原请求仍保留。");
        record = await recovery.prepareNewAttempt({ ...lookup, newSubmissionId: nextClientId("submission") });
        if (!currentVisit()) return;
      }
      if (record.state === "started") {
        report("原请求已开始执行，尚无已保存结果。原输入仍保留，本次检查没有再次调用模型。");
        return;
      }
      const originalSession = await desktop.sessions.read(record.scope.sessionId);
      if (originalSession === undefined) throw new Error("原画布暂时无法读取；原请求和结果仍保留。");
      if (!currentVisit()) return;
      const openSavedSession = (session: DesktopSessionRecord) => {
        const snapshot = normalizeWorkspaceSnapshot(session.snapshot);
        recoverySessionId = session.sessionId;
        setBoundedMapEntry(desktopSaveBases.current, session.sessionId, snapshot, MAX_CACHED_DESKTOP_BASES);
        lastPersistedDesktopSnapshot.current = JSON.stringify(snapshot);
        scheduledDesktopSnapshot.current = undefined;
        latestDesktopSave.current = undefined;
        setActiveDesktopSession({ sessionId: session.sessionId, projectId: session.projectId });
        setWorkspaceView("canvas");
        dispatch({ type: "newSession" });
        dispatch({ type: "sessionLoaded", snapshot });
        dispatch({ type: "openSession" });
      };
      if (record.state === "prepared") {
        navigation = invalidateCanvasNavigation();
        const current = recoveryWorkspace.current;
        if (current.stage === "workspace" && current.projectId === record.scope.projectId && recoverySessionId === record.scope.sessionId) {
          dispatch({ type: "desktopSnapshotSaved", snapshot: normalizeWorkspaceSnapshot(originalSession.snapshot), baseSnapshot: desktopSessionSnapshot(current), expectedSessionId: current.sessionId });
        } else openSavedSession(originalSession);
        await new Promise<void>(resolve => afterNextPaint(resolve));
        if (!currentVisit()) return;
        const presentation = record.input["presentation"] as { request?: { placeholderId?: string; anchor?: { x: number; y: number } } } | undefined;
        const placeholderId = presentation?.request?.placeholderId ?? record.id;
        // Recovered execution owns the same progress and question lifecycle as
        // a fresh submission. Otherwise the ended-task effect cancels its questions.
        runningPlaceholderId = placeholderId;
        dispatch({ type: "generationStarted", placeholderId, anchor: presentation?.request?.anchor ?? { x: 0, y: 0 }, label: "正在继续原提交", retainedSubmission: true });
        const outcome = await recovery.resume({ sessionId: record.scope.sessionId, submissionId: record.id },
          phase => { if (currentVisit()) dispatch({ type: "generationProgressed", placeholderId, phase }); },
          interaction => { if (currentVisit()) receiveGenerationInteraction(placeholderId, interaction); });
        if (!currentVisit()) return;
        if (outcome.status !== "completed") { report(outcome.message); return; }
      }
      // Delivery uses the latest persisted revision; the main process rechecks
      // the original scope and edit target under the same transaction as saving.
      await flushDesktopSession();
      if (!currentVisit()) return;
      const before = recoveryWorkspace.current;
      const sameCanvas = recoverySessionId === record.scope.sessionId && before.projectId === record.scope.projectId;
      const baseSnapshot = sameCanvas ? desktopSessionSnapshot(before) : undefined;
      const latest = await desktop.sessions.read(record.scope.sessionId);
      if (latest === undefined) throw new Error("原画布暂时无法读取；原结果仍保留。");
      if (!currentVisit()) return;
      const delivered = await recovery.deliver({ sessionId: record.scope.sessionId, submissionId: record.id, expectedLocalRevision: latest.localRevision, resolution });
      if (!currentVisit()) return;
      if (baseSnapshot !== undefined && before.stage === "workspace") {
        const presentation = record.input["presentation"] as { request?: { placeholderId?: string } } | undefined;
        dispatch({ type: "desktopSnapshotSaved", baseSnapshot, snapshot: normalizeWorkspaceSnapshot(delivered.session.snapshot), expectedSessionId: before.sessionId, completedPlaceholderId: presentation?.request?.placeholderId });
      } else {
        navigation = invalidateCanvasNavigation();
        openSavedSession(delivered.session);
      }
      runningPlaceholderId = undefined;
      const sessions = await desktop.sessions.list();
      if (!currentVisit()) return;
      setDesktopSessions(sessions);
      report("原结果已找回并保存在原画布。后续编辑不会重新执行这条提交。");
    } catch (error) {
      report(error instanceof Error ? error.message : "原提交暂时无法恢复，记录仍保留。");
    } finally {
      if (runningPlaceholderId !== undefined && currentVisit()) dispatch({ type: "generationFailed", placeholderId: runningPlaceholderId, message: "原提交已停止。原输入和已生成结果仍保留，可在提交记录中继续处理。" });
      desktopRecoveryLock.current = false;
      setDesktopRecoveryBusy(undefined);
      refreshDesktopRecovery();
    }
  };
  const desktopRecoveryPanel = !isCanvasDesktop() ? undefined : <>
    {state.desktopSaveMessage === undefined ? null : <section className="submission-recovery" aria-label="本机保存需要处理"><p role="alert">{state.desktopSaveMessage}</p><button type="button" disabled={desktopRecoveryBusy !== undefined} onClick={() => {
      if (activeDesktopSessionId === undefined || state.projectId === undefined) return;
      const snapshot = desktopSessionSnapshot(state);
      void persistDesktopSession({ sessionId: activeDesktopSessionId, projectId: state.projectId, snapshot, serialized: JSON.stringify(snapshot), expectedAccountId: currentDesktopActor.current, workspaceSessionId: state.sessionId }).catch(() => undefined);
    }}>重试保存当前修改</button></section>}
    <DesktopSubmissionRecoveryPanel records={desktopRecovery.records} unreadable={desktopRecovery.unreadable}
      message={desktopRecoveryMessage?.accountId === (effectiveAuthUser?.actorId ?? null) ? desktopRecoveryMessage.text : desktopRecovery.message}
      busyId={desktopRecoveryBusy} onRefresh={() => { void desktopRecovery.refresh(); }}
      onContinue={(record, resolution) => { void continueDesktopSubmission(record, resolution); }}
      onNewAttempt={record => { void continueDesktopSubmission(record, undefined, true); }} />
  </>;
  const homeRecoveryPanel = usesWebCanvases ? <SubmissionRecoveryPanel
    records={homeRecovery.records.filter(record => state.stage === "entry" || (record.checkpoint.canvasId === state.boardId || state.prototypes.some(prototype => prototype.id === record.id)) && !state.busyGenerationIds.includes(record.id))}
    runningIds={homeRecovery.runningIds} waitingIds={homeRecovery.waitingIds} disabled={!homeCanEdit || openingSession || homeRecovery.preparing || pendingCanvasChanges}
    message={homeRecovery.message} onRetry={retryHomeSubmission} onDismiss={dismissHomeSubmission} onRefresh={() => { void homeRecovery.refresh(); }}
    onCreateWithUnreadableRecords={!homeReadOnly && state.stage === "entry" && homeRecovery.unreadable > 0 ? () => { startWorkspace(entryIntent.trim(), true); } : undefined}
    createDisabled={entryImagesBusy || !entryIntent.trim()}
  /> : desktopRecoveryPanel;
  const workspaceRecoveryPanel = <>{homeRecoveryPanel}{usesWebCanvases ? <SubmissionRecoveryPanel
    records={agentRecovery.records} runningIds={agentRecovery.runningIds} waitingIds={[]}
    disabled={!webSubmissionCanEdit || pendingCanvasChanges || agentRecovery.runningIds.length > 0}
    message={agentRecovery.message} onRetry={record => { void agentRecovery.resume(record).catch(rejectLifecycle); }} onDismiss={record => { void agentRecovery.dismiss(record).catch(rejectLifecycle); }} onRefresh={() => { void agentRecovery.refresh(); }}
  /> : null}{usesWebCanvases ? <SubmissionRecoveryPanel
    records={generationRecovery.records.filter(record => !state.busyGenerationIds.includes(record.id))} runningIds={generationRecovery.runningIds} waitingIds={generationRecovery.waitingIds}
    disabled={!webSubmissionCanEdit || state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0 || state.saveErrorPrototypeIds.length > 0 || state.hasLocalOnlyChanges}
    message={generationRecovery.message}
    onRetry={record => { void generationRecovery.resume(record, generationRecoveryCallbacks(++generationOpenRequest.current)).catch(rejectLifecycle); }}
    onDismiss={record => { void generationRecovery.dismiss(record).catch(rejectLifecycle); }} onRefresh={() => { void generationRecovery.refresh(); }}
  /> : null}</>;

  const mappedWebSessions = useMemo(
    () => webSessions.map((session) => ({
      sessionId: session.canvasId,
      title: session.title,
      updatedAt: session.updatedAt,
      prototypeCount: session.prototypeCount,
      generationActivity: session.generationActivity,
      ...(session.categoryCounts === undefined ? {} : { categoryCounts: session.categoryCounts }),
    })),
    [webSessions],
  );
  const homeSessions = isCanvasDesktop() ? desktopSessions : usesWebCanvases ? mappedWebSessions : undefined;
  const homeState = useMemo(() => ({ ...state, intent: entryIntent }), [entryIntent, state]);
  const content = state.stage === "entry"
    ? <IntentEntry readOnly={homeReadOnly} preparingSubmission={homeRecovery.preparing} preparationError={entryPreparationError} submissionRecovery={homeRecoveryPanel} nativeThumbnailSource={homeNativeThumbnails} libraryScope={isCanvasDesktop() ? "desktop" : webProjectId} loadSessionPreview={isCanvasDesktop() || usesWebCanvases ? loadSessionPreview : undefined} purpose={entryPurpose} onPurposeChange={changeEntryPurpose} images={entryImages} onImagesChange={setEntryImages} onImagesBusyChange={setEntryImagesBusy} imagesBusy={entryImagesBusy} imageUpload={usesWebCanvases ? uploadGenerationImage : undefined} state={homeState} dispatch={dispatchEntry} authUser={effectiveAuthUser} onSignOut={effectiveSignOut} sessions={homeSessions} activeSessionId={isCanvasDesktop() ? activeDesktopSessionId : state.boardId} sessionsLoading={usesWebCanvases && sessionsLoading} sessionsMessage={navigationMessage ?? sessionsMessage} onReloadSessions={usesWebCanvases ? () => { setSessionsLoading(true); setSessionsMessage(undefined); setNavigationMessage(undefined); void reloadCanvasSessions(); } : undefined} openingSession={openingSession} modelConfigured={effectiveModelConfigured} onConnectGoogle={isCanvasDesktop() ? openDesktopAccount : onConnectGoogle} onCreate={createWorkspace} onNewSession={newSession} onOpenSettings={openModelSettings} onOpenSession={openSession} onDeleteSession={isCanvasDesktop() || (usesWebCanvases && homeCanEdit) ? deleteSession : undefined} />
    : <ErrorBoundary title="工作台" dismissLabel="返回首页" onDismiss={returnHome}><Suspense fallback={<div className="session-loading" role="status">Opening Canvas…</div>}><WorkspaceShell leaveWorkspaceRef={isCanvasDesktop() ? leaveWorkspaceRef : undefined} submissionRecovery={workspaceRecoveryPanel} key={state.sessionId} nativeArtifacts={nativeArtifacts} boardHistory={boardHistory} onBoardHistoryAction={boardHistory === undefined ? undefined : mutateBoardHistory} resourceLibrary={resourceLibrary} resourceMutationPending={resourceMutationPending} onResourceAction={resourceLibrary === undefined ? undefined : mutateResource} generationImageUpload={usesWebCanvases ? uploadGenerationImage : undefined} generationInteractions={generationInteractions} onGenerationInteractionResponse={respondToGenerationInteraction} onResumeGeneration={adapter.resumeGeneration === undefined ? undefined : resumeGeneration} onTakeOverGeneration={adapter.takeOverGeneration === undefined ? undefined : takeOverGeneration} state={state} operator={operator} view={workspaceView} authUser={effectiveAuthUser} workspaceAccess={effectiveWorkspaceAccess} workspaceAccessMessage={workspaceAccessMessage} onSignOut={effectiveSignOut} onOpenDesktopAccount={isCanvasDesktop() ? openDesktopAccount : undefined} onOpenDesktopSettings={openModelSettings} projectContext={projectContext} projectMemoryStatus={projectMemoryStatus} projectMemoryMessage={projectMemoryMessage} canvasOrganizationPending={canvasOrganizationPending} canvasOrganizationMessage={canvasOrganizationMessage} workflowApi={workflows} dispatch={dispatch} onViewChange={setWorkspaceView} onHome={returnHome} onPrompt={submitPrompt} onSaveProjectContext={saveProjectContext} onReloadProjectContext={reloadProjectContext} onOrganizeCanvas={organizeCanvas} onLoadArtifactHistory={adapter.loadArtifactHistory} onRestoreArtifactRevision={restoreArtifactRevision} variantGenerationMessage={variantGenerationSession === state.sessionId ? "Generating variants…" : variantWorkPending ? "Wait for the current Canvas operation before creating variants." : undefined} onGenerateVariants={generateVariants} onKeep={keepSelected} onRevert={revertSelected} onPreviewCandidate={previewCandidate} onApplyCandidate={applyCandidate} onRetryAgentTask={retryAgentTask} onCancelAgentTask={cancelAgentTask} onInspectAgentArtifact={inspectAgentArtifact} /></Suspense></ErrorBoundary>;
  return <>{content}{!modelSettingsOpen ? null : <ErrorBoundary title="模型设置" onDismiss={() => setModelSettingsOpen(false)}><Suspense fallback={<div className="session-loading" role="status">正在加载模型设置…</div>}><ModelConnectionDialog key={effectiveAuthUser?.actorId ?? "anonymous"} open models={modelApi} accountAvailable={effectiveAuthUser !== undefined} accountOnly={!isCanvasDesktop() && authUser !== undefined} copilot={copilotApi} desktop={isCanvasDesktop()} accountId={effectiveAuthUser?.actorId} accountEmail={effectiveAuthUser?.email} onConnectAccount={isCanvasDesktop() ? openDesktopAccount : onConnectGoogle} copilotState={copilotState} copilotCallback={copilotCallback} onCopilotChanged={onCopilotChanged} onSaved={(settings) => { modelSettingsRequest.current += 1; setModelConfigured(settings.model.trim() !== "" && settings.baseUrl.trim() !== ""); }} onClose={() => { setModelSettingsOpen(false); if (!isCanvasDesktop()) { try { preserveGitHubCopilotSettingsIntent(window.sessionStorage, false); } catch { /* Storage can be disabled. */ } } }} /></Suspense></ErrorBoundary>}{!isCanvasDesktop() || !desktopAccountOpen ? null : <ErrorBoundary title="账号设置" onDismiss={() => setDesktopAccountOpen(false)}><Suspense fallback={<div className="session-loading" role="status">正在加载账号设置…</div>}><DesktopAccountDialog open onState={setDesktopAccountState} onClose={() => setDesktopAccountOpen(false)} /></Suspense></ErrorBoundary>}</>;
}
