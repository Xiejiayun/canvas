import { timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

import {
  BrowserProtocolError,
  parseBrowserActionBatchRequest,
  parseBrowserSessionCreateRequest,
  parseDiagramRenderRequest,
  parseUiRenderRequest,
  parseHtmlAppInspectionRequest,
  parseNativeRenderRequest, NativeRenderProtocolError, NATIVE_RENDER_MAX_BODY_BYTES,
} from "@societas/browser-protocol";
import { NativeExportValidationError } from "@societas/editable-artifact-contracts/native-exports";
import Fastify, { type FastifyInstance } from "fastify";

import type { BrowserSessionManager } from "./session-manager.js";
import type { UiRenderer } from "./ui-renderer.js";
import { LibrsvgDiagramRenderer, type DiagramRenderer } from "./diagram-renderer.js";
import { NativeRendererError, type NativeRenderer } from "./native-renderer.js";

export interface BrowserRunnerServerOptions {
  token?: string;
  getToken?: () => Promise<string>;
  isReady?: () => boolean;
  manager: BrowserSessionManager;
  renderer: UiRenderer;
  diagramRenderer?: DiagramRenderer;
  nativeRenderer?: NativeRenderer;
  maximumNativeRequests?: number;
  requestTimeoutMs?: number;
  headersTimeoutMs?: number;
  keepAliveTimeoutMs?: number;
  maxRequestsPerSocket?: number;
  logger?: boolean;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 330_000;
const DEFAULT_HEADERS_TIMEOUT_MS = 66_000;
const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const DEFAULT_MAX_REQUESTS_PER_SOCKET = 1_000;

export function createRotatingTokenFileReader(tokenFile: string): () => Promise<string> {
  let cachedToken: string | undefined;
  let cachedMtimeMs = Number.NaN;
  let cachedSize = -1;
  let pendingRead: Promise<string> | undefined;

  return async () => {
    const fileStats = await stat(tokenFile);
    if (
      cachedToken !== undefined
      && fileStats.mtimeMs === cachedMtimeMs
      && fileStats.size === cachedSize
    ) {
      return cachedToken;
    }
    if (pendingRead === undefined) {
      pendingRead = (async () => {
        const nextStats = await stat(tokenFile);
        const token = (await readFile(tokenFile, "utf8")).trim();
        if (token.length < 24) {
          throw new Error("Browser runner token must contain at least 24 characters.");
        }
        cachedToken = token;
        cachedMtimeMs = nextStats.mtimeMs;
        cachedSize = nextStats.size;
        return token;
      })().finally(() => {
        pendingRead = undefined;
      });
    }
    return pendingRead;
  };
}

function authorized(header: string | undefined, expected: string): boolean {
  if (expected.length < 24) return false;
  if (header === undefined || !header.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice("Bearer ".length));
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

function errorMessage(error: unknown, fallback: string): string {
  return (error instanceof Error ? error.message : fallback).replace(/[\r\n\t]+/gu, " ").slice(0, 1_000);
}

export function createBrowserRunnerServer(options: BrowserRunnerServerOptions): FastifyInstance {
  if (options.getToken === undefined) {
    if (options.token === undefined || options.token.length < 24) {
      throw new Error("Browser runner token must contain at least 24 characters.");
    }
  }
  const resolveToken = options.getToken ?? (async () => options.token!);
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const keepAliveTimeoutMs = options.keepAliveTimeoutMs ?? DEFAULT_KEEP_ALIVE_TIMEOUT_MS;
  const headersTimeoutMs = Math.max(options.headersTimeoutMs ?? DEFAULT_HEADERS_TIMEOUT_MS, keepAliveTimeoutMs + 1_000);
  const maxRequestsPerSocket = options.maxRequestsPerSocket ?? DEFAULT_MAX_REQUESTS_PER_SOCKET;
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 256 * 1024,
    requestTimeout: requestTimeoutMs,
    keepAliveTimeout: keepAliveTimeoutMs,
    maxRequestsPerSocket,
  });
  app.server.headersTimeout = headersTimeoutMs;
  const diagramRenderer = options.diagramRenderer ?? new LibrsvgDiagramRenderer();
  const maximumNativeRequests = options.maximumNativeRequests ?? 2;
  if (!Number.isSafeInteger(maximumNativeRequests) || maximumNativeRequests < 1 || maximumNativeRequests > 4) throw new Error("Native request capacity must be 1 through 4.");
  let nativeRequests = 0;
  let shuttingDown = false;
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async (_request, reply) => {
    const ready = !shuttingDown && (options.isReady?.() ?? true);
    if (ready) return reply.code(200).send({ status: "ready" });
    return reply.code(503).send({ status: "not_ready" });
  });
  app.addHook("onRequest", async (request, reply) => {
    const pathname = request.url.split("?", 1)[0];
    if (pathname === "/health" || pathname === "/ready") return;
    let expectedToken: string;
    try {
      expectedToken = await resolveToken();
    } catch {
      return reply.code(503).send({ error: { code: "authentication_unavailable", message: "Browser runner authentication is temporarily unavailable." } });
    }
    if (!authorized(request.headers.authorization, expectedToken)) {
      return reply.code(401).send({ error: { code: "unauthorized", message: "Browser runner authentication failed." } });
    }
  });
  app.post("/v1/browser-sessions", async (request, reply) => {
    try {
      return await options.manager.create(parseBrowserSessionCreateRequest(request.body));
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({
        error: {
          code: clientError ? "invalid_browser_session" : "browser_session_failed",
          message: errorMessage(error, "Browser session failed."),
        },
      });
    }
  });
  app.post<{ Params: { sessionId: string } }>("/v1/browser-sessions/:sessionId/actions", async (request, reply) => {
    try {
      return await options.manager.execute(request.params.sessionId, parseBrowserActionBatchRequest(request.body));
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({
        error: {
          code: clientError ? "invalid_browser_actions" : "browser_action_failed",
          message: errorMessage(error, "Browser action failed."),
        },
      });
    }
  });
  app.delete<{ Params: { sessionId: string } }>("/v1/browser-sessions/:sessionId", async (request, reply) => {
    const closed = await options.manager.close(request.params.sessionId);
    return reply.code(closed ? 204 : 404).send();
  });
  app.post("/v1/ui-renders", { bodyLimit: 24 * 1024 * 1024 }, async (request, reply) => {
    const controller = new AbortController();
    const aborted = () => controller.abort();
    const closed = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once("aborted", aborted);
    reply.raw.once("close", closed);
    try {
      return await options.renderer.render(parseUiRenderRequest(request.body), controller.signal);
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({
        error: {
          code: clientError ? "invalid_ui_render" : "ui_render_failed",
          message: errorMessage(error, "UI render failed."),
        },
      });
    } finally {
      request.raw.removeListener("aborted", aborted);
      reply.raw.removeListener("close", closed);
    }
  });
  app.post("/v1/diagram-renders", { bodyLimit: 7_000_000 }, async (request, reply) => {
    const controller = new AbortController();
    const aborted = () => controller.abort();
    const closed = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once("aborted", aborted);
    reply.raw.once("close", closed);
    try {
      return await diagramRenderer.render(parseDiagramRenderRequest(request.body), controller.signal);
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({ error: {
        code: clientError ? "invalid_diagram_render" : "diagram_render_failed",
        message: errorMessage(error, "Diagram render failed."),
      } });
    } finally {
      request.raw.removeListener("aborted", aborted);
      reply.raw.removeListener("close", closed);
    }
  });
  app.post("/v1/native-renders", {
    bodyLimit: NATIVE_RENDER_MAX_BODY_BYTES,
    // Reserve before Fastify reads a possibly 20 MiB body. Durable jobs retry
    // capacity failures; never retain an in-memory queue of full native payloads.
    onRequest: async (_request, reply) => {
      if (options.nativeRenderer === undefined) return reply.code(503).send({ error: { code: "native_renderer_unavailable", message: "Native renderer is unavailable." } });
      if (nativeRequests >= maximumNativeRequests) return reply.code(503).send({ error: { code: "native_renderer_busy", message: "Native renderer is busy." } });
      nativeRequests++;
      let released = false;
      const release = () => { if (!released) { released = true; nativeRequests--; } };
      reply.raw.once("finish", release); reply.raw.once("close", release);
    },
  }, async (request, reply) => {
    const controller = new AbortController();
    const aborted = () => controller.abort();
    const closed = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once("aborted", aborted); reply.raw.once("close", closed);
    try { return await options.nativeRenderer!.render(parseNativeRenderRequest(request.body), controller.signal); }
    catch (error) {
      const clientError = error instanceof NativeRenderProtocolError || error instanceof NativeExportValidationError;
      const code = error instanceof NativeRendererError ? error.code : clientError ? "invalid_native_render" : "native_render_failed";
      return reply.code(code === "native_renderer_busy" ? 503 : clientError ? 400 : 422).send({ error: {
        code, message: errorMessage(error, "Native rendering failed."),
        ...(error instanceof NativeRendererError && error.details !== undefined ? { details: error.details } : {}),
      } });
    } finally { request.raw.removeListener("aborted", aborted); reply.raw.removeListener("close", closed); }
  });
  app.post("/v1/html-app-inspections", { bodyLimit: 24 * 1024 * 1024 }, async (request, reply) => {
    const controller = new AbortController();
    const aborted = () => controller.abort();
    const closed = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.once("aborted", aborted);
    reply.raw.once("close", closed);
    try {
      const input = parseHtmlAppInspectionRequest(request.body);
      if (options.renderer.inspect === undefined) return reply.code(503).send({ error: { code: "html_inspector_unavailable", message: "HTML App inspection is unavailable." } });
      return await options.renderer.inspect(input, controller.signal);
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({ error: { code: clientError ? "invalid_html_inspection" : "html_inspection_failed", message: errorMessage(error, "HTML App inspection failed.") } });
    } finally {
      request.raw.removeListener("aborted", aborted);
      reply.raw.removeListener("close", closed);
    }
  });
  app.addHook("preClose", async () => {
    shuttingDown = true;
  });
  app.addHook("onClose", async () => {
    shuttingDown = true;
    await Promise.all([options.manager.closeAll(), options.renderer.close(), diagramRenderer.close(), options.nativeRenderer?.close()]);
  });
  return app;
}
