import type {
  DiagramEdge,
  DiagramNode,
  DiagramPrototypeDocument,
  PrototypeArtifactDocument,
  UiNode,
  UiPage,
  UiPrototypeDocument,
} from "./contracts.js";
import { validatePrototypeArtifactDocument } from "./validation.js";

export type DemoGenerationKind = "mobile" | "web" | "architecture" | "flowchart" | "sequence" | "blank";

export interface DemoGenerationInput {
  kind: DemoGenerationKind;
  prototypeId: string;
  intent: string;
  now: string;
}

function title(intent: string, fallback: string): string {
  const normalized = intent.trim().replaceAll(/\s+/g, " ");
  return normalized.length === 0 ? fallback : normalized.slice(0, 56);
}

function page(
  prototypeId: string,
  pageName: string,
  index: number,
  size: { width: number; height: number },
  nextPageId?: string,
): UiPage {
  const pageId = `${prototypeId}:page:${index}`;
  const rootId = `${pageId}:root`;
  const headingId = `${pageId}:heading`;
  const copyId = `${pageId}:copy`;
  const buttonId = `${pageId}:button`;
  const nodes: Record<string, UiNode> = {
    [rootId]: {
      id: rootId,
      type: "container",
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      layout: "vertical",
      childIds: [headingId, copyId, buttonId],
      fill: index % 2 === 0 ? "#f8fafc" : "#eef2ff",
      gap: 20,
      padding: 28,
    },
    [headingId]: {
      id: headingId,
      type: "text",
      parentId: rootId,
      x: 28,
      y: 32,
      width: size.width - 56,
      height: 54,
      text: pageName,
      fontSize: 32,
      color: "#111827",
    },
    [copyId]: {
      id: copyId,
      type: "text",
      parentId: rootId,
      x: 28,
      y: 112,
      width: size.width - 56,
      height: 96,
      text: `Editable content for ${pageName}`,
      fontSize: 17,
      color: "#475569",
    },
    [buttonId]: {
      id: buttonId,
      type: "button",
      parentId: rootId,
      x: 28,
      y: size.height - 92,
      width: Math.min(220, size.width - 56),
      height: 48,
      label: nextPageId === undefined ? "Done" : "Continue",
      ...(nextPageId === undefined ? {} : { navigateToPageId: nextPageId }),
    },
  };
  return { id: pageId, name: pageName, width: size.width, height: size.height, rootNodeIds: [rootId], nodes };
}

function uiDocument(input: DemoGenerationInput, preset: "mobile" | "web"): UiPrototypeDocument {
  const size = preset === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 1024 };
  const names = preset === "mobile" ? ["Home", "Insights", "Settings"] : ["Dashboard", "Projects", "Settings"];
  const pageIds = names.map((_, index) => `${input.prototypeId}:page:${index + 1}`);
  const pages = Object.fromEntries(names.map((name, index) => {
    const result = page(input.prototypeId, name, index + 1, size, pageIds[index + 1]);
    return [result.id, result];
  }));
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: input.prototypeId,
    name: title(input.intent, preset === "mobile" ? "Mobile App" : "Web App"),
    preset,
    defaultViewport: size,
    pageOrder: pageIds,
    pages,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function diagramDocument(input: DemoGenerationInput, diagramType: "architecture" | "flowchart" | "sequence"): DiagramPrototypeDocument {
  const nodeIds = [1, 2, 3, 4].map((value) => `${input.prototypeId}:node:${value}`);
  const sequence = diagramType === "sequence";
  const nodeType: DiagramNode["type"] = sequence ? "lifeline" : diagramType === "architecture" ? "service" : "box";
  const labels = sequence ? ["User", "Web App", "API", "Database"] : diagramType === "architecture" ? ["Client", "Gateway", "Service", "Database"] : ["Start", "Review", "Approve", "Complete"];
  const nodes: Record<string, DiagramNode> = Object.fromEntries(nodeIds.map((id, index) => [id, {
    id,
    type: nodeType,
    label: labels[index] ?? `Node ${index + 1}`,
    x: 80 + index * 220,
    y: sequence ? 60 : 80 + (index % 2) * 180,
    width: sequence ? 120 : 160,
    height: sequence ? 420 : 80,
  }]));
  const edgeIds = [1, 2, 3].map((value) => `${input.prototypeId}:edge:${value}`);
  const edges: Record<string, DiagramEdge> = Object.fromEntries(edgeIds.map((id, index) => [id, {
    id,
    sourceNodeId: nodeIds[index]!,
    targetNodeId: nodeIds[index + 1]!,
    kind: sequence ? "message" : diagramType === "architecture" ? "dependency" : "flow",
    label: sequence ? `Step ${index + 1}` : `Flow ${index + 1}`,
  }]));
  return {
    schemaVersion: 1,
    kind: "diagram",
    prototypeId: input.prototypeId,
    name: title(input.intent, `${diagramType} diagram`),
    diagramType,
    nodeOrder: nodeIds,
    nodes,
    edgeOrder: edgeIds,
    edges,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function generateDemoPrototype(input: DemoGenerationInput): PrototypeArtifactDocument {
  if (input.prototypeId.length === 0 || input.now.length === 0) throw new TypeError("prototypeId and now are required");
  let document: PrototypeArtifactDocument;
  if (input.kind === "mobile" || input.kind === "web") document = uiDocument(input, input.kind);
  else if (input.kind === "architecture" || input.kind === "flowchart" || input.kind === "sequence") document = diagramDocument(input, input.kind);
  else document = {
    schemaVersion: 1,
    kind: "blank",
    prototypeId: input.prototypeId,
    name: title(input.intent, "Blank Canvas"),
    createdAt: input.now,
    updatedAt: input.now,
  };
  validatePrototypeArtifactDocument(document);
  return document;
}
