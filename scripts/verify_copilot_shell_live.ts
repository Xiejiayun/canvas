import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { CopilotClient, type CopilotSession, type JsonValue, type ToolInvocation, type ToolResultObject } from "@github/copilot-sdk";

import { createCopilotShellTools } from "../packages/product-runtime/src/copilot-shell-tools.js";

async function main(): Promise<void> {
const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "canvas-shell-live-"));
if (dirname(resolve(root)) !== resolve(tmpdir())) throw new Error("Unexpected verification directory");
const directory = join(root, "workspace");
await mkdir(directory);
await writeFile(join(root, "sibling-secret.txt"), "PRIVATE_SIBLING_SENTINEL");
await writeFile(join(directory, "own.txt"), "OWN_SENTINEL");
process.env["CANVAS_COPILOT_PROBE_SECRET"] = "PRIVATE_ENV_SENTINEL";
const controller = new AbortController();
const shell = createCopilotShellTools({ directory, signal: controller.signal });
const sdkDirectory = join(root, "sdk-state");
await mkdir(sdkDirectory);
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"].includes(key.toUpperCase())));
Object.assign(environment, { HOME: sdkDirectory, USERPROFILE: sdkDirectory, APPDATA: sdkDirectory, LOCALAPPDATA: sdkDirectory });
const client = new CopilotClient({ mode: "empty", baseDirectory: sdkDirectory, workingDirectory: sdkDirectory, env: environment, useLoggedInUser: false, logLevel: "none" });
let session: CopilotSession | undefined;
let containerId: string | undefined;

interface Reply { shellId: string; status: string; exitCode: number | null; output: string; error?: string }
async function invoke(name: string, args: Record<string, JsonValue>): Promise<{ result: ToolResultObject; reply: Reply }> {
  assert.ok(session);
  const result = await session.rpc.tools.execute({ name, arguments: args }) as ToolResultObject;
  return { result, reply: JSON.parse(result.textResultForLlm) as Reply };
}
async function complete(start: Awaited<ReturnType<typeof invoke>>): Promise<Awaited<ReturnType<typeof invoke>>> {
  let current = start;
  let output = current.reply.output ?? "";
  for (let attempt = 0; current.reply.status === "running" && attempt < 15; attempt++) {
    current = await invoke("canvas_read_bash", { shellId: current.reply.shellId, delay: 2 });
    output += current.reply.output ?? "";
  }
  assert.notEqual(current.reply.status, "running", "Shell did not finish within the verification timeout");
  current.reply.output = output;
  return current;
}

try {
  await client.start();
  session = await client.createSession({
    model: "gpt-4.1", workingDirectory: sdkDirectory, tools: shell.tools, availableTools: shell.toolNames.map((name) => `custom:${name}`),
    excludedTools: ["builtin:bash", "builtin:powershell"], enableConfigDiscovery: false, mcpServers: {}, disabledMcpServers: ["github-mcp-server"],
    skillDirectories: [], pluginDirectories: [], infiniteSessions: { enabled: false }, memory: { enabled: false },
    onPermissionRequest: (request) => request.kind === "custom-tool" && shell.toolNames.includes(request.toolName) ? { kind: "approve-once" } : { kind: "reject" },
    systemMessage: { mode: "replace", content: "Tool routing verification only. No model inference." },
  });
  await session.rpc.tools.initializeAndValidate();
  assert.deepEqual((await session.rpc.tools.getCurrentMetadata()).tools?.map((tool) => tool.name).sort(), [...shell.toolNames].sort());
  const probe = `const fs=require('node:fs');let rootReadOnly=false;try{fs.writeFileSync('/outside-canvas','x')}catch{rootReadOnly=true}console.log(JSON.stringify({own:fs.readFileSync('own.txt','utf8'),sibling:fs.existsSync(${JSON.stringify(join(root, "sibling-secret.txt"))}),secret:process.env.CANVAS_COPILOT_PROBE_SECRET??null,socket:fs.existsSync('/var/run/docker.sock'),uid:process.getuid(),rootReadOnly,container:fs.readFileSync('/etc/hostname','utf8').trim()}));fs.writeFileSync('created.txt','SHELL_CREATED');fs.mkdirSync('empty');`;
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const first = await complete(await invoke("canvas_bash", { command: `node -e ${quote(probe)}`, initial_wait: 2 }));
  assert.equal(first.result.resultType, "success", JSON.stringify(first.reply));
  const facts = JSON.parse(first.reply.output.trim()) as { own: string; sibling: boolean; secret: string | null; socket: boolean; uid: number; rootReadOnly: boolean; container: string };
  assert.equal(facts.own, "OWN_SENTINEL");
  assert.equal(facts.sibling, false);
  assert.equal(facts.secret, null);
  assert.equal(facts.socket, false);
  assert.equal(facts.uid, 1000);
  assert.equal(facts.rootReadOnly, true);
  assert.match(facts.container, /^[a-f0-9]{12}$/u);
  containerId = facts.container;
  const inspected = JSON.parse((await run("docker", ["inspect", containerId, "--format", "{{json .HostConfig}}"], { windowsHide: true })).stdout) as { NetworkMode: string; Binds: unknown; ReadonlyRootfs: boolean; Privileged: boolean; CapDrop: string[]; Memory: number; PidsLimit: number };
  assert.equal(inspected.NetworkMode, "none");
  assert.equal(inspected.Binds, null);
  assert.equal(inspected.ReadonlyRootfs, true);
  assert.equal(inspected.Privileged, false);
  assert.deepEqual(inspected.CapDrop, ["ALL"]);
  assert.equal(inspected.Memory, 512 * 1024 * 1024);
  assert.equal(inspected.PidsLimit, 128);
  assert.equal(await readFile(join(directory, "created.txt"), "utf8"), "SHELL_CREATED");
  assert.equal((await lstat(join(directory, "empty"))).isDirectory(), true);

  await writeFile(join(directory, "own.txt"), "UPDATED_BY_FILE_TOOL");
  const input = await invoke("canvas_bash", { command: "read -r answer; printf 'ANSWER=%s\\n' \"$answer\"; cat own.txt", mode: "async" });
  assert.equal(input.reply.status, "running");
  await assert.rejects(shell.beforeWorkspaceAccess(), /running shell/u);
  const listing = await invoke("canvas_list_bash", {});
  assert.match(listing.result.textResultForLlm, /running/u);
  const written = await invoke("canvas_write_bash", { shellId: input.reply.shellId, chars: "INTERACTIVE_INPUT\n", closeStdin: true });
  const answered = await complete(written);
  assert.equal(answered.result.resultType, "success", JSON.stringify(answered.reply));
  assert.match(answered.reply.output, /ANSWER=INTERACTIVE_INPUT/u);
  assert.match(answered.reply.output, /UPDATED_BY_FILE_TOOL/u);
  await shell.beforeWorkspaceAccess();

  const unread = await invoke("canvas_bash", { command: "printf 'BARRIER_SYNCHRONIZED' > empty/unread.txt", mode: "async" });
  assert.equal(unread.reply.status, "running");
  for (let attempt = 0; attempt < 30; attempt++) {
    try { await shell.beforeWorkspaceAccess(); break; }
    catch (error) { if (attempt === 29) throw error; await new Promise((resolveWait) => setTimeout(resolveWait, 100)); }
  }
  assert.equal(await readFile(join(directory, "empty", "unread.txt"), "utf8"), "BARRIER_SYNCHRONIZED");

  const failed = await complete(await invoke("canvas_bash", { command: "printf 'failure-marker'; exit 7" }));
  assert.equal(failed.result.resultType, "failure");
  assert.equal(failed.reply.exitCode, 7);

  const ongoing = await invoke("canvas_bash", { command: "sleep 60", mode: "async" });
  const stopped = await invoke("canvas_stop_bash", { shellId: ongoing.reply.shellId });
  assert.notEqual(stopped.reply.status, "running");
  assert.equal(stopped.result.resultType, "failure");

  const timeout = await complete(await invoke("canvas_bash", { command: "sleep 60", timeout: 1000 }));
  assert.equal(timeout.result.resultType, "failure");
  assert.equal(timeout.reply.status, "timed-out");

  const hostile = await complete(await invoke("canvas_bash", { command: "ln -s /etc/passwd escape.txt" }));
  assert.equal(hostile.result.resultType, "failure");
  await assert.rejects(readFile(join(directory, "escape.txt")), { code: "ENOENT" });
  assert.equal(await readFile(join(root, "sibling-secret.txt"), "utf8"), "PRIVATE_SIBLING_SENTINEL");

  controller.abort();
  await shell.close();
  await assert.rejects(run("docker", ["inspect", containerId], { windowsHide: true }));

  const abortController = new AbortController();
  const abortShell = createCopilotShellTools({ directory: join(root, "abort-workspace"), signal: abortController.signal });
  const abortInvoke = async (name: string, args: Record<string, unknown>) => {
    const tool = abortShell.tools.find((entry) => entry.name === name)!;
    const result = await tool.handler!(args, { sessionId: "abort-live", toolName: name, toolCallId: "abort-live", arguments: args } as ToolInvocation) as ToolResultObject;
    return JSON.parse(result.textResultForLlm) as Reply;
  };
  try {
    const running = await abortInvoke("canvas_bash", { command: "cat /etc/hostname; sleep 60", mode: "async" });
    assert.equal(running.status, "running");
    let abortContainerId = "";
    for (let attempt = 0; attempt < 10 && !abortContainerId; attempt++) {
      const output = await abortInvoke("canvas_read_bash", { shellId: running.shellId, delay: 1 });
      abortContainerId = output.output.trim();
    }
    assert.match(abortContainerId, /^[a-f0-9]{12}$/u);
    abortController.abort();
    await abortShell.close();
    await assert.rejects(run("docker", ["inspect", abortContainerId], { windowsHide: true }));
  } finally { await abortShell.close(); }
  console.log(JSON.stringify({ status: "passed", sdk: "real custom tool registration, permission and execution without inference", isolation: "no host mounts, network, credentials or privilege", files: "round-trip, access barrier and symlink rejection", terminal: "async read/write/list/stop, exit status and timeout", cleanup: "container removed" }));
} finally {
  delete process.env["CANVAS_COPILOT_PROBE_SECRET"];
  await shell.close();
  if (session !== undefined) await session.disconnect();
  await client.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
