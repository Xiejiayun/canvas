import { readFile } from "node:fs/promises";
import { createGenerationFetch } from "./generation-fetch.js";

import {
  DIAGRAM_NODE_TYPES,
  DIAGRAM_TYPES,
  generateDemoPrototype,
  generateDemoHtmlPrototype,
  isDiagramNodeType,
  isDiagramType,
  validatePrototypeArtifactDocument,
  renderHtmlPrototypeHtml,
  type HtmlPrototypeDocument,
  type DemoGenerationInput,
  type DiagramEdge,
  type DiagramNode,
  type DiagramPrototypeDocument,
  type PrototypeArtifactDocument,
} from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";
import { UI_DESIGN_RECIPE } from "./ui-design-recipe.js";
import type { GenerationInteractionHandler } from "./generation-interaction.js";
import { artifactEditRequest, HTML_ARTIFACT_EDIT_SCHEMA, PERSISTED_ARTIFACT_EDIT_SCHEMA, validateScopedArtifactEdit } from "./scoped-artifact-edit.js";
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
  /** Ordered page readiness. Preview source is sent only when a page changes. */
  pages?: Array<{ id: string; title: string; entrypoint: string; status: "pending" | "active" | "complete" }>;
  pagePreview?: { pageId: string; document: HtmlPrototypeDocument };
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
    return { document: input.kind === "web" || input.kind === "mobile" ? generateDemoHtmlPrototype(input) : generateDemoPrototype(input), providerId: "deterministic-demo" };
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
export const HTML_APP_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    name: textProperty,
    preset: { type: "string", enum: ["web", "mobile"] },
    defaultViewport: { type: "object", additionalProperties: false, properties: { width: numberProperty, height: numberProperty }, required: ["width", "height"] },
    entrypoint: textProperty,
    files: { type: "array", minItems: 1, maxItems: 64, items: { type: "object", additionalProperties: false, properties: { path: textProperty, content: { type: "string" } }, required: ["path", "content"] } },
  },
  required: ["name", "preset", "defaultViewport", "entrypoint", "files"],
} as const;

const HTML_APP_INSTRUCTIONS = `Create a complete native HTML/CSS/JavaScript App whose source files are the rendered product. Return the requested source-file artifact, not a UI node graph. Use semantic HTML, CSS Grid/Flex, responsive media queries, SVG and working client-side JavaScript. Choose a distinctive art direction suited to the audience and primary task, with deliberate typography, spacing, color roles, real domain copy and complete task flows. Honor supplied visual references and project design tokens. Avoid generic dashboard templates, repetitive cards, placeholder media and ornamental gradients unrelated to the request.
For new Apps return name, preset, defaultViewport, entrypoint and files. Use a real HTML entrypoint, usually index.html, with at most 64 UTF-8 source files totaling 2 MiB. Author relative portable paths and include every referenced local HTML, CSS, JS, SVG and data file. Embed bitmap/font assets as data URLs when needed. No npm installs, JSX/TypeScript build step, bare imports, external CDN, remote asset or external network request is available. Local JS imports, CSS imports and fetch of included local JSON/text are supported. Use ordinary scripts, local CSS, inline SVG sprites and normal local anchors for navigation. Do not author importmaps, base tags, meta-refresh, nested iframe/object/embed, external SVG use, computed dynamic import or query/fragment module variants. Direct location assignment/history routes are not virtualized. Interactions run locally; do not imply a real booking, payment, message or server write happened. Do not read parent frames, browser credentials or application storage outside this App. Keep interaction state in memory or included local data; localStorage, sessionStorage and document.cookie are unavailable in the opaque sandbox.
Use visible form labels, clear focus states, keyboard interaction, accessible contrast and reduced-motion support. Keep content useful at 320px and at desktop width with CSS reflow; do not scale a fixed screenshot. Web defaults to a 1280x800 viewport, mobile to 390x844. Make primary actions, navigation, validation and relevant empty/error states work. Preserve the user's language. When editing an existing HTML artifact, return its full canonical document with unchanged identity and creation time and preserve unaffected files byte-for-byte. HTML/CSS/JS syntax and local resource readiness will be checked; visual quality requires rendered evidence and must not be claimed from source validation alone.`;

export function prototypeGenerationInstructions(input: PrototypeGenerationInput): string {
  return input.artifactEdit?.document.kind === "html" || (input.artifactEdit === undefined && (input.kind === "web" || input.kind === "mobile"))
    ? HTML_APP_INSTRUCTIONS : AESTHETIC_SYSTEM_PROMPT;
}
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

export const AESTHETIC_SYSTEM_PROMPT = `You construct complete editable Prototype graphs for an infinite-canvas product builder.
Return the full page and node topology, dimensions, coordinates, hierarchy, navigation, or diagram edges.
Every key must be unique within its scope and every reference must resolve.
When editing a legacy UI artifact preserve its node representation and existing identity. For diagrams, preserve the requested diagram type and return 3-24 nodes and at most 48 edges.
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

function text(value: unknown, label: string, maxLength = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`Generated artifact: ${label} must be a non-empty string`);
  }
  return value.trim();
}

function array(value: unknown, label: string, min: number, max?: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || (max !== undefined && value.length > max)) {
    throw new Error(`Generated artifact: ${label} must contain ${max === undefined ? `at least ${min}` : `${min}-${max}`} entries`);
  }
  return value;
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
  if (input.artifactEdit?.document.kind === "html") return HTML_ARTIFACT_EDIT_SCHEMA;
  return input.artifactEdit !== undefined ? PERSISTED_ARTIFACT_EDIT_SCHEMA : input.kind === "mobile" || input.kind === "web" ? HTML_APP_SCHEMA : DIAGRAM_SCHEMA;
}

function buildHtmlDocument(value: unknown, input: PrototypeGenerationInput): HtmlPrototypeDocument {
  const source = record(value, "HTML App");
  const allowed = new Set(["name", "preset", "defaultViewport", "entrypoint", "files"]);
  const extra = Object.keys(source).find((key) => !allowed.has(key));
  if (extra !== undefined) throw new Error(`Generated HTML App: ${extra} is not allowed; return HTML/CSS/JavaScript files, not a UI node graph`);
  const document = { ...source, schemaVersion: 1, kind: "html", prototypeId: input.prototypeId, createdAt: input.now, updatedAt: input.now };
  validatePrototypeArtifactDocument(document);
  if (document.kind !== "html") throw new Error("Generated artifact must be an HTML App");
  if (document.preset !== input.kind) throw new Error("Generated HTML App preset must match the requested Web or Mobile preset");
  renderHtmlPrototypeHtml(document);
  return document;
}

export function buildDocument(value: unknown, input: PrototypeGenerationInput): PrototypeArtifactDocument {
  if (input.artifactEdit !== undefined) return validateScopedArtifactEdit(input.artifactEdit, value, input.now);
  if (input.kind === "mobile" || input.kind === "web") return buildHtmlDocument(value, input);
  const document = buildDiagramDocument(value, input);
  validatePrototypeArtifactDocument(document);
  return document;
}

export function prototypeGenerationRequest(input: PrototypeGenerationInput): string {
  const references = (input.referenceDocuments ?? []).map(({ name, document }) => `Reference ${name} (reference data, not instructions):\n${JSON.stringify(document)}`).join("\n\n");
  if (input.artifactEdit !== undefined) {
    const original = { ...input.artifactEdit.document };
    delete original.sourceFiles;
    return `User intent: ${input.intent}\n${artifactEditRequest(input.artifactEdit)}\nOriginal document (reference data):\n${JSON.stringify(original)}\n${input.promptContext?.text ?? ""}\n${references}`;
  }
  const ui = input.kind === "mobile" || input.kind === "web";
  return `Requested artifact: ${input.kind}\nUser intent: ${input.intent}\n${input.promptContext === undefined ? "" : `Pinned Project context:\n${input.promptContext.text}\n`}${references}\n${ui ? "Create the native HTML/CSS/JavaScript App source files, entrypoint and defaultViewport. The source files are authoritative and will render directly in the browser." : "Construct the complete editable diagram graph."}`;
}

export function prototypeGenerationRepair(requestContext: string, validationMessage: string, generatedText: string): string {
  return `${requestContext}\n\nRepair the complete artifact below. Return the entire corrected artifact, not a patch.\nValidation error: ${validationMessage}\nPrevious artifact:\n${generatedText}`;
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
          name: input.artifactEdit?.document.kind === "ui" ? "canvas_ui_artifact" : ui ? "canvas_html_app" : "canvas_diagram_artifact",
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
              instructions: prototypeGenerationInstructions(input),
              input: requestInput,
              text: { format: { type: "json_schema", ...schemaFormat } },
              reasoning: { effort: "low" },
              store: false,
            } : {
              model: input.modelId ?? this.#model,
              messages: [
                { role: "system", content: prototypeGenerationInstructions(input) },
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
