import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolInvocation, ToolResultObject } from "@github/copilot-sdk";
import { createSessionPoolShellTools } from "../packages/product-runtime/src/copilot-session-pool-tools.js";

function docker(args: string[], input?: string): Promise<string> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn("docker", args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const output: Buffer[] = []; let bytes = 0; let errors = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Docker verification timed out")); }, 60000);
    child.stdout.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > 64 * 1024 * 1024) { child.kill(); reject(new Error("Verification response too large")); } else output.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { errors = (errors + chunk.toString()).slice(-2000); });
    child.stdin.on("error", () => {}); child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); if (code === 0) resolveCommand(Buffer.concat(output).toString()); else reject(new Error(`Docker verification failed: ${errors}`)); });
    child.stdin.end(input);
  });
}

const HTTP_PROXY = String.raw`(async()=>{const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const req=JSON.parse(Buffer.concat(chunks).toString());let response;for(let attempt=0;attempt<20;attempt++){try{response=await fetch('http://127.0.0.1:8080'+req.path,{method:req.method,headers:req.headers,body:req.body});break;}catch(e){if(attempt===19)throw e;await new Promise(r=>setTimeout(r,100));}}process.stdout.write(JSON.stringify({status:response.status,body:await response.text()}));})().catch(()=>process.exit(1));`;

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "canvas-session-pool-live-"));
  if (dirname(resolve(root)) !== resolve(tmpdir())) throw new Error("Unexpected verification directory");
  const containers = new Map<string, string>();
  const seenIdentifiers = new Set<string>();
  const secret = `supervisor-only-${randomUUID()}`;
  const bearer = `test-session-executor-${randomUUID()}`;
  const pool = "https://canvas-test.env.eastasia.azurecontainerapps.io";
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, pool); assert.equal(url.searchParams.get("api-version"), "2025-02-02-preview");
    const id = url.searchParams.get("identifier")!;
    assert.match(id, /^[a-f0-9-]{36}$/u); seenIdentifiers.add(id);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), `Bearer ${bearer}`);
    if (url.pathname === "/.management/stopSession") {
      const name = containers.get(id); if (name) { await docker(["rm", "--force", name]); containers.delete(id); }
      return new Response("Session stopped.", { status: 200 });
    }
    if (url.pathname === "/.management/getSession") return new Response(JSON.stringify(containers.has(id) ? { identifier: id } : { error: { code: "SessionWithIdentifierNotFound" } }), { status: containers.has(id) ? 200 : 400 });
    if (!containers.has(id)) {
      assert.equal(url.pathname, "/v1/session");
      const name = `canvas-session-test-${randomUUID()}`; containers.set(id, name);
      await docker(["run", "--detach", "--pull=never", "--name", name, "--network", "none", "--read-only", "--cap-drop", "ALL", "--cap-add", "SETUID", "--cap-add", "SETGID", "--cap-add", "SETPCAP", "--cap-add", "DAC_OVERRIDE", "--cap-add", "CHOWN", "--cap-add", "KILL", "--security-opt", "no-new-privileges=true", "--pids-limit", "128", "--memory", "512m", "--cpus", "1", "--tmpfs", "/workspace:rw,nosuid,nodev,size=64m,mode=1777", "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m,mode=1777", "--env", `SUPERVISOR_ONLY_SECRET=${secret}`, "canvas-copilot-session:1"]);
    }
    const response = JSON.parse(await docker(["exec", "-i", containers.get(id)!, "node", "-e", HTTP_PROXY], JSON.stringify({ path: url.pathname, method: init?.method, headers: Object.fromEntries(headers), body: init?.body }))) as { status: number; body: string };
    return new Response(response.body, { status: response.status });
  };
  const controller = new AbortController();
  const directory = join(root, "workspace"); await mkdir(directory); await writeFile(join(directory, "own.txt"), "FIRST_TENANT");
  const shell = createSessionPoolShellTools({ directory, signal: controller.signal }, { endpoint: pool, request, getToken: async () => bearer });
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const tool = shell.tools.find((value) => value.name === name)!;
    const result = await tool.handler!(args, { sessionId: "live", toolName: name, toolCallId: "live", arguments: args } as ToolInvocation) as ToolResultObject;
    return { result, value: JSON.parse(result.textResultForLlm) as { shellId: string; status: string; output: string; exitCode: number | null; error?: string } };
  };
  const finish = async (pending: Awaited<ReturnType<typeof invoke>>) => {
    let current = pending, output = current.value.output ?? "";
    for (let i = 0; current.value.status === "running" && i < 20; i++) { current = await invoke("canvas_read_bash", { shellId: current.value.shellId, delay: 1 }); output += current.value.output ?? ""; }
    current.value.output = output; assert.notEqual(current.value.status, "running"); return current;
  };
  try {
    const probe = `const fs=require('node:fs');let rootReadable=false,rootSignal=false;try{fs.readFileSync('/proc/1/environ');rootReadable=true}catch{}try{process.kill(1,0);rootSignal=true}catch{}console.log(JSON.stringify({uid:process.getuid(),secret:process.env.SUPERVISOR_ONLY_SECRET??null,rootReadable,rootSignal,caps:fs.readFileSync('/proc/self/status','utf8').match(/CapEff:\\s+(\\w+)/)[1],own:fs.readFileSync('own.txt','utf8')}));fs.mkdirSync('empty');fs.writeFileSync('created.txt','SESSION_CREATED');`;
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const first = await finish(await invoke("canvas_bash", { command: `node -e ${quote(probe)}` }));
    assert.equal(first.result.resultType, "success", JSON.stringify(first.value));
    const facts = JSON.parse(first.value.output.trim());
    assert.deepEqual(facts, { uid: 1000, secret: null, rootReadable: false, rootSignal: false, caps: "0000000000000000", own: "FIRST_TENANT" });
    assert.equal(await readFile(join(directory, "created.txt"), "utf8"), "SESSION_CREATED");
    const id = [...containers.keys()][0]!;
    const logs = await docker(["logs", containers.get(id)!]);
    assert.equal(logs.includes(secret) || logs.includes(bearer), false);
    const wrong = JSON.parse(await docker(["exec", "-i", containers.get(id)!, "node", "-e", HTTP_PROXY], JSON.stringify({ path: "/v1/status", method: "GET", headers: { "x-canvas-session": randomUUID(), authorization: `Bearer ${bearer}` } })));
    assert.equal(wrong.status, 403);
    const running = await invoke("canvas_bash", { command: "read -r word; printf 'ANSWER=%s\\n' \"$word\"", mode: "async" });
    await assert.rejects(shell.beforeWorkspaceAccess(), /running shell/u);
    const answer = await finish(await invoke("canvas_write_bash", { shellId: running.value.shellId, chars: "INPUT_OK\n", closeStdin: true }));
    assert.match(answer.value.output, /ANSWER=INPUT_OK/u);
    assert.match((await invoke("canvas_list_bash", {})).result.textResultForLlm, /shells/u);
    const nonzero = await finish(await invoke("canvas_bash", { command: "exit 9" })); assert.equal(nonzero.result.resultType, "failure"); assert.equal(nonzero.value.exitCode, 9);
    const timed = await finish(await invoke("canvas_bash", { command: "sleep 60", timeout: 1000 })); assert.equal(timed.value.status, "timed-out");
    const asleep = await invoke("canvas_bash", { command: "sleep 60", mode: "async" });
    const stopped = await invoke("canvas_stop_bash", { shellId: asleep.value.shellId }); assert.notEqual(stopped.value.status, "running");
    const secondDirectory = join(root, "second-workspace"); await mkdir(secondDirectory); await writeFile(join(secondDirectory, "own.txt"), "SECOND_TENANT");
    const secondController = new AbortController();
    const second = createSessionPoolShellTools({ directory: secondDirectory, signal: secondController.signal }, { endpoint: pool, request, getToken: async () => bearer });
    const secondInvoke = async (name: string, args: Record<string, unknown>) => {
      const tool = second.tools.find((entry) => entry.name === name)!;
      const result = await tool.handler!(args, { sessionId: "second", toolName: name, toolCallId: "second", arguments: args } as ToolInvocation) as ToolResultObject;
      return { result, value: JSON.parse(result.textResultForLlm) as { shellId: string; output: string; status: string } };
    };
    try {
      const distinct = await secondInvoke("canvas_bash", { command: "test ! -e created.txt && cat own.txt", initial_wait: 2 });
      assert.equal(distinct.result.resultType, "success", distinct.result.textResultForLlm);
      assert.equal(distinct.value.output, "SECOND_TENANT");
      assert.equal(containers.size, 2);
      await secondInvoke("canvas_bash", { command: "sleep 60", mode: "async" });
      secondController.abort(); await second.close();
      assert.equal(containers.size, 1); assert.equal(containers.has(id), true);
    } finally { await second.close(); }
    const invalid = await finish(await invoke("canvas_bash", { command: "ln -s /proc/1/environ escape.txt" })); assert.equal(invalid.result.resultType, "failure");
    await assert.rejects(readFile(join(directory, "escape.txt")), { code: "ENOENT" });
    await shell.close(); assert.equal(containers.size, 0);
    assert.equal(seenIdentifiers.size, 2);
    console.log(JSON.stringify({ status: "passed", transport: "real HTTP supervisor behind local Azure-router contract emulator", isolation: "UID and capability separation, secret and supervisor protection, session-ID guards", terminal: "async stdin/read/stop/list, timeout and nonzero exits", files: "bounded sync, empty directories and symlink rejection", cleanup: "StopSession and getSession disappearance confirmed", azureResourcesCreated: false }));
  } finally {
    await shell.close();
    for (const name of containers.values()) await docker(["rm", "--force", name]).catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
