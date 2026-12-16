import { createHash } from "node:crypto";
import { readCachedTokenFile } from "./token-file-cache.js";
import { NATIVE_RENDER_MAX_BODY_BYTES, parseNativeRenderRequest, parseNativeRenderResponse, type NativeContentInspection } from "@societas/browser-protocol";
import { NATIVE_EXPORT_MAX_OUTPUT_BYTES, type NativeExportJob, type NativeExportResult } from "@societas/editable-artifact-contracts";
import { effectivePageSize, exportNativePoster, hydratePosterContent } from "@societas/poster-core";
import { validatePosterFontSources } from "@societas/poster-core/node";
import { exportNative, exportSceneStl } from "@societas/scene-core";
import { nativeExportHash, type NativeExportSource } from "@societas/persistence-postgres";

export interface NativeExportRenderedFile { result: NativeExportResult; bytes: Uint8Array; contentInspection?: NativeContentInspection }
export interface NativeExportRenderer {
  render(input: { job: NativeExportJob; source: NativeExportSource; signal: AbortSignal; inspectContent?: true }): Promise<NativeExportRenderedFile>;
}
export class NativeExportRenderError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message); this.name = "NativeExportRenderError"; }
}
const fail = (message: string): never => { throw new NativeExportRenderError("artifact_export_invalid", message); };
const digest = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function nativeExportFilename(documentName: string, kind: NativeExportJob["kind"], exportId: string, extension: string): string {
  const sanitized = documentName.normalize("NFKD").replaceAll(/[^A-Za-z0-9._-]+/gu, "-").replaceAll(/^[._-]+|[._-]+$/gu, "").toLowerCase().slice(0, 56);
  const safeId = exportId.replaceAll(/[^A-Za-z0-9._-]+/gu, "-").replaceAll(/^[._-]+|[._-]+$/gu, "").slice(0, 64) || kind;
  const prefix = sanitized.length > 0 ? `${sanitized}-${safeId}` : `${kind}-${safeId}`;
  return `${prefix.slice(0, Math.max(1, 159 - extension.length))}.${extension}`;
}

async function boundedResponse(response: Response, maxBytes: number): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > maxBytes) fail("Native renderer response exceeds its byte budget.");
  const reader = response.body?.getReader(), parts: Uint8Array[] = [];
  let length = 0;
  if (reader) for (;;) {
    const chunk = await reader.read(); if (chunk.done) break;
    length += chunk.value.length;
    if (length > maxBytes) { await reader.cancel(); fail("Native renderer response exceeds its byte budget."); }
    parts.push(chunk.value);
  }
  try { return JSON.parse(Buffer.concat(parts, length).toString("utf8")) as unknown; }
  catch { return fail("Native renderer did not return JSON."); }
}
function jpegDimensions(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return undefined;
  for (let offset = 2; offset + 8 < bytes.length;) {
    if (bytes[offset++] !== 255) return undefined;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 218 || marker === 217) return undefined;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) return undefined;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    offset += size;
  }
  return undefined;
}
function verifyFile(format: NativeExportJob["format"], bytes: Buffer, width?: number, height?: number): void {
  if (format === "png") {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) fail("Native renderer returned invalid PNG dimensions or signature.");
  } else if (format === "jpeg") {
    const dimensions = jpegDimensions(bytes);
    if (!dimensions || dimensions.width !== width || dimensions.height !== height) fail("Native renderer returned invalid JPEG dimensions or signature.");
  } else if (format === "pdf") {
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-" || !bytes.subarray(-32).toString("ascii").trimEnd().endsWith("%%EOF")) fail("Native renderer returned an invalid PDF signature.");
  } else if (format === "glb") {
    if (bytes.length < 20 || bytes.subarray(0, 4).toString("ascii") !== "glTF" || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) fail("Native renderer returned an invalid GLB header.");
  } else if (format === "stl") {
    if (bytes.length < 84 || bytes.length !== 84 + bytes.readUInt32LE(80) * 50) fail("Native renderer returned an invalid binary STL.");
  } else if (format === "svg") {
    const xml = bytes.toString("utf8");
    if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg[\s>]/u.test(xml) || !/<\/svg>\s*$/u.test(xml)) fail("Native renderer returned an invalid SVG document.");
  }
}
export interface HttpNativeExportRendererOptions { baseUrl: string; tokenFile: string; timeoutMs: number; fetchImpl?: typeof fetch; readToken?: (path: string) => Promise<string> }
export class HttpNativeExportRenderer implements NativeExportRenderer {
  constructor(private readonly options: HttpNativeExportRendererOptions) {}
  async render({ job, source, signal, inspectContent }: Parameters<NativeExportRenderer["render"]>[0]): Promise<NativeExportRenderedFile> {
    const request = parseNativeRenderRequest({ schemaVersion: 1, renderId: job.exportId, kind: job.kind, format: job.format, options: job.options,
      document: source.document, sourceContentHash: job.sourceContentHash, resourceManifestHash: job.resourceManifestHash, optionsHash: job.optionsHash,
      resources: source.resources.map(({ resource, bytes }) => ({ reference: resource, base64: Buffer.from(bytes).toString("base64") })), maxOutputBytes: NATIVE_EXPORT_MAX_OUTPUT_BYTES, ...(inspectContent ? { inspectContent } : {}) });
    const body = JSON.stringify(request);
    if (Buffer.byteLength(body) > NATIVE_RENDER_MAX_BODY_BYTES) fail("Native renderer request exceeds its byte budget.");
    const token = await readCachedTokenFile(this.options.tokenFile, this.options.readToken);
    if (token.length < 24) throw new NativeExportRenderError("artifact_export_unavailable", "Native renderer credentials are unavailable.");
    const response = await (this.options.fetchImpl ?? fetch)(`${this.options.baseUrl.replace(/\/$/u, "")}/v1/native-renders`, {
      method: "POST", redirect: "error", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
    });
    const raw = await boundedResponse(response, response.ok ? Math.ceil(NATIVE_EXPORT_MAX_OUTPUT_BYTES / 3) * 4 + 2 * 1024 * 1024 : 16_384);
    if (!response.ok) {
      const error = raw && typeof raw === "object" && "error" in raw ? raw.error : undefined;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      const message = error && typeof error === "object" && "message" in error ? error.message : undefined;
      const details = error && typeof error === "object" && "details" in error ? error.details : undefined;
      throw new NativeExportRenderError(typeof code === "string" && /^[a-z0-9_]{1,120}$/u.test(code) ? code : "artifact_export_render_failed",
        typeof message === "string" ? message.slice(0,500) : `Native renderer failed with HTTP ${response.status}.`, details);
    }
    const rendered = parseNativeRenderResponse(raw);
    if (inspectContent === true && rendered.contentInspection === undefined || inspectContent !== true && rendered.contentInspection !== undefined) fail("Native renderer content inspection does not match the request.");
    if (rendered.renderId !== job.exportId || rendered.kind !== job.kind || rendered.format !== job.format || rendered.sourceContentHash !== job.sourceContentHash
      || rendered.resourceManifestHash !== job.resourceManifestHash || rendered.optionsHash !== job.optionsHash) fail("Native renderer provenance does not match the pinned request.");
    if (job.kind === "poster" && rendered.pageCount !== (job.format === "pdf" ? job.options.pageIds.length : 1)) fail("Native renderer page count does not match the selection.");
    if (job.kind === "poster" && (job.format === "png" || job.format === "jpeg") && source.document.kind === "poster") {
      const size = effectivePageSize(source.document.content.scene, job.options.pageId);
      if (rendered.widthPx !== size.width * job.options.scale || rendered.heightPx !== size.height * job.options.scale) fail("Native renderer dimensions do not match the pinned Poster page and scale.");
    }
    if (job.kind === "scene" && job.format === "png" && (rendered.widthPx !== job.options.width || rendered.heightPx !== job.options.height)) fail("Native renderer dimensions do not match the saved view export.");
    const bytes = Buffer.from(rendered.base64, "base64");
    if (bytes.length !== rendered.bytes || bytes.toString("base64") !== rendered.base64 || digest(bytes) !== rendered.sha256) fail("Native renderer output bytes do not match their digest.");
    verifyFile(job.format, bytes, rendered.widthPx, rendered.heightPx);
    const result: NativeExportResult = { filename: nativeExportFilename(source.document.name, job.kind, job.exportId, job.format === "jpeg" ? "jpg" : job.format), mediaType: rendered.mediaType,
      contentHash: rendered.sha256, sizeBytes: bytes.length, rendererVersion: rendered.rendererVersion };
    for (const key of ["fontSetHash", "pageCount", "widthPx", "heightPx"] as const) if (rendered[key] !== undefined) Object.assign(result, { [key]: rendered[key] });
    if (rendered.report !== undefined) result.report = rendered.report;
    return { result, bytes, ...(rendered.contentInspection === undefined ? {} : { contentInspection: rendered.contentInspection }) };
  }
}

/** Native archives run in Node using the domain codec; rendering requires the isolated browser service. */
export class CompositeNativeExportRenderer implements NativeExportRenderer {
  constructor(private readonly browser?: NativeExportRenderer) {}
  async render(input: Parameters<NativeExportRenderer["render"]>[0]): Promise<NativeExportRenderedFile> {
    const { job, source, signal } = input;
    signal.throwIfAborted();
    if (job.kind === "scene" && job.format === "stl" && source.document.kind === "scene") {
      const exported = exportSceneStl(source.document.content);
      signal.throwIfAborted();
      if (!exported.bytes.length || exported.bytes.length > NATIVE_EXPORT_MAX_OUTPUT_BYTES) fail("The STL exceeds its byte budget.");
      verifyFile("stl", Buffer.from(exported.bytes));
      return { bytes: exported.bytes, result: { filename: nativeExportFilename(source.document.name, "scene", job.exportId, "stl"), mediaType: "model/stl", contentHash: digest(exported.bytes), sizeBytes: exported.bytes.length, rendererVersion: "canvas-native-mesh/1", report: exported.report } };
    }
    if (job.format !== "poster" && job.format !== "scene") {
      if (!this.browser) throw new NativeExportRenderError("artifact_export_unavailable", "The native browser renderer is not configured.");
      return this.browser.render(input);
    }
    const byHash = new Map(source.resources.map(item => [item.resource.hash, item.bytes]));
    const read = async (hash: string) => { signal.throwIfAborted(); const bytes = byHash.get(hash); if (!bytes) return fail("The pinned archive resource is missing."); return Uint8Array.from(bytes); };
    let bytes: Uint8Array;
    if (source.document.kind === "poster" && job.format === "poster") {
      const { scene, assets } = await hydratePosterContent(source.document.content, ref => read(ref.hash), { validateFontSources: validatePosterFontSources });
      bytes = await exportNativePoster(scene, assets, { validateFontSources: validatePosterFontSources });
    } else if (source.document.kind === "scene" && job.format === "scene") bytes = await exportNative(source.document.content, hash => read(`sha256:${hash}`));
    else return fail("The archive kind does not match its pinned source.");
    signal.throwIfAborted();
    if (!bytes.length || bytes.length > NATIVE_EXPORT_MAX_OUTPUT_BYTES) fail("The archive exceeds its byte budget.");
    return { bytes, result: { filename: nativeExportFilename(source.document.name, job.kind, job.exportId, job.format === "scene" ? "scene.zip" : "poster"), mediaType: job.kind === "scene" ? "application/zip" : "application/json",
      contentHash: digest(bytes), sizeBytes: bytes.length, rendererVersion: "canvas-native-archive/1",
      ...(source.document.kind === "poster" ? { pageCount: source.document.content.scene.pageOrder.length, fontSetHash: nativeExportHash(source.document.content.scene.fonts) } : {}) } };
  }
}
