import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ToolInvocation, ToolResultObject } from "@github/copilot-sdk";

import { createCopilotShellTools, resolveCopilotShellTools } from "../src/copilot-shell-tools.js";

test("missing Docker offers no executable tools and keeps the file workspace usable", async () => {
  const controller = new AbortController();
  const shell = await resolveCopilotShellTools({ directory: tmpdir(), signal: controller.signal, environment: { PATH: "", NODE_ENV: "production" } });
  assert.equal(shell.backend, "none");
  assert.deepEqual(shell.tools, []);
  assert.deepEqual(shell.toolNames, []);
  await shell.beforeWorkspaceAccess();
  await shell.close();
  await assert.rejects(shell.beforeWorkspaceAccess(), /closed/);
});

test("available local Docker and an explicit session pool retain their isolated controls", async () => {
  const controller = new AbortController();
  let probes = 0;
  const docker = await resolveCopilotShellTools({ directory: tmpdir(), signal: controller.signal, environment: { CANVAS_COPILOT_SHELL_IMAGE: "verified-tools:1" } }, async (image) => { probes += 1; assert.equal(image, "verified-tools:1"); return true; });
  assert.equal(docker.backend, "docker");
  assert.ok(docker.toolNames.includes("canvas_bash"));
  await docker.close();
  const pool = await resolveCopilotShellTools({ directory: tmpdir(), signal: controller.signal, environment: { CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://pool.env.japaneast.azurecontainerapps.io" } }, async () => { probes += 1; return false; });
  assert.equal(pool.backend, "session-pool");
  assert.deepEqual(pool.toolNames, docker.toolNames);
  assert.equal(probes, 1);
  await pool.close();
});

test("an unavailable Docker process never triggers container cleanup after failed initialization", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-no-docker-"));
  const shell = createCopilotShellTools({ directory, signal: new AbortController().signal, environment: { PATH: "" } });
  try {
    const tool = shell.tools.find((candidate) => candidate.name === "canvas_bash")!;
    const args = { command: "node --version" };
    const result = await tool.handler!(args, { sessionId: "test", toolName: tool.name, toolCallId: "missing-docker", arguments: args } as ToolInvocation) as ToolResultObject;
    assert.equal(result.resultType, "failure");
    assert.match(result.textResultForLlm, /requires a reachable Docker daemon/);
    await shell.beforeWorkspaceAccess();
    await shell.close();
  } finally { await shell.close(); await rm(directory, { recursive: true, force: true }); }
});

test("confined shell controls validate inputs before attempting Docker", async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-shell-unit-"));
  const controller = new AbortController();
  const shell = createCopilotShellTools({ directory, signal: controller.signal });
  const invoke = async (name: string, value: unknown) => {
    const tool = shell.tools.find((entry) => entry.name === name)!;
    return await tool.handler!(value, { sessionId: "test", toolName: name, toolCallId: "test", arguments: value } as ToolInvocation) as ToolResultObject;
  };
  try {
    assert.deepEqual(shell.toolNames, ["canvas_bash", "canvas_read_bash", "canvas_write_bash", "canvas_stop_bash", "canvas_list_bash"]);
    assert.ok(shell.tools.every((entry) => entry.skipPermission !== true));
    assert.ok(shell.tools.every((entry) => entry.overridesBuiltInTool !== true));
    await shell.beforeWorkspaceAccess();
    assert.equal(shell.tools.find((entry) => entry.name === "canvas_write_bash")?.overridesBuiltInTool, undefined);
    assert.equal((await invoke("canvas_bash", { command: "" })).resultType, "failure");
    assert.equal((await invoke("canvas_bash", { command: "true", detach: true })).resultType, "failure");
    assert.equal((await invoke("canvas_bash", { command: "true", timeout: 300001 })).resultType, "failure");
    assert.equal((await invoke("canvas_read_bash", { shellId: "other-generation" })).resultType, "failure");
    assert.deepEqual(JSON.parse((await invoke("canvas_list_bash", {})).textResultForLlm), { shells: [] });
    controller.abort();
    assert.equal((await invoke("canvas_bash", { command: "true" })).resultType, "failure");
  } finally {
    await shell.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("settling Docker commands waits for their control operation, preserves files and keeps the workspace usable", { skip: process.env["CANVAS_SHELL_DOCKER_TEST"] !== "1" }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "canvas-shell-settle-"));
  const shell = createCopilotShellTools({ directory, signal: new AbortController().signal, environment: { ...process.env, CANVAS_COPILOT_SESSION_POOL_ENDPOINT: undefined } });
  const invoke = async (name: string, args: unknown) => {
    const tool = shell.tools.find((entry) => entry.name === name)!;
    return await tool.handler!(args, { sessionId: "test", toolName: name, toolCallId: name, arguments: args } as ToolInvocation) as ToolResultObject;
  };
  try {
    const running = invoke("canvas_bash", { command: "printf saved-before-stop > partial.txt; sleep 60", initial_wait: 1 });
    const settlement = shell.settle!();
    assert.equal((await invoke("canvas_list_bash", {})).resultType, "failure", "Recovery must exclude new shell controls until the snapshot is safe.");
    assert.equal(JSON.parse((await running).textResultForLlm).status, "running");
    await settlement;
    await shell.beforeWorkspaceAccess();
    assert.equal(await readFile(join(directory, "partial.txt"), "utf8"), "saved-before-stop");
    const listing = JSON.parse((await invoke("canvas_list_bash", {})).textResultForLlm) as { shells: Array<{ status: string; exitCode: number }> };
    assert.ok(listing.shells.every((command) => command.status === "completed"));
    assert.notEqual(listing.shells[0]?.exitCode, 0, "Stopping auxiliary work must not report the command as successful.");
    const continued = await invoke("canvas_bash", { command: "cat partial.txt; printf saved-after-stop > next.txt", initial_wait: 20 });
    assert.equal(continued.resultType, "success");
    assert.equal(JSON.parse(continued.textResultForLlm).status, "completed");
    assert.equal(await readFile(join(directory, "next.txt"), "utf8"), "saved-after-stop");
    await shell.settle!();
  } finally { await shell.close(); await rm(directory, { recursive: true, force: true }); }
});
