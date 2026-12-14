import { randomUUID } from "node:crypto";
import {
  BrowserProtocolError, NativeRenderProtocolError, NATIVE_RENDER_RESOURCE_BYTES, parseHtmlAppInspectionRequest,
  parseNativeRenderRequest, parseUiRenderRequest, type NativeRenderResponse, type UiRenderResponse,
} from "@societas/browser-protocol";
import { CanvasApiError, type CanvasJsonObject, type CanvasResourceRef } from "@societas/canvas-sdk";
import { collectArtifactResourceRefs, type EditableArtifactRevisionRecord } from "@societas/editable-artifact-contracts";
import {
  canonicalNativeExportJson, NativeExportValidationError, NATIVE_EXPORT_MAX_OUTPUT_BYTES, parseNativeExportSelection,
} from "@societas/editable-artifact-contracts/native-exports";
import { buildDiagramRenderDocument, buildUiRenderDocument } from "@societas/product-runtime/offline-exports";
import { digest } from "./documents.js";

type OfflineModule = typeof import("@societas/browser-runner/offline");
type ReadAsset = (reference: CanvasResourceRef) => Promise<Uint8Array>;
export type RenderedFile = NativeRenderResponse | UiRenderResponse;
export interface RenderLimits { maxOutputBytes: number; signal?: AbortSignal }

function uiSource(revision: EditableArtifactRevisionRecord) {
  const { document } = revision;
  if (document.kind === "diagram") {
    const { svg, widthPx, heightPx } = buildDiagramRenderDocument(document);
    const html = `<!doctype html><body style="margin:0"><img class="canvas-render-page canvas-render-document" width="${widthPx}" height="${heightPx}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body>`;
    return { html, htmlContentHash: digest(html), viewportWidth: Math.max(320, widthPx), pageCount: 1 };
  }
  if (document.kind !== "html" && document.kind !== "ui") throw new CanvasApiError(422, "unsupported_render", "This document has no rendered surface.");
  return buildUiRenderDocument({ ...revision, document });
}

function encode(html: string) {
  const bytes = Buffer.from(html);
  return { htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length };
}

const hashJson = (value: unknown) => digest(canonicalNativeExportJson(value));

async function nativeInput(revision: EditableArtifactRevisionRecord, format: string, options: CanvasJsonObject, read: ReadAsset, limits: RenderLimits) {
  const { document } = revision, { kind } = document;
  if (kind !== "poster" && kind !== "scene") throw new CanvasApiError(422, "unsupported_render", "Expected a Poster or Scene.");
  const defaults = kind === "poster" ? format === "pdf" ? { pageIds: document.content.scene.pageOrder } : { pageId: document.content.scene.pageOrder[0] }
    : format === "png" ? { viewId: "default", width: 1280, height: 800 } : {};
  const selection = parseNativeExportSelection({ kind, format, options: { ...defaults, ...options } });
  const refs = collectArtifactResourceRefs(document).sort((left, right) => left.hash.localeCompare(right.hash));
  if (refs.reduce((sum, ref) => sum + ref.sizeBytes, 0) > NATIVE_RENDER_RESOURCE_BYTES[kind]) {
    throw new CanvasApiError(413, "render_resources_too_large", "The pinned assets exceed the native render budget.");
  }
  const resources = [];
  for (const reference of refs) {
    limits.signal?.throwIfAborted();
    resources.push({ reference, base64: Buffer.from(await read(reference)).toString("base64") });
  }
  return parseNativeRenderRequest({ schemaVersion: 1, renderId: randomUUID(), ...selection, document, resources,
    sourceContentHash: hashJson(document), resourceManifestHash: hashJson(refs), optionsHash: hashJson(selection),
    maxOutputBytes: Math.min(limits.maxOutputBytes, NATIVE_EXPORT_MAX_OUTPUT_BYTES) });
}

export class LocalRenderer {
  #module?: OfflineModule;
  #ui?: InstanceType<OfflineModule["PlaywrightUiRenderer"]>;
  #native?: InstanceType<OfflineModule["PlaywrightNativeRenderer"]>;

  async close() {
    await Promise.all([this.#ui?.close(), this.#native?.close()]);
  }

  async #withBrowser<Value>(run: (module: OfflineModule) => Promise<Value>) {
    try {
      this.#module ??= await import("@societas/browser-runner/offline");
      return await run(this.#module);
    } catch (error) {
      if (error instanceof CanvasApiError) throw error;
      if (error instanceof BrowserProtocolError || error instanceof NativeRenderProtocolError || error instanceof NativeExportValidationError) {
        throw new CanvasApiError(422, "invalid_render_request", error.message.slice(0, 500));
      }
      if (this.#module && error instanceof this.#module.NativeRendererError) throw new CanvasApiError(422, error.code, error.message.slice(0, 500));
      if (!this.#module || error instanceof Error && /browserType\.launch|Executable doesn't exist|browser.*sandbox/iu.test(error.message)) {
        throw new CanvasApiError(503, "renderer_unavailable", "Run pnpm build:mcp and pnpm --filter @societas/mcp exec playwright install chromium. Chromium must support sandboxed execution.");
      }
      throw new CanvasApiError(422, "render_failed", "Local rendering failed. Check the saved document, dimensions and output size, or run inspect_app on an HTML App.");
    }
  }

  async render(revision: EditableArtifactRevisionRecord, format: string, options: CanvasJsonObject, read: ReadAsset, limits: RenderLimits): Promise<RenderedFile> {
    return this.#withBrowser(async module => {
      const { kind } = revision.document;
      if (kind === "poster" || kind === "scene") {
        const request = await nativeInput(revision, format, options, read, limits);
        this.#native ??= new module.PlaywrightNativeRenderer({ maximumConcurrentRenders: 1 });
        return this.#native.render(request, limits.signal);
      }
      if ((format !== "png" && format !== "pdf") || Object.keys(options).length) {
        throw new CanvasApiError(422, "invalid_render_request", "Apps and diagrams use PNG or PDF without options.");
      }
      const source = uiSource(revision);
      const request = parseUiRenderRequest({ schemaVersion: 1, renderId: randomUUID(), format, ...encode(source.html),
        htmlSha256: source.htmlContentHash, pageCount: source.pageCount, viewportWidth: source.viewportWidth,
        ...("viewportHeight" in source ? { viewportHeight: source.viewportHeight } : {}),
        ...("renderMode" in source ? { renderMode: source.renderMode } : {}), maxOutputBytes: Math.min(limits.maxOutputBytes, 25_000_000) });
      this.#ui ??= new module.PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
      const deadline = AbortSignal.timeout(60_000);
      return this.#ui.render(request, limits.signal ? AbortSignal.any([limits.signal, deadline]) : deadline);
    });
  }

  async inspect(revision: EditableArtifactRevisionRecord, viewport: unknown, probes: unknown, limits: RenderLimits) {
    return this.#withBrowser(async module => {
      const { document } = revision;
      if (document.kind !== "html") throw new CanvasApiError(422, "not_html_app", "Inspect an HTML App revision.");
      const source = uiSource(revision);
      const request = parseHtmlAppInspectionRequest({ schemaVersion: 1, inspectionId: randomUUID(), ...encode(source.html), htmlContentHash: source.htmlContentHash,
        viewport: viewport === undefined ? document.defaultViewport : viewport, probes: probes === undefined ? [] : probes, maxOutputBytes: Math.min(limits.maxOutputBytes, 10_000_000) });
      this.#ui ??= new module.PlaywrightUiRenderer({ maximumConcurrentRenders: 1 });
      return this.#ui.inspect(request, limits.signal);
    });
  }
}
