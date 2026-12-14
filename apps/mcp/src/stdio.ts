import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CanvasClient } from "@societas/canvas-sdk";
import { parseStdioConfig } from "./config.js";
import { LocalCanvasStore } from "./local/store.js";
import { projectId } from "./local/mutations.js";
import { serveStdio } from "./stdio-transport.js";

async function main() {
  const config = parseStdioConfig(process.argv.slice(2), process.env);
  const { readOnly, maxExportBytes } = config;
  if (config.mode === "project") {
    const client = new CanvasClient({ baseUrl: config.baseUrl, token: config.token, timeoutMs: config.timeoutMs, maxDownloadBytes: maxExportBytes });
    await serveStdio(process.stdin, process.stdout, { mode: "project", projectId: config.projectId, client, readOnly, maxExportBytes }, config);
    return;
  }
  const home = config.home ?? join(homedir(), ".societas", "canvas-mcp");
  if (!isAbsolute(home)) throw new Error("CANVAS_MCP_HOME must be an absolute directory.");
  if (!readOnly) mkdirSync(home, { recursive: true, mode: 0o700 });
  const client = new LocalCanvasStore(join(home, "canvas.sqlite"), readOnly);
  try { await serveStdio(process.stdin, process.stdout, { mode: "local", projectId, client, readOnly, maxExportBytes }, config); }
  finally { await client.close(); }
}

main().catch(error => {
  console.error("Canvas MCP startup or transport failed:", error instanceof Error ? error.message : "unknown failure");
  process.exitCode = 1;
});
