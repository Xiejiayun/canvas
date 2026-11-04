import {
  NATIVE_EXPORT_MAX_OUTPUT_BYTES, canonicalNativeExportJson, parseNativeExportSelection, parseMeshExportReport,
  type NativeExportSelection, type MeshExportReport,
} from "@societas/editable-artifact-contracts/native-exports";

export const NATIVE_RENDER_MAX_BODY_BYTES = 20 * 1024 * 1024;
export const NATIVE_RENDER_MAX_DOCUMENT_BYTES = 1024 * 1024;
export const NATIVE_RENDER_RESOURCE_BYTES = { poster: 6 * 1024 * 1024, scene: 12 * 1024 * 1024 } as const;
export interface NativeRenderResource {
  reference: { kind: "canvas-resource"; hash: string; mediaType: string; sizeBytes: number };
  base64: string;
}
export type NativeRenderRequest = NativeExportSelection & {
  schemaVersion: 1;
  renderId: string;
  document: Record<string, unknown>;
  sourceContentHash: string;
  resourceManifestHash: string;
  optionsHash: string;
  resources: NativeRenderResource[];
  maxOutputBytes: number;
  /** Opt-in generation check; ordinary exports retain their existing behavior. */
  inspectContent?: true;
};
export interface NativeContentInspection { visiblePixels: number; totalPixels: number }
export interface NativeRenderResponse {
  schemaVersion: 1;
  renderId: string;
  kind: NativeExportSelection["kind"];
  format: NativeExportSelection["format"];
  sourceContentHash: string;
  resourceManifestHash: string;
  optionsHash: string;
  rendererVersion: string;
  fontSetHash?: string;
  mediaType: string;
  sha256: string;
  bytes: number;
  base64: string;
  pageCount?: number;
  widthPx?: number;
  heightPx?: number;
  contentInspection?: NativeContentInspection;
  report?: MeshExportReport;
}
export class NativeRenderProtocolError extends Error {
  constructor(readonly path: string, message: string) { super(`${path} ${message}`); this.name = "NativeRenderProtocolError"; }
}
function fail(path: string, message: string): never { throw new NativeRenderProtocolError(path, message); }
function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, "must be a plain object");
  return value as Record<string, unknown>;
}
function closed(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  if (Reflect.ownKeys(value).some(key => typeof key !== "string" || !fields.includes(key))) fail(path, "contains unexpected fields");
}
function text(value: unknown, path: string, max = 240): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || [...value].some(character => character.charCodeAt(0) < 32)) fail(path, "must be bounded text");
  return value;
}
function hash(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value)) fail(path, "must be a canonical SHA-256 digest");
  return value;
}
function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) fail(path, `must be an integer from ${min} through ${max}`);
  return value;
}
function base64(value: unknown, bytes: number, path: string): string {
  if (typeof value !== "string" || value.length !== Math.ceil(bytes / 3) * 4 || /[^A-Za-z0-9+/=]/u.test(value)) fail(path, "must match the declared byte length");
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (value.slice(0, value.length - padding).includes("=")) fail(path, "has invalid base64 padding");
  if (value.length / 4 * 3 - padding !== bytes) fail(path, "must match the decoded byte length");
  return value;
}
function identity(input: Record<string, unknown>) {
  return { schemaVersion: 1 as const, renderId: text(input["renderId"], "renderId"),
    sourceContentHash: hash(input["sourceContentHash"], "sourceContentHash"),
    resourceManifestHash: hash(input["resourceManifestHash"], "resourceManifestHash"),
    optionsHash: hash(input["optionsHash"], "optionsHash") };
}
/** This bounds transport allocations. The renderer must also revalidate the domain, hashes and exact manifest. */
export function parseNativeRenderRequest(value: unknown): NativeRenderRequest {
  const input = record(value, "render");
  closed(input, ["schemaVersion", "renderId", "kind", "document", "sourceContentHash", "resourceManifestHash", "optionsHash", "resources", "format", "options", "maxOutputBytes", "inspectContent"], "render");
  if (input["schemaVersion"] !== 1) fail("schemaVersion", "must be 1");
  const selection = parseNativeExportSelection({ kind: input["kind"], format: input["format"], options: input["options"] });
  if (selection.format === "poster" || selection.format === "scene") fail("format", "native archives do not require a browser");
  if (input["inspectContent"] !== undefined && (input["inspectContent"] !== true || selection.format !== "png")) fail("inspectContent", "requires true and PNG output");
  const document = record(input["document"], "document");
  if (document["kind"] !== selection.kind) fail("document.kind", "must match render kind");
  if (new TextEncoder().encode(canonicalNativeExportJson(document)).length > NATIVE_RENDER_MAX_DOCUMENT_BYTES) fail("document", "exceeds the document byte budget");
  if (!Array.isArray(input["resources"]) || input["resources"].length > 512) fail("resources", "must contain at most 512 resources");
  let total = 0;
  const seen = new Set<string>();
  const resources = input["resources"].map((item, index): NativeRenderResource => {
    const path = `resources[${index}]`, resource = record(item, path);
    closed(resource, ["reference", "base64"], path);
    const ref = record(resource["reference"], `${path}.reference`);
    closed(ref, ["kind", "hash", "mediaType", "sizeBytes"], `${path}.reference`);
    if (ref["kind"] !== "canvas-resource") fail(`${path}.reference.kind`, "must be canvas-resource");
    const digest = hash(ref["hash"], `${path}.reference.hash`);
    if (seen.has(digest)) fail(path, "duplicates a resource hash");
    seen.add(digest);
    const sizeBytes = integer(ref["sizeBytes"], `${path}.reference.sizeBytes`, 1, 8 * 1024 * 1024);
    total += sizeBytes;
    if (total > NATIVE_RENDER_RESOURCE_BYTES[selection.kind]) fail("resources", "exceeds the native document resource budget");
    const mediaType = text(ref["mediaType"], `${path}.reference.mediaType`, 80);
    if (!["image/png", "image/jpeg", "image/webp", "font/ttf", "font/otf", "font/woff2", "model/gltf-binary"].includes(mediaType)) fail(`${path}.reference.mediaType`, "is unsupported");
    return { reference: { kind: "canvas-resource", hash: digest, mediaType, sizeBytes }, base64: base64(resource["base64"], sizeBytes, `${path}.base64`) };
  });
  return { ...identity(input), ...selection, document: structuredClone(document), resources,
    maxOutputBytes: integer(input["maxOutputBytes"], "maxOutputBytes", 1, NATIVE_EXPORT_MAX_OUTPUT_BYTES), ...(input["inspectContent"] === true ? { inspectContent: true } : {}) };
}
export function parseNativeRenderResponse(value: unknown): NativeRenderResponse {
  const input = record(value, "renderResult");
  closed(input, ["schemaVersion", "renderId", "kind", "format", "sourceContentHash", "resourceManifestHash", "optionsHash", "rendererVersion", "fontSetHash", "mediaType", "sha256", "bytes", "base64", "pageCount", "widthPx", "heightPx", "contentInspection", "report"], "renderResult");
  if (input["schemaVersion"] !== 1) fail("schemaVersion", "must be 1");
  const kind = input["kind"], format = input["format"];
  if ((kind !== "poster" && kind !== "scene") || !(kind === "poster" ? ["png", "jpeg", "svg", "pdf"] : ["png", "glb", "stl"]).includes(String(format))) fail("format", "is unsupported for this kind");
  const mediaTypes: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", svg: "image/svg+xml", pdf: "application/pdf", glb: "model/gltf-binary", stl: "model/stl" };
  if (input["mediaType"] !== mediaTypes[String(format)]) fail("mediaType", "must match the format");
  const bytes = integer(input["bytes"], "bytes", 1, NATIVE_EXPORT_MAX_OUTPUT_BYTES);
  const result: NativeRenderResponse = { ...identity(input), kind, format: format as NativeRenderResponse["format"], mediaType: input["mediaType"] as string,
    rendererVersion: text(input["rendererVersion"], "rendererVersion", 120), sha256: hash(input["sha256"], "sha256"), bytes, base64: base64(input["base64"], bytes, "base64") };
  if (input["report"] !== undefined) {
    if (kind !== "scene" || format !== "glb" && format !== "stl") fail("report", "requires a Scene mesh export");
    result.report = parseMeshExportReport(input["report"], format);
  }
  if (kind === "poster" || input["fontSetHash"] !== undefined) result.fontSetHash = hash(input["fontSetHash"], "fontSetHash");
  if (input["pageCount"] !== undefined) result.pageCount = integer(input["pageCount"], "pageCount", 1, 20);
  if (input["widthPx"] !== undefined) result.widthPx = integer(input["widthPx"], "widthPx", 1, 16384);
  if (input["heightPx"] !== undefined) result.heightPx = integer(input["heightPx"], "heightPx", 1, 16384);
  if ((format === "png" || format === "jpeg") && (result.widthPx === undefined || result.heightPx === undefined)) fail("dimensions", "are required for raster output");
  if (kind === "poster" && result.pageCount === undefined) fail("pageCount", "is required for Poster output");
  if (input["contentInspection"] !== undefined) {
    if (format !== "png") fail("contentInspection", "requires PNG output");
    const inspection = record(input["contentInspection"], "contentInspection");
    closed(inspection, ["visiblePixels", "totalPixels"], "contentInspection");
    const totalPixels = integer(inspection["totalPixels"], "contentInspection.totalPixels", 1, 16_000_000);
    if (totalPixels !== result.widthPx! * result.heightPx!) fail("contentInspection.totalPixels", "must match the rendered dimensions");
    result.contentInspection = { totalPixels, visiblePixels: integer(inspection["visiblePixels"], "contentInspection.visiblePixels", 0, totalPixels) };
  }
  return result;
}
