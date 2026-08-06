import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  registerGoogleAuthRoutes,
  type ProductAuthService,
  type ProductRequestIdentity,
} from "./google-auth.js";

export interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

export type ApiHandler = (
  raw: unknown,
  identity?: ProductRequestIdentity,
) => Promise<ApiHandlerResponse>;

export interface ProductApiHandlers {
  workspace: ApiHandler;
  workflowGraph: ApiHandler;
  workflowRun: ApiHandler;
  workflowSchedule: ApiHandler;
  boardCommand: ApiHandler;
  candidateApply: ApiHandler;
  undoRedo: ApiHandler;
  presence: ApiHandler;
  agentLifecycle: ApiHandler;
}

export interface ProductRuntimeReadiness {
  isReady(): boolean;
}

export interface ProductServerOptions {
  apiHandlers?: ProductApiHandlers;
  logger?: boolean;
  runtime?: ProductRuntimeReadiness;
  serveStatic?: boolean;
  auth?: ProductAuthService;
}

const apiHandlerKeys = [
  "workspace",
  "workflowGraph",
  "workflowRun",
  "workflowSchedule",
  "boardCommand",
  "candidateApply",
  "undoRedo",
  "presence",
  "agentLifecycle",
] as const satisfies readonly (keyof ProductApiHandlers)[];

function validateApiHandlers(apiHandlers: unknown): ProductApiHandlers {
  if (typeof apiHandlers !== "object" || apiHandlers === null || Array.isArray(apiHandlers)) {
    throw new TypeError("apiHandlers must be an object with exactly nine handlers.");
  }

  const ownKeys = Reflect.ownKeys(apiHandlers);
  if (
    ownKeys.length !== apiHandlerKeys.length ||
    ownKeys.some(
      (key) => typeof key !== "string" || !apiHandlerKeys.includes(key as keyof ProductApiHandlers),
    )
  ) {
    throw new TypeError("apiHandlers must contain exactly the supported handler keys.");
  }

  for (const key of apiHandlerKeys) {
    if (typeof Reflect.get(apiHandlers, key) !== "function") {
      throw new TypeError(`apiHandlers.${key} must be a function.`);
    }
  }

  return apiHandlers as ProductApiHandlers;
}

async function callApiHandler(
  handler: ApiHandler,
  raw: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  auth: ProductAuthService | undefined,
): Promise<unknown> {
  if (auth === undefined) {
    const response = await handler(raw);
    for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
    return reply.code(response.statusCode).send(response.body);
  }
  const identity = await auth.authenticate(request.headers.cookie);
  if (identity === undefined) {
    return reply
      .header("cache-control", "no-store")
      .code(401)
      .send({ error: "authentication_required" });
  }
  const response = await handler(raw, identity);
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
  return reply.code(response.statusCode).send(response.body);
}

async function callVersionedApiHandler(
  handler: ApiHandler,
  raw: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  auth: ProductAuthService | undefined,
): Promise<unknown> {
  reply.header("x-canvas-api-version", "1").header("cache-control", "no-store");
  const identity = await auth?.authenticateApiToken(request.headers.authorization);
  if (identity === undefined) {
    return reply
      .header("www-authenticate", 'Bearer realm="canvas-api", error="invalid_token"')
      .code(401)
      .send({ error: { code: "invalid_api_token", message: "A valid Project API token is required." } });
  }
  const response = await handler(raw, identity);
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
  reply.header("x-canvas-api-version", "1").header("cache-control", "no-store");
  return reply.code(response.statusCode).send(response.body);
}

function versionedInternalPath(rawPath: string): string | undefined {
  const queryIndex = rawPath.indexOf("?");
  const pathname = queryIndex < 0 ? rawPath : rawPath.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : rawPath.slice(queryIndex);
  const artifactExport = /^\/api\/v1\/projects\/([^/]+)\/artifacts\/([^/]+)\/revisions\/([^/]+)\/exports\/(svg|png|html|zip|pdf|pptx|docx|xlsx)$/u.exec(pathname);
  if (artifactExport !== null) {
    return `/api/projects/${artifactExport[1]}/artifacts/${artifactExport[2]}/revisions/${artifactExport[3]}/export.${artifactExport[4]}${query}`;
  }
  const rules: ReadonlyArray<readonly [RegExp, string]> = [
    [/^\/api\/v1\/projects\/([^/]+)\/webhooks(\/.*)?$/u, "/api/projects/$1/webhooks$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/webhook-deliveries$/u, "/api/projects/$1/webhook-deliveries"],
    [/^\/api\/v1\/projects\/([^/]+)\/graphs(\/.*)?$/u, "/api/projects/$1/workflows$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/runs(\/.*)?$/u, "/api/projects/$1/workflow-runs$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/schedules(\/.*)?$/u, "/api/projects/$1/workflow-schedules$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/artifacts(\/.*)?$/u, "/api/projects/$1/artifacts$2"],
    [/^\/api\/v1\/boards\/([^/]+)\/tasks(\/.*)?$/u, "/api/boards/$1/agent-tasks$2"],
    [/^\/api\/v1\/boards\/([^/]+)\/candidate-sets(\/.*)?$/u, "/api/boards/$1/candidate-sets$2"],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(pathname)) return `${pathname.replace(pattern, replacement)}${query}`;
  }
  return undefined;
}

function registerVersionedRoute(
  app: FastifyInstance,
  method: "GET" | "POST",
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
  bodyLimit?: number,
): void {
  app.route({
    method,
    url: path,
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
    handler: async (request, reply) => {
      const internalPath = versionedInternalPath(request.raw.url ?? "");
      if (internalPath === undefined) {
        return reply
          .header("x-canvas-api-version", "1")
          .header("cache-control", "no-store")
          .code(404)
          .send({ error: { code: "api_route_not_found", message: "API route was not found." } });
      }
      return callVersionedApiHandler(handler, {
        method: request.method,
        path: internalPath,
        ...(request.body === undefined ? {} : { body: request.body }),
      }, request, reply, auth);
    },
  });
}

function registerVersionedApiRoutes(app: FastifyInstance, handlers: ProductApiHandlers, auth?: ProductAuthService): void {
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/webhooks", handlers.workspace, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/webhooks", handlers.workspace, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/webhooks/:subscriptionId/disable", handlers.workspace, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/webhooks/:subscriptionId/deliveries", handlers.workspace, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/webhook-deliveries", handlers.workspace, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/graphs", handlers.workflowGraph, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/graphs", handlers.workflowGraph, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/graphs/:graphId", handlers.workflowGraph, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/graphs/:graphId/save", handlers.workflowGraph, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/graphs/:graphId/runs", handlers.workflowRun, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/graphs/:graphId/schedules", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/runs/:runId", handlers.workflowRun, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/runs/:runId/events", handlers.workflowRun, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/runs/:runId/cancel", handlers.workflowRun, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/runs/:runId/retry", handlers.workflowRun, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/schedules", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/schedules/:scheduleId", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/schedules/:scheduleId/triggers", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/schedules/:scheduleId/pause", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "POST", "/api/v1/projects/:projectId/schedules/:scheduleId/resume", handlers.workflowSchedule, auth);
  registerVersionedRoute(app, "POST", "/api/v1/boards/:boardId/tasks", handlers.agentLifecycle, auth);
  registerVersionedRoute(app, "GET", "/api/v1/boards/:boardId/tasks/:taskId", handlers.agentLifecycle, auth);
  registerVersionedRoute(app, "GET", "/api/v1/boards/:boardId/tasks/:taskId/events", handlers.agentLifecycle, auth);
  registerVersionedRoute(app, "GET", "/api/v1/boards/:boardId/tasks/:taskId/candidate-sets", handlers.agentLifecycle, auth);
  registerVersionedRoute(app, "GET", "/api/v1/boards/:boardId/candidate-sets/:candidateSetId/preview", handlers.candidateApply, auth);
  registerVersionedRoute(app, "POST", "/api/v1/boards/:boardId/candidate-sets/:candidateSetId/apply", handlers.candidateApply, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions", handlers.workspace, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions/:revisionId", handlers.workspace, auth);
  registerVersionedRoute(app, "GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/exports/:format", handlers.workspace, auth);
}

function registerPostRoute(
  app: FastifyInstance,
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
  bodyLimit?: number,
): void {
  const routeHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    return callApiHandler(handler, {
      method: request.method,
      path: request.raw.url,
      body: request.body,
    }, request, reply, auth);
  };
  if (bodyLimit === undefined) app.post(path, routeHandler);
  else app.post(path, { bodyLimit }, routeHandler);
}

function registerGetRoute(
  app: FastifyInstance,
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
): void {
  app.get(path, async (request, reply) => {
    return callApiHandler(handler, {
      method: request.method,
      path: request.raw.url,
    }, request, reply, auth);
  });
}

function registerApiRoutes(app: FastifyInstance, handlers: ProductApiHandlers, auth?: ProductAuthService): void {
  registerGetRoute(app, "/api/workspace-access", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/access-requests", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/access-requests/me", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/access-requests", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/access-requests/:requestId/resolve", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/members", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/members/:actorId/role", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/members/:actorId/remove", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/api-tokens", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/api-tokens", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/api-tokens/:tokenId/revoke", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhooks", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/webhooks", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/webhooks/:subscriptionId/disable", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhooks/:subscriptionId/deliveries", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhook-deliveries", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/comments", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments/:threadId/replies", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments/:threadId/status", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/share-links", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/share-links", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/share-links/:linkId/revoke", handlers.workspace, auth);
  registerGetRoute(app, "/api/share-links/:linkId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/presence", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/presence/sessions", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/presence/sessions/:sessionId/leave", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/workspace", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/membership", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/context", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/context", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace, auth, 8 * 1_024 * 1_024);
  registerPostRoute(app, "/api/projects/:projectId/image-assets/uploads", handlers.workspace, auth, 28 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/image-assets/:revisionId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/image-assets/:revisionId/content", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-sources/:sourceId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace, auth, 72 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses/:synthesisId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId",
    handlers.workflowGraph,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/save",
    handlers.workflowGraph,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/runs",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/schedules",
    handlers.workflowSchedule,
    auth,
  );
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/triggers", handlers.workflowSchedule, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/pause", handlers.workflowSchedule, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/resume", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-models", handlers.workflowRun, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId",
    handlers.workflowRun,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/events",
    handlers.workflowRun,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/branches",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/cancel",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/retry",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/rerun", handlers.workflowRun, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-runs/:runId/compare", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/promote", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/discard", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/generations", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/canvas-organization", handlers.workspace, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId/drafts",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/save",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/keep",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/discard",
    handlers.workspace,
    auth,
  );
  registerPostRoute(app, "/api/projects/:projectId/commands", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/undo", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/redo", handlers.workspace, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/restore",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.svg",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.png",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.html",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.zip",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.pdf",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.pptx",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.docx",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.xlsx",
    handlers.workspace,
    auth,
  );
  registerPostRoute(app, "/api/boards/:boardId/commands", handlers.boardCommand, auth);
  registerPostRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/apply",
    handlers.candidateApply,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/preview",
    handlers.candidateApply,
    auth,
  );
  registerPostRoute(app, "/api/boards/:boardId/undo", handlers.undoRedo, auth);
  registerPostRoute(app, "/api/boards/:boardId/redo", handlers.undoRedo, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs", handlers.presence, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs/:jobId", handlers.presence, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/members/:memberId", handlers.presence, auth);
  registerPostRoute(app, "/api/boards/:boardId/agent-tasks", handlers.agentLifecycle, auth);
  registerGetRoute(app, "/api/boards/:boardId/agent-tasks/:taskId", handlers.agentLifecycle, auth);
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/events",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/candidate-sets",
    handlers.agentLifecycle,
    auth,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/retry",
    handlers.agentLifecycle,
    auth,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/cancel",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId/artifacts/:artifactRef",
    handlers.agentLifecycle,
    auth,
  );
}

export async function createProductServer(
  options: ProductServerOptions = {},
): Promise<FastifyInstance> {
  const apiHandlers =
    options.apiHandlers === undefined ? undefined : validateApiHandlers(options.apiHandlers);
  const app = Fastify({ logger: options.logger ?? false, routerOptions: { maxParamLength: 512 } });

  app.get("/health", async () => ({ status: "ok" as const }));
  app.get("/ready", async (_request, reply) => {
    if (options.runtime?.isReady() ?? true) {
      return reply.code(200).send({ status: "ready" as const });
    }

    return reply.code(503).send({ status: "not_ready" as const });
  });

  if (apiHandlers !== undefined) {
    if (options.auth !== undefined) registerGoogleAuthRoutes(app, options.auth);
    registerApiRoutes(app, apiHandlers, options.auth);
    registerVersionedApiRoutes(app, apiHandlers, options.auth);
  }

  if (options.serveStatic ?? true) {
    const currentDirectory = dirname(fileURLToPath(import.meta.url));
    const clientDirectory = resolve(currentDirectory, "../client");

    if (!existsSync(clientDirectory)) {
      throw new Error(`Built client assets were not found at ${clientDirectory}.`);
    }

    await app.register(fastifyStatic, {
      root: clientDirectory,
      wildcard: false,
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const requestPath = request.url.split("?", 1)[0];
    if (
      request.url.startsWith("/api/") ||
      requestPath === "/health" ||
      requestPath === "/ready"
    ) {
      return reply.code(404).send({ error: "not_found" });
    }

    if (options.serveStatic ?? true) {
      return reply.sendFile("index.html");
    }

    return reply.code(404).send({ error: "not_found" });
  });

  return app;
}
