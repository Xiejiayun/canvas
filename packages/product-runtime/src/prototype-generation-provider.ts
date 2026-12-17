import { readFile } from "node:fs/promises";
import { NATIVE_EDIT_INSTRUCTIONS, NATIVE_EDIT_SCHEMA, nativeArtifactEditModelPrompt, prepareNativeArtifactEditResult, type NativeArtifactEditInput, type NativeArtifactEditResult } from "./native-artifact-edit-provider.js";
import { createGenerationFetch } from "./generation-fetch.js";
import { NATIVE_REVIEW_INSTRUCTIONS, NATIVE_REVIEW_SCHEMA, nativeArtifactReviewPrompt, parseNativeArtifactReviewResult, readNativeReviewResponse, type NativeArtifactReviewInput, type NativeArtifactReviewResult } from "./native-artifact-review-provider.js";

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
import { scenePlanRequest, type SceneDecision, type ScenePlanningInput, type ScenePreparation, type SceneReference, type SceneSearchInput } from "./scene-modeling-plan.js";
import { searchSceneReferences } from "./scene-research.js";
import { OpenAiWorkflowModel } from "./workflow-structured-provider.js";
import { addGenerationWarning, generationWarningContext } from "./generation-warning.js";
import { reviewHtmlAppWithModel, type HtmlReviewImage } from "./html-app-model-review.js";
import { HtmlAppReviewUnavailableError, htmlAppSourceHash } from "./html-app-quality.js";
import { applyHtmlAppFileRepair, htmlAppFileRepairPrompt, htmlAppFileRepairSchema, HTML_FILE_REPAIR_INSTRUCTIONS } from "./html-app-file-repair.js";
import type { HtmlAppInspector } from "./html-app-inspector.js";
import { HTML_DESIGN_ASSET_GUIDANCE, materializeHtmlDesignAssets } from "./html-design-assets.js";
import { HTML_DESIGN_ICON_NAMES } from "./html-design-icon-catalog.js";
import { HTML_DESIGN_MEDIA_GUIDANCE } from "./html-design-media.js";
import { formatUiUxProMaxContext, materializeUiUxProMaxLicense, UI_UX_PRO_MAX_LICENSE_PATH } from "./ui-ux-pro-max.js";
import { HTML_APP_DESIGN_SCHEMA, HTML_APP_DESIGN_PLANNING_PROMPT, HTML_APP_REVIEW_GUIDANCE, HTML_APP_PAGE_PLAN_SCHEMA, parseHtmlAppDesignBrief, formatHtmlAppDesignBrief, parseHtmlAppPagePlan, formatHtmlAppPagePlan, assertHtmlAppPagePlan, type HtmlAppDesignBrief, type HtmlAppPlannedPage } from "./html-app-design.js";
import { generationImageGuidance, materializeGenerationImageAssets, parsePrototypeGenerationImages, type PrototypeGenerationImage } from "./generation-images.js";
export type { GenerationInteraction, GenerationInteractionRequest, GenerationInteractionResponse, GenerationInteractionHandler } from "./generation-interaction.js";

export interface PrototypeGenerationInput extends DemoGenerationInput {
  purpose?: "design" | "prototype";
  referenceImages?: PrototypeGenerationImage[];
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
  resumeCheckpoint?: PrototypeGenerationCheckpoint;
  /** Resolves only once a recoverable milestone has been durably saved. */
  onCheckpoint?(checkpoint: PrototypeGenerationCheckpoint): Promise<void>;
  onProgress?(progress: PrototypeGenerationProgress): void;
  onInteraction?: GenerationInteractionHandler;
}

export interface PrototypeGenerationProgress {
  steps: Array<{ id: string; label: string; status: "pending" | "active" | "complete" | "failed" | "skipped" }>;
  sources: Array<{ title: string; url: string }>;
  warnings?: Array<{ code: GenerationFailureCode; message: string; stepId?: string }>;
  /** Observed activity only; outputCharacters counts message/tool input text, never reasoning. */
  activity?: { state: "thinking" | "responding" | "tool"; updatedAt: string; outputCharacters: number };
  tools?: Array<{ id: string; name: string; label: string; status: "active" | "complete" | "failed" }>;
  /** Ordered page readiness, or one entrypoint-only draft (not a complete page plan).
   * Preview source is sent only when it changes; readiness never means review approval. */
  pages?: Array<{ id: string; title: string; entrypoint: string; status: "pending" | "active" | "complete"; scope?: "entrypoint" }>;
  pagePreview?: { pageId: string; document: HtmlPrototypeDocument };
}

export interface PrototypeGenerationResult {
  designBrief?: HtmlAppDesignBrief;
  pagePlan?: HtmlAppPlannedPage[];
  document: PrototypeArtifactDocument;
  providerId: string;
  progress?: PrototypeGenerationProgress;
}

/** Provider-owned state; callers must resume only checkpoints read from trusted storage. */
export interface PrototypeGenerationCheckpoint {
  version: 1;
  providerId: string;
  prototypeId: string;
  tasks: Array<{ id: string; label: string; kind: "analyze" | "web-search" | "research" | "workspace" | "review" | "artifact"; status: "pending" | "active" | "complete" | "failed" | "skipped"; summary?: string }>;
  progress: PrototypeGenerationProgress;
  designBrief?: HtmlAppDesignBrief;
  pagePlan?: HtmlAppPlannedPage[];
  /** Most recent source-valid candidate, before final visual review. */
  document?: PrototypeArtifactDocument;
  /** Source-valid deliverable; progress preserves any skipped steps or review limitations. */
  completedDocument?: PrototypeArtifactDocument;
  /** Native creation uses its own document protocol and resource-adopting commit. */
  nativeInput?: Omit<import("./native-artifact-generation.js").NativeGenerationInput, "signal" | "onProgress" | "onInteraction" | "resumeCheckpoint" | "onCheckpoint" | "reviewer" | "readResource" | "stageResource" | "readResourceBinding">;
  nativeDocument?: import("@societas/editable-artifact-contracts").NativeArtifactDocument;
  scenePreparation?: ScenePreparation;
  nativeRenderCheck?: { policy: string; sourceContentHash: string };
  nativeQualityCheck?: { policy: string; sourceContentHash: string; briefHash: string };
  /** Private repair feedback, bound to the exact candidate and brief; never a public diagnostic. */
  nativeReviewFailure?: { policy: string; sourceContentHash: string; briefHash: string; stage: "render" | "quality"; feedback: string };
  workspaceFiles?: Array<{ path: string; content: string }>;
}

export function generationResumeCheckpoint(input: PrototypeGenerationInput, providerId: string): PrototypeGenerationCheckpoint | undefined {
  const checkpoint = input.resumeCheckpoint;
  if (checkpoint === undefined) return undefined;
  if (checkpoint.version !== 1 || checkpoint.providerId !== providerId || checkpoint.prototypeId !== input.prototypeId) throw new Error("The saved generation does not match this provider or artifact.");
  for (const document of [checkpoint.document, checkpoint.completedDocument]) {
    if (document === undefined) continue;
    validatePrototypeArtifactDocument(document);
    if (document.prototypeId !== input.prototypeId) throw new Error("The saved artifact identity does not match this generation.");
    if (document.kind === "html") renderHtmlPrototypeHtml(document);
  }
  return structuredClone(checkpoint);
}

export function completedCheckpointResult(checkpoint: PrototypeGenerationCheckpoint | undefined): PrototypeGenerationResult | undefined {
  if (checkpoint?.completedDocument === undefined) return undefined;
  const progress = { ...checkpoint.progress };
  delete progress.pagePreview;
  return { document: checkpoint.completedDocument, providerId: checkpoint.providerId, progress,
    ...(checkpoint.designBrief === undefined ? {} : { designBrief: checkpoint.designBrief }), ...(checkpoint.pagePlan === undefined ? {} : { pagePlan: checkpoint.pagePlan }) };
}

export interface PrototypeGenerationProvider {
  readonly id: string;
  sceneRouteKey?(): string | Promise<string>;
  generate(input: PrototypeGenerationInput): Promise<PrototypeGenerationResult>;
  editNative?(input: NativeArtifactEditInput): Promise<NativeArtifactEditResult>;
  planScene?(input: ScenePlanningInput, onInteraction?: GenerationInteractionHandler): Promise<SceneDecision>;
  researchScene?(input: SceneSearchInput): Promise<SceneReference[]>;
  reviewNative?(input: NativeArtifactReviewInput): Promise<NativeArtifactReviewResult>;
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
  htmlAppInspector?: HtmlAppInspector;
  requirePublicAddress?: boolean;
  accountRevision?: number;
}

export interface AerialPrototypeGenerationProviderOptions {
  baseUrl: string;
  apiKeyFile: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
  htmlAppInspector?: HtmlAppInspector;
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

const HTML_APP_INSTRUCTIONS = `Create complete native HTML/CSS source whose files are the rendered deliverable. Return the requested source-file artifact, not a UI node graph. Use semantic HTML, CSS Grid/Flex, responsive media queries, SVG and browser-native JavaScript where it serves the chosen purpose. Implement the selected design brief and the user's explicit visual constraints with complete domain content. Honor supplied references and project design tokens; there is no prescribed theme, layout or font pairing.
Let the audience, primary task and actual content determine composition, information density and reading order. Implement the chosen typographic hierarchy, color roles, spacing and media treatment consistently. A data-intensive workspace, a text-led service and an image-led experience need different priorities; make the actual task efficient and legible. Preserve the intended character while fixing visual defects. Use imagery where it helps the subject, with useful alternative text and deliberate cropping.
Implement the brief's icon treatment deliberately. Use recognizable icons where they help users scan navigation, identify frequent toolbar actions, distinguish domain objects or understand feedback. Choose the closest semantic match from the catalog, not a generic sparkle, repeated arbitrary symbol or emoji substitute. Keep one consistent SVG family within each UI role; reuse meanings across pages. A typical control icon is 16-20px on desktop or 20-24px on mobile with a larger independent hit area; adapt this to the chosen design rather than treating sizes as a quota. Align icons optically with text and keep their stroke weight and spacing coherent. Retain visible labels for navigation destinations, unfamiliar actions and important statuses; icon-only buttons need a meaningful accessible name. Selected, saved, expanded and disabled states must agree with their labels and behavior, with a shape/text cue in addition to color where needed. Text-led sections may use few icons; do not decorate every heading or substitute icons for clear copy.
Complete the planned content with realistic domain labels, useful examples and coherent reading order. Preserve the user's language throughout labels, dates and messages. Honor user-specified identifiers, paths and exact labels verbatim; do not rename required contract hooks or place test markers in visible product copy. Technical implementation notes and test markers do not belong in the product UI. At mobile widths adapt navigation, columns, reading order and target sizes; avoid clipped headings, horizontally scrolling pages and desktop controls squeezed into a phone. Reduced motion must preserve the final visible state. Review the actual rendered result and maintain the same quality across every planned page.
Inspect every distinct page or prototype view. Reserve space for bottom navigation and persistent actions: they must not cover body text or buttons. Match photos and illustrations to the content they describe; do not reuse a landscape for an unrelated food/product record, or fill a photographic hero with crude geometric placeholders. When suitable images are not supplied, choose a strong text-led composition or purposeful original illustration, and keep image-dependent claims honest.
${HTML_DESIGN_ASSET_GUIDANCE} Existing canvas-assets/ files are retained automatically during AI edits; their large binary contents are omitted from the request. Leave them out of the response unless intentionally changing an asset. Preserve all other unaffected source files byte-for-byte.
For new Apps return name, preset, defaultViewport, entrypoint and files. Use a real HTML entrypoint, usually index.html, with at most 64 UTF-8 source files totaling 2 MiB. Author relative portable paths and include every referenced local HTML, CSS, JS, SVG and data file. Embed bitmap/font assets as data URLs when needed. No npm installs, JSX/TypeScript build step, bare imports, external CDN, remote asset or external network request is available. Local JS imports, CSS imports and fetch of included local JSON/text are supported. Use ordinary scripts, local CSS, inline SVG sprites and normal local anchors for navigation. Because multi-page Apps run inside an isolated srcdoc frame where window.location is about:srcdoc, read query strings, hashes and paths on secondary pages or GET form targets via (window.canvasAppLocation ?? window.location), which exposes { pathname, href, search, hash }. Do not author importmaps, base tags, meta-refresh, nested iframe/object/embed, external SVG use, computed dynamic import or query/fragment module variants. Direct location assignment/history routes are not virtualized. Interactions run locally; do not imply a real booking, payment, message or server write happened. Do not read parent frames, browser credentials or application storage outside this App. Keep interaction state in memory or included local data; localStorage, sessionStorage and document.cookie are unavailable in the opaque sandbox.
Use visible form labels, clear focus states, accessible contrast and reduced-motion support. Keep content useful at 320px and at desktop width with CSS reflow; do not scale a fixed screenshot. Web defaults to a 1280x800 viewport, mobile to 390x844. When editing an existing HTML artifact, return its full canonical document with unchanged identity and creation time and preserve unaffected files byte-for-byte. HTML/CSS/JS syntax and local resource readiness will be checked; visual quality requires rendered evidence and must not be claimed from source validation alone.`;

export function prototypeGenerationInstructions(input: PrototypeGenerationInput): string {
  if (!(input.artifactEdit?.document.kind === "html" || (input.artifactEdit === undefined && (input.kind === "web" || input.kind === "mobile")))) return AESTHETIC_SYSTEM_PROMPT;
  const purpose = input.purpose ?? (input.artifactEdit?.document.kind === "html" ? input.artifactEdit.document.purpose ?? "prototype" : "prototype");
  const designContext = formatUiUxProMaxContext([input.intent, input.promptContext?.text].filter(Boolean).join("\n"), { preserveExistingDesign: input.artifactEdit?.document.kind === "html" });
  return `${HTML_APP_INSTRUCTIONS}\n${htmlAppPurposeGuidance(purpose)}\n${designContext}`;
}

export function htmlAppPurposeGuidance(purpose?: "design" | "prototype"): string {
  return purpose === "design"
    ? "This is a page-design deliverable. Complete each planned HTML page's actual copy, required content, visual hierarchy and composition, including visually specified states. Presentational controls may remain static; do not add simulated transactions, fake workflow behavior or extra screens merely to make the design clickable. Every planned page needs independent desktop/mobile visual review against its content brief."
    : purpose === "prototype"
      ? "This is an interactive prototype. Complete its primary flows with working navigation, useful empty and validation states, selected/hover/focus/disabled states and honest local confirmation. Every active control needs an observable response. Test intermediate states, return/reopen, changed selections and all affected counts or details. Do not promise reminders, automatic updates, sync or editable settings unless implemented."
      : "New Apps default to interactive prototypes with working task flows and observable state changes. Use page design only when explicitly selected, and preserve an existing App's purpose on edits unless explicitly switched. Honor this purpose in the design brief, implementation and review.";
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
  const document = { ...source, ...(input.purpose === undefined ? {} : { purpose: input.purpose }), ...(Array.isArray(source["files"]) ? { files: materializeHtmlDesignAssets(materializeUiUxProMaxLicense(materializeGenerationImageAssets(source["files"] as HtmlPrototypeDocument["files"], input.referenceImages))) } : {}), schemaVersion: 1, kind: "html", prototypeId: input.prototypeId, createdAt: input.now, updatedAt: input.now };
  validatePrototypeArtifactDocument(document);
  if (document.kind !== "html") throw new Error("Generated artifact must be an HTML App");
  if (document.preset !== input.kind) throw new Error("Generated HTML App preset must match the requested Web or Mobile preset");
  renderHtmlPrototypeHtml(document);
  return document;
}

export function buildDocument(value: unknown, input: PrototypeGenerationInput): PrototypeArtifactDocument {
  if (input.artifactEdit?.document.kind === "html" && value !== null && typeof value === "object" && Array.isArray((value as Record<string, unknown>)["files"])) {
    const candidate = value as Record<string, unknown>;
    const originalLicense = input.artifactEdit.document.files.find(file => file.path.toLowerCase() === UI_UX_PRO_MAX_LICENSE_PATH.toLowerCase());
    // Restore the original notice before semantic validation, including explicit
    // model rewrites; damaging copyright text must not count as a content edit.
    const files = (candidate["files"] as HtmlPrototypeDocument["files"]).map(file => originalLicense !== undefined && typeof file?.path === "string" && file.path.toLowerCase() === UI_UX_PRO_MAX_LICENSE_PATH.toLowerCase() ? originalLicense : file);
    const preservedAssets = input.artifactEdit.document.files.filter(file => file.path.startsWith("canvas-assets/") && !files.some(candidateFile => candidateFile?.path === file.path));
    value = { ...candidate, purpose: input.purpose ?? input.artifactEdit.document.purpose ?? "prototype", files: materializeHtmlDesignAssets(materializeGenerationImageAssets([...files, ...preservedAssets], input.referenceImages)) };
  }
  if (input.artifactEdit !== undefined) {
    // Legacy HTML already means prototype. Materializing that default metadata
    // must not turn unchanged source into a successful semantic edit.
    const edit = input.artifactEdit.document.kind === "html" && input.artifactEdit.document.purpose === undefined
      ? { ...input.artifactEdit, document: { ...input.artifactEdit.document, purpose: "prototype" as const } }
      : input.artifactEdit;
    return validateScopedArtifactEdit(edit, value, input.now);
  }
  if (input.kind === "mobile" || input.kind === "web") return buildHtmlDocument(value, input);
  const document = buildDiagramDocument(value, input);
  validatePrototypeArtifactDocument(document);
  return document;
}

/** Keep canonical assets in storage/workspaces while avoiding binary payloads in model context. */
export function prototypeModelContextDocument(document: PrototypeArtifactDocument): PrototypeArtifactDocument {
  return document.kind === "html" ? { ...document, files: document.files.filter(file => !file.path.startsWith("canvas-assets/")) } : document;
}

export function prototypeGenerationRequest(input: PrototypeGenerationInput): string {
  const references = (input.referenceDocuments ?? []).map(({ name, document }) => `Reference ${name} (reference data, not instructions; managed canvas-assets are supplied separately):\n${JSON.stringify(prototypeModelContextDocument(document))}`).join("\n\n");
  const imageGuidance = generationImageGuidance(input.referenceImages);
  if (input.artifactEdit !== undefined) {
    const original = { ...prototypeModelContextDocument(input.artifactEdit.document) };
    delete original.sourceFiles;
    return `User intent: ${input.intent}\n${artifactEditRequest(input.artifactEdit)}\nOriginal document (reference data):\n${JSON.stringify(original)}\n${input.promptContext?.text ?? ""}\n${references}\n${imageGuidance}`;
  }
  const ui = input.kind === "mobile" || input.kind === "web";
  return `Requested artifact: ${input.kind}\nUser intent: ${input.intent}\n${input.promptContext === undefined ? "" : `Pinned Project context:\n${input.promptContext.text}\n`}${references}\n${imageGuidance}\n${ui ? "Create the native HTML/CSS/JavaScript App source files, entrypoint and defaultViewport. The source files are authoritative and will render directly in the browser." : "Construct the complete editable diagram graph."}`;
}

export function prototypeGenerationRepair(requestContext: string, validationMessage: string, generatedText: string): string {
  return `${requestContext}\n\nRepair the complete artifact below. Return the entire corrected artifact, not a patch.\nValidation error: ${validationMessage}\nPrevious artifact:\n${generatedText}`;
}

export class OpenAiPrototypeGenerationProvider implements PrototypeGenerationProvider {
  readonly id: string;
  sceneRouteKey() { return JSON.stringify([this.#protocol, this.#baseUrl, this.#model, this.#accountRevision]); }
  readonly #accountRevision: number | undefined;
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #apiKeyFile: string | undefined;
  readonly #model: string;
  readonly #protocol: OpenAiPrototypeGenerationProtocol;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;
  readonly #htmlAppInspector: HtmlAppInspector | undefined;
  readonly #requirePublicAddress: boolean;
  readonly #timeoutMs: number;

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
    this.#htmlAppInspector = options.htmlAppInspector;
    this.#requirePublicAddress = options.requirePublicAddress ?? false;
    this.#timeoutMs = options.timeoutMs;
    this.#accountRevision = options.accountRevision;
  }

  async #sceneConnection(input: SceneSearchInput | ScenePlanningInput) {
    input.signal.throwIfAborted();
    const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
    return { protocol: this.#protocol, baseUrl: this.#baseUrl, model: input.modelId ?? this.#model, timeoutMs: this.#timeoutMs,
      ...(apiKey ? { apiKey } : {}), fetchImpl: this.#fetch, requirePublicAddress: this.#requirePublicAddress,
      assertCurrent: async () => input.signal.throwIfAborted() };
  }

  async planScene(input: ScenePlanningInput): Promise<SceneDecision> {
    return new OpenAiWorkflowModel(await this.#sceneConnection(input)).generate(scenePlanRequest(input));
  }

  async researchScene(input: SceneSearchInput): Promise<SceneReference[]> {
    if (this.#protocol !== "openai-responses") throw new GenerationFailure("generation_web_search_incomplete");
    return searchSceneReferences(input, await this.#sceneConnection(input));
  }

  async editNative(input: NativeArtifactEditInput): Promise<NativeArtifactEditResult> {
    input.signal?.throwIfAborted();
    const startedAt = Date.now();
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout]);
    const prompt = await nativeArtifactEditModelPrompt({ ...input, signal, diagnosticProvider: "openai-compatible", ...(input.modelId === undefined ? { modelId: this.#model } : {}) }), transport = createGenerationFetch(this.#fetch, { requirePublicAddress: this.#requirePublicAddress });
    try {
      const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
      signal.throwIfAborted();
      const responses = this.#protocol === "openai-responses", format = { name: "canvas_native_edit", strict: true, schema: NATIVE_EDIT_SCHEMA };
      const imageParts = (input.referenceImages ?? []).filter(image => ["image/png", "image/jpeg", "image/webp"].includes(image.mediaType));
      const useMultimodal = imageParts.length > 0 && imageParts.reduce((sum, image) => sum + image.base64.length + 256, 0) <= 24 * 1024 * 1024;
      const userContent = useMultimodal
        ? responses
          ? [
              { type: "input_text", text: prompt },
              ...imageParts.flatMap((image, index) => [
                { type: "input_text", text: `Image ${index + 1}: ${image.width}x${image.height}px, ${image.role}: ${image.name}` },
                { type: "input_image", image_url: `data:${image.mediaType};base64,${image.base64}`, detail: "high" as const },
              ]),
            ]
          : [
              { type: "text", text: prompt },
              ...imageParts.flatMap((image, index) => [
                { type: "text", text: `Image ${index + 1}: ${image.width}x${image.height}px, ${image.role}: ${image.name}` },
                { type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}`, detail: "high" as const } },
              ]),
            ]
        : undefined;
      const response = await transport.fetch(`${this.#baseUrl}/${responses ? "responses" : "chat/completions"}`, {
        method: "POST", redirect: "error", headers: { "content-type": "application/json", ...(apiKey === "" ? {} : { authorization: `Bearer ${apiKey}` }) },
        body: JSON.stringify(responses ? { model: input.modelId ?? this.#model, instructions: NATIVE_EDIT_INSTRUCTIONS, input: userContent === undefined ? prompt : [{ role: "user", content: userContent }], text: { format: { type: "json_schema", ...format } }, store: false }
          : { model: input.modelId ?? this.#model, messages: [{ role: "system", content: NATIVE_EDIT_INSTRUCTIONS }, { role: "user", content: userContent ?? prompt }], response_format: { type: "json_schema", json_schema: format } }),
        signal,
      });
      if (!response.ok) throw new GenerationFailure("generation_upstream_rejected", { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "request", httpStatus: response.status });
      const payload = await response.json() as AerialResponse | ChatCompletionsResponse;
      signal.throwIfAborted();
      // Pass input.signal (not the request HTTP timeout) into CPU-bound mesh compilation so valid responses don't fail on a short HTTP timeout.
      return await prepareNativeArtifactEditResult(JSON.parse(responses ? outputText(payload as AerialResponse) : chatOutputText(payload as ChatCompletionsResponse)), { ...input, diagnosticProvider: "openai-compatible", ...(input.modelId === undefined ? { modelId: this.#model } : {}) }, this.id);
    } catch (error) {
      if (timeout.aborted && !input.signal?.aborted) {
        throw new GenerationFailure("generation_provider_timeout", { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "request", timeoutMs: this.#timeoutMs, elapsedMs: Math.max(0, Date.now() - startedAt) });
      }
      throw error;
    } finally { await transport.close(); }
  }

  async reviewNative(input: NativeArtifactReviewInput): Promise<NativeArtifactReviewResult> {
    const startedAt = Date.now();
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout]);
    const prompt = nativeArtifactReviewPrompt({ ...input, signal }), transport = createGenerationFetch(this.#fetch, { requirePublicAddress: this.#requirePublicAddress });
    try {
      const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
      signal.throwIfAborted();
      const responses = this.#protocol === "openai-responses", format = { name: "canvas_native_review", strict: true, schema: NATIVE_REVIEW_SCHEMA };
      const imageUrl = `data:image/png;base64,${input.image.base64}`;
      const response = await transport.fetch(`${this.#baseUrl}/${responses ? "responses" : "chat/completions"}`, {
        method: "POST", redirect: "error", headers: { "content-type": "application/json", ...(apiKey === "" ? {} : { authorization: `Bearer ${apiKey}` }) },
        body: JSON.stringify(responses ? { model: input.modelId ?? this.#model, instructions: NATIVE_REVIEW_INSTRUCTIONS,
          input: [{ role: "user", content: [{ type: "input_text", text: prompt }, { type: "input_image", image_url: imageUrl, detail: "high" }] }],
          text: { format: { type: "json_schema", ...format } }, store: false }
          : { model: input.modelId ?? this.#model, messages: [{ role: "system", content: NATIVE_REVIEW_INSTRUCTIONS },
            { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: imageUrl, detail: "high" } }] }],
            response_format: { type: "json_schema", json_schema: format } }),
        signal,
      });
      if (!response.ok) throw new GenerationFailure("generation_upstream_rejected", { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "request", httpStatus: response.status });
      const payload = await readNativeReviewResponse(response) as AerialResponse | ChatCompletionsResponse;
      signal.throwIfAborted();
      return parseNativeArtifactReviewResult(JSON.parse(responses ? outputText(payload as AerialResponse) : chatOutputText(payload as ChatCompletionsResponse)));
    } catch (error) {
      if (timeout.aborted && !input.signal?.aborted) {
        throw new GenerationFailure("generation_provider_timeout", { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "request", timeoutMs: this.#timeoutMs, elapsedMs: Math.max(0, Date.now() - startedAt) });
      }
      throw error;
    } finally { await transport.close(); }
  }

  async generate(input: PrototypeGenerationInput): Promise<PrototypeGenerationResult> {
    if (input.purpose !== undefined && input.purpose !== "design" && input.purpose !== "prototype") throw new TypeError("HTML purpose must be design or prototype.");
    if (input.referenceImages !== undefined) input = { ...input, referenceImages: parsePrototypeGenerationImages(input.referenceImages) };
    const startedAt = Date.now();
    const diagnostic: GenerationFailureDiagnostic = { provider: "openai-compatible", model: input.modelId ?? this.#model, stage: "authentication" };
    const failure = (code: GenerationFailureCode) => new GenerationFailure(code, { ...diagnostic, elapsedMs: Math.max(0, Date.now() - startedAt) });
    if (input.signal?.aborted) throw failure("generation_cancelled");
    const resumed = generationResumeCheckpoint(input, this.id);
    const completed = completedCheckpointResult(resumed);
    if (completed !== undefined) return completed;
    const transport = createGenerationFetch(this.#fetch, { requirePublicAddress: this.#requirePublicAddress });
    let failProgress = () => {};
    try {
      input.signal?.throwIfAborted();
      const apiKey = (this.#apiKey ?? (this.#apiKeyFile === undefined ? "" : await this.#readApiKey(this.#apiKeyFile))).trim();
      const ui = input.kind === "mobile" || input.kind === "web";
      const nativeHtml = input.artifactEdit?.document.kind === "html" || (input.artifactEdit === undefined && ui);
      const fixedPurpose = input.purpose ?? (input.artifactEdit?.document.kind === "html" ? input.artifactEdit.document.purpose ?? "prototype" : nativeHtml ? "prototype" : undefined);
      const requestContext = prototypeGenerationRequest(input);
      let requestInput = requestContext;
      let designBrief: HtmlAppDesignBrief | undefined = resumed?.designBrief;
      let pagePlan: HtmlAppPlannedPage[] | undefined = resumed?.pagePlan;
      let savedCandidate = resumed?.document;
      let resumedCandidate = resumed?.document;
      let savedPreview = resumed?.progress.pagePreview;
      let checkpointFailed = false;
      const requiredFailure = (error: unknown) => input.signal?.aborted || checkpointFailed || (error instanceof GenerationFailure
        && (error.code === "generation_cancelled" || error.code === "generation_provider_authentication_failed" || error.diagnostic?.httpStatus === 401 || error.diagnostic?.httpStatus === 403));
      let implementationContext = requestContext;
      const visualReview = this.#htmlAppInspector !== undefined && nativeHtml;
      let refinementImages: HtmlReviewImage[] = [];
      let repairBase: HtmlPrototypeDocument | undefined;
      let repairFindings: string | undefined;
      let finalFailure: GenerationFailureCode = "generation_artifact_invalid";
      const progress: PrototypeGenerationProgress = { sources: [], ...(resumed?.progress.warnings === undefined ? {} : { warnings: structuredClone(resumed.progress.warnings) }), steps: [
        ...(nativeHtml ? [{ id: "design", label: "Choose a design direction for this product", status: designBrief === undefined ? "active" as const : "complete" as const }] : []),
        { id: "compose", label: "Build the App from its design brief", status: nativeHtml && designBrief === undefined ? "pending" : "active" },
        ...(nativeHtml ? [{ id: "review", label: "Review design fit, responsive views and task states", status: visualReview ? "pending" as const : "skipped" as const }] : []),
      ] };
      if (savedPreview !== undefined && resumed?.progress.pages !== undefined) progress.pages = structuredClone(resumed.progress.pages);
      const composeStep = progress.steps.find(step => step.id === "compose")!;
      const reviewStep = progress.steps.find(step => step.id === "review");
      if (nativeHtml && !visualReview) addGenerationWarning(progress, "generation_visual_review_unavailable", "review");
      const publish = (pagePreview?: PrototypeGenerationProgress["pagePreview"]) => {
        try { if (nativeHtml) input.onProgress?.({ ...structuredClone(progress), ...(pagePreview === undefined ? {} : { pagePreview: structuredClone(pagePreview) }) }); }
        catch { /* An optional progress observer cannot stop generation. */ }
      };
      const saveCheckpoint = async (completedDocument?: PrototypeArtifactDocument) => {
        if (input.onCheckpoint === undefined) return;
        try {
          await input.onCheckpoint(structuredClone({ version: 1, providerId: this.id, prototypeId: input.prototypeId,
            tasks: progress.steps.map(step => ({ ...step, kind: step.id === "design" ? "analyze" as const : step.id === "review" ? "review" as const : "artifact" as const })),
            progress: { ...progress, ...(savedPreview === undefined ? {} : { pagePreview: savedPreview }) },
            ...(designBrief === undefined ? {} : { designBrief }), ...(pagePlan === undefined ? {} : { pagePlan }),
            ...(savedCandidate === undefined ? {} : { document: savedCandidate }), ...(completedDocument === undefined ? {} : { completedDocument }) }));
        } catch (error) { checkpointFailed = true; throw error; }
      };
      const saveCandidate = async (document: PrototypeArtifactDocument) => {
        const previousCandidate = savedCandidate, previousPreview = savedPreview, previousPages = progress.pages;
        savedCandidate = document;
        if (document.kind === "html") {
          const pageId = "app-entrypoint";
          progress.pages = [{ id: pageId, title: document.name.trim().slice(0, 1000) || "App draft", entrypoint: document.entrypoint, status: "complete", scope: "entrypoint" }];
          savedPreview = { pageId, document };
        }
        try { await saveCheckpoint(); }
        catch (error) {
          savedCandidate = previousCandidate; savedPreview = previousPreview;
          if (previousPages === undefined) delete progress.pages;
          else progress.pages = previousPages;
          throw error;
        }
        input.signal?.throwIfAborted();
        // Publish only after the checkpoint resolves. Review and repair can take
        // minutes; an available source preview is not a completed or approved App.
        if (document.kind === "html") publish(savedPreview);
      };
      failProgress = () => { const active = progress.steps.find(step => step.status === "active"); if (active !== undefined) { active.status = "failed"; publish(); } };
      const finish = async (document: PrototypeArtifactDocument): Promise<PrototypeGenerationResult> => {
        input.signal?.throwIfAborted();
        composeStep.status = "complete";
        await saveCheckpoint(document); publish();
        return { document, providerId: this.id, ...(nativeHtml ? { progress } : {}), ...(designBrief === undefined ? {} : { designBrief }), ...(pagePlan === undefined ? {} : { pagePlan }) };
      };
      const request = async (prompt: string, schemaFormat: { name: string; strict: boolean; schema: unknown }, images: HtmlReviewImage[] = [], phase: "planning" | "page-planning" | "generation" | "repair" | "review" = "generation"): Promise<string> => {
        prompt = [prompt, generationWarningContext(progress)].filter(Boolean).join("\n\n");
        const instructions = phase === "planning" ? `${HTML_APP_DESIGN_PLANNING_PROMPT}\n${HTML_DESIGN_MEDIA_GUIDANCE}\nAvailable Lucide icon names for this design step: select relevant exact names in visualDirection when they help the task. This is a reference catalog, not content to reproduce in the brief or App. The selected names resolve as canvas-assets/icons/NAME.svg.\n${HTML_DESIGN_ICON_NAMES}`
          : phase === "page-planning" ? "Plan complete pages for a page-design deliverable. Return only the page-plan JSON matching the schema. Each page needs an exact HTML entrypoint, title, content goal, required real content and a deliberate composition. Use the selected visual direction. Include every requested page and preserve existing pages during a narrow edit. Do not write source or add simulated workflows to make the design clickable."
            : phase === "review" ? `${HTML_APP_REVIEW_GUIDANCE}\nReturn only the review JSON matching the schema. Do not return App source or a new design brief.`
              : `${prototypeGenerationInstructions(input)}${phase === "repair" ? `\n${HTML_FILE_REPAIR_INSTRUCTIONS}` : ""}`;
        const referenceParts = (input.referenceImages ?? []).map(image => ({ mediaType: image.mediaType, base64: image.base64, width: image.width, height: image.height, label: `${image.role}: ${image.name}`, entrypoint: "User-supplied image", viewport: undefined }));
        const imageParts = [...referenceParts, ...images];
        const imageDescription = (image: typeof imageParts[number]) => image.viewport === undefined ? `${image.entrypoint}: ${image.width}x${image.height}px, ${image.label}`
          : `${image.entrypoint}: layout viewport ${image.viewport.width}x${image.viewport.height}px; screenshot ${image.width}x${image.height}px; state ${image.label}`;
        if (imageParts.reduce((total, image) => total + image.base64.length + 256, 0) > 24 * 1024 * 1024) throw new HtmlAppReviewUnavailableError(new Error("The combined reference and review image input exceeds 24 MiB."));
        const describedImages = imageParts.map((image, index) => {
          const viewport = image.viewport;
          // Share only exact screenshot bytes in the same page/layout context.
          // Keep every state caption and probe result; supplied references remain separate.
          const previous = viewport === undefined ? -1 : imageParts.findIndex((earlier, earlierIndex) => earlierIndex < index
            && earlier.entrypoint === image.entrypoint && earlier.viewport?.width === viewport.width && earlier.viewport?.height === viewport.height
            && earlier.width === image.width && earlier.height === image.height && earlier.mediaType === image.mediaType && earlier.base64 === image.base64);
          return { description: `Image ${index + 1}: ${imageDescription(image)}${previous < 0 ? "" : `. Identical pixels to Image ${previous + 1} above; use that image for this separately recorded state.`}`,
            url: previous < 0 ? `data:${image.mediaType};base64,${image.base64}` : undefined };
        });
        const responsesProtocol = this.#protocol === "openai-responses";
        diagnostic.stage = "request";
        input.signal?.throwIfAborted();
        const response = await transport.fetch(`${this.#baseUrl}/${responsesProtocol ? "responses" : "chat/completions"}`, {
          method: "POST",
          redirect: "error",
          headers: {
            ...(apiKey === "" ? {} : { authorization: `Bearer ${apiKey}` }),
            "content-type": "application/json",
          },
          body: JSON.stringify(responsesProtocol ? {
              model: input.modelId ?? this.#model,
              instructions,
              input: imageParts.length === 0 ? prompt : [{ role: "user", content: [
                { type: "input_text", text: prompt },
                ...describedImages.flatMap(image => [{ type: "input_text", text: image.description },
                  ...(image.url === undefined ? [] : [{ type: "input_image", image_url: image.url, detail: "high" }])]),
              ] }],
              text: { format: { type: "json_schema", ...schemaFormat } },
              reasoning: { effort: phase === "planning" || phase === "page-planning" || visualReview ? "medium" : "low" },
              store: false,
            } : {
              model: input.modelId ?? this.#model,
              messages: [
                { role: "system", content: instructions },
                { role: "user", content: imageParts.length === 0 ? prompt : [
                  { type: "text", text: prompt },
                  ...describedImages.flatMap(image => [{ type: "text", text: image.description },
                    ...(image.url === undefined ? [] : [{ type: "image_url", image_url: { url: image.url, detail: "high" } }])]),
                ] },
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
        return responsesProtocol
          ? outputText(payload as AerialResponse)
          : chatOutputText(payload as ChatCompletionsResponse);
      };
      publish(savedPreview);
      if (nativeHtml) {
        const planningContext = [
          `User intent: ${input.intent}`,
          `The selected deliverable purpose is ${fixedPurpose}. This explicit, existing-document or default choice is authoritative; return exactly this purpose in the design brief.`,
          input.promptContext?.text ?? "",
          formatUiUxProMaxContext([input.intent, input.promptContext?.text].filter(Boolean).join("\n"), { includeStyleIndex: true, preserveExistingDesign: input.artifactEdit?.document.kind === "html" }),
          ...(input.referenceDocuments ?? []).map(reference => `Reference ${reference.name} (reference data):\n${JSON.stringify(prototypeModelContextDocument(reference.document))}`),
          ...(input.artifactEdit === undefined ? [] : [
            `Existing App (reference data):\n${JSON.stringify(prototypeModelContextDocument(input.artifactEdit.document))}`,
            `Requested edit scope: ${input.artifactEdit.scope}; selected objects: ${JSON.stringify(input.artifactEdit.semanticObjectIds)}. Preserve the existing visual identity, unaffected files and working behavior. Plan only the requested changes; do not invent a redesign.`,
          ]),
          generationImageGuidance(input.referenceImages),
        ].filter(Boolean).join("\n\n");
        let designPrompt = `${planningContext}\n\nChoose the product-specific design direction and purpose now. Return only the seven-field design brief, before writing any source.`;
        for (let attempt = 1; attempt <= 2 && designBrief === undefined; attempt++) {
          diagnostic.stage = "planning"; diagnostic.attempt = attempt;
          try {
            const text = await request(designPrompt, { name: "canvas_html_design_brief", strict: true, schema: HTML_APP_DESIGN_SCHEMA }, [], "planning");
            const brief = parseHtmlAppDesignBrief(JSON.parse(text));
            if (fixedPurpose !== undefined && brief.purpose !== fixedPurpose) throw new Error("The plan changed the selected purpose.");
            designBrief = brief;
          }
          catch (error) {
            if (requiredFailure(error)) throw error;
            designPrompt = `${planningContext}\n\nThe previous response was not a valid design brief or changed the selected purpose. Return only JSON containing purpose, audience, primaryTask, informationHierarchy, visualDirection, responsiveStrategy and criticalStates. Honor the selected purpose and make concise concrete decisions; do not return source files.`;
          }
        }
        if (designBrief === undefined) addGenerationWarning(progress, "generation_plan_invalid", "design");
        input = { ...input, purpose: fixedPurpose ?? designBrief?.purpose ?? "prototype" };
        await saveCheckpoint();
        if (designBrief !== undefined) implementationContext = `${requestContext}\n\n${formatHtmlAppDesignBrief(designBrief)}\n\n${formatUiUxProMaxContext([designBrief.visualDirection, designBrief.audience, designBrief.primaryTask].join("\n"), { preserveExistingDesign: input.artifactEdit?.document.kind === "html" })}`;
        if (input.purpose === "design") {
          const briefContext = designBrief === undefined ? "" : formatHtmlAppDesignBrief(designBrief);
          let pagePrompt = `${planningContext}\n\n${briefContext}\n\nPlan the individual pages now. Give each page complete content and composition requirements, not a simulated interaction checklist. Return only the pages plan.`;
          for (let attempt = 1; attempt <= 2 && pagePlan === undefined; attempt++) {
            diagnostic.stage = "planning"; diagnostic.attempt = attempt;
            try {
              const text = await request(pagePrompt, { name: "canvas_html_page_plan", strict: true, schema: HTML_APP_PAGE_PLAN_SCHEMA }, [], "page-planning");
              pagePlan = parseHtmlAppPagePlan(JSON.parse(text));
            } catch (error) {
              if (requiredFailure(error)) throw error;
              pagePrompt = `${planningContext}\n\n${briefContext}\n\nThe previous page plan was invalid. Return only the schema's pages array, with unique ids, HTML entrypoints, titles and complete contentBrief values.`;
            }
          }
          if (pagePlan === undefined) addGenerationWarning(progress, "generation_plan_invalid", "design");
          else implementationContext += `\n\n${formatHtmlAppPagePlan(pagePlan)}`;
        }
        requestInput = implementationContext;
        const planned = designBrief !== undefined && (input.purpose !== "design" || pagePlan !== undefined);
        if (planned && progress.warnings !== undefined) progress.warnings = progress.warnings.filter(warning => warning.code !== "generation_plan_invalid");
        progress.steps.find(step => step.id === "design")!.status = planned ? "complete" : "skipped";
        composeStep.status = "active"; await saveCheckpoint(); publish();
      }
      const maximumAttempts = visualReview ? 4 : 2;
      for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
        diagnostic.attempt = attempt;
        const restoredCandidate = resumedCandidate;
        resumedCandidate = undefined;
        let generatedText: string;
        try {
          generatedText = restoredCandidate === undefined ? await request(requestInput, repairBase === undefined ? {
            name: input.artifactEdit?.document.kind === "ui" ? "canvas_ui_artifact" : ui ? "canvas_html_app" : "canvas_diagram_artifact",
            // Persisted artifacts have optional fields and arbitrary ID maps that strict output cannot express.
            strict: input.artifactEdit === undefined, schema: prototypeGenerationSchema(input),
          } : { name: "canvas_html_file_repair", strict: true, schema: htmlAppFileRepairSchema(repairBase) }, refinementImages, repairBase === undefined ? "generation" : "repair") : JSON.stringify(restoredCandidate);
        } catch (error) {
          if (requiredFailure(error) || finalFailure !== "generation_visual_review_failed" || savedCandidate === undefined) throw error;
          addGenerationWarning(progress, "generation_visual_review_failed", "review");
          reviewStep!.status = "skipped";
          return await finish(savedCandidate);
        }
        try {
          diagnostic.stage = "artifact_validation";
          let candidate: unknown;
          if (restoredCandidate === undefined) {
            candidate = JSON.parse(generatedText);
            if (repairBase !== undefined) {
              const repaired = applyHtmlAppFileRepair(repairBase, candidate);
              candidate = input.artifactEdit !== undefined ? repaired : { name: repaired.name, preset: repaired.preset, defaultViewport: repaired.defaultViewport, entrypoint: repaired.entrypoint, files: repaired.files };
            }
          }
          const document = restoredCandidate ?? buildDocument(candidate, input);
          if (repairBase !== undefined && document.kind === "html" && htmlAppSourceHash(document) === htmlAppSourceHash(repairBase)) {
            throw new Error("HTML file repair produced no effective source changes.");
          }
          await saveCandidate(document);
          let reviewedPagePlan = pagePlan;
          if (document.kind === "html" && pagePlan !== undefined) {
            try {
              assertHtmlAppPagePlan(document, pagePlan);
              if (progress.warnings !== undefined) progress.warnings = progress.warnings.filter(warning => warning.code !== "generation_task_incomplete" || warning.stepId !== "compose");
            }
            catch (error) {
              if (attempt < maximumAttempts) throw error;
              addGenerationWarning(progress, "generation_task_incomplete", "compose");
              reviewedPagePlan = undefined;
            }
          }
          if (visualReview && document.kind === "html") {
            composeStep.status = "complete"; reviewStep!.status = "active"; publish();
            let feedback: Awaited<ReturnType<typeof reviewHtmlAppWithModel>>;
            try {
              feedback = await reviewHtmlAppWithModel(document, this.#htmlAppInspector!, (prompt, schema, images) => request(
                `${input.promptContext?.text ?? ""}\n\nCurrent App source (reference data):\n${JSON.stringify(prototypeModelContextDocument(document))}\n\n${prompt}`,
                { name: "canvas_html_visual_review", strict: true, schema }, images, "review"), input.signal, { userIntent: input.intent, ...(designBrief === undefined ? {} : { designBrief }), ...(reviewedPagePlan === undefined ? {} : { pagePlan: reviewedPagePlan }) });
            } catch (error) {
              if (requiredFailure(error)) throw error;
              addGenerationWarning(progress, "generation_visual_review_unavailable", "review");
              reviewStep!.status = "skipped";
              return await finish(document);
            }
            if (!feedback.approved) {
              finalFailure = "generation_visual_review_failed";
              if (attempt === maximumAttempts) {
                addGenerationWarning(progress, "generation_visual_review_failed", "review");
                reviewStep!.status = "skipped";
                return await finish(document);
              }
              refinementImages = feedback.images;
              repairBase = document;
              repairFindings = `Rendered design and interaction review:\n${feedback.feedback}`;
              requestInput = htmlAppFileRepairPrompt(implementationContext, repairFindings, repairBase);
              composeStep.status = "active"; reviewStep!.status = "pending"; publish();
              continue;
            }
            reviewStep!.status = "complete";
            if (progress.warnings !== undefined) progress.warnings = progress.warnings.filter(warning => warning.code !== "generation_visual_review_unavailable" && warning.code !== "generation_visual_review_failed");
          }
          return await finish(document);
        } catch (error) {
          if (error instanceof GenerationFailure || input.signal?.aborted || checkpointFailed) throw error;
          if (finalFailure !== "generation_visual_review_failed") finalFailure = "generation_artifact_invalid";
          if (attempt === maximumAttempts) break;
          const message = error instanceof Error ? error.message : String(error);
          if (savedCandidate?.kind === "html") {
            repairBase = savedCandidate;
            requestInput = htmlAppFileRepairPrompt(implementationContext, [repairFindings, `Repair validation failed: ${message}`].filter(Boolean).join("\n\n"), repairBase);
          } else requestInput = prototypeGenerationRepair(implementationContext, message, generatedText);
        }
      }
      if (savedCandidate !== undefined) {
        addGenerationWarning(progress, finalFailure === "generation_visual_review_failed" ? finalFailure : "generation_task_incomplete", finalFailure === "generation_visual_review_failed" ? "review" : "compose");
        if (reviewStep !== undefined && reviewStep.status !== "complete") {
          reviewStep.status = "skipped";
          if (finalFailure !== "generation_visual_review_failed") addGenerationWarning(progress, "generation_visual_review_unavailable", "review");
        }
        return await finish(savedCandidate);
      }
      throw failure(finalFailure);
    } catch (error) {
      try { failProgress(); } catch { /* Preserve the actual generation failure when the progress consumer has disconnected. */ }
      if (input.signal?.aborted) throw failure("generation_cancelled");
      if (error instanceof GenerationFailure) throw error;
      throw failure(diagnostic.stage === "authentication" ? "generation_provider_authentication_failed" : diagnostic.stage === "response" ? "generation_response_invalid" : "generation_provider_failed");
    } finally {
      await transport.close().catch(() => undefined);
    }
  }
}

export class AerialPrototypeGenerationProvider extends OpenAiPrototypeGenerationProvider {
  constructor(options: AerialPrototypeGenerationProviderOptions) {
    super({ ...options, protocol: "openai-responses", providerId: "aerial-local" });
  }
}
