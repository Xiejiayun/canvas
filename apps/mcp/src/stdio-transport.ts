import { once } from "node:events";
import type { Readable, Writable } from "node:stream";
import { handleMcpPayload } from "./protocol.js";
import type { CanvasMcpToolContext } from "./tools.js";

async function* frames(input: Readable, limit: number) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const raw of input) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      length += part.length;
      if (length <= limit) parts.push(part);
      if (newline < 0) break;
      if (length) yield length > limit ? null : Buffer.concat(parts, length);
      start = newline + 1;
      length = 0;
      parts.length = 0;
    }
  }
  if (length) yield length > limit ? null : Buffer.concat(parts, length);
}

export async function serveStdio(input: Readable, output: Writable, context: CanvasMcpToolContext, limits: { requestBodyLimitBytes: number; maxConcurrentRequests: number }) {
  const active = new Map<string | number, AbortController>();
  const pending = new Set<Promise<void>>();
  const send = async (value: unknown) => {
    if (!output.write(`${JSON.stringify(value)}\n`)) await once(output, "drain");
  };
  const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const frame of frames(input, limits.requestBodyLimitBytes)) {
    if (frame === null) { await fail(null, -32600, "Message exceeds MCP_BODY_LIMIT_BYTES"); continue; }
    let message;
    try { message = JSON.parse(decoder.decode(frame)); }
    catch { await fail(null, -32700, "Parse error"); continue; }
    if (message?.jsonrpc === "2.0" && message.id === undefined && typeof message.method === "string" && message.method.length) {
      if (message.method === "notifications/cancelled") active.get(message.params?.requestId)?.abort();
      continue;
    }
    const id = typeof message?.id === "number" || typeof message?.id === "string" ? message.id : undefined;
    if (id !== undefined && active.has(id)) { await fail(id, -32600, "Request ID is in use"); continue; }
    if (pending.size >= limits.maxConcurrentRequests) { await fail(id ?? null, -33001, "MCP capacity exceeded; retry later."); continue; }
    const controller = new AbortController();
    if (id !== undefined && message.method !== "initialize") active.set(id, controller);
    const task = handleMcpPayload(message, { ...context, signal: controller.signal }).then(async response => {
      if (!controller.signal.aborted && response.body !== undefined) await send(response.body);
    }).finally(() => {
      if (id !== undefined) active.delete(id);
      pending.delete(task);
    });
    pending.add(task);
  }
  await Promise.all(pending);
}
