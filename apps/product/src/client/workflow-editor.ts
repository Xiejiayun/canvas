import {
  WORKFLOW_BLOCK_PORTS,
  validateWorkflowGraphDocument,
  type WorkflowBlock,
  type WorkflowBlockKind,
  type WorkflowEdge,
  type WorkflowGraphDocument,
} from "@societas/workflow-graph/client";
import { BROWSER_ACTION_TYPES, type BrowserActionType } from "@societas/browser-protocol";
import { NATIVE_EXPORT_MAX_OUTPUT_BYTES } from "@societas/editable-artifact-contracts/browser";
import { countLabel } from "./count-label";

const BLOCK_LABELS: Readonly<Record<WorkflowBlockKind, string>> = {
  input: "Input",
  source: "Source",
  list: "List",
  table: "Table",
  prompt: "Prompt",
  research: "Research",
  "deep-research": "Deep Research",
  browser: "Browser",
  image: "Image",
  prototype: "Prototype",
  diagram: "Diagram",
  "native-edit": "Poster / Scene edit",
  review: "Review",
  export: "Export",
};

export const DEFAULT_WORKFLOW_IMAGE_PROMPT = "Create a polished editorial image that fits the supplied context.";

export interface WorkflowConnection {
  edgeId: string;
  sourceBlockId: string;
  sourcePortId: string;
  targetBlockId: string;
  targetPortId: string;
}

export interface WorkflowListExpansionItem {
  itemId: string;
  text: string;
}

export type WorkflowListExpansionTarget = "prompt" | "research";

export interface WorkflowListExpansionResult {
  graph: WorkflowGraphDocument;
  targetBlockIds: string[];
}

export interface WorkflowTableView {
  webSearchUsed: boolean;
  columns: Array<{ columnId: string; label: string }>;
  rows: Array<{ rowId: string; values: string[]; sourceUrls: string[] }>;
  sources: Array<{ url: string; title: string }>;
}

export interface WorkflowDeepResearchView {
  mode: "simulated" | "live";
  plannerModelId: string;
  writerModelId: string;
  webSearchUsed: boolean;
  documentSearchUsed: boolean;
  plan: {
    title: string;
    objective: string;
    steps: Array<{ stepId: string; question: string }>;
  };
  steps: Array<{ stepId: string; question: string; summary: string }>;
  report: {
    title: string;
    executiveSummary: string;
    sections: Array<{ heading: string; body: string; sourceUrls: string[]; sourceRefs: string[] }>;
    limitations: string[];
  };
  sources: {
    web: Array<{ url: string; title: string }>;
    documents: Array<{
      sourceId: string;
      title: string;
      kind: string;
      processedCharacters: number;
      inputCharacters: number;
      truncated: boolean;
    }>;
  };
}

export interface WorkflowImageView {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  contentUrl: string;
  mediaType: string;
  width: number;
  height: number;
  sizeBytes: number;
  contentHash: string;
  providerId: string;
  modelId: string;
  mode: "simulated" | "live";
  prompt: string;
  recipe: Record<string, unknown>;
  provenance: Record<string, unknown>;
  createdAt: string;
  requestId?: string;
  revisedPrompt?: string;
}

export interface WorkflowDeliverableView {
  artifactId: string;
  revisionId: string;
  format: "html" | "zip" | "png" | "pdf" | "pptx" | "docx" | "xlsx" | "jpeg" | "jpg" | "webp" | "svg" | "json" | "poster" | "glb" | "stl" | "scene";
  previewUrl?: string;
  downloadUrl: string;
  filename: string;
  mediaType: string;
  sizeBytes: number;
  contentHash: string;
  sourceContentHash: string;
  builderVersion: string;
  pageCount?: number;
  sourcePageCount?: number;
  worksheetCount?: number;
  widthPx?: number;
  heightPx?: number;
  nativeExportId?: string;
  resourceManifestHash?: string;
  optionsHash?: string;
  fontSetHash?: string;
  diagramDownload?: "svg" | "png" | "json";
}

export function workflowBlockLabel(kind: WorkflowBlockKind): string {
  return BLOCK_LABELS[kind];
}

export function createWorkflowBlock(
  kind: WorkflowBlockKind,
  blockId: string,
  index: number,
): WorkflowBlock {
  const base = {
    blockId,
    kind,
    label: BLOCK_LABELS[kind],
    position: { x: 90 + (index % 3) * 300, y: 100 + Math.floor(index / 3) * 230 },
  };
  if (kind === "input") return { ...base, kind, config: { text: "Describe what to create" } };
  if (kind === "source") return { ...base, kind, config: { sourceRefs: [] } };
  if (kind === "list") return {
    ...base,
    kind,
    config: { prompt: "Turn the supplied context into an actionable list.", items: [], maxItems: 10 },
  };
  if (kind === "table") return {
    ...base,
    kind,
    config: { prompt: "Structure the supplied context as a concise table.", columns: [], rows: [], maxRows: 20, webSearch: false },
  };
  if (kind === "prompt") return { ...base, kind, config: { template: "Turn this context into clear instructions." } };
  if (kind === "research") return { ...base, kind, config: { instructions: "Find evidence and state uncertainty." } };
  if (kind === "deep-research") return {
    ...base,
    kind,
    config: {
      instructions: "Plan a rigorous investigation, distinguish claims from evidence, and state uncertainty.",
      webSearch: false,
      documentSearch: true,
      allowedDomains: [],
      blockedDomains: [],
      categories: [],
      startDate: "",
      endDate: "",
      documentSourceIds: [],
      maxSteps: 3,
      plannerModelId: "",
      writerModelId: "",
    },
  };
  if (kind === "browser") return {
    ...base,
    kind,
    config: {
      instructions: "Inspect the site visually, complete the task within policy, and report only what the browser proves.",
      startUrl: "https://example.com/",
      allowedDomains: ["example.com"],
      allowedActions: [...BROWSER_ACTION_TYPES],
      readOnly: true,
      maxSteps: 12,
      timeoutSeconds: 120,
      maxScreenshotBytes: 1_000_000,
      maxTotalBytes: 8_000_000,
      modelId: "",
    },
  };
  if (kind === "image") return {
    ...base,
    kind,
    config: {
      mode: "generate",
      prompt: DEFAULT_WORKFLOW_IMAGE_PROMPT,
      sourceRevisionId: "",
      maskRevisionId: "",
      size: "1024x1024",
      quality: "medium",
      format: "png",
      crop: { enabled: false, x: 0, y: 0, width: 1024, height: 1024 },
      adjustments: { brightness: 0, contrast: 0, saturation: 0, blur: 0 },
      expand: { enabled: false, top: 0, right: 0, bottom: 0, left: 0, fillMode: "edge", prompt: "" },
    },
  };
  if (kind === "prototype") return { ...base, kind, config: { intent: "Build a polished web experience." } };
  if (kind === "diagram") return { ...base, kind, config: { intent: "Create a clear system diagram." } };
  if (kind === "native-edit") return { ...base, kind, config: {
    intent: "", boardId: "", placementId: "", artifactId: "", revisionId: "", scope: "document", pageId: "", objectIds: [],
  } };
  if (kind === "review") return { ...base, kind, config: { rubric: "Check structure, clarity, and completeness." } };
  return { ...base, kind, config: { format: "html" } };
}

export function workflowStarterBlocks(blockId: string): WorkflowBlock[] {
  return [createWorkflowBlock("input", blockId, 0)];
}

export function connectWorkflowGraph(
  graph: WorkflowGraphDocument,
  connection: WorkflowConnection,
): WorkflowGraphDocument {
  const edge: WorkflowEdge = { ...connection };
  const next = { ...graph, edges: [...graph.edges, edge] };
  validateWorkflowGraphDocument(next);
  return next;
}

export function removeWorkflowBlocks(
  graph: WorkflowGraphDocument,
  blockIds: readonly string[],
): WorkflowGraphDocument {
  const removed = new Set(blockIds);
  return {
    ...graph,
    blocks: graph.blocks.filter((block) => !removed.has(block.blockId)),
    edges: graph.edges.filter(
      (edge) => !removed.has(edge.sourceBlockId) && !removed.has(edge.targetBlockId),
    ),
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function httpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function readWorkflowListItems(value: unknown): WorkflowListExpansionItem[] | undefined {
  const envelope = record(value);
  if (envelope === undefined || !Array.isArray(envelope["items"])) return undefined;
  const itemIds = new Set<string>();
  const items = envelope["items"].map((raw): WorkflowListExpansionItem | undefined => {
    const item = record(raw);
    const context = record(item?.["context"]);
    if (
      item === undefined
      || context === undefined
      || typeof item["itemId"] !== "string"
      || item["itemId"].length === 0
      || itemIds.has(item["itemId"])
      || context["kind"] !== "text"
      || typeof context["value"] !== "string"
      || context["value"].trim().length === 0
      || context["value"].length > 512
    ) return undefined;
    itemIds.add(item["itemId"]);
    return { itemId: item["itemId"], text: context["value"].trim() };
  });
  return items.length > 0 && items.length <= 50 && items.every((item) => item !== undefined)
    ? items as WorkflowListExpansionItem[]
    : undefined;
}

export function readWorkflowTable(value: unknown): WorkflowTableView | undefined {
  const table = record(value);
  if (
    table === undefined
    || typeof table["webSearchUsed"] !== "boolean"
    || !Array.isArray(table["columns"])
    || table["columns"].length < 1
    || table["columns"].length > 12
    || !Array.isArray(table["rows"])
    || table["rows"].length < 1
    || table["rows"].length > 50
    || !Array.isArray(table["sources"])
    || table["sources"].length > 100
  ) return undefined;
  const columnIds = new Set<string>();
  const columns = table["columns"].map((raw): WorkflowTableView["columns"][number] | undefined => {
    const column = record(raw);
    if (
      column === undefined
      || typeof column["columnId"] !== "string"
      || column["columnId"].length === 0
      || columnIds.has(column["columnId"])
      || typeof column["label"] !== "string"
      || column["label"].length === 0
      || column["label"].length > 80
    ) return undefined;
    columnIds.add(column["columnId"]);
    return { columnId: column["columnId"], label: column["label"] };
  });
  if (columns.some((column) => column === undefined)) return undefined;
  const expectedColumnIds = columns.map((column) => column!.columnId);
  const rowIds = new Set<string>();
  const rows = table["rows"].map((raw): WorkflowTableView["rows"][number] | undefined => {
    const row = record(raw);
    if (
      row === undefined
      || typeof row["rowId"] !== "string"
      || row["rowId"].length === 0
      || rowIds.has(row["rowId"])
      || !Array.isArray(row["cells"])
      || row["cells"].length !== expectedColumnIds.length
      || !Array.isArray(row["sourceUrls"])
      || row["sourceUrls"].length > 8
      || row["sourceUrls"].some((url) => typeof url !== "string")
      || new Set(row["sourceUrls"]).size !== row["sourceUrls"].length
    ) return undefined;
    const values = row["cells"].map((rawCell, index): string | undefined => {
      const cell = record(rawCell);
      return cell !== undefined
        && cell["columnId"] === expectedColumnIds[index]
        && typeof cell["value"] === "string"
        && cell["value"].length <= 512
        ? cell["value"]
        : undefined;
    });
    if (values.some((cell) => cell === undefined)) return undefined;
    rowIds.add(row["rowId"]);
    return { rowId: row["rowId"], values: values as string[], sourceUrls: [...row["sourceUrls"]] as string[] };
  });
  if (rows.some((row) => row === undefined)) return undefined;
  const sources = table["sources"].map((raw): WorkflowTableView["sources"][number] | undefined => {
    const source = record(raw);
    return source !== undefined
      && typeof source["url"] === "string"
      && source["url"].length <= 2_048
      && httpUrl(source["url"])
      && typeof source["title"] === "string"
      && source["title"].length > 0
      && source["title"].length <= 300
      ? { url: source["url"], title: source["title"] }
      : undefined;
  });
  if (sources.some((source) => source === undefined)) return undefined;
  const sourceUrls = new Set(sources.map((source) => source!.url));
  if (sourceUrls.size !== sources.length) return undefined;
  if (rows.some((row) => row!.sourceUrls.some((url) => !sourceUrls.has(url)))) return undefined;
  return {
    webSearchUsed: table["webSearchUsed"],
    columns: columns as WorkflowTableView["columns"],
    rows: rows as WorkflowTableView["rows"],
    sources: sources as WorkflowTableView["sources"],
  };
}

function readWorkflowImage(value: unknown): WorkflowImageView | undefined {
  const item = record(value);
  if (item === undefined) return undefined;
  const allowed = new Set([
    "schemaVersion", "artifactId", "revisionId", "revisionNumber", "contentUrl", "mediaType", "width", "height",
    "sizeBytes", "contentHash", "recipe", "provenance", "createdAt", "providerId", "modelId", "mode", "prompt",
    "requestId", "revisedPrompt",
  ]);
  const recipe = record(item["recipe"]);
  const provenance = record(item["provenance"]);
  const mediaType = item["mediaType"];
  const width = item["width"];
  const height = item["height"];
  const sizeBytes = item["sizeBytes"];
  if (
    Reflect.ownKeys(item).some((key) => typeof key !== "string" || !allowed.has(key))
    || item["schemaVersion"] !== 1
    || typeof item["artifactId"] !== "string"
    || typeof item["revisionId"] !== "string"
    || !Number.isSafeInteger(item["revisionNumber"])
    || (item["revisionNumber"] as number) < 1
    || typeof item["contentUrl"] !== "string"
    || !item["contentUrl"].startsWith("/api/projects/")
    || (mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "image/webp" && mediaType !== "image/svg+xml")
    || !Number.isSafeInteger(width)
    || !Number.isSafeInteger(height)
    || !Number.isSafeInteger(sizeBytes)
    || (width as number) < 1
    || (height as number) < 1
    || (width as number) > 6_144
    || (height as number) > 6_144
    || (width as number) * (height as number) > 16_777_216
    || (sizeBytes as number) < 1
    || (sizeBytes as number) > 30_000_000
    || typeof item["contentHash"] !== "string"
    || !/^sha256:[a-f0-9]{64}$/u.test(item["contentHash"])
    || typeof item["providerId"] !== "string"
    || typeof item["modelId"] !== "string"
    || (item["mode"] !== "simulated" && item["mode"] !== "live")
    || typeof item["prompt"] !== "string"
    || recipe === undefined
    || provenance === undefined
    || typeof item["createdAt"] !== "string"
    || Number.isNaN(Date.parse(item["createdAt"]))
    || (item["requestId"] !== undefined && typeof item["requestId"] !== "string")
    || (item["revisedPrompt"] !== undefined && typeof item["revisedPrompt"] !== "string")
  ) return undefined;
  return {
    artifactId: item["artifactId"], revisionId: item["revisionId"], revisionNumber: item["revisionNumber"] as number,
    contentUrl: item["contentUrl"], mediaType, width: width as number,
    height: height as number, sizeBytes: sizeBytes as number, contentHash: item["contentHash"],
    providerId: item["providerId"], modelId: item["modelId"], mode: item["mode"], prompt: item["prompt"],
    recipe, provenance, createdAt: item["createdAt"],
    ...(item["requestId"] === undefined ? {} : { requestId: item["requestId"] as string }),
    ...(item["revisedPrompt"] === undefined ? {} : { revisedPrompt: item["revisedPrompt"] as string }),
  };
}

export function readWorkflowImages(value: unknown): WorkflowImageView[] {
  const direct = readWorkflowImage(value);
  if (direct !== undefined) return [direct];
  const batch = record(value);
  if (!Array.isArray(batch?.["items"]) || batch["items"].length > 50) return [];
  const images = batch["items"].map((raw) => {
    const item = record(raw);
    const context = record(item?.["context"]);
    return context?.["kind"] === "image-result" ? readWorkflowImage(context["value"]) : undefined;
  });
  return images.every((image) => image !== undefined) ? images as WorkflowImageView[] : [];
}

function protectedDeliverableUrl(value: unknown, extension: "html" | "zip" | "png" | "pdf" | "pptx" | "docx" | "xlsx"): value is string {
  return typeof value === "string"
    && value.length <= 2_048
    && !value.includes("\\")
    && !value.includes("?")
    && !value.includes("#")
    && /^\/api\/projects\/[^/]+\/artifacts\/[^/]+\/revisions\/[^/]+\/export\.(?:html|zip|png|pdf|pptx|docx|xlsx)$/u.test(value)
    && value.endsWith(`.${extension}`);
}

function readNativeWorkflowDeliverable(item: Record<string, unknown>, projectId?: string): WorkflowDeliverableView | undefined {
  const allowed = new Set(["schemaVersion", "artifactId", "revisionId", "format", "exportId", "url", "downloadUrl", "filename", "mediaType", "sizeBytes", "contentHash", "sourceContentHash", "resourceManifestHash", "optionsHash", "rendererVersion", "fontSetHash", "pageCount", "widthPx", "heightPx"]);
  const formats: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", svg: "image/svg+xml", pdf: "application/pdf", poster: "application/json", glb: "model/gltf-binary", stl: "model/stl", scene: "application/zip" };
  const format = item["format"], downloadUrl = item["downloadUrl"];
  const extension = format === "scene" ? ".scene.zip" : format === "jpeg" ? ".jpg" : `.${String(format)}`;
  if (Object.keys(item).some(key => !allowed.has(key)) || item["schemaVersion"] !== 1 || typeof format !== "string" || !Object.hasOwn(formats, format) || item["mediaType"] !== formats[format]
    || !["artifactId", "revisionId", "exportId", "rendererVersion"].every(key => typeof item[key] === "string" && String(item[key]).length > 0 && String(item[key]).length <= 240)
    || !["contentHash", "sourceContentHash", "resourceManifestHash", "optionsHash"].every(key => /^sha256:[a-f0-9]{64}$/u.test(String(item[key])))
    || item["fontSetHash"] !== undefined && !/^sha256:[a-f0-9]{64}$/u.test(String(item["fontSetHash"]))
    || typeof item["filename"] !== "string" || !/^[A-Za-z0-9._-]{1,160}$/u.test(item["filename"]) || !item["filename"].endsWith(extension)
    || !Number.isSafeInteger(item["sizeBytes"]) || Number(item["sizeBytes"]) < 1 || Number(item["sizeBytes"]) > NATIVE_EXPORT_MAX_OUTPUT_BYTES
    || typeof downloadUrl !== "string" || item["url"] !== downloadUrl
    || ["pageCount", "widthPx", "heightPx"].some(key => item[key] !== undefined && (!Number.isSafeInteger(item[key]) || Number(item[key]) < 1))) return undefined;
  const match = /^\/api\/(?:v1\/)?projects\/([^/?#]+)\/artifact-exports\/([^/?#]+)\/download$/u.exec(downloadUrl);
  if (!match || match[2] !== encodeURIComponent(String(item["exportId"])) || projectId !== undefined && match[1] !== encodeURIComponent(projectId)) return undefined;
  return { artifactId: item["artifactId"] as string, revisionId: item["revisionId"] as string, nativeExportId: item["exportId"] as string,
    format: format as WorkflowDeliverableView["format"], downloadUrl, filename: item["filename"], mediaType: item["mediaType"] as string,
    sizeBytes: item["sizeBytes"] as number, contentHash: item["contentHash"] as string, sourceContentHash: item["sourceContentHash"] as string,
    resourceManifestHash: item["resourceManifestHash"] as string, optionsHash: item["optionsHash"] as string, builderVersion: item["rendererVersion"] as string,
    ...(item["fontSetHash"] === undefined ? {} : { fontSetHash: item["fontSetHash"] as string }),
    ...(item["pageCount"] === undefined ? {} : { pageCount: item["pageCount"] as number }),
    ...(item["widthPx"] === undefined ? {} : { widthPx: item["widthPx"] as number }),
    ...(item["heightPx"] === undefined ? {} : { heightPx: item["heightPx"] as number }) };
}
function validDeliverableFilename(value: unknown, extension: string): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 180
    && !value.includes("/")
    && !value.includes("\\")
    && value.endsWith(`.${extension}`);
}

function readImageWorkflowDeliverable(item: Record<string, unknown>, projectId?: string): WorkflowDeliverableView | undefined {
  const allowed = new Set([
    "schemaVersion", "artifactId", "revisionId", "format", "url", "downloadUrl",
    "filename", "mediaType", "sizeBytes", "contentHash", "sourceContentHash", "builderVersion",
    "widthPx", "heightPx",
  ]);
  const formats: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    svg: "image/svg+xml",
  };
  const format = item["format"];
  const downloadUrl = item["downloadUrl"];
  const extension = format === "jpeg" ? "jpg" : String(format);
  if (
    Object.keys(item).some((key) => !allowed.has(key))
    || item["schemaVersion"] !== 1
    || typeof format !== "string"
    || !Object.hasOwn(formats, format)
    || item["mediaType"] !== formats[format]
    || typeof item["artifactId"] !== "string"
    || item["artifactId"].length === 0
    || item["artifactId"].length > 512
    || typeof item["revisionId"] !== "string"
    || item["revisionId"].length === 0
    || item["revisionId"].length > 512
    || typeof downloadUrl !== "string"
    || downloadUrl.length > 2_048
    || item["url"] !== downloadUrl
    || (!validDeliverableFilename(item["filename"], extension) && !(format === "jpeg" && validDeliverableFilename(item["filename"], "jpeg")))
    || !Number.isSafeInteger(item["sizeBytes"])
    || (item["sizeBytes"] as number) < 1
    || (item["sizeBytes"] as number) > 30_000_000
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["contentHash"] ?? ""))
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["sourceContentHash"] ?? ""))
    || typeof item["builderVersion"] !== "string"
    || item["builderVersion"].length === 0
    || item["builderVersion"].length > 120
    || !Number.isSafeInteger(item["widthPx"])
    || (item["widthPx"] as number) < 1
    || (item["widthPx"] as number) > 6_144
    || !Number.isSafeInteger(item["heightPx"])
    || (item["heightPx"] as number) < 1
    || (item["heightPx"] as number) > 6_144
  ) return undefined;
  const match = /^\/api\/projects\/([^/?#]+)\/image-assets\/([^/?#]+)\/content$/u.exec(downloadUrl);
  if (
    !match
    || match[2] !== encodeURIComponent(item["revisionId"])
    || (projectId !== undefined && match[1] !== encodeURIComponent(projectId))
  ) return undefined;
  return {
    artifactId: item["artifactId"],
    revisionId: item["revisionId"],
    format: format as WorkflowDeliverableView["format"],
    previewUrl: downloadUrl,
    downloadUrl,
    filename: item["filename"] as string,
    mediaType: item["mediaType"] as string,
    sizeBytes: item["sizeBytes"] as number,
    contentHash: item["contentHash"] as string,
    sourceContentHash: item["sourceContentHash"] as string,
    builderVersion: item["builderVersion"],
    widthPx: item["widthPx"] as number,
    heightPx: item["heightPx"] as number,
  };
}

function readDiagramWorkflowDeliverable(item: Record<string, unknown>, projectId?: string): WorkflowDeliverableView | undefined {
  const allowed = new Set([
    "schemaVersion", "artifactId", "revisionId", "format", "url", "downloadUrl",
    "filename", "mediaType", "sizeBytes", "contentHash", "sourceContentHash", "builderVersion",
    "pageCount", "widthPx", "heightPx",
  ]);
  const formats: Record<string, string> = {
    svg: "image/svg+xml",
    png: "image/png",
    json: "application/json",
  };
  const format = item["format"];
  const downloadUrl = item["downloadUrl"];
  if (
    Object.keys(item).some((key) => !allowed.has(key))
    || item["schemaVersion"] !== 1
    || typeof format !== "string"
    || !Object.hasOwn(formats, format)
    || item["mediaType"] !== formats[format]
    || typeof item["artifactId"] !== "string"
    || item["artifactId"].length === 0
    || item["artifactId"].length > 512
    || typeof item["revisionId"] !== "string"
    || item["revisionId"].length === 0
    || item["revisionId"].length > 512
    || typeof downloadUrl !== "string"
    || downloadUrl.length > 2_048
    || downloadUrl.includes("\\")
    || downloadUrl.includes("?")
    || downloadUrl.includes("#")
    || item["url"] !== downloadUrl
    || !validDeliverableFilename(item["filename"], format)
    || !Number.isSafeInteger(item["sizeBytes"])
    || (item["sizeBytes"] as number) < 1
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["contentHash"] ?? ""))
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["sourceContentHash"] ?? ""))
    || typeof item["builderVersion"] !== "string"
    || item["builderVersion"].length === 0
    || item["builderVersion"].length > 120
    || (format === "json" && (item["pageCount"] !== undefined || item["widthPx"] !== undefined || item["heightPx"] !== undefined))
    || (format === "svg" && item["pageCount"] !== undefined)
    || (item["pageCount"] !== undefined && (!Number.isSafeInteger(item["pageCount"]) || (item["pageCount"] as number) < 1 || (item["pageCount"] as number) > 12))
    || ((item["widthPx"] !== undefined) !== (item["heightPx"] !== undefined))
    || (item["widthPx"] !== undefined && (!Number.isSafeInteger(item["widthPx"]) || (item["widthPx"] as number) < 1 || (item["widthPx"] as number) > 16_384))
    || (item["heightPx"] !== undefined && (!Number.isSafeInteger(item["heightPx"]) || (item["heightPx"] as number) < 1 || (item["heightPx"] as number) > 65_535))
  ) return undefined;
  const suffix = format === "json" ? "" : `/export.${format}`;
  const match = /^\/api\/projects\/([^/?#]+)\/artifacts\/([^/?#]+)\/revisions\/([^/?#]+)(\/export\.(?:svg|png))?$/u.exec(downloadUrl);
  if (
    !match
    || match[2] !== encodeURIComponent(item["artifactId"])
    || match[3] !== encodeURIComponent(item["revisionId"])
    || (match[4] ?? "") !== suffix
    || (projectId !== undefined && match[1] !== encodeURIComponent(projectId))
  ) return undefined;
  return {
    artifactId: item["artifactId"],
    revisionId: item["revisionId"],
    format: format as WorkflowDeliverableView["format"],
    downloadUrl,
    filename: item["filename"] as string,
    mediaType: item["mediaType"] as string,
    sizeBytes: item["sizeBytes"] as number,
    contentHash: item["contentHash"] as string,
    sourceContentHash: item["sourceContentHash"] as string,
    builderVersion: item["builderVersion"],
    diagramDownload: format as "svg" | "png" | "json",
    ...(item["pageCount"] === undefined ? {} : { pageCount: item["pageCount"] as number }),
    ...(item["widthPx"] === undefined || item["heightPx"] === undefined ? {} : { widthPx: item["widthPx"] as number, heightPx: item["heightPx"] as number }),
  };
}

export function readWorkflowDeliverable(value: unknown, projectId?: string): WorkflowDeliverableView | undefined {
  const item = record(value);
  if (item?.["exportId"] !== undefined) return readNativeWorkflowDeliverable(item, projectId);
  if (typeof item?.["downloadUrl"] === "string" && item["downloadUrl"].includes("/image-assets/")) {
    return readImageWorkflowDeliverable(item, projectId);
  }
  if (item !== undefined && item["previewUrl"] === undefined && (item["format"] === "svg" || item["format"] === "png" || item["format"] === "json")) {
    return readDiagramWorkflowDeliverable(item, projectId);
  }
  const format = item?.["format"];
  const mediaType = item?.["mediaType"];
  const sizeBytes = item?.["sizeBytes"];
  const paged = format === "png" || format === "pdf" || format === "pptx";
  const sourcePaged = format === "docx" || format === "xlsx";
  const workbook = format === "xlsx";
  const sized = paged || sourcePaged;
  const allowed = new Set([
    "schemaVersion", "artifactId", "revisionId", "format", "url", "previewUrl", "downloadUrl",
    "filename", "mediaType", "sizeBytes", "contentHash", "sourceContentHash", "builderVersion",
    "pageCount", "sourcePageCount", "worksheetCount", "widthPx", "heightPx",
  ]);
  if (
    item === undefined
    || Object.keys(item).some((key) => !allowed.has(key))
    || item["schemaVersion"] !== 1
    || typeof item["artifactId"] !== "string"
    || item["artifactId"].length === 0
    || item["artifactId"].length > 512
    || typeof item["revisionId"] !== "string"
    || item["revisionId"].length === 0
    || item["revisionId"].length > 512
    || (format !== "html" && format !== "zip" && format !== "png" && format !== "pdf" && format !== "pptx" && format !== "docx" && format !== "xlsx")
    || !protectedDeliverableUrl(item["previewUrl"], "html")
    || !protectedDeliverableUrl(item["downloadUrl"], format)
    || item["url"] !== item["downloadUrl"]
    || typeof item["filename"] !== "string"
    || item["filename"].length === 0
    || item["filename"].length > 180
    || item["filename"].includes("/")
    || item["filename"].includes("\\")
    || !item["filename"].endsWith(`.${format}`)
    || mediaType !== (format === "html"
      ? "text/html; charset=utf-8"
      : format === "zip"
        ? "application/zip"
        : format === "png"
          ? "image/png"
          : format === "pdf"
            ? "application/pdf"
            : format === "pptx"
              ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
              : format === "docx"
                ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    || !Number.isSafeInteger(sizeBytes)
    || (sizeBytes as number) < 1
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["contentHash"] ?? ""))
    || !/^sha256:[a-f0-9]{64}$/u.test(String(item["sourceContentHash"] ?? ""))
    || typeof item["builderVersion"] !== "string"
    || item["builderVersion"].length === 0
    || item["builderVersion"].length > 120
    || (!sized && (
      item["pageCount"] !== undefined
      || item["sourcePageCount"] !== undefined
      || item["worksheetCount"] !== undefined
      || item["widthPx"] !== undefined
      || item["heightPx"] !== undefined
    ))
    || (paged && (
      !Number.isSafeInteger(item["pageCount"])
      || (item["pageCount"] as number) < 1
      || (item["pageCount"] as number) > 12
      || item["sourcePageCount"] !== undefined
      || item["worksheetCount"] !== undefined
    ))
    || (sourcePaged && (
      !Number.isSafeInteger(item["sourcePageCount"])
      || (item["sourcePageCount"] as number) < 1
      || (item["sourcePageCount"] as number) > 12
      || item["pageCount"] !== undefined
      || (workbook
        ? !Number.isSafeInteger(item["worksheetCount"])
          || (item["worksheetCount"] as number) < 1
          || (item["worksheetCount"] as number) > 16
        : item["worksheetCount"] !== undefined)
    ))
    || (sized && (
      !Number.isSafeInteger(item["widthPx"])
      || (item["widthPx"] as number) < 1
      || (item["widthPx"] as number) > 16_384
      || !Number.isSafeInteger(item["heightPx"])
      || (item["heightPx"] as number) < 1
      || (item["heightPx"] as number) > 65_535
    ))
  ) return undefined;
  const expectedSuffix = `/artifacts/${encodeURIComponent(item["artifactId"])}/revisions/${encodeURIComponent(item["revisionId"])}/export`;
  if (
    !(item["previewUrl"] as string).includes(`${expectedSuffix}.html`)
    || !(item["downloadUrl"] as string).includes(`${expectedSuffix}.${format}`)
  ) return undefined;
  return {
    artifactId: item["artifactId"],
    revisionId: item["revisionId"],
    format,
    previewUrl: item["previewUrl"],
    downloadUrl: item["downloadUrl"],
    filename: item["filename"],
    mediaType: mediaType as WorkflowDeliverableView["mediaType"],
    sizeBytes: sizeBytes as number,
    contentHash: item["contentHash"] as string,
    sourceContentHash: item["sourceContentHash"] as string,
    builderVersion: item["builderVersion"],
    ...(paged
      ? {
          pageCount: item["pageCount"] as number,
          widthPx: item["widthPx"] as number,
          heightPx: item["heightPx"] as number,
        }
      : sourcePaged
        ? {
            sourcePageCount: item["sourcePageCount"] as number,
            ...(workbook ? { worksheetCount: item["worksheetCount"] as number } : {}),
            widthPx: item["widthPx"] as number,
            heightPx: item["heightPx"] as number,
          }
        : {}),
  };
}

function boundedViewText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function viewCitations(value: unknown, allowed: ReadonlySet<string>, maximum: number): string[] | undefined {
  if (
    !Array.isArray(value)
    || value.length > maximum
    || value.some((item) => typeof item !== "string" || !allowed.has(item))
    || new Set(value).size !== value.length
  ) return undefined;
  return [...value] as string[];
}

export function readWorkflowDeepResearch(value: unknown): WorkflowDeepResearchView | undefined {
  const root = record(value);
  const plan = record(root?.["plan"]);
  const report = record(root?.["report"]);
  const sourcesRoot = record(root?.["sources"]);
  if (
    root === undefined
    || (root["mode"] !== "simulated" && root["mode"] !== "live")
    || !boundedViewText(root["plannerModelId"], 160)
    || !boundedViewText(root["writerModelId"], 160)
    || typeof root["webSearchUsed"] !== "boolean"
    || typeof root["documentSearchUsed"] !== "boolean"
    || plan === undefined
    || !boundedViewText(plan["title"], 240)
    || !boundedViewText(plan["objective"], 1_200)
    || !Array.isArray(plan["steps"])
    || plan["steps"].length < 1
    || plan["steps"].length > 6
    || !Array.isArray(root["steps"])
    || root["steps"].length !== plan["steps"].length
    || report === undefined
    || !boundedViewText(report["title"], 240)
    || !boundedViewText(report["executiveSummary"], 4_000)
    || !Array.isArray(report["sections"])
    || report["sections"].length < 1
    || report["sections"].length > 12
    || !Array.isArray(report["limitations"])
    || report["limitations"].length > 8
    || report["limitations"].some((item) => !boundedViewText(item, 800))
    || sourcesRoot === undefined
    || !Array.isArray(sourcesRoot["web"])
    || sourcesRoot["web"].length > 300
    || !Array.isArray(sourcesRoot["documents"])
    || sourcesRoot["documents"].length > 24
  ) return undefined;
  const webUrls = new Set<string>();
  const webSources = sourcesRoot["web"].map((raw): WorkflowDeepResearchView["sources"]["web"][number] | undefined => {
    const source = record(raw);
    if (
      source === undefined
      || typeof source["url"] !== "string"
      || source["url"].length > 2_048
      || !httpUrl(source["url"])
      || webUrls.has(source["url"])
      || !boundedViewText(source["title"], 300)
    ) return undefined;
    webUrls.add(source["url"]);
    return { url: source["url"], title: source["title"] };
  });
  if (webSources.some((source) => source === undefined)) return undefined;
  const documentIds = new Set<string>();
  const documents = sourcesRoot["documents"].map((raw): WorkflowDeepResearchView["sources"]["documents"][number] | undefined => {
    const source = record(raw);
    if (
      source === undefined
      || !boundedViewText(source["sourceId"], 240)
      || documentIds.has(source["sourceId"])
      || !boundedViewText(source["title"], 240)
      || !boundedViewText(source["kind"], 80)
      || !Number.isSafeInteger(source["processedCharacters"])
      || (source["processedCharacters"] as number) < 0
      || !Number.isSafeInteger(source["inputCharacters"])
      || (source["inputCharacters"] as number) < (source["processedCharacters"] as number)
      || typeof source["truncated"] !== "boolean"
    ) return undefined;
    documentIds.add(source["sourceId"]);
    return {
      sourceId: source["sourceId"],
      title: source["title"],
      kind: source["kind"],
      processedCharacters: source["processedCharacters"] as number,
      inputCharacters: source["inputCharacters"] as number,
      truncated: source["truncated"],
    };
  });
  if (documents.some((source) => source === undefined)) return undefined;
  const planSteps = plan["steps"].map((raw): WorkflowDeepResearchView["plan"]["steps"][number] | undefined => {
    const step = record(raw);
    return step !== undefined && boundedViewText(step["stepId"], 80) && boundedViewText(step["question"], 800)
      ? { stepId: step["stepId"], question: step["question"] }
      : undefined;
  });
  if (planSteps.some((step) => step === undefined) || new Set(planSteps.map((step) => step!.stepId)).size !== planSteps.length) return undefined;
  const validPlanSteps = planSteps as WorkflowDeepResearchView["plan"]["steps"];
  const steps = root["steps"].map((raw, index): WorkflowDeepResearchView["steps"][number] | undefined => {
    const step = record(raw);
    const planned = validPlanSteps[index]!;
    return step !== undefined
      && step["stepId"] === planned.stepId
      && step["question"] === planned.question
      && boundedViewText(step["summary"], 4_000)
      ? { stepId: planned.stepId, question: planned.question, summary: step["summary"] }
      : undefined;
  });
  if (steps.some((step) => step === undefined)) return undefined;
  const sections = report["sections"].map((raw): WorkflowDeepResearchView["report"]["sections"][number] | undefined => {
    const section = record(raw);
    if (section === undefined || !boundedViewText(section["heading"], 240) || !boundedViewText(section["body"], 8_000)) return undefined;
    const sourceUrls = viewCitations(section["sourceUrls"], webUrls, 20);
    const sourceRefs = viewCitations(section["sourceRefs"], documentIds, 30);
    return sourceUrls === undefined || sourceRefs === undefined
      ? undefined
      : { heading: section["heading"], body: section["body"], sourceUrls, sourceRefs };
  });
  if (sections.some((section) => section === undefined)) return undefined;
  return {
    mode: root["mode"],
    plannerModelId: root["plannerModelId"],
    writerModelId: root["writerModelId"],
    webSearchUsed: root["webSearchUsed"],
    documentSearchUsed: root["documentSearchUsed"],
    plan: {
      title: plan["title"],
      objective: plan["objective"],
      steps: validPlanSteps,
    },
    steps: steps as WorkflowDeepResearchView["steps"],
    report: {
      title: report["title"],
      executiveSummary: report["executiveSummary"],
      sections: sections as WorkflowDeepResearchView["report"]["sections"],
      limitations: [...report["limitations"]] as string[],
    },
    sources: {
      web: webSources as WorkflowDeepResearchView["sources"]["web"],
      documents: documents as WorkflowDeepResearchView["sources"]["documents"],
    },
  };
}

export interface WorkflowBrowserView {
  mode: "live" | "simulated";
  status: "completed" | "confirmation_required" | "step_limit" | "simulated";
  modelId: string;
  startUrl: string;
  finalUrl: string;
  title: string;
  readOnly: boolean;
  maxSteps: number;
  stepsExecuted: number;
  totalBytes: number;
  summary: string;
  visitedUrls: string[];
  audit: Array<{
    sequence: number;
    at: string;
    action: BrowserActionType | "navigation";
    status: "executed" | "blocked" | "confirmation_required";
    url: string;
    detail: string;
    durationMs: number;
  }>;
  finalScreenshot: { sha256: string; bytes: number };
  pendingAction?: { type: BrowserActionType; reason: string; target: string };
}

function safeBrowserUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function readWorkflowBrowser(value: unknown): WorkflowBrowserView | undefined {
  const root = record(value);
  const screenshot = record(root?.["finalScreenshot"]);
  if (
    root === undefined
    || (root["mode"] !== "live" && root["mode"] !== "simulated")
    || !["completed", "confirmation_required", "step_limit", "simulated"].includes(String(root["status"]))
    || !boundedViewText(root["modelId"], 160)
    || !safeBrowserUrl(root["startUrl"])
    || !safeBrowserUrl(root["finalUrl"])
    || typeof root["title"] !== "string"
    || root["title"].length > 300
    || typeof root["readOnly"] !== "boolean"
    || !Number.isSafeInteger(root["maxSteps"])
    || (root["maxSteps"] as number) < 1
    || (root["maxSteps"] as number) > 30
    || !Number.isSafeInteger(root["stepsExecuted"])
    || (root["stepsExecuted"] as number) < 0
    || (root["stepsExecuted"] as number) > (root["maxSteps"] as number)
    || !Number.isSafeInteger(root["totalBytes"])
    || (root["totalBytes"] as number) < 0
    || !boundedViewText(root["summary"], 8_000)
    || !Array.isArray(root["visitedUrls"])
    || root["visitedUrls"].length > 100
    || root["visitedUrls"].some((url) => !safeBrowserUrl(url))
    || new Set(root["visitedUrls"]).size !== root["visitedUrls"].length
    || !Array.isArray(root["audit"])
    || root["audit"].length > 500
    || screenshot === undefined
    || typeof screenshot["sha256"] !== "string"
    || !/^sha256:[a-f0-9]{64}$/u.test(screenshot["sha256"])
    || !Number.isSafeInteger(screenshot["bytes"])
    || (screenshot["bytes"] as number) < 0
  ) return undefined;
  const audit = root["audit"].map((raw, index): WorkflowBrowserView["audit"][number] | undefined => {
    const event = record(raw);
    if (
      event === undefined
      || event["sequence"] !== index + 1
      || typeof event["at"] !== "string"
      || Number.isNaN(Date.parse(event["at"]))
      || (event["action"] !== "navigation" && !BROWSER_ACTION_TYPES.includes(event["action"] as BrowserActionType))
      || !["executed", "blocked", "confirmation_required"].includes(String(event["status"]))
      || !safeBrowserUrl(event["url"])
      || !boundedViewText(event["detail"], 240)
      || !Number.isSafeInteger(event["durationMs"])
      || (event["durationMs"] as number) < 0
    ) return undefined;
    return {
      sequence: index + 1,
      at: event["at"],
      action: event["action"] as WorkflowBrowserView["audit"][number]["action"],
      status: event["status"] as WorkflowBrowserView["audit"][number]["status"],
      url: event["url"],
      detail: event["detail"],
      durationMs: event["durationMs"] as number,
    };
  });
  if (audit.some((event) => event === undefined)) return undefined;
  const pending = root["pendingAction"] === undefined ? undefined : record(root["pendingAction"]);
  if (
    (root["status"] === "confirmation_required") !== (pending !== undefined)
    || (pending !== undefined && (
      !BROWSER_ACTION_TYPES.includes(pending["type"] as BrowserActionType)
      || !boundedViewText(pending["reason"], 500)
      || !boundedViewText(pending["target"], 500)
    ))
  ) return undefined;
  return {
    mode: root["mode"],
    status: root["status"] as WorkflowBrowserView["status"],
    modelId: root["modelId"],
    startUrl: root["startUrl"],
    finalUrl: root["finalUrl"],
    title: root["title"],
    readOnly: root["readOnly"],
    maxSteps: root["maxSteps"] as number,
    stepsExecuted: root["stepsExecuted"] as number,
    totalBytes: root["totalBytes"] as number,
    summary: root["summary"],
    visitedUrls: [...root["visitedUrls"]] as string[],
    audit: audit as WorkflowBrowserView["audit"],
    finalScreenshot: { sha256: screenshot["sha256"], bytes: screenshot["bytes"] as number },
    ...(pending === undefined ? {} : {
      pendingAction: {
        type: pending["type"] as BrowserActionType,
        reason: pending["reason"] as string,
        target: pending["target"] as string,
      },
    }),
  };
}

function markdownText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

export function workflowDeepResearchMarkdown(value: unknown): string | undefined {
  const research = readWorkflowDeepResearch(value);
  if (research === undefined) return undefined;
  const webSources = new Map(research.sources.web.map((source) => [source.url, source]));
  const documents = new Map(research.sources.documents.map((source) => [source.sourceId, source]));
  const lines = [
    `# ${research.report.title}`,
    "",
    research.report.executiveSummary,
    "",
  ];
  for (const section of research.report.sections) {
    lines.push(`## ${section.heading}`, "", section.body, "");
    if (section.sourceUrls.length > 0 || section.sourceRefs.length > 0) {
      lines.push("Sources:", "");
      for (const url of section.sourceUrls) {
        const source = webSources.get(url)!;
        lines.push(`- [${markdownText(source.title)}](<${url.replaceAll(">", "%3E")}>)`);
      }
      for (const sourceId of section.sourceRefs) {
        const source = documents.get(sourceId)!;
        lines.push(`- Internal document: ${markdownText(source.title)} (source ID: ${markdownText(sourceId)})`);
      }
      lines.push("");
    }
  }
  if (research.report.limitations.length > 0) {
    lines.push("## Limitations", "", ...research.report.limitations.map((limitation) => `- ${limitation}`), "");
  }
  lines.push(
    "---",
    `Mode: ${research.mode}; planner: ${research.plannerModelId}; writer: ${research.writerModelId}; Web sources: ${research.sources.web.length}; Project documents: ${research.sources.documents.length}.`,
    "",
  );
  return lines.join("\n");
}

function csvCell(value: string): string {
  const safeValue = /^[\t\r\n ]*[=+@-]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(safeValue) ? `"${safeValue.replaceAll('"', '""')}"` : safeValue;
}

export function workflowTableCsv(value: unknown): string {
  const table = readWorkflowTable(value);
  if (table === undefined) throw new Error("Workflow Table output is invalid");
  const includeSources = table.rows.some((row) => row.sourceUrls.length > 0);
  const lines = [
    [...table.columns.map((column) => column.label), ...(includeSources ? ["Sources"] : [])],
    ...table.rows.map((row) => [...row.values, ...(includeSources ? [row.sourceUrls.join(" ")] : [])]),
  ];
  return lines.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

export function expandWorkflowListItems(
  graph: WorkflowGraphDocument,
  listBlockId: string,
  items: readonly WorkflowListExpansionItem[],
  target: WorkflowListExpansionTarget,
  mintId: (scope: string) => string,
): WorkflowListExpansionResult {
  const list = graph.blocks.find((block) => block.blockId === listBlockId);
  if (list?.kind !== "list") throw new Error("List expansion requires a List block");
  if (items.length < 1 || items.length > 50) throw new Error("List expansion requires 1 through 50 items");
  const itemIds = new Set<string>();
  const normalizedItems = items.map((item) => {
    const text = item.text.trim();
    if (item.itemId.length === 0 || itemIds.has(item.itemId) || text.length === 0 || item.text.length > 512) {
      throw new Error("List expansion items are invalid");
    }
    itemIds.add(item.itemId);
    return { ...item, text };
  });
  const blocks: WorkflowBlock[] = [];
  const edges: WorkflowEdge[] = [];
  const targetBlockIds: string[] = [];
  const expansionStartX = Math.max(...graph.blocks.map((block) => block.position.x)) + 320;
  normalizedItems.forEach((item, index) => {
    const inputId = mintId(`workflow-list-${item.itemId}-input`);
    const targetId = mintId(`workflow-list-${item.itemId}-${target}`);
    const input = createWorkflowBlock("input", inputId, graph.blocks.length + blocks.length);
    const targetBlock = createWorkflowBlock(target, targetId, graph.blocks.length + blocks.length + 1);
    if (input.kind !== "input" || (targetBlock.kind !== "prompt" && targetBlock.kind !== "research")) {
      throw new Error("List expansion created an incompatible block kind");
    }
    const y = list.position.y + index * 180;
    blocks.push(
      {
        ...input,
        label: `Item ${index + 1}`,
        position: { x: expansionStartX, y },
        config: { text: item.text },
      },
      {
        ...targetBlock,
        label: `${workflowBlockLabel(target)} ${index + 1}`,
        position: { x: expansionStartX + 300, y },
      },
    );
    edges.push({
      edgeId: mintId(`workflow-list-${item.itemId}-edge`),
      sourceBlockId: inputId,
      sourcePortId: "value",
      targetBlockId: targetId,
      targetPortId: target === "prompt" ? "context" : "query",
    });
    targetBlockIds.push(targetId);
  });
  const next = { ...graph, blocks: [...graph.blocks, ...blocks], edges: [...graph.edges, ...edges] };
  validateWorkflowGraphDocument(next);
  return { graph: next, targetBlockIds };
}

export function workflowRunIssue(graph: WorkflowGraphDocument): string | undefined {
  try {
    validateWorkflowGraphDocument(graph);
  } catch (error) {
    return error instanceof Error ? error.message : "Workflow is not runnable.";
  }
  const incoming = new Set(graph.edges.map((edge) => `${edge.targetBlockId}\u0000${edge.targetPortId}`));
  for (const block of graph.blocks) {
    if (block.kind === "native-edit" && (block.config.placementId.length === 0 || block.config.intent.trim().length === 0)) {
      return `${block.label}: choose a saved Poster or Scene version and describe the edit before running.`;
    }
    for (const port of WORKFLOW_BLOCK_PORTS[block.kind].inputs) {
      if (port.required && !incoming.has(`${block.blockId}\u0000${port.portId}`)) {
        return `$.blocks.${block.blockId}.inputs.${port.portId} must be connected before execution`;
      }
    }
  }
  return undefined;
}

export function workflowConfigSummary(block: WorkflowBlock): string {
  if (block.kind === "input") return block.config.text || "Empty input";
  if (block.kind === "source") return `${block.config.sourceRefs.length} source reference${block.config.sourceRefs.length === 1 ? "" : "s"}`;
  if (block.kind === "list") {
    return block.config.items.length > 0
      ? countLabel(block.config.items.length, "manual item")
      : `Generate up to ${countLabel(block.config.maxItems, "item")}`;
  }
  if (block.kind === "table") {
    return block.config.rows.length > 0
      ? `${block.config.rows.length} manual row${block.config.rows.length === 1 ? "" : "s"}`
      : `${block.config.columns.length === 0
        ? "Auto columns"
        : `${block.config.columns.length} column${block.config.columns.length === 1 ? "" : "s"}`} · up to ${block.config.maxRows} row${block.config.maxRows === 1 ? "" : "s"}`;
  }
  if (block.kind === "prompt") return block.config.template || "Empty template";
  if (block.kind === "research") return block.config.instructions || "No research instructions";
  if (block.kind === "deep-research") {
    const scopes = [block.config.webSearch ? "Web" : "", block.config.documentSearch ? "docs" : ""]
      .filter(Boolean)
      .join(" + ") || "connected context";
    return `${block.config.maxSteps} research step${block.config.maxSteps === 1 ? "" : "s"} · ${scopes}`;
  }
  if (block.kind === "browser") {
    return `${block.config.readOnly ? "Read-only" : "Interactive"} · ${block.config.maxSteps} step${block.config.maxSteps === 1 ? "" : "s"} · ${block.config.allowedDomains.length} domain${block.config.allowedDomains.length === 1 ? "" : "s"}`;
  }
  if (block.kind === "image") {
    if (block.config.mode === "edit" && block.config.prompt.trim().length === 0
      && !(block.config.expand.enabled && block.config.expand.fillMode === "generate")) {
      return ["Edit source", block.config.crop.enabled ? "Crop" : "",
        Object.values(block.config.adjustments).some(value => value !== 0) ? "Adjust" : "",
        block.config.expand.enabled ? "Expand" : ""].filter(Boolean).join(" · ");
    }
    const operation = block.config.mode === "generate"
      ? "Generate"
      : "AI edit";
    return `${operation} · ${block.config.size} · ${block.config.quality} · ${block.config.format.toUpperCase()}`;
  }
  if (block.kind === "prototype" || block.kind === "diagram") return block.config.intent || "No generation intent";
  if (block.kind === "native-edit") return block.config.revisionId.length === 0 ? "Choose a saved Poster or Scene version" : `${block.config.scope} · ${block.config.revisionId.slice(-12)} · ${block.config.intent || "Describe the edit"}`;
  if (block.kind === "review") return block.config.rubric || "No review rubric";
  return block.config.format.toUpperCase();
}
