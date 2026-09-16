import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import type { Tool, ToolResultObject } from "@github/copilot-sdk";

import type { GenerationInteractionHandler } from "./generation-interaction.js";
import { applyShellWorkspace, parseShellWorkspace, readShellWorkspace, type ShellWorkspace as Files } from "./copilot-shell-workspace.js";
import { createSessionPoolShellTools } from "./copilot-session-pool-tools.js";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;
const DOCKER_TIMEOUT = 30_000;
const CAPABILITY_TIMEOUT = 5_000;
const DEFAULT_IMAGE = "canvas-copilot-tools:1";
const DOCKER_ENV = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"]);


// Transfer ordinary files as bounded JSON. No host mount, docker cp, or archive
// extraction is used: container-controlled symlinks never reach the host.
const TRANSFER = String.raw`
const fs=require('node:fs/promises'),p=require('node:path');
const root='/workspace',limit=16*1024*1024,maxFiles=256;
function valid(name){return typeof name==='string'&&name.length<=240&&name.split('/').every(s=>s&&s!=='.'&&s!=='..'&&!/[\\\x00-\x1f:*?"<>|]/.test(s)&&!/[. ]$/.test(s)&&! /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));}
(async()=>{
 if(process.argv[1]==='download'){
  const files=Object.create(null);let bytes=0,entries=0;
  async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   if(++entries>512)throw Error('Workspace contains too many entries');
   const full=p.join(dir,entry.name),name=p.relative(root,full).split(p.sep).join('/'),stat=await fs.lstat(full);
   if(!valid(name)||stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile())||(stat.isFile()&&stat.nlink!==1))throw Error('Workspace contains an unsupported path or file');
   if(stat.isDirectory()){files[name]=null;await walk(full);}else{if(Object.keys(files).length>=maxFiles||stat.size>limit)throw Error('Workspace file limit exceeded');const data=await fs.readFile(full);bytes+=data.length;if(bytes>limit)throw Error('Workspace byte limit exceeded');files[name]=data.toString('base64');}
  }}await walk(root);process.stdout.write(JSON.stringify(files));
 }else{
  const chunks=[];let bytes=0;for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>limit*2)throw Error('Workspace transfer too large');chunks.push(chunk);}
  const files=JSON.parse(Buffer.concat(chunks).toString());let total=0;
  if(!files||typeof files!=='object'||Array.isArray(files)||Object.keys(files).length>maxFiles)throw Error('Invalid workspace');
  for(const [name,value]of Object.entries(files)){if(!valid(name)||(value!==null&&typeof value!=='string'))throw Error('Invalid workspace file');if(value!==null)total+=Buffer.from(value,'base64').length;if(total>limit)throw Error('Workspace byte limit exceeded');}
  for(const name of await fs.readdir(root))await fs.rm(p.join(root,name),{recursive:true,force:true});
  for(const [name,value]of Object.entries(files)){const full=p.join(root,name);if(value===null)await fs.mkdir(full,{recursive:true});else{await fs.mkdir(p.dirname(full),{recursive:true});await fs.writeFile(full,Buffer.from(value,'base64'),{mode:0o600});}}
 }
})().catch(e=>{process.stderr.write(e.message);process.exitCode=1;});`;

const RUN_SHELL = String.raw`
const fs=require('node:fs'),{spawn}=require('node:child_process');
const child=spawn('bash',['--noprofile','--norc','-c',process.argv[2]],{cwd:'/workspace',detached:true,stdio:['pipe','pipe','pipe']});
child.on('error',()=>{process.stderr.write('Unable to start bash');process.exitCode=1;});
child.on('spawn',()=>fs.writeFileSync('/tmp/canvas-shell-'+process.argv[1]+'.pid',String(child.pid)));
process.stdin.pipe(child.stdin);child.stdin.on('error',()=>{});
child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
child.on('close',code=>{try{process.kill(-child.pid,'SIGKILL');}catch{}try{fs.unlinkSync('/tmp/canvas-shell-'+process.argv[1]+'.pid');}catch{}process.exit(code??1);});`;

const STOP_SHELL = String.raw`
(async()=>{for(let attempt=0;attempt<20;attempt++){try{const pid=Number(require('node:fs').readFileSync('/tmp/canvas-shell-'+process.argv[1]+'.pid','utf8'));if(Number.isSafeInteger(pid)&&pid>1)process.kill(-pid,'SIGKILL');return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}})();`;

export interface CopilotShellToolsOptions {
  /** Dedicated artifact workspace, never the SDK's state or home directory. */
  directory: string;
  signal: AbortSignal;
  onInteraction?: GenerationInteractionHandler;
  /** Trusted host configuration; never taken from a model tool argument. */
  environment?: NodeJS.ProcessEnv;
}

export interface CopilotShellTools {
  tools: Tool[];
  toolNames: string[];
  backend: "none" | "docker" | "session-pool";
  beforeWorkspaceAccess(): Promise<void>;
  /** Stop pending commands and synchronize their files without closing the workspace. */
  settle?(): Promise<void>;
  close(): Promise<void>;
}

function dockerEnvironment(environment: NodeJS.ProcessEnv): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => DOCKER_ENV.has(key.toUpperCase())));
}

type DockerCapabilityProbe = (image: string, environment: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<boolean>;

async function dockerAvailable(image: string, environment: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/u.test(image)) return false;
  const probe = (args: string[]) => new Promise<boolean>((resolveProbe) => {
    const child = spawn("docker", args, { env: dockerEnvironment(environment), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let output = "", settled = false;
    const finish = (available: boolean) => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener("abort", abort); resolveProbe(available); };
    const abort = () => { child.kill(); finish(false); };
    const timer = setTimeout(abort, CAPABILITY_TIMEOUT);
    child.on("error", () => finish(false));
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); if (output.length > 1024) abort(); });
    child.on("close", (code) => finish(code === 0 && output.trim() === "linux"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  const available = await Promise.all([probe(["info", "--format", "{{.OSType}}"]), probe(["image", "inspect", image, "--format", "{{.Os}}"])]);
  return available.every(Boolean);
}

/** Advertise executable tools only after verifying a configured isolated backend. */
export async function resolveCopilotShellTools(options: CopilotShellToolsOptions, probe: DockerCapabilityProbe = dockerAvailable): Promise<CopilotShellTools> {
  options.signal.throwIfAborted();
  const environment = options.environment ?? process.env;
  if (environment["CANVAS_COPILOT_SESSION_POOL_ENDPOINT"] !== undefined) return createCopilotShellTools(options);
  const available = await probe(environment["CANVAS_COPILOT_SHELL_IMAGE"] ?? DEFAULT_IMAGE, environment, options.signal);
  options.signal.throwIfAborted();
  if (available) return createCopilotShellTools(options);
  let closed = false;
  return { tools: [], toolNames: [], backend: "none", beforeWorkspaceAccess: async () => { options.signal.throwIfAborted(); if (closed) throw new Error("This workspace is closed."); }, close: async () => { closed = true; } };
}

interface Shell {
  id: string;
  command: string;
  process: ChildProcessWithoutNullStreams;
  output: Buffer;
  dropped: number;
  cursor: number;
  exitCode: number | null;
  done: boolean;
  timedOut: boolean;
  synchronized: boolean;
  finished: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}

function argumentsRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Shell tool arguments must be an object.");
  return value as Record<string, unknown>;
}

function numberArgument(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) throw new Error("Shell wait or timeout is outside the supported range.");
  return value;
}

function result(value: unknown, failed = false): ToolResultObject {
  return { textResultForLlm: JSON.stringify(value), resultType: failed ? "failure" : "success" };
}

/** Fixed container isolation; unavailable Docker/image never falls back to a host shell. */
export function createCopilotShellTools(options: CopilotShellToolsOptions): CopilotShellTools {
  const configuration = options.environment ?? process.env;
  if (configuration["CANVAS_COPILOT_SESSION_POOL_ENDPOINT"] !== undefined) return { ...createSessionPoolShellTools(options, { endpoint: configuration["CANVAS_COPILOT_SESSION_POOL_ENDPOINT"] }), backend: "session-pool" };
  const directory = resolve(options.directory);
  const container = `canvas-copilot-${randomUUID()}`;
  const environment = dockerEnvironment(configuration);
  const image = configuration["CANVAS_COPILOT_SHELL_IMAGE"] ?? DEFAULT_IMAGE;
  const shells = new Map<string, Shell>();
  let baseline: Files = Object.create(null) as Files;
  let initialized: Promise<void> | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  let busy = false;
  let currentOperation = Promise.resolve();
  let settling: Promise<void> | undefined;
  let allocationAttempted = false;

  function beginOperation(): () => void {
    busy = true;
    let finished!: () => void;
    currentOperation = new Promise<void>((resolveOperation) => { finished = resolveOperation; });
    return () => { busy = false; finished(); };
  }

  function docker(args: string[]): ChildProcessWithoutNullStreams {
    return spawn("docker", args, { env: environment, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  }

  function command(args: string[], input?: string, limit = MAX_OUTPUT, allowMissing = false): Promise<string> {
    return new Promise((resolveCommand, reject) => {
      const child = docker(args);
      if (args[0] === "run") child.once("spawn", () => { allocationAttempted = true; });
      const output: Buffer[] = [];
      let diagnostic = "";
      let length = 0;
      let settled = false;
      const timer = setTimeout(() => { child.kill(); finish(new Error("Isolated shell service timed out.")); }, DOCKER_TIMEOUT);
      function finish(error?: Error, value?: string): void {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error !== undefined) reject(error); else resolveCommand(value ?? "");
      }
      child.on("error", () => finish(new Error("Isolated shell requires a reachable Docker daemon and the configured tools image.")));
      child.stdout.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > limit) { child.kill(); finish(new Error("Isolated shell transfer exceeded its output limit.")); }
        else output.push(chunk);
      });
      // Docker errors may contain host configuration. Do not send them to the model.
      child.stderr.on("data", (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString("utf8")).slice(-8192); });
      child.stdin.on("error", () => {});
      child.on("close", (code) => finish(code === 0 || (allowMissing && /No such container/iu.test(diagnostic)) ? undefined : new Error("Isolated shell service failed. Check Docker and build Dockerfile.copilot-tools."), Buffer.concat(output).toString("utf8")));
      child.stdin.end(input);
    });
  }

  function assertOpen(): void {
    options.signal.throwIfAborted();
    if (closed) throw new Error("This isolated shell workspace is closed.");
  }

  async function ready(): Promise<void> {
    assertOpen();
    initialized ??= (async () => {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/u.test(image)) throw new Error("Configured isolated shell image is invalid.");
      await mkdir(directory, { recursive: true });
      baseline = await readShellWorkspace(directory);
      await command(["run", "--detach", "--pull=never", "--name", container, "--label", "canvas.copilot-shell=true", "--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true", "--pids-limit", "128", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1", "--user", "1000:1000", "--init", "--tmpfs", "/workspace:rw,nosuid,nodev,size=64m,mode=1777", "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m,mode=1777", "--workdir", "/workspace", "--env", "HOME=/tmp/home", "--env", "TMPDIR=/tmp", "--entrypoint", "node", image, "-e", "require('node:fs').mkdirSync('/tmp/home',{recursive:true});setInterval(()=>{},2147483647)"]);
      assertOpen();
      await command(["exec", "-i", container, "node", "-e", TRANSFER, "upload"], JSON.stringify(baseline));
    })();
    await initialized;
    assertOpen();
  }

  async function synchronize(shell: Shell): Promise<void> {
    if (!shell.done || shell.synchronized || closed) return;
    const downloaded = parseShellWorkspace(JSON.parse(await command(["exec", container, "node", "-e", TRANSFER, "download"], undefined, MAX_BYTES * 2)));
    await applyShellWorkspace(directory, baseline, downloaded);
    baseline = downloaded;
    shell.synchronized = true;
  }

  async function wait(shell: Shell, milliseconds: number): Promise<void> {
    if (shell.done || milliseconds === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([shell.finished, new Promise<void>((resolveWait) => { timer = setTimeout(resolveWait, milliseconds); })]); }
    finally { clearTimeout(timer); }
  }

  async function stop(shell: Shell): Promise<void> {
    if (!shell.done && !closed) {
      await command(["exec", container, "node", "-e", STOP_SHELL, shell.id]);
      await wait(shell, 3_000);
      if (!shell.done) throw new Error("Unable to stop the isolated shell process.");
    }
  }

  async function report(shell: Shell, delay = 0): Promise<ToolResultObject> {
    await wait(shell, delay);
    await synchronize(shell);
    const start = Math.max(0, shell.cursor - shell.dropped);
    const output = shell.output.subarray(start).toString("utf8");
    const truncated = shell.cursor < shell.dropped;
    shell.cursor = shell.dropped + shell.output.length;
    return result({ shellId: shell.id, status: shell.done ? (shell.timedOut ? "timed-out" : "completed") : "running", exitCode: shell.exitCode, output, truncated, cwd: "/workspace" }, shell.done && (shell.exitCode !== 0 || shell.timedOut));
  }

  function find(args: Record<string, unknown>): Shell {
    if (typeof args["shellId"] !== "string") throw new Error("shellId is required.");
    const shell = shells.get(args["shellId"]);
    if (shell === undefined) throw new Error("Unknown shellId for this generation.");
    return shell;
  }

  async function start(args: Record<string, unknown>): Promise<ToolResultObject> {
    const script = args["command"];
    if (typeof script !== "string" || !script.trim() || script.length > 64_000) throw new Error("A shell command of 1–64000 characters is required.");
    if (args["detach"] === true) throw new Error("Detached commands are not supported; async commands remain attached to this generation.");
    if (args["mode"] !== undefined && args["mode"] !== "sync" && args["mode"] !== "async") throw new Error("Shell mode must be sync or async.");
    const timeout = Math.max(1_000, numberArgument(args["timeout"], 120_000, 300_000));
    const initialWait = args["mode"] === "async" ? 0 : numberArgument(args["initial_wait"], 2, 20) * 1_000;
    if ([...shells.values()].some((shell) => !shell.done)) throw new Error("A shell is already running. Read, write, or stop it before starting another command.");
    if (shells.size >= 64) throw new Error("This generation has reached its 64-command limit.");
    await ready();
    for (const shell of shells.values()) await synchronize(shell);
    baseline = await readShellWorkspace(directory);
    await command(["exec", "-i", container, "node", "-e", TRANSFER, "upload"], JSON.stringify(baseline));
    assertOpen();
    const id = randomUUID();
    const child = docker(["exec", "-i", "--workdir", "/workspace", container, "node", "-e", RUN_SHELL, id, script]);
    let finish!: () => void;
    const finished = new Promise<void>((resolveFinished) => { finish = resolveFinished; });
    const shell: Shell = { id, command: script.slice(0, 200), process: child, output: Buffer.alloc(0), dropped: 0, cursor: 0, exitCode: null, done: false, timedOut: false, synchronized: false, finished, timer: setTimeout(() => { shell.timedOut = true; void stop(shell).catch(() => close().catch(() => {})); }, timeout) };
    shells.set(id, shell);
    const append = (chunk: Buffer) => {
      shell.output = Buffer.concat([shell.output, chunk]);
      if (shell.output.length > MAX_OUTPUT) { const excess = shell.output.length - MAX_OUTPUT; shell.dropped += excess; shell.output = shell.output.subarray(excess); }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.stdin.on("error", () => {});
    child.on("error", () => { append(Buffer.from("Unable to start isolated shell.")); });
    child.on("close", (code) => { shell.done = true; shell.exitCode = code ?? 1; clearTimeout(shell.timer); finish(); });
    return report(shell, initialWait);
  }

  const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
  const idSchema = { type: "string", description: "The shellId returned by bash." };
  const definitions: Array<{ name: string; description: string; parameters: Record<string, unknown>; run(args: Record<string, unknown>): Promise<ToolResultObject> }> = [
    { name: "canvas_bash", description: "Run Bash in an isolated Linux workspace at /workspace. Node.js, Python, and ripgrep are installed. No network or host filesystem access. Workspace files synchronize after completion. Commands start fresh; use async plus canvas_read_bash/canvas_write_bash for interactive or long-running work. One command may run at a time.", parameters: objectSchema({ command: { type: "string" }, description: { type: "string" }, mode: { type: "string", enum: ["sync", "async"] }, initial_wait: { type: "number", minimum: 0, maximum: 20 }, timeout: { type: "number", minimum: 1000, maximum: 300000 }, detach: { type: "boolean" } }, ["command"]), run: start },
    { name: "canvas_read_bash", description: "Read new bounded output and status of an isolated Bash command. Completed command files synchronize to the Canvas workspace.", parameters: objectSchema({ shellId: idSchema, delay: { type: "number", minimum: 0, maximum: 20 } }, ["shellId"]), run: (args) => report(find(args), numberArgument(args["delay"], 0, 20) * 1000) },
    { name: "canvas_write_bash", description: "Write text to the stdin of a running isolated Bash command, optionally close stdin, and read its latest output.", parameters: objectSchema({ shellId: idSchema, chars: { type: "string" }, closeStdin: { type: "boolean" } }, ["shellId"]), run: async (args) => {
      const shell = find(args);
      if (shell.done) throw new Error("This shell has already completed.");
      const chars = args["chars"] ?? "";
      if (typeof chars !== "string" || chars.length > 8_192) throw new Error("Shell input must be at most 8192 characters.");
      shell.process.stdin.write(chars);
      if (args["closeStdin"] === true) shell.process.stdin.end();
      return report(shell, 100);
    } },
    { name: "canvas_stop_bash", description: "Stop a running isolated Bash command and its process group. Returns its final output and exit status.", parameters: objectSchema({ shellId: idSchema }, ["shellId"]), run: async (args) => { const shell = find(args); await stop(shell); return report(shell); } },
    { name: "canvas_list_bash", description: "List this generation's isolated Bash commands and their current statuses.", parameters: objectSchema({}), run: async () => result({ shells: [...shells.values()].map((shell) => ({ shellId: shell.id, command: shell.command, status: shell.done ? "completed" : "running", exitCode: shell.exitCode })) }) },
  ];
  // SDK 1.0.13's direct invocation path dispatches built-in names before custom
  // overrides. Distinct names are required to prevent accidental host execution.
  const tools: Tool[] = definitions.map((definition) => ({ name: definition.name, description: definition.description, parameters: definition.parameters,
    handler: async (value: unknown) => {
      if (busy || settling !== undefined) return result({ error: "Another shell control operation is in progress. Retry after it completes." }, true);
      const finishOperation = beginOperation();
      try { assertOpen(); return await definition.run(argumentsRecord(value)); }
      catch (error) { return result({ error: error instanceof Error ? error.message : "Isolated shell operation failed." }, true); }
      finally { finishOperation(); }
    },
  }));

  async function beforeWorkspaceAccess(): Promise<void> {
    assertOpen();
    if (busy || settling !== undefined || [...shells.values()].some((shell) => !shell.done)) throw new Error("Wait for the running shell to finish before accessing workspace files.");
    const finishOperation = beginOperation();
    try { for (const shell of shells.values()) await synchronize(shell); }
    finally { finishOperation(); }
  }

  async function settle(): Promise<void> {
    if (settling !== undefined) return settling;
    settling = (async () => {
      await currentOperation;
      assertOpen();
      const finishOperation = beginOperation();
      try {
        for (const shell of shells.values()) await stop(shell);
        assertOpen();
        for (const shell of shells.values()) await synchronize(shell);
        assertOpen();
      } finally { finishOperation(); }
    })();
    try { await settling; } finally { settling = undefined; }
  }

  async function close(): Promise<void> {
    if (closing !== undefined) return closing;
    closed = true;
    options.signal.removeEventListener("abort", abort);
    closing = (async () => {
      // A late docker run must settle before removing its container.
      if (initialized !== undefined) await initialized.catch(() => {});
      try { if (allocationAttempted) await command(["rm", "--force", container], undefined, MAX_OUTPUT, true); }
      finally { for (const shell of shells.values()) { clearTimeout(shell.timer); if (!shell.done) shell.process.kill(); } }
    })();
    return closing;
  }
  function abort(): void { void close().catch(() => {}); }
  options.signal.addEventListener("abort", abort, { once: true });
  return { tools, toolNames: tools.map((tool) => tool.name), backend: "docker", beforeWorkspaceAccess, settle, close };
}
