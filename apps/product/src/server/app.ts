import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
}

export type ApiHandler = (raw: unknown) => Promise<ApiHandlerResponse>;

export interface ProductApiHandlers {
  boardCommand: ApiHandler;
  candidateApply: ApiHandler;
  undoRedo: ApiHandler;
  presence: ApiHandler;
}

export interface ProductServerOptions {
  apiHandlers?: ProductApiHandlers;
  logger?: boolean;
  serveStatic?: boolean;
}

const apiHandlerKeys = [
  "boardCommand",
  "candidateApply",
  "undoRedo",
  "presence",
] as const satisfies readonly (keyof ProductApiHandlers)[];

function validateApiHandlers(apiHandlers: unknown): ProductApiHandlers {
  if (typeof apiHandlers !== "object" || apiHandlers === null || Array.isArray(apiHandlers)) {
    throw new TypeError("apiHandlers must be an object with exactly four handlers.");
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

function registerPostRoute(app: FastifyInstance, path: string, handler: ApiHandler): void {
  app.post(path, async (request, reply) => {
    const response = await handler({
      method: request.method,
      path: request.raw.url,
      body: request.body,
    });

    return reply.code(response.statusCode).send(response.body);
  });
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
  registerPostRoute(app, "/api/boards/:boardId/commands", handlers.boardCommand);
  registerPostRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/apply",
    handlers.candidateApply,
  );
  registerPostRoute(app, "/api/boards/:boardId/undo", handlers.undoRedo);
  registerPostRoute(app, "/api/boards/:boardId/redo", handlers.undoRedo);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs", handlers.presence);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs/:jobId", handlers.presence);
  registerGetRoute(app, "/api/boards/:boardId/presence/members/:memberId", handlers.presence);
}

export async function createProductServer(
  options: ProductServerOptions = {},
): Promise<FastifyInstance> {
  const apiHandlers =
    options.apiHandlers === undefined ? undefined : validateApiHandlers(options.apiHandlers);
  const app = Fastify({ logger: options.logger ?? false });

  app.get("/health", async () => ({ status: "ok" as const }));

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
    if (request.url.startsWith("/api/") || request.url === "/health") {
      return reply.code(404).send({ error: "not_found" });
    }

    if (options.serveStatic ?? true) {
      return reply.sendFile("index.html");
    }

    return reply.code(404).send({ error: "not_found" });
  });

  return app;
}
