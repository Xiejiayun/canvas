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
  "boardCommand",
  "candidateApply",
  "undoRedo",
  "presence",
  "agentLifecycle",
] as const satisfies readonly (keyof ProductApiHandlers)[];

function validateApiHandlers(apiHandlers: unknown): ProductApiHandlers {
  if (typeof apiHandlers !== "object" || apiHandlers === null || Array.isArray(apiHandlers)) {
    throw new TypeError("apiHandlers must be an object with exactly eight handlers.");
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
