import type {
  DiagramEdge,
  DiagramNode,
  DiagramPrototypeDocument,
  DiagramType,
  PrototypeArtifactDocument,
  UiNode,
  UiPage,
  UiPrototypeDocument,
} from "./contracts.js";
import { isDiagramType } from "./diagram-types.js";
import { validatePrototypeArtifactDocument } from "./validation.js";

export type DemoGenerationKind = "mobile" | "web" | "diagram" | DiagramType | "blank";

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

interface DiagramTemplate {
  nodes: ReadonlyArray<readonly [DiagramNode["type"], string, number, number, number?, number?]>;
  edges: ReadonlyArray<readonly [number, number, DiagramEdge["kind"], string]>;
}

const DIAGRAM_TEMPLATES: Record<DiagramType, DiagramTemplate> = {
  architecture: {
    nodes: [
      ["boundary", "EXPERIENCE", 30, 56, 230, 440],
      ["boundary", "APPLICATION BACKEND", 300, 56, 330, 440],
      ["boundary", "DATA + INTEGRATIONS", 670, 56, 250, 440],
      ["web-app", "Canvas Web App\nReact UI", 60, 214, 170, 86],
      ["api-gateway", "API Gateway\nAuth + routing", 340, 142, 190, 86],
      ["service", "Agent Runtime\nGenerate CanvasIR", 340, 326, 190, 86],
      ["database", "Project Store\nCanvasIR + versions", 710, 142, 180, 86],
      ["queue", "Export Queue\nSVG + PNG", 710, 326, 180, 86],
    ],
    edges: [[3, 4, "dependency", "API calls"], [4, 5, "dependency", "run skill"], [4, 6, "dependency", "save CanvasIR"], [5, 7, "dependency", "export job"]],
  },
  class: {
    nodes: [
      ["class", "Customer\n+ id: UUID\n+ placeOrder(): Order", 70, 100, 200, 150],
      ["class", "Order\n+ number: String\n+ total(): Money", 350, 100, 200, 150],
      ["class", "LineItem\n+ quantity: Int\n+ subtotal(): Money", 350, 330, 200, 150],
      ["class", "Product\n+ sku: String\n+ price: Money", 650, 330, 200, 150],
    ],
    edges: [[0, 1, "association", "places 1..*"], [1, 2, "association", "contains 1..*"], [2, 3, "association", "references 1"]],
  },
  activity: {
    nodes: [["initial-node", "Start", 70, 240, 64, 64], ["action", "Review order", 190, 220, 170, 82], ["decision-node", "Order valid?", 430, 210, 110, 110], ["action", "Fulfill order", 620, 130, 170, 82], ["action", "Request correction", 620, 340, 170, 82], ["activity-final", "Complete", 850, 240, 64, 64]],
    edges: [[0, 1, "flow", "submit"], [1, 2, "flow", "reviewed"], [2, 3, "flow", "[valid]"], [2, 4, "flow", "[invalid]"], [3, 5, "flow", "done"], [4, 5, "flow", "closed"]],
  },
  "state-machine": {
    nodes: [["initial-state", "Start", 60, 245, 60, 60], ["state", "Created\nentry / open order", 180, 220, 170, 100], ["state", "Paid\ndo / reserve stock", 410, 220, 170, 100], ["state", "Fulfilled\nexit / notify buyer", 640, 220, 180, 100], ["final-state", "Closed", 870, 245, 60, 60]],
    edges: [[0, 1, "flow", "create"], [1, 2, "flow", "paymentReceived"], [2, 3, "flow", "dispatch"], [3, 4, "flow", "deliveryConfirmed"]],
  },
  "use-case": {
    nodes: [["boundary", "COMMERCE SYSTEM", 250, 55, 480, 470], ["actor", "Customer", 60, 205, 120, 160], ["use-case", "Browse catalog", 350, 135, 210, 78], ["use-case", "Place order", 350, 265, 210, 78], ["use-case", "Authorize payment", 350, 395, 210, 78], ["actor", "Payment gateway", 790, 300, 130, 160]],
    edges: [[1, 2, "association", "uses"], [1, 3, "association", "uses"], [3, 4, "dependency", "«include»"], [5, 4, "association", "supports"]],
  },
  component: {
    nodes: [["component", "Web App\n«component»", 80, 210, 190, 100], ["component", "Checkout API\n«component»", 350, 210, 190, 100], ["component", "Inventory\n«component»", 650, 100, 190, 100], ["component", "Payment Adapter\n«component»", 650, 330, 190, 100]],
    edges: [[0, 1, "dependency", "REST"], [1, 2, "dependency", "reserve"], [1, 3, "dependency", "charge"]],
  },
  deployment: {
    nodes: [["device", "Browser Device\n«device»", 60, 90, 190, 100], ["device", "Cloud Node\n«device»", 330, 90, 230, 120], ["execution-environment", "Node Runtime\n«execution environment»", 350, 270, 190, 100], ["deployment-artifact", "canvas-app.js\n«artifact»", 640, 120, 180, 100], ["deployed-component", "Canvas Service\n«component»", 640, 300, 180, 100], ["database", "Project Database", 850, 300, 120, 100]],
    edges: [[0, 1, "dependency", "HTTPS"], [1, 2, "dependency", "hosts"], [3, 2, "dependency", "«deploy»"], [3, 4, "dependency", "«manifest»"], [4, 5, "dependency", "SQL"]],
  },
  object: {
    nodes: [["object-instance", "customer : Customer\nid = C-102", 70, 110, 200, 120], ["object-instance", "cart : ShoppingCart\nstatus = active", 350, 110, 210, 120], ["object-instance", "item : LineItem\nquantity = 2", 350, 330, 210, 120], ["object-instance", "product : Product\nsku = P-42", 650, 330, 210, 120]],
    edges: [[0, 1, "association", "owns"], [1, 2, "association", "contains"], [2, 3, "association", "product"]],
  },
  package: {
    nodes: [["model-package", "Commerce\n«model»", 70, 210, 200, 120], ["package", "Ordering\nOrder · LineItem", 350, 210, 200, 120], ["package", "Inventory\nStock · Reservation", 650, 90, 200, 120], ["package", "Payments\nCharge · Refund", 650, 350, 200, 120]],
    edges: [[0, 1, "dependency", "imports"], [1, 2, "dependency", "imports"], [1, 3, "dependency", "imports"]],
  },
  "composite-structure": {
    nodes: [["boundary", "CHECKOUT CONTROLLER", 80, 65, 800, 440], ["part", "order : OrderPart", 180, 180, 180, 100], ["part", "stock : InventoryPart", 470, 120, 190, 100], ["part", "payment : PaymentPart", 470, 340, 190, 100], ["composite-port", "reserve", 365, 145, 28, 28], ["composite-port", "pay", 365, 365, 28, 28]],
    edges: [[1, 4, "association", "delegation"], [4, 2, "association", "reserve"], [1, 5, "association", "delegation"], [5, 3, "association", "pay"]],
  },
  communication: {
    nodes: [["communication-lifeline", "customer : Customer", 80, 100, 190, 80], ["communication-lifeline", "web : WebApp", 390, 70, 190, 80], ["communication-lifeline", "checkout : CheckoutAPI", 390, 360, 210, 80], ["communication-lifeline", "payment : PaymentService", 700, 220, 220, 80]],
    edges: [[0, 1, "message", "1: checkout()"], [1, 2, "message", "1.1: createOrder()"], [2, 3, "message", "1.2: authorize()"]],
  },
  sequence: {
    nodes: [["lifeline", "User", 60, 55, 140, 430], ["lifeline", "Web App", 300, 55, 140, 430], ["lifeline", "Checkout API", 540, 55, 150, 430], ["lifeline", "Database", 790, 55, 140, 430]],
    edges: [[0, 1, "message", "1: submit"], [1, 2, "message", "2: create"], [2, 3, "message", "3: save"]],
  },
  brainstorm: {
    nodes: [["root-topic", "Canvas MVP", 390, 220, 180, 90], ["topic", "Collaboration", 70, 80, 180, 76], ["topic", "AI creation", 700, 80, 180, 76], ["topic", "Export", 90, 390, 180, 76], ["insight", "Validation", 700, 390, 180, 76]],
    edges: [[0, 1, "association", "theme"], [0, 2, "association", "theme"], [0, 3, "association", "theme"], [0, 4, "association", "theme"]],
  },
  mindmap: {
    nodes: [["root-topic", "Canvas Delivery", 390, 225, 180, 90], ["topic", "Product", 100, 100, 170, 72], ["subtopic", "User journeys", 20, 15, 150, 60], ["topic", "Engineering", 690, 90, 180, 72], ["subtopic", "CanvasIR", 800, 10, 140, 60], ["topic", "Launch", 690, 380, 180, 72], ["subtopic", "Quality gate", 810, 480, 150, 60]],
    edges: [[0, 1, "association", "branch"], [1, 2, "association", "branch"], [0, 3, "association", "branch"], [3, 4, "association", "branch"], [0, 5, "association", "branch"], [5, 6, "association", "branch"]],
  },
  flowchart: {
    nodes: [["start", "Start", 410, 40, 150, 62], ["process", "Review order", 390, 150, 190, 82], ["decision", "Approved?", 420, 285, 130, 110], ["process", "Fulfill order", 390, 455, 190, 82], ["process", "Request changes", 680, 300, 190, 82], ["start", "End", 410, 570, 150, 62]],
    edges: [[0, 1, "flow", "next"], [1, 2, "flow", "reviewed"], [2, 3, "flow", "Yes"], [2, 4, "flow", "No"], [4, 1, "flow", "Retry"], [3, 5, "flow", "complete"]],
  },
};

function diagramDocument(input: DemoGenerationInput, diagramType: DiagramType): DiagramPrototypeDocument {
  const template = DIAGRAM_TEMPLATES[diagramType];
  const nodeIds = template.nodes.map((_, index) => `${input.prototypeId}:node:${index + 1}`);
  const nodes: Record<string, DiagramNode> = Object.fromEntries(nodeIds.map((id, index) => {
    const [type, label, x, y, width = 170, height = 86] = template.nodes[index]!;
    return [id, {
      id,
      type,
      label,
      x,
      y,
      width,
      height,
    }];
  }));
  const edgeIds = template.edges.map((_, index) => `${input.prototypeId}:edge:${index + 1}`);
  const edges: Record<string, DiagramEdge> = Object.fromEntries(edgeIds.map((id, index) => {
    const [source, target, kind, label] = template.edges[index]!;
    return [id, { id, sourceNodeId: nodeIds[source]!, targetNodeId: nodeIds[target]!, kind, label }];
  }));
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
  else if (input.kind === "diagram") document = diagramDocument(input, "architecture");
  else if (isDiagramType(input.kind)) document = diagramDocument(input, input.kind);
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
