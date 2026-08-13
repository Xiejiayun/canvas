import type { IncomingMessage } from "node:http";
import { join } from "node:path";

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
    if (length > 1_000_000) throw new Error("Development Diagram request is too large.");
    chunks.push(value);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Development Diagram request must be an object.");
  }
  return parsed as Record<string, unknown>;
}

function llmDiagramDevelopmentApi(): Plugin {
  return {
    name: "canvas-llm-diagram-development-api",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
        if (pathname !== "/api/dev/diagram-generation") return next();
        response.setHeader("content-type", "application/json; charset=utf-8");
        if (request.method !== "POST") {
          response.statusCode = 405;
          response.end(JSON.stringify({ error: { message: "Method not allowed." } }));
          return;
        }
        try {
          const [artifactModule, runtimeModule] = await Promise.all([
            tsImport("@societas/prototype-artifacts", { parentURL: import.meta.url }),
            tsImport("@societas/product-runtime", { parentURL: import.meta.url }),
          ]) as [
            { isDiagramType(value: unknown): value is string },
            { AerialPrototypeGenerationProvider: new (options: { baseUrl: string; apiKeyFile: string; model: string; timeoutMs: number }) => { generate(input: { kind: string; prototypeId: string; intent: string; now: string }): Promise<{ document: unknown; providerId: string }> } },
          ];
          const body = await readJson(request);
          const intent = body["intent"];
          const prototypeId = body["prototypeId"];
          const requestedType = body["diagramType"];
          if (typeof intent !== "string" || intent.trim().length === 0 || intent.length > 4_000) {
            throw new Error("Diagram intent must be a non-empty string of at most 4000 characters.");
          }
          if (typeof prototypeId !== "string" || prototypeId.trim().length === 0) {
            throw new Error("Diagram prototypeId must be non-empty.");
          }
          if (requestedType !== undefined && !artifactModule.isDiagramType(requestedType)) {
            throw new Error("Requested Diagram type is unsupported.");
          }
          const appData = process.env["APPDATA"];
          const apiKeyFile = process.env["AERIAL_API_KEY_FILE"]
            ?? (appData === undefined ? undefined : join(appData, "aerial", "api_key"));
          if (apiKeyFile === undefined) throw new Error("AERIAL_API_KEY_FILE or APPDATA is required.");
          const provider = new runtimeModule.AerialPrototypeGenerationProvider({
            baseUrl: process.env["AERIAL_BASE_URL"] ?? "http://127.0.0.1:18181/v1",
            apiKeyFile,
            model: process.env["MODEL_OR_AGENT_ID"] ?? "gpt-5.6-sol",
            timeoutMs: 180_000,
          });
          const result = await provider.generate({
            kind: requestedType ?? "diagram",
            prototypeId: prototypeId.trim(),
            intent: intent.trim(),
            now: new Date().toISOString(),
          });
          response.statusCode = 200;
          response.end(JSON.stringify({ document: result.document, providerId: result.providerId }));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : "Diagram generation failed." } }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [react(), tailwindcss(), llmDiagramDevelopmentApi()],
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
