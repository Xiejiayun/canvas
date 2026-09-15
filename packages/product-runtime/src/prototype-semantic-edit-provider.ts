import { readFile } from "node:fs/promises";

import {
  validatePrototypeArtifactDocument,
  evaluateUiPrototype,
  type DiagramNode,
  type PrototypeArtifactDocument,
  type UiNode,
} from "@societas/prototype-artifacts";
import type { PromptContextProjection } from "@societas/project-context";
import type { GenerationInteractionHandler } from "./generation-interaction.js";
import type { PrototypeGenerationProgress } from "./prototype-generation-provider.js";
import { AerialPrototypeGenerationProvider } from "./prototype-generation-provider.js";
import { validateScopedArtifactEdit } from "./scoped-artifact-edit.js";
import type { HtmlAppInspector } from "./html-app-inspector.js";
import type { PrototypeGenerationImage } from "./generation-images.js";

export interface PrototypeSemanticEditInput {
  purpose?: "design" | "prototype";
  referenceImages?: PrototypeGenerationImage[];
  document: PrototypeArtifactDocument;
  scope: "prototype" | "page" | "selection";
  pageId?: string;
  semanticObjectIds: readonly string[];
  intent: string;
  promptContext?: PromptContextProjection;
  now: string;
  modelId?: string;
  signal?: AbortSignal;
  onProgress?(progress: PrototypeGenerationProgress): void;
  onInteraction?: GenerationInteractionHandler;
}

export interface PrototypeSemanticEditResult {
  document: PrototypeArtifactDocument;
  previewRefs: string[];
  providerId: string;
  summary: string;
}

export interface PrototypeSemanticEditProvider {
  readonly id: string;
  edit(input: PrototypeSemanticEditInput): Promise<PrototypeSemanticEditResult>;
}

export interface AerialPrototypeSemanticEditProviderOptions {
  htmlAppInspector?: HtmlAppInspector;
  baseUrl: string;
  apiKeyFile: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

interface AerialResponse {
  output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
}

type JsonRecord = Record<string, unknown>;

const MAX_SEMANTIC_TARGETS = 64;
const MAX_PROJECTION_BYTES = 128 * 1024;
const nullableText = { type: ["string", "null"] } as const;
const nullableNumber = { type: ["number", "null"] } as const;
const PATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 240 },
    pageName: nullableText,
    changes: {
      type: "array",
      maxItems: 64,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          objectId: { type: "string", minLength: 1 },
          x: nullableNumber,
          y: nullableNumber,
          width: nullableNumber,
          height: nullableNumber,
          text: nullableText,
          label: nullableText,
          placeholder: nullableText,
          alt: nullableText,
          fill: nullableText,
          color: nullableText,
        },
        required: [
          "objectId", "x", "y", "width", "height", "text", "label",
          "placeholder", "alt", "fill", "color",
        ],
      },
    },
  },
  required: ["summary", "pageName", "changes"],
} as const;

const EDIT_INSTRUCTIONS = `You edit an existing Canvas Prototype through a capability-scoped patch.
Return only updates to the object IDs supplied in the request. Never create, delete, reparent, or rename IDs.
Use null for every field that should remain unchanged. Dimensions must stay positive.
For a selection task, pageName must be null and every change must target the declared selection.
For a page task, you may rename the declared page and edit existing objects on that page only.
Use text only for text nodes, label only for button, input or Diagram nodes, placeholder only for input nodes, alt only for image nodes, fill only for container nodes, and color only for text nodes. Input labels are visible accessible names. Existing form actions, presentation, tokens, platform, state and brief semantics must remain intact. Use existing token references for color/fill when the projection supplies them.
Make the smallest coherent edit that satisfies the user intent and summarize it in one short sentence.`;

function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`semantic edit ${label} must be an object`);
  }
  return value as JsonRecord;
}

function exact(value: JsonRecord, fields: readonly string[], label: string): void {
  const allowed = new Set(fields);
  const unexpected = Object.keys(value).find((field) => !allowed.has(field));
  if (unexpected !== undefined) throw new Error(`semantic edit ${label}.${unexpected} is not allowed`);
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`semantic edit ${label} must be a non-empty string`);
  }
  return value.trim();
}

function optionalText(value: unknown, label: string, maxLength: number): string | undefined {
  return value === null ? undefined : text(value, label, maxLength);
}

function optionalNumber(value: unknown, label: string, positive = false): number | undefined {
  if (value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 20_000) {
    throw new Error(`semantic edit ${label} must be finite`);
  }
  if (positive && value <= 0) throw new Error(`semantic edit ${label} must be positive`);
  return value;
}

function outputText(response: AerialResponse): string {
  for (const output of response.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("semantic edit returned no output text");
}

interface SemanticTargetProjection {
  projection: unknown;
  targets: Map<string, UiNode | DiagramNode>;
  pageId?: string;
}

function boundedProjection(target: SemanticTargetProjection): SemanticTargetProjection {
  if (target.targets.size > MAX_SEMANTIC_TARGETS) {
    throw new Error(`semantic edit exceeds the ${MAX_SEMANTIC_TARGETS}-object target limit`);
  }
  const sizeBytes = new TextEncoder().encode(JSON.stringify(target.projection)).byteLength;
  if (sizeBytes > MAX_PROJECTION_BYTES) {
    throw new Error(`semantic edit projection exceeds the ${MAX_PROJECTION_BYTES}-byte limit`);
  }
  return target;
}

function selectionObjectIds(input: PrototypeSemanticEditInput): string[] {
  const objectIds = [...input.semanticObjectIds];
  if (objectIds.length === 0) throw new Error("selection semantic edit requires object IDs");
  if (new Set(objectIds).size !== objectIds.length) {
    throw new Error("selection semantic edit object IDs must be unique");
  }
  return objectIds;
}

function targetProjection(input: PrototypeSemanticEditInput): SemanticTargetProjection {
  if (input.document.kind === "blank") throw new Error("blank Prototypes do not expose semantic objects");
  if (input.document.kind === "html") throw new Error("HTML Apps use whole-App source edits, not semantic node patches");
  if (input.document.kind === "ui") {
    const pageId = input.pageId;
    const page = pageId === undefined ? undefined : input.document.pages[pageId];
    if (page === undefined) throw new Error("semantic UI edit does not identify an existing page");
    const allowedIds = input.scope === "page" ? Object.keys(page.nodes).sort() : selectionObjectIds(input);
    const targets = new Map<string, UiNode>();
    for (const id of allowedIds) {
      const node = page.nodes[id];
      if (node === undefined) throw new Error(`semantic object ${id} is not on page ${pageId}`);
      targets.set(id, node);
    }
    const projection = input.scope === "page"
      ? { kind: "ui", page, allowedObjectIds: allowedIds, tokens: input.document.experience?.tokens }
      : {
          kind: "ui",
          page: { id: page.id, name: page.name, width: page.width, height: page.height },
          nodes: Object.fromEntries(targets),
          allowedObjectIds: allowedIds,
          tokens: input.document.experience?.tokens,
        };
    return boundedProjection({
      projection,
      targets,
      pageId: pageId!,
    });
  }
  if (input.scope === "page") throw new Error("page semantic edits require a UI Prototype");
  const allowedIds = selectionObjectIds(input);
  const targets = new Map<string, DiagramNode>();
  for (const id of allowedIds) {
    const node = input.document.nodes[id];
    if (node === undefined) throw new Error(`semantic object ${id} is not in the Diagram`);
    targets.set(id, node);
  }
  return boundedProjection({
    projection: {
      kind: "diagram",
      nodes: Object.fromEntries(targets),
      incidentEdges: Object.values(input.document.edges).filter(
        (edge) => targets.has(edge.sourceNodeId) || targets.has(edge.targetNodeId),
      ),
      allowedObjectIds: allowedIds,
    },
    targets,
  });
}

function applyPatch(
  input: PrototypeSemanticEditInput,
  payload: unknown,
): PrototypeSemanticEditResult {
  const root = record(payload, "response");
  exact(root, ["summary", "pageName", "changes"], "response");
  const summary = text(root["summary"], "summary", 240);
  const pageName = optionalText(root["pageName"], "pageName", 100);
  if (!Array.isArray(root["changes"]) || root["changes"].length > 64) {
    throw new Error("semantic edit changes must be an array with at most 64 entries");
  }
  const target = targetProjection(input);
  if (input.scope === "selection" && pageName !== undefined) {
    throw new Error("selection semantic edit cannot rename a page");
  }
  const next = structuredClone(input.document);
  const seen = new Set<string>();
  let changed = false;
  for (const [index, rawChange] of root["changes"].entries()) {
    const change = record(rawChange, `changes[${index}]`);
    exact(change, [
      "objectId", "x", "y", "width", "height", "text", "label",
      "placeholder", "alt", "fill", "color",
    ], `changes[${index}]`);
    const objectId = text(change["objectId"], `changes[${index}].objectId`, 200);
    if (seen.has(objectId)) throw new Error(`semantic edit repeats object ${objectId}`);
    seen.add(objectId);
    if (!target.targets.has(objectId)) throw new Error(`semantic edit targets undeclared object ${objectId}`);
    const node = next.kind === "ui"
      ? next.pages[target.pageId!]!.nodes[objectId]
      : next.kind === "diagram" ? next.nodes[objectId] : undefined;
    if (node === undefined) throw new Error(`semantic edit object ${objectId} disappeared`);
    const numbers = {
      x: optionalNumber(change["x"], `changes[${index}].x`),
      y: optionalNumber(change["y"], `changes[${index}].y`),
      width: optionalNumber(change["width"], `changes[${index}].width`, true),
      height: optionalNumber(change["height"], `changes[${index}].height`, true),
    };
    for (const [field, value] of Object.entries(numbers)) {
      if (value !== undefined && node[field as keyof typeof numbers] !== value) {
        Object.assign(node, { [field]: value });
        changed = true;
      }
    }
    const typed = {
      text: optionalText(change["text"], `changes[${index}].text`, 1_000),
      label: optionalText(change["label"], `changes[${index}].label`, 240),
      placeholder: optionalText(change["placeholder"], `changes[${index}].placeholder`, 240),
      alt: optionalText(change["alt"], `changes[${index}].alt`, 500),
      fill: optionalText(change["fill"], `changes[${index}].fill`, 256),
      color: optionalText(change["color"], `changes[${index}].color`, 256),
    };
    for (const [field, value] of Object.entries(typed)) {
      if (value === undefined) continue;
      const allowed = (field === "text" && node.type === "text")
        || (field === "label" && (next.kind === "diagram" || node.type === "button" || node.type === "input"))
        || (field === "placeholder" && node.type === "input")
        || (field === "alt" && node.type === "image")
        || (field === "fill" && node.type === "container")
        || (field === "color" && node.type === "text");
      if (!allowed) throw new Error(`semantic edit field ${field} is invalid for ${node.type}`);
      if ((node as unknown as JsonRecord)[field] !== value) {
        Object.assign(node, { [field]: value });
        changed = true;
      }
      if (next.kind === "ui" && (field === "fill" || field === "color") && "presentation" in node && node.presentation !== undefined) {
        const property = field === "fill" ? "background" : "color";
        if (node.presentation[property] !== value) { node.presentation[property] = value; changed = true; }
      }
    }
  }
  if (pageName !== undefined && next.kind === "ui") {
    const page = next.pages[target.pageId!]!;
    if (page.name !== pageName) {
      page.name = pageName;
      changed = true;
    }
  }
  if (!changed) throw new Error("semantic edit produced no effective changes");
  next.updatedAt = input.now;
  validatePrototypeArtifactDocument(next);
  if (next.kind === "ui" && next.experience !== undefined && input.document.kind === "ui") {
    const key = (finding: { code: string; pageId?: string; nodeId?: string }) => `${finding.code}:${finding.pageId ?? ""}:${finding.nodeId ?? ""}`;
    const existing = new Set(evaluateUiPrototype(input.document).findings.filter((finding) => finding.severity === "error").map(key));
    const introduced = evaluateUiPrototype(next).findings.filter((finding) => finding.severity === "error" && !existing.has(key(finding)));
    if (introduced.length > 0) throw new Error(`semantic edit introduces UI quality failures: ${introduced.slice(0, 12).map((finding) => `${finding.code} ${finding.nodeId ?? finding.pageId ?? ""}: ${finding.message}`).join("; ")}`);
  }
  return {
    document: next,
    previewRefs: input.scope === "page" ? [target.pageId!] : [...input.semanticObjectIds],
    providerId: "aerial-local",
    summary,
  };
}

export const deterministicPrototypeSemanticEditProvider: PrototypeSemanticEditProvider = {
  id: "deterministic-demo",
  async edit(input) {
    const next = structuredClone(input.document);
    if (next.kind === "html") {
      next.name = `${next.name} · Revised`;
      return { document: validateScopedArtifactEdit(input, next, input.now), previewRefs: [next.prototypeId], providerId: "deterministic-demo", summary: "Prepared a local demo App title revision." };
    }
    const target = targetProjection(input);
    if (input.scope === "page" && next.kind === "ui") {
      const page = next.pages[target.pageId!]!;
      page.name = `${page.name} · Revised`;
    } else {
      for (const objectId of input.semanticObjectIds) {
        const node = next.kind === "ui"
          ? next.pages[target.pageId!]!.nodes[objectId]
          : next.kind === "diagram" ? next.nodes[objectId] : undefined;
        if (node === undefined) throw new Error(`semantic object ${objectId} is missing`);
        node.x += 24;
        node.y += 16;
      }
    }
    next.updatedAt = input.now;
    validatePrototypeArtifactDocument(next);
    return {
      document: next,
      previewRefs: input.scope === "page" ? [target.pageId!] : [...input.semanticObjectIds],
      providerId: "deterministic-demo",
      summary: `semantic ${input.scope} Prototype proposal`,
    };
  },
};

export class AerialPrototypeSemanticEditProvider implements PrototypeSemanticEditProvider {
  readonly id = "aerial-local";
  readonly #baseUrl: string;
  readonly #apiKeyFile: string;
  readonly #model: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;
  readonly #htmlAppInspector: HtmlAppInspector | undefined;

  constructor(options: AerialPrototypeSemanticEditProviderOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#apiKeyFile = options.apiKeyFile;
    this.#model = options.model;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
    this.#htmlAppInspector = options.htmlAppInspector;
  }

  async edit(input: PrototypeSemanticEditInput): Promise<PrototypeSemanticEditResult> {
    if (input.document.kind === "html") {
      const result = await new AerialPrototypeGenerationProvider({ baseUrl: this.#baseUrl, apiKeyFile: this.#apiKeyFile, model: this.#model, timeoutMs: this.#timeoutMs, fetchImpl: this.#fetch, readApiKey: this.#readApiKey, ...(this.#htmlAppInspector === undefined ? {} : { htmlAppInspector: this.#htmlAppInspector }) }).generate({
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }),
        kind: input.document.preset, prototypeId: input.document.prototypeId, intent: input.intent, now: input.now,
        artifactEdit: input, ...(input.promptContext === undefined ? {} : { promptContext: input.promptContext }),
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...(input.signal === undefined ? {} : { signal: input.signal }), ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
      });
      return { document: result.document, previewRefs: [input.document.prototypeId], providerId: result.providerId, summary: "Prepared native HTML App source edits; identity and source validation passed." };
    }
    const target = targetProjection(input);
    const intent = text(input.intent, "intent", 8_000);
    const requestContext = `Scope: ${input.scope}\nUser intent: ${intent}\n${input.promptContext === undefined ? "" : `Pinned Project context:\n${input.promptContext.text}\n`}Target projection:\n${JSON.stringify(target.projection)}`;
    const apiKey = (await this.#readApiKey(this.#apiKeyFile)).trim();
    if (apiKey.length === 0) throw new Error("Aerial API key file is empty");
    let requestInput = requestContext;
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const response = await this.#fetch(`${this.#baseUrl}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: this.#model,
          instructions: EDIT_INSTRUCTIONS,
          input: requestInput,
          text: { format: { type: "json_schema", name: "canvas_semantic_patch", strict: true, schema: PATCH_SCHEMA } },
          reasoning: { effort: "low" },
          max_output_tokens: 2_000,
          store: false,
        }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) throw new Error(`Aerial semantic edit failed with HTTP ${response.status}`);
      const generatedText = outputText(await response.json() as AerialResponse);
      try {
        return applyPatch(input, JSON.parse(generatedText));
      } catch (error) {
        lastError = error;
        if (attempt === 2) break;
        requestInput = `${requestContext}\n\nRepair this semantic patch. Return a complete corrected patch.\nValidation error: ${error instanceof Error ? error.message : String(error)}\nPrevious patch:\n${generatedText}`;
      }
    }
    throw lastError;
  }
}
