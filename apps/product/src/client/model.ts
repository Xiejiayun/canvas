export type EntryPreset = "mobile" | "web" | "custom";
export type CustomOutput = "software-diagram" | "blank-canvas" | "custom-size";
export type PrototypeKind = "mobile" | "web" | "diagram" | "blank";
export type PrototypeStatus = "generating" | "draft" | "kept" | "failed" | "interrupted";
export type PanelMode = "prompt" | "tools" | "prototypes" | "assets" | "layers" | "properties" | "history";
export type CanvasTool = "select" | "text" | "shape" | "connector" | "asset";
export type PromptScope = "canvas" | "prototype" | "page" | "selection" | "generate-here";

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
  text?: string;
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
}

export interface DiagramNode {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape: "rectangle" | "rounded" | "ellipse" | "diamond" | "lifeline";
  fill: string;
  color: string;
  locked?: boolean;
  groupId?: string;
}

export interface DiagramEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label?: string;
  dashed?: boolean;
}

interface PrototypeBase {
  id: string;
  artifactRevisionId?: string;
  generationId?: string;
  title: string;
  status: PrototypeStatus;
  x: number;
  y: number;
  version: number;
  locked: boolean;
  variantOf?: string;
  generationLabel?: string;
}

interface UiPrototypeBase extends PrototypeBase {
  pages: UiPage[];
  activePageId: string;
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
  diagramType: "architecture" | "flowchart" | "sequence";
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface BlankPrototype extends PrototypeBase, Size {
  kind: "blank";
  nodes: UiNode[];
}

export type Prototype = UiPrototype | DiagramPrototype | BlankPrototype;

export interface ConversationEntry {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
}

export interface WorkspaceSnapshot {
  projectId: string;
  projectName: string;
  intent: string;
  prototypes: Prototype[];
  conversations: ConversationEntry[];
}

export interface EntryRequest {
  intent: string;
  preset: EntryPreset;
  customOutput?: CustomOutput;
  customSize?: Size;
  diagramType?: "architecture" | "flowchart" | "sequence";
  placeholderId: string;
  anchor: Point;
}

export interface GenerationRequest {
  prompt: string;
  scope: PromptScope;
  placeholderId: string;
  anchor: Point;
  currentPrototype?: Prototype;
  selectedNodeIds: string[];
  createVariant?: boolean;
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

function edge(id: string, sourceId: string, targetId: string, index: number): DiagramEdge {
  return { id, sourceId, targetId, ...(index % 4 === 0 ? { label: "event" } : {}), ...(index % 5 === 0 ? { dashed: true } : {}) };
}

export function createDiagramPrototype(
  id: string,
  intent: string,
  anchor: Point,
  diagramType: DiagramPrototype["diagramType"] = "architecture",
  nodeCount = 8,
  edgeCount = 9,
): DiagramPrototype {
  const nodes: DiagramNode[] = Array.from({ length: nodeCount }, (_, index) => {
    const column = index % 4;
    const row = Math.floor(index / 4);
    return {
      id: `${id}:node:${index + 1}`,
      label: diagramType === "sequence" ? `Service ${index + 1}` : `${intent.slice(0, 16)} ${index + 1}`,
      x: 48 + column * 170,
      y: 76 + row * 150,
      width: diagramType === "sequence" ? 120 : 138,
      height: diagramType === "sequence" ? 260 : 76,
      shape: diagramType === "sequence" ? "lifeline" : index % 5 === 0 ? "diamond" : "rounded",
      fill: index % 3 === 0 ? "#dce7df" : index % 3 === 1 ? "#eee5d8" : "#e5e1f4",
      color: "#1f2933",
    };
  });
  const edges = Array.from({ length: edgeCount }, (_, index) => {
    const source = nodes[index % nodes.length];
    const target = nodes[(index + 1 + Math.floor(index / nodes.length)) % nodes.length];
    return edge(`${id}:edge:${index + 1}`, source?.id ?? "", target?.id ?? "", index);
  });
  return {
    id,
    title: `${diagramType[0]?.toUpperCase()}${diagramType.slice(1)} · ${intent.slice(0, 26)}`,
    kind: "diagram",
    diagramType,
    status: "draft",
    x: anchor.x,
    y: anchor.y,
    width: 760,
    height: diagramType === "sequence" ? 470 : 520,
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
    generationLabel: "Building structured draft…",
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
