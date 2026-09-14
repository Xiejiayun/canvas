import type { IncomingMessage } from "node:http";
import type { ArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";

import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tsImport } from "tsx/esm/api";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += value.length;
    if (length > 16 * 1_024 * 1_024) throw new Error("Development prototype request is too large.");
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
          const [artifactModule, runtimeModule, editModule] = await Promise.all([
            tsImport("@societas/prototype-artifacts", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime/artifact-edit-input", { parentURL: import.meta.url }),
          ]) as [
            { isDiagramType(value: unknown): value is string },
            {
              normalizeModelConnectionDraft(value: unknown, options: { requireModel: boolean; allowLoopbackHttp: boolean }): { protocol: "openai-responses" | "openai-chat-completions"; baseUrl: string; model: string; timeoutMs: number; apiKey?: string };
              probeModelConnection(connection: { protocol: "openai-responses" | "openai-chat-completions"; baseUrl: string; model: string; timeoutMs: number; apiKey?: string }): Promise<{ models: string[]; model: string; message: string }>;
              OpenAiPrototypeGenerationProvider: new (options: { baseUrl: string; apiKey?: string; model: string; timeoutMs: number; protocol: "openai-responses" | "openai-chat-completions"; providerId: string }) => { generate(input: { kind: string; prototypeId: string; intent: string; now: string; artifactEdit?: ArtifactEditInput }): Promise<{ document: unknown; providerId: string }> };
            },
            { parseArtifactEditInput(value: unknown, prototypeId: string, kind: string): ArtifactEditInput },
          ];
          const body = await readJson(request);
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
          if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && !artifactModule.isDiagramType(artifactKind)) {
            throw new Error("Requested prototype kind is unsupported.");
          }
          const provider = new runtimeModule.OpenAiPrototypeGenerationProvider({
            baseUrl: connection.baseUrl,
            ...(connection.apiKey === undefined ? {} : { apiKey: connection.apiKey }),
            model: connection.model,
            timeoutMs: connection.timeoutMs,
            protocol: connection.protocol,
            providerId: "user-local-model",
          });
          const result = await provider.generate({
            kind: artifactKind,
            prototypeId: prototypeId.trim(),
            intent: intent.trim(),
            now: new Date().toISOString(),
            ...(body["artifactEdit"] === undefined ? {} : { artifactEdit: editModule.parseArtifactEditInput(body["artifactEdit"], prototypeId.trim(), artifactKind) }),
          });
          response.statusCode = 200;
          response.end(JSON.stringify({ document: result.document, providerId: result.providerId }));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : "Prototype generation failed." } }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [react(), tailwindcss(), llmPrototypeDevelopmentApi()],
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
  },
}));
