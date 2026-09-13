import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ToolInvocation, ToolResultObject } from "@github/copilot-sdk";

import { createCopilotShellTools } from "../src/copilot-shell-tools.js";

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
