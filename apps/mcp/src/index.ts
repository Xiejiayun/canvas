import { parseMcpRuntimeConfig } from "./config.js";
import { createMcpHttpServer } from "./server.js";

const SHUTDOWN_TIMEOUT_MS = 20_000;

const config = parseMcpRuntimeConfig(process.env);
let stopping = false;
const server = createMcpHttpServer(config, { isStopping: () => stopping });

server.on("error", (error) => {
  console.error("Canvas MCP server error", error);
  process.exitCode = 1;
});

let shutdownPromise: Promise<void> | undefined;
function shutdown(signal: string): Promise<void> {
  if (shutdownPromise !== undefined) return shutdownPromise;
  stopping = true;
  console.info(`Canvas MCP shutting down after ${signal}`);
  const forcedExit = setTimeout(() => {
    console.error(`Canvas MCP shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forcedExit.unref();
  shutdownPromise = new Promise<void>((resolve) => {
    server.closeIdleConnections?.();
    server.close((error) => {
      clearTimeout(forcedExit);
      if (error !== undefined && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
        console.error("Canvas MCP shutdown failed", error);
        process.exitCode = 1;
      }
      resolve();
    });
  });
  return shutdownPromise;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

server.listen(config.port, config.host, () => {
  console.info(`Canvas MCP listening on ${config.host}:${config.port}`);
});
