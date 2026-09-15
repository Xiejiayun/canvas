import { timingSafeEqual } from "node:crypto";

import {
  BrowserProtocolError,
  parseBrowserActionBatchRequest,
  parseBrowserSessionCreateRequest,
  parseDiagramRenderRequest,
  parseUiRenderRequest,
  parseHtmlAppInspectionRequest,
} from "@societas/browser-protocol";
import Fastify, { type FastifyInstance } from "fastify";

import type { BrowserSessionManager } from "./session-manager.js";
import type { UiRenderer } from "./ui-renderer.js";
import { LibrsvgDiagramRenderer, type DiagramRenderer } from "./diagram-renderer.js";

export interface BrowserRunnerServerOptions {
  token: string;
  manager: BrowserSessionManager;
  renderer: UiRenderer;
  diagramRenderer?: DiagramRenderer;
  logger?: boolean;
}

function authorized(header: string | undefined, expected: string): boolean {
  if (header === undefined || !header.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice("Bearer ".length));
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

function errorMessage(error: unknown, fallback: string): string {
  return (error instanceof Error ? error.message : fallback).replace(/[\r\n\t]+/gu, " ").slice(0, 1_000);
}

export function createBrowserRunnerServer(options: BrowserRunnerServerOptions): FastifyInstance {
  if (options.token.length < 24) throw new Error("Browser runner token must contain at least 24 characters.");
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 256 * 1024 });
  const diagramRenderer = options.diagramRenderer ?? new LibrsvgDiagramRenderer();
  app.get("/health", async () => ({ status: "ok" }));
  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/health") return;
    if (!authorized(request.headers.authorization, options.token)) {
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
  app.post("/v1/ui-renders", { bodyLimit: 7_000_000 }, async (request, reply) => {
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
    try {
      return await diagramRenderer.render(parseDiagramRenderRequest(request.body));
    } catch (error) {
      const clientError = error instanceof BrowserProtocolError;
      return reply.code(clientError ? 400 : 422).send({ error: {
        code: clientError ? "invalid_diagram_render" : "diagram_render_failed",
        message: errorMessage(error, "Diagram render failed."),
      } });
    }
  });
  app.post("/v1/html-app-inspections", { bodyLimit: 7_000_000 }, async (request, reply) => {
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
  app.addHook("onClose", async () => {
    await Promise.all([options.manager.closeAll(), options.renderer.close(), diagramRenderer.close()]);
  });
  return app;
}
