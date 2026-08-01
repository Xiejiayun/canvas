import { parseMcpRuntimeConfig } from "./config.js";
import { createMcpHttpServer } from "./server.js";

const config = parseMcpRuntimeConfig(process.env);
const server = createMcpHttpServer(config);

server.listen(config.port, config.host, () => {
  console.info(`Canvas MCP listening on ${config.host}:${config.port}`);
});

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  console.info(`Canvas MCP shutting down after ${signal}`);
  server.close((error) => {
    if (error !== undefined) {
      console.error("Canvas MCP shutdown failed", error);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
