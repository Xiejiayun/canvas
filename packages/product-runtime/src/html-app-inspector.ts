import { createHash } from "node:crypto";
import { readCachedTokenFile } from "./token-file-cache.js";

import { MAX_INSPECT_HTML_BYTES, parseHtmlAppInspection, parseHtmlAppInspectionRequest, type HtmlAppInspection, type HtmlAppInspectionProbe } from "@societas/browser-protocol";

export { MAX_INSPECT_HTML_BYTES };

export type { HtmlAppInspection, HtmlAppInspectionProbe } from "@societas/browser-protocol";

export interface HtmlAppInspector {
  inspect(input: {
    inspectionId: string;
    html: string;
    htmlContentHash: string;
    viewport: { width: number; height: number };
    probes?: HtmlAppInspectionProbe[];
    signal?: AbortSignal;
  }): Promise<HtmlAppInspection>;
}

export interface HttpHtmlAppInspectorOptions {
  baseUrl: string;
  tokenFile: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readToken?: (path: string) => Promise<string>;
}

function hash(bytes: Buffer): string { return `sha256:${createHash("sha256").update(bytes).digest("hex")}`; }

export class HttpHtmlAppInspector implements HtmlAppInspector {
  readonly #options: HttpHtmlAppInspectorOptions;
  constructor(options: HttpHtmlAppInspectorOptions) { this.#options = options; }

  async inspect(input: Parameters<HtmlAppInspector["inspect"]>[0]): Promise<HtmlAppInspection> {
    input.signal?.throwIfAborted();
    const bytes = Buffer.from(input.html);
    if (bytes.length > MAX_INSPECT_HTML_BYTES || hash(bytes) !== input.htmlContentHash) throw new Error("HTML inspection source bytes or digest were invalid.");
    const token = await readCachedTokenFile(this.#options.tokenFile, this.#options.readToken);
    if (token.length < 24) throw new Error("Browser runner token file is empty or invalid.");
    const maximumOutputBytes = 8_000_000;
    const request = parseHtmlAppInspectionRequest({ schemaVersion: 1, inspectionId: input.inspectionId, htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length,
      htmlContentHash: input.htmlContentHash, viewport: input.viewport, probes: input.probes ?? [], maxOutputBytes: maximumOutputBytes });
    const response = await (this.#options.fetchImpl ?? fetch)(`${this.#options.baseUrl.replace(/\/$/u, "")}/v1/html-app-inspections`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.any([AbortSignal.timeout(this.#options.timeoutMs), ...(input.signal === undefined ? [] : [input.signal])]),
    });
    const maximumResponseBytes = 11_000_000;
    if (Number(response.headers.get("content-length")) > maximumResponseBytes) { await response.body?.cancel(); throw new Error("HTML inspection response is too large."); }
    const reader = response.body?.getReader();
    let total = 0;
    const chunks: Uint8Array[] = [];
    if (reader !== undefined) for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maximumResponseBytes) { await reader.cancel(); throw new Error("HTML inspection response is too large."); }
      chunks.push(chunk.value);
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as unknown; }
    catch { throw new Error("HTML inspector returned invalid JSON."); }
    if (!response.ok) {
      const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
      throw new Error(`HTML App inspection failed with HTTP ${response.status}${typeof message === "string" ? `: ${message.replace(/[\r\n\t]+/gu, " ").slice(0,500)}` : "."}`);
    }
    const result = parseHtmlAppInspection(body);
    if (result.inspectionId !== input.inspectionId || result.htmlContentHash !== input.htmlContentHash || result.viewport.width !== input.viewport.width || result.viewport.height !== input.viewport.height
      || result.probes.length !== request.probes.length || result.probes.some((probe, index) => probe.type !== request.probes[index]!.type || probe.selector !== request.probes[index]!.selector || JSON.stringify(probe.expect) !== JSON.stringify(request.probes[index]!.expect))
      || result.screenshots.reduce((sum, screenshot) => sum + screenshot.bytes, 0) > maximumOutputBytes) throw new Error("HTML inspection provenance did not match the request.");
    for (const screenshot of result.screenshots) {
      const png = Buffer.from(screenshot.base64, "base64");
      if (png.length !== screenshot.bytes || png.toString("base64") !== screenshot.base64 || hash(png) !== screenshot.sha256 || png.length < 24
        || !png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || png.readUInt32BE(16) !== screenshot.width || png.readUInt32BE(20) !== screenshot.height) throw new Error("HTML inspector returned invalid PNG bytes, digest or dimensions.");
    }
    return result;
  }
}
