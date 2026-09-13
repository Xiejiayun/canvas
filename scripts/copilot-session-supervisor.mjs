import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { chown, mkdir } from "node:fs/promises";

const ROOT = "/workspace";
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;
const commands = new Map();
let sessionKey;
let busy = false;

function sameKey(value) {
  if (typeof value !== "string" || sessionKey === undefined) return false;
  const actual = Buffer.from(value), expected = Buffer.from(sessionKey);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function active() { return [...commands.values()].some((command) => !command.done); }
function wait(command, milliseconds) {
  if (command.done || milliseconds === 0) return Promise.resolve();
  return new Promise((resolveWait) => {
    const timer = setTimeout(resolveWait, milliseconds);
    command.finished.then(() => { clearTimeout(timer); resolveWait(); });
  });
}
function number(value, fallback, maximum) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) throw new Error("Invalid wait or timeout.");
  return value;
}
function find(args) {
  if (typeof args.shellId !== "string" || !commands.has(args.shellId)) throw new Error("Unknown shellId for this session.");
  return commands.get(args.shellId);
}
function kill(command) {
  if (!command.done && command.child.pid !== undefined) {
    try { process.kill(-command.child.pid, "SIGKILL"); } catch { /* Already exited. */ }
  }
}
async function report(command, delay = 0) {
  await wait(command, delay);
  const output = command.output.subarray(Math.max(0, command.cursor - command.dropped)).toString("utf8");
  const truncated = command.cursor < command.dropped;
  command.cursor = command.dropped + command.output.length;
  return {
    resultType: command.done && (command.exitCode !== 0 || command.timedOut) ? "failure" : "success",
    textResultForLlm: JSON.stringify({ shellId: command.id, status: command.done ? (command.timedOut ? "timed-out" : "completed") : "running", exitCode: command.exitCode, output, truncated, cwd: ROOT }),
  };
}

async function tool(name, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be an object.");
  if (name === "canvas_bash") {
    if (typeof args.command !== "string" || !args.command.trim() || args.command.length > 64000) throw new Error("A bounded shell command is required.");
    if (args.detach === true || (args.mode !== undefined && !["sync", "async"].includes(args.mode))) throw new Error("Only attached sync or async commands are allowed.");
    if (active()) throw new Error("A command is already running.");
    if (commands.size >= 64) throw new Error("This session reached its command limit.");
    const timeout = Math.max(1000, number(args.timeout, 120000, 300000));
    const delay = args.mode === "async" ? 0 : number(args.initial_wait, 2, 20) * 1000;
    // The HTTP supervisor owns incoming authorization headers. Commands use a
    // different UID, no capabilities, no-new-privileges, and a fixed environment.
    const child = spawn("/usr/bin/setpriv", ["--reuid=1000", "--regid=1000", "--clear-groups", "--no-new-privs", "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all", "/bin/bash", "--noprofile", "--norc", "-c", args.command], {
      cwd: ROOT, detached: true, stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp/canvas-home", TMPDIR: "/tmp", LANG: "C.UTF-8", TERM: "dumb" },
    });
    let finish;
    const finished = new Promise((resolveFinished) => { finish = resolveFinished; });
    const command = { id: randomUUID(), command: args.command.slice(0, 200), child, output: Buffer.alloc(0), dropped: 0, cursor: 0, exitCode: null, done: false, timedOut: false, finished };
    commands.set(command.id, command);
    const append = (chunk) => {
      command.output = Buffer.concat([command.output, chunk]);
      if (command.output.length > MAX_OUTPUT) { const excess = command.output.length - MAX_OUTPUT; command.dropped += excess; command.output = command.output.subarray(excess); }
    };
    child.stdout.on("data", append); child.stderr.on("data", append); child.stdin.on("error", () => {});
    child.on("error", () => append(Buffer.from("Unable to start the isolated command.")));
    const timer = setTimeout(() => { command.timedOut = true; kill(command); }, timeout);
    child.on("exit", () => kill(command));
    child.on("close", (code) => { command.done = true; command.exitCode = code ?? 1; clearTimeout(timer); kill(command); finish(); });
    return report(command, delay);
  }
  if (name === "canvas_list_bash") return { resultType: "success", textResultForLlm: JSON.stringify({ shells: [...commands.values()].map((command) => ({ shellId: command.id, command: command.command, status: command.done ? "completed" : "running", exitCode: command.exitCode })) }) };
  const command = find(args);
  if (name === "canvas_read_bash") return report(command, number(args.delay, 0, 20) * 1000);
  if (name === "canvas_write_bash") {
    if (command.done) throw new Error("The command has completed.");
    const chars = args.chars ?? "";
    if (typeof chars !== "string" || chars.length > 8192) throw new Error("Command input exceeds its limit.");
    command.child.stdin.write(chars);
    if (args.closeStdin === true) command.child.stdin.end();
    return report(command, 100);
  }
  if (name === "canvas_stop_bash") { kill(command); await wait(command, 3000); if (!command.done) throw new Error("Command could not be stopped."); return report(command); }
  throw new Error("Unknown shell tool.");
}

async function workspaceProcess(operation, value) {
  if (active()) throw new Error("Wait for the command before accessing files.");
  return new Promise((resolveOperation, reject) => {
    const child = spawn("/usr/bin/setpriv", ["--reuid=1000", "--regid=1000", "--clear-groups", "--no-new-privs", "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all", "/usr/local/bin/node", "/opt/canvas/workspace.mjs", operation], { cwd: ROOT, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp/canvas-home", TMPDIR: "/tmp" } });
    const chunks = []; let bytes = 0;
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* Helper already exited. */ } reject(new Error("Workspace transfer timed out.")); }, 15000);
    child.stdout.on("data", chunk => { bytes += chunk.length; if (bytes > MAX_BYTES * 2) { child.kill(); reject(new Error("Workspace transfer exceeds its limit.")); } else chunks.push(chunk); });
    child.stderr.resume(); child.stdin.on("error", () => {}); child.on("error", () => reject(new Error("Workspace transfer unavailable.")));
    child.on("close", code => { clearTimeout(timer); if (code !== 0) reject(new Error("Unsupported or oversized workspace transfer.")); else { try { resolveOperation(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new Error("Invalid workspace transfer.")); } } });
    child.stdin.end(value === undefined ? undefined : JSON.stringify(value));
  });
}
async function workspace() { return workspaceProcess("download"); }
async function upload(files) { return workspaceProcess("upload", files); }

async function body(request) {
  let length = 0; const chunks = [];
  for await (const chunk of request) { length += chunk.length; if (length > MAX_BYTES * 2) throw new Error("Request too large."); chunks.push(chunk); }
  return chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function send(response, status, value) { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); response.end(JSON.stringify(value)); }

await mkdir(ROOT, { recursive: true }); await chown(ROOT, 1000, 1000);
await mkdir("/tmp/canvas-home", { recursive: true }); await chown("/tmp/canvas-home", 1000, 1000);
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (request.method === "GET" && path === "/health") return send(response, 200, { status: "ok" });
  const key = request.headers["x-canvas-session"];
  if (request.method === "POST" && path === "/v1/session" && sessionKey === undefined && typeof key === "string" && /^[a-f0-9-]{36}$/u.test(key)) sessionKey = key;
  if (!sameKey(key)) return send(response, 403, { error: "Session access denied." });
  if (busy) return send(response, 409, { error: "A session operation is in progress." });
  busy = true;
  try {
    if (request.method === "POST" && path === "/v1/session") return send(response, 200, { status: "ready" });
    if (request.method === "GET" && path === "/v1/status") return send(response, 200, { running: active() });
    if (request.method === "GET" && path === "/v1/workspace") return send(response, 200, await workspace());
    if (request.method === "PUT" && path === "/v1/workspace") { await upload(await body(request)); return send(response, 200, { status: "synchronized" }); }
    if (request.method === "POST" && /^\/v1\/tools\/canvas_(?:bash|read_bash|write_bash|stop_bash|list_bash)$/u.test(path)) return send(response, 200, await tool(path.split("/").at(-1), await body(request)));
    return send(response, 404, { error: "Unknown session route." });
  } catch (error) {
    send(response, 422, { error: error instanceof Error ? error.message : "Session operation failed." });
  } finally { busy = false; }
});
server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.maxHeadersCount = 32;
server.listen(Number(process.env.PORT ?? "8080"), "0.0.0.0");
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { for (const command of commands.values()) kill(command); server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 3000).unref(); });
/* global Buffer, process, setTimeout, clearTimeout, URL */
