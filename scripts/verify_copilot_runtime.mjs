import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const STARTUP_TIMEOUT_MS = 25_000;
const CLEANUP_TIMEOUT_MS = 3_000;
const ENVIRONMENT_KEYS = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR"]);

async function within(operation, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Operation timed out")), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

let client;
let session;
let directory;
let completed = false;
let failure;
let stage = "SDK initialization";
let result;

try {
  const { CopilotClient } = await import("@github/copilot-sdk");
  const metadata = JSON.parse(await readFile(new URL("../package.json", import.meta.resolve("@github/copilot-sdk")), "utf8"));
  directory = await mkdtemp(join(tmpdir(), "canvas-copilot-smoke-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ENVIRONMENT_KEYS.has(key.toUpperCase())));
  Object.assign(env, { HOME: directory, USERPROFILE: directory, APPDATA: directory, LOCALAPPDATA: directory });
  client = new CopilotClient({ mode: "empty", baseDirectory: directory, workingDirectory: directory, env, useLoggedInUser: false, logLevel: "none" });
  await within(async () => {
    stage = "runtime startup";
    await client.start();
    if (completed) return client.forceStop();
    stage = "runtime status";
    const status = await client.getStatus();
    if (completed) return;
    stage = "isolated session creation";
    session = await client.createSession({
      model: "gpt-4.1",
      availableTools: [],
      tools: [],
      workingDirectory: directory,
      configDirectory: directory,
      enableConfigDiscovery: false,
      enableSessionTelemetry: false,
      mcpServers: {},
      skillDirectories: [],
      pluginDirectories: [],
      infiniteSessions: { enabled: false },
      memory: { enabled: false },
      onPermissionRequest: () => ({ kind: "reject", feedback: "Runtime verification does not run tools." }),
      systemMessage: { mode: "replace", content: "Connection initialization only. Do not run tools or inference." },
    });
    if (completed) return client.forceStop();
    if (!session.sessionId || typeof status.version !== "string" || !Number.isInteger(status.protocolVersion)) throw new Error("Invalid runtime response");
    result = { sdkVersion: metadata.version, runtimeVersion: status.version, protocolVersion: status.protocolVersion, isolatedSessionCreated: true };
  }, STARTUP_TIMEOUT_MS);
} catch {
  failure = stage;
} finally {
  completed = true;
  const cleanup = async (operation, timeoutMs = CLEANUP_TIMEOUT_MS) => {
    try { await within(operation, timeoutMs); }
    catch { failure ??= "runtime cleanup"; }
  };
  if (session !== undefined) {
    await cleanup(() => session.disconnect());
    await cleanup(() => client.deleteSession(session.sessionId));
  }
  if (client !== undefined) await cleanup(() => client.forceStop());
  if (directory !== undefined) {
    await cleanup(async () => {
      if (dirname(resolve(directory)) !== resolve(tmpdir())) throw new Error("Unexpected verification directory");
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }, 7_000);
  }
}

if (failure !== undefined || result === undefined) {
  console.error(`GitHub Copilot runtime verification failed during ${failure ?? "initialization"}.`);
  process.exitCode = 1;
} else {
  console.log(JSON.stringify(result));
}
/* global setTimeout, clearTimeout, URL, process, console */
