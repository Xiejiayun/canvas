import { createHash } from "node:crypto";
import { CanvasApiError, CanvasClient, type CanvasClientOptions, CanvasProtocolError, CanvasTransportError } from "@societas/canvas-sdk";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { McpRuntimeConfig } from "./config.js";
import { handleMcpPayload, MCP_HANDSHAKE_VERSION, MCP_LATEST_PROTOCOL_VERSION, MCP_SUPPORTED_PROTOCOL_VERSIONS, unsupportedVersion, validateHttpHeaders } from "./protocol.js";
import type { CanvasClientPort } from "./tools.js";

const TOKEN_PATTERN = /^canvas_pat_[A-Za-z0-9_-]{43}$/u;
const PROJECT_PATH = /^\/mcp\/projects\/([^/]+)$/u;
const AUTH_PROBE_CACHE_TTL_MS = 30_000;
const AUTH_PROBE_CACHE_MAX_ENTRIES = 1_000;
const LIGHTWEIGHT_RPC_METHODS = new Set(["ping", "initialize", "tools/list", "notifications/initialized", "notifications/cancelled"]);

export interface McpServerDependencies {
  createCanvasClient(options: CanvasClientOptions): CanvasClientPort;
  isStopping?: () => boolean;
  now?: () => number;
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

function acceptsApplicationJson(header: string | undefined): boolean {
  const accept = header === undefined || header.trim().length === 0 ? "application/json" : header;
  return accept.split(",").some((part) => {
    const segments = part.trim().split(";");
    const mediaType = (segments[0] ?? "").trim().toLowerCase();
    if (mediaType !== "application/json" && mediaType !== "*/*" && mediaType !== "application/*") {
      return false;
    }
    for (let index = 1; index < segments.length; index += 1) {
      const param = segments[index]!.trim().toLowerCase();
      if (!param.startsWith("q=")) continue;
      const q = Number(param.slice(2));
      return Number.isFinite(q) && q > 0;
    }
    return true;
  });
}

function isOnlyLightweightJsonRpc(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length === 0) return false;
  return messages.every((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const method = (entry as Record<string, unknown>)["method"];
    return typeof method === "string" && LIGHTWEIGHT_RPC_METHODS.has(method);
  });
}

function authProbeKey(token: string, projectId: string): string {
  return `${createHash("sha256").update(token).digest("hex")}\0${projectId}`;
}

export function createMcpHttpServer(
  config: McpRuntimeConfig,
  dependencies: Partial<McpServerDependencies> = {},
): Server {
  const createCanvasClient = dependencies.createCanvasClient ?? ((options: CanvasClientOptions) => new CanvasClient(options));
  let activeRequests = 0;
  let serverStopping = false;
  const now = dependencies.now ?? Date.now;
  const verifiedAuthCache = new Map<string, number>();

  const hasVerifiedAuth = (key: string, nowMs: number): boolean => {
    const expiresAt = verifiedAuthCache.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= nowMs) {
      verifiedAuthCache.delete(key);
      return false;
    }
    // Refresh LRU order.
    verifiedAuthCache.delete(key);
    verifiedAuthCache.set(key, expiresAt);
    return true;
  };

  const rememberVerifiedAuth = (key: string, nowMs: number): void => {
    if (verifiedAuthCache.has(key)) {
      verifiedAuthCache.delete(key);
    } else if (verifiedAuthCache.size >= AUTH_PROBE_CACHE_MAX_ENTRIES) {
      for (const [entryKey, expiresAt] of verifiedAuthCache) {
        if (expiresAt <= nowMs) verifiedAuthCache.delete(entryKey);
        if (verifiedAuthCache.size < AUTH_PROBE_CACHE_MAX_ENTRIES) break;
      }
      while (verifiedAuthCache.size >= AUTH_PROBE_CACHE_MAX_ENTRIES) {
        const oldestKey = verifiedAuthCache.keys().next().value;
        if (oldestKey === undefined) break;
        verifiedAuthCache.delete(oldestKey);
      }
    }
    verifiedAuthCache.set(key, nowMs + AUTH_PROBE_CACHE_TTL_MS);
  };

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
    if (request.method === "GET" && url.pathname === "/health" && url.search === "") {
      sendJson(response, 200, { status: "ok" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/ready" && url.search === "") {
      const stopping = serverStopping || dependencies.isStopping?.() === true;
      sendJson(response, stopping ? 503 : 200, { status: stopping ? "not_ready" : "ready" });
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
    if (!acceptsApplicationJson(request.headers.accept)) {
      sendJson(response, 406, { error: "application_json_not_accepted" });
      return;
    }
    const requestedProtocolVersion = typeof request.headers["mcp-protocol-version"] === "string" ? request.headers["mcp-protocol-version"] : undefined;
    if (requestedProtocolVersion !== undefined && !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocolVersion)) {
      sendJson(response, 400, unsupportedVersion(null, requestedProtocolVersion));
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
    const abortController = new AbortController();
    const onDisconnect = () => {
      if (!response.writableEnded) abortController.abort(new Error("MCP client disconnected."));
    };
    request.once("aborted", onDisconnect);
    response.once("close", onDisconnect);
    try {
      const client = createCanvasClient({
        baseUrl: config.canvasBaseUrl,
        token,
        timeoutMs: config.canvasApiTimeoutMs,
        maxDownloadBytes: config.maxExportBytes,
      });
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
      if (abortController.signal.aborted) return;
      const invalid = validateHttpHeaders(body, request.headers);
      if (invalid) {
        sendJson(response, 400, invalid);
        return;
      }
      const cacheKey = authProbeKey(token, projectId);
      const nowMs = now();
      const skipAuthProbe = isOnlyLightweightJsonRpc(body) && hasVerifiedAuth(cacheKey, nowMs);
      if (!skipAuthProbe) {
        try {
          await client.listGraphs(projectId, { signal: abortController.signal });
          rememberVerifiedAuth(cacheKey, nowMs);
        } catch (error) {
          verifiedAuthCache.delete(cacheKey);
          if (abortController.signal.aborted || response.writableEnded) return;
          authenticationFailure(response, error);
          return;
        }
      }
      if (abortController.signal.aborted) return;
      const result = await handleMcpPayload(body, { client, projectId, signal: abortController.signal, maxExportBytes: config.maxExportBytes });
      if (abortController.signal.aborted || response.writableEnded) return;
      const responseHeaders = { "mcp-protocol-version": requestedProtocolVersion ?? MCP_HANDSHAKE_VERSION };
      const modernError = requestedProtocolVersion === MCP_LATEST_PROTOCOL_VERSION && result.body && !Array.isArray(result.body) && "error" in result.body ? result.body.error : undefined;
      const status = !modernError ? result.statusCode : modernError.code === -32601 ? 404 : modernError.code === -32603 ? 500 : 400;
      if (result.body === undefined) sendEmpty(response, result.statusCode, responseHeaders);
      else sendJson(response, status, result.body, responseHeaders);
    } catch {
      if (!response.headersSent && !response.writableEnded) sendJson(response, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
      else if (!response.writableEnded) response.end();
    } finally {
      request.removeListener("aborted", onDisconnect);
      response.removeListener("close", onDisconnect);
      activeRequests -= 1;
    }
  });
  server.once("close", () => {
    serverStopping = true;
  });
  server.requestTimeout = Math.min(config.canvasApiTimeoutMs + 10_000, 310_000);
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  return server;
}
