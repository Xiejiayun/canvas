import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";

import { parseDiagramRenderRequest, type DiagramRenderRequest, type DiagramRenderResponse } from "@societas/browser-protocol";

export const DIAGRAM_RENDERER_VERSION = "canvas-librsvg-renderer@1";

export interface DiagramRenderer {
  render(input: DiagramRenderRequest, signal?: AbortSignal): Promise<DiagramRenderResponse>;
  close(): Promise<void>;
}

export interface LibrsvgDiagramRendererOptions {
  maximumConcurrentRenders?: number;
  maximumQueuedRenders?: number;
  spawnProcess?: typeof spawn;
}

const TAGS = new Set(["svg", "defs", "marker", "rect", "ellipse", "polygon", "line", "g", "circle", "path", "text", "tspan", "title"]);
const NUMBERS = new Set(["x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "refX", "refY", "markerWidth", "markerHeight", "stroke-width", "font-size", "font-weight", "dy"]);
const TEXT = new Set(["data-node-id", "aria-label"]);
const LITERALS: Record<string, readonly string[]> = {
  xmlns: ["http://www.w3.org/2000/svg"], role: ["img"], id: ["arrow"],
  "text-anchor": ["start", "middle"], "paint-order": ["stroke"], "stroke-linejoin": ["round"],
  orient: ["auto-start-reverse"], "marker-end": ["url(#arrow)"],
};

function validXmlText(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  return !/[<>]/u.test(value) && !/&(?!(?:amp|lt|gt|quot|apos);)/u.test(value);
}

function boundedNumbers(value: string, count?: number): boolean {
  if (!/^[\d.eE+,\s-]+$/u.test(value)) return false;
  const values = value.trim().split(/[\s,]+/u).map(Number);
  return (count === undefined || values.length === count)
    && values.every((number) => Number.isFinite(number) && Math.abs(number) <= 10_000_000);
}

/** Accept only the passive vector subset emitted by renderDiagramSvg, never arbitrary SVG. */
export function validateDiagramSvg(svg: string): { width: number; height: number } {
  const stack: string[] = [];
  let cursor = 0;
  let elements = 0;
  let rootClosed = false;
  let dimensions: { width: number; height: number } | undefined;
  const tokens = /<[^<>]*>/gu;
  for (const match of svg.matchAll(tokens)) {
    const preceding = svg.slice(cursor, match.index);
    if (!validXmlText(preceding) || (stack.length === 0 && preceding.trim() !== "")) throw new Error("Diagram SVG contained invalid text.");
    cursor = match.index + match[0].length;
    const closing = /^<\/([a-z]+)>$/u.exec(match[0]);
    if (closing !== null) {
      if (stack.pop() !== closing[1]) throw new Error("Diagram SVG tags were not balanced.");
      if (stack.length === 0) rootClosed = true;
      continue;
    }
    const opening = /^<([a-z]+)([\s\S]*?)(\/?)>$/u.exec(match[0]);
    if (opening === null || !TAGS.has(opening[1]!) || rootClosed) throw new Error("Diagram SVG contained an unsupported element.");
    const tag = opening[1]!;
    if ((stack.length === 0) !== (tag === "svg") || ++elements > 20_000 || stack.length >= 32) throw new Error("Diagram SVG structure exceeded the supported bounds.");
    const attributes = opening[2]!;
    const attribute = /\s+([A-Za-z][A-Za-z0-9-]*)="([^"<>]*)"/uy;
    const seen = new Map<string, string>();
    let offset = 0;
    while (offset < attributes.length && attributes.slice(offset).trim() !== "") {
      attribute.lastIndex = offset;
      const item = attribute.exec(attributes);
      if (item === null) throw new Error("Diagram SVG contained invalid attributes.");
      offset = attribute.lastIndex;
      const name = item[1]!;
      const value = item[2]!;
      if (seen.has(name) || !validXmlText(value)) throw new Error("Diagram SVG contained invalid attributes.");
      seen.set(name, value);
      const valid = name === "font-size" ? boundedNumbers(value, 1) && Number(value) > 0 && Number(value) <= 512
        : name === "font-weight" ? boundedNumbers(value, 1) && Number(value) >= 1 && Number(value) <= 1_000
          : NUMBERS.has(name) ? boundedNumbers(value, 1)
        : TEXT.has(name) ? value.length <= 4_096
          : name === "fill" || name === "stroke" ? /^(?:none|white|#[a-fA-F0-9]{3,8})$/u.test(value)
            : name === "viewBox" ? boundedNumbers(value, 4)
              : name === "points" || name === "stroke-dasharray" ? boundedNumbers(value)
                : name === "d" ? value.length <= 20_000 && /^[MmZzLlHhVvCcSsQqTtAa\d.eE+,\s-]+$/u.test(value)
                  : name === "font-family" ? value.length <= 256 && /^[A-Za-z0-9 ,_-]+$/u.test(value)
                    : LITERALS[name]?.includes(value) === true;
      if (!valid) throw new Error(`Diagram SVG attribute ${name} was not supported.`);
    }
    if (tag === "svg" && !seen.has("xmlns")) throw new Error("Diagram SVG namespace was missing.");
    if (tag === "svg") {
      const width = Number(seen.get("width"));
      const height = Number(seen.get("height"));
      const viewBox = seen.get("viewBox")?.trim().split(/[\s,]+/u).map(Number);
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
        || viewBox?.length !== 4 || viewBox[2] !== width || viewBox[3] !== height) throw new Error("Diagram SVG dimensions did not match its viewBox.");
      dimensions = { width, height };
    }
    if (opening[3] !== "/") stack.push(tag);
    else if (tag === "svg") rootClosed = true;
  }
  if (!rootClosed || stack.length !== 0 || !validXmlText(svg.slice(cursor)) || svg.slice(cursor).trim() !== "") throw new Error("Diagram SVG was not a complete vector document.");
  if (dimensions === undefined) throw new Error("Diagram SVG dimensions were missing.");
  return dimensions;
}

function sha256(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export class LibrsvgDiagramRenderer implements DiagramRenderer {
  readonly #children = new Set<ChildProcessWithoutNullStreams>();
  readonly #waiters: Array<() => void> = [];
  readonly #maximumConcurrentRenders: number;
  readonly #maximumQueuedRenders: number;
  readonly #spawn: typeof spawn;
  #active = 0;
  #closed = false;

  constructor(options: LibrsvgDiagramRendererOptions = {}) {
    this.#maximumConcurrentRenders = options.maximumConcurrentRenders ?? 2;
    this.#maximumQueuedRenders = options.maximumQueuedRenders ?? 32;
    this.#spawn = options.spawnProcess ?? spawn;
    if (!Number.isSafeInteger(this.#maximumConcurrentRenders) || this.#maximumConcurrentRenders < 1) {
      throw new Error("maximumConcurrentRenders must be a positive safe integer.");
    }
  }

  async #acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.#closed) throw new Error("Diagram renderer is closed.");
    while (this.#active >= this.#maximumConcurrentRenders) {
      if (this.#waiters.length >= this.#maximumQueuedRenders) throw new Error("Diagram renderer queue is full.");
      signal?.throwIfAborted();
      let wake!: () => void;
      const aborted = () => wake();
      try {
        await new Promise<void>(resolve => {
          wake = resolve;
          this.#waiters.push(wake);
          signal?.addEventListener("abort", aborted, { once: true });
        });
      } finally {
        signal?.removeEventListener("abort", aborted);
        const index = this.#waiters.indexOf(wake);
        if (index >= 0) this.#waiters.splice(index, 1);
      }
      signal?.throwIfAborted();
      if (this.#closed) throw new Error("Diagram renderer is closed.");
    }
    if (this.#closed) throw new Error("Diagram renderer is closed.");
    signal?.throwIfAborted();
    this.#active += 1;
    return () => {
      this.#active -= 1;
      this.#waiters.shift()?.();
    };
  }

  async render(raw: DiagramRenderRequest, signal?: AbortSignal): Promise<DiagramRenderResponse> {
    const input = parseDiagramRenderRequest(raw);
    if (this.#closed) throw new Error("Diagram renderer is closed.");
    signal?.throwIfAborted();
    const svg = Buffer.from(input.svgBase64, "base64");
    if (svg.length !== input.svgBytes || svg.toString("base64") !== input.svgBase64 || sha256(svg) !== input.svgSha256) throw new Error("Diagram SVG bytes or digest were invalid.");
    const dimensions = validateDiagramSvg(new TextDecoder("utf-8", { fatal: true }).decode(svg));
    if (input.widthPx > dimensions.width || input.heightPx > dimensions.height) throw new Error("Diagram PNG must not exceed the source SVG dimensions.");
    const release = await this.#acquire(signal);
    try {
      signal?.throwIfAborted();
      const bytes = await new Promise<Buffer>((resolve, reject) => {
        const child = this.#spawn("rsvg-convert", ["--format=png", `--width=${input.widthPx}`, `--height=${input.heightPx}`], { env: {}, stdio: "pipe", windowsHide: true });
        this.#children.add(child);
        const chunks: Buffer[] = [];
        let total = 0;
        let failure: Error | undefined;
        const stop = (error: Error) => { failure ??= error; child.kill("SIGKILL"); };
        const onAbort = () => stop(signal?.reason instanceof Error ? signal.reason : new Error("Diagram rendering was cancelled."));
        signal?.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => stop(new Error("Diagram rendering timed out.")), 15_000);
        child.stdout.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > input.maxOutputBytes) stop(new Error("Diagram PNG exceeded maxOutputBytes."));
          else chunks.push(chunk);
        });
        child.stderr.on("data", () => undefined);
        child.stdin.on("error", (error: Error) => stop(error));
        child.on("error", (error) => { failure ??= error; });
        child.on("close", (code) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          this.#children.delete(child);
          if (failure !== undefined) reject(failure);
          else if (code !== 0) reject(new Error("Native Diagram rendering failed."));
          else resolve(Buffer.concat(chunks, total));
        });
        if (signal?.aborted) onAbort();
        else child.stdin.end(svg);
      });
      if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        || bytes.readUInt32BE(16) !== input.widthPx || bytes.readUInt32BE(20) !== input.heightPx) throw new Error("Diagram renderer returned invalid PNG dimensions or signature.");
      return { schemaVersion: 1, renderId: input.renderId, mediaType: "image/png", base64: bytes.toString("base64"), bytes: bytes.length,
        sha256: sha256(bytes), svgSha256: input.svgSha256, widthPx: input.widthPx, heightPx: input.heightPx, rendererVersion: DIAGRAM_RENDERER_VERSION };
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) waiter();
    await Promise.all([...this.#children].map((child) => new Promise<void>((resolve) => { child.once("close", () => resolve()); child.kill("SIGKILL"); })));
  }
}
