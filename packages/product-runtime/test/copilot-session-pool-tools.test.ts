import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ToolInvocation, ToolResultObject } from "@github/copilot-sdk";
import {
  clearSessionPoolIdentityTokenCache,
  createSessionPoolShellTools,
  getSessionPoolIdentityToken,
} from "../src/copilot-session-pool-tools.js";

test("session endpoint selection cannot redirect privileged requests to arbitrary URLs", () => {
  const options = { directory: tmpdir(), signal: new AbortController().signal };
  for (const endpoint of ["http://pool.azurecontainerapps.io", "https://example.com", "https://user:password@pool.azurecontainerapps.io", "https://pool.azurecontainerapps.io/custom", "https://pool.azurecontainerapps.io?identifier=other"]) {
    assert.throws(() => createSessionPoolShellTools(options, { endpoint }), /HTTPS management origin/u);
  }
  assert.throws(() => createSessionPoolShellTools(options, { endpoint: "" }), /endpoint is required/u);
});

test("managed identity requests use the Dynamic Sessions audience and selected Product identity", async () => {
  const clientId = "11111111-2222-3333-4444-555555555555";
  let calls = 0;
  const request: typeof fetch = async (input, options) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.origin, "http://127.0.0.1:4000");
    assert.equal(url.searchParams.get("resource"), "https://dynamicsessions.io");
    assert.equal(url.searchParams.get("api-version"), "2019-08-01");
    assert.equal(url.searchParams.get("client_id"), clientId);
    assert.equal(new Headers(options?.headers).get("X-IDENTITY-HEADER"), "platform-identity-header");
    assert.equal(options?.redirect, "error");
    return new Response(JSON.stringify({ access_token: "fake-session-executor-token" }), { status: 200 });
  };
  assert.equal(await getSessionPoolIdentityToken({ IDENTITY_ENDPOINT: "http://127.0.0.1:4000/msi/token", IDENTITY_HEADER: "platform-identity-header", CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID: clientId }, request), "fake-session-executor-token");
  assert.equal(calls, 1);
  await assert.rejects(getSessionPoolIdentityToken({ IDENTITY_ENDPOINT: "https://example.com/token", IDENTITY_HEADER: "secret" }, request), /endpoint is invalid/u);
  assert.equal(calls, 1);
});

test("managed identity token is cached until expires_on - 60s and refreshed thereafter", async () => {
  clearSessionPoolIdentityTokenCache();
  let nowMs = 1_700_000_000_000;
  let calls = 0;
  const env = {
    IDENTITY_ENDPOINT: "http://127.0.0.1:4001/msi/token",
    IDENTITY_HEADER: "cached-identity-header",
  };
  const request: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      access_token: `cached-session-token-${calls}-000000`,
      expires_on: String(Math.floor(nowMs / 1000) + 600),
    }), { status: 200 });
  };
  const first = await getSessionPoolIdentityToken(env, request, () => nowMs);
  assert.equal(first, "cached-session-token-1-000000");
  assert.equal(calls, 1);

  // 539 seconds later: still before expires_on - 60s -> cache hit.
  nowMs += 539_000;
  const second = await getSessionPoolIdentityToken(env, request, () => nowMs);
  assert.equal(second, first);
  assert.equal(calls, 1);

  // At expires_on - 60s -> refresh.
  nowMs += 1_000;
  const third = await getSessionPoolIdentityToken(env, request, () => nowMs);
  assert.equal(third, "cached-session-token-2-000000");
  assert.equal(calls, 2);
  clearSessionPoolIdentityTokenCache();
});

async function shellFixture(directory: string) {
  const calls: string[] = [];
  const state = { running: false, confirmStop: true, downloads: 0, workspace: {} as Record<string, string | null> };
  let releaseStart!: () => void;
  let reportStarted!: () => void;
  const started = new Promise<void>((resolve) => { reportStarted = resolve; });
  const startReleased = new Promise<void>((resolve) => { releaseStart = resolve; });
  const toolResult = (value: unknown, failed = false) => ({ resultType: failed ? "failure" : "success", textResultForLlm: JSON.stringify(value) });
  const request: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    calls.push(`${init?.method} ${path}`);
    let body: unknown = {};
    if (path === "/v1/workspace" && init?.method === "PUT") state.workspace = JSON.parse(String(init.body)) as typeof state.workspace;
    else if (path === "/v1/workspace" && init?.method === "GET") { state.downloads++; body = state.workspace; }
    else if (path === "/v1/status") body = { running: state.running };
    else if (path === "/v1/tools/canvas_bash") {
      state.running = true;
      state.workspace["partial.txt"] = Buffer.from("saved-before-stop").toString("base64");
      reportStarted();
      await startReleased;
      body = toolResult({ shellId: "command-1", status: "running", exitCode: null });
    } else if (path === "/v1/tools/canvas_list_bash") body = toolResult({ shells: [{ shellId: "command-1", status: state.running ? "running" : "completed" }] });
    else if (path === "/v1/tools/canvas_stop_bash") {
      assert.deepEqual(JSON.parse(String(init?.body)), { shellId: "command-1" });
      if (state.confirmStop) state.running = false;
      body = toolResult({ shellId: "command-1", status: "completed", exitCode: 137 }, true);
    } else if (path === "/.management/getSession") return new Response("{}", { status: 404 });
    else if (path !== "/v1/session" && path !== "/.management/stopSession") throw new Error(`Unexpected request: ${path}`);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const shell = createSessionPoolShellTools({ directory, signal: new AbortController().signal }, { endpoint: "https://pool.azurecontainerapps.io", request, getToken: async () => "fake-token" });
  const invoke = async (name: string, args: unknown) => {
    const tool = shell.tools.find((entry) => entry.name === name)!;
    return await tool.handler!(args, { sessionId: "test", toolName: name, toolCallId: name, arguments: args } as ToolInvocation) as ToolResultObject;
  };
  return { shell, state, calls, invoke, started, releaseStart };
}

test("session pool settlement stops auxiliary commands, confirms idle and synchronizes before continuing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-pool-settle-"));
  const fixture = await shellFixture(directory);
  try {
    const start = fixture.invoke("canvas_bash", { command: "write files then wait", mode: "async" });
    await fixture.started;
    const settlement = fixture.shell.settle();
    assert.equal((await fixture.invoke("canvas_list_bash", {})).resultType, "failure");
    fixture.releaseStart();
    await start;
    await settlement;
    assert.equal(await readFile(join(directory, "partial.txt"), "utf8"), "saved-before-stop");
    assert.deepEqual(fixture.calls.slice(-4), ["POST /v1/tools/canvas_list_bash", "POST /v1/tools/canvas_stop_bash", "GET /v1/status", "GET /v1/workspace"]);
    assert.ok(!fixture.calls.some((call) => call.includes("/.management/")), "Settlement must retain the isolated workspace.");
    await fixture.shell.beforeWorkspaceAccess();
    assert.equal((await fixture.invoke("canvas_list_bash", {})).resultType, "success");
    await fixture.shell.settle();
    assert.equal(fixture.state.downloads, 1, "Repeated settlement must not overwrite subsequent file-tool edits.");
  } finally { fixture.releaseStart(); await fixture.shell.close(); await rm(directory, { recursive: true, force: true }); }
});

test("session pool settlement does not synchronize files until command termination is confirmed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-pool-unsettled-"));
  const fixture = await shellFixture(directory);
  try {
    fixture.releaseStart();
    await fixture.invoke("canvas_bash", { command: "keep running", mode: "async" });
    fixture.state.confirmStop = false;
    await assert.rejects(fixture.shell.settle(), /running shell/);
    assert.equal(fixture.state.downloads, 0);
    fixture.state.confirmStop = true;
    await fixture.shell.settle();
    assert.equal(await readFile(join(directory, "partial.txt"), "utf8"), "saved-before-stop");
  } finally { await fixture.shell.close(); await rm(directory, { recursive: true, force: true }); }
});

test("session pool settlement preserves concurrent local edits when file synchronization conflicts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-pool-conflict-"));
  const fixture = await shellFixture(directory);
  try {
    await writeFile(join(directory, "partial.txt"), "baseline");
    fixture.releaseStart();
    await fixture.invoke("canvas_bash", { command: "edit source then wait", mode: "async" });
    await writeFile(join(directory, "partial.txt"), "newer-local-edit");
    await assert.rejects(fixture.shell.settle(), /changed the same file/);
    assert.equal(await readFile(join(directory, "partial.txt"), "utf8"), "newer-local-edit");
    assert.equal(fixture.state.running, false);
  } finally { await fixture.shell.close(); await rm(directory, { recursive: true, force: true }); }
});
