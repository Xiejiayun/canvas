import { getDeviceFrame } from "@societas/prototype-artifacts/light";
import { DeviceFramePicker, DevicePreviewStage } from "./DeviceFrame";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import * as Tooltip from "@radix-ui/react-tooltip";
import { ArrowUp, ArrowUpRight, Bookmark, BookOpen, Check, ChevronDown, Circle, Copy, Cpu, Download, FolderPlus, GitBranch, History, Image, KeyRound, Layers3, LayoutDashboard, Link2, LoaderCircle, LocateFixed, LogOut, MessageSquareText, Minus, MousePointer2, Play, Plus, Radio, Redo2, RotateCcw, Save, Search, Settings2, Shapes, Share2, Trash2, TriangleAlert, Type, Undo2, UserRound, X } from "lucide-react";
import {
  MAX_ARTIFACT_REFERENCE_PINS,
  buildPromptContextProjection,
  validateArtifactReferencePins,
  type ArtifactReferencePin,
  type ProjectContextRevision,
  type PromptReferenceDocument,
} from "@societas/project-context";

import "@xyflow/react/dist/style.css";
import "./workspace.css";
import "./workspace-theme.css";
import "./assistant-composer.css";
import { ErrorBoundary } from "./ErrorBoundary";
import { recoverableLazy } from "./recoverable-lazy";
import {
  existingSurfaceNodeCount,
  initialMemoryRawDrafts,
  materializeMemoryDraft,
  nodeTemplate,
  parseMemoryCommaSeparated,
  parseMemoryLines,
  resolveWorkspaceShortcut,
  type MemoryRawDrafts,
  type ProjectMemoryDraft,
  type WorkspaceView,
} from "./workspace-shell-helpers";
import { buildCanvasSearchIndex, searchCanvas, type CanvasSearchResult } from "./canvas-search";
import {
  changeCanvasCommentStatus,
  createCanvasComment,
  loadCanvasComments,
  mergeCommentThreads,
  replyToCanvasComment,
  type CanvasCommentAnchor,
  type CanvasCommentThread,
} from "./canvas-comments";
import type { AuthUser } from "./auth-client";
import type { GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import { GeneratedSourceFiles } from "./GeneratedSourceFiles";
import { GenerationImageAttachments, type GenerationImageAttachmentsProps } from "./GenerationImageAttachments";
import { GenerationOutputControl, GenerationPurposeControl, type GenerationOutputChoice } from "./GenerationPurposeControl";
import { HtmlDesignPagePicker } from "./HtmlDesignPagePicker";
import { htmlDesignPagePath, htmlDesignPreviewDocument } from "./html-design-pages";
import type { GenerationImageAttachment } from "./generation-image-attachments";
import { DiagramRevisionDownload } from "./DiagramRevisionDownload";
import { GenerationInteractionCard, type PendingGenerationInteraction } from "./GenerationInteractionCard";
import { GenerationActivity } from "./GenerationActivity";
import { generationCompletion, type GenerationCompletionKind } from "./generation-completion";
import { nextClientId } from "./client-id";
import { downloadDiagramPng, downloadDiagramSvg } from "./diagram-export";
import { isCanvasDesktop } from "./desktop-runtime";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { CanvasBrandIcon, CanvasFocusMark } from "./CanvasBrandIcon";
import { countLabel } from "./count-label";
import { generationInterruptionLabel, isNativePrototype, isHistoricalPrototype, isHtmlPrototype, prototypeSize, surfaceKindBadgeLabel, type CanvasFrame, type CanvasOrganizationRequest, type ConversationEntry, type PromptScope, type Prototype, type UiNode } from "./model";
import { NativeArtifactPreview } from "./NativeArtifactPreview";
import { NativeArtifactThumbnails } from "./NativeArtifactThumbnails";
import type { NativeArtifactWorkspace } from "./native-artifact-workspace";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { CandidateSet } from "./lifecycle-api";
import type { OperatorState } from "./operator-state";
import { AppUserReviewPanel } from "./AppUserReviewPanel";
import { HtmlAppEditingProvider } from "./HtmlAppEditingProvider";
import { HtmlAppFrame } from "./HtmlAppFrame";
import { createProjectApiToken, loadProjectApiTokens, revokeProjectApiToken, type ProjectApiToken, type ProjectApiTokenScope } from "./project-api-tokens";
import { prototypeDocumentForContext, type ArtifactHistory, type ArtifactHistoryRevision, type ArtifactRestoreResult } from "./product-adapter";
import { useProjectPresence } from "./use-project-presence";
import { workflowNativeTargets } from "./workflow-native-targets";
import type { WorkflowApi } from "./workflow-api";
import { currentPrototype, scopedPromptTargetError, scopeLabel, type WorkspaceAction, type WorkspaceState } from "./workspace-state";
import { variantGenerationUnavailableReason } from "./variant-generation";
import {
  changeWorkspaceMemberRole,
  loadWorkspaceAccessRequests,
  loadWorkspaceMembers,
  removeWorkspaceMember,
  resolveWorkspaceAccessRequest,
  type WorkspaceAccess,
  type WorkspaceAccessRequest,
  type WorkspaceMember,
  type WorkspaceRole,
} from "./workspace-access";

import { boardHistoryUnavailableMessage, type BoardHistoryApi, type BoardHistoryEntry, type BoardHistoryPage } from "./board-history";
import type { ResourceAction, ResourceLibraryApi } from "./resource-library";

const WorkflowStudio = recoverableLazy(() => import("./WorkflowStudio").then((mod) => ({ default: mod.WorkflowStudio })), { title: "Workflow Studio" });
const HtmlAppEditor = recoverableLazy(() => import("./HtmlAppEditor").then((mod) => ({ default: mod.HtmlAppEditor })), { title: "App 编辑器", onDismiss: (props) => props.onClose() });
const PrototypeDesignReview = recoverableLazy(() => import("./PrototypeDesignReview").then((mod) => ({ default: mod.PrototypeDesignReview })), { title: "设计评审面板", onDismiss: (props) => props.onClose() });
const NativeArtifactHost = recoverableLazy(() => import("./NativeArtifactHost").then((mod) => ({ default: mod.NativeArtifactHost })), { title: "原生编辑器", onDismiss: (props) => props.onClose() });
const ResourceLibraryDrawer = recoverableLazy(() => import("./ResourceLibraryDrawer").then((mod) => ({ default: mod.ResourceLibraryDrawer })), { title: "项目资源", onDismiss: (props) => props.onClose() });
const BoardHistoryDrawer = recoverableLazy(() => import("./BoardHistoryDrawer").then((mod) => ({ default: mod.BoardHistoryDrawer })), { title: "画布历史", onDismiss: (props) => props.onClose() });
const ShareLinksDrawer = recoverableLazy(() => import("./share-links").then((mod) => ({ default: mod.ShareLinksDrawer })), { title: "分享链接", onDismiss: (props) => props.onClose() });
const EMPTY_COMMENT_THREADS: CanvasCommentThread[] = [];
export type { ProjectMemoryDraft, WorkspaceView };
export type ProjectMemoryStatus = "idle" | "loading" | "saving" | "saved" | "conflict" | "error";

export interface PromptSubmission {
  artifactKind?: "diagram" | "poster" | "scene";
  purpose?: "design" | "prototype";
  referenceImages?: GenerationImageAttachment[];
  prompt: string;
  artifactReferences: ArtifactReferencePin[];
}

export interface PromptSubmissionAcknowledgement { retained: true }

interface WorkspaceShellProps {
  nativeArtifacts?: NativeArtifactWorkspace;
  boardHistory?: BoardHistoryApi;
  onBoardHistoryAction?(entry: BoardHistoryEntry): Promise<void>;
  resourceLibrary?: ResourceLibraryApi;
  resourceMutationPending?: boolean;
  onResourceAction?(action: ResourceAction): Promise<void>;
  generationImageUpload?: GenerationImageAttachmentsProps["upload"];
  submissionRecovery?: ReactNode;
  generationInteractions?: PendingGenerationInteraction[];
  onGenerationInteractionResponse?(id: string, response: GenerationInteractionResponse): Promise<void>;
  onResumeGeneration?(prototypeId: string): void;
  onTakeOverGeneration?(prototypeId: string): Promise<string | undefined>;
  state: WorkspaceState;
  operator: OperatorState;
  view: WorkspaceView;
  projectContext?: ProjectContextRevision;
  projectMemoryStatus?: ProjectMemoryStatus;
  projectMemoryMessage?: string;
  workflowApi?: WorkflowApi;
  authUser?: AuthUser;
  workspaceAccess?: WorkspaceAccess;
  workspaceAccessMessage?: string;
  onSignOut?(): Promise<void>;
  onOpenDesktopAccount?(): void;
  onOpenDesktopSettings?(): void;
  canvasOrganizationPending?: boolean;
  canvasOrganizationMessage?: string;
  dispatch: Dispatch<WorkspaceAction>;
  onViewChange(view: WorkspaceView): void;
  onHome(): void;
  onPrompt(submission: PromptSubmission): PromptSubmissionAcknowledgement | void | Promise<PromptSubmissionAcknowledgement | void>;
  onSaveProjectContext?(draft: ProjectMemoryDraft): void;
  onReloadProjectContext?(): void;
  onOrganizeCanvas(request: CanvasOrganizationRequest): void;
  onLoadArtifactHistory(artifactId: string): Promise<ArtifactHistory>;
  onRestoreArtifactRevision(artifactId: string, sourceRevisionId: string, expectedCurrentRevisionId: string): Promise<ArtifactRestoreResult>;
  variantGenerationMessage?: string;
  onGenerateVariants(isEditorReady?: () => boolean): void;
  onKeep(): void;
  onRevert(): void;
  onPreviewCandidate(candidate: CandidateSet): void;
  onApplyCandidate(candidate: CandidateSet): void;
  onRetryAgentTask(): void;
  onCancelAgentTask(): void;
  onInspectAgentArtifact(runId: string, artifactRef: string): void;
}

function primaryModifierLabel(): string {
  if (typeof window !== "undefined" && window.canvasDesktop?.platform === "darwin") return "⌘";
  if (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)) return "⌘";
  return "Ctrl";
}

const UI_DATE_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const UI_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function desktopAutoFocus(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(min-width: 721px) and (pointer: fine)").matches;
}

function WorkspaceNavButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return <Tooltip.Root><Tooltip.Trigger asChild><button type="button" className={active ? "active" : ""} disabled={disabled} onClick={onClick} aria-label={label} aria-pressed={active === undefined ? undefined : active}>{children}</button></Tooltip.Trigger><Tooltip.Portal><Tooltip.Content className="rail-tooltip" side="bottom" sideOffset={9}><span>{label}</span><Tooltip.Arrow className="rail-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal></Tooltip.Root>;
}

const CONTEXT_DOCUMENT_CACHE = new WeakMap<Prototype, PromptReferenceDocument>();
const EMPTY_PROJECT_CONTEXT_PROJECTION_CACHE = new WeakMap<ProjectContextRevision, ReturnType<typeof buildPromptContextProjection>>();

function cachedPrototypeDocumentForContext(prototype: Prototype): PromptReferenceDocument {
  const cached = CONTEXT_DOCUMENT_CACHE.get(prototype);
  if (cached !== undefined) return cached;
  let computed: PromptReferenceDocument;
  if (isNativePrototype(prototype)) {
    computed = prototype.document;
  } else {
    try {
      computed = prototypeDocumentForContext(prototype);
    } catch {
      const timestamp = prototype.artifactUpdatedAt ?? prototype.artifactCreatedAt ?? "1970-01-01T00:00:00.000Z";
      computed = {
        schemaVersion: 1,
        kind: "blank",
        prototypeId: prototype.artifactId,
        name: prototype.title,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    }
  }
  CONTEXT_DOCUMENT_CACHE.set(prototype, computed);
  return computed;
}

function cachedEmptyPromptContextProjection(projectContext: ProjectContextRevision): ReturnType<typeof buildPromptContextProjection> {
  const cached = EMPTY_PROJECT_CONTEXT_PROJECTION_CACHE.get(projectContext);
  if (cached !== undefined) return cached;
  const computed = buildPromptContextProjection(projectContext, []);
  EMPTY_PROJECT_CONTEXT_PROJECTION_CACHE.set(projectContext, computed);
  return computed;
}

const WORKSPACE_SHORTCUT_KEYS = new Set(["escape", "k", "f", "enter", "delete", "backspace", "v", "c", "z", "y", "d"]);

export const CanvasToolDock = memo(function CanvasToolDock({ undoDescription, redoDescription, onUndo, onRedo, canUndo, canRedo, onDeleteSelection, state, selected, readOnly, contentReadOnly = readOnly, draftActionPending, modifierLabel, dispatch, onFocusPrompt, onAddNode, onKeep, onRevert, onReview }: {
  state: WorkspaceState;
  selected?: Prototype;
  readOnly: boolean;
  draftActionPending: boolean;
  modifierLabel: string;
  dispatch: Dispatch<WorkspaceAction>;
  onFocusPrompt(): void;
  onAddNode(kind: "text" | "shape" | "image"): void;
  onKeep(): void;
  onRevert(): void;
  onReview?(): void;
  onDeleteSelection?(): void;
  onUndo?(): void;
  onRedo?(): void;
  canUndo?: boolean;
  canRedo?: boolean;
  contentReadOnly?: boolean;
  undoDescription?: string;
  redoDescription?: string;
}) {
  const htmlApp = isHtmlPrototype(selected);
  const canConnect = useMemo(() => {
    if (state.selection.nodeIds.length < 2) return false;
    if (selected?.kind === "diagram") return true;
    if (selected?.kind !== "web" && selected?.kind !== "mobile") return false;
    const firstId = state.selection.nodeIds[0];
    const secondId = state.selection.nodeIds[1];
    let connectionSource: UiNode | undefined;
    let sourcePageId: string | undefined;
    let targetPageId: string | undefined;
    for (let i = 0; i < selected.pages.length; i += 1) {
      const page = selected.pages[i]!;
      for (let j = 0; j < page.nodes.length; j += 1) {
        const node = page.nodes[j]!;
        if (sourcePageId === undefined && node.id === firstId) {
          connectionSource = node;
          sourcePageId = page.id;
        }
        if (targetPageId === undefined && node.id === secondId) {
          targetPageId = page.id;
        }
      }
      if (sourcePageId !== undefined && targetPageId !== undefined) break;
    }
    return connectionSource?.kind === "component" && connectionSource.controlType !== "input" && sourcePageId !== undefined && targetPageId !== undefined && sourcePageId !== targetPageId;
  }, [selected, state.selection.nodeIds]);
  return <div className="canvas-tool-dock" role="group" aria-label="Canvas tools">
    <button className={state.tool === "select" ? "active" : ""} type="button" title="Select · V" aria-label="Select" aria-pressed={state.tool === "select"} onClick={() => dispatch({ type: "setTool", tool: "select" })}><MousePointer2 size={17} /></button>
    <button type="button" title={`Ask Canvas · ${modifierLabel} K`} aria-label="Ask Canvas" onClick={onFocusPrompt}><CanvasFocusMark size={21} /></button>
    <span className="dock-divider" aria-hidden="true" />
    <details className="dock-menu" hidden={htmlApp || isNativePrototype(selected) || selected?.kind === "unsupported"}><summary aria-label="Insert objects" title="Insert objects"><Plus size={17} /><ChevronDown size={11} /></summary><div className="dock-menu-panel">
      <button type="button" aria-label="Add text" disabled={contentReadOnly || htmlApp} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onAddNode("text"); }}><Type size={16} /><span>Add text</span></button>
      <button type="button" aria-label="Add shape" disabled={contentReadOnly || htmlApp} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onAddNode("shape"); }}><Shapes size={16} /><span>Add shape</span></button>
      <button type="button" aria-label="Add image" disabled={contentReadOnly || htmlApp} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onAddNode("image"); }}><Image size={16} /><span>Add image</span></button>
      <button type="button" aria-label="Connect selected" disabled={contentReadOnly || state.selection.nodeIds.length < 2 || !canConnect} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); dispatch({ type: "connectSelection", edgeId: nextClientId("edge") }); }}><Link2 size={16} /><span>Connect selected</span></button>
    </div></details>
    <button type="button" title={undoDescription ?? `Undo · ${modifierLabel} Z`} aria-label="Undo" disabled={readOnly || !(canUndo ?? state.past.length > 0)} onClick={() => { if (onUndo !== undefined) onUndo(); else dispatch({ type: "undo" }); }}><Undo2 size={17} /></button>
    <button type="button" title={redoDescription ?? `Redo · Shift ${modifierLabel} Z`} aria-label="Redo" disabled={readOnly || !(canRedo ?? state.future.length > 0)} onClick={() => { if (onRedo !== undefined) onRedo(); else dispatch({ type: "redo" }); }}><Redo2 size={17} /></button>
    <span className="dock-divider" aria-hidden="true" />
    <button type="button" title="Preview" aria-label="Preview" disabled={selected === undefined} onClick={() => selected === undefined ? undefined : dispatch({ type: "openPreview", prototypeId: selected.id })}><Play size={17} /></button>
    {onReview === undefined ? null : <button className={htmlApp ? "html-app-edit-action" : undefined} type="button" title={htmlApp ? "Edit App content and source" : isNativePrototype(selected) ? "Open editor" : "Design review"} aria-label={htmlApp ? "Edit App" : isNativePrototype(selected) ? "Open editor" : "Design review"} disabled={!isNativePrototype(selected) && selected?.kind !== "web" && selected?.kind !== "mobile"} onClick={onReview}><BookOpen size={17} />{htmlApp ? <span>Edit App</span> : null}</button>}
    <details className="dock-menu dock-actions"><summary aria-label="More canvas actions" title="More canvas actions"><ChevronDown size={17} /></summary><div className="dock-menu-panel">
      {selected?.kind === "diagram" ? <><button type="button" aria-label="Export SVG" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); downloadDiagramSvg(selected); }}><Download size={16} /><span>Export SVG</span></button><button type="button" aria-label="Export PNG" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void downloadDiagramPng(selected); }}><Image size={16} /><span>Export PNG</span></button></> : null}
      {selected?.status === "draft" && !isNativePrototype(selected) && selected.kind !== "unsupported" ? <><button type="button" aria-label="Keep draft" disabled={contentReadOnly || draftActionPending} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onKeep(); }}><Save size={16} /><span>Keep draft</span></button><button type="button" aria-label="Discard draft" disabled={contentReadOnly || draftActionPending} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onRevert(); }}><RotateCcw size={16} /><span>Discard draft</span></button></> : null}
      <button className="danger" type="button" aria-label="Delete selection" disabled={readOnly || state.selection.prototypeId === undefined} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); if (onDeleteSelection !== undefined) onDeleteSelection(); else dispatch({ type: "deleteSelection" }); }}><Trash2 size={16} /><span>Delete selection</span></button>
    </div></details>
  </div>;
});

export function WorkspaceRoleBadge({ access }: { access: WorkspaceAccess }) {
  const capabilityLabel = access.capabilities.edit ? "Can edit" : access.capabilities.comment ? "Can comment" : "Read only";
  return <span className={`workspace-role ${access.role}`} title={`${access.actor.email} · ${capabilityLabel}`}><UserRound size={13} />{access.role}{access.capabilities.edit ? "" : access.capabilities.comment ? " · comments" : " · read only"}</span>;
}

function referenceQuery(prompt: string): string | undefined {
  const match = /(?:^|\s)@([^@\s]*)$/u.exec(prompt);
  return match?.[1]?.toLowerCase();
}

export const CanvasChatbox = memo(function CanvasChatbox({ state, operator, projectContext, dispatch, onPrompt, onEditNativePrototype, onGenerateVariants, variantGenerationMessage, generationImageUpload, inputRef, onPromptDirtyChange, initialOutput = "auto", readOnly = false }: Pick<WorkspaceShellProps, "state" | "operator" | "projectContext" | "dispatch" | "onPrompt" | "onGenerateVariants" | "variantGenerationMessage" | "generationImageUpload"> & { inputRef: RefObject<HTMLTextAreaElement | null>; onPromptDirtyChange?(dirty: boolean): void; initialOutput?: GenerationOutputChoice; readOnly?: boolean; onEditNativePrototype?: NativeArtifactWorkspace["edit"] }) {
  const [prompt, setPrompt] = useState("");
  const [output, setOutput] = useState<GenerationOutputChoice>(initialOutput);
  const creating = state.promptScope === "canvas" || state.promptScope === "generate-here";
  const selected = currentPrototype(state);
  const canEditSelectedAsApp = selected === undefined || (!isNativePrototype(selected) && selected.kind !== "blank" && selected.kind !== "unsupported");
  const canRouteNativeEdit = state.promptScope === "prototype"
    && isNativePrototype(selected)
    && !isHistoricalPrototype(selected)
    && (selected.status === "draft" || selected.status === "kept")
    && selected.artifactRevisionId !== undefined
    && selected.boardElementId === selected.id
    && onEditNativePrototype !== undefined;
  const purpose = (creating || canEditSelectedAsApp) && (output === "design" || output === "prototype") ? output : "auto";
  const artifactKind = creating && (output === "diagram" || output === "scene" || output === "poster") ? output : undefined;
  const [images, setImages] = useState<GenerationImageAttachment[]>([]), [imagesBusy, setImagesBusy] = useState(false);
  const [references, setReferences] = useState<ArtifactReferencePin[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [submissionPending, setSubmissionPending] = useState(false);
  const [submissionError, setSubmissionError] = useState<string>();
  const submitting = useRef(false);
  const draftState = useRef({ prompt, images, references, output, mounted: true });
  useLayoutEffect(() => { draftState.current = { prompt, images, references, output, mounted: true }; }, [prompt, images, references, output]);
  useEffect(() => () => { draftState.current.mounted = false; }, []);
  const optionsRef = useRef<HTMLDetailsElement>(null);
  const targetErrorId = useId();
  useEffect(() => {
    const closeOptions = (event: PointerEvent) => {
      const options = optionsRef.current;
      if (options?.open && event.target instanceof Node && !options.contains(event.target)) options.open = false;
    };
    document.addEventListener("pointerdown", closeOptions);
    return () => document.removeEventListener("pointerdown", closeOptions);
  }, []);
  const agentActive = operator.busy !== undefined || ["created", "planning", "queued", "running"].includes(operator.selected?.task.task.status ?? "");
  const contextReady = state.contextRevisionId === undefined || projectContext?.id === state.contextRevisionId;
  const variantsUnavailable = isCanvasDesktop() ? "Cross-model variants require the connected server runtime" : readOnly ? "This Canvas is read only." : variantGenerationMessage ?? (agentActive || !contextReady ? "Wait for the current Canvas operation before creating variants." : variantGenerationUnavailableReason(state));
  const query = referenceQuery(prompt);
  const referenceable = useMemo(
    () => state.prototypes.filter((prototype) => prototype.boardElementId !== undefined && prototype.artifactRevisionId !== undefined && prototype.kind !== "unsupported"),
    [state.prototypes],
  );
  const resolvedReferenceEntries = useMemo(() => {
    if (references.length === 0) return [];
    const byBoardElementId = new Map<string, Prototype>();
    for (let i = 0; i < state.prototypes.length; i += 1) {
      const item = state.prototypes[i]!;
      if (item.boardElementId !== undefined) byBoardElementId.set(item.boardElementId, item);
    }
    return references.flatMap((reference) => {
      const prototype = byBoardElementId.get(reference.boardElementId);
      return prototype?.artifactRevisionId === undefined || prototype.kind === "unsupported" ? [] : [{
        reference: {
          label: prototype.title,
          boardElementId: reference.boardElementId,
          artifactRevisionId: prototype.artifactRevisionId,
        },
        prototype,
      }];
    });
  }, [references, state.prototypes]);
  const resolvedReferences = useMemo(() => resolvedReferenceEntries.map((entry) => entry.reference), [resolvedReferenceEntries]);
  useWorkspaceDraftGuard(
    prompt.length > 0 || images.length > 0 || resolvedReferences.length > 0 || imagesBusy || submissionPending,
    onPromptDirtyChange,
  );
  const targetError = !canRouteNativeEdit ? scopedPromptTargetError(state)
    : images.length > 0 || resolvedReferences.length > 0
      ? "Poster and 3D edits accept text only. Remove images and @ references, or choose Canvas to create a new artifact."
      : undefined;
  const suggestions = query === undefined || resolvedReferences.length >= MAX_ARTIFACT_REFERENCE_PINS ? [] : referenceable.filter((prototype) =>
    prototype.title.toLowerCase().includes(query)
    && !resolvedReferences.some((reference) => reference.boardElementId === prototype.boardElementId),
  ).slice(0, 5);

  const promptContext = useMemo(() => {
    if (projectContext === undefined) return undefined;
    if (resolvedReferenceEntries.length === 0) return cachedEmptyPromptContextProjection(projectContext);
    try {
      const sources = resolvedReferenceEntries.map(({ reference, prototype }) => ({
        ...reference,
        document: cachedPrototypeDocumentForContext(prototype),
      }));
      return buildPromptContextProjection(projectContext, sources);
    } catch {
      return cachedEmptyPromptContextProjection(projectContext);
    }
  }, [projectContext, resolvedReferenceEntries]);
  const scopeDescription = [
    `scope=${state.promptScope}`,
    selected === undefined ? "no artifact selected" : `artifact=${selected.title}`,
    state.selection.pageId === undefined ? undefined : `page=${state.selection.pageId}`,
    state.selection.nodeIds.length === 0 ? undefined : `objects=${state.selection.nodeIds.join(",")}`,
  ].filter((value): value is string => value !== undefined).join("; ");
  const totalEstimatedTokens = (promptContext?.estimatedTokens ?? 0) + Math.ceil((prompt.length + scopeDescription.length) / 4);
  const optionsSummary = [
    state.promptScope === "canvas" ? undefined : { prototype: "Prototype", page: "Page", selection: "Selection", "generate-here": "Here" }[state.promptScope],
    artifactKind === "diagram" ? "Diagram" : artifactKind === "scene" ? "3D Scene" : artifactKind === "poster" ? "Poster" : purpose === "auto" ? undefined : purpose === "design" ? "Design" : "Interactive",
  ].filter(Boolean).join(" · ") || "Options";

  const addReference = (prototype: Prototype) => {
    if (prototype.boardElementId === undefined || prototype.artifactRevisionId === undefined || prototype.kind === "unsupported") return;
    setReferences((current) => [...current, {
      label: prototype.title,
      boardElementId: prototype.boardElementId!,
      artifactRevisionId: prototype.artifactRevisionId!,
    }]);
    setPrompt((value) => value.replace(/@[^@\s]*$/u, `@${prototype.title} `));
    inputRef.current?.focus();
  };
  // Enter and native form submission must honor the same readiness as the button.
  const submitDisabled = submissionPending || targetError !== undefined || readOnly || imagesBusy || prompt.trim() === "" || !contextReady || state.busyGenerationIds.length > 0 || state.pendingSavePrototypeIds.length > 0 || state.saveInFlight !== undefined || state.syncStatus === "error" || agentActive;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitDisabled || submitting.current) return;
    submitting.current = true; setSubmissionPending(true); setSubmissionError(undefined);
    const captured = draftState.current;
    try {
      const acknowledgement = canRouteNativeEdit && isNativePrototype(selected) && selected.artifactRevisionId !== undefined && onEditNativePrototype !== undefined
        ? await onEditNativePrototype({
          placementId: selected.id,
          artifactId: selected.artifactId,
          revisionId: selected.artifactRevisionId,
          goal: prompt.trim(),
          scope: "document",
          objectIds: [],
        })
        : await onPrompt({ prompt: prompt.trim(), artifactReferences: structuredClone(resolvedReferences), ...(artifactKind === undefined ? {} : { artifactKind }), ...(purpose === "auto" ? {} : { purpose }), ...(images.length === 0 ? {} : { referenceImages: structuredClone(images) }) });
      const latest = draftState.current;
      if (!latest.mounted || acknowledgement?.retained !== true) return;
      // The acknowledgement belongs to the captured draft, not whatever the
      // user has typed, attached or pinned while storage/network work was pending.
      if (latest.prompt === captured.prompt && latest.images === captured.images && latest.references === captured.references && latest.output === captured.output) {
        setImages([]); setPrompt(""); setReferences([]); setOutput("auto"); setPreviewOpen(false);
        if (optionsRef.current !== null) optionsRef.current.open = false;
      }
    } catch (error) {
      if (draftState.current.mounted) setSubmissionError(error instanceof Error ? error.message : "未能确认提交，原输入仍保留。");
    } finally {
      submitting.current = false;
      if (draftState.current.mounted) setSubmissionPending(false);
    }
  };
  return <form className="canvas-chatbox" onSubmit={submit}>
    <div className="chatbox-input">
      <textarea ref={inputRef} name="canvas-prompt" autoComplete="off" rows={3} value={prompt} readOnly={readOnly} onFocus={() => { if (optionsRef.current !== null) optionsRef.current.open = false; }} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        if (!submitDisabled) event.currentTarget.form?.requestSubmit();
      }} placeholder={readOnly ? "This workspace role has read-only access…" : "Ask Canvas to create or change something…"} aria-label={`Ask Canvas · ${scopeLabel(state)}`} aria-describedby={targetError === undefined ? undefined : targetErrorId} />
      {suggestions.length === 0 ? null : <div className="reference-suggestions" role="listbox" aria-label="Reference an artifact">{suggestions.map((prototype) => <button type="button" role="option" key={prototype.boardElementId} onClick={() => addReference(prototype)}><strong>@{prototype.title}</strong><small>{prototype.kind} · revision {prototype.artifactRevisionId}</small></button>)}</div>}
    </div>
    {targetError === undefined ? null : <p id={targetErrorId} className="chatbox-target-message" role="status">{targetError}</p>}
    {submissionError === undefined ? null : <p className="chatbox-target-message" role="alert">{submissionError}</p>}
    {resolvedReferences.length === 0 ? null : <div className="reference-pins" aria-label="Pinned artifact references">{resolvedReferences.map((reference) => <span key={reference.boardElementId}>@{reference.label}<button type="button" aria-label={`Remove ${reference.label}`} onClick={() => setReferences((current) => current.filter((item) => item.boardElementId !== reference.boardElementId))}><X size={11} /></button></span>)}</div>}
    <footer className="chatbox-toolbar">
      <GenerationImageAttachments compact images={images} onChange={setImages} onBusyChange={setImagesBusy} upload={generationImageUpload} disabled={readOnly || agentActive || state.busyGenerationIds.length > 0} pasteTargetRef={inputRef} />
      <details ref={optionsRef} className="chatbox-options" onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }}>
        <summary aria-label="Generation options" title={optionsSummary === "Options" ? "Generation options" : `Generation options · ${optionsSummary}`}><Settings2 size={14} /><span>{optionsSummary}</span><ChevronDown size={12} /></summary>
        <div className="chatbox-options-panel">
          {creating ? <GenerationOutputControl value={output} onChange={setOutput} disabled={readOnly || agentActive} /> : canEditSelectedAsApp ? <GenerationPurposeControl value={purpose} onChange={setOutput} disabled={readOnly || agentActive} savedPurpose={isHtmlPrototype(selected) ? selected.html.purpose ?? "prototype" : undefined} /> : null}
          <label className="chatbox-target"><span>Target</span><span className="prompt-scope"><select name="prompt-scope" value={state.promptScope} onChange={(event) => dispatch({ type: "setPromptScope", scope: event.target.value as PromptScope })} aria-label="Prompt scope">
            <option value="canvas">Canvas</option><option value="prototype">Prototype</option><option value="page" disabled={isHtmlPrototype(selected) || isNativePrototype(selected) || selected?.kind === "diagram" || selected?.kind === "blank" || selected?.kind === "unsupported"}>Page</option><option value="selection" disabled={isHtmlPrototype(selected) || isNativePrototype(selected) || selected?.kind === "unsupported"}>Selection</option><option value="generate-here">Here</option>
          </select><ChevronDown size={13} /></span></label>
          <button type="button" className="variants-button" onClick={() => onGenerateVariants()} disabled={variantsUnavailable !== undefined} title={variantsUnavailable} aria-describedby={variantsUnavailable === undefined ? undefined : "variant-generation-message"}><Layers3 size={14} />2 variants</button>
          {variantsUnavailable === undefined ? null : <small id="variant-generation-message" role="status">{variantsUnavailable}</small>}
          <div className="context-preview">
      <button type="button" aria-expanded={previewOpen} onClick={() => setPreviewOpen((open) => !open)}><BookOpen size={13} /><span>Context preview</span><strong>~{countLabel(totalEstimatedTokens, "token")}</strong><ChevronDown size={12} /></button>
      {previewOpen ? <div className="context-preview-body"><dl><div><dt>Memory</dt><dd>{promptContext === undefined ? "Loading…" : `${countLabel(promptContext.projectMemory.characterCount, "char")} · ~${countLabel(promptContext.projectMemory.estimatedTokens, "token")} · r${promptContext.projectMemory.revisionNumber}`}</dd></div><div><dt>Scope</dt><dd>{scopeDescription}</dd></div><div><dt>References</dt><dd>{resolvedReferences.length === 0 ? "None" : resolvedReferences.map((reference) => `@${reference.label} · ${reference.artifactRevisionId}`).join("; ")}</dd></div></dl>{promptContext?.truncated ? <p>Context is bounded; long sections were truncated.</p> : null}<pre>{promptContext?.text ?? "Project memory is still loading."}</pre></div> : null}
          </div>
          <small className="chatbox-shortcut">Enter to send · Shift Enter for a new line</small>
        </div>
      </details>
      <button type="submit" className="prompt-submit" disabled={submitDisabled} aria-label="Send prompt" title="Send prompt · Enter" aria-describedby={targetError === undefined ? undefined : targetErrorId}><ArrowUp size={18} aria-hidden="true" /></button>
    </footer>
  </form>;
});

function GenerationCompletionIcon({ kind }: { kind: GenerationCompletionKind }) {
  if (kind === "review") return <UserRound size={14} />;
  if (kind === "complete") return <Check size={14} />;
  if (kind === "stopped") return <X size={14} />;
  if (kind === "incomplete") return <Circle size={14} />;
  return <TriangleAlert size={14} />;
}

function GenerationCompletionSummary({ progress }: { progress: ConversationEntry["generationProgress"] }) {
  const completion = generationCompletion({ steps: progress?.steps ?? [], warnings: progress?.warnings });
  return <><GenerationCompletionIcon kind={completion.kind} />{completion.label}</>;
}

const PRE_PLAN_STAGES = ["Brief", "Structure", "Craft"] as const;

function activePrePlanStageIndex(label: string | undefined): number {
  if (label === "Preparing the canvas" || label === "Checking the result") return 2;
  if (label !== undefined && label !== "Analyzing your request") return 1;
  return 0;
}

function CodexProgress({ prototype, brief }: { prototype: Pick<Prototype, "status" | "generationSteps" | "generationSources" | "generationWarnings" | "generationLabel" | "generationTools" | "generationActivity" | "generationStartedAt" | "generationUpdatedAt" | "generationRecovery" | "retainedSubmissionId" | "placeholderKind">; brief?: string }) {
  const steps = prototype.generationSteps ?? [];
  const completed = steps.filter((step) => step.status === "complete").length;
  const skipped = steps.filter((step) => step.status === "skipped").length;
  const completion = generationCompletion({ steps, warnings: prototype.generationWarnings });
  const { warnings } = completion;
  const working = prototype.status === "generating";
  const checking = !working && prototype.generationRecovery?.status === "running";
  const failed = !checking && (prototype.status === "failed" || prototype.status === "interrupted" || !working && completion.kind === "stopped");
  const statusLabel = checking || failed ? generationInterruptionLabel(prototype) : working ? "Working" : completion.label;
  const label = working || checking || failed ? prototype.generationLabel ?? (working && steps.length === 0 ? "Analyzing your request" : undefined) : undefined;
  const showLabel = Boolean(label) && label !== statusLabel && !steps.some((step) => step.label === label);
  if (steps.length === 0 && !showLabel && warnings.length === 0 && (prototype.generationTools?.length ?? 0) === 0 && (prototype.generationSources?.length ?? 0) === 0) return null;
  const progressPercent = steps.length === 0 ? 0 : Math.min(100, Math.round((completed + skipped) / steps.length * 100));
  const stageIndex = activePrePlanStageIndex(label);
  const surfaceBadge = prototype.placeholderKind !== undefined ? surfaceKindBadgeLabel(prototype.placeholderKind) : undefined;
  const trimmedBrief = brief?.trim();
  const showBrief = Boolean(trimmedBrief) && trimmedBrief !== label && trimmedBrief !== statusLabel;
  return <section className={`codex-progress${failed ? " failed" : working ? " running" : ""}`} aria-live="polite">
    {showBrief ? <div className="codex-brief-card">{surfaceBadge === undefined ? null : <span className="codex-brief-kind">{surfaceBadge}</span>}<p className="codex-brief-text">{trimmedBrief}</p></div> : null}
    {steps.length === 0 && warnings.length === 0 ? null : <header><span className="codex-progress-mark" aria-hidden="true">{checking ? <History size={14} /> : failed ? <X size={14} /> : working ? <LoaderCircle size={14} /> : <GenerationCompletionIcon kind={completion.kind} />}</span><div><strong>{working && steps.length > 0 ? "Execution plan" : statusLabel}</strong>{steps.length === 0 ? null : <small>{completed} of {countLabel(steps.length, "step")} complete{skipped === 0 ? null : ` · ${skipped} skipped`}</small>}</div>{steps.length === 0 ? null : <span className="codex-progress-percent" aria-hidden="true">{progressPercent}%</span>}</header>}
    {steps.length === 0 ? null : <div className="codex-progress-meter" aria-hidden="true"><span style={{ width: `${Math.max(working && progressPercent === 0 ? 8 : 0, progressPercent)}%` }} /></div>}
    {steps.length === 0 && working && showLabel ? <div className="codex-preplan-focus">
      <div className="codex-phase-hero"><span className="codex-phase-pulse" aria-hidden="true" /><p>{label}</p></div>
      <div className="codex-stage-track" aria-hidden="true">{PRE_PLAN_STAGES.map((stage, index) => <span key={stage} className={index < stageIndex ? "done" : index === stageIndex ? "current" : ""}><i>{index + 1}</i>{stage}</span>)}</div>
    </div> : null}
    {steps.length === 0 ? null : <ol>{steps.map((step) => <li key={step.id} className={step.status === "active" && !working ? "pending" : step.status}>
      <span aria-hidden="true">{step.status === "complete" ? <Check size={13} /> : step.status === "skipped" ? <Minus size={13} /> : step.status === "active" && working ? <LoaderCircle size={13} /> : step.status === "failed" ? <X size={13} /> : <Circle size={10} />}</span>
      <span>{step.label}{step.status === "skipped" ? <small className="generation-step-skipped">Skipped</small> : null}</span>
    </li>)}</ol>}
    {showLabel && !(steps.length === 0 && working) ? <p>{label}</p> : null}
    {warnings.length === 0 ? null : <div className="generation-warnings" role="status" aria-label="Generation warnings"><strong>Generation warnings</strong><ul>{warnings.map((warning, index) => <li key={`${warning.code}:${warning.stepId ?? "run"}:${index}`}>{warning.message}</li>)}</ul></div>}
    {!completion.reviewRequired ? null : <div className="generation-review-notice" role="status" aria-label="Review before use"><strong>Review before use</strong><p>AI image review passed. Check the content and layout before using this draft. Your final acceptance is still needed; factual accuracy and physical dimensions are not certified.</p></div>}
    <GenerationActivity prototype={prototype} />
    {(prototype.generationTools?.length ?? 0) === 0 ? null : <details className="generation-tools"><summary>Recent tool activity</summary><ul>{prototype.generationTools!.slice(-12).map((tool) => <li key={tool.id} className={tool.status}><span>{tool.label}</span><small>{tool.status}</small></li>)}</ul></details>}
    {(prototype.generationSources?.length ?? 0) === 0 ? null : <div className="generation-sources"><strong>Sources</strong><ul>{prototype.generationSources!.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></li>)}</ul></div>}
  </section>;
}

const compactNumberFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function compactNumber(value: number): string {
  return value < 1_000 ? String(value) : compactNumberFormat.format(value);
}

function AgentNodeStatusIcon({ status }: { status: string }) {
  if (status === "succeeded" || status === "skipped") return <Check size={11} />;
  if (status === "running") return <LoaderCircle size={11} />;
  if (status === "failed" || status === "cancelled") return <X size={11} />;
  return <Circle size={8} />;
}

const AgentOrchestration = memo(function AgentOrchestration({ operator, onInspectAgentArtifact }: Pick<WorkspaceShellProps, "operator" | "onInspectAgentArtifact">) {
  const orchestration = operator.orchestrationRuns.at(-1);
  const indexed = useMemo(() => {
    if (orchestration === undefined) return undefined;
    const { run, observation } = orchestration;
    const observedByNodeId = new Map(observation.nodeObservations.map((node) => [node.nodeId, node]));
    const personaById = new Map(run.personas.map((persona) => [persona.personaId, persona]));
    const artifactByNodeId = new Map<string, (typeof observation.intermediateArtifacts)[number]>();
    for (let i = 0; i < observation.intermediateArtifacts.length; i += 1) {
      const item = observation.intermediateArtifacts[i]!;
      if (!artifactByNodeId.has(item.nodeId)) artifactByNodeId.set(item.nodeId, item);
    }
    const findingsByReviewer = new Map<string, (typeof observation.findings)>();
    const resolvedFindings: typeof observation.findings = [];
    for (let i = 0; i < observation.findings.length; i += 1) {
      const finding = observation.findings[i]!;
      let list = findingsByReviewer.get(finding.reviewerNodeId);
      if (list === undefined) {
        list = [];
        findingsByReviewer.set(finding.reviewerNodeId, list);
      }
      list.push(finding);
      if (finding.status === "resolved") resolvedFindings.push(finding);
    }
    let completed = 0;
    let attempts = 0;
    let tokens = 0;
    let costMicros = 0;
    let wallClockMs = 0;
    for (let i = 0; i < observation.nodeObservations.length; i += 1) {
      const node = observation.nodeObservations[i]!;
      if (node.status === "succeeded" || node.status === "skipped") completed += 1;
      attempts += node.attemptIds.length;
      tokens += node.usage.inputTokens + node.usage.outputTokens;
      costMicros += node.usage.costMicros;
      wallClockMs += node.usage.wallClockMs;
    }
    return {
      run,
      observation,
      observedByNodeId,
      personaById,
      artifactByNodeId,
      findingsByReviewer,
      resolvedFindings,
      completed,
      attempts,
      usage: { tokens, costMicros, wallClockMs },
    };
  }, [orchestration]);
  if (orchestration === undefined || indexed === undefined) return null;
  const { run, observation, observedByNodeId, personaById, artifactByNodeId, findingsByReviewer, resolvedFindings, completed, attempts, usage } = indexed;
  return <section className="agent-orchestration" aria-label="Agent orchestration" aria-live="polite">
    <header><div><strong>Swarm plan</strong><small>revision {orchestration.observationVersion} · {completed}/{countLabel(run.phaseDag.length, "node")}</small></div><span className={observation.status}>{observation.status}</span></header>
    <div className="agent-run-metrics">
      <span><strong>{attempts}</strong> Attempts</span>
      <span><strong>{compactNumber(usage.tokens)}</strong> tokens</span>
      <span><strong>{compactNumber(usage.wallClockMs)} ms</strong> work</span>
      <span><strong>${(usage.costMicros / 1_000_000).toFixed(2)}</strong> cost</span>
    </div>
    <ol className="agent-task-tree">{run.phaseDag.map((node) => {
      const observed = observedByNodeId.get(node.nodeId);
      const persona = personaById.get(node.personaId);
      const route = observed?.attemptRoutes.at(-1);
      const artifact = artifactByNodeId.get(node.nodeId);
      const artifactState = artifact === undefined ? undefined : operator.orchestrationArtifacts[artifact.artifactRef];
      const reviewedFindings = findingsByReviewer.get(node.nodeId) ?? [];
      const repairedFindings = node.phase === "repair" ? resolvedFindings : [];
      const depth = node.nodeId === run.rootNodeId ? "root" : node.parentNodeId === run.rootNodeId ? "child" : "grandchild";
      return <li key={node.nodeId} className={observed?.status ?? "blocked"} data-depth={depth}>
        <div className="agent-node-line">
          <span className="agent-node-status"><AgentNodeStatusIcon status={observed?.status ?? "blocked"} /></span>
          <div><strong>{persona?.name ?? node.nodeId}</strong><small>{node.role} · {node.phase}</small></div>
          <span className="agent-node-state">{observed?.status ?? "blocked"}</span>
        </div>
        <p>{node.objective}</p>
        <small className="agent-node-dependencies">{node.dependsOn.length === 0 ? "Root task" : `After ${node.dependsOn.join(", ")}`} · {observed?.progress.message ?? "Waiting"}</small>
        <div className="agent-node-metrics">
          <span>{observed?.attemptIds.length ?? 0} attempt{observed?.attemptIds.length === 1 ? "" : "s"}</span>
          <span title={route?.selectedProviderId}>{route?.selectedModelId ?? "Routing pending"}</span>
          <span>{compactNumber((observed?.usage.inputTokens ?? 0) + (observed?.usage.outputTokens ?? 0))}/{compactNumber(node.budgets.maxTokens)} token{node.budgets.maxTokens === 1 ? "" : "s"}</span>
          <span>{compactNumber(observed?.usage.wallClockMs ?? 0)}/{compactNumber(node.budgets.maxWallClockMs)} ms</span>
        </div>
        {reviewedFindings.map((finding) => <p key={finding.findingId} className={`agent-finding ${finding.severity} ${finding.status}`}><strong>{finding.severity}</strong><span>{finding.summary}</span><small>{finding.status} · {finding.subjectNodeId}</small></p>)}
        {repairedFindings.length === 0 ? null : <p className="agent-repair-result"><Check size={11} />Closed {repairedFindings.length} blocking finding{repairedFindings.length === 1 ? "" : "s"}</p>}
        {artifact === undefined ? null : <div className="agent-artifact">
          <button type="button" disabled={artifactState?.busy} onClick={() => onInspectAgentArtifact(run.runId, artifact.artifactRef)}>{artifactState?.busy ? "Loading output…" : artifactState?.result === undefined ? "Inspect output" : "Refresh output"}</button>
          <small title={artifact.contentHash}>{artifact.kind} · {artifact.attemptId}</small>
          {artifactState?.error === undefined ? null : <p className="candidate-warning">{artifactState.error.message}</p>}
          {artifactState?.result === undefined ? null : <div className="agent-artifact-output">
            <p>{artifactState.result.payload.summary}</p>
            <small>{countLabel(artifactState.result.payload.dependencyOutputRefs.length, "dependency", "dependencies")} · {artifactState.result.payload.route.selectedModelId}</small>
            {artifactState.result.payload.resolvedFindingIds.length === 0 ? null : <small>Resolved {artifactState.result.payload.resolvedFindingIds.length} finding{artifactState.result.payload.resolvedFindingIds.length === 1 ? "" : "s"}</small>}
          </div>}
        </div>}
      </li>;
    })}</ol>
    {observation.handoffs.length === 0 ? null : <details className="agent-lineage"><summary><Link2 size={11} />{observation.handoffs.length} handoff{observation.handoffs.length === 1 ? "" : "s"}</summary><ul>{observation.handoffs.map((handoff) => <li key={handoff.handoffId}><strong>{handoff.fromNodeId} → {handoff.toNodeId}</strong><span>{handoff.summary}</span><small>{countLabel(handoff.artifactRefs.length, "artifact")} · {countLabel(handoff.sourceRefs.length, "source")}</small></li>)}</ul></details>}
    {observation.sources.length === 0 ? null : <details className="agent-lineage"><summary>{countLabel(observation.sources.length, "source")}</summary><ul>{observation.sources.map((source) => <li key={source.sourceRef}><strong>{source.title}</strong><span>{source.uri}</span><small>{source.nodeId}</small></li>)}</ul></details>}
  </section>;
});

const AgentActivity = memo(function AgentActivity({ operator, mutationDisabled = false, onPreviewCandidate, onApplyCandidate, onRetryAgentTask, onCancelAgentTask, onInspectAgentArtifact }: Pick<WorkspaceShellProps, "operator" | "onPreviewCandidate" | "onApplyCandidate" | "onRetryAgentTask" | "onCancelAgentTask" | "onInspectAgentArtifact"> & { mutationDisabled?: boolean }) {
  const task = operator.selected?.task.task;
  const attempt = operator.selected?.attempt.attempt;
  if (task === undefined || attempt === undefined) return null;
  const active = task.status === "created" || task.status === "planning" || task.status === "queued" || task.status === "running";
  const failed = task.status === "failed" || task.status === "timed_out" || task.status === "cancelled";
  const applyingCandidate = Object.values(operator.candidateActions).some((action) => action.busy === "apply");
  let artifactReferences: ArtifactReferencePin[] = [];
  try { artifactReferences = validateArtifactReferencePins(task.structuredIntent["artifactReferences"]); } catch { artifactReferences = []; }
  return <section className="agent-activity" aria-label="Canvas Agent activity">
    <header><span className={`agent-status ${task.status}`}><Cpu size={14} /></span><div><strong>Agent task</strong><small>{task.status} · attempt {attempt.attemptNumber}</small></div></header>
    <p>{typeof task.structuredIntent["goal"] === "string" ? task.structuredIntent["goal"] : task.capability}</p>
    {artifactReferences.length === 0 ? null : <div className="agent-task-references">{artifactReferences.map((reference) => <span key={reference.boardElementId} title={reference.artifactRevisionId}>@{reference.label}<small>{reference.artifactRevisionId}</small></span>)}</div>}
    {operator.events.length === 0 ? null : <ol className="agent-events">{operator.events.slice(-3).map((event) => <li key={event.eventId}><i />{event.eventType.replace("agent.", "").replace(".v1", "")}</li>)}</ol>}
    <AgentOrchestration operator={operator} onInspectAgentArtifact={onInspectAgentArtifact} />
    {operator.candidateSets.map((candidate) => {
      const action = operator.candidateActions[candidate.id];
      const preview = action?.preview;
      const operations = preview?.revisions.flatMap((revision) => revision.proposedOperations) ?? [];
      const semanticTargets = [...new Set(preview?.revisions.flatMap((revision) => revision.previewRefs) ?? [])];
      const artifactDiffs = preview?.artifactDiffs ?? [];
      const candidateStatus = action?.conflict === undefined ? preview?.preview.verdict ?? candidate.state : "conflict";
      return <article className="candidate-card" key={candidate.id}>
        <div><strong>Candidate</strong><span className={candidateStatus}>{candidateStatus}</span></div>
        <small>{operations.length === 0 ? "Preview to inspect the declared write set" : operations.map((operation) => `${operation.type} · ${operation.targetElementIds.length} target`).join(", ")}</small>
        {semanticTargets.length === 0 ? null : <small title={semanticTargets.join(", ")}>{semanticTargets.length} semantic target{semanticTargets.length === 1 ? "" : "s"} · {semanticTargets.join(", ")}</small>}
        {artifactDiffs.map((diff) => <details className="candidate-artifact-diff" key={diff.proposedRevisionId} open>
          <summary>{diff.changes.length} artifact change{diff.changes.length === 1 ? "" : "s"} · {diff.baseRevisionId} → {diff.proposedRevisionId}</summary>
          <ul>{diff.changes.slice(0, 8).map((change) => {
            const objectPath = change.pageId === undefined ? change.objectId : `${change.pageId} / ${change.objectId}`;
            return <li key={`${change.objectType}:${objectPath}`} title={objectPath}><span>{change.objectType} · {objectPath}</span><code>{change.change === "modified" ? change.changedFields.join(", ") : change.change}</code></li>;
          })}</ul>
          {diff.changes.length <= 8 ? null : <small>+{countLabel(diff.changes.length - 8, "more change")}</small>}
        </details>)}
        {task.capability !== "native-edit" ? null : <p className="candidate-warning">视觉检查未执行。此预览列出结构变更与版本冲突，尚未验证海报或场景的渲染质量。</p>}
        {preview?.preview.drifts.length ? <p className="candidate-warning">{preview.preview.drifts.length} conflict signal{preview.preview.drifts.length === 1 ? "" : "s"}</p> : null}
        {action?.conflict === undefined ? null : <p className="candidate-warning">Apply blocked by {action.conflict.conflicts.length} conflict{action.conflict.conflicts.length === 1 ? "" : "s"}.</p>}
        {action?.error === undefined ? null : <p className="candidate-warning">{action.error.message}</p>}
        {action?.applied === undefined ? <footer><button type="button" disabled={action?.busy !== undefined} onClick={() => onPreviewCandidate(candidate)}>Preview</button><button type="button" disabled={mutationDisabled || applyingCandidate || preview?.preview.verdict !== "clean" || action?.conflict !== undefined || action?.busy !== undefined} onClick={() => onApplyCandidate(candidate)}>Apply</button></footer> : <p className="candidate-applied"><Check size={13} />Applied</p>}
      </article>;
    })}
    {operator.rejection === undefined ? null : <p className="candidate-warning">{operator.rejection.message}</p>}
    {active ? <button className="agent-secondary" type="button" disabled={mutationDisabled || operator.busy !== undefined} onClick={onCancelAgentTask}>Cancel task</button> : null}
    {failed ? <button className="agent-secondary" type="button" disabled={mutationDisabled || operator.busy !== undefined} onClick={onRetryAgentTask}>Retry task</button> : null}
  </section>;
});

function savedPagePreviewStatus(prototype: Prototype): string {
  const saved = prototype.generationPages?.filter(page => page.document !== undefined).length ?? 0;
  return saved === 0 ? "No page previews have been saved yet." : `${countLabel(saved, "page preview")} saved. The final result is not ready yet.`;
}

export const CanvasAssistant = memo(function CanvasAssistant({ submissionRecovery, generationImageUpload, generationInteractions = [], onGenerationInteractionResponse, onResumeGeneration, onTakeOverGeneration, onEditNativePrototype, state, operator, projectContext, workspaceAccess, dispatch, onPrompt, onGenerateVariants, variantGenerationMessage, onPreviewCandidate, onApplyCandidate, onRetryAgentTask, onCancelAgentTask, onInspectAgentArtifact, inputRef, onPromptDirtyChange, onClose }: Pick<WorkspaceShellProps, "submissionRecovery" | "generationImageUpload" | "generationInteractions" | "onGenerationInteractionResponse" | "onResumeGeneration" | "onTakeOverGeneration" | "state" | "operator" | "projectContext" | "workspaceAccess" | "dispatch" | "onPrompt" | "onGenerateVariants" | "variantGenerationMessage" | "onPreviewCandidate" | "onApplyCandidate" | "onRetryAgentTask" | "onCancelAgentTask" | "onInspectAgentArtifact"> & { inputRef: RefObject<HTMLTextAreaElement | null>; onPromptDirtyChange?(dirty: boolean): void; onClose?(): void; onEditNativePrototype?: NativeArtifactWorkspace["edit"] }) {
  const activeId = state.busyGenerationIds.at(-1);
  const latestPrototype = state.prototypes.at(-1);
  const selected = currentPrototype(state);
  const selectedSourcePrototype = selected ?? latestPrototype;
  const emptyPromptHint = state.promptScope === "prototype" && isNativePrototype(selected)
    ? "Describe your changes in text. To create with images or @ references, choose Canvas in options."
    : isHtmlPrototype(selectedSourcePrototype)
      ? "Choose Prototype in options and describe what to change in this App."
      : "Describe what you’d like to make, or attach a reference image to get started.";
  const activeGeneration = state.prototypes.find((prototype) => prototype.id === activeId) ?? (latestPrototype?.status === "failed" && latestPrototype.generationRecovery === undefined ? latestPrototype : undefined);
  const recoveredGenerations = state.prototypes.filter((prototype) => prototype.generationRecovery !== undefined && !state.busyGenerationIds.includes(prototype.id));
  const messages = state.conversations.slice(-8);
  const orchestration = operator.orchestrationRuns.at(-1);
  const activityAt = messages[0]?.createdAt ?? operator.selected?.task.task.createdAt ?? orchestration?.run.createdAt ?? state.history.at(-1)?.createdAt;
  const activityDate = activityAt === undefined ? undefined : new Date(activityAt);
  const activityDay = activityDate === undefined
    ? "Today"
    : activityDate.toDateString() === new Date().toDateString() ? "Today" : UI_DATE_FORMATTER.format(activityDate);
  const orchestrationStepCount = orchestration?.run.phaseDag.length ?? 1;
  const agentWorking = ["created", "planning", "queued", "running"].includes(operator.selected?.task.task.status ?? "");
  const agentFailed = ["failed", "timed_out", "cancelled"].includes(operator.selected?.task.task.status ?? "");
  const hasActivity = messages.length > 0 || activeGeneration !== undefined || recoveredGenerations.length > 0 || operator.selected !== undefined;
  return <aside className="canvas-assistant" aria-label="Canvas chat">
    <header className="assistant-header"><CanvasFocusMark size={24} /><h2>Canvas Chat</h2>{onClose === undefined ? null : <button className="assistant-close" type="button" onClick={onClose} aria-label="Close Canvas Chat"><X size={18} /></button>}</header>
    <div className="assistant-thread" aria-live="polite">{submissionRecovery}
      {generationInteractions.map(({ interaction }) => <GenerationInteractionCard key={interaction.id} interaction={interaction} onRespond={async (response) => {
        if (onGenerationInteractionResponse === undefined) throw new Error("Generation response is unavailable.");
        await onGenerationInteractionResponse(interaction.id, response);
      }} />)}
      <GeneratedSourceFiles files={isHtmlPrototype(selectedSourcePrototype) ? [...selectedSourcePrototype.html.files, ...(selectedSourcePrototype.sourceFiles ?? [])] : selectedSourcePrototype?.sourceFiles} title={selectedSourcePrototype?.title} />
      {operator.selected === undefined && operator.rejection !== undefined ? <p className="candidate-warning" role="alert">{operator.rejection.message}</p> : null}
      {!hasActivity ? <div className="assistant-empty">
        <CanvasFocusMark size={36} />
        {workspaceAccess?.capabilities.edit !== true
          ? <><strong>View this canvas</strong><p>You can explore the saved work. Editing requires workspace access.</p></>
          : <><strong>Build with Canvas</strong><p>{emptyPromptHint}</p></>}
      </div> : <>
        <div className="assistant-day"><time dateTime={activityAt} title={activityDate === undefined ? undefined : UI_DATE_TIME_FORMATTER.format(activityDate)}>{activityDay}</time></div>
        {messages.map((message) => message.role === "user"
          ? <article key={message.id} className="assistant-message user"><small>You</small><p>{message.text}</p></article>
          : <details className="assistant-review" key={message.id} open><summary><span>{message.role === "system" ? <><TriangleAlert size={14} />Needs attention</> : <GenerationCompletionSummary progress={message.generationProgress} />}</span><span>{(message.generationProgress?.steps.length ?? 0) > 0 ? countLabel(message.generationProgress!.steps.length, "step") : null}<ChevronDown size={13} /></span></summary><article className={`assistant-message ${message.role}`}><small>Canvas</small><p>{message.text}</p></article>{message.generationProgress === undefined ? null : <CodexProgress prototype={{ status: "draft", generationSteps: message.generationProgress.steps, generationSources: message.generationProgress.sources, generationTools: message.generationProgress.tools, generationWarnings: message.generationProgress.warnings }} />}</details>)}
        {activeGeneration === undefined ? null : <details className={`assistant-review working${activeGeneration.status === "failed" ? " failed" : ""}`} open><summary><span>{activeGeneration.status === "failed" ? <X size={14} /> : <LoaderCircle size={14} />}{activeGeneration.status === "failed" ? generationInterruptionLabel(activeGeneration) : "Working"}</span><span>{(activeGeneration.generationSteps?.length ?? 0) > 0 ? countLabel(activeGeneration.generationSteps!.length, "step") : activeGeneration.title && activeGeneration.status === "generating" ? <em className="assistant-surface-chip">{activeGeneration.title}</em> : null}<ChevronDown size={13} /></span></summary><CodexProgress prototype={activeGeneration} brief={messages.length === 0 && state.intent.trim() !== "" ? state.intent : undefined} /></details>}
        {recoveredGenerations.map((prototype) => <details className="assistant-review" key={prototype.id} open>
          <summary><span><History size={14} />{prototype.generationRecovery!.status === "running" ? "Generation in progress" : prototype.generationRecovery!.status === "failed" ? "Generation failed" : "Generation interrupted"}</span><ChevronDown size={13} /></summary>
          <article className="assistant-message"><p>{prototype.generationRecovery!.intent}</p><p>{prototype.generationRecovery!.hasNativeDraft
            ? "A native draft is saved. Resume will continue checking or repairing it."
            : prototype.generationRecovery!.hasCheckpoint
            ? "Generation progress is saved. Resuming will use that progress."
            : prototype.generationRecovery!.hasCheckpoint === false ? "Your request is saved. No generation checkpoint is available; resuming will restart generation."
              : "Your request is saved. Resume to continue with any available saved progress."}</p><p>{savedPagePreviewStatus(prototype)}</p></article>
          <CodexProgress prototype={prototype} />
          {prototype.generationRecovery!.canResume && prototype.generationRecovery!.hasNativeDraft && onTakeOverGeneration !== undefined
            ? <div className="assistant-message"><p>Open the saved draft to edit it yourself. Unfinished checks will remain visible.</p><button className="agent-secondary" type="button" disabled={workspaceAccess?.capabilities.edit !== true || state.busyGenerationIds.length > 0} onClick={() => { void onTakeOverGeneration(prototype.id); }}>Open saved draft</button></div> : null}
          {prototype.generationRecovery!.canResume && onResumeGeneration !== undefined
            ? <button className="agent-secondary" type="button" disabled={workspaceAccess?.capabilities.edit !== true || state.busyGenerationIds.length > 0} onClick={() => onResumeGeneration(prototype.id)}>Resume generation</button>
            : <p className="assistant-message">{prototype.generationRecovery!.status === "running" ? "Waiting for the previous run to finish or become available to resume. This updates automatically." : "The person who started this generation can resume it."}</p>}
        </details>)}
        {operator.selected === undefined ? null : <details className={`assistant-review${agentWorking ? " working" : agentFailed ? " failed" : ""}`} open><summary><span>{agentWorking ? <LoaderCircle size={14} /> : agentFailed ? <X size={14} /> : <Check size={14} />}{agentWorking ? "Working" : agentFailed ? "Needs attention" : "Reviewed"}</span><span>{orchestrationStepCount} step{orchestrationStepCount === 1 ? "" : "s"}<ChevronDown size={13} /></span></summary><AgentActivity operator={operator} mutationDisabled={workspaceAccess?.capabilities.edit !== true} onPreviewCandidate={onPreviewCandidate} onApplyCandidate={onApplyCandidate} onRetryAgentTask={onRetryAgentTask} onCancelAgentTask={onCancelAgentTask} onInspectAgentArtifact={onInspectAgentArtifact} /></details>}
      </>}
    </div>
    <CanvasChatbox onPromptDirtyChange={onPromptDirtyChange} generationImageUpload={generationImageUpload} state={state} operator={operator} projectContext={projectContext} dispatch={dispatch} onPrompt={onPrompt} onEditNativePrototype={onEditNativePrototype} onGenerateVariants={onGenerateVariants} variantGenerationMessage={variantGenerationMessage} inputRef={inputRef} readOnly={workspaceAccess?.capabilities.edit !== true} />
  </aside>;
});

function memoryDraft(context: ProjectContextRevision): ProjectMemoryDraft {
  return {
    projectGoals: structuredClone(context.projectGoals),
    targetAudiences: structuredClone(context.targetAudiences),
    brandVoice: structuredClone(context.brandVoice),
    semanticRationale: structuredClone(context.semanticRationale),
    accessibilityPolicy: structuredClone(context.accessibilityPolicy),
    forbiddenPatterns: structuredClone(context.forbiddenPatterns),
    ...(context.designSystemRevisionId === undefined ? {} : { designSystemRevisionId: context.designSystemRevisionId }),
  };
}

type MemoryListField = "projectGoals" | "targetAudiences" | "brandVoice" | "forbiddenPatterns";

function useWorkspaceDraftGuard(atRisk: boolean, onDirtyChange?: (dirty: boolean) => void) {
  useLayoutEffect(() => { onDirtyChange?.(atRisk); }, [atRisk, onDirtyChange]);
  useEffect(() => {
    if (!atRisk) return;
    // Electron closes through the main process after all draft saves settle.
    // A second Chromium beforeunload prompt can strand an approved window.
    if (window.canvasDesktop !== undefined) {
      return window.canvasDesktop.lifecycle.onBeforeClose(async () => "confirm-discard" as const);
    }
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk]);
}

export function ProjectMemoryDrawer({ context, status = "idle", message, visible = true, onDirtyChange, onClose, onSave, onReload }: {
  visible?: boolean;
  onDirtyChange?(dirty: boolean): void;
  context?: ProjectContextRevision;
  status?: ProjectMemoryStatus;
  message?: string;
  onClose(): void;
  onSave?(draft: ProjectMemoryDraft): void;
  onReload?(): void;
}) {
  const durable = useMemo(() => context === undefined ? undefined : memoryDraft(context), [context]);
  const durableJson = useMemo(() => JSON.stringify(durable), [durable]);
  const [draft, setDraft] = useState(durable);
  const [raw, setRaw] = useState<MemoryRawDrafts>(() => initialMemoryRawDrafts(durable));
  const [revision, setRevision] = useState<{ base?: string; submitted?: string; conflict?: boolean }>({ base: durableJson });
  const effectiveDraft = useMemo(() => draft === undefined ? undefined : materializeMemoryDraft(draft, raw), [draft, raw]);
  const draftJson = useMemo(() => JSON.stringify(effectiveDraft), [effectiveDraft]);
  const dirty = draftJson !== durableJson;
  const atRisk = dirty || status === "saving";
  const resetDraft = () => {
    setDraft(durable);
    setRaw(initialMemoryRawDrafts(durable));
    setRevision({ base: durableJson });
  };

  // A save acknowledges the submitted snapshot. Typing can continue before the
  // response arrives, including changing a field back to its previous value.
  if (revision.base !== durableJson) {
    if (revision.submitted === undefined && draftJson === revision.base) resetDraft();
    else setRevision({ base: durableJson, conflict: dirty && revision.submitted !== durableJson });
  } else if ((revision.submitted !== undefined && status !== "saving") || (revision.conflict && !dirty)) {
    setRevision({ base: durableJson });
  }

  useWorkspaceDraftGuard(atRisk, onDirtyChange);
  if (!visible) return null;
  const readOnly = onSave === undefined;
  const invalidRationale = effectiveDraft?.semanticRationale.some((entry) => entry.topic.trim() === "" || entry.rationale.trim() === "") ?? false;
  const invalidAccessibility = effectiveDraft === undefined
    || !Number.isFinite(effectiveDraft.accessibilityPolicy.minimumContrastRatio)
    || effectiveDraft.accessibilityPolicy.minimumContrastRatio < 1
    || effectiveDraft.accessibilityPolicy.minimumContrastRatio > 21
    || !Number.isFinite(effectiveDraft.accessibilityPolicy.minimumTargetSizePx)
    || effectiveDraft.accessibilityPolicy.minimumTargetSizePx <= 0;
  const updateListRaw = (field: MemoryListField, value: string) => setRaw((current) => ({ ...current, [field]: value }));
  const commitListField = (field: MemoryListField) => {
    if (readOnly) return;
    const parsed = parseMemoryLines(raw[field]);
    setDraft((current) => current === undefined ? current : { ...current, [field]: parsed });
    setRaw((current) => ({ ...current, [field]: parsed.join("\n") }));
  };
  const updateRationale = (id: string, fields: Partial<ProjectMemoryDraft["semanticRationale"][number]>) => setDraft((current) => current === undefined ? current : {
    ...current,
    semanticRationale: current.semanticRationale.map((entry) => entry.id === id ? { ...entry, ...fields } : entry),
  });
  const updateRationaleSourcesRaw = (id: string, value: string) => setRaw((current) => ({
    ...current,
    rationaleSources: { ...current.rationaleSources, [id]: value },
  }));
  const commitRationaleSources = (id: string) => {
    const rawValue = raw.rationaleSources[id];
    if (readOnly || rawValue === undefined) return;
    const parsed = parseMemoryCommaSeparated(rawValue);
    updateRationale(id, { sourceRefs: parsed });
    setRaw((current) => ({ ...current, rationaleSources: { ...current.rationaleSources, [id]: parsed.join(", ") } }));
  };
  const canSave = !readOnly && dirty && !revision.conflict && !invalidRationale && !invalidAccessibility && status !== "saving" && status !== "loading";
  const contextLoadFailed = status === "error" && context === undefined;
  const contextLabel = context === undefined
    ? (contextLoadFailed ? "Context unavailable" : "Loading durable context")
    : `revision ${context.revisionNumber} · ${context.id}`;
  return <aside className="project-memory-drawer" role="dialog" aria-modal="true" aria-label="Project memory">
    <header><div><span><BookOpen size={16} /></span><div><strong>Project Memory</strong><small>{contextLabel}</small></div></div><button type="button" onClick={onClose} aria-label="Close Project Memory"><X size={16} /></button></header>
    {draft === undefined || effectiveDraft === undefined ? <div className="memory-loading">
      {contextLoadFailed
        ? <><p role="alert">{message ?? "Project Memory could not be loaded."}</p><button type="button" onClick={onReload}>Retry</button></>
        : <><LoaderCircle size={16} /><p role="status">Loading Project Memory…</p></>}
    </div> : <form onSubmit={(event) => {
      event.preventDefault();
      if (!canSave) return;
      setDraft(effectiveDraft);
      setRaw(initialMemoryRawDrafts(effectiveDraft));
      setRevision({ base: durableJson, submitted: draftJson });
      onSave(effectiveDraft);
    }}>
      {readOnly ? <p className="memory-message" role="status">Project Memory is read-only.{dirty ? " Your unsaved edits are still here. You can copy them." : ""}</p> : null}
      {revision.conflict ? <p role="alert" className="memory-message conflict">Project Memory changed. Your edits are still here. Copy them before resetting to the latest revision.</p>
        : message === undefined ? null : <p className={`memory-message ${status}`}>{message}</p>}
      <label><span>Goals</span><small>One durable goal per line</small><textarea readOnly={readOnly} name="project-goals" autoComplete="off" rows={4} value={raw.projectGoals} onChange={(event) => updateListRaw("projectGoals", event.target.value)} onBlur={() => commitListField("projectGoals")} /></label>
      <label><span>Audiences</span><small>Who the work is for</small><textarea readOnly={readOnly} name="project-audiences" autoComplete="off" rows={3} value={raw.targetAudiences} onChange={(event) => updateListRaw("targetAudiences", event.target.value)} onBlur={() => commitListField("targetAudiences")} /></label>
      <label><span>Brand voice</span><small>Concise behavior and tone rules</small><textarea readOnly={readOnly} name="project-brand-voice" autoComplete="off" rows={3} value={raw.brandVoice} onChange={(event) => updateListRaw("brandVoice", event.target.value)} onBlur={() => commitListField("brandVoice")} /></label>
      <fieldset className="memory-rationale"><legend>Semantic rationale</legend>{draft.semanticRationale.map((entry) => <article key={entry.id}><div><input readOnly={readOnly} name={`rationale-topic-${entry.id}`} autoComplete="off" value={entry.topic} onChange={(event) => updateRationale(entry.id, { topic: event.target.value })} aria-label="Rationale topic" placeholder="Decision topic…" /><button type="button" disabled={readOnly} onClick={() => {
        setDraft((current) => current === undefined ? current : { ...current, semanticRationale: current.semanticRationale.filter((item) => item.id !== entry.id) });
        setRaw((current) => {
          const nextSources = { ...current.rationaleSources };
          delete nextSources[entry.id];
          return { ...current, rationaleSources: nextSources };
        });
      }} aria-label={`Remove ${entry.topic || "rationale"}`}><Trash2 size={13} /></button></div><textarea readOnly={readOnly} name={`rationale-text-${entry.id}`} autoComplete="off" rows={3} value={entry.rationale} onChange={(event) => updateRationale(entry.id, { rationale: event.target.value })} aria-label="Rationale" placeholder="Why this decision matters…" /><input readOnly={readOnly} name={`rationale-sources-${entry.id}`} autoComplete="off" value={raw.rationaleSources[entry.id] ?? entry.sourceRefs.join(", ")} onChange={(event) => updateRationaleSourcesRaw(entry.id, event.target.value)} onBlur={() => commitRationaleSources(entry.id)} aria-label="Rationale source references" placeholder="Source refs, comma separated…" /></article>)}<button type="button" disabled={readOnly} onClick={() => {
        const nextId = nextClientId("memory-decision");
        setDraft((current) => current === undefined ? current : { ...current, semanticRationale: [...current.semanticRationale, { id: nextId, topic: "", rationale: "", sourceRefs: [] }] });
        setRaw((current) => ({ ...current, rationaleSources: { ...current.rationaleSources, [nextId]: "" } }));
      }}><Plus size={13} />Add rationale</button></fieldset>
      <fieldset className="memory-accessibility"><legend>Accessibility policy</legend><label><span>Contrast ratio</span><input readOnly={readOnly} name="minimum-contrast-ratio" autoComplete="off" type="number" min="1" max="21" step="0.1" value={draft.accessibilityPolicy.minimumContrastRatio} onChange={(event) => setDraft((current) => current === undefined ? current : { ...current, accessibilityPolicy: { ...current.accessibilityPolicy, minimumContrastRatio: Number(event.target.value) } })} /></label><label><span>Minimum target</span><input readOnly={readOnly} name="minimum-target-size" autoComplete="off" type="number" min="1" step="1" value={draft.accessibilityPolicy.minimumTargetSizePx} onChange={(event) => setDraft((current) => current === undefined ? current : { ...current, accessibilityPolicy: { ...current.accessibilityPolicy, minimumTargetSizePx: Number(event.target.value) } })} /></label>{([
        ["requireKeyboardNavigation", "Keyboard navigation"],
        ["respectReducedMotion", "Reduced motion"],
        ["requireAltText", "Alt text"],
      ] as const).map(([field, label]) => <label className="memory-check" key={field}><input disabled={readOnly} name={`accessibility-${field}`} type="checkbox" checked={draft.accessibilityPolicy[field]} onChange={(event) => setDraft((current) => current === undefined ? current : { ...current, accessibilityPolicy: { ...current.accessibilityPolicy, [field]: event.target.checked } })} /><span>{label}</span></label>)}</fieldset>
      <label><span>Forbidden patterns</span><small>One hard constraint per line</small><textarea readOnly={readOnly} name="forbidden-patterns" autoComplete="off" rows={3} value={raw.forbiddenPatterns} onChange={(event) => updateListRaw("forbiddenPatterns", event.target.value)} onBlur={() => commitListField("forbiddenPatterns")} /></label>
      <footer>
        <span>{revision.conflict ? "Revision changed" : dirty ? "Unsaved changes" : status === "saved" ? "Saved" : "Up to date"}</span>
        {dirty ? <button type="button" disabled={status === "saving" || status === "loading"} onClick={() => {
          if (window.confirm("Discard unsaved Project Memory edits and show the latest loaded revision?")) resetDraft();
        }}>Reset edits</button> : <button type="button" onClick={onReload} disabled={status === "saving" || status === "loading"}>Reload</button>}
        <button type="submit" disabled={!canSave}>{status === "saving" ? <LoaderCircle size={13} /> : <Save size={13} />}{status === "saving" ? "Saving" : "Save revision"}</button>
      </footer>
    </form>}
  </aside>;
}

function CanvasOrganizerDrawer({ state, pending, message, dispatch, onClose, onOrganize, onNavigate }: {
  state: WorkspaceState;
  pending: boolean;
  message?: string;
  dispatch: Dispatch<WorkspaceAction>;
  onClose(): void;
  onOrganize(request: CanvasOrganizationRequest): void;
  onNavigate(nodeId: string): void;
}) {
  const [query, setQuery] = useState("");
  const index = useMemo(() => buildCanvasSearchIndex(state.prototypes, state.frames), [state.frames, state.prototypes]);
  const matches = useMemo(() => searchCanvas(index, query), [index, query]);
  const bookmarks = useMemo(() => index.filter((entry) => entry.bookmarked && (entry.kind === "frame" || entry.kind === "surface")), [index]);
  const boardElementIdSet = useMemo(() => {
    const ids = new Set<string>();
    for (let i = 0; i < state.prototypes.length; i += 1) {
      const elementId = state.prototypes[i]!.boardElementId;
      if (elementId !== undefined) ids.add(elementId);
    }
    return ids;
  }, [state.prototypes]);
  const selected = currentPrototype(state);
  const base = (scope: string) => state.boardRevision === undefined ? undefined : {
    idempotencyKey: nextClientId(`canvas-${scope}`),
    expectedBoardRevision: state.boardRevision,
    clientTimestamp: new Date().toISOString(),
  };
  const updateFrame = (frame: CanvasFrame, fields: { name?: string; collapsed?: boolean; bookmarked?: boolean }) => {
    const common = base("frame");
    if (common !== undefined && !pending) onOrganize({ ...common, action: "update_frame", frameId: frame.id, fields });
  };
  const jump = (entry: CanvasSearchResult) => {
    const containingFrame = entry.frameId === undefined ? undefined : state.frames.find((frame) => frame.id === entry.frameId);
    if (containingFrame?.collapsed === true) updateFrame(containingFrame, { collapsed: false });
    if (entry.prototypeId !== undefined) {
      if (entry.pageId !== undefined) dispatch({ type: "setActivePage", prototypeId: entry.prototypeId, pageId: entry.pageId });
      if (entry.objectId !== undefined) dispatch({ type: "selectNode", prototypeId: entry.prototypeId, ...(entry.pageId === undefined ? {} : { pageId: entry.pageId }), nodeId: entry.objectId, additive: false });
      else dispatch({ type: "selectPrototype", prototypeId: entry.prototypeId });
      onNavigate(entry.prototypeId);
    } else if (entry.frameId !== undefined) onNavigate(entry.frameId);
  };
  const createFrame = () => {
    if (selected?.boardElementId === undefined || selected.frameId !== undefined) return;
    const common = base("create-frame");
    if (common === undefined) return;
    const size = prototypeSize(selected);
    onOrganize({ ...common, action: "create_frame", name: `${selected.title} frame`, frame: { x: selected.x - 40, y: selected.y - 72, width: size.width + 80, height: size.height + 112 }, children: [{ elementId: selected.boardElementId, x: 40, y: 72 }] });
  };
  const setBookmark = () => {
    if (selected?.boardElementId === undefined) return;
    const common = base("bookmark");
    if (common !== undefined) onOrganize({ ...common, action: "set_bookmark", elementId: selected.boardElementId, bookmarked: selected.bookmarked !== true });
  };
  const moveSelected = (frameId: string | undefined) => {
    if (selected?.boardElementId === undefined || frameId === selected.frameId) return;
    const common = base("move-element");
    if (common === undefined) return;
    if (frameId === undefined) {
      const currentFrame = selected.frameId === undefined ? undefined : state.frames.find((frame) => frame.id === selected.frameId);
      onOrganize({ ...common, action: "move_element", elementId: selected.boardElementId, x: selected.x + (currentFrame?.x ?? 0), y: selected.y + (currentFrame?.y ?? 0) });
      return;
    }
    const frame = state.frames.find((candidate) => candidate.id === frameId);
    if (frame === undefined) return;
    const nextY = state.prototypes.filter((prototype) => prototype.frameId === frameId).reduce((bottom, prototype) => Math.max(bottom, prototype.y + prototypeSize(prototype).height + 32), 72);
    const size = prototypeSize(selected);
    onOrganize({ ...common, action: "move_element", elementId: selected.boardElementId, frameId, x: 40, y: nextY, frameWidth: Math.max(frame.width, size.width + 80), frameHeight: Math.max(frame.height, nextY + size.height + 40) });
  };
  const deleteFrame = (frame: CanvasFrame) => {
    const children = frame.childElementIds.map((elementId) => {
      const prototype = state.prototypes.find((candidate) => candidate.boardElementId === elementId);
      return prototype === undefined ? undefined : { elementId, x: frame.x + prototype.x, y: frame.y + prototype.y };
    });
    if (children.some((child) => child === undefined)) return;
    const common = base("delete-frame");
    if (common !== undefined) onOrganize({ ...common, action: "delete_frame", frameId: frame.id, children: children as Array<{ elementId: string; x: number; y: number }> });
  };
  const visibleResults = query.trim().length === 0 ? bookmarks : matches;
  return <aside className="canvas-organizer" role="dialog" aria-modal="false" aria-label="Search and organize Canvas">
    <header><div><small>Large Canvas navigation</small><strong>Search & organize</strong></div><button type="button" onClick={onClose} aria-label="Close Canvas organizer"><X size={16} /></button></header>
    <label className="canvas-search"><Search size={15} /><input autoFocus={desktopAutoFocus()} name="canvas-search" autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search labels and artifact content…" /></label>
    <section className="canvas-search-results"><header><strong>{query.trim().length === 0 ? "Bookmarks" : "Results"}</strong><span>{visibleResults.length}</span></header>{visibleResults.length === 0 ? <p>{query.trim().length === 0 ? "Bookmark a Frame or surface for quick return." : "No matching Canvas content."}</p> : visibleResults.map((entry) => <button type="button" key={entry.id} onClick={() => jump(entry)}><span className={`result-kind ${entry.kind}`}>{entry.kind}</span><div><strong>{entry.title}</strong><small>{entry.detail}</small></div><LocateFixed size={14} /></button>)}</section>
    <section className="canvas-organizer-selection"><header><strong>Selected surface</strong></header>{selected === undefined ? <p>Select a surface to frame, bookmark, or move it.</p> : <>
      <div><strong>{selected.title}</strong><small>{selected.frameId === undefined ? "Canvas root" : state.frames.find((frame) => frame.id === selected.frameId)?.name ?? "Frame"}</small></div>
      <div className="organizer-actions"><button type="button" disabled={pending || selected.boardElementId === undefined || selected.frameId !== undefined} onClick={createFrame}><FolderPlus size={14} />Frame selected</button><button type="button" disabled={pending || selected.boardElementId === undefined} onClick={setBookmark}><Bookmark size={14} fill={selected.bookmarked ? "currentColor" : "none"} />{selected.bookmarked ? "Unbookmark" : "Bookmark"}</button></div>
      <label>Move to<select name="organizer-target-frame" disabled={pending || selected.boardElementId === undefined} value={selected.frameId ?? ""} onChange={(event) => moveSelected(event.target.value === "" ? undefined : event.target.value)}><option value="">Canvas root</option>{state.frames.map((frame) => <option key={frame.id} value={frame.id}>{frame.name}</option>)}</select></label>
    </>}
    </section>
    <section className="canvas-frame-list"><header><strong>Frames</strong><span>{state.frames.length}</span></header>{state.frames.length === 0 ? <p>Create a Frame from the selected surface.</p> : state.frames.map((frame) => {
      const canDelete = frame.childElementIds.every((elementId) => boardElementIdSet.has(elementId));
      return <article key={frame.id}><div><input name={`frame-name-${frame.id}`} autoComplete="off" defaultValue={frame.name} aria-label={`Name ${frame.name}`} onBlur={(event) => { const name = event.currentTarget.value.trim(); if (name !== "" && name !== frame.name) updateFrame(frame, { name }); }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /><small>{countLabel(frame.childElementIds.length, "surface")}</small></div><div><button type="button" disabled={pending} onClick={() => onNavigate(frame.id)} aria-label={`Jump to ${frame.name}`}><LocateFixed size={13} /></button><button type="button" disabled={pending} onClick={() => updateFrame(frame, { collapsed: !frame.collapsed })}>{frame.collapsed ? "Expand" : "Collapse"}</button><button type="button" disabled={pending} className={frame.bookmarked ? "active" : ""} onClick={() => updateFrame(frame, { bookmarked: !frame.bookmarked })} aria-label={`${frame.bookmarked ? "Remove bookmark from" : "Bookmark"} ${frame.name}`}><Bookmark size={13} fill={frame.bookmarked ? "currentColor" : "none"} /></button><button type="button" disabled={pending || !canDelete} onClick={() => deleteFrame(frame)} aria-label={`Delete ${frame.name}`}><Trash2 size={13} /></button></div></article>;
    })}</section>
    <footer><span>{pending ? <><LoaderCircle className="spin" size={13} />Saving organization…</> : "Frames and bookmarks persist with the Board."}</span>{message === undefined ? null : <p role="alert">{message}</p>}</footer>
  </aside>;
}

function historyMetrics(prototype: Prototype): { surfaces: number; surfaceUnit: string; objects: number; unit: string } {
  if (isHtmlPrototype(prototype)) return { surfaces: 1, surfaceUnit: "surface", objects: prototype.html.files.length, unit: "source file" };
  if (prototype.kind === "mobile" || prototype.kind === "web") {
    return {
      surfaces: prototype.pages.length,
      surfaceUnit: "surface",
      unit: "object",
      objects: prototype.pages.reduce((total, page) => total + page.nodes.length, 0),
    };
  }
  if (prototype.kind === "poster") {
    return {
      surfaces: prototype.document.content.scene.pageOrder.length,
      surfaceUnit: "page",
      objects: Object.keys(prototype.document.content.scene.elements).length,
      unit: "layer",
    };
  }
  if (prototype.kind === "scene") {
    return {
      surfaces: Math.max(1, Object.keys(prototype.document.content.scene.views).length),
      surfaceUnit: "view",
      objects: Object.keys(prototype.document.content.scene.nodes).length,
      unit: "object",
    };
  }
  return { surfaces: 1, surfaceUnit: "surface", objects: prototype.kind === "diagram" || prototype.kind === "blank" ? prototype.nodes.length : 1, unit: "object" };
}

export function ArtifactHistoryDrawer({ projectId, actorId, history, status, message, selectedRevisionId, restoreRevisionId, restoreStatus, restoreMessage, readOnly = false, onSelect, onPreview, onRequestRestore, onCancelRestore, onConfirmRestore, onReload, onClose }: {
  projectId: string;
  actorId?: string;
  history?: ArtifactHistory;
  status: "loading" | "ready" | "error";
  message?: string;
  selectedRevisionId?: string;
  restoreRevisionId?: string;
  restoreStatus: "idle" | "restoring" | "error";
  restoreMessage?: string;
  readOnly?: boolean;
  onSelect(revisionId: string): void;
  onPreview(revision: ArtifactHistoryRevision): void;
  onRequestRestore(revision: ArtifactHistoryRevision): void;
  onCancelRestore(): void;
  onConfirmRestore(revision: ArtifactHistoryRevision): void;
  onReload(): void;
  onClose(): void;
}) {
  const { revisions, revisionById } = useMemo(() => {
    if (history === undefined) return { revisions: [] as ArtifactHistoryRevision[], revisionById: new Map<string, ArtifactHistoryRevision>() };
    const map = new Map<string, ArtifactHistoryRevision>();
    for (let i = 0; i < history.revisions.length; i += 1) {
      const rev = history.revisions[i]!;
      map.set(rev.revisionId, rev);
    }
    return { revisions: [...history.revisions].reverse(), revisionById: map };
  }, [history]);
  const selected = (selectedRevisionId === undefined ? undefined : revisionById.get(selectedRevisionId)) ?? revisions[0];
  const current = history === undefined ? undefined : revisionById.get(history.currentRevisionId);
  const restoredFrom = selected?.restoredFromRevisionId === undefined ? undefined : revisionById.get(selected.restoredFromRevisionId);
  const selectedMetrics = useMemo(() => selected === undefined ? undefined : historyMetrics(selected.prototype), [selected]);
  const currentMetrics = useMemo(() => current === undefined ? undefined : historyMetrics(current.prototype), [current]);
  const restorePending = selected !== undefined
    && selected.revisionId === restoreRevisionId
    && selected.revisionId !== history?.currentRevisionId;
  const nextRevisionNumber = (current?.revisionNumber ?? 0) + 1;
  const revisionBase = selected === undefined
    ? undefined
    : `/api/projects/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(history!.artifactId)}/revisions/${encodeURIComponent(selected.revisionId)}`;
  const downloads = revisionBase === undefined ? [] : isHtmlPrototype(selected?.prototype)
    ? [["HTML", `${revisionBase}/export.html`], ["Source ZIP", `${revisionBase}/export.zip`], ["PDF", `${revisionBase}/export.pdf`], ["PNG", `${revisionBase}/export.png`]] as const
    : selected?.prototype.kind === "mobile" || selected?.prototype.kind === "web"
    ? [
        ["HTML", `${revisionBase}/export.html`],
        ["React ZIP", `${revisionBase}/export.zip`],
        ["PowerPoint", `${revisionBase}/export.pptx`],
        ["Word", `${revisionBase}/export.docx`],
        ["Excel", `${revisionBase}/export.xlsx`],
        ["PDF", `${revisionBase}/export.pdf`],
        ["PNG", `${revisionBase}/export.png`],
      ] as const
    : selected?.prototype.kind === "diagram"
      ? [["SVG", `${revisionBase}/export.svg`], ["PNG", `${revisionBase}/export.png`]] as const
      : [];
  return <aside className="artifact-history-drawer" role="dialog" aria-modal="false" aria-label="Artifact version history">
    <header><div><span><History size={16} /></span><div><strong>Version history</strong><small>{history === undefined ? "Immutable artifact revisions" : `${countLabel(history.revisions.length, "revision")} · ${history.kind}`}</small></div></div><button type="button" onClick={onClose} aria-label="Close version history"><X size={16} /></button></header>
    {status === "loading" ? <div className="history-loading"><LoaderCircle size={18} /><p>Loading immutable revisions…</p></div> : status === "error" ? <div className="history-loading"><p>{message ?? "Version history could not be loaded."}</p><button type="button" onClick={onReload}>Try again</button></div> : <>
      <section className="artifact-revision-list"><header><strong>Revisions</strong><span>{revisions.length}</span></header>{revisions.map((revision) => <button type="button" key={revision.revisionId} className={revision.revisionId === selected?.revisionId ? "selected" : ""} aria-pressed={revision.revisionId === selected?.revisionId} onClick={() => onSelect(revision.revisionId)}><span>v{revision.revisionNumber}</span><div><strong>{revision.prototype.title}</strong><small>{revision.createdBy} · {UI_DATE_TIME_FORMATTER.format(new Date(revision.createdAt))}</small></div><em className={revision.status}>{revision.revisionId === history?.currentRevisionId ? "current" : revision.status}</em></button>)}</section>
      {selected === undefined || selectedMetrics === undefined ? <div className="history-loading"><p>No revision is available.</p></div> : <section className="artifact-revision-detail"><header><div><small>Selected revision</small><strong>Version {selected.revisionNumber}</strong></div><div className="history-actions"><button type="button" onClick={() => onPreview(selected)}><Play size={13} />Preview</button><button type="button" disabled={readOnly || selected.revisionId === history?.currentRevisionId || restoreStatus === "restoring"} onClick={() => onRequestRestore(selected)}><RotateCcw size={13} />{selected.revisionId === history?.currentRevisionId ? "Current" : "Restore"}</button></div></header>{actorId !== undefined && (selected.prototype.kind === "mobile" || selected.prototype.kind === "web" || selected.prototype.kind === "diagram") ? <AppUserReviewPanel projectId={projectId} actorId={actorId} artifactId={history!.artifactId} revision={selected} readOnly={readOnly} disabled={restoreStatus === "restoring"} /> : null}<dl><div><dt>Status</dt><dd>{selected.revisionId === history?.currentRevisionId ? "Current head" : selected.status}</dd></div><div><dt>Created</dt><dd>{UI_DATE_TIME_FORMATTER.format(new Date(selected.createdAt))}</dd></div><div><dt>Author</dt><dd>{selected.createdBy}</dd></div><div><dt>Content</dt><dd>{countLabel(selectedMetrics.surfaces, selectedMetrics.surfaceUnit)} · {countLabel(selectedMetrics.objects, selectedMetrics.unit)}</dd></div><div><dt>Revision ID</dt><dd>{selected.revisionId}</dd></div><div><dt>Hash</dt><dd>{selected.contentHash}</dd></div>{selected.restoredFromRevisionId === undefined ? null : <div><dt>Restored from</dt><dd title={selected.restoredFromRevisionId}>{restoredFrom === undefined ? "Historical revision" : `v${restoredFrom.revisionNumber}`} · {selected.restoredFromRevisionId}</dd></div>}</dl>{selected.revisionId === history?.currentRevisionId || currentMetrics === undefined ? <p className="history-comparison">This is the current resource head. Canvas placements can pin other revisions.</p> : <p className="history-comparison">Compared with current v{current?.revisionNumber}: {selectedMetrics.surfaces} → {countLabel(currentMetrics.surfaces, currentMetrics.surfaceUnit)} and {selectedMetrics.objects} → {countLabel(currentMetrics.objects, currentMetrics.unit)}.</p>}{restorePending ? <section className="history-restore-confirm" role="alertdialog" aria-label={`Restore version ${selected.revisionNumber}`}><strong>Restore v{selected.revisionNumber} as new v{nextRevisionNumber}?</strong><p>This creates v{nextRevisionNumber} from v{selected.revisionNumber}. All later versions, including current v{current?.revisionNumber}, remain in history.</p>{restoreMessage === undefined ? null : <span role="alert">{restoreMessage}</span>}<div><button type="button" disabled={restoreStatus === "restoring"} onClick={onCancelRestore}>Cancel</button><button type="button" disabled={readOnly || restoreStatus === "restoring"} onClick={() => onConfirmRestore(selected)}>{restoreStatus === "restoring" ? <LoaderCircle size={13} /> : <RotateCcw size={13} />}Restore as v{nextRevisionNumber}</button></div></section> : null}<div className="history-downloads"><a href={revisionBase} target="_blank" rel="noopener noreferrer"><ArrowUpRight size={12} />Revision JSON</a>{downloads.map(([label, href]) => selected.prototype.kind === "diagram" && (label === "SVG" || label === "PNG") ? <DiagramRevisionDownload key={label} url={href} format={label === "SVG" ? "svg" : "png"}><Download size={12} />{label}</DiagramRevisionDownload> : <a key={label} href={href} download><Download size={12} />{label}</a>)}</div><GeneratedSourceFiles files={isHtmlPrototype(selected.prototype) ? [...selected.prototype.html.files, ...(selected.prototype.sourceFiles ?? [])] : selected.prototype.sourceFiles} title={`Version ${selected.revisionNumber}`} /></section>}
    </>}
    <footer><span>Append-only · older revisions are never overwritten</span>{message === undefined ? null : <p>{message}</p>}</footer>
  </aside>;
}

export function PreviewModal({ prototype, nativePort, onClose, onSelectPage, onEditPage }: { prototype: Prototype; nativePort?: NativeArtifactPort; onClose(): void; onSelectPage?(path: string): void; onEditPage?(path: string): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const htmlApp = isHtmlPrototype(prototype);
  const uiApp = prototype.kind === "mobile" || prototype.kind === "web";
  const mobileApp = prototype.kind === "mobile";
  const responsiveUi = uiApp && !htmlApp && prototype.experience?.layout === "responsive";
  const supportsViewportSwitch = htmlApp || responsiveUi;
  const staticPreview = prototype.kind === "diagram" || prototype.kind === "blank" || prototype.kind === "poster";
  const [deviceId, setDeviceId] = useState(mobileApp ? prototype.deviceFrame : undefined);
  const device = getDeviceFrame(deviceId);
  const [previewWidth, setPreviewWidth] = useState<number | "fit">(htmlApp && prototype.kind === "mobile" ? prototype.defaultViewport?.width ?? 390 : "fit");
  const [pagePath, setPagePath] = useState(htmlApp ? htmlDesignPagePath(prototype.html, prototype.activePageId) : uiApp ? prototype.activePageId : undefined);
  const [reportedScreen, setReportedScreen] = useState<{ key: string; pageId: string }>();
  const [asyncPreview, setAsyncPreview] = useState<{ key: string; srcDoc?: string; error?: string }>();
  type PreviewResult = { document?: ReturnType<typeof htmlDesignPreviewDocument>; srcDoc?: string; error?: string };
  const syncResult = useMemo<PreviewResult | undefined>(() => {
    try {
      if (isNativePrototype(prototype)) return nativePort === undefined ? { error: "Native preview is unavailable in this session." } : {};
      if (prototype.kind === "unsupported") return { error: "This document requires a newer editor. Its complete original payload is preserved." };
      if (htmlApp) {
        const document = prototypeDocumentForContext(prototype);
        if (document.kind !== "html") throw new Error("Expected an HTML App.");
        return { document: htmlDesignPreviewDocument(document, pagePath) };
      }
      return undefined;
    }
    catch (error) { return { error: error instanceof Error ? error.message : "This prototype cannot be previewed." }; }
  }, [prototype, nativePort, htmlApp, pagePath]);
  const asyncPreviewKey = syncResult !== undefined ? undefined : `${prototype.id}:${prototype.version}:${device?.id ?? "none"}:${pagePath ?? ""}`;
  useEffect(() => {
    if (asyncPreviewKey === undefined) return;
    let active = true;
    void (async () => {
      try {
        const { prototypePreviewHtml } = await import("./preview-html");
        const srcDoc = prototypePreviewHtml(prototype, mobileApp ? { embedded: device !== undefined, initialPageId: pagePath } : undefined);
        if (active) setAsyncPreview({ key: asyncPreviewKey, srcDoc });
      } catch (error) {
        if (active) setAsyncPreview({ key: asyncPreviewKey, error: error instanceof Error ? error.message : "This prototype cannot be previewed." });
      }
    })();
    return () => { active = false; };
  }, [asyncPreviewKey, device, mobileApp, pagePath, prototype]);
  const result: PreviewResult = syncResult ?? (asyncPreview !== undefined && asyncPreview.key === asyncPreviewKey ? { srcDoc: asyncPreview.srcDoc, error: asyncPreview.error } : {});
  useEffect(() => {
    const previousFocus = document.activeElement;
    const current = dialog.current;
    if (current !== null && !current.open && typeof current.showModal === "function") current.showModal();
    return () => { if (current?.open && typeof current.close === "function") current.close(); if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus(); };
  }, []);
  useEffect(() => {
    const receivePreviewMessage = (event: MessageEvent) => {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source) return;
      if (event.data?.type === "canvas-ui-preview-close") onClose();
      if (event.data?.type === "canvas-ui-preview-screen" && asyncPreviewKey !== undefined && prototype.kind === "mobile"
        && prototype.pages.some(page => page.id === event.data.pageId)) {
        setReportedScreen({ key: asyncPreviewKey, pageId: event.data.pageId });
      }
    };
    window.addEventListener("message", receivePreviewMessage);
    return () => window.removeEventListener("message", receivePreviewMessage);
  }, [asyncPreviewKey, onClose, prototype]);
  const previewSize = device === undefined ? { width: previewWidth === "fit" ? "100%" : previewWidth, height: "100%", ...(responsiveUi && previewWidth !== "fit" ? { flex: "none", marginInline: "auto" } : {}) } : { width: device.width, height: device.height };
  const previewLoading = asyncPreviewKey !== undefined && result.srcDoc === undefined && result.error === undefined;
  const previewFrame = result.document === undefined ? <iframe ref={frame} title={`${prototype.title} preview`} sandbox="allow-scripts" referrerPolicy="no-referrer" style={previewSize} srcDoc={result.srcDoc} />
    : <HtmlAppFrame document={result.document} title={`${prototype.title} preview`} style={previewSize} onEscape={onClose} />;
  const screenId = reportedScreen?.key === asyncPreviewKey ? reportedScreen?.pageId : undefined;
  const selectDevice = (id: string | undefined) => {
    if (id !== deviceId && screenId !== undefined) setPagePath(screenId);
    setDeviceId(id);
  };
  const selectWidth = (width: number | "fit") => { selectDevice(undefined); setPreviewWidth(width); };
  return <dialog ref={dialog} className="preview-dialog" aria-label={`${prototype.title} preview`} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className={`preview-modal${supportsViewportSwitch ? " html-app-preview" : ""}`}>
      <header>
        <div className="preview-header-lead">
          <div className="preview-window-controls" aria-hidden="true"><i /><i /><i /></div>
          <div className="preview-title"><span>{staticPreview ? "Preview" : htmlApp && prototype.html.purpose === "design" ? "Design preview" : "Interactive preview"}</span><strong>{prototype.title}</strong></div>
        </div>
        <div className="preview-header-controls">
          {htmlApp && prototype.html.purpose === "design" ? <><HtmlDesignPagePicker html={prototype.html} selected={pagePath} onChange={(path) => { setPagePath(path); onSelectPage?.(path); }} />{onEditPage === undefined ? null : <button className="html-design-edit-page" type="button" onClick={() => onEditPage(htmlDesignPagePath(prototype.html, pagePath))}>Edit page</button>}</> : null}
          {uiApp && !htmlApp && device !== undefined ? <label className="html-design-page-picker">Screen
            <select aria-label="Preview screen" disabled={screenId === undefined} value={screenId ?? pagePath}
              onChange={(event) => frame.current?.contentWindow?.postMessage({ type: "canvas-ui-preview-select", pageId: event.target.value }, "*")}>
              {prototype.pages.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}
            </select>
          </label> : null}
          {mobileApp ? <DeviceFramePicker compact label="Preview device" value={deviceId} onChange={selectDevice} /> : null}
          {supportsViewportSwitch ? <div className="html-preview-viewport" aria-label="Preview viewport"><button type="button" aria-pressed={device === undefined && previewWidth === "fit"} onClick={() => selectWidth("fit")}>Fit</button><button type="button" aria-pressed={device === undefined && previewWidth === 1440} onClick={() => selectWidth(1440)}>Desktop</button><button type="button" aria-pressed={device === undefined && previewWidth === 390} onClick={() => selectWidth(390)}>Mobile</button></div> : null}
          <button type="button" className="preview-close" onClick={onClose} aria-label="Close preview"><X size={16} /></button>
        </div>
      </header>
      {isNativePrototype(prototype) && nativePort !== undefined ? <NativeArtifactPreview prototype={prototype} port={nativePort} /> : result.error !== undefined ? <p className="preview-error" role="alert">{result.error}</p> : previewLoading ? <div className="preview-loading" role="status"><LoaderCircle className="spin" size={20} /><span>Loading preview…</span></div> : device !== undefined ? <DevicePreviewStage deviceFrame={device.id} viewport={{ width: device.width, height: device.height }}>{previewFrame}</DevicePreviewStage> : supportsViewportSwitch ? <div className="html-preview-stage">{previewFrame}</div> : previewFrame}
    </div>
  </dialog>;
}

export function ProjectMembersDrawer({
  projectId,
  currentActorId,
  onClose,
}: {
  projectId: string;
  currentActorId: string;
  onClose(): void;
}) {
  const [members, setMembers] = useState<WorkspaceMember[]>();
  const [requests, setRequests] = useState<WorkspaceAccessRequest[]>();
  const [memberRoles, setMemberRoles] = useState<Record<string, WorkspaceRole>>({});
  const [requestRoles, setRequestRoles] = useState<Record<string, WorkspaceRole>>({});
  const [apiTokens, setApiTokens] = useState<ProjectApiToken[]>();
  const [tokenName, setTokenName] = useState("");
  const [tokenScope, setTokenScope] = useState<ProjectApiTokenScope>("read");
  const [tokenLifetimeDays, setTokenLifetimeDays] = useState(30);
  const [issuedSecret, setIssuedSecret] = useState<string>();
  const [secretCopied, setSecretCopied] = useState(false);
  const [revokeTokenId, setRevokeTokenId] = useState<string>();
  const [busyKey, setBusyKey] = useState<string | undefined>("refresh");
  const [removeActorId, setRemoveActorId] = useState<string>();
  const [message, setMessage] = useState<string>();

  const [loadError, setLoadError] = useState<string>();
  const [reload, setReload] = useState(0);
  const refresh = () => {
    setBusyKey("refresh");
    setMessage(undefined);
    setLoadError(undefined);
    setReload((value) => value + 1);
  };

  useEffect(() => {
    let active = true;
    void Promise.all([
      loadWorkspaceMembers(projectId),
      loadWorkspaceAccessRequests(projectId),
      loadProjectApiTokens(projectId),
    ]).then(([nextMembers, nextRequests, nextApiTokens]) => {
      if (!active) return;
      setMembers(nextMembers);
      setRequests(nextRequests);
      setApiTokens(nextApiTokens);
      setMemberRoles(Object.fromEntries(nextMembers.map((member) => [member.actorId, member.role])));
      setRequestRoles(Object.fromEntries(nextRequests.map((request) => [request.requestId, request.requestedRole])));
      setRemoveActorId(undefined);
    }, (error: unknown) => {
      if (active) setLoadError(error instanceof Error ? error.message : "Members could not be loaded.");
    }).finally(() => { if (active) setBusyKey(undefined); });
    return () => { active = false; };
  }, [projectId, reload]);

  const run = (key: string, action: () => Promise<void>, actorId?: string) => {
    if (busyKey !== undefined) return;
    setBusyKey(key);
    setMessage(undefined);
    void action().then(() => {
      if (actorId === currentActorId) {
        window.location.reload();
        return;
      }
      refresh();
    }).catch((error: unknown) => {
      setMessage(error instanceof Error ? error.message : "Membership could not be updated.");
      setBusyKey(undefined);
    });
  };

  const placeholder = (label: string) => loadError === undefined
    ? <div className="members-loading"><LoaderCircle size={17} /><span>Loading {label}…</span></div>
    : <p className="members-empty">Could not load {label}.</p>;
  const pending = requests?.filter((request) => request.status === "pending") ?? [];
  const resolved = requests?.filter((request) => request.status !== "pending").slice(0, 5) ?? [];
  const memberSummary = members === undefined
    ? (loadError === undefined ? "Loading workspace roles" : "Workspace roles unavailable")
    : `${members.length} member${members.length === 1 ? "" : "s"} · ${pending.length} pending`;
  return <aside className="project-members-drawer" role="dialog" aria-modal="true" aria-label="Project members">
    <header><div><span><UserRound size={16} /></span><div><strong>Members & access</strong><small>{memberSummary}</small></div></div><button type="button" onClick={onClose} aria-label="Close members"><X size={16} /></button></header>
    <div className="project-members-content">
      <section className="access-request-list"><header><div><strong>Access requests</strong><small>Only Owners can approve or decline</small></div><button type="button" disabled={busyKey !== undefined} onClick={refresh} aria-label="Refresh members"><RotateCcw size={13} /></button></header>
        {requests === undefined ? placeholder("requests") : pending.length === 0 ? <p className="members-empty">No pending requests.</p> : pending.map((request) => <article key={request.requestId} className="access-request-row"><span>{request.displayName.slice(0, 1)}</span><div><strong>{request.displayName}</strong><small>{request.email}</small><em>Requested {request.requestedRole} · {UI_DATE_TIME_FORMATTER.format(new Date(request.createdAt))}</em></div><select name={`access-request-role-${request.requestId}`} aria-label={`Role for ${request.displayName}`} value={requestRoles[request.requestId] ?? request.requestedRole} disabled={busyKey !== undefined} onChange={(event) => setRequestRoles((current) => ({ ...current, [request.requestId]: event.target.value as WorkspaceRole }))}>{["owner", "editor", "commenter", "viewer"].map((role) => <option key={role} value={role}>{role}</option>)}</select><div className="request-actions"><button type="button" disabled={busyKey !== undefined} onClick={() => run(`approve:${request.requestId}`, async () => { await resolveWorkspaceAccessRequest(projectId, request.requestId, { decision: "approve", role: requestRoles[request.requestId] ?? request.requestedRole, idempotencyKey: nextClientId("approve-access") }); })}>{busyKey === `approve:${request.requestId}` ? <LoaderCircle size={12} /> : <Check size={12} />}Approve</button><button type="button" disabled={busyKey !== undefined} onClick={() => run(`deny:${request.requestId}`, async () => { await resolveWorkspaceAccessRequest(projectId, request.requestId, { decision: "deny", idempotencyKey: nextClientId("deny-access") }); })}><X size={12} />Decline</button></div></article>)}
      </section>
      <section className="member-list"><header><div><strong>Workspace members</strong><small>Role changes apply immediately</small></div></header>
        {members === undefined ? placeholder("members") : members.map((member) => {
          const selectedRole = memberRoles[member.actorId] ?? member.role;
          const removing = removeActorId === member.actorId;
          return <article key={member.actorId} className="member-row"><span>{member.displayName.slice(0, 1)}</span><div><strong>{member.displayName}{member.actorId === currentActorId ? " · you" : ""}</strong><small>{member.email}</small><em>Joined {UI_DATE_FORMATTER.format(new Date(member.createdAt))}</em></div><div className="member-role-control"><select name={`member-role-${member.actorId}`} aria-label={`Role for ${member.displayName}`} value={selectedRole} disabled={busyKey !== undefined} onChange={(event) => setMemberRoles((current) => ({ ...current, [member.actorId]: event.target.value as WorkspaceRole }))}>{["owner", "editor", "commenter", "viewer"].map((role) => <option key={role} value={role}>{role}</option>)}</select><button type="button" disabled={busyKey !== undefined || selectedRole === member.role} onClick={() => run(`role:${member.actorId}`, () => changeWorkspaceMemberRole(projectId, member.actorId, member.role, selectedRole, nextClientId("member-role")), member.actorId)}>{busyKey === `role:${member.actorId}` ? <LoaderCircle size={12} /> : <Check size={12} />}Save</button></div>{removing ? <div className="member-remove-confirm"><span>Remove access?</span><button type="button" disabled={busyKey !== undefined} onClick={() => setRemoveActorId(undefined)}>Cancel</button><button type="button" disabled={busyKey !== undefined} onClick={() => run(`remove:${member.actorId}`, () => removeWorkspaceMember(projectId, member.actorId, member.role, nextClientId("remove-member")), member.actorId)}>{busyKey === `remove:${member.actorId}` ? <LoaderCircle size={12} /> : <Trash2 size={12} />}Remove</button></div> : <button type="button" className="member-remove" disabled={busyKey !== undefined} onClick={() => setRemoveActorId(member.actorId)} aria-label={`Remove ${member.displayName}`}><Trash2 size={13} /></button>}</article>;
        })}
      </section>
      <section className="project-api-token-section"><header><div><strong>API access</strong><small>Bearer tokens for the versioned /api/v1 surface</small></div><KeyRound size={14} /></header>
        <form className="api-token-form" onSubmit={(event) => {
          event.preventDefault();
          const name = tokenName.trim();
          if (name.length === 0 || busyKey !== undefined) return;
          run("api-token:create", async () => {
            const created = await createProjectApiToken(projectId, {
              name,
              scope: tokenScope,
              expiresAt: new Date(Date.now() + tokenLifetimeDays * 24 * 60 * 60 * 1_000).toISOString(),
            });
            setIssuedSecret(created.secret);
            setSecretCopied(false);
            setTokenName("");
          });
        }}><input name="api-token-name" autoComplete="off" aria-label="API token name" maxLength={80} value={tokenName} onChange={(event) => setTokenName(event.target.value)} placeholder="Token name, e.g. CI deploy…" /><select name="api-token-scope" aria-label="API token scope" value={tokenScope} onChange={(event) => setTokenScope(event.target.value as ProjectApiTokenScope)}><option value="read">Read</option><option value="write">Read & write</option></select><select name="api-token-lifetime" aria-label="API token lifetime" value={tokenLifetimeDays} onChange={(event) => setTokenLifetimeDays(Number(event.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>365 days</option></select><button type="submit" disabled={busyKey !== undefined || tokenName.trim().length === 0}>{busyKey === "api-token:create" ? <LoaderCircle size={12} /> : <Plus size={12} />}Create token</button></form>
        {issuedSecret === undefined ? null : <div className="api-token-secret" role="status"><div><strong>Copy this token now</strong><small>It is shown once and cannot be recovered.</small></div><input name="issued-api-token" autoComplete="off" aria-label="New API token secret" readOnly value={issuedSecret} /><div><button type="button" onClick={() => { void navigator.clipboard.writeText(issuedSecret).then(() => setSecretCopied(true), () => setMessage("API token could not be copied.")); }}><Copy size={12} />{secretCopied ? "Copied" : "Copy"}</button><button type="button" onClick={() => { setIssuedSecret(undefined); setSecretCopied(false); }}>Done</button></div></div>}
        {apiTokens === undefined ? placeholder("API tokens") : apiTokens.length === 0 ? <p className="members-empty">No API tokens yet.</p> : <div className="api-token-list">{apiTokens.map((token) => <article key={token.tokenId} className="api-token-row"><span><KeyRound size={14} /></span><div><strong>{token.name}</strong><small>{token.scope === "write" ? "Read & write" : "Read only"} · expires {UI_DATE_FORMATTER.format(new Date(token.expiresAt))}</small><em>{token.lastUsedAt === undefined ? "Never used" : `Last used ${UI_DATE_TIME_FORMATTER.format(new Date(token.lastUsedAt))}`}</em></div><b className={token.status}>{token.status}</b>{token.status !== "active" ? null : revokeTokenId === token.tokenId ? <div className="api-token-revoke-confirm"><span>Revoke permanently?</span><button type="button" disabled={busyKey !== undefined} onClick={() => setRevokeTokenId(undefined)}>Cancel</button><button type="button" disabled={busyKey !== undefined} onClick={() => run(`api-token:revoke:${token.tokenId}`, async () => { await revokeProjectApiToken(projectId, token.tokenId); setRevokeTokenId(undefined); })}>{busyKey === `api-token:revoke:${token.tokenId}` ? <LoaderCircle size={12} /> : <Trash2 size={12} />}Revoke</button></div> : <button type="button" className="api-token-revoke" disabled={busyKey !== undefined} onClick={() => setRevokeTokenId(token.tokenId)} aria-label={`Revoke ${token.name}`}><Trash2 size={13} /></button>}</article>)}</div>}
      </section>
      {resolved.length === 0 ? null : <section className="resolved-request-list"><header><strong>Recent decisions</strong></header>{resolved.map((request) => <div key={request.requestId}><span className={request.status}>{request.status}</span><strong>{request.displayName}</strong><small>{request.status === "approved" ? `as ${request.resolvedRole}` : request.requestedRole}</small></div>)}</section>}
    </div>
    <footer>
      <span>Every membership change is durable and idempotent.</span>
      {loadError === undefined ? null : <div className="directory-retry">
        <p role="alert">{loadError}</p>
        <button type="button" disabled={busyKey !== undefined} onClick={refresh} aria-label="Retry loading members">Retry</button>
      </div>}
      {message === undefined ? null : <p role="alert">{message}</p>}
    </footer>
  </aside>;
}

export function CanvasCommentsDrawer({
  threads,
  loadError,
  activeThreadId,
  pendingAnchor,
  canComment,
  busy,
  message,
  prototypes,
  visible = true,
  onDirtyChange,
  onSelect,
  onStartPlacement,
  onCancelPlacement,
  onCreate,
  onReply,
  onChangeStatus,
  onRefresh,
  onClose,
}: {
  threads?: CanvasCommentThread[];
  loadError?: string;
  activeThreadId?: string;
  pendingAnchor?: CanvasCommentAnchor;
  canComment: boolean;
  busy?: string;
  message?: string;
  prototypes: Prototype[];
  visible?: boolean;
  onDirtyChange?(dirty: boolean): void;
  onSelect(threadId: string): void;
  onStartPlacement(): void;
  onCancelPlacement(): void;
  onCreate(body: string, onSaved: () => void): void;
  onReply(thread: CanvasCommentThread, body: string, onSaved: () => void): void;
  onChangeStatus(thread: CanvasCommentThread): void;
  onRefresh(): void;
  onClose(): void;
}) {
  const [draft, setDraft] = useState("");
  const draftVersion = useRef(0);
  const [replies, setReplies] = useState(new Map<string, { body: string }>());
  useWorkspaceDraftGuard(draft.length > 0 || replies.size > 0 || busy === "create" || busy?.startsWith("reply:") === true, onDirtyChange);
  const active = threads?.find((thread) => thread.threadId === activeThreadId);
  const reply = active === undefined ? undefined : replies.get(active.threadId);
  const unavailable = threads === undefined && loadError !== undefined;
  const openCount = threads?.filter((thread) => thread.status === "open").length ?? 0;
  const titleByElementId = useMemo(() => new Map(prototypes.flatMap((prototype) => prototype.boardElementId === undefined ? [] : [[prototype.boardElementId, prototype.title] as const])), [prototypes]);
  const anchorLabel = (anchor: CanvasCommentAnchor, orphaned = false) => {
    if (orphaned) return "Deleted element · history preserved";
    if (anchor.kind === "coordinate") return `Canvas location · ${Math.round(anchor.x)}, ${Math.round(anchor.y)}`;
    return titleByElementId.get(anchor.elementId) ?? "Canvas surface";
  };
  if (!visible) return null;
  const editDraft = (body: string) => {
    draftVersion.current++;
    setDraft(body);
  };
  const cancelDraft = () => {
    editDraft("");
    onCancelPlacement();
  };
  const submitCreate = (event: FormEvent) => {
    event.preventDefault();
    if (!canComment || pendingAnchor === undefined || !draft.trim() || busy !== undefined) return;
    const submitted = draftVersion.current;
    onCreate(draft.trim(), () => {
      if (draftVersion.current === submitted) cancelDraft();
    });
  };
  const editReply = (threadId: string, body: string) => {
    setReplies(current => {
      const next = new Map(current);
      if (body) next.set(threadId, { body });
      else next.delete(threadId);
      return next;
    });
  };
  const canReply = active?.status === "open" && canComment;
  const submitReply = (event: FormEvent) => {
    event.preventDefault();
    if (!canReply || active === undefined || !reply?.body.trim() || busy !== undefined) return;
    onReply(active, reply.body.trim(), () => {
      setReplies(current => {
        // Re-typing even the same text starts a new draft for this thread.
        if (current.get(active.threadId) !== reply) return current;
        const next = new Map(current);
        next.delete(active.threadId);
        return next;
      });
    });
  };
  return <aside className="canvas-comments-drawer" role="dialog" aria-modal="false" aria-label="Canvas comments">
    <header><div><span><MessageSquareText size={16} /></span><div><strong>Comments</strong><small>{unavailable ? "Discussions unavailable" : threads === undefined ? "Loading discussions" : `${openCount} open · ${threads.length} total`}</small></div></div><div><button type="button" onClick={onRefresh} disabled={busy !== undefined} aria-label="Refresh comments"><RotateCcw size={14} /></button><button type="button" onClick={onClose} aria-label="Close comments"><X size={16} /></button></div></header>
    {pendingAnchor === undefined ? <div className="comment-place-callout"><div><strong>{canComment ? "Add feedback in context" : "Review workspace feedback"}</strong><small>{canComment ? "Pin a thread to a surface or any canvas location." : "Your Viewer role can read discussions but cannot write."}</small></div>{canComment ? <button type="button" onClick={onStartPlacement} disabled={busy !== undefined}><Plus size={13} />Place comment</button> : null}</div>
      : <form className="comment-new-thread" onSubmit={submitCreate}><header><div><strong>New comment</strong><small>{anchorLabel(pendingAnchor)}</small></div><button type="button" onClick={cancelDraft} aria-label="Cancel new comment"><X size={14} /></button></header><textarea autoFocus={desktopAutoFocus()} name="new-comment" autoComplete="off" maxLength={4000} value={draft} readOnly={!canComment} onChange={(event) => editDraft(event.target.value)} placeholder="What should collaborators notice or change…" aria-label="New comment" /><footer><span>{draft.length}/4000</span><button type="submit" disabled={!canComment || busy !== undefined || draft.trim().length === 0}>{busy === "create" ? <LoaderCircle size={13} /> : <MessageSquareText size={13} />}Post comment</button></footer></form>}
    <div className="comment-thread-list" aria-label="Comment threads">
      {unavailable ? <div className="comments-empty">
        <button type="button" onClick={onRefresh} disabled={busy !== undefined}><RotateCcw size={14} />Retry loading comments</button>
      </div>
        : threads === undefined ? <div className="comments-loading"><LoaderCircle size={17} /><span>Loading comments…</span></div> : threads.length === 0 ? <div className="comments-empty"><MessageSquareText size={22} /><strong>No comments yet</strong><p>Place feedback directly where it belongs on the canvas.</p></div> : threads.map((thread, index) => <button type="button" key={thread.threadId} className={thread.threadId === activeThreadId ? "active" : ""} onClick={() => onSelect(thread.threadId)} aria-pressed={thread.threadId === activeThreadId}><span>{index + 1}</span><div><strong>{thread.messages.at(-1)?.body ?? "Comment"}</strong><small>{replies.has(thread.threadId) ? "Draft · " : null}{anchorLabel(thread.anchor, thread.orphaned)} · {thread.messages.length} message{thread.messages.length === 1 ? "" : "s"}</small></div><em className={`${thread.status}${thread.orphaned ? " orphaned" : ""}`}>{thread.orphaned ? "orphaned" : thread.status}</em></button>)}
    </div>
    {active === undefined ? null : <section className="comment-thread-detail"><header><div><span>{(threads?.findIndex((thread) => thread.threadId === active.threadId) ?? 0) + 1}</span><div><strong>{anchorLabel(active.anchor, active.orphaned)}</strong><small>Started {UI_DATE_TIME_FORMATTER.format(new Date(active.createdAt))}</small></div></div>{canComment ? <button type="button" disabled={busy !== undefined || active.orphaned} onClick={() => onChangeStatus(active)}>{busy === `status:${active.threadId}` ? <LoaderCircle size={13} /> : active.status === "open" ? <Check size={13} /> : <RotateCcw size={13} />}{active.status === "open" ? "Resolve" : "Reopen"}</button> : null}</header>
      <div className="comment-message-list">{active.messages.map((entry) => <article key={entry.messageId}><span>{entry.author.displayName.slice(0, 1)}</span><div><header><strong>{entry.author.displayName}</strong><time dateTime={entry.createdAt}>{UI_DATE_TIME_FORMATTER.format(new Date(entry.createdAt))}</time></header><p>{entry.body}</p></div></article>)}</div>
      {canReply || reply !== undefined ? <form className="comment-reply" onSubmit={submitReply}>
        <textarea name="comment-reply" autoComplete="off" maxLength={4000} readOnly={!canReply} value={reply?.body ?? ""}
          onChange={event => editReply(active.threadId, event.target.value)} placeholder="Reply to this thread…" aria-label="Reply to comment" />
        {canReply ? <footer>
          <span>{reply?.body.length ?? 0}/4000</span>
          <button type="submit" disabled={busy !== undefined || !reply?.body.trim()}>{busy === `reply:${active.threadId}` ? <LoaderCircle size={13} /> : <ArrowUpRight size={13} />}Reply</button>
        </footer> : <footer>
          <span>Replies are closed. Copy your draft to keep it.</span>
          <button type="button" onClick={() => editReply(active.threadId, "")}>Discard draft</button>
        </footer>}
      </form> : <div className="comment-thread-closed"><Check size={14} /><span>{active.orphaned ? "The anchored element was deleted. This discussion remains as resolved history." : active.status === "resolved" ? "This discussion is resolved." : "Viewer access is read only."}</span></div>}
    </section>}
    {message === undefined && loadError === undefined ? null : <p className="comment-error" role="alert">{message ?? loadError}</p>}
  </aside>;
}

function useNativeEditorDirty(editorKey: string | undefined) {
  const owner = useMemo(() => ({ key: editorKey }), [editorKey]);
  const activeOwner = useRef<object | undefined>(undefined);
  const [draft, setDraft] = useState<{ owner: object; dirty: boolean }>();
  useLayoutEffect(() => {
    activeOwner.current = owner;
    return () => { activeOwner.current = undefined; };
  }, [owner]);
  const onDirtyChange = useCallback((dirty: boolean) => {
    // An old host can finish draft cleanup after another editor has opened.
    // Reopening the same placement also gets a fresh owner after the closed render.
    if (activeOwner.current !== owner) return;
    setDraft(previous => previous?.owner === owner && previous.dirty === dirty ? previous : { owner, dirty });
  }, [owner]);
  return [editorKey !== undefined && draft?.owner === owner && draft.dirty, onDirtyChange] as const;
}

const canvasSaveLabels: Record<WorkspaceState["syncStatus"], string> = {
  saved: "Canvas saved", saving: "Saving canvas…", local: "Canvas unsaved", offline: "Canvas offline", error: "Canvas save failed",
};

function workspaceBadgeLabel(state: Pick<WorkspaceState, "syncStatus" | "boardId" | "busyGenerationIds" | "prototypes">): string | undefined {
  if (state.syncStatus !== "saved") return canvasSaveLabels[state.syncStatus];
  const hasDurablePlacement = state.prototypes.some((prototype) => prototype.artifactRevisionId !== undefined && !prototype.artifactRevisionId.startsWith("development:"));
  if (state.busyGenerationIds.length > 0 && (state.boardId === undefined || !hasDurablePlacement)) return undefined;
  return canvasSaveLabels.saved;
}

export function WorkspaceShell({ submissionRecovery, nativeArtifacts, boardHistory, onBoardHistoryAction, resourceLibrary, resourceMutationPending = false, onResourceAction, generationImageUpload, generationInteractions, onGenerationInteractionResponse, onResumeGeneration, onTakeOverGeneration, state, operator, view, authUser, workspaceAccess, workspaceAccessMessage, onSignOut, onOpenDesktopAccount, onOpenDesktopSettings, projectContext, projectMemoryStatus, projectMemoryMessage, canvasOrganizationPending, canvasOrganizationMessage, workflowApi, dispatch, onViewChange, onHome, onPrompt, onSaveProjectContext, onReloadProjectContext, onOrganizeCanvas, onLoadArtifactHistory, onRestoreArtifactRevision, onGenerateVariants, variantGenerationMessage, onKeep, onRevert, onPreviewCandidate, onApplyCandidate, onRetryAgentTask, onCancelAgentTask, onInspectAgentArtifact }: WorkspaceShellProps) {
  const collaborationAvailable = !isCanvasDesktop();
  const serverFeaturesAvailable = collaborationAvailable;
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [organizerOpen, setOrganizerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [boardHistoryOpen, setBoardHistoryOpen] = useState(false);
  const [boardHistoryPage, setBoardHistoryPage] = useState<BoardHistoryPage>();
  const [boardHistoryMessage, setBoardHistoryMessage] = useState<string>();
  const [boardHistoryReload, setBoardHistoryReload] = useState(0);
  const [boardHistoryLoad, setBoardHistoryLoad] = useState<{ request: object; status: "ready" | "error" }>();
  const [boardHistoryLoadingMore, setBoardHistoryLoadingMore] = useState(false);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [resourceFocusRequest, setResourceFocusRequest] = useState<{ artifactId: string; revisionId: string; key: number }>();
  const [resourceMessage, setResourceMessage] = useState<string>();
  const [membersOpen, setMembersOpen] = useState(false);
  const [shareLinksOpen, setShareLinksOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [promptDirty, setPromptDirty] = useState(false);
  const [designReviewOpen, setDesignReviewOpen] = useState(false);
  const [nativeEditorPrototypeId, setNativeEditorPrototypeId] = useState<string>();
  const nativeEditorOpenRef = useRef(false);
  // Model discovery can finish after an editor opens. The admission callback
  // must read committed editor state instead of the render that started it.
  useLayoutEffect(() => { nativeEditorOpenRef.current = nativeEditorPrototypeId !== undefined; }, [nativeEditorPrototypeId]);
  const [htmlEditorPrototypeId, setHtmlEditorPrototypeId] = useState<string>();
  const [htmlEditorDirty, setHtmlEditorDirty] = useState(false);
  const [workflowDirty, setWorkflowDirty] = useState(false);
  const htmlEditorDirtyRef = useRef(false);
  const [htmlEditorNavigationBlocked, setHtmlEditorNavigationBlocked] = useState(false);
  const updateHtmlEditorDirty = useCallback((dirty: boolean) => { htmlEditorDirtyRef.current = dirty; setHtmlEditorDirty(dirty); if (!dirty) setHtmlEditorNavigationBlocked(false); }, []);
  const [commentPlacementActive, setCommentPlacementActive] = useState(false);
  const [pendingCommentAnchor, setPendingCommentAnchor] = useState<CanvasCommentAnchor>();
  const [commentThreads, setCommentThreads] = useState<CanvasCommentThread[]>();
  const pendingCommentRead = useRef<Map<string, CanvasCommentThread> | undefined>(undefined);
  const [commentLoadError, setCommentLoadError] = useState<string>();
  const [activeCommentId, setActiveCommentId] = useState<string>();
  const commentSelectionVersion = useRef(0);
  const [commentBusy, setCommentBusy] = useState<string>();
  const [commentMessage, setCommentMessage] = useState<string>();
  const [commentDirty, setCommentDirty] = useState(false);
  const [historyResult, setHistoryResult] = useState<
    | { artifactId: string; placementId?: string; status: "ready"; history: ArtifactHistory }
    | { artifactId: string; placementId?: string; status: "error"; message: string }
  >();
  const [selectedHistoryRevisionId, setSelectedHistoryRevisionId] = useState<string>();
  const [historyPreview, setHistoryPreview] = useState<Prototype>();
  const [historyReloadKey, setHistoryReloadKey] = useState(0);
  const [restoreRevisionId, setRestoreRevisionId] = useState<string>();
  const [restoreStatus, setRestoreStatus] = useState<"idle" | "restoring" | "error">("idle");
  const [restoreMessage, setRestoreMessage] = useState<string>();
  const [navigationTarget, setNavigationTarget] = useState<{ nodeId: string; requestId: number }>();
  const modifierLabel = primaryModifierLabel();
  const selected = currentPrototype(state);
  const nativeEditorPrototype = state.prototypes.find((prototype) => prototype.id === nativeEditorPrototypeId);
  const htmlEditorPrototype = state.prototypes.find((prototype) => prototype.id === htmlEditorPrototypeId);
  const inlineHtmlEditor = isHtmlPrototype(htmlEditorPrototype) && htmlEditorPrototype.html.purpose !== "design";
  const nativeEditorKey = nativeArtifacts !== undefined && isNativePrototype(nativeEditorPrototype) && nativeEditorPrototype.artifactRevisionId !== undefined && nativeEditorPrototype.elementRevision !== undefined
    ? JSON.stringify([state.sessionId, nativeArtifacts.scope.actorId, nativeArtifacts.scope.projectId, nativeArtifacts.scope.boardId, nativeEditorPrototype.id, nativeEditorPrototype.artifactId]) : undefined;
  const [nativeEditorDirty, updateNativeEditorDirty] = useNativeEditorDirty(nativeEditorKey);
  const editorDirty = isHtmlPrototype(htmlEditorPrototype) && htmlEditorDirty || nativeEditorDirty;
  const badgeLabel = workspaceBadgeLabel(state);
  const openNativeStateRef = useRef({ htmlEditorDirty, htmlEditorPrototypeId, nativeArtifacts, nativeEditorPrototypeId });
  useLayoutEffect(() => {
    openNativeStateRef.current = { htmlEditorDirty, htmlEditorPrototypeId, nativeArtifacts, nativeEditorPrototypeId };
  }, [htmlEditorDirty, htmlEditorPrototypeId, nativeArtifacts, nativeEditorPrototypeId]);
  const openNative = useCallback((prototype: Prototype) => {
    const current = openNativeStateRef.current;
    if (!isNativePrototype(prototype) || current.nativeArtifacts === undefined) return;
    if (current.htmlEditorDirty || current.htmlEditorPrototypeId !== undefined || current.nativeEditorPrototypeId !== undefined && current.nativeEditorPrototypeId !== prototype.id) { setResourceMessage("Close the current editor before opening another placement."); return; }
    if (prototype.artifactRevisionId === undefined || prototype.elementRevision === undefined || prototype.boardElementId !== prototype.id) { setResourceMessage("Reload this saved placement before editing it."); return; }
    dispatch({ type: "selectPrototype", prototypeId: prototype.id }); setNativeEditorPrototypeId(prototype.id);
  }, [dispatch]);
  const createPosterFromScene = nativeArtifacts?.fromScene === undefined ? undefined : async (source: import("./resource-library").ResourceSource) => {
    const placementId = await nativeArtifacts.fromScene!(source);
    setResourcesOpen(false);
    setNativeEditorPrototypeId(placementId);
  };
  const openSavedNativeDraft = onTakeOverGeneration === undefined || nativeArtifacts === undefined ? undefined : async (prototypeId: string) => {
    if (htmlEditorPrototypeId !== undefined || nativeEditorPrototypeId !== undefined) { setResourceMessage("Close the current editor before opening the saved draft."); return; }
    const placementId = await onTakeOverGeneration(prototypeId);
    if (placementId !== undefined) setNativeEditorPrototypeId(placementId);
    return placementId;
  };
  const submitNativeEdit = nativeArtifacts?.edit === undefined ? undefined : async (request: import("./native-edit-request").NativeEditRequest) => {
    const acknowledgement = await nativeArtifacts.edit!(request);
    if (acknowledgement?.retained === true) setAssistantOpen(true);
    return acknowledgement;
  };
  const leaveWorkspace = (leave: () => void) => {
    if (nativeEditorPrototypeId !== undefined) { setResourceMessage("Close the native editor before leaving this canvas."); return; }
    if (isHtmlPrototype(htmlEditorPrototype) && htmlEditorDirty) { setHtmlEditorNavigationBlocked(true); onViewChange("canvas"); }
    else {
      const drafts = [workflowDirty && "workflow", memoryDirty && "Project Memory", commentDirty && "comment", promptDirty && "Canvas Chat"].filter(Boolean).join(" and ");
      if (!drafts || window.confirm(`Discard unsaved ${drafts} changes and leave this workspace?`)) leave();
    }
  };
  const reviewPage = designReviewOpen && (selected?.kind === "web" || selected?.kind === "mobile")
    ? selected.pages.find((page) => page.nodes.some((node) => state.selection.nodeIds.includes(node.id)))
    : undefined;
  const reviewNode = reviewPage?.nodes.find((node) => state.selection.nodeIds.includes(node.id));
  const workflowTargets = useMemo(
    () => view === "workflow" ? workflowNativeTargets(state.boardId, state.prototypes) : undefined,
    [state.boardId, state.prototypes, view],
  );
  const presenceSelection = useMemo(() => ({
    ...(state.selection.prototypeId === undefined ? {} : { prototypeId: state.selection.prototypeId }),
    nodeIds: state.selection.nodeIds,
  }), [state.selection.nodeIds, state.selection.prototypeId]);
  const livePresence = useProjectPresence({
    projectId: collaborationAvailable && view === "canvas" ? state.projectId : undefined,
    boardId: collaborationAvailable && view === "canvas" ? state.boardId : undefined,
    selection: presenceSelection,
    viewport: state.viewport,
  });
  const hasCollaborators = livePresence.members.some((member) => member.actorId !== (livePresence.selfActorId ?? workspaceAccess?.actor.actorId));
  const nativeHistoryTarget = isNativePrototype(selected) && selected.artifactRevisionId !== undefined && resourceLibrary !== undefined ? selected : undefined;
  const historyArtifactId = selected?.artifactRevisionId === undefined || isNativePrototype(selected) || selected.kind === "unsupported" ? undefined : selected.artifactId;
  const canOpenVersionHistory = view === "canvas" && (nativeHistoryTarget !== undefined || (serverFeaturesAvailable && historyArtifactId !== undefined && state.projectId !== undefined));
  const historyPlacementId = selected?.id;
  const historyPlacementRef = useRef(historyPlacementId);
  useEffect(() => { historyPlacementRef.current = historyPlacementId; }, [historyPlacementId]);
  const visibleHistoryResult = historyResult?.artifactId === historyArtifactId && historyResult?.placementId === historyPlacementId ? historyResult : undefined;
  const draftActionPending = state.saveInFlight !== undefined || state.pendingSavePrototypeIds.length > 0;
  const applyingCandidate = Object.values(operator.candidateActions).some((action) => action.busy === "apply");
  const readOnly = workspaceAccess?.capabilities.edit !== true || resourceMutationPending || nativeEditorPrototypeId !== undefined;
  const runResourceAction = useCallback(async (action: ResourceAction) => {
    if (onResourceAction === undefined) throw new Error("Resource actions are unavailable in this session.");
    if (htmlEditorDirty || nativeEditorPrototypeId !== undefined) throw new Error("Save or discard the open editor before changing a placement.");
    setResourceMessage(undefined);
    try { await onResourceAction(action); } catch (error) { setResourceMessage(error instanceof Error ? error.message : "The placement could not be changed."); throw error; }
  }, [htmlEditorDirty, nativeEditorPrototypeId, onResourceAction]);
  const deleteSelection = useCallback(() => {
    const target = currentPrototype(state);
    if (readOnly || state.selection.nodeIds.length > 0 && isHistoricalPrototype(target)) return;
    if (target?.boardElementId !== undefined && state.selection.nodeIds.length === 0 && onResourceAction !== undefined) void runResourceAction({ operation: "remove", target: structuredClone(target) }).catch(() => undefined);
    else dispatch({ type: "deleteSelection" });
  }, [dispatch, onResourceAction, readOnly, runResourceAction, state]);
  const canComment = collaborationAvailable && workspaceAccess?.capabilities.comment === true;
  const placingComment = commentsOpen && commentPlacementActive && canComment;
  const preview = state.prototypes.find((prototype) => prototype.id === state.previewPrototypeId);
  const boardHistoryRequest = useMemo(() => ({ api: boardHistory, revision: state.boardRevision, reload: boardHistoryReload, applyingCandidate }), [boardHistory, state.boardRevision, boardHistoryReload, applyingCandidate]);
  const boardHistoryLoading = boardHistory !== undefined && (applyingCandidate || boardHistoryLoad?.request !== boardHistoryRequest);
  const visibleBoardHistory = !boardHistoryLoading && boardHistoryLoad?.status === "ready" && boardHistoryPage !== undefined && boardHistoryPage.boardId === state.boardId && boardHistoryPage.boardRevision === state.boardRevision ? boardHistoryPage : undefined;
  useEffect(() => {
    // A newly created canvas has an ID before generation loads its first Board
    // snapshot. An unknown revision cannot establish a history conflict.
    // Applying a Candidate can commit before the workspace refresh finishes.
    // The request identity invalidates the old cursor until Apply and a fresh read settle.
    if (boardHistoryRequest.api === undefined || boardHistoryRequest.revision === undefined || boardHistoryRequest.applyingCandidate) return;
    let active = true;
    void boardHistoryRequest.api.list().then((page) => { if (active) { setBoardHistoryPage(page); setBoardHistoryMessage(page.boardRevision === boardHistoryRequest.revision ? undefined : "Canvas history changed. Reload the canvas before undoing or redoing a change."); setBoardHistoryLoad({ request: boardHistoryRequest, status: "ready" }); } }, (error: unknown) => { if (active) { setBoardHistoryMessage(error instanceof Error ? error.message : "Canvas history could not be loaded."); setBoardHistoryLoad({ request: boardHistoryRequest, status: "error" }); } });
    return () => { active = false; };
  }, [boardHistoryRequest]);
  const applyBoardHistory = useCallback((entry: BoardHistoryEntry) => {
    if (onBoardHistoryAction === undefined || readOnly || applyingCandidate || boardHistoryLoading || visibleBoardHistory === undefined) return;
    if (htmlEditorDirty || nativeEditorPrototypeId !== undefined) { setBoardHistoryMessage("Save or discard the open editor before changing canvas history."); return; }
    setBoardHistoryMessage(undefined);
    void onBoardHistoryAction(entry).then(() => setBoardHistoryReload((value) => value + 1), (error: unknown) => setBoardHistoryMessage(error instanceof Error ? error.message : "Canvas history could not be changed."));
  }, [applyingCandidate, boardHistoryLoading, htmlEditorDirty, nativeEditorPrototypeId, onBoardHistoryAction, readOnly, visibleBoardHistory]);
  const moreBoardHistory = () => {
    if (boardHistory === undefined || visibleBoardHistory?.nextBeforeSequence == null || boardHistoryLoadingMore) return;
    setBoardHistoryLoadingMore(true);
    void boardHistory.list(visibleBoardHistory.nextBeforeSequence).then((next) => setBoardHistoryPage((current) => current?.boardRevision === next.boardRevision ? { ...next, entries: [...current.entries, ...next.entries.filter((item) => !current.entries.some((existing) => existing.originalTransactionId === item.originalTransactionId))] } : current), (error: unknown) => setBoardHistoryMessage(error instanceof Error ? error.message : "Earlier history could not be loaded.")).finally(() => setBoardHistoryLoadingMore(false));
  };
  const localUndo = boardHistory === undefined || state.hasLocalOnlyChanges || state.pendingSavePrototypeIds.length > 0 || state.saveErrorPrototypeIds.length > 0;
  const { undoEntry, redoEntry } = useMemo(() => {
    if (visibleBoardHistory === undefined) return { undoEntry: undefined, redoEntry: undefined };
    let nextUndo = visibleBoardHistory.nextUndo;
    let nextRedo = visibleBoardHistory.nextRedo;
    if (nextUndo === undefined || nextRedo === undefined) {
      for (let i = 0; i < visibleBoardHistory.entries.length; i += 1) {
        const entry = visibleBoardHistory.entries[i]!;
        if (visibleBoardHistory.nextUndo === undefined && entry.nextAction === "undo" && (nextUndo == null || entry.lastActionSequence > nextUndo.lastActionSequence)) nextUndo = entry;
        if (visibleBoardHistory.nextRedo === undefined && entry.nextAction === "redo" && (nextRedo == null || entry.lastActionSequence > nextRedo.lastActionSequence)) nextRedo = entry;
      }
    }
    return { undoEntry: nextUndo, redoEntry: nextRedo };
  }, [visibleBoardHistory]);
  const historyActionPending = applyingCandidate || state.saveInFlight !== undefined || (!localUndo && boardHistoryLoading);
  const canUndo = !historyActionPending && (localUndo ? state.past.length > 0 : undoEntry?.available === true);
  const canRedo = !historyActionPending && (localUndo ? state.future.length > 0 : redoEntry?.available === true);
  const undo = useCallback(() => { if (readOnly || !canUndo) return; if (localUndo) dispatch({ type: "undo" }); else if (undoEntry?.available) applyBoardHistory(undoEntry); }, [applyBoardHistory, canUndo, dispatch, localUndo, readOnly, undoEntry]);
  const redo = useCallback(() => { if (readOnly || !canRedo) return; if (localUndo) dispatch({ type: "redo" }); else if (redoEntry?.available) applyBoardHistory(redoEntry); }, [applyBoardHistory, canRedo, dispatch, localUndo, readOnly, redoEntry]);
  const existingNodeCount = existingSurfaceNodeCount(selected, state.selection.pageId);
  const addNode = useCallback((kind: "text" | "shape" | "image") => dispatch({ type: "addNode", node: nodeTemplate(kind, existingNodeCount) }), [dispatch, existingNodeCount]);
  const htmlEditorOpen = isHtmlPrototype(htmlEditorPrototype);
  const dockReviewRef = useRef({ selected, htmlEditorOpen });
  useLayoutEffect(() => {
    dockReviewRef.current = { selected, htmlEditorOpen };
  }, [htmlEditorOpen, selected]);
  const handleDockReview = useCallback(() => {
    const { selected: currentSelected, htmlEditorOpen: currentHtmlEditorOpen } = dockReviewRef.current;
    if (isNativePrototype(currentSelected)) { openNative(currentSelected); return; }
    if (isHtmlPrototype(currentSelected)) {
      setHtmlEditorPrototypeId((current) => currentHtmlEditorOpen ? current : currentSelected.id);
      dispatch({ type: "focusPrototype", prototypeId: currentSelected.id });
      setDesignReviewOpen(false);
    } else if (!currentHtmlEditorOpen) setDesignReviewOpen(true);
  }, [dispatch, openNative]);
  const handleAssistantGenerateVariants = useCallback(() => {
    if (htmlEditorDirtyRef.current || nativeEditorOpenRef.current) return;
    setHtmlEditorPrototypeId(undefined);
    onGenerateVariants(() => !htmlEditorDirtyRef.current && !nativeEditorOpenRef.current);
  }, [onGenerateVariants]);
  const handleAssistantClose = useCallback(() => setAssistantOpen(false), []);
  const focusPrompt = useCallback(() => {
    // Reveal the mobile panel before focusing. A later frame could steal Enter from a newly focused control.
    flushSync(() => setAssistantOpen(true));
    promptRef.current?.focus();
  }, []);
  const toggleMemory = () => {
    if (!memoryOpen && projectContext === undefined) onReloadProjectContext?.();
    setMemoryOpen((open) => !open);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false);
  };
  const toggleComments = () => {
    setCommentsOpen((open) => !open);
    setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false);
  };
  const toggleMembers = () => {
    setMembersOpen((open) => !open);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false);
  };
  const toggleOrganizer = () => {
    setOrganizerOpen((open) => !open);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false);
  };
  const toggleBoardHistory = () => {
    setBoardHistoryOpen((open) => !open);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false);
  };
  const toggleResources = () => {
    setBoardHistoryOpen(false);
    setResourceFocusRequest(undefined);
    setResourcesOpen((open) => !open);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setHistoryPreview(undefined);
  };
  const toggleHistory = () => {
    setBoardHistoryOpen(false);
    setCommentsOpen(false); setCommentPlacementActive(false); setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryPreview(undefined);
    if (nativeHistoryTarget?.artifactRevisionId !== undefined) {
      setHistoryOpen(false);
      const { artifactId, artifactRevisionId: revisionId } = nativeHistoryTarget;
      setResourceFocusRequest((current) => ({ artifactId, revisionId, key: (current?.key ?? 0) + 1 }));
      setResourcesOpen((open) => open && resourceFocusRequest?.artifactId === nativeHistoryTarget.artifactId ? false : true);
      return;
    }
    setResourcesOpen(false);
    const nextOpen = !historyOpen;
    setHistoryOpen(nextOpen);
    if (nextOpen) setHistoryResult(undefined);
  };
  const navigateCanvas = (nodeId: string) => setNavigationTarget((current) => ({ nodeId, requestId: (current?.requestId ?? 0) + 1 }));
  const organizationBase = useCallback((scope: string) => state.boardRevision === undefined ? undefined : {
    idempotencyKey: nextClientId(`canvas-${scope}`),
    expectedBoardRevision: state.boardRevision,
    clientTimestamp: new Date().toISOString(),
  }, [state.boardRevision]);
  const canvasCallbacksRef = useRef({
    onOrganizeCanvas,
    onResourceAction,
    runResourceAction,
    organizationBase,
    canvasOrganizationPending,
  });
  useLayoutEffect(() => {
    canvasCallbacksRef.current = {
      onOrganizeCanvas,
      onResourceAction,
      runResourceAction,
      organizationBase,
      canvasOrganizationPending,
    };
  }, [canvasOrganizationPending, onOrganizeCanvas, onResourceAction, organizationBase, runResourceAction]);
  const updateFrame = useCallback((frame: CanvasFrame, fields: { name?: string; collapsed?: boolean; bookmarked?: boolean }) => {
    const current = canvasCallbacksRef.current;
    const base = current.organizationBase("frame");
    if (base !== undefined && current.canvasOrganizationPending !== true) current.onOrganizeCanvas({ ...base, action: "update_frame", frameId: frame.id, fields });
  }, []);
  const hasResourceAction = onResourceAction !== undefined;
  const handleDropResource = useMemo(
    () => !hasResourceAction
      ? undefined
      : (source: import("./resource-library").ResourceSource, anchor: { x: number; y: number }) => {
        void canvasCallbacksRef.current.runResourceAction({ operation: "place", source, anchor }).catch(() => undefined);
      },
    [hasResourceAction],
  );
  const handleMovePrototype = useCallback((prototype: Prototype, x: number, y: number) => {
    const current = canvasCallbacksRef.current;
    if (prototype.boardElementId === undefined) { dispatch({ type: "movePrototype", prototypeId: prototype.id, x, y }); return; }
    if (current.onResourceAction !== undefined) { void current.runResourceAction({ operation: "update", target: structuredClone(prototype), patch: { x, y } }).catch(() => undefined); return; }
    const base = current.organizationBase("placement");
    if (base !== undefined && current.canvasOrganizationPending !== true) current.onOrganizeCanvas({ ...base, action: "move_element", elementId: prototype.boardElementId, ...(prototype.frameId === undefined ? {} : { frameId: prototype.frameId }), x, y });
  }, [dispatch]);
  const handlePlaceComment = useCallback((anchor: CanvasCommentAnchor) => {
    setPendingCommentAnchor(anchor);
    setCommentPlacementActive(false);
    setCommentsOpen(true);
    setShareLinksOpen(false);
    setCommentMessage(undefined);
  }, []);
  const handleSelectComment = useCallback((threadId: string) => {
    commentSelectionVersion.current++;
    setActiveCommentId(threadId);
    setCommentsOpen(true);
    setCommentPlacementActive(false);
    setShareLinksOpen(false);
    setMembersOpen(false);
    setMemoryOpen(false);
    setOrganizerOpen(false);
    setHistoryOpen(false);
    setResourcesOpen(false);
    setBoardHistoryOpen(false);
  }, []);
  const handleToggleFrame = useCallback((frame: CanvasFrame) => {
    updateFrame(frame, { collapsed: !frame.collapsed });
  }, [updateFrame]);
  const handleBookmarkFrame = useCallback((frame: CanvasFrame) => {
    updateFrame(frame, { bookmarked: !frame.bookmarked });
  }, [updateFrame]);
  const handleMoveFrame = useCallback((frame: CanvasFrame, x: number, y: number) => {
    const current = canvasCallbacksRef.current;
    const base = current.organizationBase("move-frame");
    if (base !== undefined && current.canvasOrganizationPending !== true) current.onOrganizeCanvas({ ...base, action: "move_frame", frameId: frame.id, x, y });
  }, []);
  const hasNativeArtifacts = nativeArtifacts !== undefined;
  const canvasOpenNative = useMemo(() => hasNativeArtifacts ? openNative : undefined, [hasNativeArtifacts, openNative]);
  const [dismissedToasts, setDismissedToasts] = useState<{ organization?: string; access?: string }>({});
  const workspaceToasts: Array<{ id: string; className: string; message: string; onDismiss(): void }> = [];
  if (boardHistoryMessage !== undefined && !boardHistoryOpen) {
    workspaceToasts.push({ id: "board-history", className: "canvas-organization-error", message: boardHistoryMessage, onDismiss: () => setBoardHistoryMessage(undefined) });
  }
  if (resourceMessage !== undefined) {
    workspaceToasts.push({ id: "resource", className: "canvas-organization-error", message: resourceMessage, onDismiss: () => setResourceMessage(undefined) });
  }
  if (canvasOrganizationMessage !== undefined && dismissedToasts.organization !== canvasOrganizationMessage) {
    workspaceToasts.push({ id: "organization", className: "canvas-organization-error", message: canvasOrganizationMessage, onDismiss: () => setDismissedToasts((current) => ({ ...current, organization: canvasOrganizationMessage })) });
  }
  if (workspaceAccessMessage !== undefined && dismissedToasts.access !== workspaceAccessMessage) {
    workspaceToasts.push({ id: "access", className: "workspace-access-error", message: workspaceAccessMessage, onDismiss: () => setDismissedToasts((current) => ({ ...current, access: workspaceAccessMessage })) });
  }
  const refreshComments = useCallback(() => {
    if (state.projectId === undefined) return Promise.resolve();
    // The map belongs to this read only. A newer refresh supersedes both
    // its response and any error, while writes stay available immediately.
    const saved = new Map<string, CanvasCommentThread>();
    pendingCommentRead.current = saved;
    return loadCanvasComments(state.projectId, state.boardId).then(listed => {
      if (pendingCommentRead.current !== saved) return;
      const threads = saved.size === 0 ? listed : mergeCommentThreads(listed, saved.values());
      setCommentLoadError(undefined);
      setCommentThreads(threads);
      setActiveCommentId(current => current !== undefined && threads.some(thread => thread.threadId === current)
        ? current : threads.find(thread => thread.status === "open")?.threadId ?? threads[0]?.threadId);
    }, (error: unknown) => {
      if (pendingCommentRead.current === saved) {
        setCommentLoadError(error instanceof Error ? error.message : "Comments could not be loaded.");
      }
    }).finally(() => {
      if (pendingCommentRead.current === saved) pendingCommentRead.current = undefined;
    });
  }, [state.projectId, state.boardId]);
  const runComment = (key: string, action: () => Promise<CanvasCommentThread>, onSaved?: () => void) => {
    if (commentBusy !== undefined) return;
    const selectionAtStart = commentSelectionVersion.current;
    setCommentBusy(key);
    setCommentMessage(undefined);
    void action().then(thread => {
      pendingCommentRead.current?.set(thread.threadId, thread);
      setCommentThreads(current => mergeCommentThreads(current ?? [], [thread]));
      // Returning to the same thread while posting is still an explicit selection.
      if (key === "create" && commentSelectionVersion.current === selectionAtStart) setActiveCommentId(thread.threadId);
      onSaved?.();
    }, (error: unknown) => {
      setCommentMessage(error instanceof Error ? error.message : "The comment could not be updated.");
    }).finally(() => setCommentBusy(undefined));
  };

  useEffect(() => {
    if (!collaborationAvailable || state.projectId === undefined || workspaceAccess === undefined) return;
    void refreshComments();
    return () => { pendingCommentRead.current = undefined; };
  }, [collaborationAvailable, refreshComments, state.boardRevision, state.projectId, workspaceAccess]);

  useEffect(() => {
    if (!serverFeaturesAvailable || !historyOpen || historyArtifactId === undefined) return;
    let current = true;
    void onLoadArtifactHistory(historyArtifactId).then((history) => {
      if (!current) return;
      setHistoryResult({ artifactId: historyArtifactId, placementId: historyPlacementId, status: "ready", history });
      setSelectedHistoryRevisionId(history.currentRevisionId);
      setRestoreRevisionId(undefined);
      setRestoreStatus("idle");
      setRestoreMessage(undefined);
    }, (error: unknown) => {
      if (!current) return;
      setHistoryResult({
        artifactId: historyArtifactId,
        placementId: historyPlacementId,
        status: "error",
        message: error instanceof Error ? error.message : "Version history could not be loaded.",
      });
    });
    return () => { current = false; };
  }, [historyArtifactId, historyPlacementId, historyOpen, historyReloadKey, onLoadArtifactHistory, serverFeaturesAvailable]);

  const restoreHistoricalRevision = (revision: ArtifactHistoryRevision) => {
    const history = visibleHistoryResult?.status === "ready" ? visibleHistoryResult.history : undefined;
    if (history === undefined || restoreStatus === "restoring" || revision.revisionId === history.currentRevisionId) return;
    setRestoreStatus("restoring");
    setRestoreMessage(undefined);
    const placementId = historyPlacementId;
    void onRestoreArtifactRevision(history.artifactId, revision.revisionId, history.currentRevisionId).then((result) => {
      if (historyPlacementRef.current !== placementId) return;
      setHistoryResult({ artifactId: history.artifactId, placementId, status: "ready", history: result.history });
      setSelectedHistoryRevisionId(result.restoredRevisionId);
      setRestoreRevisionId(undefined);
      setRestoreStatus("idle");
      setHistoryPreview(undefined);
    }, (error: unknown) => {
      if (historyPlacementRef.current !== placementId) return;
      setRestoreStatus("error");
      setRestoreMessage(error instanceof Error ? error.message : "The historical revision could not be restored.");
    });
  };

  useEffect(() => {
    const dismissMenus = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      for (const details of document.querySelectorAll<HTMLDetailsElement>(".workspace-more-menu[open], .dock-menu[open]")) {
        if (!details.contains(event.target)) details.open = false;
      }
    };
    document.addEventListener("pointerdown", dismissMenus);
    return () => document.removeEventListener("pointerdown", dismissMenus);
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (view !== "canvas" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const lowerKey = event.key.toLowerCase();
      if (!WORKSPACE_SHORTCUT_KEYS.has(lowerKey)) return;
      const target = event.target instanceof Element ? event.target : null;
      const htmlEditorOpen = isHtmlPrototype(htmlEditorPrototype);
      const isEditableTarget = (target instanceof HTMLElement && target.isContentEditable)
        || Boolean(target?.closest("input,textarea,select,[data-keyboard-owner]"));
      if (htmlEditorOpen) {
        if (!((event.metaKey || event.ctrlKey) && lowerKey === "k")) return;
      } else if (isEditableTarget) {
        return;
      }
      const openDetails = lowerKey === "escape"
        ? [...document.querySelectorAll<HTMLDetailsElement>(".workspace-more-menu[open], .dock-menu[open], .chatbox-options[open]")]
        : [];
      const anyKnownOverlayOpen = memoryOpen
        || organizerOpen
        || historyOpen
        || boardHistoryOpen
        || resourcesOpen
        || membersOpen
        || shareLinksOpen
        || commentsOpen
        || designReviewOpen
        || preview !== undefined
        || historyPreview !== undefined
        || nativeEditorPrototypeId !== undefined;
      const anyOverlayOpen = anyKnownOverlayOpen
        || (lowerKey !== "escape" && !((event.metaKey || event.ctrlKey) && (lowerKey === "k" || lowerKey === "f"))
          && document.querySelector('[role="dialog"], dialog[open]') !== null);
      const action = resolveWorkspaceShortcut(event, {
        view,
        htmlEditorOpen,
        anyOverlayOpen,
        hasOpenDetails: openDetails.length > 0,
        readOnly,
        canComment,
        hasSelectedPrototype: state.selection.prototypeId !== undefined,
        isEditableTarget,
        isInteractiveControlTarget: lowerKey === "enter" || lowerKey === "delete" || lowerKey === "backspace"
          ? Boolean(target?.closest('button,summary,a,[role="button"]'))
          : false,
      });
      if (action === undefined) return;
      if (action === "close-details") {
        event.preventDefault();
        for (const details of openDetails) details.open = false;
        return;
      }
      if (action === "escape") {
        if (commentPlacementActive) { setCommentPlacementActive(false); setPendingCommentAnchor(undefined); }
        else if (historyPreview !== undefined) setHistoryPreview(undefined);
        else if (preview !== undefined) dispatch({ type: "closePreview" });
        else if (designReviewOpen) setDesignReviewOpen(false);
        else if (commentsOpen) setCommentsOpen(false);
        else if (boardHistoryOpen) setBoardHistoryOpen(false);
        else if (resourcesOpen) setResourcesOpen(false);
        else if (historyOpen) setHistoryOpen(false);
        else if (shareLinksOpen) setShareLinksOpen(false);
        else if (membersOpen) setMembersOpen(false);
        else if (organizerOpen) setOrganizerOpen(false);
        else if (memoryOpen) setMemoryOpen(false);
        else if (assistantOpen) setAssistantOpen(false);
        else dispatch({ type: "focusPrototype" });
        return;
      }
      if (action === "focus-prototype" && state.selection.prototypeId !== undefined) {
        const targetPrototype = state.prototypes.find((item) => item.id === state.selection.prototypeId);
        if (isNativePrototype(targetPrototype) && nativeArtifacts !== undefined) {
          event.preventDefault();
          openNative(targetPrototype);
        } else {
          dispatch({ type: "focusPrototype", prototypeId: state.selection.prototypeId });
        }
        return;
      }
      if (action === "delete-selection") { event.preventDefault(); deleteSelection(); return; }
      if (action === "tool-select") { dispatch({ type: "setTool", tool: "select" }); return; }
      if (action === "place-comment") {
        event.preventDefault();
        setCommentsOpen(true);
        setCommentPlacementActive(pendingCommentAnchor === undefined);
        setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false); setDesignReviewOpen(false);
        return;
      }
      if (action === "focus-prompt") { event.preventDefault(); focusPrompt(); return; }
      if (action === "open-organizer") {
        event.preventDefault();
        setOrganizerOpen(true);
        setCommentsOpen(false); setCommentPlacementActive(false);
        setShareLinksOpen(false); setMembersOpen(false); setMemoryOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false); setDesignReviewOpen(false);
        return;
      }
      if (action === "undo") { event.preventDefault(); undo(); return; }
      if (action === "redo") { event.preventDefault(); redo(); return; }
      if (action === "duplicate-selection") { event.preventDefault(); dispatch({ type: "duplicateSelection", idSuffix: nextClientId("copy") }); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [assistantOpen, boardHistoryOpen, canComment, commentPlacementActive, commentsOpen, pendingCommentAnchor, deleteSelection, designReviewOpen, dispatch, focusPrompt, historyOpen, historyPreview, htmlEditorPrototype, membersOpen, memoryOpen, nativeArtifacts, nativeEditorPrototypeId, openNative, organizerOpen, preview, readOnly, redo, resourcesOpen, shareLinksOpen, state.prototypes, state.selection.prototypeId, undo, view]);

  return <HtmlAppEditingProvider prototypeId={inlineHtmlEditor ? htmlEditorPrototype.id : undefined}><div className={`session-shell canvas-skill-shell antialiased${commentsOpen ? " comments-open" : ""}${assistantOpen || (generationInteractions?.length ?? 0) > 0 ? " assistant-open" : ""}${inlineHtmlEditor ? " editing-html-app" : ""}${memoryOpen || organizerOpen || historyOpen || boardHistoryOpen || resourcesOpen || membersOpen || shareLinksOpen || commentsOpen ? " drawer-open" : ""}`}>
    <a className="skip-link" href="#workspace-main">Skip to main content</a>
    <header className="workspace-topbar">
      <div className="workspace-titlebar">
        <button className="workspace-brand-button" type="button" title="Back to sessions" onClick={() => leaveWorkspace(onHome)} aria-label="Back to sessions"><CanvasBrandIcon size={32} /></button>
        <div className="session-meta">
          <div><small>Editable workspace</small><h1 title={state.projectName}>{state.projectName}</h1></div>
          {badgeLabel === undefined && !editorDirty && !workflowDirty && !memoryDirty && !commentDirty ? null : <span className={`sync-badge ${state.syncStatus}`} role="status" aria-live="polite"><i /><span>
            {badgeLabel}
            {workflowDirty ? <span className="editor-draft-status">Workflow unsaved</span> : null}
            {memoryDirty ? <span className="editor-draft-status">Memory unsaved</span> : null}
            {commentDirty ? <span className="editor-draft-status">Comment unsaved</span> : null}
            {editorDirty ? <span className="editor-draft-status">Editor unsaved</span> : null}
          </span></span>}
        </div>
        <Tooltip.Provider delayDuration={250}><nav className="workspace-topnav" aria-label="Workspace navigation">
          <WorkspaceNavButton label="Artifact canvas" active={view === "canvas"} onClick={() => onViewChange("canvas")}><LayoutDashboard size={17} /><span className="workspace-view-label">Canvas</span></WorkspaceNavButton>
          <WorkspaceNavButton label="Workflow builder · server required" active={view === "workflow"} disabled={!serverFeaturesAvailable || state.projectId === undefined} onClick={() => onViewChange("workflow")}><GitBranch size={17} /><span className="workspace-view-label">Workflow</span></WorkspaceNavButton>
          <WorkspaceNavButton label="Comments" active={commentsOpen} disabled={!collaborationAvailable || view !== "canvas" || state.projectId === undefined} onClick={toggleComments}><MessageSquareText size={17} /></WorkspaceNavButton>
          {resourceLibrary === undefined ? null : <WorkspaceNavButton label="Project resources" active={view === "canvas" && resourcesOpen} disabled={view !== "canvas"} onClick={toggleResources}><Layers3 size={17} /></WorkspaceNavButton>}
          <WorkspaceNavButton label="Version history · server required" active={view === "canvas" && (historyOpen || (nativeHistoryTarget !== undefined && resourcesOpen))} disabled={!canOpenVersionHistory} onClick={toggleHistory}><History size={17} /></WorkspaceNavButton>
          {onOpenDesktopSettings === undefined ? null : <WorkspaceNavButton label="Model settings" onClick={onOpenDesktopSettings}><Settings2 size={17} /></WorkspaceNavButton>}
          {onOpenDesktopAccount === undefined ? null : <WorkspaceNavButton label="Canvas account" onClick={() => leaveWorkspace(onOpenDesktopAccount)}><UserRound size={17} /></WorkspaceNavButton>}
          <details className="workspace-more-menu"><summary aria-label="More workspace tools"><ChevronDown size={17} /></summary><div>
            {nativeArtifacts === undefined ? null : <><button type="button" disabled={readOnly} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void nativeArtifacts.create("poster").catch(error => setResourceMessage(error instanceof Error ? error.message : "Poster could not be created.")); }}><Image size={16} /><span>New Poster</span></button><button type="button" disabled={readOnly} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void nativeArtifacts.create("scene").catch(error => setResourceMessage(error instanceof Error ? error.message : "Scene could not be created.")); }}><Layers3 size={16} /><span>New Scene</span></button></>}
             {boardHistory === undefined ? null : <button type="button" disabled={view !== "canvas"} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleBoardHistory(); }}><Undo2 size={16} /><span>Canvas history</span></button>}
             {resourceLibrary === undefined ? null : <button type="button" disabled={view !== "canvas"} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleResources(); }}><Layers3 size={16} /><span>Project resources</span></button>}
             <button type="button" disabled={!canOpenVersionHistory} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleHistory(); }}><History size={16} /><span>Version history</span></button>
             <button type="button" disabled={!serverFeaturesAvailable || state.projectId === undefined} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleMemory(); }}><BookOpen size={16} /><span>Project Memory</span></button>
             {collaborationAvailable && workspaceAccess?.capabilities.manageMembers === true ? <button type="button" disabled={state.projectId === undefined} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleMembers(); }}><UserRound size={16} /><span>Members & access</span></button> : null}
            <button type="button" disabled={state.projectId === undefined} onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); toggleOrganizer(); }}><Search size={16} /><span>Search & organize</span></button>
            {onOpenDesktopSettings === undefined ? null : <button type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onOpenDesktopSettings(); }}><Settings2 size={16} /><span>Model settings</span></button>}
            {onOpenDesktopAccount === undefined ? null : <button type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); leaveWorkspace(onOpenDesktopAccount); }}><UserRound size={16} /><span>Canvas account</span></button>}
            {authUser === undefined ? null : <button type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); leaveWorkspace(() => { void onSignOut?.(); }); }}><LogOut size={16} /><span>Sign out</span></button>}
          </div></details>
        </nav></Tooltip.Provider>
      </div>
      <div className="workspace-telemetry"><span className="telemetry-runtime"><Cpu size={13} />{serverFeaturesAvailable ? "Ready" : "Local"}</span><span className="telemetry-surfaces"><Layers3 size={13} />{countLabel(state.prototypes.length, "surface")}</span>{!hasCollaborators ? null : <span className={`workspace-presence-status ${livePresence.status}`} title="People in this canvas"><Radio size={13} />{livePresence.members.length} online</span>}{!serverFeaturesAvailable || workspaceAccess === undefined || (workspaceAccess.role === "owner" && !hasCollaborators) ? null : <WorkspaceRoleBadge access={workspaceAccess} />}{authUser === undefined ? null : <button className="workspace-account-button" type="button" title={authUser.email} aria-label={onOpenDesktopAccount === undefined ? `Sign out ${authUser.email}` : `Manage ${authUser.email}`} onClick={() => { leaveWorkspace(() => { if (onOpenDesktopAccount !== undefined) onOpenDesktopAccount(); else void onSignOut?.(); }); }}>{authUser.displayName.slice(0, 1)}</button>}{!collaborationAvailable ? null : <button className="workspace-share" type="button" aria-label="Share" title="Share" disabled={state.projectId === undefined} onClick={() => { setShareLinksOpen(true); setCommentsOpen(false); setCommentPlacementActive(false); setPendingCommentAnchor(undefined); setMembersOpen(false); setMemoryOpen(false); setOrganizerOpen(false); setHistoryOpen(false); setResourcesOpen(false); setBoardHistoryOpen(false); }}><Share2 size={14} /><span>Share</span></button>}</div>
    </header>
    <main className="session-canvas" id="workspace-main" data-view={view}>
      {serverFeaturesAvailable && (view === "workflow" || workflowDirty) && state.projectId !== undefined ? <ErrorBoundary title="Workflow Studio">
        <WorkflowStudio projectId={state.projectId} api={workflowApi} readOnly={readOnly} nativeTargets={workflowTargets} visible={view === "workflow"} onDirtyChange={setWorkflowDirty} />
      </ErrorBoundary> : null}
      <section className="canvas-workspace" hidden={view !== "canvas" || (isHtmlPrototype(htmlEditorPrototype) && !inlineHtmlEditor)}>
        <NativeArtifactThumbnails scope={nativeArtifacts?.scope} port={nativeArtifacts?.port} enabled={view === "canvas" && !resourceMutationPending && nativeEditorPrototypeId === undefined && htmlEditorPrototypeId === undefined && preview === undefined && historyPreview === undefined}>
        <InfiniteCanvas onOpenNative={canvasOpenNative} onDropResource={handleDropResource} onMovePrototype={handleMovePrototype} state={state} dispatch={dispatch} readOnly={readOnly} navigationTarget={navigationTarget} comments={commentThreads ?? EMPTY_COMMENT_THREADS} activeCommentId={activeCommentId} commentPlacementActive={placingComment} canComment={canComment} presence={livePresence.members} selfActorId={livePresence.selfActorId} presenceStatus={livePresence.status} agentJobs={livePresence.agentJobs} onPresenceCursor={livePresence.setCursor} onPresenceViewport={livePresence.setViewport} onPlaceComment={handlePlaceComment} onSelectComment={handleSelectComment} onToggleFrame={handleToggleFrame} onBookmarkFrame={handleBookmarkFrame} onMoveFrame={handleMoveFrame} /></NativeArtifactThumbnails>
        {placingComment ? <div className="canvas-tool-dock comment-placement-dock">
          <span role="status">Choose a spot to comment</span>
          <button type="button" autoFocus aria-label="Cancel comment placement" onClick={() => setCommentPlacementActive(false)}>Cancel</button>
        </div> : <CanvasToolDock undoDescription={localUndo ? undefined : boardHistoryUnavailableMessage(undoEntry)} redoDescription={localUndo ? undefined : boardHistoryUnavailableMessage(redoEntry)} contentReadOnly={readOnly || isHistoricalPrototype(selected)} onUndo={undo} onRedo={redo} canUndo={canUndo && state.saveInFlight === undefined} canRedo={canRedo && state.saveInFlight === undefined} onDeleteSelection={deleteSelection} state={state} selected={selected} readOnly={readOnly} draftActionPending={draftActionPending} modifierLabel={modifierLabel} dispatch={dispatch} onFocusPrompt={focusPrompt} onAddNode={addNode} onKeep={onKeep} onRevert={onRevert} onReview={handleDockReview} />}
        {placingComment || selected === undefined ? null : <aside className={`selection-hud${selected.status === "generating" ? " generating" : ""}`} aria-live="polite"><span className="selection-signal"><Radio size={14} /></span><div><small>Active · {surfaceKindBadgeLabel(selected.placeholderKind ?? selected.kind)}</small><strong>{selected.title}</strong></div><kbd>{isNativePrototype(selected) && nativeArtifacts !== undefined ? "↵ Open" : "↵ Focus"}</kbd></aside>}
        {!isHistoricalPrototype(selected) || selected === undefined ? null : <div className="historical-placement-notice"><span>This placement pins a historical revision.</span>{onResourceAction === undefined ? null : <button type="button" disabled={readOnly} onClick={() => { void runResourceAction({ operation: "fork", source: { artifactId: selected.artifactId, revisionId: selected.artifactRevisionId! } }).catch(() => undefined); }}><GitBranch size={14} />Fork to edit</button>}</div>}
      </section>
      <CanvasAssistant onPromptDirtyChange={setPromptDirty} submissionRecovery={nativeEditorPrototypeId !== undefined || htmlEditorPrototypeId !== undefined ? undefined : submissionRecovery} generationImageUpload={generationImageUpload} generationInteractions={generationInteractions} onGenerationInteractionResponse={onGenerationInteractionResponse} onResumeGeneration={onResumeGeneration} onTakeOverGeneration={openSavedNativeDraft} onEditNativePrototype={submitNativeEdit} state={state} operator={operator} projectContext={projectContext} workspaceAccess={workspaceAccess} dispatch={dispatch} onPrompt={onPrompt} onGenerateVariants={handleAssistantGenerateVariants} variantGenerationMessage={htmlEditorDirty ? "Save or reset the open editor before creating variants." : nativeEditorPrototypeId !== undefined ? "Close the native editor before creating variants." : variantGenerationMessage} onPreviewCandidate={onPreviewCandidate} onApplyCandidate={onApplyCandidate} onRetryAgentTask={onRetryAgentTask} onCancelAgentTask={onCancelAgentTask} onInspectAgentArtifact={onInspectAgentArtifact} inputRef={promptRef} onClose={handleAssistantClose} />
      {workspaceToasts.length === 0 ? null : <div className="workspace-toast-stack" aria-live="polite">{workspaceToasts.map((toast) => <div key={toast.id} className={`workspace-toast ${toast.className}`} role="alert"><span>{toast.message}</span><button type="button" className="workspace-toast-dismiss" onClick={toast.onDismiss} aria-label="Dismiss notification"><X size={13} /></button></div>)}</div>}

      {isHtmlPrototype(htmlEditorPrototype) ? <div className={`html-app-editor-workspace${inlineHtmlEditor ? " html-app-inline-editor" : ""}`} hidden={view !== "canvas"}><ErrorBoundary title="App 编辑器" compact onDismiss={() => setHtmlEditorPrototypeId(undefined)}><HtmlAppEditor key={htmlEditorPrototype.id} visible={view === "canvas"} navigationBlocked={htmlEditorNavigationBlocked} onDirtyChange={updateHtmlEditorDirty} onAskCanvas={focusPrompt} prototype={htmlEditorPrototype} readOnly={readOnly || isHistoricalPrototype(htmlEditorPrototype)} saveStatus={state.saveErrorPrototypeIds.includes(htmlEditorPrototype.id) ? "error" : state.pendingSavePrototypeIds.includes(htmlEditorPrototype.id) ? "saving" : htmlEditorPrototype.artifactRevisionId?.startsWith("development:") || htmlEditorPrototype.artifactRevisionId === undefined ? "local" : "saved"} projectId={serverFeaturesAvailable ? state.projectId : undefined} onClose={() => setHtmlEditorPrototypeId(undefined)} onPreview={() => dispatch({ type: "openPreview", prototypeId: htmlEditorPrototype.id })} onSave={(html) => dispatch({ type: "updateHtmlSource", prototypeId: htmlEditorPrototype.id, html })} onDeviceFrame={htmlEditorPrototype.kind === "mobile" ? (deviceFrame) => dispatch({ type: "setDeviceFrame", prototypeId: htmlEditorPrototype.id, deviceFrame }) : undefined} onResize={(viewport) => dispatch({ type: "resizeHtmlViewport", prototypeId: htmlEditorPrototype.id, viewport })} /></ErrorBoundary></div> : null}
      {nativeArtifacts !== undefined && isNativePrototype(nativeEditorPrototype) && nativeEditorPrototype.artifactRevisionId !== undefined && nativeEditorPrototype.elementRevision !== undefined ? <ErrorBoundary title="原生编辑器" onDismiss={() => setNativeEditorPrototypeId(undefined)}><NativeArtifactHost key={nativeEditorKey} sessionKey={state.sessionId} scope={{ ...nativeArtifacts.scope, placementId: nativeEditorPrototype.id, artifactId: nativeEditorPrototype.artifactId }} document={nativeEditorPrototype.document} target={{ placementId: nativeEditorPrototype.id, artifactId: nativeEditorPrototype.artifactId, revisionId: nativeEditorPrototype.artifactRevisionId, elementRevision: nativeEditorPrototype.elementRevision }} expectedHeadRevisionId={nativeEditorPrototype.artifactHeadRevisionId ?? nativeEditorPrototype.artifactRevisionId} readOnly={workspaceAccess?.capabilities.edit !== true} store={nativeArtifacts.store} port={nativeArtifacts.port} onSaved={nativeArtifacts.saved} onDirtyChange={updateNativeEditorDirty} onCreatePosterFromScene={createPosterFromScene} onNativeEdit={submitNativeEdit} previousPlacement={() => ({ placementId: nextClientId("placement"), x: 60 + Math.max(...state.prototypes.filter(prototype => prototype.frameId === nativeEditorPrototype.frameId).map(prototype => prototype.x + prototypeSize(prototype).width)), y: nativeEditorPrototype.y, width: nativeEditorPrototype.width, height: nativeEditorPrototype.height, ...(nativeEditorPrototype.frameId === undefined ? {} : { parentId: nativeEditorPrototype.frameId }) })} onClose={() => setNativeEditorPrototypeId(undefined)} /></ErrorBoundary> : null}
    </main>
    {memoryOpen || memoryDirty ? <ProjectMemoryDrawer key={state.projectId} visible={memoryOpen} onDirtyChange={setMemoryDirty} context={projectContext} status={projectMemoryStatus} message={projectMemoryMessage} onClose={() => setMemoryOpen(false)} onSave={readOnly ? undefined : onSaveProjectContext} onReload={onReloadProjectContext} /> : null}
    {view !== "canvas" || !designReviewOpen || isHtmlPrototype(htmlEditorPrototype) || (selected?.kind !== "web" && selected?.kind !== "mobile") || isHtmlPrototype(selected) ? null : <ErrorBoundary title="设计评审面板" compact onDismiss={() => setDesignReviewOpen(false)}><PrototypeDesignReview prototype={selected} node={reviewNode} readOnly={readOnly || isHistoricalPrototype(selected)} onClose={() => setDesignReviewOpen(false)} onPreview={() => dispatch({ type: "openPreview", prototypeId: selected.id })} onSelect={(pageId, nodeId) => { dispatch({ type: "focusPrototype", prototypeId: selected.id }); dispatch({ type: "setActivePage", prototypeId: selected.id, pageId }); if (nodeId !== undefined) dispatch({ type: "selectNode", prototypeId: selected.id, pageId, nodeId, additive: false }); else dispatch({ type: "clearNodeSelection" }); }} onUpdateNode={(fields) => { if (reviewNode !== undefined && reviewPage !== undefined) dispatch({ type: "updateNode", prototypeId: selected.id, pageId: reviewPage.id, nodeId: reviewNode.id, fields }); }} onDeviceFrame={(deviceFrame) => dispatch({ type: "setDeviceFrame", prototypeId: selected.id, deviceFrame })} onUpdateExperience={(experience) => dispatch({ type: "updateUiExperience", prototypeId: selected.id, experience })} /></ErrorBoundary>}
    {collaborationAvailable && state.projectId !== undefined && ((view === "canvas" && commentsOpen) || commentDirty) ? <CanvasCommentsDrawer
      key={state.boardId ?? "canvas-comments"} visible={view === "canvas" && commentsOpen && !placingComment} onDirtyChange={setCommentDirty}
      threads={commentThreads} loadError={commentLoadError} activeThreadId={activeCommentId} pendingAnchor={pendingCommentAnchor}
      canComment={canComment} busy={commentBusy} message={commentMessage} prototypes={state.prototypes} onSelect={handleSelectComment}
      onStartPlacement={() => { setCommentPlacementActive(true); setCommentMessage(undefined); }}
      onCancelPlacement={() => { setCommentPlacementActive(false); setPendingCommentAnchor(undefined); }}
      onCreate={(body, onSaved) => {
        const anchor = pendingCommentAnchor;
        if (anchor === undefined) return;
        runComment("create", () => createCanvasComment(state.projectId!, { anchor, body, idempotencyKey: nextClientId("comment-create") }, state.boardId), onSaved);
      }}
      onReply={(thread, body, onSaved) => runComment(`reply:${thread.threadId}`, () => replyToCanvasComment(state.projectId!, thread.threadId, body, nextClientId("comment-reply"), state.boardId), onSaved)}
      onChangeStatus={(thread) => runComment(`status:${thread.threadId}`, () => changeCanvasCommentStatus(state.projectId!, thread.threadId, thread.status, thread.status === "open" ? "resolved" : "open", nextClientId("comment-status"), state.boardId))}
      onRefresh={() => {
        if (commentBusy !== undefined) return;
        setCommentBusy("refresh");
        setCommentMessage(undefined);
        setCommentLoadError(undefined);
        void refreshComments().finally(() => setCommentBusy(undefined));
      }}
      onClose={() => { setCommentsOpen(false); setCommentPlacementActive(false); }}
    /> : null}
    {collaborationAvailable && view === "canvas" && shareLinksOpen && state.projectId !== undefined ? <ErrorBoundary title="分享链接" compact onDismiss={() => setShareLinksOpen(false)}><ShareLinksDrawer key={state.projectId} projectId={state.projectId} boardId={state.boardId} boardRevision={state.boardRevision} selected={selected} canManage={workspaceAccess?.capabilities.edit === true} onClose={() => setShareLinksOpen(false)} /></ErrorBoundary> : null}
    {collaborationAvailable && membersOpen && state.projectId !== undefined && workspaceAccess?.capabilities.manageMembers === true ? <ProjectMembersDrawer key={state.projectId} projectId={state.projectId} currentActorId={workspaceAccess.actor.actorId} onClose={() => setMembersOpen(false)} /> : null}
    {view !== "canvas" || !boardHistoryOpen || boardHistory === undefined ? null : <ErrorBoundary title="画布历史" compact onDismiss={() => setBoardHistoryOpen(false)}><BoardHistoryDrawer page={visibleBoardHistory} message={boardHistoryMessage} busy={resourceMutationPending || applyingCandidate || boardHistoryLoading || boardHistoryLoadingMore} readOnly={readOnly} onAction={applyBoardHistory} onReload={() => setBoardHistoryReload((value) => value + 1)} onMore={moreBoardHistory} onClose={() => setBoardHistoryOpen(false)} /></ErrorBoundary>}
    {view !== "canvas" || !resourcesOpen || resourceLibrary === undefined ? null : <ErrorBoundary title="项目资源" compact onDismiss={() => setResourcesOpen(false)}><ResourceLibraryDrawer key={resourceFocusRequest?.key ?? "resource-library"} api={resourceLibrary} boardRevision={state.boardRevision} selected={selected} focusRequest={resourceFocusRequest} readOnly={readOnly} busy={resourceMutationPending} onAction={runResourceAction} onPreview={setHistoryPreview} onSceneToPoster={createPosterFromScene} onClose={() => setResourcesOpen(false)} /></ErrorBoundary>}
    {organizerOpen ? <CanvasOrganizerDrawer state={state} pending={canvasOrganizationPending === true} message={canvasOrganizationMessage} dispatch={dispatch} onClose={() => setOrganizerOpen(false)} onOrganize={onOrganizeCanvas} onNavigate={navigateCanvas} /> : null}
    {!serverFeaturesAvailable || view !== "canvas" || !historyOpen || state.projectId === undefined || historyArtifactId === undefined ? null : <ArtifactHistoryDrawer projectId={state.projectId} actorId={workspaceAccess?.actor.actorId} history={visibleHistoryResult?.status === "ready" ? visibleHistoryResult.history : undefined} status={visibleHistoryResult?.status ?? "loading"} message={visibleHistoryResult?.status === "error" ? visibleHistoryResult.message : undefined} selectedRevisionId={selectedHistoryRevisionId} restoreRevisionId={restoreRevisionId} restoreStatus={restoreStatus} restoreMessage={restoreMessage} readOnly={readOnly} onSelect={(revisionId) => { setSelectedHistoryRevisionId(revisionId); setRestoreRevisionId(undefined); setRestoreStatus("idle"); setRestoreMessage(undefined); }} onPreview={(revision) => setHistoryPreview(revision.prototype)} onRequestRestore={(revision) => { setRestoreRevisionId(revision.revisionId); setRestoreStatus("idle"); setRestoreMessage(undefined); }} onCancelRestore={() => { setRestoreRevisionId(undefined); setRestoreStatus("idle"); setRestoreMessage(undefined); }} onConfirmRestore={restoreHistoricalRevision} onReload={() => { setHistoryResult(undefined); setRestoreRevisionId(undefined); setRestoreStatus("idle"); setRestoreMessage(undefined); setHistoryReloadKey((value) => value + 1); }} onClose={() => setHistoryOpen(false)} />}
    {view !== "canvas" ? null : historyPreview !== undefined
      ? <PreviewModal nativePort={nativeArtifacts?.port} prototype={historyPreview} onClose={() => setHistoryPreview(undefined)} />
      : preview === undefined ? null : <PreviewModal nativePort={nativeArtifacts?.port} prototype={preview} onSelectPage={(pageId) => dispatch({ type: "setActivePage", prototypeId: preview.id, pageId })} onEditPage={readOnly ? undefined : (pageId) => { dispatch({ type: "setActivePage", prototypeId: preview.id, pageId }); dispatch({ type: "closePreview" }); setHtmlEditorPrototypeId(preview.id); }} onClose={() => dispatch({ type: "closePreview" })} />}
  </div></HtmlAppEditingProvider>;
}
