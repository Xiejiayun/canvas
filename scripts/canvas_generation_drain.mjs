/* global AbortSignal, Buffer, URL, URLSearchParams, console, fetch, process, setTimeout */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliCompressSync, constants } from "node:zlib";

const executeFile = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const NAME = /^[a-z0-9][a-z0-9-]{0,252}$/u;
const LEASE = /^[a-z0-9-]{1,80}$/u;
const MARKER = "CANVAS_GENERATION_DRAIN:";

function requireValue(value, name, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${name} is missing or invalid.`);
  return value;
}

export function drainEnvironment(env) {
  return {
    subscriptionId: requireValue(env.AZURE_SUBSCRIPTION_ID, "AZURE_SUBSCRIPTION_ID", UUID),
    resourceGroup: requireValue(env.AZURE_RESOURCE_GROUP, "AZURE_RESOURCE_GROUP", /^[\w().-]{1,90}$/u),
    containerApp: requireValue(env.AZURE_CONTAINER_APP, "AZURE_CONTAINER_APP", /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/u),
  };
}

// This function is also serialized and run by Node inside the product
// container. Keep it self-contained; its injected dependencies enable real
// loopback tests without Azure or production writes.
// The CLI owns failure cleanup because only it can confirm Azure has no
// pending update. Renew and recheck ownership immediately before returning,
// including when the initial active count was zero. Keep documentation here
// outside the function so it does not consume the Azure exec query budget.
export async function executeDrainControl(operation, dependencies = {}) {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? ((milliseconds) => new Promise((done) => setTimeout(done, milliseconds)));
  const controlUrl = "http://127.0.0.1:3001";
  const leasePath = `/drain/${operation.leaseId}`;
  const ttl = 15 * 60_000;
  const deadline = now() + 10 * 60_000;

  function validateStatus(status) {
    if (status?.protocolVersion !== 1 || typeof status.draining !== "boolean"
      || !Number.isSafeInteger(status.activeGenerations) || status.activeGenerations < 0
      || (status.draining
        ? typeof status.leaseId !== "string" || !/^[a-z0-9-]{1,80}$/u.test(status.leaseId)
          || !Number.isSafeInteger(status.leaseExpiresAt) || status.leaseExpiresAt <= now()
        : status.leaseId !== null || status.leaseExpiresAt !== null)) {
      throw new Error("Invalid generation drain protocol response.");
    }
    return status;
  }

  function validateOwner(status) {
    validateStatus(status);
    if (!status.draining || status.leaseId !== operation.leaseId) throw new Error("Generation drain lease owner changed.");
    if (status.leaseExpiresAt < now() + ttl - 10_000 || status.leaseExpiresAt > now() + ttl + 10_000) {
      throw new Error("Generation drain lease expiry is invalid.");
    }
    return status;
  }

  async function request(method, path = leasePath) {
    const response = await fetchImpl(`${controlUrl}${path}`, { method, signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) throw new Error(`Generation drain ${method} returned HTTP ${response.status}.`);
    let status;
    try { status = await response.json(); } catch { throw new Error("Invalid generation drain JSON response."); }
    return validateStatus(status);
  }

  async function legacyWhenRefused(error) {
    if (!operation.bootstrapLegacy || !(error?.code === "ECONNREFUSED" || error?.cause?.code === "ECONNREFUSED")) return false;
    const health = await fetchImpl("http://127.0.0.1:3000/health", { signal: AbortSignal.timeout(10_000) })
      .catch(() => { throw new Error("Legacy product health check failed."); });
    if (health.status !== 200 || (await health.json())?.status !== "ok") throw new Error("Legacy product health check failed.");
    return true;
  }

  if (!/^[a-z0-9-]{1,80}$/u.test(operation.leaseId ?? "")) throw new Error("Invalid generation drain lease id.");
  if (operation.command === "resume") {
    const status = await request("DELETE");
    if (status.draining) throw new Error("Generation drain did not release the lease.");
    return { legacy: false, status };
  }
  if (operation.command === "assert") {
    if (operation.bootstrapLegacy) {
      try { await request("GET", "/status"); } catch (error) {
        if (await legacyWhenRefused(error)) return { legacy: true };
        throw error;
      }
      throw new Error("Legacy drain control became available; drain again before deploying.");
    }
    const status = validateOwner(await request("PUT"));
    if (status.activeGenerations !== 0) throw new Error("Generation drain is not empty.");
    return { legacy: false, status };
  }
  if (operation.command !== "drain") throw new Error("Unknown generation drain operation.");

  let status;
  try { status = await request("POST"); } catch (error) {
    if (await legacyWhenRefused(error)) return { legacy: true };
    throw error;
  }
  status = validateOwner(status);
  while (status.activeGenerations !== 0) {
    if (now() >= deadline) throw new Error("Generation drain timed out after ten minutes; existing generations continue.");
    await sleep(Math.min(5_000, deadline - now()));
    if (now() >= deadline) throw new Error("Generation drain timed out after ten minutes; existing generations continue.");
    status = validateOwner(await request("PUT"));
  }
  status = validateOwner(await request("PUT"));
  if (status.activeGenerations !== 0) throw new Error("Generation drain is not empty.");
  return { legacy: false, status };
}

export function parseDrainExecOutput(output, operationId) {
  const lines = String(output).replace(/\r/gu, "").split("\n");
  const markers = lines.filter((line) => line.startsWith(MARKER));
  if (markers.length !== 1 || !markers[0].startsWith(`${MARKER}${operationId}:`)) throw new Error("Azure exec did not return exactly one matching generation drain marker.");
  let message;
  try { message = JSON.parse(markers[0].slice(`${MARKER}${operationId}:`.length)); } catch { throw new Error("Azure exec returned an invalid generation drain marker."); }
  if (message?.operationId === operationId && message.protocolStatus === "error" && message.errorCode === "ECONNREFUSED") {
    throw new Error("Generation drain control at 127.0.0.1:3001 refused the connection (ECONNREFUSED). Older Product images do not have this listener. For a one-time legacy rollout, pause new generation requests, let active generations finish, then manually run Deploy Canvas on main with bootstrap_generation_drain=true.");
  }
  if (message?.operationId !== operationId || message.protocolStatus !== "ok" || typeof message.result?.legacy !== "boolean") {
    throw new Error(typeof message?.error === "string" ? `Generation drain failed: ${message.error}` : "Azure exec did not confirm generation drain success.");
  }
  const status = message.result.status;
  if (message.result.legacy && status !== undefined) throw new Error("Azure exec returned an invalid legacy generation drain result.");
  if (!message.result.legacy && (status?.protocolVersion !== 1 || typeof status.draining !== "boolean"
    || !Number.isSafeInteger(status.activeGenerations) || status.activeGenerations < 0)) throw new Error("Azure exec returned an invalid generation drain result.");
  return message.result;
}

export function drainExecCommand(operation, operationId) {
  requireValue(operationId, "operation id", UUID);
  const source = `(${executeDrainControl.toString()})(${JSON.stringify(operation)}).then(result=>{console.log(${JSON.stringify(`${MARKER}${operationId}:`)}+JSON.stringify({operationId:${JSON.stringify(operationId)},protocolStatus:'ok',result}))}).catch(error=>{console.log(${JSON.stringify(`${MARKER}${operationId}:`)}+JSON.stringify({operationId:${JSON.stringify(operationId)},protocolStatus:'error',error:error.message,errorCode:error.code==='ECONNREFUSED'||error.cause?.code==='ECONNREFUSED'?'ECONNREFUSED':undefined}));process.exitCode=1})`;
  // Azure puts the entire command in the WebSocket query. Uncompressed
  // source exceeds its query limit and fails the handshake before Node runs.
  const encoded = brotliCompressSync(Buffer.from(source), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).toString("base64url");
  const command = `node -e "eval(require('node:zlib').brotliDecompressSync(Buffer.from('${encoded}','base64url')).toString())"`;
  if (new URLSearchParams({ command }).toString().length > 2000) throw new Error("Generation drain command exceeds the Azure exec query limit.");
  return command;
}

export async function runAzure(args) {
  let command = "az";
  let commandArgs = args;
  if (process.platform === "win32") {
    const { stdout } = await executeFile("where.exe", ["az"]);
    const executable = stdout.split(/\r?\n/u).find((path) => /\.(?:cmd|exe)$/iu.test(path));
    if (!executable) throw new Error("Azure CLI was not found.");
    if (/\.cmd$/iu.test(executable)) {
      command = resolve(dirname(executable), "..", "python.exe");
      if (!existsSync(command)) throw new Error("Azure CLI's Python runtime was not found; cannot safely invoke az.cmd.");
      commandArgs = ["-IBm", "azure.cli", ...args];
    } else command = executable;
  } else if (args[0] === "containerapp" && args[1] === "exec") {
    command = "python3";
    commandArgs = [fileURLToPath(new URL("./azure_containerapp_exec.py", import.meta.url)), "az", ...args];
  }
  try {
    const { stdout, stderr } = await executeFile(command, commandArgs, { timeout: 12 * 60_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

function azureScope(environment) {
  return ["--subscription", environment.subscriptionId, "--resource-group", environment.resourceGroup, "--name", environment.containerApp];
}

async function azureJson(args, dependencies) {
  const result = await dependencies.runAzure([...args, "--output", "json", "--only-show-errors"]);
  if (result.code !== 0) throw new Error(`Azure ${args.slice(0, 3).join(" ")} failed (exit ${result.code}).`);
  try { return JSON.parse(result.stdout); } catch { throw new Error("Azure returned invalid JSON."); }
}

async function replicas(environment, revision, dependencies) {
  return azureJson(["containerapp", "replica", "list", ...azureScope(environment), "--revision", revision,
    "--query", "[].{name:name,containers:properties.containers[].{name:name,ready:ready}}"], dependencies);
}

export async function discoverDrainTarget(environment, dependencies) {
  const app = await azureJson(["containerapp", "show", ...azureScope(environment), "--query",
    "{name:name,revision:properties.latestReadyRevisionName,mode:properties.configuration.activeRevisionsMode,minReplicas:properties.template.scale.minReplicas,maxReplicas:properties.template.scale.maxReplicas}"], dependencies);
  if (app?.name !== environment.containerApp || app.mode !== "Single" || app.minReplicas !== 1 || app.maxReplicas !== 1) throw new Error("Generation drain requires the configured app in Single revision mode with min/max replicas equal to one.");
  const revision = requireValue(app.revision, "ready revision", NAME);
  if (!revision.startsWith(`${environment.containerApp}--`)) throw new Error("Ready revision does not belong to the configured app.");
  const items = await replicas(environment, revision, dependencies);
  if (!Array.isArray(items) || items.length !== 1) throw new Error("Generation drain requires exactly one replica.");
  const product = items[0]?.containers?.filter((container) => container.name === "product");
  if (product?.length !== 1 || product[0].ready !== true) throw new Error("Generation drain requires exactly one ready product container.");
  const replica = requireValue(items[0].name, "ready replica", NAME);
  if (!replica.startsWith(`${revision}-`)) throw new Error("Ready replica does not belong to the selected revision.");
  return { revision, replica };
}

function validateSavedState(state, environment) {
  if (state?.version !== 1 || typeof state.legacy !== "boolean" || !["pending", "drained", "resumed"].includes(state.phase)
    || Object.keys(environment).some((key) => state[key] !== environment[key])) throw new Error("Generation drain state does not match the configured app.");
  requireValue(state.leaseId, "saved lease id", LEASE);
  requireValue(state.revision, "saved revision", NAME);
  requireValue(state.replica, "saved replica", NAME);
  if (!state.revision.startsWith(`${environment.containerApp}--`) || !state.replica.startsWith(`${state.revision}-`)) throw new Error("Invalid generation drain target in saved state.");
  return state;
}

async function remoteOperation(state, command, dependencies, bootstrapLegacy = false) {
  const operationId = dependencies.nonce();
  const result = await dependencies.runAzure(["containerapp", "exec", ...azureScope(state), "--revision", state.revision,
    "--replica", state.replica, "--container", "product", "--command", drainExecCommand({ command, leaseId: state.leaseId, bootstrapLegacy }, operationId)]);
  // A successful az process exit can accompany a failed remote command.
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  let response;
  try { response = parseDrainExecOutput(output, operationId); } catch (error) {
    // Azure tracebacks can contain URLs and credentials. Report only numeric
    // transport status alongside the protocol error, never the raw output.
    const handshakeStatus = /Handshake status ([1-5]\d{2})\b/u.exec(output)?.[1];
    const exitCode = Number.isInteger(result.code) ? result.code : "unknown";
    throw new Error(`${error.message} (Azure exec exit ${exitCode}${handshakeStatus ? `; WebSocket handshake HTTP ${handshakeStatus}` : ""}).`);
  }
  if (result.code !== 0) throw new Error(`Azure exec failed despite a generation drain marker (exit ${result.code}).`);
  if (response.legacy && !bootstrapLegacy) throw new Error("Unexpected legacy generation drain response.");
  if (!response.legacy) {
    const status = response.status;
    if (command === "resume") {
      if (status.draining || status.leaseId !== null || status.leaseExpiresAt !== null) throw new Error("Generation drain did not release the lease.");
    } else if (!status.draining || status.leaseId !== state.leaseId || status.activeGenerations !== 0
      || !Number.isSafeInteger(status.leaseExpiresAt) || status.leaseExpiresAt < dependencies.now() + 14 * 60_000
      || status.leaseExpiresAt > dependencies.now() + 16 * 60_000) {
      throw new Error("Generation drain result has an invalid owner, expiry, or active count.");
    }
  }
  return response;
}

async function resumeTarget(state, dependencies) {
  if (state.legacy) return { skipped: "legacy" };
  const revisions = await azureJson(["containerapp", "revision", "list", ...azureScope(state), "--query", "[].{name:name,active:properties.active}"], dependencies);
  if (!Array.isArray(revisions)) throw new Error("Azure returned an invalid revision list during lease cleanup.");
  const matches = revisions.filter((revision) => revision.name === state.revision);
  if (matches.length === 0) {
    const current = await discoverDrainTarget(state, dependencies);
    if (current.revision === state.revision) throw new Error("Generation drain target disappeared while still current.");
    return { skipped: "removed revision" };
  }
  if (matches.length !== 1 || typeof matches[0].active !== "boolean") throw new Error("Azure returned an ambiguous revision during lease cleanup.");
  if (!matches[0].active) return { skipped: "deactivated revision" };
  const app = await azureJson(["containerapp", "show", ...azureScope(state), "--query",
    "{provisioningState:properties.provisioningState,latestRevisionName:properties.latestRevisionName,latestReadyRevisionName:properties.latestReadyRevisionName}"], dependencies);
  if (app?.provisioningState !== "Succeeded" || typeof app.latestRevisionName !== "string"
    || !app.latestRevisionName.startsWith(`${state.containerApp}--`) || app.latestRevisionName !== app.latestReadyRevisionName) {
    throw new Error("Azure rollout is still pending or unconfirmed; retaining the generation lease until it expires.");
  }
  const items = await replicas(state, state.revision, dependencies);
  const targets = Array.isArray(items) ? items.filter((item) => item.name === state.replica) : [];
  if (targets.length !== 1) throw new Error("Active generation drain target replica disappeared; lease cleanup could not be confirmed.");
  return remoteOperation(state, "resume", dependencies);
}

export async function runCanvasGenerationDrain(args, injected = {}) {
  const dependencies = {
    env: process.env, runAzure, nonce: randomUUID, now: Date.now,
    readState: (path) => JSON.parse(readFileSync(path, "utf8")),
    writeState: (path, state) => writeFileSync(path, `${JSON.stringify(state)}\n`, { mode: 0o600 }),
    ...injected,
  };
  const [command, statePath, leaseId, flag] = args;
  if (!statePath || (command === "drain" ? args.length < 3 || args.length > 4 || flag !== undefined && flag !== "--bootstrap-legacy"
    : !["assert", "resume"].includes(command) || args.length !== 2)) {
    throw new Error("Usage: canvas_generation_drain.mjs drain <state.json> <leaseId> [--bootstrap-legacy] | assert <state.json> | resume <state.json>");
  }
  const environment = drainEnvironment(dependencies.env);
  if (command === "drain") {
    requireValue(leaseId, "lease id", LEASE);
    const target = await discoverDrainTarget(environment, dependencies);
    const state = { version: 1, ...environment, ...target, leaseId, legacy: false, phase: "pending" };
    await dependencies.writeState(statePath, state);
    try {
      const result = await remoteOperation(state, "drain", dependencies, flag === "--bootstrap-legacy");
      state.legacy = result.legacy;
      const current = await discoverDrainTarget(environment, dependencies);
      if (current.revision !== state.revision || current.replica !== state.replica) throw new Error("Generation drain target changed while waiting.");
      state.phase = "drained";
      await dependencies.writeState(statePath, state);
      return state;
    } catch (error) {
      try { await resumeTarget(state, dependencies); } catch (cleanupError) { throw new Error(`${error.message} Lease cleanup could not be confirmed: ${cleanupError.message}`); }
      throw error;
    }
  }
  const state = validateSavedState(await dependencies.readState(statePath), environment);
  if (command === "resume") {
    const result = await resumeTarget(state, dependencies);
    state.phase = "resumed";
    await dependencies.writeState(statePath, state);
    return result;
  }
  if (state.phase !== "drained") throw new Error("Generation drain has not completed successfully.");
  const current = await discoverDrainTarget(environment, dependencies);
  if (current.revision !== state.revision || current.replica !== state.replica) throw new Error("Generation drain target changed before deployment.");
  return remoteOperation(state, "assert", dependencies, state.legacy);
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.info(JSON.stringify(await runCanvasGenerationDrain(process.argv.slice(2)))); }
  catch (error) { console.error(error instanceof Error ? error.message : "Generation drain failed."); process.exitCode = 1; }
}
