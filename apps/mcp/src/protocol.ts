import { CANVAS_MCP_TOOLS, callCanvasMcpTool, type CanvasMcpToolContext, McpInvalidParamsError } from "./tools.js";

export const MCP_LATEST_PROTOCOL_VERSION = "2025-11-25";
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = new Set([
  MCP_LATEST_PROTOCOL_VERSION,
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
]);

type RequestId = string | number;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: RequestId;
  method: string;
  params?: unknown;
}

interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: RequestId;
  result: unknown;
}

interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: RequestId | null;
  error: { code: number; message: string; data?: unknown };
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export interface McpPayloadResult {
  statusCode: 200 | 202;
  body?: JsonRpcResponse | JsonRpcResponse[];
}

function failure(id: RequestId | null, code: number, message: string, data?: unknown): JsonRpcFailure {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

function request(value: unknown): JsonRpcRequest | JsonRpcFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return failure(null, -32600, "Invalid Request");
  const input = value as Record<string, unknown>;
  const id = typeof input["id"] === "string" || typeof input["id"] === "number" ? input["id"] : undefined;
  if (
    input["jsonrpc"] !== "2.0"
    || typeof input["method"] !== "string"
    || input["method"].length === 0
    || (input["id"] !== undefined && id === undefined)
  ) return failure(id ?? null, -32600, "Invalid Request");
  return {
    jsonrpc: "2.0",
    method: input["method"],
    ...(id === undefined ? {} : { id }),
    ...(input["params"] === undefined ? {} : { params: input["params"] }),
  };
}

function object(value: unknown, label: string, allowed: readonly string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new McpInvalidParamsError(`${label} must be an object.`);
  const input = value as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new McpInvalidParamsError(`${label} contains an unsupported field.`);
  }
  return input;
}

function initialize(params: unknown) {
  const input = object(params, "initialize params", ["protocolVersion", "capabilities", "clientInfo", "_meta"]);
  const requested = input["protocolVersion"];
  if (typeof requested !== "string" || requested.length > 40) throw new McpInvalidParamsError("protocolVersion must be a bounded string.");
  if (typeof input["capabilities"] !== "object" || input["capabilities"] === null || Array.isArray(input["capabilities"])) {
    throw new McpInvalidParamsError("capabilities must be an object.");
  }
  if (typeof input["clientInfo"] !== "object" || input["clientInfo"] === null || Array.isArray(input["clientInfo"])) {
    throw new McpInvalidParamsError("clientInfo must be an object.");
  }
  return {
    protocolVersion: MCP_SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : MCP_LATEST_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "societas-canvas", version: "0.1.0", title: "Societas Canvas MCP" },
    instructions: "Use read tools to inspect durable Project state. Supply explicit idempotency keys and expected versions for mutations; API token scope and current Project role are enforced by Canvas.",
  };
}

async function dispatch(message: JsonRpcRequest, context: CanvasMcpToolContext): Promise<JsonRpcResponse | undefined> {
  const notification = message.id === undefined;
  try {
    let result: unknown;
    switch (message.method) {
      case "initialize":
        result = initialize(message.params);
        break;
      case "notifications/initialized":
      case "notifications/cancelled":
        object(message.params, `${message.method} params`, ["requestId", "reason", "_meta"]);
        return undefined;
      case "ping":
        object(message.params, "ping params", ["_meta"]);
        result = {};
        break;
      case "tools/list": {
        const params = object(message.params, "tools/list params", ["cursor", "_meta"]);
        if (params["cursor"] !== undefined && typeof params["cursor"] !== "string") {
          throw new McpInvalidParamsError("tools/list cursor must be a string when provided.");
        }
        result = { tools: CANVAS_MCP_TOOLS };
        break;
      }
      case "tools/call": {
        const params = object(message.params, "tools/call params", ["name", "arguments", "_meta"]);
        if (typeof params["name"] !== "string" || params["name"].length === 0 || params["name"].length > 128) {
          throw new McpInvalidParamsError("tools/call name must be a bounded non-empty string.");
        }
        result = await callCanvasMcpTool(params["name"], params["arguments"], context);
        break;
      }
      default:
        if (notification) return undefined;
        return failure(message.id!, -32601, "Method not found");
    }
    return notification ? undefined : { jsonrpc: "2.0", id: message.id!, result };
  } catch (error) {
    if (notification) return undefined;
    if (error instanceof McpInvalidParamsError) return failure(message.id!, -32602, "Invalid params", { message: error.message });
    return failure(message.id!, -32603, "Internal error");
  }
}

export async function handleMcpPayload(payload: unknown, context: CanvasMcpToolContext): Promise<McpPayloadResult> {
  const batch = Array.isArray(payload);
  if (batch && payload.length === 0) return { statusCode: 200, body: failure(null, -32600, "Invalid Request") };
  if (batch && payload.length > 64) return { statusCode: 200, body: failure(null, -32600, "JSON-RPC batch exceeds 64 entries") };
  const inputs = batch ? payload : [payload];
  const responses: JsonRpcResponse[] = [];
  for (const input of inputs) {
    const parsed = request(input);
    if ("error" in parsed) responses.push(parsed);
    else {
      const response = await dispatch(parsed, context);
      if (response !== undefined) responses.push(response);
    }
  }
  if (responses.length === 0) return { statusCode: 202 };
  return { statusCode: 200, body: batch ? responses : responses[0]! };
}
