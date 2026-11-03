import { GENERATION_REQUEST_BODY_LIMIT } from "./src/generation-request-limits";
import { version as canvasVersion } from "../../package.json";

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

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [react(), tailwindcss(), llmPrototypeDevelopmentApi(), {
    name: "canvas-product-version",
    transformIndexHtml: () => [{ tag: "meta", attrs: { name: "canvas-version", content: canvasVersion }, injectTo: "head" }],
  }],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    // Browser suites each start Vite and Chromium; bound workers to avoid competing cold builds.
    maxWorkers: 2,
  },
}));
