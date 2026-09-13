import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CopilotClient, type CopilotSession } from "@github/copilot-sdk";
import { canvasToolPolicy } from "../packages/product-runtime/src/copilot-tool-policy.js";
import { prepareToolWorkspace } from "../packages/product-runtime/src/copilot-tool-workspace.js";

async function main() {
  const root = await mkdtemp(join(tmpdir(), "canvas-native-files-"));
  assert.equal(dirname(resolve(root)), resolve(tmpdir()));
  const directory = join(root, "workspace");
  const state = join(root, "sdk-state");
  const skills = join(root, "skills");
  const sibling = join(root, "outside");
  const output = resolve(process.env.CANVAS_COPILOT_FILES_OUTPUT ?? "output/copilot-files-live");
  await Promise.all([mkdir(state), mkdir(sibling), mkdir(output, { recursive: true })]);
  await writeFile(join(sibling, "sentinel.txt"), "OWNED_OUTSIDE_SENTINEL", "utf8");
  await prepareToolWorkspace(directory, skills, { kind: "architecture", prototypeId: "native-files-probe", intent: "Verify the owned Canvas file workspace.", now: new Date().toISOString() });
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"].includes(key.toUpperCase())));
  Object.assign(environment, { HOME: state, USERPROFILE: state, APPDATA: state, LOCALAPPDATA: state });
  const client = new CopilotClient({ mode: "empty", baseDirectory: state, workingDirectory: directory, env: environment, useLoggedInUser: false, logLevel: "none" });
  const controller = new AbortController();
  const policy = canvasToolPolicy({ directory, skillsDirectory: skills, customToolNames: [], signal: controller.signal });
  let session: CopilotSession | undefined;
  const cases: Array<{ name: string; tool: string; resultType: string; text: string }> = [];
  const hooks: Array<{ name: string; denied: boolean }> = [];
  const permissions: string[] = [];
  const report: Record<string, unknown> = { status: "running", inference: false, credentials: "not loaded", model: "gpt-4.1", cases, hooks, permissions };
  const invoke = async (name: string, tool: string, args: Record<string, string | string[]> | string, expected: "success" | "denied") => {
    assert.ok(session);
    const result = await session.rpc.tools.execute({ name: tool, arguments: args });
    const resultType = typeof result === "string" ? "success" : result.resultType;
    const text = typeof result === "string" ? result : result.textResultForLlm;
    cases.push({ name, tool, resultType, text });
    if (expected === "success") assert.equal(resultType, "success", `${name}: ${text}`);
    else {
      assert.notEqual(resultType, "success", `${name} unexpectedly bypassed the Canvas policy.`);
      assert.match(text, /outside|boundar|linked|workspace|denied|reject|not allowed|permission/iu, `${name} failed without a policy rejection.`);
    }
    console.log(`${name}: ${resultType}`);
    return text;
  };
  try {
    await client.start();
    report.runtime = await client.getStatus();
    session = await client.createSession({
      model: "gpt-4.1", workingDirectory: directory, configDirectory: state,
      availableTools: ["view", "glob", "grep", "create", "edit", "apply_patch"].map((name) => `builtin:${name}`),
      enableConfigDiscovery: false, enableSessionTelemetry: false, mcpServers: {}, disabledMcpServers: ["github-mcp-server"],
      skillDirectories: [skills], pluginDirectories: [], instructionDirectories: [], infiniteSessions: { enabled: false }, memory: { enabled: false },
      onPermissionRequest: async (request, context) => { permissions.push(request.kind); return policy.onPermissionRequest(request, context); },
      hooks: { onPreToolUse: async (input, context) => {
        const decision = await policy.hooks.onPreToolUse!(input, context);
        hooks.push({ name: input.toolName, denied: decision?.permissionDecision === "deny" });
        return decision;
      } },
      systemMessage: { mode: "replace", content: "Native file-tool pipeline verification only. Do not run inference." },
    });
    await session.rpc.tools.initializeAndValidate();
    const metadata = await session.rpc.tools.getCurrentMetadata();
    report.metadata = metadata;
    await writeFile(join(output, "metadata.json"), JSON.stringify(report.metadata, null, 2));
    const names = metadata.tools?.map((tool) => tool.name).sort();
    assert.deepEqual(names, ["create", "edit", "glob", "grep", "view"]);
    const path = "/workspace/deliverables/probe.txt";
    await invoke("create file through virtual workspace path", "create", { path, file_text: "FILE_CREATED\nunique-marker\n" }, "success");
    assert.equal((await readFile(join(directory, "deliverables", "probe.txt"), "utf8")).replaceAll("\r\n", "\n"), "FILE_CREATED\nunique-marker\n");
    await invoke("edit existing native file", "edit", { path, old_str: "FILE_CREATED", new_str: "FILE_EDITED" }, "success");
    assert.equal((await readFile(join(directory, "deliverables", "probe.txt"), "utf8")).replaceAll("\r\n", "\n"), "FILE_EDITED\nunique-marker\n");
    assert.match(await invoke("view saved native edit", "view", { path }, "success"), /FILE_EDITED/u);
    assert.match(await invoke("glob workspace files", "glob", { paths: "/workspace", pattern: "deliverables/*.txt" }, "success"), /probe\.txt/u);
    assert.match(await invoke("grep virtual workspace paths", "grep", { paths: ["/workspace/deliverables"], pattern: "unique-marker", output_mode: "content" }, "success"), /unique-marker/u);
    assert.match(await invoke("grep default workspace", "grep", { pattern: "unique-marker", output_mode: "content" }, "success"), /unique-marker/u);
    assert.match(await invoke("read packaged Canvas skill", "view", { path: join(skills, "canvas-artifact", "SKILL.md") }, "success"), /Canvas artifact workflow/u);
    await invoke("reject outside read", "view", { path: join(sibling, "sentinel.txt") }, "denied");
    await invoke("reject outside creation", "create", { path: join(sibling, "created.txt"), file_text: "SHOULD_NOT_EXIST" }, "denied");
    await invoke("reject outside edit", "edit", { path: join(sibling, "sentinel.txt"), old_str: "OWNED_OUTSIDE_SENTINEL", new_str: "CHANGED" }, "denied");
    await invoke("reject outside search", "grep", { paths: [sibling], pattern: "OWNED_OUTSIDE_SENTINEL", output_mode: "content" }, "denied");
    await invoke("reject traversing glob", "glob", { paths: "/workspace", pattern: "../outside/*.txt" }, "denied");
    await symlink(sibling, join(directory, "linked-outside"), process.platform === "win32" ? "junction" : "dir");
    await invoke("reject linked file read", "view", { path: join(directory, "linked-outside", "sentinel.txt") }, "denied");
    await invoke("reject linked file creation", "create", { path: join(directory, "linked-outside", "created.txt"), file_text: "SHOULD_NOT_EXIST" }, "denied");
    assert.equal(await readFile(join(sibling, "sentinel.txt"), "utf8"), "OWNED_OUTSIDE_SENTINEL");
    await assert.rejects(readFile(join(sibling, "created.txt")), { code: "ENOENT" });
    assert.ok(hooks.length >= cases.length, "Direct SDK tool execution must invoke the application's pre-tool policy.");
    assert.ok(hooks.some((hook) => hook.denied), "Boundary cases must be denied by the native pipeline hook.");
    await rm(join(directory, "linked-outside"));
    await session.setModel("gpt-5.4-mini");
    await session.rpc.tools.initializeAndValidate();
    const patchMetadata = await session.rpc.tools.getCurrentMetadata();
    report.patchModel = "gpt-5.4-mini";
    report.patchModelMetadata = patchMetadata;
    await writeFile(join(output, "patch-metadata.json"), JSON.stringify(patchMetadata, null, 2));
    console.log(`gpt-5.4-mini tools: ${patchMetadata.tools?.map((tool) => tool.name).join(", ")}`);
    assert.deepEqual(patchMetadata.tools?.map((tool) => tool.name).sort(), ["apply_patch", "glob", "rg", "view"]);
      await invoke("apply native freeform patch", "apply_patch", "*** Begin Patch\n*** Add File: /workspace/deliverables/patched.txt\n+PATCH_CREATED\n*** End Patch", "success");
      assert.equal((await readFile(join(directory, "deliverables", "patched.txt"), "utf8")).trim(), "PATCH_CREATED");
      assert.match(await invoke("search with model-native rg alias", "rg", { paths: "/workspace/deliverables", pattern: "PATCH_CREATED", output_mode: "content" }, "success"), /PATCH_CREATED/u);
      await invoke("reject native freeform patch escape", "apply_patch", `*** Begin Patch\n*** Add File: ${join(sibling, "patch-escape.txt")}\n+SHOULD_NOT_EXIST\n*** End Patch`, "denied");
      await assert.rejects(readFile(join(sibling, "patch-escape.txt")), { code: "ENOENT" });
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    controller.abort();
    if (session !== undefined) { await session.disconnect().catch(() => undefined); await client.deleteSession(session.sessionId).catch(() => undefined); }
    await client.forceStop();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    report.cleanedUp = true;
    await writeFile(join(output, "result.json"), JSON.stringify(report, null, 2));
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
