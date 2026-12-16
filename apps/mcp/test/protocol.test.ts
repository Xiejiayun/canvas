import assert from "node:assert/strict";
import test from "node:test";

import type { CanvasClientPort } from "../src/tools.js";
import { handleMcpPayload, MCP_HANDSHAKE_VERSION, MCP_LATEST_PROTOCOL_VERSION } from "../src/protocol.js";
import { CANVAS_APP_URI } from "../src/resources.js";

const client = new Proxy({}, {
  get(_target, property) {
    return async () => ({ schemaVersion: 1, method: String(property) });
  },
}) as CanvasClientPort;
const context = { client, projectId: "project-1" };

test("negotiates initialize and advertises tools and static resources", async () => {
  const response = await handleMcpPayload({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  }, context);
  assert.equal(response.statusCode, 200);
  const body = response.body as { result: { protocolVersion: string; capabilities: unknown; serverInfo: { name: string } } };
  assert.equal(body.result.protocolVersion, MCP_HANDSHAKE_VERSION);
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } });
  assert.equal(body.result.serverInfo.name, "societas-canvas");
});

test("per-request clients can discover Canvas or call tools directly without initialize", async () => {
  const version = "io.modelcontextprotocol/protocolVersion";
  const _meta = { [version]: MCP_LATEST_PROTOCOL_VERSION, "io.modelcontextprotocol/clientCapabilities": {} };
  const send = async (method: string, params: object) => (await handleMcpPayload({ jsonrpc: "2.0", id: 5, method, params }, context)).body as {
    result?: { supportedVersions: string[]; tools: unknown[]; resultType: string; _meta: Record<string, { name: string }> }; error?: { code: number; data: { requested: string; supported: string[] } };
  };
  const discovery = await send("server/discover", { _meta });
  assert.deepEqual(discovery.result?.supportedVersions.slice(0, 2), ["2026-07-28", "2025-11-25"]);
  assert.equal(discovery.result?.resultType, "complete");
  assert.equal(discovery.result?._meta["io.modelcontextprotocol/serverInfo"]?.name, "societas-canvas");
  assert.equal((await send("tools/list", { _meta })).result?.tools.length, 49);
  const newer = await send("tools/call", { _meta: { ..._meta, [version]: "2099-01-01" }, name: "list_graphs" });
  assert.equal(newer.error?.code, -32022);
  assert.deepEqual(newer.error?.data.supported, discovery.result?.supportedVersions);
  assert.equal(newer.error?.data.requested, "2099-01-01");
  assert.equal((await send("tools/list", { _meta: { [version]: MCP_LATEST_PROTOCOL_VERSION } })).error?.code, -32602);
  assert.equal((await send("resources/read", { _meta, uri: "canvas://missing" })).error?.code, -32602);
});

test("lists tools, calls tools, and acknowledges notifications without a body", async () => {
  const listed = await handleMcpPayload({ jsonrpc: "2.0", id: "list", method: "tools/list", params: {} }, context);
  const listBody = listed.body as { result: { tools: unknown[] } };
  assert.equal(listBody.result.tools.length, 49);

  const called = await handleMcpPayload({ jsonrpc: "2.0", id: "call", method: "tools/call", params: { name: "list_graphs", arguments: {} } }, context);
  const callBody = called.body as { result: { content: Array<{ text: string }> } };
  assert.deepEqual(JSON.parse(callBody.result.content[0]!.text), { schemaVersion: 1, method: "listGraphs" });

  const initialized = await handleMcpPayload({ jsonrpc: "2.0", method: "notifications/initialized" }, context);
  assert.deepEqual(initialized, { statusCode: 202 });
});

test("returns JSON-RPC errors for invalid requests, params, methods, and empty batches", async () => {
  const invalid = await handleMcpPayload({ jsonrpc: "1.0", id: 1, method: "ping" }, context);
  assert.equal((invalid.body as { error: { code: number } }).error.code, -32600);
  const params = await handleMcpPayload({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_graph", arguments: {} } }, context);
  assert.equal((params.body as { error: { code: number } }).error.code, -32602);
  const missing = await handleMcpPayload({ jsonrpc: "2.0", id: 3, method: "resources/subscribe" }, context);
  assert.equal((missing.body as { error: { code: number } }).error.code, -32601);
  const empty = await handleMcpPayload([], context);
  assert.equal((empty.body as { error: { code: number } }).error.code, -32600);
});

test("publishes the self-contained MCP App and resolves only scoped resources", async () => {
  const send = async (method: string, params = {}) => {
    const response = await handleMcpPayload({ jsonrpc: "2.0", id: 1, method, params }, context);
    return response.body as { result?: { contents?: Array<{ text: string }>; resources?: Array<{ uri: string; mimeType: string }>; resourceTemplates?: unknown[] }; error?: { code: number } };
  };
  const listed = (await send("resources/list")).result!.resources!;
  assert.equal(listed[0]?.uri, CANVAS_APP_URI);
  assert.equal(listed[0]?.mimeType, "text/html;profile=mcp-app");
  assert.equal((await send("resources/templates/list")).result?.resourceTemplates?.length, 2);
  const html = (await send("resources/read", { uri: CANVAS_APP_URI })).result!.contents![0]!.text;
  assert.match(html, /ui\/initialize/u);
  assert.doesNotMatch(html, /<script src=|\/\*SCRIPT\*\/|\/\*STYLE\*\//u);
  for (const [uri, method] of [["canvas://boards/one", "getCanvas"], ["canvas://artifacts/a/revisions/r", "getResourceRevision"]]) {
    const text = (await send("resources/read", { uri })).result!.contents![0]!.text;
    assert.equal(JSON.parse(text).method, method);
  }
  for (const uri of ["canvas://boards/..", "canvas://boards/%2f", "canvas://boards/%zz"]) {
    assert.equal((await send("resources/read", { uri })).error?.code, -32602);
  }
  assert.equal((await send("resources/read", { uri: "file:///elsewhere" })).error?.code, -32002);
});

test("notifications never perform writes, even with a tools/call method", async () => {
  let writes = 0;
  const recorder = { deleteCanvas: async () => { writes++; } } as unknown as CanvasClientPort;
  const response = await handleMcpPayload({ jsonrpc: "2.0", method: "tools/call", params: { name: "delete_canvas", arguments: { boardId: "example", confirm: true } } }, { ...context, client: recorder });
  assert.deepEqual(response, { statusCode: 202 });
  assert.equal(writes, 0);
});

test("supports JSON-RPC batches while suppressing notification responses", async () => {
  const response = await handleMcpPayload([
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { nope: true },
  ], context);
  assert.equal(response.statusCode, 200);
  const body = response.body as Array<{ id: number | null }>;
  assert.deepEqual(body.map((item) => item.id), [1, null]);
});
