import {
  createPostgresRuntimeComposition,
  parseProductRuntimeConfig,
  ProductRuntime,
  type PostgresRuntimeHttpFactory,
  type ProductRuntimeConfig,
} from "@societas/product-runtime";

import { createProductServer, type ApiHandler } from "./app.js";

const unavailableHandler: ApiHandler = async () => ({
  statusCode: 501,
  body: {
    rejection: {
      code: "product_route_not_available",
      message: "This product route is not available in the lifecycle Demo runtime.",
    },
  },
});

function createHttpFactory(config: ProductRuntimeConfig): PostgresRuntimeHttpFactory {
  return {
    async build(input) {
      const app = await createProductServer({
        logger: true,
        runtime: { isReady: input.isReady },
        apiHandlers: {
          workspace: input.workspaceHandler,
          workflowGraph: input.workflowGraphHandler,
          workflowRun: input.workflowRunHandler,
          boardCommand: unavailableHandler,
          candidateApply: input.candidateHandler,
          undoRedo: unavailableHandler,
          presence: unavailableHandler,
          agentLifecycle: input.handler,
        },
      });
      return {
        async listen() {
          await app.listen({ host: config.host, port: config.port });
        },
        async close() {
          await app.close();
        },
      };
    },
  };
}

const config = parseProductRuntimeConfig(process.env);
const runtime = new ProductRuntime(
  createPostgresRuntimeComposition(config, createHttpFactory(config)),
);

async function shutdown(signal: string): Promise<void> {
  console.info(`Shutting down product runtime after ${signal}`);
  try {
    await runtime.stop();
    process.exitCode = 0;
  } catch (error) {
    console.error("Product runtime shutdown failed", error);
    process.exitCode = 1;
  }
}

try {
  await runtime.start();
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
} catch (error) {
  console.error("Product runtime startup failed", error);
  process.exitCode = 1;
}
