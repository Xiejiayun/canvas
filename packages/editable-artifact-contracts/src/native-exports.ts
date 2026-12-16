import type { MeshExportReport } from "@societas/scene-core";
export type { MeshExportReport } from "@societas/scene-core";
/** Fixed-revision exports never resolve a mutable head or a local editor draft. */
export type NativeExportKind = "poster" | "scene";
export type PosterExportSelection =
  | { kind: "poster"; format: "png"; options: { pageId: string; scale: number; transparent?: boolean } }
  | { kind: "poster"; format: "jpeg"; options: { pageId: string; scale: number; quality: number } }
  | { kind: "poster"; format: "svg"; options: { pageId: string; transparent?: boolean } }
  | { kind: "poster"; format: "pdf"; options: { pageIds: string[]; quality: number; confirmIssues?: boolean } }
  | { kind: "poster"; format: "poster"; options: Record<string, never> };
export type SceneExportSelection =
  | { kind: "scene"; format: "png"; options: { viewId: string; width: number; height: number } }
  | { kind: "scene"; format: "glb" | "stl" | "scene"; options: Record<string, never> };
export type NativeExportSelection = PosterExportSelection | SceneExportSelection;
export type NativeExportFormat = NativeExportSelection["format"];
export type NativeExportRequest = { schemaVersion: 1; idempotencyKey: string } & (
  | { format: "png"; options: { pageId: string; scale?: number; transparent?: boolean } | { viewId: string; width: number; height: number } }
  | { format: "jpeg"; options: { pageId: string; scale?: number; quality?: number } }
  | { format: "svg"; options: { pageId: string; transparent?: boolean } }
  | { format: "pdf"; options: { pageIds: string[]; quality?: number; confirmIssues?: boolean } }
  | { format: "poster" | "glb" | "stl" | "scene"; options: Record<string, never> }
);
export type NormalizedNativeExportRequest = { schemaVersion: 1; idempotencyKey: string } & NativeExportSelection;
export type NativeExportStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export interface NativeExportResult {
  filename: string;
  mediaType: string;
  sizeBytes: number;
  contentHash: string;
  rendererVersion: string;
  fontSetHash?: string;
  pageCount?: number;
  widthPx?: number;
  heightPx?: number;
  report?: MeshExportReport;
}
/** Optional diagnostic data has no document content, identifiers, stack or driver text. */
export interface NativeSceneExportDiagnostics {
  kind: "scene-export";
  stage: "initialize" | "load" | "ready" | "camera" | "encode";
  format: "png" | "glb" | "stl";
  widthPx: number;
  heightPx: number;
  viewport: { disposed: boolean; contextLost: boolean; canvasConnected: boolean } | null;
}
/** Omit unrecognized diagnostics while retaining the original failure code/message. */
export function selectNativeExportDiagnostics(value: unknown, selection: Pick<NativeExportSelection, "kind" | "format">): NativeSceneExportDiagnostics | undefined {
  if (selection.kind !== "scene" || !["png", "glb", "stl"].includes(selection.format) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const { kind, stage, format, widthPx, heightPx, viewport } = input;
  if (kind !== "scene-export" || format !== selection.format || (format !== "png" && format !== "glb" && format !== "stl")
    || (stage !== "initialize" && stage !== "load" && stage !== "ready" && stage !== "camera" && stage !== "encode")
    || typeof widthPx !== "number" || !Number.isSafeInteger(widthPx) || widthPx < 1 || widthPx > 2048
    || typeof heightPx !== "number" || !Number.isSafeInteger(heightPx) || heightPx < 1 || heightPx > 2048) return undefined;
  if (viewport === null) return { kind, stage, format, widthPx, heightPx, viewport: null };
  if (!viewport || typeof viewport !== "object" || Array.isArray(viewport)) return undefined;
  const { disposed, contextLost, canvasConnected } = viewport as Record<string, unknown>;
  if (typeof disposed !== "boolean" || typeof contextLost !== "boolean" || typeof canvasConnected !== "boolean") return undefined;
  return { kind, stage, format, widthPx, heightPx, viewport: { disposed, contextLost, canvasConnected } };
}

export type NativeExportJob = NativeExportSelection & {
  schemaVersion: 1;
  exportId: string;
  status: NativeExportStatus;
  projectId: string;
  artifactId: string;
  revisionId: string;
  sourceContentHash: string;
  resourceManifestHash: string;
  optionsHash: string;
  createdAt: string;
  updatedAt: string;
  result?: NativeExportResult;
  failure?: { code: string; message: string; diagnostics?: NativeSceneExportDiagnostics };
  downloadUrl?: string;
};

export const NATIVE_EXPORT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const NATIVE_EXPORT_MAX_PIXELS = 16_000_000;
/** Hash this UTF-8 string with SHA-256; transport digests use the sha256: prefix. */
export function canonicalNativeExportJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new TypeError("Export identity must be finite JSON.");
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalNativeExportJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(object))) throw new TypeError("Export identity must be plain JSON.");
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalNativeExportJson(object[key])}`).join(",")}}`;
}
export class NativeExportValidationError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path} ${message}`);
    this.name = "NativeExportValidationError";
  }
}
function fail(path: string, message: string): never { throw new NativeExportValidationError(path, message); }
function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, "must be a plain object");
  return value as Record<string, unknown>;
}
function closed(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  if (Reflect.ownKeys(value).some(key => typeof key !== "string" || !fields.includes(key))) fail(path, "contains unexpected fields");
}
function identity(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || [...value].some(character => character.charCodeAt(0) < 32)) fail(path, "must be a bounded identity");
  return value;
}
function number(value: unknown, path: string, min: number, max: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) fail(path, `must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
  return value;
}
function optionalFlag(value: unknown, path: string): true | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return true;
  return fail(path, "must be a boolean");
}
/** Reports cross process and persistence boundaries, so keep their shape and allocations bounded. */
export function parseMeshExportReport(value: unknown, expectedFormat?: string): MeshExportReport {
  const input = record(value, "meshReport");
  closed(input, ["format", "unit", "upAxis", "triangles", "certifiedTriangles", "certifiedMeshes", "bounds", "maxVertexDisplacement", "volumeDelta", "sourceApproximation", "uncertifiedNodes", "limitations", "budget"], "meshReport");
  const format = input["format"];
  if ((format !== "stl" && format !== "glb") || expectedFormat !== undefined && format !== expectedFormat
    || input["unit"] !== (format === "stl" ? "mm" : "m") || input["upAxis"] !== (format === "stl" ? "Z" : "Y")) fail("meshReport", "format, units or axis do not match");
  const count = (key: string, max: number) => number(input[key], `meshReport.${key}`, 0, max, true);
  const measure = (value: unknown, path: string) => number(value, path, 0, Number.MAX_VALUE);
  const vector = (value: unknown, path: string): [number, number, number] => {
    if (!Array.isArray(value) || value.length !== 3) fail(path, "requires three coordinates");
    return value.map((item, index) => number(item, `${path}[${index}]`, -Number.MAX_VALUE, Number.MAX_VALUE)) as [number, number, number];
  };
  let bounds: MeshExportReport["bounds"] = null;
  if (input["bounds"] !== null) {
    const b = record(input["bounds"], "meshReport.bounds"); closed(b, ["min", "max"], "meshReport.bounds");
    bounds = { min: vector(b["min"], "meshReport.bounds.min"), max: vector(b["max"], "meshReport.bounds.max") };
    if (bounds.min.some((value, index) => value > bounds!.max[index]!)) fail("meshReport.bounds", "must be ordered");
  }
  const approximation = record(input["sourceApproximation"], "meshReport.sourceApproximation");
  closed(approximation, ["maxChordError", "volumeErrorBound"], "meshReport.sourceApproximation");
  const budget = record(input["budget"], "meshReport.budget"); closed(budget, ["work", "allocations"], "meshReport.budget");
  if (!Array.isArray(input["uncertifiedNodes"]) || input["uncertifiedNodes"].length > 500) fail("meshReport.uncertifiedNodes", "exceeds the node budget");
  const boundedText = (value: unknown, path: string, max: number) => {
    if (typeof value !== "string" || value.length > max) fail(path, "requires bounded text"); return value;
  };
  const uncertifiedNodes = input["uncertifiedNodes"].map((value, index) => {
    const path = `meshReport.uncertifiedNodes[${index}]`, node = record(value, path); closed(node, ["nodeId", "name", "reason"], path);
    return { nodeId: identity(node["nodeId"], `${path}.nodeId`), name: boundedText(node["name"], `${path}.name`, 1024), reason: boundedText(node["reason"], `${path}.reason`, 2000) };
  });
  if (!Array.isArray(input["limitations"]) || input["limitations"].length > 64) fail("meshReport.limitations", "exceeds the limit");
  const triangles = count("triangles", 200_000), certifiedTriangles = count("certifiedTriangles", 200_000);
  if (certifiedTriangles > triangles) fail("meshReport.certifiedTriangles", "exceeds the triangle count");
  return { format, unit: format === "stl" ? "mm" : "m", upAxis: format === "stl" ? "Z" : "Y", triangles, certifiedTriangles, certifiedMeshes: count("certifiedMeshes", 200_000), bounds,
    maxVertexDisplacement: measure(input["maxVertexDisplacement"], "meshReport.maxVertexDisplacement"), volumeDelta: measure(input["volumeDelta"], "meshReport.volumeDelta"),
    sourceApproximation: { maxChordError: approximation["maxChordError"] === null ? null : measure(approximation["maxChordError"], "meshReport.sourceApproximation.maxChordError"), volumeErrorBound: approximation["volumeErrorBound"] === null ? null : measure(approximation["volumeErrorBound"], "meshReport.sourceApproximation.volumeErrorBound") },
    uncertifiedNodes, limitations: input["limitations"].map((value, index) => boundedText(value, `meshReport.limitations[${index}]`, 2000)),
    budget: { work: number(budget["work"], "meshReport.budget.work", 0, 40_000_000, true), allocations: number(budget["allocations"], "meshReport.budget.allocations", 0, 16_000_000, true) } };
}
/** Defaults are materialized before request hashing, so omitted and explicit defaults replay identically. */
export function parseNativeExportSelection(value: unknown): NativeExportSelection {
  const input = record(value, "export");
  closed(input, ["kind", "format", "options"], "export");
  const options = record(input["options"], "export.options");
  const kind = input["kind"], format = input["format"];
  if (kind === "poster") {
    if (format === "png" || format === "jpeg") {
      closed(options, format === "png" ? ["pageId", "scale", "transparent"] : ["pageId", "scale", "quality"], "export.options");
      const base = { pageId: identity(options["pageId"], "export.options.pageId"), scale: number(options["scale"] === undefined ? 1 : options["scale"], "export.options.scale", 1, 2, true) };
      if (format === "png") {
        const transparent = optionalFlag(options["transparent"], "export.options.transparent");
        return { kind, format, options: transparent ? { ...base, transparent } : base };
      }
      return { kind, format, options: { ...base, quality: number(options["quality"] === undefined ? 0.9 : options["quality"], "export.options.quality", 0.1, 1) } };
    }
    if (format === "svg") {
      closed(options, ["pageId", "transparent"], "export.options");
      const pageId = identity(options["pageId"], "export.options.pageId");
      const transparent = optionalFlag(options["transparent"], "export.options.transparent");
      return { kind, format, options: transparent ? { pageId, transparent } : { pageId } };
    }
    if (format === "pdf") {
      closed(options, ["pageIds", "quality", "confirmIssues"], "export.options");
      if (!Array.isArray(options["pageIds"]) || !options["pageIds"].length || options["pageIds"].length > 20) fail("export.options.pageIds", "requires 1 through 20 ordered pages");
      const pageIds = options["pageIds"].map((id, index) => identity(id, `export.options.pageIds[${index}]`));
      if (new Set(pageIds).size !== pageIds.length) fail("export.options.pageIds", "must contain unique pages");
      const confirmIssues = optionalFlag(options["confirmIssues"], "export.options.confirmIssues");
      const quality = number(options["quality"] === undefined ? 0.9 : options["quality"], "export.options.quality", 0.1, 1);
      return { kind, format, options: confirmIssues ? { pageIds, quality, confirmIssues } : { pageIds, quality } };
    }
    if (format === "poster") { closed(options, [], "export.options"); return { kind, format, options: {} }; }
  }
  if (kind === "scene") {
    if (format === "png") {
      closed(options, ["viewId", "width", "height"], "export.options");
      const width = number(options["width"], "export.options.width", 64, 2048, true);
      const height = number(options["height"], "export.options.height", 64, 2048, true);
      if (width * height > NATIVE_EXPORT_MAX_PIXELS) fail("export.options", "exceeds the pixel budget");
      return { kind, format, options: { viewId: identity(options["viewId"], "export.options.viewId"), width, height } };
    }
    if (format === "glb" || format === "stl" || format === "scene") { closed(options, [], "export.options"); return { kind, format, options: {} }; }
  }
  return fail("export.format", "is unsupported for this document kind");
}
export function parseNativeExportRequest(value: unknown, kind: NativeExportKind): NormalizedNativeExportRequest {
  const input = record(value, "exportRequest");
  closed(input, ["schemaVersion", "idempotencyKey", "format", "options"], "exportRequest");
  if (input["schemaVersion"] !== 1) fail("exportRequest.schemaVersion", "must be 1");
  return { schemaVersion: 1, idempotencyKey: identity(input["idempotencyKey"], "exportRequest.idempotencyKey"),
    ...parseNativeExportSelection({ kind, format: input["format"], options: input["options"] }) };
}
