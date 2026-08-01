import assert from "node:assert/strict";
import { request as httpRequest, type Server } from "node:http";
import test from "node:test";

import { CanvasApiError, type CanvasClientOptions } from "@societas/canvas-sdk";

import type { McpRuntimeConfig } from "../src/config.js";
import { createMcpHttpServer } from "../src/server.js";
import type { CanvasClientPort } from "../src/tools.js";

const TOKEN = `canvas_pat_${"a".repeat(43)}`;

function config(overrides: Partial<McpRuntimeConfig> = {}): McpRuntimeConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 3100,
    canvasBaseUrl: "http://127.0.0.1:3000",
    canvasApiTimeoutMs: 1_000,
    maxExportBytes: 1_024,
    requestBodyLimitBytes: 1_024,
    maxConcurrentRequests: 4,
    allowedHosts: new Set(["127.0.0.1"]),
    allowedOrigins: new Set(["https://agent.example"]),
    ...overrides,
  };
}

function client(listGraphs: () => Promise<unknown> = async () => ({ schemaVersion: 1, graphs: [] })): CanvasClientPort {
  return new Proxy({}, {
    get(_target, property) {
      if (property === "listGraphs") return listGraphs;
      return async () => ({ schemaVersion: 1, method: String(property) });
    },
  }) as CanvasClientPort;
}

interface HttpResult {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
}

async function send(port: number, body: string | Buffer, headers: Record<string, string> = {}, path = "/mcp/projects/project-1", method = "POST"): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      path,
      method,
      headers: {
        host: `127.0.0.1:${port}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        authorization: `Bearer ${TOKEN}`,
        ...headers,
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ statusCode: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.once("error", reject);
    request.end(body);
  });
}

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
});

test("authenticates stateless MCP requests against the exact Project", async () => {
  const options: CanvasClientOptions[] = [];
  const server = createMcpHttpServer(config(), { createCanvasClient: (input) => { options.push(input); return client(); } });
  const port = await listen(server);
  try {
    const missing = await send(port, initialize, { authorization: "" });
    assert.equal(missing.statusCode, 401);
    assert.match(String(missing.headers["www-authenticate"]), /invalid_token/u);

    const response = await send(port, initialize);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["mcp-protocol-version"], "2025-11-25");
    const body = JSON.parse(response.body) as { result: { serverInfo: { name: string } } };
    assert.equal(body.result.serverInfo.name, "societas-canvas");
    assert.equal(options.length, 1);
    assert.equal(options[0]?.baseUrl, "http://127.0.0.1:3000");
    assert.equal(options[0]?.token, TOKEN);
  } finally {
    await close(server);
  }
});

test("enforces host, origin, media type, protocol version, method, and body bounds", async () => {
  const server = createMcpHttpServer(config({ requestBodyLimitBytes: 64 }), { createCanvasClient: () => client() });
  const port = await listen(server);
  try {
    assert.equal((await send(port, initialize, { host: "evil.example" })).statusCode, 421);
    assert.equal((await send(port, initialize, { origin: "https://evil.example" })).statusCode, 403);
    assert.equal((await send(port, initialize, { "content-type": "text/plain" })).statusCode, 415);
    assert.equal((await send(port, initialize, { "mcp-protocol-version": "2099-01-01" })).statusCode, 400);
    assert.equal((await send(port, "", {}, "/mcp/projects/project-1", "GET")).statusCode, 405);
    assert.equal((await send(port, JSON.stringify({ value: "x".repeat(100) }))).statusCode, 413);
    assert.equal((await send(port, Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]))).statusCode, 400);
  } finally {
    await close(server);
  }
});

test("maps revoked and cross-Project credentials without exposing API detail", async () => {
  let failure: CanvasApiError = new CanvasApiError(401, "invalid_api_token", "secret detail");
  const server = createMcpHttpServer(config(), { createCanvasClient: () => client(async () => { throw failure; }) });
  const port = await listen(server);
  try {
    const revoked = await send(port, initialize);
    assert.equal(revoked.statusCode, 401);
    assert.equal(revoked.body.includes("secret detail"), false);
    failure = new CanvasApiError(404, "resource_not_found", "hidden project");
    const hidden = await send(port, initialize);
    assert.equal(hidden.statusCode, 404);
    assert.equal(hidden.body, JSON.stringify({ error: "project_not_found" }));
  } finally {
    await close(server);
  }
});

test("serves health and executes tools through independent authenticated requests", async () => {
  let reads = 0;
  const server = createMcpHttpServer(config(), { createCanvasClient: () => client(async () => ({ schemaVersion: 1, graphs: [], read: ++reads })) });
  const port = await listen(server);
  try {
    const health = await send(port, "", { authorization: "" }, "/health", "GET");
    assert.deepEqual(JSON.parse(health.body), { status: "ok" });
    const called = await send(port, JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_graphs", arguments: {} } }));
    assert.equal(called.statusCode, 200);
    const body = JSON.parse(called.body) as { result: { content: Array<{ text: string }> } };
    assert.deepEqual(JSON.parse(body.result.content[0]!.text), { schemaVersion: 1, graphs: [], read: 2 });
  } finally {
    await close(server);
  }
});
