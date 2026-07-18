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
  intentName: string,
  nextPageId?: string,
): UiPage {
  const pageId = `${prototypeId}:page:${index}`;
  const rootId = `${pageId}:root`;
  const eyebrowId = `${pageId}:eyebrow`;
  const headingId = `${pageId}:heading`;
  const copyId = `${pageId}:copy`;
  const imageId = `${pageId}:image`;
  const primaryCardId = `${pageId}:card:primary`;
  const primaryTitleId = `${pageId}:card:primary:title`;
  const primaryMetaId = `${pageId}:card:primary:meta`;
  const secondaryCardId = `${pageId}:card:secondary`;
  const secondaryTitleId = `${pageId}:card:secondary:title`;
  const secondaryMetaId = `${pageId}:card:secondary:meta`;
  const inputId = `${pageId}:input`;
  const buttonId = `${pageId}:button`;
  const mobile = size.width < 600;
  const childIds = [eyebrowId, headingId, copyId, imageId, primaryCardId, secondaryCardId, inputId, buttonId];
  const nodes: Record<string, UiNode> = {
    [rootId]: {
      id: rootId,
      type: "container",
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      layout: "free",
      childIds,
      fill: index % 2 === 0 ? "#f5f7ff" : "#f7f6fb",
      gap: 16,
      padding: mobile ? 28 : 40,
    },
    [eyebrowId]: {
      id: eyebrowId,
      type: "text",
      parentId: rootId,
      x: mobile ? 28 : 260,
      y: mobile ? 70 : 70,
      width: mobile ? size.width - 56 : 720,
      height: 24,
      text: mobile ? "PERSONAL WORKSPACE" : "TEAM WORKSPACE",
      fontSize: 12,
      color: "#6b5ce7",
    },
    [headingId]: {
      id: headingId,
      type: "text",
      parentId: rootId,
      x: mobile ? 28 : 260,
      y: mobile ? 104 : 100,
      width: mobile ? size.width - 56 : 760,
      height: mobile ? 64 : 58,
      text: mobile ? `${pageName} at a glance` : `${pageName} workspace`,
      fontSize: mobile ? 30 : 34,
      color: "#202432",
    },
    [copyId]: {
      id: copyId,
      type: "text",
      parentId: rootId,
      x: mobile ? 28 : 260,
      y: mobile ? 176 : 164,
      width: mobile ? size.width - 56 : 720,
      height: mobile ? 64 : 52,
      text: `${intentName} brings the most important ${pageName.toLowerCase()} decisions into one editable surface.`,
      fontSize: mobile ? 16 : 18,
      color: "#5f6675",
    },
    [imageId]: {
      id: imageId,
      type: "image",
      parentId: rootId,
      x: mobile ? 28 : 260,
      y: mobile ? 244 : 380,
      width: mobile ? size.width - 56 : 760,
      height: mobile ? 132 : 330,
      alt: `${intentName} ${pageName.toLowerCase()} visual summary`,
    },
    [primaryCardId]: {
      id: primaryCardId,
      type: "container",
      parentId: rootId,
      x: mobile ? 28 : 260,
      y: mobile ? 400 : 230,
      width: mobile ? 160 : 230,
      height: mobile ? 136 : 116,
      layout: "vertical",
      childIds: [primaryTitleId, primaryMetaId],
      fill: "#ffffff",
      gap: 8,
      padding: 16,
    },
    [primaryTitleId]: {
      id: primaryTitleId,
      type: "text",
      parentId: primaryCardId,
      x: mobile ? 44 : 280,
      y: mobile ? 418 : 248,
      width: mobile ? 128 : 190,
      height: mobile ? 42 : 30,
      text: `${pageName} ${index % 2 === 0 ? "momentum" : "progress"}`,
      fontSize: 17,
      color: "#242938",
    },
    [primaryMetaId]: {
      id: primaryMetaId,
      type: "text",
      parentId: primaryCardId,
      x: mobile ? 44 : 280,
      y: mobile ? 466 : 286,
      width: mobile ? 128 : 190,
      height: mobile ? 42 : 34,
      text: `${intentName.slice(0, 28)} · ${72 + index * 4}% on track`,
      fontSize: 13,
      color: "#717888",
    },
    [secondaryCardId]: {
      id: secondaryCardId,
      type: "container",
      parentId: rootId,
      x: mobile ? 202 : 520,
      y: mobile ? 400 : 230,
      width: mobile ? 160 : 230,
      height: mobile ? 136 : 116,
      layout: "vertical",
      childIds: [secondaryTitleId, secondaryMetaId],
      fill: index % 2 === 0 ? "#eeeaff" : "#e8f3ef",
      gap: 8,
      padding: 16,
    },
    [secondaryTitleId]: {
      id: secondaryTitleId,
      type: "text",
      parentId: secondaryCardId,
      x: mobile ? 218 : 540,
      y: mobile ? 418 : 248,
      width: mobile ? 128 : 190,
      height: mobile ? 42 : 30,
      text: index % 2 === 0 ? "Next focus" : `${pageName} highlights`,
      fontSize: 17,
      color: "#242938",
    },
    [secondaryMetaId]: {
      id: secondaryMetaId,
      type: "text",
      parentId: secondaryCardId,
      x: mobile ? 218 : 540,
      y: mobile ? 466 : 286,
      width: mobile ? 128 : 190,
      height: mobile ? 42 : 34,
      text: `${3 + index} items ready`,
      fontSize: 13,
      color: "#717888",
    },
    [inputId]: {
      id: inputId,
      type: "input",
      parentId: rootId,
      x: mobile ? 28 : 1070,
      y: mobile ? 564 : 230,
      width: mobile ? size.width - 56 : 330,
      height: mobile ? 48 : 52,
      placeholder: `Search ${pageName.toLowerCase()}`,
    },
    [buttonId]: {
      id: buttonId,
      type: "button",
      parentId: rootId,
      x: mobile ? 28 : 1070,
      y: mobile ? size.height - 84 : 760,
      width: mobile ? size.width - 56 : 220,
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
  const intentName = title(input.intent, preset === "mobile" ? "Mobile App" : "Web App");
  const pageIds = names.map((_, index) => `${input.prototypeId}:page:${index + 1}`);
  const pages = Object.fromEntries(names.map((name, index) => {
    const result = page(input.prototypeId, name, index + 1, size, intentName, pageIds[index + 1]);
    return [result.id, result];
  }));
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: input.prototypeId,
    name: intentName,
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
