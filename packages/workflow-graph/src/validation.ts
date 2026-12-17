import {
  WORKFLOW_BLOCK_KINDS,
  WORKFLOW_BLOCK_PORTS,
  WORKFLOW_EXPORT_FORMATS,
  WORKFLOW_IMAGE_FORMATS,
  WORKFLOW_IMAGE_QUALITIES,
  WORKFLOW_IMAGE_SIZES,
  type WorkflowBlock,
  type WorkflowBlockKind,
  type WorkflowEdge,
  type WorkflowGraphDocument,
} from "./contracts.js";
import { BROWSER_ACTION_TYPES, browserHostnameAllowed } from "@societas/browser-protocol";
import { parseNativeExportSelection } from "@societas/editable-artifact-contracts/native-exports";

export type WorkflowGraphValidationCode =
  | "invalid_type"
  | "missing_field"
  | "unexpected_field"
  | "invalid_value"
  | "unknown_block"
  | "unknown_port"
  | "incompatible_context"
  | "cycle";

export class WorkflowGraphValidationError extends Error {
  constructor(
    readonly code: WorkflowGraphValidationCode,
    readonly path: string,
    message: string,
  ) {
    super(`${path} ${message}`);
    this.name = "WorkflowGraphValidationError";
  }
}

type JsonRecord = Record<string, unknown>;

function fail(code: WorkflowGraphValidationCode, path: string, message: string): never {
  throw new WorkflowGraphValidationError(code, path, message);
}

function object(value: unknown, path: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("invalid_type", path, "must be an object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail("invalid_type", path, "must be a plain object");
  }
  return value as JsonRecord;
}

function closed(value: JsonRecord, fields: ReadonlySet<string> | readonly string[], path: string): void {
  const allowed = fields instanceof Set ? fields : new Set(fields);
  for (const field of Reflect.ownKeys(value)) {
    if (typeof field !== "string" || !allowed.has(field)) {
      const name = typeof field === "symbol" ? field.toString() : field;
      fail("unexpected_field", `${path}.${name}`, "is not allowed");
    }
  }
}

const GRAPH_FIELDS = new Set([
  "graphId", "projectId", "boardId", "version", "blocks", "edges",
  "createdBy", "updatedBy", "createdAt", "updatedAt",
]);
const BLOCK_FIELDS = new Set(["blockId", "kind", "label", "position", "config"]);
const POSITION_FIELDS = new Set(["x", "y"]);
const EDGE_FIELDS = new Set(["edgeId", "sourceBlockId", "sourcePortId", "targetBlockId", "targetPortId"]);
const INPUT_CONFIG_FIELDS = new Set(["text"]);
const SOURCE_CONFIG_FIELDS = new Set(["sourceRefs"]);
const LIST_CONFIG_FIELDS = new Set(["prompt", "items", "maxItems"]);
const TABLE_CONFIG_FIELDS = new Set(["prompt", "columns", "rows", "maxRows", "webSearch"]);
const PROMPT_CONFIG_FIELDS = new Set(["template"]);
const RESEARCH_CONFIG_FIELDS = new Set(["instructions"]);
const DEEP_RESEARCH_CONFIG_FIELDS = new Set([
  "instructions", "webSearch", "documentSearch", "allowedDomains", "blockedDomains",
  "categories", "startDate", "endDate", "documentSourceIds", "maxSteps",
  "plannerModelId", "writerModelId",
]);
const BROWSER_CONFIG_FIELDS = new Set([
  "instructions", "startUrl", "allowedDomains", "allowedActions", "readOnly",
  "maxSteps", "timeoutSeconds", "maxScreenshotBytes", "maxTotalBytes", "modelId",
]);
const IMAGE_CONFIG_FIELDS = new Set([
  "mode", "prompt", "sourceRevisionId", "maskRevisionId", "size", "quality",
  "format", "crop", "adjustments", "expand",
]);
const IMAGE_CROP_FIELDS = new Set(["enabled", "x", "y", "width", "height"]);
const IMAGE_ADJUSTMENTS_FIELDS = new Set(["brightness", "contrast", "saturation", "blur"]);
const IMAGE_EXPAND_FIELDS = new Set(["enabled", "top", "right", "bottom", "left", "fillMode", "prompt"]);
const PROTOTYPE_CONFIG_FIELDS = new Set(["intent", "purpose"]);
const DIAGRAM_CONFIG_FIELDS = new Set(["intent"]);
const NATIVE_EDIT_CONFIG_FIELDS = new Set([
  "intent", "boardId", "placementId", "artifactId", "revisionId", "scope", "pageId", "objectIds",
]);
const REVIEW_CONFIG_FIELDS = new Set(["rubric"]);
const EXPORT_CONFIG_FIELDS = new Set(["format", "nativeOptions"]);

const OUTPUT_PORT_MAP = Object.fromEntries(
  WORKFLOW_BLOCK_KINDS.map((kind) => [
    kind,
    new Map(WORKFLOW_BLOCK_PORTS[kind].outputs.map((port) => [port.portId, port])),
  ]),
) as unknown as Record<WorkflowBlockKind, ReadonlyMap<string, (typeof WORKFLOW_BLOCK_PORTS)[WorkflowBlockKind]["outputs"][number]>>;

const INPUT_PORT_MAP = Object.fromEntries(
  WORKFLOW_BLOCK_KINDS.map((kind) => [
    kind,
    new Map(WORKFLOW_BLOCK_PORTS[kind].inputs.map((port) => [port.portId, port])),
  ]),
) as unknown as Record<WorkflowBlockKind, ReadonlyMap<string, (typeof WORKFLOW_BLOCK_PORTS)[WorkflowBlockKind]["inputs"][number]>>;

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(value === undefined ? "missing_field" : "invalid_type", path, "must be an array");
  for (let index = 0; index < value.length; index += 1) {
    if (!(index in value)) fail("invalid_value", `${path}[${index}]`, "must not be a sparse array hole");
  }
  return value;
}

function string(value: JsonRecord, field: string, path: string, allowEmpty = false): string {
  const item = value[field];
  if (typeof item !== "string" || (!allowEmpty && item.length === 0)) {
    fail(item === undefined ? "missing_field" : "invalid_type", `${path}.${field}`, allowEmpty ? "must be a string" : "must be a non-empty string");
  }
  return item;
}

function enumValue<const T extends readonly string[]>(
  value: JsonRecord,
  field: string,
  values: T,
  path: string,
): T[number] {
  const item = string(value, field, path);
  if (!values.includes(item)) fail("invalid_value", `${path}.${field}`, "is unsupported");
  return item as T[number];
}

function safeInteger(value: JsonRecord, field: string, path: string, minimum: number): number {
  const item = value[field];
  if (!Number.isSafeInteger(item) || (item as number) < minimum) {
    fail(item === undefined ? "missing_field" : "invalid_value", `${path}.${field}`, `must be a safe integer >= ${minimum}`);
  }
  return item as number;
}

function finite(value: JsonRecord, field: string, path: string): number {
  const item = value[field];
  if (typeof item !== "number" || !Number.isFinite(item) || Math.abs(item) > 10_000_000) {
    fail(item === undefined ? "missing_field" : "invalid_value", `${path}.${field}`, "must be a bounded finite number");
  }
  return item;
}

function stringArray(value: JsonRecord, field: string, path: string): string[] {
  const item = array(value[field], `${path}.${field}`);
  const result = item.map((entry, index) => {
    if (typeof entry !== "string" || entry.length === 0) {
      fail("invalid_type", `${path}.${field}[${index}]`, "must be a non-empty string");
    }
    return entry;
  });
  if (new Set(result).size !== result.length) fail("invalid_value", `${path}.${field}`, "must contain unique values");
  return result;
}

const UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const WEB_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

function validIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function boundedNumber(
  value: JsonRecord,
  field: string,
  path: string,
  minimum: number,
  maximum: number,
): number {
  const item = finite(value, field, path);
  if (item < minimum || item > maximum) {
    fail("invalid_value", `${path}.${field}`, `must be between ${minimum} and ${maximum}`);
  }
  return item;
}

function timestamp(value: JsonRecord, field: string, path: string): string {
  const item = string(value, field, path);
  if (!UTC_MILLIS.test(item) || Number.isNaN(Date.parse(item))) {
    fail("invalid_value", `${path}.${field}`, "must be an ISO-8601 UTC date-time with millisecond precision");
  }
  return item;
}

function validateConfig(kind: WorkflowBlockKind, value: unknown, path: string): void {
  const config = object(value, path);
  if (kind === "input") {
    closed(config, INPUT_CONFIG_FIELDS, path);
    string(config, "text", path, true);
  } else if (kind === "source") {
    closed(config, SOURCE_CONFIG_FIELDS, path);
    stringArray(config, "sourceRefs", path);
  } else if (kind === "list") {
    closed(config, LIST_CONFIG_FIELDS, path);
    const prompt = string(config, "prompt", path, true);
    if (prompt.length > 4_000) fail("invalid_value", `${path}.prompt`, "must be at most 4000 characters");
    const items = array(config["items"], `${path}.items`).map((item, index) => {
      if (typeof item !== "string" || item.trim().length === 0 || item.length > 512) {
        fail("invalid_value", `${path}.items[${index}]`, "must be a non-empty string of at most 512 characters");
      }
      return item;
    });
    const maxItems = safeInteger(config, "maxItems", path, 1);
    if (maxItems > 50) fail("invalid_value", `${path}.maxItems`, "must be at most 50");
    if (items.length > maxItems) fail("invalid_value", `${path}.items`, "must not exceed maxItems");
  } else if (kind === "table") {
    closed(config, TABLE_CONFIG_FIELDS, path);
    const prompt = string(config, "prompt", path, true);
    if (prompt.length > 4_000) fail("invalid_value", `${path}.prompt`, "must be at most 4000 characters");
    const columns = stringArray(config, "columns", path);
    if (columns.length > 12 || columns.some((column) => column.length > 80 || column.trim() !== column)) {
      fail("invalid_value", `${path}.columns`, "must contain at most 12 trimmed labels of at most 80 characters");
    }
    const maxRows = safeInteger(config, "maxRows", path, 1);
    if (maxRows > 50) fail("invalid_value", `${path}.maxRows`, "must be at most 50");
    const rows = array(config["rows"], `${path}.rows`);
    if (rows.length > maxRows) fail("invalid_value", `${path}.rows`, "must not exceed maxRows");
    if (columns.length === 0 && rows.length > 0) {
      fail("invalid_value", `${path}.rows`, "requires at least one column");
    }
    rows.forEach((raw, rowIndex) => {
      const row = array(raw, `${path}.rows[${rowIndex}]`);
      if (row.length !== columns.length || row.some((cell) => typeof cell !== "string" || cell.length > 512)) {
        fail(
          "invalid_value",
          `${path}.rows[${rowIndex}]`,
          "must contain one string of at most 512 characters per column",
        );
      }
    });
    if (typeof config["webSearch"] !== "boolean") {
      fail("invalid_type", `${path}.webSearch`, "must be a boolean");
    }
  } else if (kind === "prompt") {
    closed(config, PROMPT_CONFIG_FIELDS, path);
    string(config, "template", path, true);
  } else if (kind === "research") {
    closed(config, RESEARCH_CONFIG_FIELDS, path);
    string(config, "instructions", path, true);
  } else if (kind === "deep-research") {
    closed(config, DEEP_RESEARCH_CONFIG_FIELDS, path);
    const instructions = string(config, "instructions", path, true);
    if (instructions.length > 8_000) {
      fail("invalid_value", `${path}.instructions`, "must be at most 8000 characters");
    }
    if (typeof config["webSearch"] !== "boolean" || typeof config["documentSearch"] !== "boolean") {
      fail("invalid_type", path, "webSearch and documentSearch must be booleans");
    }
    const allowedDomains = stringArray(config, "allowedDomains", path);
    const blockedDomains = stringArray(config, "blockedDomains", path);
    if (
      allowedDomains.length > 100
      || blockedDomains.length > 100
      || [...allowedDomains, ...blockedDomains].some(
        (domain) => domain.length > 253 || !WEB_DOMAIN.test(domain),
      )
    ) fail("invalid_value", path, "Web domains must be unique lowercase hostnames with at most 100 per list");
    if (allowedDomains.some((domain) => blockedDomains.includes(domain))) {
      fail("invalid_value", path, "the same Web domain cannot be both allowed and blocked");
    }
    const categories = stringArray(config, "categories", path);
    if (categories.length > 8 || categories.some((category) => category.trim() !== category || category.length > 80)) {
      fail("invalid_value", `${path}.categories`, "must contain at most 8 trimmed labels of at most 80 characters");
    }
    const startDate = string(config, "startDate", path, true);
    const endDate = string(config, "endDate", path, true);
    for (const [field, date] of [["startDate", startDate], ["endDate", endDate]] as const) {
      if (date.length > 0 && !validIsoDate(date)) {
        fail("invalid_value", `${path}.${field}`, "must be an empty string or a valid ISO date");
      }
    }
    if (startDate.length > 0 && endDate.length > 0 && startDate > endDate) {
      fail("invalid_value", `${path}.endDate`, "must be on or after startDate");
    }
    const documentSourceIds = stringArray(config, "documentSourceIds", path);
    if (documentSourceIds.length > 24 || documentSourceIds.some((sourceId) => sourceId.length > 240)) {
      fail("invalid_value", `${path}.documentSourceIds`, "must contain at most 24 bounded source IDs");
    }
    const maxSteps = safeInteger(config, "maxSteps", path, 1);
    if (maxSteps > 6) fail("invalid_value", `${path}.maxSteps`, "must be at most 6");
    const plannerModelId = string(config, "plannerModelId", path, true);
    const writerModelId = string(config, "writerModelId", path, true);
    if (plannerModelId.length > 160 || writerModelId.length > 160) {
      fail("invalid_value", path, "plannerModelId and writerModelId must be at most 160 characters");
    }
  } else if (kind === "browser") {
    closed(config, BROWSER_CONFIG_FIELDS, path);
    const instructions = string(config, "instructions", path, true);
    if (instructions.length > 8_000) fail("invalid_value", `${path}.instructions`, "must be at most 8000 characters");
    const allowedDomains = stringArray(config, "allowedDomains", path);
    if (
      allowedDomains.length < 1
      || allowedDomains.length > 100
      || allowedDomains.some((domain) => domain.length > 253 || !WEB_DOMAIN.test(domain))
    ) fail("invalid_value", `${path}.allowedDomains`, "must contain 1 through 100 unique lowercase hostnames");
    const startUrl = string(config, "startUrl", path);
    let parsed: URL;
    try {
      parsed = new URL(startUrl);
    } catch {
      fail("invalid_value", `${path}.startUrl`, "must be an absolute URL");
    }
    if (
      parsed.protocol !== "https:"
      || parsed.username !== ""
      || parsed.password !== ""
      || parsed.hash !== ""
      || startUrl.length > 2_048
      || !browserHostnameAllowed(parsed.hostname, allowedDomains)
    ) fail("invalid_value", `${path}.startUrl`, "must be a credential-free allowed HTTPS URL without a fragment");
    const allowedActions = stringArray(config, "allowedActions", path);
    if (
      allowedActions.length < 1
      || allowedActions.length > BROWSER_ACTION_TYPES.length
      || !allowedActions.includes("screenshot")
      || allowedActions.some((action) => !BROWSER_ACTION_TYPES.includes(action as typeof BROWSER_ACTION_TYPES[number]))
    ) fail("invalid_value", `${path}.allowedActions`, "must contain supported unique actions including screenshot");
    if (typeof config["readOnly"] !== "boolean") fail("invalid_type", `${path}.readOnly`, "must be a boolean");
    const maxSteps = safeInteger(config, "maxSteps", path, 1);
    if (maxSteps > 30) fail("invalid_value", `${path}.maxSteps`, "must be at most 30");
    const timeoutSeconds = safeInteger(config, "timeoutSeconds", path, 10);
    if (timeoutSeconds > 300) fail("invalid_value", `${path}.timeoutSeconds`, "must be at most 300");
    const maxScreenshotBytes = safeInteger(config, "maxScreenshotBytes", path, 50_000);
    if (maxScreenshotBytes > 5_000_000) fail("invalid_value", `${path}.maxScreenshotBytes`, "must be at most 5000000");
    const maxTotalBytes = safeInteger(config, "maxTotalBytes", path, 100_000);
    if (maxTotalBytes > 50_000_000 || maxTotalBytes < maxScreenshotBytes) {
      fail("invalid_value", `${path}.maxTotalBytes`, "must be at least maxScreenshotBytes and at most 50000000");
    }
    const modelId = string(config, "modelId", path, true);
    if (modelId.length > 160) fail("invalid_value", `${path}.modelId`, "must be at most 160 characters");
  } else if (kind === "image") {
    closed(config, IMAGE_CONFIG_FIELDS, path);
    const mode = enumValue(config, "mode", ["generate", "edit"] as const, path);
    const prompt = string(config, "prompt", path, true);
    const sourceRevisionId = string(config, "sourceRevisionId", path, true);
    const maskRevisionId = string(config, "maskRevisionId", path, true);
    if (prompt.length > 8_000 || sourceRevisionId.length > 240 || maskRevisionId.length > 240) {
      fail("invalid_value", path, "image prompts and revision references must be bounded");
    }
    if (mode === "generate" && (sourceRevisionId.length > 0 || maskRevisionId.length > 0)) {
      fail("invalid_value", path, "generate mode cannot pin source or mask revisions");
    }
    if (maskRevisionId.length > 0 && prompt.trim().length === 0) {
      fail("invalid_value", `${path}.prompt`, "a mask requires an edit prompt");
    }
    enumValue(config, "size", WORKFLOW_IMAGE_SIZES, path);
    enumValue(config, "quality", WORKFLOW_IMAGE_QUALITIES, path);
    enumValue(config, "format", WORKFLOW_IMAGE_FORMATS, path);
    const crop = object(config["crop"], `${path}.crop`);
    closed(crop, IMAGE_CROP_FIELDS, `${path}.crop`);
    if (typeof crop["enabled"] !== "boolean") fail("invalid_type", `${path}.crop.enabled`, "must be a boolean");
    boundedNumber(crop, "x", `${path}.crop`, 0, 3_840);
    boundedNumber(crop, "y", `${path}.crop`, 0, 3_840);
    const cropWidth = boundedNumber(crop, "width", `${path}.crop`, 0, 3_840);
    const cropHeight = boundedNumber(crop, "height", `${path}.crop`, 0, 3_840);
    if (crop["enabled"] && (cropWidth < 1 || cropHeight < 1)) {
      fail("invalid_value", `${path}.crop`, "enabled crop dimensions must be positive");
    }
    const adjustments = object(config["adjustments"], `${path}.adjustments`);
    closed(adjustments, IMAGE_ADJUSTMENTS_FIELDS, `${path}.adjustments`);
    boundedNumber(adjustments, "brightness", `${path}.adjustments`, -1, 1);
    boundedNumber(adjustments, "contrast", `${path}.adjustments`, -1, 1);
    boundedNumber(adjustments, "saturation", `${path}.adjustments`, -1, 1);
    boundedNumber(adjustments, "blur", `${path}.adjustments`, 0, 50);
    const expand = object(config["expand"], `${path}.expand`);
    closed(expand, IMAGE_EXPAND_FIELDS, `${path}.expand`);
    if (typeof expand["enabled"] !== "boolean") fail("invalid_type", `${path}.expand.enabled`, "must be a boolean");
    const expansion = ["top", "right", "bottom", "left"].map((field) => boundedNumber(expand, field, `${path}.expand`, 0, 2_048));
    const fillMode = enumValue(expand, "fillMode", ["transparent", "edge", "generate"] as const, `${path}.expand`);
    const expandPrompt = string(expand, "prompt", `${path}.expand`, true);
    if (expandPrompt.length > 4_000) fail("invalid_value", `${path}.expand.prompt`, "must be at most 4000 characters");
    if (expand["enabled"] && expansion.every((value) => value === 0)) {
      fail("invalid_value", `${path}.expand`, "enabled expansion requires a non-zero edge");
    }
    if (expand["enabled"] && fillMode === "generate" && expandPrompt.trim().length === 0) {
      fail("invalid_value", `${path}.expand.prompt`, "generated expansion requires a prompt");
    }
  } else if (kind === "prototype" || kind === "diagram") {
    closed(config, kind === "prototype" ? PROTOTYPE_CONFIG_FIELDS : DIAGRAM_CONFIG_FIELDS, path);
    string(config, "intent", path, true);
    if (kind === "prototype" && config["purpose"] !== undefined) enumValue(config, "purpose", ["design", "prototype"] as const, path);
  } else if (kind === "native-edit") {
    closed(config, NATIVE_EDIT_CONFIG_FIELDS, path);
    const intent = string(config, "intent", path, true);
    if (intent.length > 20_000) fail("invalid_value", `${path}.intent`, "must be at most 20000 characters");
    const identity = (field: string): string => {
      const value = string(config, field, path, true);
      if (value.length > 240 || value.trim() !== value || [...value].some(character => character.charCodeAt(0) < 32)) {
        fail("invalid_value", `${path}.${field}`, "must be an empty or bounded identity");
      }
      return value;
    };
    const target = ["boardId", "placementId", "artifactId", "revisionId"].map(identity);
    if (target.some(value => value.length > 0) && target.some(value => value.length === 0)) {
      fail("invalid_value", path, "requires all four saved target identities, or an unconfigured draft");
    }
    const scope = enumValue(config, "scope", ["document", "page", "selection"] as const, path);
    const pageId = identity("pageId");
    const objectIds = stringArray(config, "objectIds", path);
    if (objectIds.length > 2_000 || objectIds.some(value => value.length > 240 || value.trim() !== value || [...value].some(character => character.charCodeAt(0) < 32))) {
      fail("invalid_value", `${path}.objectIds`, "must contain at most 2000 bounded object identities");
    }
    if (scope === "document" && (pageId !== "" || objectIds.length > 0)) fail("invalid_value", path, "document scope cannot include a partial selection");
    if (scope === "page" && (pageId === "" || objectIds.length > 0)) fail("invalid_value", path, "page scope requires one page and no object selection");
    if (scope === "selection" && objectIds.length === 0) fail("invalid_value", path, "selection scope requires at least one object");
  } else if (kind === "review") {
    closed(config, REVIEW_CONFIG_FIELDS, path);
    string(config, "rubric", path, true);
  } else {
    closed(config, EXPORT_CONFIG_FIELDS, path);
    const format = enumValue(config, "format", WORKFLOW_EXPORT_FORMATS, path);
    if (config["nativeOptions"] !== undefined) {
      const options = object(config["nativeOptions"], `${path}.nativeOptions`);
      const nativeKind = format === "glb"
        || format === "stl"
        || format === "scene"
        || (format === "png" && (Object.hasOwn(options, "viewId") || Object.hasOwn(options, "width") || Object.hasOwn(options, "height")))
        ? "scene"
        : "poster";
      try { parseNativeExportSelection({ kind: nativeKind, format, options }); }
      catch { fail("invalid_value", `${path}.nativeOptions`, "must be valid bounded native options for this export format"); }
    }
  }
}

function validateBlock(value: unknown, path: string): WorkflowBlock {
  const block = object(value, path);
  closed(block, BLOCK_FIELDS, path);
  string(block, "blockId", path);
  const kind = enumValue(block, "kind", WORKFLOW_BLOCK_KINDS, path);
  string(block, "label", path);
  const position = object(block["position"], `${path}.position`);
  closed(position, POSITION_FIELDS, `${path}.position`);
  finite(position, "x", `${path}.position`);
  finite(position, "y", `${path}.position`);
  validateConfig(kind, block["config"], `${path}.config`);
  return block as unknown as WorkflowBlock;
}

function validateEdge(value: unknown, path: string): WorkflowEdge {
  const edge = object(value, path);
  closed(edge, EDGE_FIELDS, path);
  string(edge, "edgeId", path);
  string(edge, "sourceBlockId", path);
  string(edge, "sourcePortId", path);
  string(edge, "targetBlockId", path);
  string(edge, "targetPortId", path);
  return edge as unknown as WorkflowEdge;
}

function minHeapPush(heap: string[], value: string): void {
  heap.push(value);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent]! <= value) break;
    heap[index] = heap[parent]!;
    index = parent;
  }
  heap[index] = value;
}

function minHeapPop(heap: string[]): string {
  const min = heap[0]!;
  const last = heap.pop()!;
  const length = heap.length;
  if (length > 0) {
    let index = 0;
    while (true) {
      const left = (index << 1) + 1;
      if (left >= length) break;
      const right = left + 1;
      const smaller = right < length && heap[right]! < heap[left]! ? right : left;
      if (last <= heap[smaller]!) break;
      heap[index] = heap[smaller]!;
      index = smaller;
    }
    heap[index] = last;
  }
  return min;
}

export function computeTopologicalOrder(
  blocks: readonly WorkflowBlock[],
  edges: readonly WorkflowEdge[],
): string[] {
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (let i = 0; i < blocks.length; i++) {
    const id = blocks[i]!.blockId;
    outgoing.set(id, []);
    indegree.set(id, 0);
  }
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    outgoing.get(edge.sourceBlockId)!.push(edge.targetBlockId);
    indegree.set(edge.targetBlockId, indegree.get(edge.targetBlockId)! + 1);
  }
  // Initialize lexicographic binary min-heap with zero-indegree blocks.
  // Because UTF-16 code unit `<` matches Array.prototype.sort() default order,
  // popping the minimum produces the exact same deterministic Kahn order in O((V + E) log V).
  const ready: string[] = [];
  for (const [id, count] of indegree.entries()) {
    if (count === 0) minHeapPush(ready, id);
  }
  const ordered: string[] = [];
  while (ready.length > 0) {
    const id = minHeapPop(ready);
    ordered.push(id);
    const targets = outgoing.get(id)!;
    for (let i = 0; i < targets.length; i++) {
      const targetId = targets[i]!;
      const next = indegree.get(targetId)! - 1;
      indegree.set(targetId, next);
      if (next === 0) {
        minHeapPush(ready, targetId);
      }
    }
  }
  if (ordered.length !== blocks.length) fail("cycle", "$.edges", "must form an acyclic graph");
  return ordered;
}

function topologicalOrder(blocks: readonly WorkflowBlock[], edges: readonly WorkflowEdge[]): string[] {
  return computeTopologicalOrder(blocks, edges);
}

export function validateWorkflowGraphDocument(value: unknown): asserts value is WorkflowGraphDocument {
  const graph = object(value, "$" );
  closed(graph, GRAPH_FIELDS, "$" );
  string(graph, "graphId", "$" );
  string(graph, "projectId", "$" );
  string(graph, "boardId", "$" );
  safeInteger(graph, "version", "$", 1);
  const rawBlocks = array(graph["blocks"], "$.blocks");
  const rawEdges = array(graph["edges"], "$.edges");
  const byBlockId = new Map<string, WorkflowBlock>();
  const blocks = new Array<WorkflowBlock>(rawBlocks.length);
  for (let index = 0; index < rawBlocks.length; index++) {
    const block = validateBlock(rawBlocks[index], `$.blocks[${index}]`);
    if (byBlockId.has(block.blockId)) fail("invalid_value", `$.blocks[${index}].blockId`, "must be unique");
    byBlockId.set(block.blockId, block);
    blocks[index] = block;
  }
  const edgeIds = new Set<string>();
  const routes = new Set<string>();
  const incoming = new Map<string, number>();
  const edges = new Array<WorkflowEdge>(rawEdges.length);
  for (let index = 0; index < rawEdges.length; index++) {
    const path = `$.edges[${index}]`;
    const edge = validateEdge(rawEdges[index], path);
    if (edgeIds.has(edge.edgeId)) fail("invalid_value", `${path}.edgeId`, "must be unique");
    edgeIds.add(edge.edgeId);
    const source = byBlockId.get(edge.sourceBlockId);
    const target = byBlockId.get(edge.targetBlockId);
    if (source === undefined) fail("unknown_block", `${path}.sourceBlockId`, "references an unknown block");
    if (target === undefined) fail("unknown_block", `${path}.targetBlockId`, "references an unknown block");
    if (source.blockId === target.blockId) fail("cycle", path, "must not connect a block to itself");
    const sourcePort = OUTPUT_PORT_MAP[source.kind].get(edge.sourcePortId);
    const targetPort = INPUT_PORT_MAP[target.kind].get(edge.targetPortId);
    if (sourcePort === undefined) fail("unknown_port", `${path}.sourcePortId`, "is not an output port on the source block");
    if (targetPort === undefined) fail("unknown_port", `${path}.targetPortId`, "is not an input port on the target block");
    if (!targetPort.accepts.includes(sourcePort.provides)) {
      fail("incompatible_context", path, `cannot pass ${sourcePort.provides} to ${target.kind}.${targetPort.portId}`);
    }
    const route = `${edge.sourceBlockId}\u0000${edge.sourcePortId}\u0000${edge.targetBlockId}\u0000${edge.targetPortId}`;
    if (routes.has(route)) fail("invalid_value", path, "duplicates an existing connection");
    routes.add(route);
    const targetKey = `${edge.targetBlockId}\u0000${edge.targetPortId}`;
    const count = (incoming.get(targetKey) ?? 0) + 1;
    incoming.set(targetKey, count);
    if (!targetPort.allowMultiple && count > 1) {
      fail("invalid_value", `${path}.targetPortId`, "accepts only one incoming connection");
    }
    edges[index] = edge;
  }
  topologicalOrder(blocks, edges);
  string(graph, "createdBy", "$" );
  string(graph, "updatedBy", "$" );
  const createdAt = timestamp(graph, "createdAt", "$" );
  const updatedAt = timestamp(graph, "updatedAt", "$" );
  if (Date.parse(updatedAt) < Date.parse(createdAt)) fail("invalid_value", "$.updatedAt", "must not precede createdAt");
}

export function topologicalWorkflowBlockIds(value: unknown): string[] {
  validateWorkflowGraphDocument(value);
  return topologicalOrder(value.blocks, value.edges);
}
