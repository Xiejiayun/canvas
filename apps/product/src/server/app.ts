import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ProductServerOptions {
  logger?: boolean;
  serveStatic?: boolean;
}

export async function createProductServer(
  options: ProductServerOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  app.get("/health", async () => ({ status: "ok" as const }));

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

    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith("/api/") || request.url === "/health") {
        return reply.code(404).send({ error: "not_found" });
      }

      return reply.sendFile("index.html");
    });
  }

  return app;
}
