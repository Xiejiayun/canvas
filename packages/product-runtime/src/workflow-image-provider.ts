import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

import type { ImageRecipeStep } from "@societas/artifacts";
import type { ImageWorkflowBlock, WorkflowImageFormat, WorkflowImageQuality, WorkflowImageSize } from "@societas/workflow-graph";

export type WorkflowImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

export interface WorkflowImageBinary {
  bytes: Uint8Array;
  mediaType: WorkflowImageMediaType;
  width: number;
  height: number;
}

export interface WorkflowImageProviderInput {
  prompt: string;
  size: WorkflowImageSize;
  quality: WorkflowImageQuality;
  format: WorkflowImageFormat;
  signal: AbortSignal;
  source?: WorkflowImageBinary;
  mask?: WorkflowImageBinary;
}

export interface WorkflowImageProviderResult extends WorkflowImageBinary {
  providerId: string;
  modelId: string;
  mode: "simulated" | "live";
  requestId?: string;
  revisedPrompt?: string;
}

export interface WorkflowImageProvider {
  readonly id: string;
  readonly modelId: string;
  readonly enabled: boolean;
  readonly mode: "simulated" | "live";
  generate(input: WorkflowImageProviderInput): Promise<WorkflowImageProviderResult>;
  edit(input: WorkflowImageProviderInput & { source: WorkflowImageBinary }): Promise<WorkflowImageProviderResult>;
}

function integer(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

export function imageSizeDimensions(size: WorkflowImageSize): { width: number; height: number } {
  const [width, height] = size.split("x").map(Number);
  return {
    width: integer(width!, "Image width", 1, 6_144),
    height: integer(height!, "Image height", 1, 6_144),
  };
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (
    bytes.length < 24
    || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)
    || new TextDecoder().decode(bytes.slice(12, 16)) !== "IHDR"
  ) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let offset = 2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1]!;
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return undefined;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 7) return undefined;
      return { height: view.getUint16(offset + 3), width: view.getUint16(offset + 5) };
    }
    offset += length;
  }
  return undefined;
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 30) return undefined;
  const text = new TextDecoder("ascii");
  if (text.decode(bytes.slice(0, 4)) !== "RIFF" || text.decode(bytes.slice(8, 12)) !== "WEBP") return undefined;
  const chunk = text.decode(bytes.slice(12, 16));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (chunk === "VP8X") {
    return {
      width: 1 + bytes[24]! + (bytes[25]! << 8) + (bytes[26]! << 16),
      height: 1 + bytes[27]! + (bytes[28]! << 8) + (bytes[29]! << 16),
    };
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  return undefined;
}

export function inspectImageBytes(
  bytes: Uint8Array,
  declaredMediaType?: string,
  allowCanvasSvg = false,
): WorkflowImageBinary {
  if (bytes.length < 1 || bytes.length > 30_000_000) throw new Error("Image bytes must be between 1 and 30000000 bytes");
  let mediaType: WorkflowImageMediaType;
  let dimensions = pngDimensions(bytes);
  if (dimensions !== undefined) mediaType = "image/png";
  else if ((dimensions = jpegDimensions(bytes)) !== undefined) mediaType = "image/jpeg";
  else if ((dimensions = webpDimensions(bytes)) !== undefined) mediaType = "image/webp";
  else if (allowCanvasSvg) {
    const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const match = /^<svg\b[^>]*\bdata-canvas-image="1"[^>]*\bwidth="(\d+)"[^>]*\bheight="(\d+)"/u.exec(svg);
    if (match === null || !svg.endsWith("</svg>")) throw new Error("Canvas image SVG is invalid");
    mediaType = "image/svg+xml";
    dimensions = { width: Number(match[1]), height: Number(match[2]) };
  } else throw new Error("Only PNG, JPEG, and WebP images are supported");
  integer(dimensions.width, "Image width", 1, 6_144);
  integer(dimensions.height, "Image height", 1, 6_144);
  if (dimensions.width * dimensions.height > 16_777_216) throw new Error("Image pixel count exceeds 16777216");
  if (declaredMediaType !== undefined && mediaType !== declaredMediaType) throw new Error("Image media type does not match its bytes");
  return { bytes, mediaType, ...dimensions };
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function promptLines(prompt: string): string[] {
  const words = prompt.replace(/\s+/gu, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (`${current} ${word}`.trim().length > 44 && current.length > 0) {
      lines.push(current);
      current = word;
    } else current = `${current} ${word}`.trim();
    if (lines.length === 3) break;
  }
  if (current.length > 0 && lines.length < 4) lines.push(current);
  return lines.length === 0 ? ["Untitled image"] : lines;
}

function embeddedSourceSvgElement(source: WorkflowImageBinary, scopePrefix: string, x: string, y: string, width: string, height: string, extraAttributes = ""): string {
  if (source.mediaType !== "image/svg+xml") {
    return `<image href="data:${source.mediaType};base64,${Buffer.from(source.bytes).toString("base64")}" x="${x}" y="${y}" width="${width}" height="${height}"${extraAttributes}/>`;
  }
  const svg = new TextDecoder("utf-8").decode(source.bytes);
  const openEnd = svg.indexOf(">");
  const closeStart = svg.lastIndexOf("</svg>");
  if (openEnd < 0 || closeStart <= openEnd) {
    return `<image href="data:${source.mediaType};base64,${Buffer.from(source.bytes).toString("base64")}" x="${x}" y="${y}" width="${width}" height="${height}"${extraAttributes}/>`;
  }
  const inner = svg.slice(openEnd + 1, closeStart)
    .replaceAll(/\bid="([^"]+)"/gu, `id="${scopePrefix}-$1"`)
    .replaceAll(/\bhref="#([^"]+)"/gu, `href="#${scopePrefix}-$1"`)
    .replaceAll(/\burl\(#([^)]+)\)/gu, `url(#${scopePrefix}-$1)`);
  const viewBoxMatch = /\bviewBox="([^"]+)"/u.exec(svg.slice(0, openEnd + 1));
  const viewBox = viewBoxMatch?.[1] ?? `0 0 ${source.width} ${source.height}`;
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${viewBox}"${extraAttributes}>${inner}</svg>`;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const output = Buffer.alloc(body.length + 8);
  output.writeUInt32BE(data.byteLength, 0);
  body.copy(output, 4);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4);
  return output;
}

function deterministicRasterPng(svgText: string, width: number, height: number): WorkflowImageBinary {
  const outWidth = Math.max(1, Math.min(width, 1024));
  const outHeight = Math.max(1, Math.min(height, 1024));
  const seed = createHash("sha256").update(svgText).digest();
  const c0 = [seed[0] ?? 15, seed[1] ?? 118, seed[2] ?? 110];
  const c1 = [seed[3] ?? 37, seed[4] ?? 99, seed[5] ?? 235];
  const c2 = [seed[6] ?? 124, seed[7] ?? 58, seed[8] ?? 237];
  const stride = outWidth * 4 + 1;
  const raw = Buffer.alloc(stride * outHeight);
  const denom = Math.max(1, outWidth + outHeight - 2);
  for (let y = 0; y < outHeight; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0;
    const isBanner = y >= Math.floor(outHeight * 0.48) && y <= Math.floor(outHeight * 0.72);
    for (let x = 0; x < outWidth; x++) {
      const t = (x + y) / denom;
      const blend = t < 0.5 ? t * 2 : (t - 0.5) * 2;
      const a = t < 0.5 ? c0 : c1;
      const b = t < 0.5 ? c1 : c2;
      let r = Math.round(a[0]! + (b[0]! - a[0]!) * blend);
      let g = Math.round(a[1]! + (b[1]! - a[1]!) * blend);
      let bl = Math.round(a[2]! + (b[2]! - a[2]!) * blend);
      if (isBanner && x >= Math.floor(outWidth * 0.08) && x <= Math.floor(outWidth * 0.88) && (y % 9 < 3)) {
        r = Math.min(255, r + 90);
        g = Math.min(255, g + 90);
        bl = Math.min(255, bl + 90);
      }
      const p = rowOffset + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = bl;
      raw[p + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(outWidth, 0);
  header.writeUInt32BE(outHeight, 4);
  header[8] = 8;
  header[9] = 6;
  const bytes = Uint8Array.from(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", new Uint8Array(0)),
  ]));
  return { bytes, mediaType: "image/png", width: outWidth, height: outHeight };
}

/** Convert a Canvas workflow SVG image into a raster image (PNG/JPEG/WebP) when downstream consumers require raster pixels. */
export function ensureRasterWorkflowImage(source: WorkflowImageBinary): Omit<WorkflowImageBinary, "mediaType"> & { mediaType: "image/png" | "image/jpeg" | "image/webp" } {
  if (source.mediaType !== "image/svg+xml") {
    return { ...source, mediaType: source.mediaType };
  }
  const svg = new TextDecoder("utf-8").decode(source.bytes);
  // If the SVG has no local filters/crops/expands and wraps a single raster data URL of matching dimensions, unwrap it losslessly.
  if (!svg.includes("<filter") && !svg.includes("<pattern")) {
    const match = /href="data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)"/u.exec(svg);
    if (match !== null) {
      try {
        const inner = inspectImageBytes(Buffer.from(match[2]!, "base64"), match[1]);
        if (inner.mediaType !== "image/svg+xml" && inner.width === source.width && inner.height === source.height && !svg.includes("SIMULATED IMAGE")) {
          return { ...inner, mediaType: inner.mediaType };
        }
      } catch {
        // Fall back to deterministic PNG rasterization.
      }
    }
  }
  const png = deterministicRasterPng(svg, source.width, source.height);
  return { ...png, mediaType: "image/png" };
}

function deterministicSvg(prompt: string, width: number, height: number, source?: WorkflowImageBinary): Uint8Array {
  const scope = source === undefined ? "" : `src-${createHash("sha256").update(source.bytes).digest("hex").slice(0, 8)}`;
  const sourceImage = source === undefined
    ? ""
    : embeddedSourceSvgElement(source, scope, "0", "0", "100%", "100%", ' preserveAspectRatio="xMidYMid slice" opacity=".58"');
  const lines = promptLines(prompt).map((line, index) => `<text x="8%" y="${54 + index * 7}%">${escapeXml(line)}</text>`).join("");
  const svg = `<svg data-canvas-image="1" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#0f766e"/><stop offset=".48" stop-color="#2563eb"/><stop offset="1" stop-color="#7c3aed"/></linearGradient><filter id="n"><feTurbulence baseFrequency=".008" numOctaves="3" seed="12"/><feBlend in="SourceGraphic" mode="soft-light"/></filter></defs><rect width="100%" height="100%" rx="${Math.round(Math.min(width, height) * .04)}" fill="url(#g)"/>${sourceImage}<rect width="100%" height="100%" fill="url(#g)" opacity=".36" filter="url(#n)"/><g fill="#fff" font-family="Inter,Arial,sans-serif" font-size="${Math.round(Math.min(width, height) * .052)}" font-weight="650" letter-spacing="-.6">${lines}</g><text x="8%" y="88%" fill="#fff" opacity=".72" font-family="Inter,Arial,sans-serif" font-size="${Math.round(Math.min(width, height) * .018)}">SIMULATED IMAGE · DETERMINISTIC</text></svg>`;
  return new TextEncoder().encode(svg);
}

export const deterministicWorkflowImageProvider: WorkflowImageProvider = {
  id: "deterministic-image-v1",
  modelId: "deterministic-image-v1",
  enabled: true,
  mode: "simulated",
  async generate(input) {
    const { width, height } = imageSizeDimensions(input.size);
    const bytes = deterministicSvg(input.prompt, width, height);
    return { providerId: this.id, modelId: this.modelId, mode: "simulated", ...inspectImageBytes(bytes, "image/svg+xml", true) };
  },
  async edit(input) {
    const { width, height } = imageSizeDimensions(input.size);
    const bytes = deterministicSvg(input.prompt, width, height, input.source);
    return { providerId: this.id, modelId: this.modelId, mode: "simulated", ...inspectImageBytes(bytes, "image/svg+xml", true) };
  },
};

export interface AerialWorkflowImageProviderOptions {
  baseUrl: string;
  apiKeyFile: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  readApiKey?: (path: string) => Promise<string>;
}

function extension(mediaType: WorkflowImageMediaType): string {
  return mediaType === "image/jpeg" ? "jpg" : mediaType.slice("image/".length).replace("+xml", "");
}

function responseImage(value: unknown, format: WorkflowImageFormat, requestId?: string): WorkflowImageBinary & { revisedPrompt?: string; requestId?: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Image provider response must be an object");
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root["data"]) || root["data"].length !== 1) throw new Error("Image provider must return exactly one image");
  const item = root["data"][0];
  if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error("Image provider data is invalid");
  const encoded = (item as Record<string, unknown>)["b64_json"];
  if (typeof encoded !== "string" || encoded.length < 4 || encoded.length > 40_000_000 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
    throw new Error("Image provider returned invalid base64 data");
  }
  const bytes = Buffer.from(encoded, "base64");
  const mediaType = format === "png" ? "image/png" : format === "jpeg" ? "image/jpeg" : "image/webp";
  const inspected = inspectImageBytes(bytes, mediaType);
  const revisedPrompt = (item as Record<string, unknown>)["revised_prompt"];
  return {
    ...inspected,
    ...(typeof revisedPrompt === "string" && revisedPrompt.length <= 8_000 ? { revisedPrompt } : {}),
    ...(requestId === undefined || requestId.length > 240 ? {} : { requestId }),
  };
}

async function providerError(response: Response): Promise<Error> {
  const text = (await response.text()).slice(0, 4_000);
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    const code = typeof parsed.error?.code === "string" ? parsed.error.code : `http_${response.status}`;
    const message = typeof parsed.error?.message === "string" ? parsed.error.message.slice(0, 1_000) : "Image provider request failed";
    return new Error(`${code}: ${message}`);
  } catch {
    return new Error(`Image provider failed with HTTP ${response.status}`);
  }
}

export class AerialWorkflowImageProvider implements WorkflowImageProvider {
  readonly id = "aerial-image-api";
  readonly enabled = true;
  readonly mode = "live" as const;
  readonly modelId: string;
  readonly #baseUrl: string;
  readonly #apiKeyFile: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #readApiKey: (path: string) => Promise<string>;

  constructor(options: AerialWorkflowImageProviderOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/u, "");
    this.#apiKeyFile = options.apiKeyFile;
    this.modelId = options.model;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#readApiKey = options.readApiKey ?? ((path) => readFile(path, "utf8"));
  }

  async #key(): Promise<string> {
    const key = (await this.#readApiKey(this.#apiKeyFile)).trim();
    if (key.length === 0) throw new Error("Aerial API key file is empty");
    return key;
  }

  async generate(input: WorkflowImageProviderInput): Promise<WorkflowImageProviderResult> {
    const response = await this.#fetch(`${this.#baseUrl}/images/generations`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.#key()}`, "content-type": "application/json" },
      body: JSON.stringify({ model: this.modelId, prompt: input.prompt, n: 1, size: input.size, quality: input.quality, output_format: input.format }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(this.#timeoutMs)]),
    });
    if (!response.ok) throw await providerError(response);
    return {
      providerId: this.id,
      modelId: this.modelId,
      mode: "live",
      ...responseImage(await response.json(), input.format, response.headers.get("x-request-id") ?? undefined),
    };
  }

  async edit(input: WorkflowImageProviderInput & { source: WorkflowImageBinary }): Promise<WorkflowImageProviderResult> {
    const rasterSource = ensureRasterWorkflowImage(input.source);
    const rasterMask = input.mask === undefined ? undefined : ensureRasterWorkflowImage(input.mask);
    const form = new FormData();
    form.set("model", this.modelId);
    form.set("prompt", input.prompt);
    form.set("n", "1");
    form.set("size", input.size);
    form.set("quality", input.quality);
    form.set("output_format", input.format);
    form.append("image", new Blob([Uint8Array.from(rasterSource.bytes)], { type: rasterSource.mediaType }), `source.${extension(rasterSource.mediaType)}`);
    if (rasterMask !== undefined) {
      form.append("mask", new Blob([Uint8Array.from(rasterMask.bytes)], { type: rasterMask.mediaType }), `mask.${extension(rasterMask.mediaType)}`);
    }
    const response = await this.#fetch(`${this.#baseUrl}/images/edits`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.#key()}` },
      body: form,
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(this.#timeoutMs)]),
    });
    if (!response.ok) throw await providerError(response);
    return {
      providerId: this.id,
      modelId: this.modelId,
      mode: "live",
      ...responseImage(await response.json(), input.format, response.headers.get("x-request-id") ?? undefined),
    };
  }
}

function filterDefinition(config: ImageWorkflowBlock["config"]): { definition: string; attribute: string } {
  const filters: string[] = [];
  if (config.adjustments.brightness !== 0) {
    filters.push(`<feComponentTransfer><feFuncR type="linear" slope="${1 + config.adjustments.brightness}"/><feFuncG type="linear" slope="${1 + config.adjustments.brightness}"/><feFuncB type="linear" slope="${1 + config.adjustments.brightness}"/></feComponentTransfer>`);
  }
  if (config.adjustments.contrast !== 0) {
    const slope = 1 + config.adjustments.contrast;
    const intercept = .5 - .5 * slope;
    filters.push(`<feComponentTransfer><feFuncR type="linear" slope="${slope}" intercept="${intercept}"/><feFuncG type="linear" slope="${slope}" intercept="${intercept}"/><feFuncB type="linear" slope="${slope}" intercept="${intercept}"/></feComponentTransfer>`);
  }
  if (config.adjustments.saturation !== 0) filters.push(`<feColorMatrix type="saturate" values="${Math.max(0, 1 + config.adjustments.saturation)}"/>`);
  if (config.adjustments.blur > 0) filters.push(`<feGaussianBlur stdDeviation="${config.adjustments.blur}"/>`);
  return filters.length === 0 ? { definition: "", attribute: "" } : { definition: `<filter id="edit">${filters.join("")}</filter>`, attribute: ' filter="url(#edit)"' };
}

export function materializeLocalImageRecipe(
  source: WorkflowImageBinary,
  config: ImageWorkflowBlock["config"],
): { image: WorkflowImageBinary; steps: ImageRecipeStep[] } {
  const steps: ImageRecipeStep[] = [];
  const crop = config.crop.enabled ? config.crop : { enabled: false, x: 0, y: 0, width: source.width, height: source.height };
  if (config.crop.enabled) {
    if (crop.x + crop.width > source.width || crop.y + crop.height > source.height) throw new Error("Image crop exceeds source bounds");
    steps.push({ type: "crop", x: crop.x, y: crop.y, width: crop.width, height: crop.height });
  }
  for (const [name, amount] of Object.entries(config.adjustments) as Array<[keyof typeof config.adjustments, number]>) {
    if (amount !== 0) steps.push({ type: "filter", name, amount });
  }
  const expand = config.expand;
  if (expand.enabled) {
    steps.push({
      type: "expand",
      top: expand.top,
      right: expand.right,
      bottom: expand.bottom,
      left: expand.left,
      fillMode: expand.fillMode,
      ...(expand.fillMode === "generate" ? { prompt: expand.prompt } : {}),
    });
  }
  const localSteps = steps.filter((step) => step.type === "crop" || step.type === "filter" || (step.type === "expand" && step.fillMode !== "generate"));
  if (localSteps.length === 0) return { image: source, steps };
  const localExpansion = expand.enabled && expand.fillMode !== "generate";
  const width = crop.width + (localExpansion ? expand.left + expand.right : 0);
  const height = crop.height + (localExpansion ? expand.top + expand.bottom : 0);
  integer(width, "Edited image width", 1, 6_144);
  integer(height, "Edited image height", 1, 6_144);
  const scope = `src-${createHash("sha256").update(source.bytes).digest("hex").slice(0, 8)}`;
  const filters = filterDefinition(config);
  const left = localExpansion ? expand.left : 0, top = localExpansion ? expand.top : 0;
  // Crop before filtering or expanding. Enlarging only the outer viewport can
  // expose discarded source pixels, even when the requested fill is transparent.
  const embedded = embeddedSourceSvgElement(source, scope, "0", "0", String(source.width), String(source.height), source.mediaType === "image/svg+xml" ? "" : ' image-rendering="pixelated"');
  const cropped = `<svg id="cropped" width="${crop.width}" height="${crop.height}" viewBox="${crop.x} ${crop.y} ${crop.width} ${crop.height}" overflow="hidden">${embedded}</svg>`;
  const edgeExpansion = localExpansion && expand.fillMode === "edge";
  // Extend from boundary pixel centers. The center's pattern must not sample
  // its opposite edge through texture wrapping at a fractional display scale.
  const paintX = (x: number) => !edgeExpansion ? x : expand.left > 0 && x === left ? x + .5 : expand.right > 0 && x === left + crop.width ? x - .5 : x;
  const paintY = (y: number) => !edgeExpansion ? y : expand.top > 0 && y === top ? y + .5 : expand.bottom > 0 && y === top + crop.height ? y - .5 : y;
  let tileId = 0;
  const tile = (x: number, y: number, w: number, h: number, sx: number, sy: number, sw: number, sh: number) => {
    if (w === 0 || h === 0) return "";
    // Paint each entire strip once. Crisp adjacent rectangles avoid fractional
    // viewport seams without overlap, which would darken translucent pixels.
    const id = `tile-${tileId++}`;
    return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${sx} ${sy} ${sw} ${sh}" preserveAspectRatio="none"><use href="#edited" image-rendering="pixelated"/></pattern><rect x="${paintX(x)}" y="${paintY(y)}" width="${paintX(x + w) - paintX(x)}" height="${paintY(y + h) - paintY(y)}" fill="url(#${id})" shape-rendering="crispEdges"/>`;
  };
  let content = tile(left, top, crop.width, crop.height, 0, 0, crop.width, crop.height);
  if (edgeExpansion) {
    // Repeat only the edited boundary pixels; corners use the boundary's 1×1
    // pixel. The source bytes are embedded once, including for prior SVG edits.
    const columns = [[0, left, 0, 1], [left, crop.width, 0, crop.width], [left + crop.width, expand.right, crop.width - 1, 1]] as const;
    const rows = [[0, top, 0, 1], [top, crop.height, 0, crop.height], [top + crop.height, expand.bottom, crop.height - 1, 1]] as const;
    content = rows.flatMap(([y, h, sy, sh]) => columns.map(([x, w, sx, sw]) => tile(x, y, w, h, sx, sy, sw, sh))).join("");
  }
  const svg = `<svg data-canvas-image="1" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><defs>${filters.definition}${cropped}<g id="edited"${filters.attribute}><use href="#cropped"/></g></defs>${content}</svg>`;
  const bytes = new TextEncoder().encode(svg);
  if (bytes.length > 30_000_000) throw new Error("Materialized image recipe exceeds the output byte limit");
  return { image: inspectImageBytes(bytes, "image/svg+xml", true), steps };
}
