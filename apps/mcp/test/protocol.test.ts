import assert from "node:assert/strict";
import test from "node:test";

import type { CanvasClientPort } from "../src/tools.js";
import { handleMcpPayload, MCP_LATEST_PROTOCOL_VERSION } from "../src/protocol.js";

const client = new Proxy({}, {
  get(_target, property) {
    return async () => ({ schemaVersion: 1, method: String(property) });
  },
}) as CanvasClientPort;
const context = { client, projectId: "project-1" };

test("negotiates initialize and advertises only the tools capability", async () => {
  const response = await handleMcpPayload({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  }, context);
  assert.equal(response.statusCode, 200);
  const body = response.body as { result: { protocolVersion: string; capabilities: unknown; serverInfo: { name: string } } };
  assert.equal(body.result.protocolVersion, MCP_LATEST_PROTOCOL_VERSION);
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(body.result.serverInfo.name, "societas-canvas");
});

test("lists tools, calls tools, and acknowledges notifications without a body", async () => {
  const listed = await handleMcpPayload({ jsonrpc: "2.0", id: "list", method: "tools/list", params: {} }, context);
  const listBody = listed.body as { result: { tools: unknown[] } };
  assert.equal(listBody.result.tools.length, 24);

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
  const missing = await handleMcpPayload({ jsonrpc: "2.0", id: 3, method: "resources/list" }, context);
  assert.equal((missing.body as { error: { code: number } }).error.code, -32601);
  const empty = await handleMcpPayload([], context);
  assert.equal((empty.body as { error: { code: number } }).error.code, -32600);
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
