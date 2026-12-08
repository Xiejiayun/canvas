import { randomUUID } from "node:crypto";
import type { Tool, ToolResultObject } from "@github/copilot-sdk";
import type { CopilotShellToolsOptions } from "./copilot-shell-tools.js";
import { applyShellWorkspace, parseShellWorkspace, readShellWorkspace, type ShellWorkspace } from "./copilot-shell-workspace.js";

const API_VERSION = "2025-02-02-preview";
const AUDIENCE = "https://dynamicsessions.io";
const MAX_RESPONSE = 32 * 1024 * 1024;
const TOOL_NAMES = ["canvas_bash", "canvas_read_bash", "canvas_write_bash", "canvas_stop_bash", "canvas_list_bash"];

export interface SessionPoolTransportOptions {
  endpoint?: string;
  /** Trusted host injection points for local protocol verification. */
  request?: typeof fetch;
  getToken?: () => Promise<string>;
}

function endpoint(value: string | undefined): URL {
  if (!value?.trim()) throw new Error("Azure session pool endpoint is required.");
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".azurecontainerapps.io") || (url.port !== "" && url.port !== "443") || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Azure session pool must use its configured HTTPS management origin.");
  return url;
}

const TOKEN_REFRESH_LEAD_MS = 60_000;
const cachedIdentityTokens = new Map<string, { token: string; refreshAtMs: number }>();

export function clearSessionPoolIdentityTokenCache(): void {
  cachedIdentityTokens.clear();
}

function parseTokenExpiryMs(payload: Record<string, unknown>, nowMs: number): number | undefined {
  const rawExpiresOn = payload["expires_on"];
  if (typeof rawExpiresOn === "number" && Number.isFinite(rawExpiresOn)) {
    return rawExpiresOn > 1_000_000_000_000 ? rawExpiresOn : rawExpiresOn * 1_000;
  }
  if (typeof rawExpiresOn === "string" && rawExpiresOn.trim().length > 0) {
    const trimmed = rawExpiresOn.trim();
    if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric)) return numeric > 1_000_000_000_000 ? numeric : numeric * 1_000;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  const rawExpiresIn = payload["expires_in"];
  const expiresInSeconds = typeof rawExpiresIn === "number"
    ? rawExpiresIn
    : typeof rawExpiresIn === "string" && /^\d+(?:\.\d+)?$/u.test(rawExpiresIn.trim())
      ? Number(rawExpiresIn.trim())
      : undefined;
  if (expiresInSeconds !== undefined && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0) {
    return nowMs + expiresInSeconds * 1_000;
  }
  return undefined;
}

export async function getSessionPoolIdentityToken(
  environment: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<string> {
  const address = environment["IDENTITY_ENDPOINT"], header = environment["IDENTITY_HEADER"];
  if (!address || !header) throw new Error("Azure session execution requires the Product's managed identity endpoint.");
  const url = new URL(address);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "169.254.169.254", "169.254.170.2"].includes(url.hostname) || url.username || url.password || url.hash) throw new Error("Managed identity endpoint is invalid.");
  url.searchParams.set("api-version", "2019-08-01"); url.searchParams.set("resource", AUDIENCE);
  const clientId = environment["CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID"];
  if (clientId) { if (!/^[a-f0-9-]{36}$/iu.test(clientId)) throw new Error("Managed identity client ID is invalid."); url.searchParams.set("client_id", clientId); }
  const cacheKey = `${url.toString()}\0${header}`;
  const currentMs = now();
  const cached = cachedIdentityTokens.get(cacheKey);
  if (cached !== undefined && currentMs < cached.refreshAtMs) {
    return cached.token;
  }
  const response = await request(url, { headers: { "X-IDENTITY-HEADER": header }, signal: AbortSignal.timeout(10000), redirect: "error" });
  if (!response.ok) throw new Error("Managed identity could not authorize Azure session execution.");
  const value: unknown = await response.json();
  const payload = typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
  const token = payload?.["access_token"];
  if (typeof token !== "string" || token.length < 16 || token.length > 32768 || /[\r\n]/u.test(token)) throw new Error("Managed identity returned an invalid session token.");
  const expiresAtMs = payload === undefined ? undefined : parseTokenExpiryMs(payload, currentMs);
  if (expiresAtMs !== undefined) {
    const refreshAtMs = expiresAtMs - TOKEN_REFRESH_LEAD_MS;
    if (refreshAtMs > currentMs) {
      if (cachedIdentityTokens.size >= 16) cachedIdentityTokens.clear();
      cachedIdentityTokens.set(cacheKey, { token, refreshAtMs });
    } else {
      cachedIdentityTokens.delete(cacheKey);
    }
  }
  return token;
}

function failure(message: string): ToolResultObject { return { resultType: "failure", textResultForLlm: JSON.stringify({ error: message }) }; }
function missingSession(response: { status: number; body: unknown }): boolean {
  const error = typeof response.body === "object" && response.body !== null ? (response.body as { error?: { code?: string } }).error : undefined;
  return response.status === 404 || (response.status === 400 && error?.code === "SessionWithIdentifierNotFound");
}

/** Azure's pool router assigns each generation its own Hyper-V session. */
export function createSessionPoolShellTools(options: CopilotShellToolsOptions, transport: SessionPoolTransportOptions = {}): { tools: Tool[]; toolNames: string[]; beforeWorkspaceAccess(): Promise<void>; settle(): Promise<void>; close(): Promise<void> } {
  const origin = endpoint(transport.endpoint ?? process.env["CANVAS_COPILOT_SESSION_POOL_ENDPOINT"]);
  const identifier = randomUUID(), request = transport.request ?? fetch, getToken = transport.getToken ?? getSessionPoolIdentityToken;
  let initialized: Promise<void> | undefined;
  let allocationAttempted = false, dirty = false, closed = false, busy = false;
  let baseline: ShellWorkspace = Object.create(null) as ShellWorkspace;
  let closing: Promise<void> | undefined;
  let currentOperation = Promise.resolve();
  let settling: Promise<void> | undefined;

  function beginOperation(): () => void {
    busy = true;
    let finished!: () => void;
    currentOperation = new Promise<void>((resolveOperation) => { finished = resolveOperation; });
    return () => { busy = false; finished(); };
  }

  async function call(path: string, method: string, value?: unknown, cleanup = false): Promise<{ status: number; body: unknown }> {
    if (!cleanup) { options.signal.throwIfAborted(); if (closed) throw new Error("Azure shell session is closed."); }
    const url = new URL(path, origin);
    url.searchParams.set("identifier", identifier); url.searchParams.set("api-version", API_VERSION);
    const token = await getToken();
    if (!cleanup) options.signal.throwIfAborted();
    if (path === "/v1/session") allocationAttempted = true;
    const response = await request(url, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-canvas-session": identifier }, ...(value === undefined ? {} : { body: JSON.stringify(value) }), redirect: "error", signal: cleanup ? AbortSignal.timeout(15000) : AbortSignal.any([options.signal, AbortSignal.timeout(30000)]) });
    const chunks: Uint8Array[] = []; let bytes = 0;
    if (response.body !== null) {
      const reader = response.body.getReader();
      try { for (;;) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.length; if (bytes > MAX_RESPONSE) { await reader.cancel(); throw new Error("Azure shell response exceeded its limit."); } chunks.push(chunk.value); } }
      finally { reader.releaseLock(); }
    }
    const content = Buffer.concat(chunks).toString("utf8"); let body: unknown = {};
    try { body = content ? JSON.parse(content) : {}; } catch { /* StopSession may acknowledge with plain text. */ }
    if (!response.ok && !cleanup) throw new Error(response.status === 403 ? "Azure shell session access was denied." : "Azure shell operation failed. Check the session pool and its managed identity role.");
    return { status: response.status, body };
  }
  async function ready(): Promise<void> { initialized ??= (async () => { await call("/v1/session", "POST"); })(); await initialized; }
  async function synchronize(): Promise<void> {
    if (initialized === undefined) return;
    await initialized;
    const state = (await call("/v1/status", "GET")).body;
    if (typeof state !== "object" || state === null || typeof (state as { running?: unknown }).running !== "boolean") throw new Error("Azure shell returned an invalid status.");
    if ((state as { running: boolean }).running) throw new Error("Wait for the running shell before accessing workspace files.");
    if (dirty) { const downloaded = parseShellWorkspace((await call("/v1/workspace", "GET")).body); await applyShellWorkspace(options.directory, baseline, downloaded); baseline = downloaded; dirty = false; }
  }
  async function beforeWorkspaceAccess(): Promise<void> {
    options.signal.throwIfAborted();
    if (closed || busy || settling !== undefined) throw new Error("Wait for the current shell operation before accessing workspace files.");
    const finishOperation = beginOperation();
    try { await synchronize(); } finally { finishOperation(); }
  }
  async function settle(): Promise<void> {
    if (settling !== undefined) return settling;
    settling = (async () => {
      await currentOperation;
      options.signal.throwIfAborted();
      if (closed) throw new Error("Azure shell session is closed.");
      if (initialized === undefined) return;
      const finishOperation = beginOperation();
      try {
        await initialized;
        const value = (await call("/v1/tools/canvas_list_bash", "POST", {})).body as Partial<ToolResultObject> | null;
        if (value?.resultType !== "success" || typeof value.textResultForLlm !== "string") throw new Error("Azure shell returned an invalid command list.");
        const listing = JSON.parse(value.textResultForLlm) as { shells?: Array<{ shellId?: unknown; status?: unknown }> } | null;
        if (!Array.isArray(listing?.shells) || listing.shells.length > 64) throw new Error("Azure shell returned an invalid command list.");
        for (const shell of listing.shells) {
          if (shell === null || typeof shell !== "object" || typeof shell.shellId !== "string" || !shell.shellId || shell.shellId.length > 200 || (shell.status !== "running" && shell.status !== "completed")) throw new Error("Azure shell returned an invalid command list.");
          if (shell.status === "running") await call("/v1/tools/canvas_stop_bash", "POST", { shellId: shell.shellId });
        }
        // Status is authoritative: a stop response alone does not prove commands ended.
        await synchronize();
        options.signal.throwIfAborted();
        if (closed) throw new Error("Azure shell session is closed.");
      } finally { finishOperation(); }
    })();
    try { await settling; } finally { settling = undefined; }
  }
  const id = { type: "string", description: "The shellId returned by canvas_bash." };
  const schemas: Record<string, { properties: Record<string, unknown>; required: string[] }> = {
    canvas_bash: { properties: { command: { type: "string" }, description: { type: "string" }, mode: { type: "string", enum: ["sync", "async"] }, initial_wait: { type: "number", minimum: 0, maximum: 20 }, timeout: { type: "number", minimum: 1000, maximum: 300000 }, detach: { type: "boolean" } }, required: ["command"] },
    canvas_read_bash: { properties: { shellId: id, delay: { type: "number", minimum: 0, maximum: 20 } }, required: ["shellId"] },
    canvas_write_bash: { properties: { shellId: id, chars: { type: "string" }, closeStdin: { type: "boolean" } }, required: ["shellId"] },
    canvas_stop_bash: { properties: { shellId: id }, required: ["shellId"] }, canvas_list_bash: { properties: {}, required: [] },
  };
  const tools: Tool[] = TOOL_NAMES.map((name) => ({
    name, description: name === "canvas_bash" ? "Run Bash, Node.js or Python in this generation's isolated Linux session at /workspace. No network, host files or credentials. Files synchronize on completion. Use async and canvas_read_bash/canvas_write_bash for interactive commands; one command runs at a time." : `${name}: control this generation's isolated Bash commands. Read returns new output and status; write sends stdin; stop terminates the process group; list shows command IDs.`,
    parameters: { type: "object", additionalProperties: false, ...schemas[name]! },
    handler: async (args: unknown) => {
      if (busy || settling !== undefined) return failure("Another shell operation is in progress.");
      const finishOperation = beginOperation();
      try {
        options.signal.throwIfAborted(); if (closed) throw new Error("Azure shell session is closed.");
        if (name === "canvas_bash") { await ready(); await synchronize(); baseline = await readShellWorkspace(options.directory); await call("/v1/workspace", "PUT", baseline); dirty = true; }
        else if (initialized === undefined) { if (name === "canvas_list_bash") return { resultType: "success", textResultForLlm: JSON.stringify({ shells: [] }) }; throw new Error("No shell has started in this generation."); }
        const value = (await call(`/v1/tools/${name}`, "POST", args)).body;
        if (typeof value !== "object" || value === null) throw new Error("Azure shell returned an invalid tool result.");
        const result = value as ToolResultObject;
        if (!["success", "failure"].includes(result.resultType) || typeof result.textResultForLlm !== "string" || result.textResultForLlm.length > 128 * 1024) throw new Error("Azure shell returned an invalid tool result.");
        const output = JSON.parse(result.textResultForLlm) as { status?: string };
        if (output.status === "completed" || output.status === "timed-out") await synchronize(); return result;
      } catch (error) { return failure(error instanceof Error ? error.message : "Azure shell operation failed."); }
      finally { finishOperation(); }
    },
  }));
  async function close(): Promise<void> {
    if (closing !== undefined) return closing; closed = true; options.signal.removeEventListener("abort", abort);
    closing = (async () => {
      await initialized?.catch(() => {}); if (!allocationAttempted) return;
      const stopped = await call("/.management/stopSession", "POST", undefined, true);
      if ((stopped.status < 200 || stopped.status >= 300) && !missingSession(stopped)) throw new Error("Azure shell session termination was not confirmed.");
      const state = await call("/.management/getSession", "POST", undefined, true);
      if (!missingSession(state)) throw new Error("Azure shell session remains allocated after termination.");
    })(); return closing;
  }
  function abort(): void { void close().catch(() => {}); }
  options.signal.addEventListener("abort", abort, { once: true });
  return { tools, toolNames: [...TOOL_NAMES], beforeWorkspaceAccess, settle, close };
}
