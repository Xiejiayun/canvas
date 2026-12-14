import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";

import { parseStdioConfig } from "../src/config.js";
import { CANVAS_APP_URI } from "../src/resources.js";
import { serveStdio } from "../src/stdio-transport.js";
import type { CanvasClientPort } from "../src/tools.js";

const message = (id: string | number | undefined, method: string, params?: object) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const tool = (id: number | undefined, name: string, args = {}) => message(id, "tools/call", { name, arguments: args });
const parseLines = (value: string) => value.trim().split("\n").map(line => JSON.parse(line));

async function exchange(chunks: Buffer[], client: Partial<CanvasClientPort> = {}, maxConcurrentRequests = 8) {
  const output: Buffer[] = [];
  const sink = new Writable({ write(chunk, _encoding, done) { output.push(chunk); done(); } });
  await serveStdio(Readable.from(chunks), sink, { client: client as CanvasClientPort, projectId: "test" }, { requestBodyLimitBytes: 256, maxConcurrentRequests });
  return parseLines(Buffer.concat(output).toString("utf8"));
}

test("stdio defaults to local even with credentials present, and project access must be explicitly configured", () => {
  const project = { CANVAS_PROJECT_ID: "project", CANVAS_BASE_URL: "https://example.org/", CANVAS_API_TOKEN: "test-only" };
  const config = parseStdioConfig([], project);
  assert.equal(config.mode, "local");
  assert.equal("token" in config, false);
  const remote = parseStdioConfig(["--read-only", "--project"], project);
  assert.equal(remote.mode, "project");
  assert.equal(remote.baseUrl, "https://example.org");
  assert.equal(remote.readOnly, true);
  assert.throws(() => parseStdioConfig(["--project"], { ...project, CANVAS_API_TOKEN: "" }), /CANVAS_API_TOKEN/u);
  assert.throws(() => parseStdioConfig(["--project"], { ...project, CANVAS_PROJECT_ID: "a/b" }), /CANVAS_PROJECT_ID/u);
  assert.throws(() => parseStdioConfig(["--project"], { ...project, CANVAS_BASE_URL: "http://example.org" }), /HTTPS/u);
  for (const args of [["--remote"], ["--local", "--project"]]) assert.throws(() => parseStdioConfig(args, project), /Usage/u);
  assert.throws(() => parseStdioConfig([], { MCP_MAX_CONCURRENT_REQUESTS: "0" }), /MCP_MAX_CONCURRENT_REQUESTS/u);
});

test("stdio preserves split UTF-8, recovers after oversized or malformed input, and flushes the final frame at EOF", async () => {
  const first = Buffer.from(message("画布", "ping") + "\r\n");
  const split = first.indexOf("画") + 1;
  const responses = await exchange([
    first.subarray(0, split), first.subarray(split), Buffer.alloc(250, 32), Buffer.from("0123456789\n\n"),
    Buffer.from([0xff, 10]), Buffer.from("{\n" + message(4, "ping")),
  ]);
  assert.equal(responses.length, 5);
  assert.deepEqual(responses.filter(item => item.result).map(item => item.id), ["画布", 4]);
  assert.deepEqual(responses.filter(item => item.error).map(item => item.error.code), [-32600, -32700, -32700]);
});

test("a full stdio transport still accepts cancellation and never executes a notification as a write", { timeout: 5000 }, async () => {
  let aborted = false, writes = 0;
  const responses = await exchange([Buffer.from([
    tool(undefined, "delete_canvas", { boardId: "test", confirm: true }),
    tool(1, "list_graphs"), message(1, "ping"), message(2, "ping"),
    message(undefined, "notifications/cancelled", { requestId: 1 }),
  ].join("\n"))], {
    deleteCanvas: async () => { writes++; throw new Error("should not execute"); },
    listGraphs: async (_project, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("cancelled")); }, { once: true });
    }),
  }, 1);
  assert.equal(writes, 0);
  assert.equal(aborted, true);
  assert.deepEqual(responses.map(item => [item.id, item.error.code]), [[1, -32600], [2, -33001]]);
});

test("a real stdio process persists its local canvas, serves the App, and reopens read-only without logging credentials", context => {
  const home = mkdtempSync(join(tmpdir(), "canvas-mcp-stdio-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const canvasId = randomUUID();
  const run = (args: string[], messages: string[]) => {
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/stdio.ts", ...args], {
      cwd: new URL("../", import.meta.url), encoding: "utf8", input: messages.join("\n") + "\n", timeout: 30000,
      env: { ...process.env, CANVAS_MCP_HOME: home, CANVAS_API_TOKEN: "test-value-never-echo", CANVAS_BASE_URL: "not-a-project-url" },
    });
    assert.doesNotMatch(child.stdout + child.stderr, /test-value-never-echo/u);
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    const replies = parseLines(child.stdout);
    assert.equal(replies.length, messages.length);
    return replies.sort((left, right) => left.id - right.id);
  };
  const [creation, resource] = run([], [tool(1, "create_canvas", { canvasId, title: "离线画布" }), message(2, "resources/read", { uri: CANVAS_APP_URI })]);
  assert.equal(creation.result.structuredContent.canvas.canvasId, canvasId);
  assert.match(resource.result.contents[0].text, /ui\/initialize/u);
  const [open, deletion] = run(["--local", "--read-only"], [tool(1, "open_canvas"), tool(2, "delete_canvas", { boardId: canvasId, confirm: true })]);
  assert.equal(open.result.structuredContent.canvases[0].title, "离线画布");
  assert.equal(open.result.structuredContent.readOnly, true);
  assert.equal(deletion.result.structuredContent.error.code, "read_only");
});
