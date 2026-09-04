import { readFile } from "node:fs/promises";

import {
  DIAGRAM_NODE_TYPES,
  DIAGRAM_TYPES,
  generateDemoPrototype,
  isDiagramNodeType,
  isDiagramType,
  validatePrototypeArtifactDocument,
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

export interface PrototypeGenerationInput extends DemoGenerationInput {
  promptContext?: PromptContextProjection;
  modelId?: string;
}

export interface PrototypeGenerationResult {
  document: PrototypeArtifactDocument;
  providerId: string;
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
const keyArrayProperty = { type: "array", items: textProperty } as const;

const uiNodeBaseProperties = {
  key: textProperty,
  parentKey: nullableTextProperty,
  x: numberProperty,
  y: numberProperty,
  width: numberProperty,
  height: numberProperty,
} as const;

const uiNodeBaseRequired = ["key", "type", "parentKey", "x", "y", "width", "height"] as const;

const UI_NODE_SCHEMA = {
  anyOf: [
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "container" },
        layout: { type: "string", enum: ["free", "horizontal", "vertical"] },
        childKeys: keyArrayProperty,
        fill: nullableTextProperty,
        gap: nullableNumberProperty,
        padding: nullableNumberProperty,
      },
      required: [...uiNodeBaseRequired, "layout", "childKeys", "fill", "gap", "padding"],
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
      },
      required: [...uiNodeBaseRequired, "label", "navigateToPageKey"],
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...uiNodeBaseProperties,
        type: { type: "string", const: "input" },
        placeholder: textProperty,
      },
      required: [...uiNodeBaseRequired, "placeholder"],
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

const UI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: textProperty,
    preset: { type: "string", enum: ["mobile", "web"] },
    pageOrderKeys: { type: "array", minItems: 1, maxItems: 3, items: textProperty },
    pages: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: textProperty,
          name: textProperty,
          width: numberProperty,
          height: numberProperty,
          rootNodeKeys: keyArrayProperty,
          nodes: {
            type: "array",
            minItems: 4,
            maxItems: 18,
            items: UI_NODE_SCHEMA,
          },
        },
        required: ["key", "name", "width", "height", "rootNodeKeys", "nodes"],
      },
    },
  },
  required: ["name", "preset", "pageOrderKeys", "pages"],
} as const;

const DIAGRAM_SCHEMA = {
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

const AESTHETIC_SYSTEM_PROMPT = `You construct complete editable Prototype graphs for an infinite-canvas product builder.
Return the full page and node topology, dimensions, coordinates, hierarchy, navigation, or diagram edges.
Every key must be unique within its scope and every reference must resolve.
For UI artifacts, return 1-3 pages with 4-18 nodes per page. For diagrams, preserve the requested diagram type and return 3-24 nodes and at most 48 edges.
Use Canvas-compatible semantic Diagram node types instead of substituting generic boxes. Architecture flows left to right through boundary, client/web-app, api-gateway, service, and data nodes. Class diagrams use class/interface/enumeration. Activity diagrams use initial-node, action, decision-node and activity-final. State machines use initial-state, state and final-state. Use-case diagrams keep actor nodes outside a boundary and use use-case nodes inside it. Component, deployment, object, package, composite-structure, communication, sequence, brainstorm/mindmap, and flowchart diagrams use their corresponding component/device/object-instance/package/part/communication-lifeline/lifeline/topic/process/start node types.
Keep labels concise, make related nodes share dimensions, leave at least 30px between foreground cards, and reserve boundaries as large background containers. Use a plain light visual language with neutral connectors; do not invent dark neon or cyberpunk styling.
Before returning, mechanically verify that pageOrderKeys, rootNodeKeys, childKeys, parentKey, navigateToPageKey, nodeOrderKeys, edgeOrderKeys, sourceNodeKey, and targetNodeKey reference keys present in the same result.
Use a coherent production-grade visual system, accessible contrast, generous whitespace, and domain-specific copy.
Do not reuse a fixed dashboard template. Choose structure and layout from the user's intent.
Avoid generic AI gradients, filler text, excessive cards, and vague labels.`;

function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Generated artifact: ${label} must be an object`);
  }
  return value as JsonRecord;
}

function array(value: unknown, label: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new Error(`Generated artifact: ${label} must contain ${min}-${max} entries`);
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
  if (value === null) return undefined;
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

function optionalFinite(value: unknown, label: string): number | undefined {
  if (value === null) return undefined;
  return finite(value, label, { max: 4_096 });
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
): UiNode {
  const node = record(value, label);
  const type = text(node["type"], `${label}.type`, 16);
  const parentKey = optionalText(node["parentKey"], `${label}.parentKey`, 80);
  const base = {
    id: nodeId,
    type,
    ...(parentKey === undefined ? {} : { parentId: requireReference(nodeIds, parentKey, `${label}.parentKey`) }),
    x: finite(node["x"], `${label}.x`, { max: 20_000 }),
    y: finite(node["y"], `${label}.y`, { max: 20_000 }),
    width: finite(node["width"], `${label}.width`, { positive: true, max: 8_000 }),
    height: finite(node["height"], `${label}.height`, { positive: true, max: 8_000 }),
  };
  if (type === "container") {
    const childKeys = uniqueKeys(array(node["childKeys"], `${label}.childKeys`, 0, 120), `${label}.childKeys`);
    const layout = text(node["layout"], `${label}.layout`, 16);
    if (layout !== "free" && layout !== "horizontal" && layout !== "vertical") {
      throw new Error(`Generated artifact: ${label}.layout is unsupported`);
    }
    return {
      ...base,
      type,
      layout,
      childIds: childKeys.map((key) => requireReference(nodeIds, key, `${label}.childKeys`)),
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
    const navigateToPageKey = optionalText(node["navigateToPageKey"], `${label}.navigateToPageKey`, 80);
    const navigateToPageId = navigateToPageKey === undefined
      ? undefined
      : requireReference(pageIds, navigateToPageKey, `${label}.navigateToPageKey`);
    return {
      ...base,
      type,
      label: text(node["label"], `${label}.label`, 120),
      ...(navigateToPageId === undefined || navigateToPageId === pageId ? {} : { navigateToPageId }),
    };
  }
  if (type === "input") {
    return { ...base, type, placeholder: text(node["placeholder"], `${label}.placeholder`, 160) };
  }
  if (type === "image") {
    return { ...base, type, alt: text(node["alt"], `${label}.alt`, 240) };
  }
  throw new Error(`Generated artifact: ${label}.type is unsupported`);
}

function buildUiDocument(value: unknown, input: DemoGenerationInput): UiPrototypeDocument {
  const root = record(value, "ui");
  const pageValues = array(root["pages"], "ui.pages", 1, 3);
  const pageKeys = uniqueKeys(pageValues.map((value, index) => record(value, `ui.pages[${index}]`)["key"]), "ui.pages.keys");
  const pageIds = new Map(pageKeys.map((key, index) => [key, `${input.prototypeId}:page:${index + 1}`]));
  const orderKeys = uniqueKeys(array(root["pageOrderKeys"], "ui.pageOrderKeys", 1, 3), "ui.pageOrderKeys");
  if (orderKeys.length !== pageKeys.length || orderKeys.some((key) => !pageIds.has(key))) {
    throw new Error("Generated artifact: ui.pageOrderKeys must exactly cover pages");
  }
  const pages: Record<string, UiPage> = {};
  pageValues.forEach((pageValue, pageIndex) => {
    const page = record(pageValue, `ui.pages[${pageIndex}]`);
    const pageKey = text(page["key"], `ui.pages[${pageIndex}].key`, 80);
    const pageId = requireReference(pageIds, pageKey, `ui.pages[${pageIndex}].key`);
    const nodeValues = array(page["nodes"], `ui.pages[${pageIndex}].nodes`, 4, 18);
    const nodeKeys = uniqueKeys(nodeValues.map((value, index) => record(value, `ui.pages[${pageIndex}].nodes[${index}]`)["key"]), `ui.pages[${pageIndex}].nodeKeys`);
    const nodeIds = new Map(nodeKeys.map((key, index) => [key, `${pageId}:node:${index + 1}`]));
    const rootKeys = uniqueKeys(array(page["rootNodeKeys"], `ui.pages[${pageIndex}].rootNodeKeys`, 1, 18), `ui.pages[${pageIndex}].rootNodeKeys`);
    const nodes: Record<string, UiNode> = {};
    nodeValues.forEach((nodeValue, nodeIndex) => {
      const nodeId = requireReference(nodeIds, nodeKeys[nodeIndex]!, `ui.pages[${pageIndex}].nodes[${nodeIndex}]`);
      nodes[nodeId] = buildUiNode(nodeValue, `ui.pages[${pageIndex}].nodes[${nodeIndex}]`, nodeId, pageId, nodeIds, pageIds);
    });
    pages[pageId] = {
      id: pageId,
      name: text(page["name"], `ui.pages[${pageIndex}].name`, 80),
      width: finite(page["width"], `ui.pages[${pageIndex}].width`, { positive: true, max: 8_000 }),
      height: finite(page["height"], `ui.pages[${pageIndex}].height`, { positive: true, max: 8_000 }),
      rootNodeIds: rootKeys.map((key) => requireReference(nodeIds, key, `ui.pages[${pageIndex}].rootNodeKeys`)),
      nodes,
    };
  });
  const preset = text(root["preset"], "ui.preset", 16);
  if (preset !== "mobile" && preset !== "web") throw new Error("Generated artifact: ui.preset is unsupported");
  const firstPage = pages[requireReference(pageIds, orderKeys[0]!, "ui.pageOrderKeys[0]")]!;
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: input.prototypeId,
    name: text(root["name"], "ui.name", 100),
    preset,
    defaultViewport: { width: firstPage.width, height: firstPage.height },
    pageOrder: orderKeys.map((key) => requireReference(pageIds, key, "ui.pageOrderKeys")),
    pages,
    createdAt: input.now,
    updatedAt: input.now,
  };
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

function buildDocument(value: unknown, input: DemoGenerationInput): PrototypeArtifactDocument {
  const document = input.kind === "mobile" || input.kind === "web"
    ? buildUiDocument(value, input)
    : buildDiagramDocument(value, input);
  validatePrototypeArtifactDocument(document);
  return document;
}

export class OpenAiPrototypeGenerationProvider implements PrototypeGenerationProvider {
  readonly id: string;
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #apiKeyFile: string | undefined;
  readonly #model: string;
  readonly #timeoutMs: number;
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
    this.#timeoutMs = options.timeoutMs;
    this.#protocol = options.protocol;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
  }

  async generate(input: PrototypeGenerationInput): Promise<PrototypeGenerationResult> {
    const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
    const ui = input.kind === "mobile" || input.kind === "web";
    const requestContext = `Requested artifact: ${input.kind}\nUser intent: ${input.intent}\n${input.promptContext === undefined ? "" : `Pinned Project context:\n${input.promptContext.text}\n`}Construct the complete editable ${ui ? "multi-page UI" : "diagram"} graph.`;
    let requestInput = requestContext;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const schemaFormat = {
        name: ui ? "canvas_ui_artifact" : "canvas_diagram_artifact",
        strict: true,
        schema: ui ? UI_SCHEMA : DIAGRAM_SCHEMA,
      };
      const responsesProtocol = this.#protocol === "openai-responses";
      const response = await this.#fetch(`${this.#baseUrl}/${responsesProtocol ? "responses" : "chat/completions"}`, {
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
            max_output_tokens: ui ? 8_000 : 4_000,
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
            max_completion_tokens: ui ? 8_000 : 4_000,
          }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) throw new Error(`OpenAI-compatible prototype generation failed with HTTP ${response.status}`);
      const payload = await response.json() as AerialResponse | ChatCompletionsResponse;
      const generatedText = responsesProtocol
        ? outputText(payload as AerialResponse)
        : chatOutputText(payload as ChatCompletionsResponse);
      try {
        const document = buildDocument(JSON.parse(generatedText), input);
        return { document, providerId: this.id };
      } catch (error) {
        lastError = error;
        if (attempt === 2) break;
        const message = error instanceof Error ? error.message : String(error);
        requestInput = `${requestContext}\n\nRepair the complete editable graph below. Return the entire corrected graph, not a patch.\nValidation error: ${message}\nPrevious graph:\n${generatedText}`;
      }
    }
    throw lastError;
  }
}

export class AerialPrototypeGenerationProvider extends OpenAiPrototypeGenerationProvider {
  constructor(options: AerialPrototypeGenerationProviderOptions) {
    super({ ...options, protocol: "openai-responses", providerId: "aerial-local" });
  }
}
