import { readFile } from "node:fs/promises";
import { createGenerationFetch } from "./generation-fetch.js";

import {
  DIAGRAM_NODE_TYPES,
  DIAGRAM_TYPES,
  generateDemoPrototype,
  isDiagramNodeType,
  isDiagramType,
  validatePrototypeArtifactDocument,
  evaluateUiPrototype,
  type DemoGenerationInput,
  type DiagramEdge,
  type DiagramNode,
  type DiagramPrototypeDocument,
  type PrototypeArtifactDocument,
  type UiNode,
  type UiPage,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";
import {
  UI_ACTION_SCHEMA, UI_DESIGN_RECIPE, UI_EXPERIENCE_SCHEMA, UI_PRESENTATION_SCHEMA, UI_VISIBILITY_SCHEMA,
  generatedUiAction, generatedUiExperience, generatedUiInput, generatedUiNodeSemantics,
} from "./ui-design-recipe.js";
import type { GenerationInteractionHandler } from "./generation-interaction.js";
import { minimumGeneratedTextHeight } from "./generated-text-fit.js";
import { artifactEditRequest, PERSISTED_ARTIFACT_EDIT_SCHEMA, validateScopedArtifactEdit } from "./scoped-artifact-edit.js";
import { GenerationFailure, type GenerationFailureCode, type GenerationFailureDiagnostic } from "./generation-failure.js";
export type { GenerationInteraction, GenerationInteractionRequest, GenerationInteractionResponse, GenerationInteractionHandler } from "./generation-interaction.js";

export interface PrototypeGenerationInput extends DemoGenerationInput {
  promptContext?: PromptContextProjection;
  referenceDocuments?: Array<{ name: string; document: PrototypeArtifactDocument }>;
  artifactEdit?: {
    document: PrototypeArtifactDocument;
    scope: "prototype" | "page" | "selection";
    pageId?: string;
    semanticObjectIds: readonly string[];
  };
  modelId?: string;
  signal?: AbortSignal;
  onProgress?(progress: PrototypeGenerationProgress): void;
  onInteraction?: GenerationInteractionHandler;
}

export interface PrototypeGenerationProgress {
  steps: Array<{ id: string; label: string; status: "pending" | "active" | "complete" | "failed" }>;
  sources: Array<{ title: string; url: string }>;
  tools?: Array<{ id: string; name: string; label: string; status: "active" | "complete" | "failed" }>;
}

export interface PrototypeGenerationResult {
  document: PrototypeArtifactDocument;
  providerId: string;
  progress?: PrototypeGenerationProgress;
}

export interface PrototypeGenerationProvider {
  readonly id: string;
  generate(input: PrototypeGenerationInput): Promise<PrototypeGenerationResult>;
}

export const deterministicPrototypeGenerationProvider: PrototypeGenerationProvider = {
  id: "deterministic-demo",
  async generate(input) {
    return { document: generateDemoPrototype(input), providerId: "deterministic-demo" };
  },
};

interface AerialResponse {
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
}

interface ChatCompletionsResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

export type OpenAiPrototypeGenerationProtocol = "openai-responses" | "openai-chat-completions";

export interface OpenAiPrototypeGenerationProviderOptions {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  protocol: OpenAiPrototypeGenerationProtocol;
  apiKey?: string;
  apiKeyFile?: string;
  providerId?: string;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

export interface AerialPrototypeGenerationProviderOptions {
  baseUrl: string;
  apiKeyFile: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

type JsonRecord = Record<string, unknown>;

const textProperty = { type: "string", minLength: 1 } as const;
const nullableTextProperty = { type: ["string", "null"] } as const;
const numberProperty = { type: "number" } as const;
const nullableNumberProperty = { type: ["number", "null"] } as const;
export const MAX_GENERATED_UI_NODES_PER_PAGE = 64;

const uiNodeBaseProperties = {
  key: textProperty,
  parentKey: nullableTextProperty,
  x: { type: "number", description: "Absolute x coordinate from the page's left edge, including the parent's offset. Never parent-relative." },
  y: { type: "number", description: "Absolute y coordinate from the page's top edge, including the parent's offset. Never parent-relative." },
  width: numberProperty,
  height: numberProperty,
  presentation: UI_PRESENTATION_SCHEMA,
  visibleWhen: UI_VISIBILITY_SCHEMA,
} as const;

const uiNodeBaseRequired = ["key", "type", "parentKey", "x", "y", "width", "height", "presentation", "visibleWhen"] as const;

const UI_NODE_SCHEMA = {
  anyOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "container" },
        layout: { type: "string", enum: ["free", "horizontal", "vertical"] },
        fill: nullableTextProperty,
        gap: nullableNumberProperty,
        padding: nullableNumberProperty,
      },
      required: [...uiNodeBaseRequired, "layout", "fill", "gap", "padding"],
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "text" },
        text: textProperty,
        fontSize: numberProperty,
        color: nullableTextProperty,
      },
      required: [...uiNodeBaseRequired, "text", "fontSize", "color"],
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "button" },
        label: textProperty,
        navigateToPageKey: nullableTextProperty,
        action: UI_ACTION_SCHEMA,
      },
      required: [...uiNodeBaseRequired, "label", "navigateToPageKey", "action"],
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "input" },
        placeholder: textProperty,
        label: nullableTextProperty,
        inputType: { type: ["string", "null"], enum: ["text", "email", "tel", "date", "number", "search", "select", null] },
        fieldName: nullableTextProperty,
        formId: nullableTextProperty,
        required: { type: ["boolean", "null"] },
        helpText: nullableTextProperty,
        options: { anyOf: [{ type: "array", maxItems: 128, items: { type: "object", additionalProperties: false, properties: { value: { type: "string" }, label: textProperty }, required: ["value", "label"] } }, { type: "null" }] },
      },
      required: [...uiNodeBaseRequired, "placeholder", "label", "inputType", "fieldName", "formId", "required", "helpText", "options"],
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "image" },
        alt: textProperty,
      },
      required: [...uiNodeBaseRequired, "alt"],
    },
  ],
} as const;

export const UI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: textProperty,
    preset: { type: "string", enum: ["mobile", "web"] },
    experience: UI_EXPERIENCE_SCHEMA,
    pages: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: textProperty,
          name: textProperty,
          width: numberProperty,
          height: numberProperty,
          state: { type: ["string", "null"], enum: ["normal", "loading", "empty", "error", "success", null] },
          nodes: {
            type: "array",
            minItems: 4,
            maxItems: MAX_GENERATED_UI_NODES_PER_PAGE,
            items: UI_NODE_SCHEMA,
          },
        },
        required: ["key", "name", "width", "height", "state", "nodes"],
      },
    },
  },
  required: ["name", "preset", "experience", "pages"],
} as const;

export const DIAGRAM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: textProperty,
    diagramType: { type: "string", enum: DIAGRAM_TYPES },
    nodeOrderKeys: { type: "array", minItems: 3, maxItems: 24, items: textProperty },
    nodes: {
      type: "array",
      minItems: 3,
      maxItems: 24,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: textProperty,
          type: { type: "string", enum: DIAGRAM_NODE_TYPES },
          label: textProperty,
          x: numberProperty,
          y: numberProperty,
          width: numberProperty,
          height: numberProperty,
        },
        required: ["key", "type", "label", "x", "y", "width", "height"],
      },
    },
    edgeOrderKeys: { type: "array", maxItems: 48, items: textProperty },
    edges: {
      type: "array",
      maxItems: 48,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: textProperty,
          sourceNodeKey: textProperty,
          targetNodeKey: textProperty,
          kind: { type: "string", enum: ["association", "flow", "message", "dependency"] },
          label: nullableTextProperty,
        },
        required: ["key", "sourceNodeKey", "targetNodeKey", "kind", "label"],
      },
    },
  },
  required: ["name", "diagramType", "nodeOrderKeys", "nodes", "edgeOrderKeys", "edges"],
} as const;

export const AESTHETIC_SYSTEM_PROMPT = `You construct complete editable Prototype graphs for an infinite-canvas product builder.
Return the full page and node topology, dimensions, coordinates, hierarchy, navigation, or diagram edges.
Every key must be unique within its scope and every reference must resolve.
For UI artifacts, return every page needed by the user's intent, with 4-${MAX_GENERATED_UI_NODES_PER_PAGE} nodes per page. The product does not impose a page-count cap. For diagrams, preserve the requested diagram type and return 3-24 nodes and at most 48 edges.
The UI pages array is the canonical page order. Set parentKey to an existing container key or null; roots and container children are derived mechanically from parentKey, so do not return duplicate page-order, root, or child key arrays.
For Web UI, use a conventional viewport between 960-1600px wide and 640-1200px high; prefer 1280x800 or 1440x900. For Mobile UI, use 320-480px wide and 568-1000px high; prefer 390x844. Only explicit responsive experiences may extend page content to 8000px high for vertical scrolling; this content height is not the viewport. Long responsive pages use a default viewport height of at most 900px for Web or 844px for Mobile. Fixed artboards retain the conventional viewport bounds.
Keep every node fully inside its page. Each page needs at least three foreground nodes, readable 12-80px text, a clear information hierarchy, and enough occupied foreground area to look intentional rather than unfinished.
Image nodes represent meaningful media, not empty cards or layout spacers. No image may occupy more than 40% of a page and all images together may not occupy more than 60%.
Use containers for panels and cards, and use text, buttons, and inputs for their visible content. Large root containers may establish the page background but must sit behind useful foreground content.
Use Canvas-compatible semantic Diagram node types instead of substituting generic boxes. Architecture flows left to right through boundary, client/web-app, api-gateway, service, and data nodes. Class diagrams use class/interface/enumeration. Activity diagrams use initial-node, action, decision-node and activity-final. State machines use initial-state, state and final-state. Use-case diagrams keep actor nodes outside a boundary and use use-case nodes inside it. Component, deployment, object, package, composite-structure, communication, sequence, brainstorm/mindmap, and flowchart diagrams use their corresponding component/device/object-instance/package/part/communication-lifeline/lifeline/topic/process/start node types.
Keep labels concise, make related nodes share dimensions, leave at least 30px between foreground cards, and reserve boundaries as large background containers. Unless the user or pinned project context specifies a different art direction, use a plain light visual language with neutral connectors; do not invent dark neon or cyberpunk styling.
Before returning, mechanically verify that parentKey, navigateToPageKey, nodeOrderKeys, edgeOrderKeys, sourceNodeKey, and targetNodeKey reference keys present in the same result.
Use a coherent production-grade visual system, accessible contrast, generous whitespace, and domain-specific copy.
Do not reuse a fixed dashboard template. Choose structure and layout from the user's intent.
Avoid generic AI gradients, filler text, excessive cards, and vague labels.
${UI_DESIGN_RECIPE}`;

function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Generated artifact: ${label} must be an object`);
  }
  return value as JsonRecord;
}

function closedUi(value: JsonRecord, allowed: readonly string[], label: string): void {
  const unexpected = Object.keys(value).find((key) => !allowed.includes(key));
  if (unexpected !== undefined) throw new Error(`Generated artifact: ${label}.${unexpected} is not allowed`);
}

function array(value: unknown, label: string, min: number, max?: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || (max !== undefined && value.length > max)) {
    throw new Error(`Generated artifact: ${label} must contain ${max === undefined ? `at least ${min}` : `${min}-${max}`} entries`);
  }
  return value;
}

function text(value: unknown, label: string, maxLength = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`Generated artifact: ${label} must be a non-empty string`);
  }
  return value.trim();
}

function optionalText(value: unknown, label: string, maxLength = 240): string | undefined {
  if (value === null || value === undefined) return undefined;
  return text(value, label, maxLength);
}

function finite(value: unknown, label: string, options: { positive?: boolean; max?: number } = {}): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Generated artifact: ${label} must be finite`);
  }
  if (options.positive === true && value <= 0) throw new Error(`Generated artifact: ${label} must be positive`);
  if (options.max !== undefined && Math.abs(value) > options.max) throw new Error(`Generated artifact: ${label} is too large`);
  return value;
}

function uniqueKeys(values: unknown[], label: string): string[] {
  const keys = values.map((value, index) => text(value, `${label}[${index}]`, 80));
  if (new Set(keys).size !== keys.length) throw new Error(`Generated artifact: ${label} contains duplicate keys`);
  return keys;
}

function requireReference(map: Map<string, string>, key: string, label: string): string {
  const resolved = map.get(key);
  if (resolved === undefined) throw new Error(`Generated artifact: ${label} references unknown key ${key}`);
  return resolved;
}

function outputText(response: AerialResponse): string {
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("OpenAI-compatible artifact generation returned no output text");
}

function chatOutputText(response: ChatCompletionsResponse): string {
  const content = response.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error("OpenAI-compatible artifact generation returned no message content");
  }
  return content.replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "").trim();
}

function buildUiNode(
  value: unknown,
  label: string,
  nodeId: string,
  pageId: string,
  nodeIds: Map<string, string>,
  pageIds: Map<string, string>,
  formIds: Map<string, string>,
): UiNode {
  const node = record(value, label);
  const type = text(node["type"], `${label}.type`, 16);
  const contentKeys: Record<string, string[]> = {
    container: ["layout", "fill", "gap", "padding", "childKeys"], text: ["text", "fontSize", "color"],
    button: ["label", "navigateToPageKey", "action"],
    input: ["placeholder", "label", "inputType", "fieldName", "formId", "required", "helpText", "options"], image: ["alt"],
  };
  closedUi(node, [...uiNodeBaseRequired, ...(contentKeys[type] ?? [])], label);
  const parentKey = optionalText(node["parentKey"], `${label}.parentKey`, 80);
  const base = {
    id: nodeId,
    type,
    ...(parentKey === undefined ? {} : { parentId: requireReference(nodeIds, parentKey, `${label}.parentKey`) }),
    x: finite(node["x"], `${label}.x`, { max: 20_000 }),
    y: finite(node["y"], `${label}.y`, { max: 20_000 }),
    width: finite(node["width"], `${label}.width`, { positive: true, max: 8_000 }),
    height: finite(node["height"], `${label}.height`, { positive: true, max: 8_000 }),
    ...generatedUiNodeSemantics(node, label),
  };
  if (type === "container") {
    const layout = text(node["layout"], `${label}.layout`, 16);
    if (layout !== "free" && layout !== "horizontal" && layout !== "vertical") {
      throw new Error(`Generated artifact: ${label}.layout is unsupported`);
    }
    return {
      ...base,
      type,
      layout,
      childIds: [],
      ...(node["fill"] === null ? {} : { fill: text(node["fill"], `${label}.fill`, 32) }),
      ...(node["gap"] === null ? {} : { gap: finite(node["gap"], `${label}.gap`, { max: 1_000 }) }),
      ...(node["padding"] === null ? {} : { padding: finite(node["padding"], `${label}.padding`, { max: 1_000 }) }),
    };
  }
  if (type === "text") {
    return {
      ...base,
      type,
      text: text(node["text"], `${label}.text`, 1_000),
      fontSize: finite(node["fontSize"], `${label}.fontSize`, { positive: true, max: 240 }),
      ...(node["color"] === null ? {} : { color: text(node["color"], `${label}.color`, 32) }),
    };
  }
  if (type === "button") {
    const action = generatedUiAction(node["action"], pageIds, formIds, `${label}.action`);
    const navigateToPageKey = optionalText(node["navigateToPageKey"], `${label}.navigateToPageKey`, 80);
    const navigateToPageId = navigateToPageKey === undefined
      ? undefined
      : requireReference(pageIds, navigateToPageKey, `${label}.navigateToPageKey`);
    return {
      ...base,
      type,
      label: text(node["label"], `${label}.label`, 120),
      ...(navigateToPageId === undefined || navigateToPageId === pageId ? {} : { navigateToPageId }),
      ...(action === undefined ? {} : { action }),
    };
  }
  if (type === "input") {
    return { ...base, type, placeholder: text(node["placeholder"], `${label}.placeholder`, 160), ...generatedUiInput(node, formIds, label) };
  }
  if (type === "image") {
    return { ...base, type, alt: text(node["alt"], `${label}.alt`, 240) };
  }
  throw new Error(`Generated artifact: ${label}.type is unsupported`);
}

function buildUiDocument(value: unknown, input: PrototypeGenerationInput): UiPrototypeDocument {
  const root = record(value, "ui");
  closedUi(root, ["name", "preset", "pages", "experience", "pageOrderKeys"], "ui");
  if (root["experience"] === undefined) throw new Error("Generated artifact: ui.experience is required for new UI generation; legacy documents remain readable and editable through the artifact contract");
  const pageValues = array(root["pages"], "ui.pages", 1);
  const pageKeys = uniqueKeys(pageValues.map((value, index) => record(value, `ui.pages[${index}]`)["key"]), "ui.pages.keys");
  const pageIds = new Map(pageKeys.map((key, index) => [key, `${input.prototypeId}:page:${index + 1}`]));
  const formIds = new Map<string, string>();
  for (const [pageIndex, pageValue] of pageValues.entries()) {
    const page = record(pageValue, `ui.pages[${pageIndex}]`);
    closedUi(page, ["key", "name", "width", "height", "state", "nodes", "rootNodeKeys"], `ui.pages[${pageIndex}]`);
    for (const nodeValue of array(page["nodes"], `ui.pages[${pageIndex}].nodes`, 4, MAX_GENERATED_UI_NODES_PER_PAGE)) {
      const node = record(nodeValue, `ui.pages[${pageIndex}].nodes[]`);
      if (node["type"] !== "input" || node["formId"] === undefined || node["formId"] === null) continue;
      const key = text(node["formId"], `ui.pages[${pageIndex}].nodes[].formId`, 256);
      if (!formIds.has(key)) formIds.set(key, `${input.prototypeId}:form:${formIds.size + 1}`);
    }
  }
  const pages: Record<string, UiPage> = {};
  pageValues.forEach((pageValue, pageIndex) => {
    const page = record(pageValue, `ui.pages[${pageIndex}]`);
    const pageKey = text(page["key"], `ui.pages[${pageIndex}].key`, 80);
    const pageId = requireReference(pageIds, pageKey, `ui.pages[${pageIndex}].key`);
    const nodeValues = array(page["nodes"], `ui.pages[${pageIndex}].nodes`, 4, MAX_GENERATED_UI_NODES_PER_PAGE);
    const nodeKeys = uniqueKeys(nodeValues.map((value, index) => record(value, `ui.pages[${pageIndex}].nodes[${index}]`)["key"]), `ui.pages[${pageIndex}].nodeKeys`);
    const nodeIds = new Map(nodeKeys.map((key, index) => [key, `${pageId}:node:${index + 1}`]));
    const nodes: Record<string, UiNode> = {};
    nodeValues.forEach((nodeValue, nodeIndex) => {
      const nodeId = requireReference(nodeIds, nodeKeys[nodeIndex]!, `ui.pages[${pageIndex}].nodes[${nodeIndex}]`);
      nodes[nodeId] = buildUiNode(nodeValue, `ui.pages[${pageIndex}].nodes[${nodeIndex}]`, nodeId, pageId, nodeIds, pageIds, formIds);
    });
    const rootNodeIds: string[] = [];
    for (const node of Object.values(nodes)) {
      if (node.parentId === undefined) {
        rootNodeIds.push(node.id);
        continue;
      }
      const parent = nodes[node.parentId];
      if (parent?.type !== "container") {
        throw new Error(`Generated artifact: node ${node.id}.parentKey must reference a container`);
      }
      parent.childIds.push(node.id);
    }
    if (rootNodeIds.length === 0) throw new Error(`Generated artifact: ui.pages[${pageIndex}] must contain at least one root node`);
    pages[pageId] = {
      id: pageId,
      name: text(page["name"], `ui.pages[${pageIndex}].name`, 80),
      width: finite(page["width"], `ui.pages[${pageIndex}].width`, { positive: true, max: 8_000 }),
      height: finite(page["height"], `ui.pages[${pageIndex}].height`, { positive: true, max: 8_000 }),
      ...(page["state"] === undefined || page["state"] === null ? {} : { state: page["state"] as NonNullable<UiPage["state"]> }),
      rootNodeIds,
      nodes,
    };
  });
  const preset = text(root["preset"], "ui.preset", 16);
  if (preset !== "mobile" && preset !== "web") throw new Error("Generated artifact: ui.preset is unsupported");
  const firstPage = pages[requireReference(pageIds, pageKeys[0]!, "ui.pages[0].key")]!;
  const experience = generatedUiExperience(root["experience"], input, pageIds);
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: input.prototypeId,
    name: text(root["name"], "ui.name", 100),
    preset,
    ...(experience === undefined ? {} : { experience }),
    defaultViewport: { width: firstPage.width, height: experience.layout === "responsive" ? Math.min(firstPage.height, preset === "mobile" ? 844 : 900) : firstPage.height },
    pageOrder: pageKeys.map((key) => requireReference(pageIds, key, "ui.pages.key")),
    pages,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function validateGeneratedUiQuality(document: UiPrototypeDocument, requestedPreset: "mobile" | "web"): void {
  const layoutProblems: string[] = [];
  if (document.preset !== requestedPreset) {
    throw new Error(`Generated artifact: ui.preset must match requested preset ${requestedPreset}`);
  }
  const dimensions = requestedPreset === "web"
    ? { minWidth: 960, maxWidth: 1_600, minHeight: 640, maxHeight: 1_200 }
    : { minWidth: 320, maxWidth: 480, minHeight: 568, maxHeight: 1_000 };
  if (document.experience?.layout === "responsive") dimensions.maxHeight = 8_000;

  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId]!;
    if (page.width < dimensions.minWidth || page.width > dimensions.maxWidth || page.height < dimensions.minHeight || page.height > dimensions.maxHeight) {
      throw new Error(`Generated artifact: page ${page.name} dimensions must be between ${dimensions.minWidth}x${dimensions.minHeight} and ${dimensions.maxWidth}x${dimensions.maxHeight}`);
    }
    const nodes = Object.values(page.nodes);
    const rootNodeIds = new Set(page.rootNodeIds);
    const foregroundNodes = nodes.filter((node) => !rootNodeIds.has(node.id));
    if (foregroundNodes.length < 3) {
      throw new Error(`Generated artifact: page ${page.name} must contain at least 3 foreground nodes`);
    }

    const pageArea = page.width * page.height;
    let foregroundArea = 0;
    let imageArea = 0;
    for (const node of nodes) {
      if (node.x < 0 || node.y < 0 || node.x + node.width > page.width || node.y + node.height > page.height) {
        throw new Error(`Generated artifact: node ${node.id} must stay inside its page`);
      }
      if (node.parentId !== undefined) {
        const parent = page.nodes[node.parentId];
        if (parent !== undefined && (node.x < parent.x || node.y < parent.y || node.x + node.width > parent.x + parent.width || node.y + node.height > parent.y + parent.height)) {
          layoutProblems.push(`Node ${node.id} must stay inside parent ${parent.id} using page-absolute coordinates. Add the parent's x/y offset to parent-relative positions.`);
        }
      }
      if (!rootNodeIds.has(node.id)) foregroundArea += node.width * node.height;
      const fontSize = node.presentation?.fontSize ?? (node.type === "text" ? node.fontSize : undefined);
      if (fontSize !== undefined && (fontSize < 12 || fontSize > 80)) {
        throw new Error(`Generated artifact: text node ${node.id} must use a readable 12-80px font size`);
      }
      if (node.type === "text" && document.experience?.layout !== "responsive") {
        const renderedFontSize = fontSize ?? node.fontSize;
        const minimumHeight = minimumGeneratedTextHeight(node.text, renderedFontSize, node.width, node.presentation?.lineHeight);
        if (node.height + 1 < minimumHeight) layoutProblems.push(`Text node ${node.id} is too small for its content at ${renderedFontSize}px. Increase height to at least ${minimumHeight}px, widen the box, or reduce font size without losing content.`);
      }
      if (node.type === "image") {
        const area = node.width * node.height;
        imageArea += area;
        if (area / pageArea > 0.4) {
          throw new Error(`Generated artifact: image area is too large on page ${page.name}; each image must occupy at most 40%`);
        }
      }
    }
    if (foregroundArea / pageArea < 0.05) {
      throw new Error(`Generated artifact: page ${page.name} foreground content is too sparse`);
    }
    if (imageArea / pageArea > 0.6) {
      throw new Error(`Generated artifact: total image area is too large on page ${page.name}`);
    }
  }
  if (layoutProblems.length > 0) throw new Error(`Generated artifact: fix all layout problems before submission:\n${layoutProblems.slice(0, 24).join("\n")}`);
}

function buildDiagramDocument(value: unknown, input: DemoGenerationInput): DiagramPrototypeDocument {
  const root = record(value, "diagram");
  const nodeValues = array(root["nodes"], "diagram.nodes", 3, 24);
  const nodeKeys = uniqueKeys(nodeValues.map((value, index) => record(value, `diagram.nodes[${index}]`)["key"]), "diagram.nodeKeys");
  const nodeIds = new Map(nodeKeys.map((key, index) => [key, `${input.prototypeId}:node:${index + 1}`]));
  const orderKeys = uniqueKeys(array(root["nodeOrderKeys"], "diagram.nodeOrderKeys", 3, 24), "diagram.nodeOrderKeys");
  if (orderKeys.length !== nodeKeys.length || orderKeys.some((key) => !nodeIds.has(key))) {
    throw new Error("Generated artifact: diagram.nodeOrderKeys must exactly cover nodes");
  }
  const nodes: Record<string, DiagramNode> = {};
  nodeValues.forEach((nodeValue, index) => {
    const node = record(nodeValue, `diagram.nodes[${index}]`);
    const key = text(node["key"], `diagram.nodes[${index}].key`, 80);
    const id = requireReference(nodeIds, key, `diagram.nodes[${index}].key`);
    const type = text(node["type"], `diagram.nodes[${index}].type`, 32);
    if (!isDiagramNodeType(type)) {
      throw new Error(`Generated artifact: diagram.nodes[${index}].type is unsupported`);
    }
    nodes[id] = {
      id,
      type,
      label: text(node["label"], `diagram.nodes[${index}].label`, 160),
      x: finite(node["x"], `diagram.nodes[${index}].x`, { max: 20_000 }),
      y: finite(node["y"], `diagram.nodes[${index}].y`, { max: 20_000 }),
      width: finite(node["width"], `diagram.nodes[${index}].width`, { positive: true, max: 8_000 }),
      height: finite(node["height"], `diagram.nodes[${index}].height`, { positive: true, max: 8_000 }),
    };
  });
  const edgeValues = array(root["edges"], "diagram.edges", 0, 48);
  const edgeKeys = uniqueKeys(edgeValues.map((value, index) => record(value, `diagram.edges[${index}]`)["key"]), "diagram.edgeKeys");
  const edgeIds = new Map(edgeKeys.map((key, index) => [key, `${input.prototypeId}:edge:${index + 1}`]));
  const edgeOrderKeys = uniqueKeys(array(root["edgeOrderKeys"], "diagram.edgeOrderKeys", 0, 48), "diagram.edgeOrderKeys");
  if (edgeOrderKeys.length !== edgeKeys.length || edgeOrderKeys.some((key) => !edgeIds.has(key))) {
    throw new Error("Generated artifact: diagram.edgeOrderKeys must exactly cover edges");
  }
  const edges: Record<string, DiagramEdge> = {};
  edgeValues.forEach((edgeValue, index) => {
    const edge = record(edgeValue, `diagram.edges[${index}]`);
    const key = text(edge["key"], `diagram.edges[${index}].key`, 80);
    const id = requireReference(edgeIds, key, `diagram.edges[${index}].key`);
    const kind = text(edge["kind"], `diagram.edges[${index}].kind`, 16);
    if (kind !== "association" && kind !== "flow" && kind !== "message" && kind !== "dependency") {
      throw new Error(`Generated artifact: diagram.edges[${index}].kind is unsupported`);
    }
    edges[id] = {
      id,
      sourceNodeId: requireReference(nodeIds, text(edge["sourceNodeKey"], `diagram.edges[${index}].sourceNodeKey`, 80), `diagram.edges[${index}].sourceNodeKey`),
      targetNodeId: requireReference(nodeIds, text(edge["targetNodeKey"], `diagram.edges[${index}].targetNodeKey`, 80), `diagram.edges[${index}].targetNodeKey`),
      kind,
      ...(edge["label"] === null ? {} : { label: text(edge["label"], `diagram.edges[${index}].label`, 160) }),
    };
  });
  const diagramType = text(root["diagramType"], "diagram.diagramType", 32);
  if (!isDiagramType(diagramType)) {
    throw new Error("Generated artifact: diagram.diagramType is unsupported");
  }
  if (isDiagramType(input.kind) && diagramType !== input.kind) {
    throw new Error(`Generated artifact: diagram.diagramType must match requested kind ${input.kind}`);
  }
  return {
    schemaVersion: 1,
    kind: "diagram",
    prototypeId: input.prototypeId,
    name: text(root["name"], "diagram.name", 100),
    diagramType,
    nodeOrder: orderKeys.map((key) => requireReference(nodeIds, key, "diagram.nodeOrderKeys")),
    nodes,
    edgeOrder: edgeOrderKeys.map((key) => requireReference(edgeIds, key, "diagram.edgeOrderKeys")),
    edges,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function prototypeGenerationSchema(input: PrototypeGenerationInput): Record<string, unknown> {
  return input.artifactEdit !== undefined ? PERSISTED_ARTIFACT_EDIT_SCHEMA : input.kind === "mobile" || input.kind === "web" ? UI_SCHEMA : DIAGRAM_SCHEMA;
}

export function buildDocument(value: unknown, input: PrototypeGenerationInput): PrototypeArtifactDocument {
  if (input.artifactEdit !== undefined) return validateScopedArtifactEdit(input.artifactEdit, value, input.now);
  const document = input.kind === "mobile" || input.kind === "web"
    ? buildUiDocument(value, input)
    : buildDiagramDocument(value, input);
  validatePrototypeArtifactDocument(document);
  if (document.kind === "ui" && (input.kind === "mobile" || input.kind === "web")) {
    validateGeneratedUiQuality(document, input.kind);
    if (document.experience !== undefined) {
      if (document.experience.layout !== "responsive" && !/fixed\s+(?:artboard|layout|canvas)|absolute\s+(?:position|layout)|固定(?:画板|尺寸|布局)|绝对定位/iu.test(input.intent)) throw new Error("Generated artifact: new UI generation must use responsive layout unless the user explicitly requests a fixed artboard");
      const platform = document.experience.platform;
      if ((input.kind === "web" && platform !== "web") || (input.kind === "mobile" && platform === "web")) throw new Error("Generated artifact: experience.platform must match the requested Web or Mobile preset");
      if (input.kind === "mobile") {
        const ios = /\bios\b|iphone|ipad|苹果/iu.test(input.intent);
        const android = /android|安卓/iu.test(input.intent);
        if (ios !== android && platform !== (ios ? "ios" : "android")) throw new Error(`Generated artifact: experience.platform must preserve the explicitly requested ${ios ? "ios" : "android"} target`);
      }
      const failures = evaluateUiPrototype(document).findings.filter((finding) => finding.severity === "error");
      if (failures.length > 0) throw new Error(`Generated artifact: UI quality checks failed: ${failures.slice(0, 12).map((finding) => `${finding.code} ${finding.pageId ?? ""} ${finding.nodeId ?? ""}: ${finding.message}`).join("; ")}`);
    }
  }
  return document;
}

export function prototypeGenerationRequest(input: PrototypeGenerationInput): string {
  if (input.artifactEdit !== undefined) {
    const original = { ...input.artifactEdit.document };
    delete original.sourceFiles;
    return `User intent: ${input.intent}\n${artifactEditRequest(input.artifactEdit)}\nOriginal document (reference data):\n${JSON.stringify(original)}\n${input.promptContext?.text ?? ""}`;
  }
  const ui = input.kind === "mobile" || input.kind === "web";
  return `Requested artifact: ${input.kind}\nUser intent: ${input.intent}\n${input.promptContext === undefined ? "" : `Pinned Project context:\n${input.promptContext.text}\n`}Construct the complete editable ${ui ? "multi-page UI" : "diagram"} graph.${ui ? " All node x/y positions are absolute coordinates on the page, including nested children. Children must lie inside their parent container's bounds. Do not use parent-relative positions." : ""}`;
}

export function prototypeGenerationRepair(requestContext: string, validationMessage: string, generatedText: string): string {
  return `${requestContext}\n\nRepair the complete editable graph below. Return the entire corrected graph, not a patch.\nValidation error: ${validationMessage}\nPrevious graph:\n${generatedText}`;
}

export class OpenAiPrototypeGenerationProvider implements PrototypeGenerationProvider {
  readonly id: string;
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #apiKeyFile: string | undefined;
  readonly #model: string;
  readonly #protocol: OpenAiPrototypeGenerationProtocol;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;

  constructor(options: OpenAiPrototypeGenerationProviderOptions) {
    if (options.apiKey !== undefined && options.apiKeyFile !== undefined) {
      throw new Error("OpenAI-compatible provider accepts only one API key source");
    }
    this.id = options.providerId ?? options.protocol;
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#apiKey = options.apiKey;
    this.#apiKeyFile = options.apiKeyFile;
    this.#model = options.model;
    this.#protocol = options.protocol;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
  }

  async generate(input: PrototypeGenerationInput): Promise<PrototypeGenerationResult> {
    const startedAt = Date.now();
    const diagnostic: GenerationFailureDiagnostic = { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "authentication" };
    const failure = (code: GenerationFailureCode) => new GenerationFailure(code, { ...diagnostic, elapsedMs: Math.max(0, Date.now() - startedAt) });
    const transport = createGenerationFetch(this.#fetch);
    try {
      input.signal?.throwIfAborted();
      const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
      const ui = input.kind === "mobile" || input.kind === "web";
      const requestContext = prototypeGenerationRequest(input);
      let requestInput = requestContext;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        diagnostic.attempt = attempt;
        const schemaFormat = {
          name: ui ? "canvas_ui_artifact" : "canvas_diagram_artifact",
          // Persisted artifacts have optional fields and arbitrary ID maps that strict output cannot express.
          strict: input.artifactEdit === undefined,
          schema: prototypeGenerationSchema(input),
        };
        const responsesProtocol = this.#protocol === "openai-responses";
        diagnostic.stage = "request";
        input.signal?.throwIfAborted();
        const response = await transport.fetch(`${this.#baseUrl}/${responsesProtocol ? "responses" : "chat/completions"}`, {
          method: "POST",
          headers: {
            ...(apiKey === "" ? {} : { authorization: `Bearer ${apiKey}` }),
            "content-type": "application/json",
          },
          body: JSON.stringify(responsesProtocol ? {
              model: input.modelId ?? this.#model,
              instructions: AESTHETIC_SYSTEM_PROMPT,
              input: requestInput,
              text: { format: { type: "json_schema", ...schemaFormat } },
              reasoning: { effort: "low" },
              store: false,
            } : {
              model: input.modelId ?? this.#model,
              messages: [
                { role: "system", content: AESTHETIC_SYSTEM_PROMPT },
                { role: "user", content: requestInput },
              ],
              response_format: {
                type: "json_schema",
                json_schema: schemaFormat,
              },
            }),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        if (!response.ok) {
          diagnostic.httpStatus = response.status;
          throw failure("generation_upstream_rejected");
        }
        diagnostic.stage = "response";
        const payload = await response.json() as AerialResponse | ChatCompletionsResponse;
        input.signal?.throwIfAborted();
        const generatedText = responsesProtocol
          ? outputText(payload as AerialResponse)
          : chatOutputText(payload as ChatCompletionsResponse);
        try {
          diagnostic.stage = "artifact_validation";
          const document = buildDocument(JSON.parse(generatedText), input);
          return { document, providerId: this.id };
        } catch (error) {
          if (attempt === 2) break;
          const message = error instanceof Error ? error.message : String(error);
          requestInput = prototypeGenerationRepair(requestContext, message, generatedText);
        }
      }
      throw failure("generation_artifact_invalid");
    } catch (error) {
      if (input.signal?.aborted) throw failure("generation_cancelled");
      if (error instanceof GenerationFailure) throw error;
      throw failure(diagnostic.stage === "authentication" ? "generation_provider_authentication_failed" : diagnostic.stage === "response" ? "generation_response_invalid" : "generation_provider_failed");
    } finally {
      await transport.close();
    }
  }
}

export class AerialPrototypeGenerationProvider extends OpenAiPrototypeGenerationProvider {
  constructor(options: AerialPrototypeGenerationProviderOptions) {
    super({ ...options, protocol: "openai-responses", providerId: "aerial-local" });
  }
}
