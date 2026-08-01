import { timingSafeEqual } from "node:crypto";

import {
  BrowserProtocolError,
  parseBrowserActionBatchRequest,
  parseBrowserSessionCreateRequest,
} from "@societas/browser-protocol";
import Fastify, { type FastifyInstance } from "fastify";

import type { BrowserSessionManager } from "./session-manager.js";

export interface BrowserRunnerServerOptions {
  token: string;
  manager: BrowserSessionManager;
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
  app.addHook("onClose", async () => options.manager.closeAll());
  return app;
}
