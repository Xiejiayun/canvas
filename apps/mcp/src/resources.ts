import { readFileSync } from "node:fs";
import { CanvasApiError } from "@societas/canvas-sdk";
import { McpInvalidParamsError, segment } from "./tool-support.js";
import type { CanvasMcpToolContext } from "./tools.js";

export const CANVAS_APP_URI = "ui://societas-canvas/workbench-v1.html";
const app = {
  uri: CANVAS_APP_URI, name: "canvas-workbench", title: "Canvas", mimeType: "text/html;profile=mcp-app",
  description: "Browse, place, edit, preview and export Canvas documents inside the Agent host.",
  _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] } } },
};
export const resources = [app];
export const templates = [
  { name: "canvas-board", uriTemplate: "canvas://boards/{boardId}", description: "Current board and placement preconditions", mimeType: "application/json" },
  { name: "canvas-revision", uriTemplate: "canvas://artifacts/{artifactId}/revisions/{revisionId}", description: "Exact immutable document envelope", mimeType: "application/json" },
];

let html: string | undefined;
function workbench(): string {
  const read = (file: string) => readFileSync(new URL(`../view/${file}`, import.meta.url), "utf8");
  html ??= read("index.html").replace("/*STYLE*/", () => read("styles.css"))
    .replace("/*SCRIPT*/", () => ["bridge.js", "controls.js", "editors.js", "app.js"].map(read).join("\n"));
  return html;
}

export class ResourceError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

function identity(encoded: string): string {
  try { return segment(decodeURIComponent(encoded), "resource ID"); }
  catch { throw new McpInvalidParamsError("Invalid Canvas resource identity."); }
}

export async function readResource(uri: unknown, context: CanvasMcpToolContext) {
  if (typeof uri !== "string" || !uri || uri.length > 5000) throw new McpInvalidParamsError("Expected a bounded resource URI.");
  if (uri === app.uri) return { contents: [{ uri, mimeType: app.mimeType, _meta: app._meta, text: workbench() }] };
  const board = /^canvas:\/\/boards\/([^/?#]+)$/u.exec(uri);
  const revision = /^canvas:\/\/artifacts\/([^/?#]+)\/revisions\/([^/?#]+)$/u.exec(uri);
  const opts = context.signal ? { signal: context.signal } : {};
  try {
    const value = board ? await context.client.getCanvas(context.projectId, identity(board[1]!), opts)
      : revision ? await context.client.getResourceRevision(context.projectId, identity(revision[1]!), identity(revision[2]!), opts) : undefined;
    if (!value) throw new ResourceError(-32002, "Resource not found");
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(value) }] };
  } catch (error) {
    if (error instanceof CanvasApiError) throw new ResourceError(error.statusCode === 404 ? -32002 : -32000, error.code);
    throw error;
  }
}
