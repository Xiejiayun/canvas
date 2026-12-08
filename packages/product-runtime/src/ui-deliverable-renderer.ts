import { createHash } from "node:crypto";
import { readCachedTokenFile } from "./token-file-cache.js";

import {
  parseUiRenderResponse,
  parseDiagramRenderResponse,
  type DiagramRenderRequest,
  type UiRenderFormat,
  type UiRenderRequest,
} from "@societas/browser-protocol";

import type { UiRenderDocument } from "./ui-deliverable.js";

export interface UiRenderedFile {
  bytes: Buffer;
  contentHash: string;
  mediaType: "image/png" | "application/pdf";
  rendererVersion: string;
  pageCount: number;
  widthPx: number;
  heightPx: number;
}

export interface UiDeliverableRenderer {
  render(input: {
    renderId: string;
    format: UiRenderFormat;
    document: UiRenderDocument;
    signal?: AbortSignal;
  }): Promise<UiRenderedFile>;
  renderDiagram?(input: {
    renderId: string;
    document: DiagramRenderDocument;
    signal?: AbortSignal;
  }): Promise<UiRenderedFile>;
}

export interface DiagramRenderDocument {
  svg: string;
  svgContentHash: string;
  widthPx: number;
  heightPx: number;
}

export interface HttpUiDeliverableRendererOptions {
  baseUrl: string;
  tokenFile: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readToken?: (path: string) => Promise<string>;
}

function sha256(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function runnerError(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const error = (value as Record<string, unknown>)["error"];
  if (typeof error !== "object" || error === null || Array.isArray(error)) return undefined;
  const message = (error as Record<string, unknown>)["message"];
  return typeof message === "string" ? message.slice(0, 500) : undefined;
}

async function boundedResponseText(response: Response, maximumBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maximumBytes) throw new Error("UI renderer response is too large");
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("UI renderer response is too large");
    }
    chunks.push(chunk.value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export class HttpUiDeliverableRenderer implements UiDeliverableRenderer {
  readonly #baseUrl: string;
  readonly #tokenFile: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #readToken: ((path: string) => Promise<string>) | undefined;

  constructor(options: HttpUiDeliverableRendererOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/u, "");
    this.#tokenFile = options.tokenFile;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readToken = options.readToken;
  }

  async renderDiagram(input: { renderId: string; document: DiagramRenderDocument; signal?: AbortSignal }): Promise<UiRenderedFile> {
    const token = await readCachedTokenFile(this.#tokenFile, this.#readToken);
    if (token.length < 24) throw new Error("Browser runner token file is empty or invalid");
    const svg = Buffer.from(input.document.svg);
    const maximumOutputBytes = 20_000_000;
    const request: DiagramRenderRequest = {
      schemaVersion: 1, renderId: input.renderId, svgBase64: svg.toString("base64"), svgBytes: svg.length,
      svgSha256: input.document.svgContentHash, widthPx: input.document.widthPx, heightPx: input.document.heightPx, maxOutputBytes: maximumOutputBytes,
    };
    const response = await this.#fetch(`${this.#baseUrl}/v1/diagram-renders`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(request),
      signal: input.signal === undefined ? AbortSignal.timeout(this.#timeoutMs) : AbortSignal.any([input.signal, AbortSignal.timeout(this.#timeoutMs)]),
    });
    const raw = await boundedResponseText(response, 28_000_000);
    let body: unknown;
    try { body = JSON.parse(raw) as unknown; } catch { throw new Error("Diagram renderer returned invalid JSON"); }
    if (!response.ok) throw new Error(runnerError(body) ?? `Diagram renderer failed with HTTP ${response.status}`);
    const rendered = parseDiagramRenderResponse(body);
    if (rendered.renderId !== input.renderId || rendered.svgSha256 !== input.document.svgContentHash
      || rendered.widthPx !== input.document.widthPx || rendered.heightPx !== input.document.heightPx
      || rendered.bytes > maximumOutputBytes) throw new Error("Diagram renderer provenance did not match the request");
    const bytes = Buffer.from(rendered.base64, "base64");
    if (bytes.length !== rendered.bytes || bytes.toString("base64") !== rendered.base64 || sha256(bytes) !== rendered.sha256
      || bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      || bytes.readUInt32BE(16) !== rendered.widthPx || bytes.readUInt32BE(20) !== rendered.heightPx) throw new Error("Diagram renderer returned invalid PNG bytes, digest, or dimensions");
    return { bytes, contentHash: rendered.sha256, mediaType: "image/png", rendererVersion: rendered.rendererVersion,
      pageCount: 1, widthPx: rendered.widthPx, heightPx: rendered.heightPx };
  }

  async render(input: {
    renderId: string;
    format: UiRenderFormat;
    document: UiRenderDocument;
    signal?: AbortSignal;
  }): Promise<UiRenderedFile> {
    const token = await readCachedTokenFile(this.#tokenFile, this.#readToken);
    if (token.length < 24) throw new Error("Browser runner token file is empty or invalid");
    const htmlBytes = Buffer.from(input.document.html);
    const maximumOutputBytes = 20_000_000;
    const request: UiRenderRequest = {
      schemaVersion: 1,
      renderId: input.renderId,
      format: input.format,
      htmlBase64: htmlBytes.toString("base64"),
      htmlBytes: htmlBytes.length,
      htmlSha256: input.document.htmlContentHash,
      pageCount: input.document.pageCount,
      viewportWidth: input.document.viewportWidth,
      ...(input.document.viewportHeight === undefined ? {} : { viewportHeight: input.document.viewportHeight }),
      ...(input.document.renderMode === undefined ? {} : { renderMode: input.document.renderMode }),
      maxOutputBytes: maximumOutputBytes,
    };
    const response = await this.#fetch(`${this.#baseUrl}/v1/ui-renders`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(request),
      signal: input.signal === undefined
        ? AbortSignal.timeout(this.#timeoutMs)
        : AbortSignal.any([input.signal, AbortSignal.timeout(this.#timeoutMs)]),
    });
    const raw = await boundedResponseText(response, 28_000_000);
    let body: unknown;
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      throw new Error("UI renderer returned invalid JSON");
    }
    if (!response.ok) throw new Error(runnerError(body) ?? `UI renderer failed with HTTP ${response.status}`);
    const rendered = parseUiRenderResponse(body);
    if (
      rendered.renderId !== input.renderId
      || rendered.format !== input.format
      || rendered.htmlSha256 !== input.document.htmlContentHash
      || rendered.pageCount !== input.document.pageCount
      || rendered.bytes > maximumOutputBytes
    ) throw new Error("UI renderer provenance did not match the request");
    const bytes = Buffer.from(rendered.base64, "base64");
    if (
      bytes.length !== rendered.bytes
      || bytes.toString("base64") !== rendered.base64
      || sha256(bytes) !== rendered.sha256
    ) throw new Error("UI renderer returned invalid output bytes or digest");
    const validSignature = input.format === "png"
      ? bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : bytes.length >= 12 && bytes.subarray(0, 5).toString("ascii") === "%PDF-" && bytes.subarray(-6).toString("ascii").includes("%%EOF");
    if (!validSignature) throw new Error("UI renderer returned an invalid file signature");
    return {
      bytes,
      contentHash: rendered.sha256,
      mediaType: rendered.mediaType,
      rendererVersion: rendered.rendererVersion,
      pageCount: rendered.pageCount,
      widthPx: rendered.widthPx,
      heightPx: rendered.heightPx,
    };
  }
}
