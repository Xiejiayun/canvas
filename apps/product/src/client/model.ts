import { generateDemoPrototype, type DiagramNode as ArtifactDiagramNode, type DiagramType, type UiAction, type UiExperience, type UiInputNode, type UiPage as ArtifactUiPage, type UiPresentation, type UiVisibility } from "@societas/prototype-artifacts";
import type { ArtifactReferencePin } from "@societas/project-context";
import type { PrototypeGenerationProgress } from "./generation-progress";

export type { DiagramType } from "@societas/prototype-artifacts";

export type EntryPreset = "mobile" | "web" | "custom";
export type CustomOutput = "software-diagram" | "blank-canvas" | "custom-size";
export type PrototypeKind = "mobile" | "web" | "diagram" | "blank";
export type PrototypeStatus = "generating" | "draft" | "kept" | "failed" | "interrupted";
export type CanvasTool = "select" | "text" | "shape" | "connector" | "asset";
export type PromptScope = "canvas" | "prototype" | "page" | "selection" | "generate-here";
export type GenerationPhase = "understanding" | "structuring" | "validating" | "rendering";
export type GenerationProgressUpdate = GenerationPhase | PrototypeGenerationProgress;
export type GenerationStepStatus = "pending" | "active" | "complete" | "failed";

export interface GenerationStep {
  id: string;
  label: string;
  status: GenerationStepStatus;
}

const GENERATION_PHASES: Array<{ id: GenerationPhase; label: string; progress: number }> = [
  { id: "understanding", label: "Understanding the request", progress: 10 },
  { id: "structuring", label: "Structuring editable content", progress: 45 },
  { id: "validating", label: "Validating generated content", progress: 75 },
  { id: "rendering", label: "Rendering the editable canvas", progress: 92 },
];

export function generationProgressForPhase(phase: GenerationPhase): { generationLabel: string; generationProgress: number; generationSteps: GenerationStep[] } {
  const activeIndex = GENERATION_PHASES.findIndex((item) => item.id === phase);
  const active = GENERATION_PHASES[activeIndex] ?? GENERATION_PHASES[0]!;
  return {
    generationLabel: active.label,
    generationProgress: active.progress,
    generationSteps: GENERATION_PHASES.map((item, index) => ({
      id: item.id,
      label: item.label,
      status: index < activeIndex ? "complete" : index === activeIndex ? "active" : "pending",
    })),
  };
}

export function generationProgressFields(progress: PrototypeGenerationProgress) {
  const active = progress.steps.find((step) => step.status === "active" || step.status === "failed");
  return {
    generationSteps: structuredClone(progress.steps),
    generationSources: structuredClone(progress.sources),
    generationLabel: active?.label ?? progress.steps.find((step) => step.status === "pending")?.label ?? (progress.steps.length === 0 ? "Planning the request" : "Completed"),
    generationProgress: progress.steps.length === 0 ? 0 : Math.round(progress.steps.filter((step) => step.status === "complete").length / progress.steps.length * 100),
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

export function canvasLightDiagramNodeStyle(type: ArtifactDiagramNode["type"]): { fill: string; stroke: string; color: string } {
  if (type === "boundary") return { fill: "#f8fafc", stroke: "#cbd5e1", color: "#64748b" };
  if (type === "client" || type === "actor" || type === "use-case") return { fill: "#eff6ff", stroke: "#93c5fd", color: "#172033" };
  if (type === "web-app" || type === "lifeline" || type === "communication-lifeline") return { fill: "#f0fdfa", stroke: "#5eead4", color: "#172033" };
  if (type === "api-gateway" || type === "component" || type === "provided-interface" || type === "required-interface") return { fill: "#faf5ff", stroke: "#d8b4fe", color: "#172033" };
  if (type === "service" || type === "action" || type === "state" || type === "deployed-component" || type === "process") return { fill: "#f0fdf4", stroke: "#86efac", color: "#172033" };
  if (type === "database" || type === "object-node") return { fill: "#fff1f2", stroke: "#f9a8d4", color: "#172033" };
  if (type === "cache" || type === "package" || type === "model-package") return { fill: "#fffbeb", stroke: "#fcd34d", color: "#172033" };
  if (type === "queue" || type === "decision" || type === "decision-node" || type === "choice-pseudostate") return { fill: "#fff7ed", stroke: "#fdba74", color: "#172033" };
  if (type === "root-topic") return { fill: "#fff7ed", stroke: "#fb923c", color: "#7c2d12" };
  if (type === "topic" || type === "insight") return { fill: "#eff6ff", stroke: "#93c5fd", color: "#1e3a8a" };
  if (type === "subtopic" || type === "tag") return { fill: "#ffffff", stroke: "#cbd5e1", color: "#334155" };
  if (type === "initial-node" || type === "activity-final" || type === "initial-state" || type === "final-state") return { fill: "#334155", stroke: "#334155", color: "#334155" };
  if (type === "device" || type === "execution-environment" || type === "deployment-artifact" || type === "artifact") return { fill: "#f8fafc", stroke: "#94a3b8", color: "#172033" };
  if (type === "component-port" || type === "composite-port") return { fill: "#ffffff", stroke: "#64748b", color: "#334155" };
  return { fill: "#ffffff", stroke: "#cbd5e1", color: "#172033" };
}

export function diagramNodeShape(type: ArtifactDiagramNode["type"]): DiagramNode["shape"] {
  if (type === "lifeline") return "lifeline";
  if (type === "boundary") return "boundary";
  if (type === "class" || type === "interface" || type === "enumeration" || type === "communication-lifeline") return "class";
  if (type === "actor") return "actor";
  if (type === "initial-node" || type === "initial-state") return "initial";
  if (type === "activity-final" || type === "final-state") return "final";
  if (type === "decision" || type === "decision-node" || type === "merge-node" || type === "choice-pseudostate") return "diamond";
  if (type === "use-case" || type === "provided-interface" || type === "required-interface") return "ellipse";
  if (type === "component") return "component";
  if (type === "artifact" || type === "deployment-artifact") return "artifact";
  if (type === "device") return "device";
  if (type === "package" || type === "model-package") return "package";
  if (type === "object-instance" || type === "anonymous-object") return "object";
  if (type === "component-port" || type === "composite-port") return "port";
  if (type === "root-topic" || type === "topic" || type === "subtopic" || type === "insight" || type === "tag") return "topic";
  if (type === "document") return "document";
  if (type === "start") return "start";
  if (type === "database") return "database";
  if (type === "box") return "rectangle";
  return "rounded";
}

export interface DiagramEdge {
  id: string;
  sourceId: string;
  targetId: string;
  kind: "association" | "flow" | "message" | "dependency";
  label?: string;
  dashed?: boolean;
}

interface PrototypeBase {
  id: string;
  boardElementId?: string;
  artifactRevisionId?: string;
  artifactCreatedAt?: string;
  artifactUpdatedAt?: string;
  generationId?: string;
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
}

interface UiPrototypeBase extends PrototypeBase {
  pages: UiPage[];
  activePageId: string;
  experience?: UiExperience;
  defaultViewport?: Size;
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

export type Prototype = UiPrototype | DiagramPrototype | BlankPrototype;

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

export interface EntryRequest {
  intent: string;
  preset: EntryPreset;
  referenceScenario?: "booking" | "work-items";
  customOutput?: CustomOutput;
  customSize?: Size;
  diagramType?: DiagramType;
  placeholderId: string;
  anchor: Point;
  onProgress?(progress: GenerationProgressUpdate): void;
}

export interface GenerationRequest {
  prompt: string;
  scope: PromptScope;
  placeholderId: string;
  anchor: Point;
  currentPrototype?: Prototype;
  selectedNodeIds: string[];
  contextRevisionId?: string;
  artifactReferences?: ArtifactReferencePin[];
  createVariant?: boolean;
  modelId?: string;
  variantBaseRevisionId?: string;
  onProgress?(progress: GenerationProgressUpdate): void;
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
  const template = generateDemoPrototype({
    kind: diagramType,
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

export function createPlaceholder(id: string, anchor: Point, label: string): BlankPrototype {
  return {
    ...createBlankPrototype(id, label, anchor, { width: 480, height: 320 }),
    title: label,
    status: "generating",
    ...generationProgressForPhase("understanding"),
  };
}

export function prototypeSize(prototype: Prototype): Size {
  if (prototype.kind === "diagram" || prototype.kind === "blank") return { width: prototype.width, height: prototype.height };
  const width = prototype.pages.reduce((sum, page) => sum + page.width, 0) + Math.max(0, prototype.pages.length - 1) * 32;
  const height = Math.max(...prototype.pages.map((page) => page.height), 240);
  return { width, height };
}

export function countSelectableObjects(prototypes: Prototype[]): number {
  return prototypes.reduce((total, prototype) => {
    if (prototype.kind === "mobile" || prototype.kind === "web") {
      return total + prototype.pages.reduce((pageTotal, page) => pageTotal + page.nodes.length, 0);
    }
    if (prototype.kind === "diagram") return total + prototype.nodes.length + prototype.edges.length;
    return total + prototype.nodes.length;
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
