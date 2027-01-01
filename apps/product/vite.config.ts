import { GENERATION_REQUEST_BODY_LIMIT } from "./src/generation-request-limits";
import { version as canvasVersion } from "../../package.json";

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, posix, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress as brotliCompressCallback, constants as zlibConstants, gzip as gzipCallback } from "node:zlib";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tsImport } from "tsx/esm/api";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

export async function readDevelopmentJson(request: AsyncIterable<Uint8Array | string>, maximumBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += value.length;
    if (length > maximumBytes) throw new Error("Development prototype request is too large.");
    chunks.push(value);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Development prototype request must be an object.");
  }
  return parsed as Record<string, unknown>;
}

export function prototypeIntent(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("Prototype intent must be a non-empty string.");
  }
  return value;
}

function llmPrototypeDevelopmentApi(): Plugin {
  return {
    name: "canvas-llm-prototype-development-api",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        if (pathname !== "/api/dev/prototype-generation" && pathname !== "/api/dev/model-connection/test") return next();
        response.setHeader("content-type", "application/json; charset=utf-8");
        if (request.method !== "POST") {
          response.statusCode = 405;
          response.end(JSON.stringify({ error: { message: "Method not allowed." } }));
          return;
        }
        try {
          const [artifactModule, runtimeModule, editModule, imageModule] = await Promise.all([
            tsImport("@societas/prototype-artifacts", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime/development-generation", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime/artifact-edit-input", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime/generation-images", { parentURL: import.meta.url }),
          ]) as [
            typeof import("@societas/prototype-artifacts"),
            typeof import("@societas/product-runtime/development-generation"),
            typeof import("@societas/product-runtime/artifact-edit-input"),
            typeof import("@societas/product-runtime/generation-images"),
          ];
          const body = await readDevelopmentJson(request, pathname === "/api/dev/prototype-generation" ? GENERATION_REQUEST_BODY_LIMIT : 8.5 * 1_024 * 1_024);
          const connection = runtimeModule.normalizeModelConnectionDraft(body["connection"], {
            requireModel: pathname === "/api/dev/prototype-generation",
            allowLoopbackHttp: true,
          });
          if (pathname === "/api/dev/model-connection/test") {
            const result = await runtimeModule.probeModelConnection(connection);
            response.statusCode = 200;
            response.end(JSON.stringify({ ok: true, models: result.models, message: result.message }));
            return;
          }
          const intent = prototypeIntent(body["intent"]);
          const prototypeId = body["prototypeId"];
          const artifactKind = body["artifactKind"];
          if (typeof prototypeId !== "string" || prototypeId.trim().length === 0) {
            throw new Error("Prototype id must be non-empty.");
          }
          if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && artifactKind !== "scene" && artifactKind !== "poster" && !artifactModule.isDiagramType(artifactKind)) {
            throw new Error("Requested prototype kind is unsupported.");
          }
          const purpose = artifactModule.parseHtmlAppPurpose(body["purpose"]);
          const artifactEdit = body["artifactEdit"] === undefined ? undefined : editModule.parseArtifactEditInput(body["artifactEdit"], prototypeId.trim(), artifactKind);
          const runnerUrl = process.env["BROWSER_RUNNER_URL"], runnerTokenFile = process.env["BROWSER_RUNNER_TOKEN_FILE"];
          const htmlAppInspector = runnerUrl === undefined || runnerTokenFile === undefined ? undefined : new runtimeModule.HttpHtmlAppInspector({ baseUrl: runnerUrl, tokenFile: runnerTokenFile, timeoutMs: Number(process.env["BROWSER_RUNNER_TIMEOUT_MS"] ?? "60000") });
          const provider = new runtimeModule.OpenAiPrototypeGenerationProvider({
            baseUrl: connection.baseUrl,
            ...(connection.apiKey === undefined ? {} : { apiKey: connection.apiKey }),
            model: connection.model,
            timeoutMs: connection.timeoutMs,
            protocol: connection.protocol,
            providerId: "user-local-model",
            ...(htmlAppInspector === undefined ? {} : { htmlAppInspector }),
          });
          const result = await runtimeModule.generateRequestedArtifact(provider, {
            kind: artifactKind,
            prototypeId: prototypeId.trim(),
            intent: intent.trim(),
            ...(purpose === undefined ? {} : { purpose }),
            ...(body["referenceImages"] === undefined ? {} : { referenceImages: imageModule.parsePrototypeGenerationImages(body["referenceImages"]) }),
            now: new Date().toISOString(),
            ...(artifactEdit === undefined ? {} : { artifactEdit }),
          });
          response.statusCode = 200;
          response.end(JSON.stringify(result));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: { ...(error instanceof Error && "code" in error ? { code: error.code } : {}), message: error instanceof Error ? error.message : "Prototype generation failed." } }));
        }
      });
    },
  };
}

const PRECOMPRESS_EXTENSIONS = new Set([".js", ".css", ".html", ".svg", ".json", ".wasm"]);
const PRECOMPRESS_MIN_BYTES = 1024;
const PRECOMPRESS_SKIP_MODES = new Set(["desktop", "renderer-acceptance"]);
const PRECOMPRESS_CONCURRENCY = 8;
const brotliCompressAsync = promisify(brotliCompressCallback);
const gzipAsync = promisify(gzipCallback);

/**
 * Eliminates the dead 809.7 kB duplicate `woff2-codec/wasm/codec.wasm` asset emitted
 * because Vite's asset-URL plugin transforms `new URL("../wasm/codec.wasm", import.meta.url)`
 * before Rollup tree-shakes unused `wasmUrl` / `createWoff2Codec`.
 * Poster text layout exclusively calls `createWoff2CodecFromSource(verifiedModule, ...)`
 * using `@societas/poster-core/assets/text-runtime/codec.wasm?url`.
 */
function deduplicateWoff2CodecWasm(): Plugin {
  return {
    name: "canvas-dedupe-woff2-codec-wasm",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]woff2-codec[\\/]dist[\\/]index\.js(?:\?|$)/.test(id)) return null;
      const target = 'const wasmUrl = new URL("../wasm/codec.wasm", import.meta.url);';
      if (!code.includes(target)) return null;
      return {
        code: code.replace(target, "const wasmUrl = undefined;"),
        map: null,
      };
    },
  };
}

/**
 * Precompress static client assets into `.br` (Brotli quality 11) and `.gz` (gzip level 9)
 * sidecars using Node's built-in `node:zlib` so `@fastify/static` serves them at zero CPU cost.
 * Skipped for desktop (Electron reads local files directly) and renderer-acceptance benchmark builds.
 */
function precompressClientAssets(mode: string): Plugin {
  let rootDir = process.cwd();
  let outDir = "dist/client";
  let shouldWrite = true;
  const enabled = !PRECOMPRESS_SKIP_MODES.has(mode);
  return {
    name: "canvas-precompress-assets",
    apply: "build",
    configResolved(config) {
      rootDir = config.root;
      outDir = config.build.outDir;
      shouldWrite = config.build.write !== false;
    },
    async closeBundle() {
      if (!enabled || !shouldWrite) return;
      const targetRoot = resolve(rootDir, outDir);
      const files: Array<{ fullPath: string; ext: string }> = [];
      const collect = async (directory: string) => {
        let entries;
        try {
          entries = await readdir(directory, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const fullPath = join(directory, entry.name);
          if (entry.isDirectory()) {
            await collect(fullPath);
            continue;
          }
          if (!entry.isFile()) continue;
          const ext = extname(entry.name).toLowerCase();
          if (!PRECOMPRESS_EXTENSIONS.has(ext)) continue;
          const { size } = await stat(fullPath);
          if (size < PRECOMPRESS_MIN_BYTES) continue;
          files.push({ fullPath, ext });
        }
      };
      await collect(targetRoot);
      let cursor = 0;
      const workerCount = Math.min(PRECOMPRESS_CONCURRENCY, files.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (cursor < files.length) {
          const current = files[cursor++];
          if (current === undefined) break;
          const source = await readFile(current.fullPath);
          const [brotli, gzipped] = await Promise.all([
            brotliCompressAsync(source, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
                [zlibConstants.BROTLI_PARAM_MODE]: current.ext === ".wasm"
                  ? zlibConstants.BROTLI_MODE_GENERIC
                  : zlibConstants.BROTLI_MODE_TEXT,
                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: source.byteLength,
              },
            }),
            gzipAsync(source, { level: 9 }),
          ]);
          const writes: Array<Promise<void>> = [];
          if (brotli.byteLength < source.byteLength) {
            writes.push(writeFile(`${current.fullPath}.br`, brotli));
          }
          if (gzipped.byteLength < source.byteLength) {
            writes.push(writeFile(`${current.fullPath}.gz`, gzipped));
          }
          if (writes.length > 0) await Promise.all(writes);
        }
      }));
    },
  };
}

// A browser can keep a failed import in its module map until navigation.
// Only recoverableLazy retries may request a fresh URL. Keep the original
// import literal (for Vite's CSS preloading) and Rollup's export projection.
function retryLazyChunks(): Plugin {
  const lazyTargets = new Map<string, Set<string>>();
  const helper = `
function __canvasRetry(error, file) {
  const href = new URL(file, import.meta.url).href;
  const failed = Array.from(document.head.querySelectorAll("link[rel=modulepreload][data-canvas-retry]")).find(link => link.href === href);
  const attempt = Number(failed?.dataset.canvasRetry);
  if (!attempt) throw error;
  return import(file + "?canvas-retry=" + attempt);
}
`;
  return {
    name: "canvas-retry-lazy-chunks",
    apply: "build",
    async resolveDynamicImport(source, importer) {
      if (typeof source !== "string") return;
      const code = this.getModuleInfo(importer)?.code;
      if (!code?.includes("recoverableLazy")) return;
      const loaders = code.matchAll(/\brecoverableLazy\s*\([^;]*?\bimport\s*\(\s*["']([^"']+)["']/gu);
      if (![...loaders].some(match => match[1] === source)) return;
      const resolved = await this.resolve(source, importer);
      if (!resolved || resolved.external) return;
      const ids = lazyTargets.get(importer) ?? new Set<string>();
      ids.add(resolved.id);
      lazyTargets.set(importer, ids);
      return resolved;
    },
    renderDynamicImport({ chunk, targetChunk, format, moduleId, targetModuleId }) {
      if (format !== "es" || !targetChunk || !targetModuleId || !lazyTargets.get(moduleId)?.has(targetModuleId)) return;
      // Use only the emitted, hashed path. Never import a URL from an error message.
      const file = "./" + posix.relative(posix.dirname(chunk.fileName), targetChunk.fileName);
      return { left: "import(", right: ").catch(error => __canvasRetry(error, " + JSON.stringify(file) + "))" };
    },
    renderChunk(code) {
      if (code.includes("__canvasRetry(")) return { code: helper + code, map: null };
    },
  };
}

function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replaceAll("\\", "/");
  if (!normalized.includes("/node_modules/")) {
    if (normalized.endsWith("/src/client/legacy-mobile-konsta-bundle.ts")) return "konsta-vendor";
    if (normalized.includes("/packages/blob-store-contracts/")) return "blob-contracts";
    if (normalized.includes("/packages/poster-core/")) return "poster-core";
    if (normalized.includes("/packages/scene-core/")) return "scene-core";
    if (/\/packages\/prototype-artifacts\/src\/(?:light|light-validation|device-frames|diagram-types|diagram-svg|ui-presentation|ui-quality)\.ts$/.test(normalized)) {
      return "prototype-light";
    }
    if (/\/packages\/prototype-artifacts\/src\/(?:validation|html-sources|html-renderer|html-content-edit|html-script-references|html-live-content-bridge|html-runtime-assets|html-demo|generator|ui-reference-prototypes)\.ts$/.test(normalized)) {
      return "prototype-html-engine";
    }
    return undefined;
  }
  if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(normalized)) return "react-vendor";
  if (/\/node_modules\/(?:@xyflow\/|d3-|internmap|robust-predicates)/.test(normalized)) return "xyflow-vendor";
  if (/\/node_modules\/lucide-react\//.test(normalized)) return "lucide-vendor";
  if (/\/node_modules\/(?:three|@types\/three)\//.test(normalized)) return "three-vendor";
  if (/\/node_modules\/konva\//.test(normalized)) return "konva-vendor";
  if (/\/node_modules\/konsta\//.test(normalized)) return "konsta-vendor";
  if (/\/node_modules\/@radix-ui\//.test(normalized)) return "radix-vendor";
  if (/\/node_modules\/(?:acorn|parse5|postcss|postcss-value-parser|nanoid|source-map-js|picocolors)\//.test(normalized)) return "html-parsers";
  if (/\/node_modules\/(?:@jscad\/|earcut|gl-matrix|cborg)\//.test(normalized)) return "scene-core-vendor";
  if (/\/node_modules\/(?:@unidocs\/|woff2-codec|web-font-codecs-core|bidi-js|linebreak|unicode-segmenter|@noble\/hashes|fflate)\//.test(normalized)) return "poster-core-vendor";
  return undefined;
}

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [
    retryLazyChunks(),
    deduplicateWoff2CodecWasm(),
    react(),
    tailwindcss(),
    llmPrototypeDevelopmentApi(),
    {
      name: "canvas-product-version",
      transformIndexHtml: () => [{ tag: "meta", attrs: { name: "canvas-version", content: canvasVersion }, injectTo: "head" }],
    },
    precompressClientAssets(mode),
  ],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
  },
  test: {
    environment: "node",
    globalSetup: ["./src/test/browser-vite-global-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // Browser suites each start Vite and Chromium; bound workers to avoid competing cold builds.
    maxWorkers: 2,
  },
}));
