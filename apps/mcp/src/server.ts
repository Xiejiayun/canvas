import { CanvasApiError, CanvasClient, type CanvasClientOptions, CanvasProtocolError, CanvasTransportError } from "@societas/canvas-sdk";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { McpRuntimeConfig } from "./config.js";
import { handleMcpPayload, MCP_LATEST_PROTOCOL_VERSION, MCP_SUPPORTED_PROTOCOL_VERSIONS } from "./protocol.js";
import type { CanvasClientPort } from "./tools.js";

const TOKEN_PATTERN = /^canvas_pat_[A-Za-z0-9_-]{43}$/u;
const PROJECT_PATH = /^\/mcp\/projects\/([^/]+)$/u;

export interface McpServerDependencies {
  createCanvasClient(options: CanvasClientOptions): CanvasClientPort;
}

class PayloadTooLargeError extends Error {}

function securityHeaders(response: ServerResponse): void {
  response.setHeader("cache-control", "no-store");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown, headers: Record<string, string> = {}): void {
  securityHeaders(response);
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8", "content-length": bytes.byteLength });
  response.end(bytes);
}

function sendEmpty(response: ServerResponse, statusCode: number, headers: Record<string, string> = {}): void {
  securityHeaders(response);
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.writeHead(statusCode);
  response.end();
}

function requestHostname(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 320) return undefined;
  try {
    return new URL(`http://${value}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function decodedProjectId(pathname: string): string | undefined {
  const match = PROJECT_PATH.exec(pathname);
  if (match === null) return undefined;
  try {
    const projectId = decodeURIComponent(match[1]!);
    return projectId.length > 0 && projectId.length <= 240 && !projectId.includes("/") ? projectId : undefined;
  } catch {
    return undefined;
  }
}

function bearerToken(value: string | undefined): string | undefined {
  const match = /^Bearer ([^\s]+)$/u.exec(value ?? "");
  return match !== null && TOKEN_PATTERN.test(match[1]!) ? match[1] : undefined;
}

async function readJsonBody(request: IncomingMessage, maximumBytes: number): Promise<unknown> {
  const declared = request.headers["content-length"];
  if (declared !== undefined && (!/^\d+$/u.test(declared) || Number(declared) > maximumBytes)) throw new PayloadTooLargeError();
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > maximumBytes) throw new PayloadTooLargeError();
    chunks.push(bytes);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total));
    return JSON.parse(text) as unknown;
  } catch {
    throw new SyntaxError("Invalid JSON");
  }
}

function protocolVersion(value: string | undefined): boolean {
  return value === undefined || MCP_SUPPORTED_PROTOCOL_VERSIONS.has(value);
}

function authenticationFailure(response: ServerResponse, error: unknown): void {
  if (error instanceof CanvasApiError) {
    if (error.statusCode === 404) {
      sendJson(response, 404, { error: "project_not_found" });
      return;
    }
    if (error.statusCode === 403) {
      sendJson(response, 403, { error: "project_access_denied" });
      return;
    }
    if (error.statusCode === 429 || error.statusCode >= 500) {
      sendJson(response, 503, { error: "canvas_api_unavailable" }, { "retry-after": "2" });
      return;
    }
  }
  if (error instanceof CanvasProtocolError || error instanceof CanvasTransportError) {
    sendJson(response, 503, { error: "canvas_api_unavailable" }, { "retry-after": "2" });
    return;
  }
  sendJson(response, 401, { error: "invalid_token" }, { "www-authenticate": 'Bearer realm="canvas-mcp", error="invalid_token"' });
}

export function createMcpHttpServer(
  config: McpRuntimeConfig,
  dependencies: McpServerDependencies = { createCanvasClient: (options) => new CanvasClient(options) },
): Server {
  let activeRequests = 0;
  const server = createServer(async (request, response) => {
    const host = requestHostname(request.headers.host);
    if (host === undefined || !config.allowedHosts.has(host)) {
      sendJson(response, 421, { error: "host_not_allowed" });
      return;
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !config.allowedOrigins.has(origin)) {
      sendJson(response, 403, { error: "origin_not_allowed" });
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url ?? "", "http://canvas-mcp.invalid");
    } catch {
      sendJson(response, 400, { error: "invalid_url" });
      return;
    }
    if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/ready") && url.search === "") {
      sendJson(response, 200, { status: url.pathname === "/health" ? "ok" : "ready" });
      return;
    }
    const projectId = url.search === "" ? decodedProjectId(url.pathname) : undefined;
    if (projectId === undefined) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    if (request.method !== "POST") {
      sendJson(response, 405, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Method not allowed" } }, { allow: "POST" });
      return;
    }
    if (request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
      sendJson(response, 415, { error: "application_json_required" });
      return;
    }
    const accept = request.headers.accept ?? "";
    if (!accept.split(",").some((value) => value.trim().split(";", 1)[0] === "application/json" || value.trim().split(";", 1)[0] === "*/*")) {
      sendJson(response, 406, { error: "application_json_not_accepted" });
      return;
    }
    const requestedProtocolVersion = typeof request.headers["mcp-protocol-version"] === "string" ? request.headers["mcp-protocol-version"] : undefined;
    if (!protocolVersion(requestedProtocolVersion)) {
      sendJson(response, 400, { error: "unsupported_mcp_protocol_version", supported: [...MCP_SUPPORTED_PROTOCOL_VERSIONS] });
      return;
    }
    const token = bearerToken(request.headers.authorization);
    if (token === undefined) {
      sendJson(response, 401, { error: "invalid_token" }, { "www-authenticate": 'Bearer realm="canvas-mcp", error="invalid_token"' });
      return;
    }
    if (activeRequests >= config.maxConcurrentRequests) {
      sendJson(response, 503, { error: "mcp_capacity_exceeded" }, { "retry-after": "1" });
      return;
    }
    activeRequests += 1;
    try {
      const client = dependencies.createCanvasClient({
        baseUrl: config.canvasBaseUrl,
        token,
        timeoutMs: config.canvasApiTimeoutMs,
        maxDownloadBytes: config.maxExportBytes,
      });
      try {
        await client.listGraphs(projectId);
      } catch (error) {
        authenticationFailure(response, error);
        return;
      }
      let body: unknown;
      try {
        body = await readJsonBody(request, config.requestBodyLimitBytes);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          sendJson(response, 413, { error: "request_too_large" });
          return;
        }
        sendJson(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      const result = await handleMcpPayload(body, { client, projectId });
      const responseHeaders = { "mcp-protocol-version": requestedProtocolVersion ?? MCP_LATEST_PROTOCOL_VERSION };
      if (result.body === undefined) sendEmpty(response, result.statusCode, responseHeaders);
      else sendJson(response, result.statusCode, result.body, responseHeaders);
    } catch {
      if (!response.headersSent) sendJson(response, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
      else response.end();
    } finally {
      activeRequests -= 1;
    }
  });
  server.requestTimeout = Math.min(config.canvasApiTimeoutMs + 10_000, 310_000);
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  return server;
}
