/** Fixed-revision exports never resolve a mutable head or a local editor draft. */
export type NativeExportKind = "poster" | "scene";
export type PosterExportSelection =
  | { kind: "poster"; format: "png"; options: { pageId: string; scale: number } }
  | { kind: "poster"; format: "jpeg"; options: { pageId: string; scale: number; quality: number } }
  | { kind: "poster"; format: "svg"; options: { pageId: string } }
  | { kind: "poster"; format: "pdf"; options: { pageIds: string[]; quality: number } }
  | { kind: "poster"; format: "poster"; options: Record<string, never> };
export type SceneExportSelection =
  | { kind: "scene"; format: "png"; options: { viewId: string; width: number; height: number } }
  | { kind: "scene"; format: "glb" | "scene"; options: Record<string, never> };
export type NativeExportSelection = PosterExportSelection | SceneExportSelection;
export type NativeExportFormat = NativeExportSelection["format"];
export type NativeExportRequest = { schemaVersion: 1; idempotencyKey: string } & (
  | { format: "png"; options: { pageId: string; scale?: number } | { viewId: string; width: number; height: number } }
  | { format: "jpeg"; options: { pageId: string; scale?: number; quality?: number } }
  | { format: "svg"; options: { pageId: string } }
  | { format: "pdf"; options: { pageIds: string[]; quality?: number } }
  | { format: "poster" | "glb" | "scene"; options: Record<string, never> }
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
}
/** Optional diagnostic data has no document content, identifiers, stack or driver text. */
export interface NativeSceneExportDiagnostics {
  kind: "scene-export";
  stage: "initialize" | "load" | "ready" | "camera" | "encode";
  format: "png" | "glb";
  widthPx: number;
  heightPx: number;
  viewport: { disposed: boolean; contextLost: boolean; canvasConnected: boolean } | null;
}
/** Omit unrecognized diagnostics while retaining the original failure code/message. */
export function selectNativeExportDiagnostics(value: unknown, selection: Pick<NativeExportSelection, "kind" | "format">): NativeSceneExportDiagnostics | undefined {
  if (selection.kind !== "scene" || !["png", "glb"].includes(selection.format) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const { kind, stage, format, widthPx, heightPx, viewport } = input;
  if (kind !== "scene-export" || format !== selection.format || (format !== "png" && format !== "glb")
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
/** Defaults are materialized before request hashing, so omitted and explicit defaults replay identically. */
export function parseNativeExportSelection(value: unknown): NativeExportSelection {
  const input = record(value, "export");
  closed(input, ["kind", "format", "options"], "export");
  const options = record(input["options"], "export.options");
  const kind = input["kind"], format = input["format"];
  if (kind === "poster") {
    if (format === "png" || format === "jpeg") {
      closed(options, format === "png" ? ["pageId", "scale"] : ["pageId", "scale", "quality"], "export.options");
      const base = { pageId: identity(options["pageId"], "export.options.pageId"), scale: number(options["scale"] === undefined ? 1 : options["scale"], "export.options.scale", 1, 2, true) };
      return format === "png" ? { kind, format, options: base } : { kind, format, options: { ...base, quality: number(options["quality"] === undefined ? 0.9 : options["quality"], "export.options.quality", 0.1, 1) } };
    }
    if (format === "svg") {
      closed(options, ["pageId"], "export.options");
      return { kind, format, options: { pageId: identity(options["pageId"], "export.options.pageId") } };
    }
    if (format === "pdf") {
      closed(options, ["pageIds", "quality"], "export.options");
      if (!Array.isArray(options["pageIds"]) || !options["pageIds"].length || options["pageIds"].length > 20) fail("export.options.pageIds", "requires 1 through 20 ordered pages");
      const pageIds = options["pageIds"].map((id, index) => identity(id, `export.options.pageIds[${index}]`));
      if (new Set(pageIds).size !== pageIds.length) fail("export.options.pageIds", "must contain unique pages");
      return { kind, format, options: { pageIds, quality: number(options["quality"] === undefined ? 0.9 : options["quality"], "export.options.quality", 0.1, 1) } };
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
    if (format === "glb" || format === "scene") { closed(options, [], "export.options"); return { kind, format, options: {} }; }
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
