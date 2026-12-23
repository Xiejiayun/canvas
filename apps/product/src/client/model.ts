import { DIAGRAM_TYPE_LABELS, buildDemoDiagramDocument, diagramSvgNodeShape, diagramSvgNodeStyle, getDeviceFrame, type DiagramNode as ArtifactDiagramNode, type DiagramType, type UiAction, type UiExperience, type UiInputNode, type UiPage as ArtifactUiPage, type UiPresentation, type UiVisibility } from "@societas/prototype-artifacts/light";
import type { ArtifactReferencePin } from "@societas/project-context";
import type { GenerationInteraction } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "./generation-progress";
import { generationCompletion } from "./generation-completion";
import { deviceFrameSize } from "./device-frame-geometry";
import type { ArtifactDocumentRead, PosterArtifactDocument, SceneArtifactDocument } from "@societas/editable-artifact-contracts/browser";
import { nativeGenerationSize } from "@societas/editable-artifact-contracts/metadata";

export type { DiagramType } from "@societas/prototype-artifacts/light";

export type EntryPreset = "mobile" | "web" | "custom";
export type CustomOutput = "software-diagram" | "blank-canvas" | "custom-size";
export type PrototypeKind = "mobile" | "web" | "diagram" | "blank" | "poster" | "scene" | "unsupported";
export type PrototypeStatus = "generating" | "draft" | "kept" | "failed" | "interrupted";
export type CanvasTool = "select" | "text" | "shape" | "connector" | "asset";
export type PromptScope = "canvas" | "prototype" | "page" | "selection" | "generate-here";
export type GenerationPhase = "understanding" | "structuring" | "validating" | "rendering";
export type GenerationProgressUpdate = GenerationPhase | PrototypeGenerationProgress;
export type GenerationStepStatus = "pending" | "active" | "complete" | "skipped" | "failed";

export function generationInterruptionLabel(prototype: Pick<Prototype, "retainedSubmissionId" | "generationRecovery">): string {
  if (prototype.generationRecovery?.status === "running") return "Checking generation";
  return prototype.retainedSubmissionId !== undefined && prototype.generationRecovery === undefined ? "Submission unconfirmed" : "Generation stopped";
}

export interface GenerationStep {
  id: string;
  label: string;
  status: GenerationStepStatus;
}

export type GenerationPage = NonNullable<PrototypeGenerationProgress["pages"]>[number] & {
  document?: import("@societas/prototype-artifacts").HtmlPrototypeDocument;
};

export function mergeGenerationPages(previous: GenerationPage[] | undefined, progress: PrototypeGenerationProgress): GenerationPage[] | undefined {
  if (progress.pages === undefined) return previous;
  const pages = progress.pages.map((page) => {
    const current = previous?.find((candidate) => candidate.id === page.id);
    const document = progress.pagePreview?.pageId === page.id ? progress.pagePreview.document : current?.document;
    if (current?.title === page.title && current.entrypoint === page.entrypoint && current.status === page.status && current.scope === page.scope && current.document === document) return current;
    return { ...page, ...(document === undefined ? {} : { document }) };
  });
  // A resumed attempt can announce a new plan before it repeats the saved page list.
  for (const page of previous ?? []) if (page.document !== undefined && !pages.some((candidate) => candidate.id === page.id)) pages.push(page);
  return previous?.length === pages.length && pages.every((page, index) => page === previous[index]) ? previous : pages;
}

export function generationStatusForPhase(phase: GenerationPhase): { generationLabel: string } {
  // Lifecycle notifications describe activity, never a model-authored TODO plan.
  if (phase === "validating") return { generationLabel: "Checking the result" };
  if (phase === "rendering") return { generationLabel: "Preparing the canvas" };
  return { generationLabel: "Analyzing your request" };
}

export function generationProgressFields(progress: PrototypeGenerationProgress) {
  const active = progress.steps.find((step) => step.status === "active" || step.status === "failed");
  const completion = generationCompletion(progress);
  return {
    generationSteps: structuredClone(progress.steps),
    generationSources: structuredClone(progress.sources),
    ...(progress.warnings === undefined ? {} : { generationWarnings: structuredClone(progress.warnings) }),
    ...(progress.tools === undefined ? {} : { generationTools: structuredClone(progress.tools) }),
    ...(progress.activity === undefined ? {} : { generationActivity: { ...progress.activity } }),
    generationLabel: completion.kind === "manual" ? completion.label : active?.label ?? progress.steps.find((step) => step.status === "pending")?.label ?? (progress.steps.length === 0 ? "Analyzing your request" : completion.label),
    generationProgress: progress.steps.length === 0 ? 0 : Math.round(progress.steps.filter((step) => step.status === "complete" || step.status === "skipped").length / progress.steps.length * 100),
  };
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface UiNode {
  id: string;
  kind: "container" | "component" | "text" | "image" | "icon" | "shape";
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  color: string;
  fillAuthored?: boolean;
  colorAuthored?: boolean;
  text?: string;
  controlType?: "button" | "input";
  inputLabel?: string;
  inputType?: UiInputNode["inputType"];
  fieldName?: string;
  formId?: string;
  required?: boolean;
  helpText?: string;
  options?: UiInputNode["options"];
  action?: UiAction;
  presentation?: UiPresentation;
  visibleWhen?: UiVisibility;
  fontSize?: number;
  parentId?: string;
  childIds?: string[];
  layout?: "free" | "horizontal" | "vertical";
  gap?: number;
  padding?: number;
  alt?: string;
  assetId?: string;
  borderRadius?: number;
  targetPageId?: string;
  groupId?: string;
  locked?: boolean;
}

export interface UiPage extends Size {
  id: string;
  name: string;
  background: string;
  rootNodeIds?: string[];
  nodes: UiNode[];
  state?: ArtifactUiPage["state"];
}

export type UiNodeEdit = Partial<Pick<UiNode, "text" | "fill" | "color" | "fontSize" | "x" | "y" | "width" | "height" | "inputLabel" | "inputType" | "required" | "helpText" | "targetPageId" | "action" | "presentation">>;

export interface DiagramNode {
  id: string;
  semanticType: ArtifactDiagramNode["type"];
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: "rectangle" | "rounded" | "ellipse" | "diamond" | "database" | "lifeline" | "boundary" | "class" | "actor" | "initial" | "final" | "component" | "artifact" | "device" | "package" | "object" | "port" | "topic" | "document" | "start";
  fill: string;
  stroke: string;
  color: string;
  locked?: boolean;
  groupId?: string;
}

export const canvasLightDiagramNodeStyle = diagramSvgNodeStyle;
export const diagramNodeShape = diagramSvgNodeShape;

export interface DiagramEdge {
  id: string;
  sourceId: string;
  targetId: string;
  kind: "association" | "flow" | "message" | "dependency";
  label?: string;
  dashed?: boolean;
}

interface PrototypeBase {
  sourceFiles?: import("@societas/prototype-artifacts").GeneratedSourceFile[];
  /** Canvas placement identity. Persisted placements use their Board element ID. */
  id: string;
  /** Resource identity; serialized documents keep this as their legacy prototypeId. */
  artifactId: string;
  boardElementId?: string;
  elementRevision?: number;
  /** Old local copies with conflicting Board identities remain local until recovered. */
  placementIdentityUnresolved?: boolean;
  artifactRevisionId?: string;
  artifactHeadRevisionId?: string;
  artifactCreatedAt?: string;
  artifactUpdatedAt?: string;
  generationId?: string;
  generationPlaceholderId?: string;
  /** A transient generation placeholder whose complete request is saved locally. */
  retainedSubmissionId?: string;
  generationRecovery?: {
    intent: string;
    status: "running" | "interrupted" | "failed";
    canResume: boolean;
    hasCheckpoint?: boolean;
    hasNativeDraft?: boolean;
    createdAt: string;
  };
  title: string;
  status: PrototypeStatus;
  x: number;
  y: number;
  version: number;
  locked: boolean;
  frameId?: string;
  bookmarked?: boolean;
  variantOf?: string;
  variantBranchId?: string;
  variantBaseRevisionId?: string;
  variantModelRoute?: { providerId: string; modelId: string; displayName: string };
  generationLabel?: string;
  generationProgress?: number;
  generationSteps?: GenerationStep[];
  generationSources?: PrototypeGenerationProgress["sources"];
  generationWarnings?: PrototypeGenerationProgress["warnings"];
  generationTools?: PrototypeGenerationProgress["tools"];
  generationActivity?: PrototypeGenerationProgress["activity"];
  generationStartedAt?: number;
  generationUpdatedAt?: number;
  /** Temporary surface kind while a placeholder is generating. */
  placeholderKind?: PrototypeKind | DiagramType;
  /** Temporary page previews; replaced by the authoritative artifact at completion. */
  generationPages?: GenerationPage[];
}

interface UiPrototypeBase extends PrototypeBase {
  /** Canonical browser source. Pages are viewport metadata only for HTML Apps. */
  html?: Pick<import("@societas/prototype-artifacts").HtmlPrototypeDocument, "entrypoint" | "files" | "purpose">;
  pages: UiPage[];
  activePageId: string;
  experience?: UiExperience;
  defaultViewport?: Size;
  deviceFrame?: string;
}

export interface MobilePrototype extends UiPrototypeBase {
  kind: "mobile";
}

export interface WebPrototype extends UiPrototypeBase {
  kind: "web";
}

export type UiPrototype = MobilePrototype | WebPrototype;

export interface DiagramPrototype extends PrototypeBase, Size {
  kind: "diagram";
  diagramType: DiagramType;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface BlankPrototype extends PrototypeBase, Size {
  kind: "blank";
  nodes: UiNode[];
}

export interface PosterPrototype extends PrototypeBase, Size { kind: "poster"; document: PosterArtifactDocument }
export interface ScenePrototype extends PrototypeBase, Size { kind: "scene"; document: SceneArtifactDocument }
export interface UnsupportedPrototype extends PrototypeBase, Size { kind: "unsupported"; document: Extract<ArtifactDocumentRead, { status: "unsupported" }> }
export type NativePrototype = PosterPrototype | ScenePrototype;
export type LegacyPrototype = UiPrototype | DiagramPrototype | BlankPrototype;
export type Prototype = LegacyPrototype | NativePrototype | UnsupportedPrototype;

export function isNativePrototype(prototype: Prototype | undefined): prototype is NativePrototype { return prototype?.kind === "poster" || prototype?.kind === "scene"; }
export function isLegacyPrototype(prototype: Prototype): prototype is LegacyPrototype { return prototype.kind === "mobile" || prototype.kind === "web" || prototype.kind === "diagram" || prototype.kind === "blank"; }

export function isHistoricalPrototype(prototype: Prototype | undefined): boolean {
  return prototype?.artifactRevisionId !== undefined && prototype.artifactHeadRevisionId !== undefined && prototype.artifactRevisionId !== prototype.artifactHeadRevisionId;
}

export function isHtmlPrototype(prototype: Prototype | undefined): prototype is UiPrototype & { html: NonNullable<UiPrototype["html"]> } {
  return (prototype?.kind === "web" || prototype?.kind === "mobile") && prototype.html !== undefined;
}

export interface CanvasFrame {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  locked: boolean;
  collapsed: boolean;
  bookmarked: boolean;
  childElementIds: string[];
}

interface CanvasOrganizationRequestBase {
  idempotencyKey: string;
  expectedBoardRevision: number;
  clientTimestamp: string;
}

export type CanvasOrganizationRequest = CanvasOrganizationRequestBase & (
  | { action: "create_frame"; name: string; frame: Point & Size; children: Array<{ elementId: string; x: number; y: number }> }
  | { action: "update_frame"; frameId: string; fields: { name?: string; collapsed?: boolean; bookmarked?: boolean } }
  | { action: "set_bookmark"; elementId: string; bookmarked: boolean }
  | { action: "move_element"; elementId: string; frameId?: string; x: number; y: number; frameWidth?: number; frameHeight?: number }
  | { action: "move_frame"; frameId: string; x: number; y: number }
  | { action: "delete_frame"; frameId: string; children: Array<{ elementId: string; x: number; y: number }> }
);

export interface ConversationEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
  generationProgress?: PrototypeGenerationProgress;
}

export interface WorkspaceSnapshot {
  projectId: string;
  boardId?: string;
  boardRevision?: number;
  contextRevisionId?: string;
  projectName: string;
  intent: string;
  prototypes: Prototype[];
  frames?: CanvasFrame[];
  conversations: ConversationEntry[];
}

type SnapshotPrototypeInput = Prototype extends infer P ? P extends Prototype ? Omit<P, "artifactId"> & { artifactId?: string } : never : never;
export type WorkspaceSnapshotInput = Omit<WorkspaceSnapshot, "prototypes"> & { prototypes: SnapshotPrototypeInput[] };

/** Upgrade stored client snapshots without changing resource or document object IDs. */
export function normalizeWorkspaceSnapshot(snapshot: WorkspaceSnapshotInput): WorkspaceSnapshot {
  const elementCounts = new Map<string, number>();
  for (const prototype of snapshot.prototypes) {
    if (prototype.boardElementId !== undefined) elementCounts.set(prototype.boardElementId, (elementCounts.get(prototype.boardElementId) ?? 0) + 1);
  }
  const used = new Set((snapshot.frames ?? []).map((frame) => frame.id));
  const prototypes = snapshot.prototypes.map((prototype, index): Prototype => {
    const artifactId = prototype.artifactId ?? prototype.id;
    const conflictingElement = prototype.boardElementId !== undefined && elementCounts.get(prototype.boardElementId)! > 1;
    let id = conflictingElement ? prototype.id : prototype.boardElementId ?? prototype.id;
    if (used.has(id)) {
      const base = `local-placement:${encodeURIComponent(artifactId)}:${index}`;
      id = base;
      for (let suffix = 1; used.has(id); suffix += 1) id = `${base}:${suffix}`;
    }
    used.add(id);
    const normalized = { ...prototype, id, artifactId } as Prototype;
    if (conflictingElement) {
      delete normalized.boardElementId;
      delete normalized.elementRevision;
      normalized.placementIdentityUnresolved = true;
    }
    return normalized;
  });
  return { ...snapshot, prototypes };
}

export interface EntryRequest {
  desktopSessionId?: string;
  desktopSubmissionId?: string;
  desktopExpectedAccountId?: string | null;
  onDesktopPrepared?(record: import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord): void | Promise<void>;
  artifactKind?: "poster" | "scene";
  purpose?: "design" | "prototype";
  referenceImages?: import("../shared/generation-images").GenerationImageAttachment[];
  imageReferences?: import("../shared/generation-images").GenerationImageReference[];
  intent: string;
  preset: EntryPreset;
  referenceScenario?: "booking" | "work-items";
  customOutput?: CustomOutput;
  customSize?: Size;
  diagramType?: DiagramType;
  placeholderId: string;
  anchor: Point;
  onProgress?(progress: GenerationProgressUpdate): void;
  onInteraction?(interaction: GenerationInteraction): void;
}

export interface GenerationRequest {
  desktopSessionId?: string;
  desktopSubmissionId?: string;
  desktopExpectedAccountId?: string | null;
  onDesktopPrepared?(record: import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord): void | Promise<void>;
  purpose?: "design" | "prototype";
  referenceImages?: import("../shared/generation-images").GenerationImageAttachment[];
  imageReferences?: import("../shared/generation-images").GenerationImageReference[];
  prompt: string;
  artifactKind?: "mobile" | "web" | "diagram" | "poster" | "scene" | DiagramType;
  scope: PromptScope;
  placeholderId: string;
  anchor: Point;
  currentPrototype?: Prototype;
  pageId?: string;
  selectedNodeIds: string[];
  contextRevisionId?: string;
  artifactReferences?: ArtifactReferencePin[];
  createVariant?: boolean;
  modelId?: string;
  variantBaseRevisionId?: string;
  onProgress?(progress: GenerationProgressUpdate): void;
  onInteraction?(interaction: GenerationInteraction): void;
}

export interface ResumeGenerationRequest {
  generationId: string;
  onProgress?(progress: GenerationProgressUpdate): void;
  onInteraction?(interaction: GenerationInteraction): void;
}

const MOBILE_SIZE: Size = { width: 390, height: 844 };
const WEB_SIZE: Size = { width: 1440, height: 1024 };

function uiNode(id: string, index: number, width: number, pageId: string, nodeCount: number): UiNode {
  const columns = width < 600 ? 2 : 4;
  const gap = width < 600 ? 16 : 24;
  const contentWidth = width - gap * 2;
  const columnWidth = (contentWidth - gap * (columns - 1)) / columns;
  const column = index % columns;
  const row = Math.floor(index / columns);
  const kind: UiNode["kind"] = index === 0
    ? "container"
    : index % 7 === 0
      ? "image"
      : index % 5 === 0
        ? "text"
        : index % 4 === 0
          ? "icon"
          : "component";
  const height = index === 0 ? 76 : kind === "image" ? 126 : kind === "text" ? 42 : 82;
  const targetPageId = index === nodeCount - 1 ? pageId : undefined;
  return {
    id,
    kind,
    label: `${kind} ${index + 1}`,
    x: gap + column * (columnWidth + gap),
    y: 28 + row * 118,
    width: index === 0 ? contentWidth : columnWidth,
    height,
    fill: index === 0 ? "#161b22" : kind === "image" ? "#dce7df" : index % 3 === 0 ? "#e7e0f5" : "#ffffff",
    color: index === 0 ? "#ffffff" : "#1f2933",
    text: kind === "text" || kind === "component" || index === 0 ? `Editable ${kind} ${index + 1}` : undefined,
    borderRadius: kind === "icon" ? 999 : index === 0 ? 18 : 14,
    ...(targetPageId === undefined ? {} : { targetPageId }),
  };
}

function makeUiPage(prefix: string, pageIndex: number, size: Size, nodeCount: number): UiPage {
  const id = `${prefix}:page:${pageIndex + 1}`;
  const nodes = Array.from({ length: nodeCount }, (_, index) =>
    uiNode(`${id}:node:${index + 1}`, index, size.width, id, nodeCount));
  return {
    id,
    name: ["Home", "Explore", "Detail", "Checkout", "Overview", "Analytics", "Settings"][pageIndex] ?? `Page ${pageIndex + 1}`,
    ...size,
    background: pageIndex % 2 === 0 ? "#f8f7f3" : "#f1f4f6",
    nodes,
  };
}

export function createMobilePrototype(id: string, intent: string, anchor: Point, variant = 0, nodeCount = 12): UiPrototype {
  const pages = Array.from({ length: 4 }, (_, index) => makeUiPage(id, index, MOBILE_SIZE, nodeCount));
  const pageTargets = pages.map((page) => page.id);
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const target = pageTargets[(index + 1) % pageTargets.length];
    const action = page?.nodes.at(-1);
    if (action !== undefined && target !== undefined) action.targetPageId = target;
  }
  return {
    id,
    artifactId: id,
    title: variant === 0 ? `Mobile · ${intent.slice(0, 28)}` : `Mobile variant ${variant}`,
    kind: "mobile",
    status: "draft",
    x: anchor.x,
    y: anchor.y,
    version: 1,
    locked: false,
    ...(variant === 0 ? {} : { variantOf: id.split(":variant:")[0] }),
    pages,
    activePageId: pages[0]?.id ?? "",
  };
}

export function createWebPrototype(id: string, intent: string, anchor: Point, variant = 0, nodeCount = 16): UiPrototype {
  const pages = Array.from({ length: 3 }, (_, index) => makeUiPage(id, index + 4, WEB_SIZE, nodeCount));
  const pageTargets = pages.map((page) => page.id);
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const target = pageTargets[(index + 1) % pageTargets.length];
    const action = page?.nodes.at(-1);
    if (action !== undefined && target !== undefined) action.targetPageId = target;
  }
  return {
    id,
    artifactId: id,
    title: variant === 0 ? `Web · ${intent.slice(0, 30)}` : `Web variant ${variant}`,
    kind: "web",
    status: "draft",
    x: anchor.x,
    y: anchor.y,
    version: 1,
    locked: false,
    ...(variant === 0 ? {} : { variantOf: id.split(":variant:")[0] }),
    pages,
    activePageId: pages[0]?.id ?? "",
  };
}

function edge(id: string, sourceId: string, targetId: string, index: number, kind: DiagramEdge["kind"]): DiagramEdge {
  return { id, sourceId, targetId, kind, ...(index % 4 === 0 ? { label: "event" } : {}) };
}

export function createDiagramPrototype(
  id: string,
  intent: string,
  anchor: Point,
  diagramType: DiagramPrototype["diagramType"] = "architecture",
  nodeCount?: number,
  edgeCount?: number,
): DiagramPrototype {
  const template = buildDemoDiagramDocument({
    diagramType,
    prototypeId: id,
    intent,
    now: "1970-01-01T00:00:00.000Z",
  });
  if (template.kind !== "diagram") throw new TypeError(`Expected ${diagramType} diagram content`);
  const templateNodes = template.nodeOrder.map((nodeId) => template.nodes[nodeId]!);
  const resolvedNodeCount = nodeCount ?? templateNodes.length;
  const resolvedEdgeCount = edgeCount ?? template.edgeOrder.length;
  const useTemplateLayout = resolvedNodeCount === templateNodes.length;
  const nodes: DiagramNode[] = Array.from({ length: resolvedNodeCount }, (_, index) => {
    const source = templateNodes[index % templateNodes.length]!;
    const style = canvasLightDiagramNodeStyle(source.type);
    const column = index % 4;
    const row = Math.floor(index / 4);
    return {
      id: `${id}:node:${index + 1}`,
      semanticType: source.type,
      label: index < templateNodes.length ? source.label : `${source.label} ${index + 1}`,
      x: useTemplateLayout ? source.x : 48 + column * 170,
      y: useTemplateLayout ? source.y : 76 + row * 150,
      width: useTemplateLayout ? source.width : diagramType === "sequence" ? 120 : 138,
      height: useTemplateLayout ? source.height : diagramType === "sequence" ? 260 : 76,
      shape: diagramNodeShape(source.type),
      ...style,
    };
  });
  const edges = Array.from({ length: resolvedEdgeCount }, (_, index) => {
    const templateEdgeId = template.edgeOrder[index];
    const templateEdge = templateEdgeId === undefined ? undefined : template.edges[templateEdgeId];
    if (templateEdge !== undefined) {
      return {
        id: `${id}:edge:${index + 1}`,
        sourceId: templateEdge.sourceNodeId,
        targetId: templateEdge.targetNodeId,
        kind: templateEdge.kind,
        ...(templateEdge.label === undefined ? {} : { label: templateEdge.label }),
      };
    }
    const source = nodes[index % nodes.length];
    const target = nodes[(index + 1 + Math.floor(index / nodes.length)) % nodes.length];
    const kind = diagramType === "sequence" || diagramType === "communication" ? "message"
      : diagramType === "flowchart" || diagramType === "activity" || diagramType === "state-machine" ? "flow"
        : diagramType === "architecture" || diagramType === "component" || diagramType === "deployment" || diagramType === "package" ? "dependency"
          : "association";
    return edge(`${id}:edge:${index + 1}`, source?.id ?? "", target?.id ?? "", index, kind);
  });
  const contentBounds = nodes.reduce(
    (bounds, node) => ({ width: Math.max(bounds.width, node.x + node.width + 40), height: Math.max(bounds.height, node.y + node.height + 40) }),
    { width: 960, height: 620 },
  );
  return {
    id,
    artifactId: id,
    title: `${diagramType[0]?.toUpperCase()}${diagramType.slice(1)} · ${intent.slice(0, 26)}`,
    kind: "diagram",
    diagramType,
    status: "draft",
    x: anchor.x,
    y: anchor.y,
    width: useTemplateLayout ? contentBounds.width : 760,
    height: useTemplateLayout ? contentBounds.height : diagramType === "sequence" ? 470 : 520,
    version: 1,
    locked: false,
    nodes,
    edges,
  };
}

export function createBlankPrototype(id: string, intent: string, anchor: Point, size: Size = { width: 900, height: 620 }): BlankPrototype {
  return {
    id,
    artifactId: id,
    title: intent.trim() === "" ? "Blank canvas" : intent.slice(0, 36),
    kind: "blank",
    status: "draft",
    x: anchor.x,
    y: anchor.y,
    ...size,
    version: 1,
    locked: false,
    nodes: [],
  };
}

const PLACEHOLDER_ZH_PREFIX = /^(?:请\s*(?:(?:帮我|给我|为我们)\s*)?|(?:帮我|给我|为我们)\s*|我要\s*|我想\s*|麻烦\s*)?(?:创建|制作|设计|生成|搭建|开发|写|绘制|画|构建)\s*(?:一个|一款|一张|一套|一份|一组|个)?\s*/u;
const PLACEHOLDER_EN_PREFIX = /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?(?:help\s+me\s+)?(?:create|build|design|make|generate|draft|draw|develop|sketch)\s+(?:a|an|the)?\s*/iu;

function defaultSurfaceLabelForKind(kind: PrototypeKind | DiagramType): string {
  if (kind === "mobile") return "Mobile App";
  if (kind === "web") return "Web App";
  if (kind === "blank") return "Canvas";
  if (kind === "poster") return "Poster";
  if (kind === "scene") return "3D Scene";
  if (kind === "unsupported") return "Unsupported document";
  return kind === "diagram" ? "Diagram" : `${DIAGRAM_TYPE_LABELS[kind]} diagram`;
}

export function surfaceKindBadgeLabel(kind: PrototypeKind | DiagramType): string {
  return defaultSurfaceLabelForKind(kind);
}

export function artifactCountLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

export function deriveSurfaceTitleFromIntent(kind: PrototypeKind | DiagramType, intent?: string): string {
  const fallback = defaultSurfaceLabelForKind(kind);
  const raw = intent?.trim() ?? "";
  if (raw === "") return fallback;
  const firstClause = raw.split(/[\r\n，,。；;！!？?]/u, 1)[0]?.trim() ?? "";
  const stripped = firstClause
    .replace(PLACEHOLDER_ZH_PREFIX, "")
    .replace(PLACEHOLDER_EN_PREFIX, "")
    .replace(/^(?:关于|用于|面向)\s*/u, "")
    .trim();
  if (stripped.length < 2) return fallback;
  const formatted = stripped.replace(/\bapp\b/giu, "App");
  return formatted.length > 34 ? `${formatted.slice(0, 33).trimEnd()}…` : formatted;
}

export function generationPlaceholderForKind(kind: PrototypeKind | DiagramType, intent?: string): { label: string; size: Size; kind: PrototypeKind | DiagramType } {
  const label = deriveSurfaceTitleFromIntent(kind, intent);
  if (kind === "mobile") return { label, size: { width: 390, height: 844 }, kind };
  if (kind === "web") return { label, size: { width: 1200, height: 760 }, kind };
  if (kind === "blank") return { label, size: { width: 960, height: 640 }, kind };
  if (kind === "poster" || kind === "scene") return { label, size: nativeGenerationSize(kind), kind };
  if (kind === "unsupported") return { label, size: { width: 720, height: 480 }, kind };
  return { label, size: { width: 1120, height: 640 }, kind };
}

export function createPlaceholder(
  id: string,
  anchor: Point,
  label: string,
  size: Size = { width: 1120, height: 640 },
  placeholderKind?: PrototypeKind | DiagramType,
): BlankPrototype {
  return {
    ...createBlankPrototype(id, label, anchor, size),
    title: label,
    status: "generating",
    generationStartedAt: Date.now(),
    ...(placeholderKind === undefined ? {} : { placeholderKind }),
    ...generationStatusForPhase("understanding"),
  };
}

export function prototypeSize(prototype: Prototype): Size {
  if ((prototype.status === "generating" || prototype.status === "failed" || prototype.status === "interrupted") && prototype.generationPages?.length) {
    return {
      width: prototype.generationPages.reduce((width, page) => width + generationPageSize(prototype, page).width, 0) + (prototype.generationPages.length - 1) * 24 + 32,
      height: Math.max(...prototype.generationPages.map((page) => generationPageSize(prototype, page).height)) + 40 + 32 + (prototype.status === "generating" ? 128 : 56),
    };
  }
  if (prototype.kind !== "mobile" && prototype.kind !== "web") return { width: prototype.width, height: prototype.height };
  if (prototype.html !== undefined && prototype.defaultViewport !== undefined) return deviceFrameSize(prototype.defaultViewport, prototype.deviceFrame);
  if (getDeviceFrame(prototype.deviceFrame) !== undefined) {
    const frames = prototype.pages.map((page) => deviceFrameSize(page, prototype.deviceFrame));
    return {
      width: frames.reduce((sum, frame) => sum + frame.width, 0) + Math.max(0, frames.length - 1) * 32 + 32,
      height: Math.max(...frames.map((frame) => frame.height), 240) + 32,
    };
  }
  const width = prototype.pages.reduce((sum, page) => sum + page.width, 0) + Math.max(0, prototype.pages.length - 1) * 32;
  const height = Math.max(...prototype.pages.map((page) => page.height), 240);
  return { width, height };
}

export function generationPageSize(prototype: Prototype, page: GenerationPage): Size {
  if (page.document !== undefined) return page.document.defaultViewport;
  if (prototype.kind !== "mobile" && prototype.kind !== "web") return { width: prototype.width, height: prototype.height };
  return prototype.defaultViewport ?? { width: prototype.kind === "mobile" ? 390 : 1200, height: prototype.kind === "mobile" ? 844 : 760 };
}

export function countSelectableObjects(prototypes: Prototype[]): number {
  return prototypes.reduce((total, prototype) => {
    if (prototype.kind === "mobile" || prototype.kind === "web") {
      return total + prototype.pages.reduce((pageTotal, page) => pageTotal + page.nodes.length, 0);
    }
    if (prototype.kind === "diagram") return total + prototype.nodes.length + prototype.edges.length;
    return total + (prototype.kind === "blank" ? prototype.nodes.length : 1);
  }, 0);
}

export function createRendererSpikeSnapshot(): WorkspaceSnapshot {
  const prototypes: Prototype[] = [];
  for (let index = 0; index < 4; index += 1) {
    prototypes.push(createMobilePrototype(`spike:mobile:${index + 1}`, "Marketplace discovery", { x: index * 1750, y: 0 }, index, 15));
  }
  for (let index = 0; index < 3; index += 1) {
    prototypes.push(createWebPrototype(`spike:web:${index + 1}`, "Operations intelligence", { x: index * 4650, y: 1250 }, index, 20));
  }
  prototypes.push(createDiagramPrototype("spike:architecture", "Platform architecture", { x: 0, y: 2600 }, "architecture", 18, 18));
  prototypes.push(createDiagramPrototype("spike:flowchart", "Checkout flow", { x: 900, y: 2600 }, "flowchart", 12, 14));
  prototypes.push(createDiagramPrototype("spike:sequence", "Generation sequence", { x: 1800, y: 2600 }, "sequence", 6, 12));
  return {
    projectId: "project:renderer-spike",
    projectName: "A24 renderer gate · 10 prototypes / 500 objects",
    intent: "Deterministic renderer performance fixture",
    prototypes,
    conversations: [{
      id: "conversation:spike",
      role: "system",
      text: `Renderer fixture ready: ${prototypes.length} prototypes and ${countSelectableObjects(prototypes)} selectable objects.`,
      createdAt: "2026-07-17T00:00:00.000Z",
    }],
  };
}
