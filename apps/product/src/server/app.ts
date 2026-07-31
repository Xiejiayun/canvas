import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
}

export type ApiHandler = (raw: unknown) => Promise<ApiHandlerResponse>;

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

function registerPostRoute(app: FastifyInstance, path: string, handler: ApiHandler, bodyLimit?: number): void {
  const routeHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const response = await handler({
      method: request.method,
      path: request.raw.url,
      body: request.body,
    });

    return reply.code(response.statusCode).send(response.body);
  };
  if (bodyLimit === undefined) app.post(path, routeHandler);
  else app.post(path, { bodyLimit }, routeHandler);
}

function registerGetRoute(app: FastifyInstance, path: string, handler: ApiHandler): void {
  app.get(path, async (request, reply) => {
    const response = await handler({
      method: request.method,
      path: request.raw.url,
    });

    return reply.code(response.statusCode).send(response.body);
  });
}

function registerApiRoutes(app: FastifyInstance, handlers: ProductApiHandlers): void {
  registerGetRoute(app, "/api/projects/:projectId/workspace", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/context", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/context", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace, 8 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/research-sources/:sourceId", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace, 72 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses/:synthesisId", handlers.workspace);
  registerGetRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph);
  registerPostRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId",
    handlers.workflowGraph,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/save",
    handlers.workflowGraph,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/runs",
    handlers.workflowRun,
  );
  registerGetRoute(app, "/api/projects/:projectId/workflow-models", handlers.workflowRun);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId",
    handlers.workflowRun,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/events",
    handlers.workflowRun,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/branches",
    handlers.workflowRun,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/cancel",
    handlers.workflowRun,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/retry",
    handlers.workflowRun,
  );
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/rerun", handlers.workflowRun);
  registerGetRoute(app, "/api/projects/:projectId/workflow-runs/:runId/compare", handlers.workflowRun);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/promote", handlers.workflowRun);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/discard", handlers.workflowRun);
  registerPostRoute(app, "/api/projects/:projectId/generations", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/canvas-organization", handlers.workspace);
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId",
    handlers.workspace,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId/drafts",
    handlers.workspace,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/save",
    handlers.workspace,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/keep",
    handlers.workspace,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/discard",
    handlers.workspace,
  );
  registerPostRoute(app, "/api/projects/:projectId/commands", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/undo", handlers.workspace);
  registerPostRoute(app, "/api/projects/:projectId/redo", handlers.workspace);
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId",
    handlers.workspace,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions",
    handlers.workspace,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.svg",
    handlers.workspace,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.png",
    handlers.workspace,
  );
  registerPostRoute(app, "/api/boards/:boardId/commands", handlers.boardCommand);
  registerPostRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/apply",
    handlers.candidateApply,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/preview",
    handlers.candidateApply,
  );
  registerPostRoute(app, "/api/boards/:boardId/undo", handlers.undoRedo);
  registerPostRoute(app, "/api/boards/:boardId/redo", handlers.undoRedo);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs", handlers.presence);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs/:jobId", handlers.presence);
  registerGetRoute(app, "/api/boards/:boardId/presence/members/:memberId", handlers.presence);
  registerPostRoute(app, "/api/boards/:boardId/agent-tasks", handlers.agentLifecycle);
  registerGetRoute(app, "/api/boards/:boardId/agent-tasks/:taskId", handlers.agentLifecycle);
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/events",
    handlers.agentLifecycle,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/candidate-sets",
    handlers.agentLifecycle,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/retry",
    handlers.agentLifecycle,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/cancel",
    handlers.agentLifecycle,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs",
    handlers.agentLifecycle,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId",
    handlers.agentLifecycle,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId/artifacts/:artifactRef",
    handlers.agentLifecycle,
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
    registerApiRoutes(app, apiHandlers);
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
