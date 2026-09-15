/* global Response, URL, URLSearchParams, fetch, process, structuredClone */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  discoverDrainTarget, drainEnvironment, drainExecCommand, executeDrainControl,
  parseDrainExecOutput, runCanvasGenerationDrain,
} from "../canvas_generation_drain.mjs";

const NONCE = "11111111-2222-4333-8444-555555555555";
const NOW = 1_000_000_000;
const ENV = { AZURE_SUBSCRIPTION_ID: NONCE, AZURE_RESOURCE_GROUP: "canvas-rg", AZURE_CONTAINER_APP: "canvas" };
const TARGET = { revision: "canvas--release-1", replica: "canvas--release-1-abc123" };
const APP = { name: "canvas", revision: TARGET.revision, mode: "Single", minReplicas: 1, maxReplicas: 1,
  provisioningState: "Succeeded", latestRevisionName: TARGET.revision, latestReadyRevisionName: TARGET.revision };
const REPLICAS = [{ name: TARGET.replica, containers: [{ name: "product", ready: true }, { name: "browser-runner", ready: true }] }];
const STATE = { version: 1, ...drainEnvironment(ENV), ...TARGET, leaseId: "release-1", legacy: false, phase: "drained" };

function status(overrides = {}) {
  return { protocolVersion: 1, draining: true, activeGenerations: 0, leaseId: "release-1", leaseExpiresAt: NOW + 900_000, ...overrides };
}
function released(overrides) { return status({ draining: false, leaseId: null, leaseExpiresAt: null, ...overrides }); }
function marker(result = { legacy: false, status: status() }, overrides = {}) {
  return `CANVAS_GENERATION_DRAIN:${NONCE}:${JSON.stringify({ operationId: NONCE, protocolStatus: "ok", result, ...overrides })}\n`;
}
function response(body, httpStatus = 200) { return new Response(JSON.stringify(body), { status: httpStatus }); }
function controlFixture(sequence) {
  const requests = [];
  let time = NOW;
  return {
    requests,
    dependencies: {
      now: () => time,
      sleep: async (milliseconds) => { time += milliseconds; },
      fetchImpl: async (url, options = {}) => {
        requests.push({ url, method: options.method ?? "GET" });
        const next = sequence.shift();
        if (next instanceof Error) throw next;
        if (!next) throw new Error("Unexpected request");
        return typeof next === "function" ? next(time) : response(next);
      },
    },
  };
}
function cliFixture(overrides = {}) {
  const calls = [];
  const writes = [];
  let state = structuredClone(STATE);
  const dependencies = {
    env: ENV, now: () => NOW, nonce: () => NONCE,
    readState: async () => state,
    writeState: async (_path, next) => { state = structuredClone(next); writes.push(state); },
    runAzure: async (args) => {
      calls.push(args);
      const key = args.slice(0, 3).join(" ");
      if (key === "containerapp show --subscription") return { code: 0, stdout: JSON.stringify(APP) };
      if (key === "containerapp replica list") return { code: 0, stdout: JSON.stringify(REPLICAS) };
      if (key === "containerapp revision list") return { code: 0, stdout: JSON.stringify([{ name: TARGET.revision, active: true }]) };
      if (args[1] === "exec") return { code: 0, stdout: marker() };
      throw new Error(`Unexpected Azure call: ${key}`);
    },
    ...overrides,
  };
  return { calls, writes, dependencies };
}

test("exec markers reject zero/missing/repeated/mismatched/false outcomes even when the CLI exits zero", () => {
  for (const output of ["", "0\n", "INFO: received success status from cluster\n", marker() + marker(), marker().replace(NONCE, "wrong"), marker(undefined, { protocolStatus: false }), marker(undefined, { operationId: "wrong" }), marker(undefined, { result: false }), marker(undefined, { protocolStatus: "error", error: "HTTP 409" }), marker({ legacy: true, status: status({ activeGenerations: 1 }) })]) {
    assert.throws(() => parseDrainExecOutput(output, NONCE));
  }
  assert.deepEqual(parseDrainExecOutput(`INFO: connected\r\n${marker()}INFO: disconnected\n`, NONCE), { legacy: false, status: status() });
});

test("drain waits and renews until admitted generations finish, then checks ownership once more", async () => {
  const fixture = controlFixture([status({ activeGenerations: 1 }), (time) => response(status({ leaseExpiresAt: time + 900_000 })), (time) => response(status({ leaseExpiresAt: time + 900_000 }))]);
  const result = await executeDrainControl({ command: "drain", leaseId: STATE.leaseId }, fixture.dependencies);
  assert.equal(result.status.activeGenerations, 0);
  assert.deepEqual(fixture.requests.map((request) => request.method), ["POST", "PUT", "PUT"]);
  assert.ok(fixture.requests.every((request) => request.url === "http://127.0.0.1:3001/drain/release-1"));
});

test("drain rejects invalid protocol, owner, expiry and activity and leaves cleanup to the CLI", async () => {
  for (const invalid of [status({ protocolVersion: 2 }), status({ leaseId: "another-release" }), status({ leaseExpiresAt: NOW }), status({ leaseExpiresAt: NOW + 100_000 }), status({ activeGenerations: -1 }), status({ activeGenerations: 0.5 }), released()]) {
    const fixture = controlFixture([invalid]);
    await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId }, fixture.dependencies));
    assert.deepEqual(fixture.requests.map((request) => request.method), ["POST"]);
  }
});

test("drain timeout leaves the lease for CLI cleanup without cancelling the running generation", async () => {
  const requests = [];
  let time = NOW;
  await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId }, {
    now: () => time,
    sleep: async (milliseconds) => { time += milliseconds; },
    fetchImpl: async (url, options) => {
      requests.push({ url, method: options.method });
      return response(status({ activeGenerations: 1, leaseExpiresAt: time + 900_000 }));
    },
  }), /timed out after ten minutes/u);
  assert.equal(time - NOW, 600_000);
  assert.equal(requests.at(-1).method, "PUT");
  assert.ok(requests.every((request) => request.url.endsWith("/drain/release-1")));
  assert.ok(requests.every((request) => ["POST", "PUT"].includes(request.method)));
});

test("a concurrent resume prevents background renewal from reacquiring the lease", async () => {
  const fixture = controlFixture([status({ activeGenerations: 1 }), () => response({ error: "not_owner" }, 409)]);
  await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId }, fixture.dependencies), /PUT returned HTTP 409/u);
  assert.deepEqual(fixture.requests.map((request) => request.method), ["POST", "PUT"]);
});

test("only explicit legacy bootstrap can bypass ECONNREFUSED with healthy Product", async () => {
  const refused = () => Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  const fixture = controlFixture([refused(), { status: "ok" }]);
  assert.deepEqual(await executeDrainControl({ command: "drain", leaseId: STATE.leaseId, bootstrapLegacy: true }, fixture.dependencies), { legacy: true });
  assert.equal(fixture.requests[1].url, "http://127.0.0.1:3000/health");
  for (const [error, bootstrapLegacy] of [[refused(), false], [Object.assign(new Error("timeout"), { name: "TimeoutError" }), true], [status({ protocolVersion: 0 }), true]]) {
    const failure = controlFixture([error]);
    await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId, bootstrapLegacy }, failure.dependencies));
    assert.equal(failure.requests.some((request) => request.url.endsWith("/health")), false);
  }
  const unhealthy = controlFixture([refused(), { status: "failed" }]);
  await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId, bootstrapLegacy: true }, unhealthy.dependencies), /health check failed/u);
  const unavailable = controlFixture([refused(), refused()]);
  await assert.rejects(executeDrainControl({ command: "drain", leaseId: STATE.leaseId, bootstrapLegacy: true }, unavailable.dependencies), /health check failed/u);
});

test("assert renews an owned empty drain and legacy assertion never bypasses available control", async () => {
  const good = controlFixture([status()]);
  await executeDrainControl({ command: "assert", leaseId: STATE.leaseId }, good.dependencies);
  assert.deepEqual(good.requests.map((request) => request.method), ["PUT"]);
  for (const invalid of [status({ activeGenerations: 1 }), status({ leaseId: "other" }), status({ leaseExpiresAt: NOW - 1 })]) {
    const fixture = controlFixture([invalid]);
    await assert.rejects(executeDrainControl({ command: "assert", leaseId: STATE.leaseId }, fixture.dependencies));
  }
  const legacy = controlFixture([status({ activeGenerations: 1 })]);
  await assert.rejects(executeDrainControl({ command: "assert", leaseId: STATE.leaseId, bootstrapLegacy: true }, legacy.dependencies), /became available/u);
});

test("target discovery is explicit about Azure scope and fails closed for multiple instances", async () => {
  const fixture = cliFixture();
  assert.deepEqual(await discoverDrainTarget(drainEnvironment(ENV), fixture.dependencies), TARGET);
  for (const call of fixture.calls) {
    for (const [flag, value] of [["--subscription", NONCE], ["--resource-group", ENV.AZURE_RESOURCE_GROUP], ["--name", "canvas"]]) assert.equal(call[call.indexOf(flag) + 1], value);
    assert.ok(call.includes("--query"));
    assert.doesNotMatch(call.join(" "), /secret|\.env/iu);
  }
  for (const app of [{ ...APP, mode: "Multiple" }, { ...APP, minReplicas: 0 }, { ...APP, maxReplicas: 2 }]) {
    await assert.rejects(discoverDrainTarget(drainEnvironment(ENV), { runAzure: async () => ({ code: 0, stdout: JSON.stringify(app) }) }), /Single revision mode/u);
  }
  for (const items of [[], [...REPLICAS, ...REPLICAS], [{ ...REPLICAS[0], containers: [{ name: "product", ready: false }] }]]) {
    await assert.rejects(discoverDrainTarget(drainEnvironment(ENV), { runAzure: async (args) => ({ code: 0, stdout: JSON.stringify(args[1] === "show" ? APP : items) }) }), /exactly one/u);
  }
  for (const key of Object.keys(ENV)) assert.throws(() => drainEnvironment({ ...ENV, [key]: "" }), /invalid/u);
});

test("CLI and remote control reject lease ids outside the server contract before requests", async () => {
  for (const leaseId of ["UPPER", "under_score", "x".repeat(81), "", "lease/other"]) {
    const fixture = cliFixture();
    await assert.rejects(runCanvasGenerationDrain(["drain", "state.json", leaseId], fixture.dependencies), /lease id/u);
    assert.equal(fixture.calls.length, 0);
    const control = controlFixture([]);
    await assert.rejects(executeDrainControl({ command: "drain", leaseId }, control.dependencies), /lease id/u);
    assert.equal(control.requests.length, 0);
  }
});

test("CLI writes cleanup state before acquiring, verifies target afterward and records the drained state", async () => {
  const fixture = cliFixture();
  const original = fixture.dependencies.runAzure;
  fixture.dependencies.runAzure = async (args) => {
    if (args[1] === "exec") assert.equal(fixture.writes[0].phase, "pending");
    return original(args);
  };
  const result = await runCanvasGenerationDrain(["drain", "state.json", STATE.leaseId], fixture.dependencies);
  assert.equal(result.phase, "drained");
  assert.deepEqual(fixture.writes.map((state) => state.phase), ["pending", "drained"]);
  assert.equal(fixture.calls.filter((args) => args[1] === "show").length, 2);
});

test("CLI assertion refuses changed revisions, replaced replicas, active counts, stale leases and a zero exit without a marker", async () => {
  for (const mutate of [
    (args) => args[1] === "show" ? { code: 0, stdout: JSON.stringify({ ...APP, revision: "canvas--replacement" }) } : { code: 0, stdout: JSON.stringify([{ ...REPLICAS[0], name: "canvas--replacement-abc" }]) },
    (args) => args[1] === "show" ? { code: 0, stdout: JSON.stringify(APP) } : { code: 0, stdout: JSON.stringify([{ ...REPLICAS[0], name: `${TARGET.revision}-replacement` }]) },
  ]) await assert.rejects(runCanvasGenerationDrain(["assert", "state.json"], cliFixture({ runAzure: async (args) => mutate(args) }).dependencies), /target changed/u);
  for (const stdout of ["0\n", marker({ legacy: false, status: status({ leaseId: "other" }) }), marker({ legacy: false, status: status({ leaseExpiresAt: NOW + 60_000 }) }), marker({ legacy: false, status: status({ activeGenerations: 1 }) })]) {
    const fixture = cliFixture();
    const original = fixture.dependencies.runAzure;
    fixture.dependencies.runAzure = async (args) => args[1] === "exec" ? { code: 0, stdout } : original(args);
    await assert.rejects(runCanvasGenerationDrain(["assert", "state.json"], fixture.dependencies));
  }
});

test("CLI drain releases the saved target when a replica changes during its wait", async () => {
  const fixture = cliFixture();
  const original = fixture.dependencies.runAzure;
  let showCalls = 0;
  let execCalls = 0;
  fixture.dependencies.runAzure = async (args) => {
    if (args[1] === "show") showCalls += 1;
    if (args[1] === "replica" && showCalls === 2) {
      showCalls += 1;
      return { code: 0, stdout: JSON.stringify([{ ...REPLICAS[0], name: `${TARGET.revision}-replacement` }]) };
    }
    if (args[1] === "exec") {
      execCalls += 1;
      return { code: 0, stdout: execCalls === 1 ? marker() : marker({ legacy: false, status: released() }) };
    }
    return original(args);
  };
  await assert.rejects(runCanvasGenerationDrain(["drain", "state.json", STATE.leaseId], fixture.dependencies), /target changed while waiting/u);
  assert.equal(execCalls, 2);
  assert.deepEqual(fixture.writes.map((state) => state.phase), ["pending"]);
});

test("resume skips deactivated revisions and reports an active missing replica instead of silently succeeding", async () => {
  const inactive = cliFixture();
  const original = inactive.dependencies.runAzure;
  inactive.dependencies.runAzure = async (args) => args[1] === "revision" ? { code: 0, stdout: JSON.stringify([{ name: TARGET.revision, active: false }]) } : original(args);
  assert.deepEqual(await runCanvasGenerationDrain(["resume", "state.json"], inactive.dependencies), { skipped: "deactivated revision" });
  assert.equal(inactive.calls.some((args) => args[1] === "exec"), false);
  const missing = cliFixture();
  const missingOriginal = missing.dependencies.runAzure;
  missing.dependencies.runAzure = async (args) => args[1] === "replica" ? { code: 0, stdout: "[]" } : missingOriginal(args);
  await assert.rejects(runCanvasGenerationDrain(["resume", "state.json"], missing.dependencies), /cleanup could not be confirmed/u);
});

test("resume retains an active lease while Azure rollout is pending or unconfirmed", async () => {
  for (const app of [
    { ...APP, provisioningState: "Updating" },
    { ...APP, provisioningState: "Failed" },
    { ...APP, latestRevisionName: "canvas--pending-release" },
    { ...APP, latestReadyRevisionName: null },
    {},
  ]) {
    const fixture = cliFixture();
    const original = fixture.dependencies.runAzure;
    fixture.dependencies.runAzure = async (args) => args[1] === "show" ? { code: 0, stdout: JSON.stringify(app) } : original(args);
    await assert.rejects(runCanvasGenerationDrain(["resume", "state.json"], fixture.dependencies), /rollout is still pending or unconfirmed/u);
    assert.equal(fixture.calls.some((args) => args[1] === "exec"), false);
    assert.equal(fixture.writes.length, 0);
  }
  const stable = cliFixture();
  const original = stable.dependencies.runAzure;
  stable.dependencies.runAzure = async (args) => args[1] === "exec" ? { code: 0, stdout: marker({ legacy: false, status: released() }) } : original(args);
  await runCanvasGenerationDrain(["resume", "state.json"], stable.dependencies);
  assert.equal(stable.writes.at(-1).phase, "resumed");
});

test("failed drain acquisition releases only after Azure confirms there is no pending rollout", async () => {
  for (const pending of [false, true]) {
    const fixture = cliFixture();
    const original = fixture.dependencies.runAzure;
    let executions = 0;
    fixture.dependencies.runAzure = async (args) => {
      if (args[1] === "exec") {
        executions += 1;
        // The remote POST may have acquired a lease before transport failed.
        return executions === 1 ? { code: 0, stdout: "connection lost\n" }
          : { code: 0, stdout: marker({ legacy: false, status: released({ activeGenerations: 1 }) }) };
      }
      if (args[1] === "show" && pending) return { code: 0, stdout: JSON.stringify({ ...APP, latestRevisionName: "canvas--pending-release" }) };
      return original(args);
    };
    await assert.rejects(runCanvasGenerationDrain(["drain", "state.json", STATE.leaseId], fixture.dependencies), pending
      ? /Lease cleanup could not be confirmed: Azure rollout is still pending/u : /exactly one matching generation drain marker/u);
    assert.equal(executions, pending ? 1 : 2);
    assert.deepEqual(fixture.writes.map((state) => state.phase), ["pending"]);
  }
});

test("remote commands fit Azure exec's encoded query limit for every operation and maximum lease length", () => {
  const operationId = "ed125964-b2f3-4a87-923c-07165e984abc";
  const leaseId = "0123456789abcdefghijklmnopqrstuvwxyz-9876543210zyxwvutsrqponmlkjihgfedcba-123456";
  assert.equal(leaseId.length, 80);
  for (const command of ["drain", "assert", "resume"]) {
    for (const bootstrapLegacy of [false, true]) {
      const startupCommand = drainExecCommand({ command, leaseId, bootstrapLegacy }, operationId);
      assert.ok(new URLSearchParams({ command: startupCommand }).toString().length <= 2000);
    }
  }
  assert.throws(() => drainExecCommand({ command: "drain", leaseId: randomBytes(4096).toString("base64url") }, operationId), /Azure exec query limit/u);
});

test("exec marker failures report safe transport context without exposing raw Azure output", async () => {
  const fixture = cliFixture();
  const original = fixture.dependencies.runAzure;
  fixture.dependencies.runAzure = async (args) => args[1] === "exec" ? {
    code: 1, stdout: "", stderr: "ERROR: Handshake status 404 Not Found -+-+- https://exec.example/?access_token=private-token\n",
  } : original(args);
  await assert.rejects(runCanvasGenerationDrain(["assert", "state.json"], fixture.dependencies), (error) => {
    assert.match(error.message, /exactly one matching generation drain marker/u);
    assert.match(error.message, /Azure exec exit 1; WebSocket handshake HTTP 404/u);
    assert.doesNotMatch(error.message, /exec\.example|access_token|private-token/u);
    return true;
  });
});

test("complete remote command runs as actual Node code and keeps injected inputs out of shell syntax", async () => {
  const command = drainExecCommand({ command: "unknown", leaseId: STATE.leaseId }, NONCE);
  // Azure parses the surrounding double quotes. Execute the entire -e
  // argument, including its decompression bootstrap, without rebuilding it.
  const source = /^node -e "([^"]+)"$/u.exec(command)?.[1];
  assert.ok(source);
  await assert.rejects(promisify(execFile)("node", ["-e", source]), (error) => {
    assert.equal(error.code, 1);
    assert.throws(() => parseDrainExecOutput(error.stdout, NONCE), /Unknown generation drain operation/u);
    return true;
  });
});

test("a real remote connection refusal explains the explicit legacy rollout even when Azure exits zero", async () => {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  const redirect = `const originalFetch=fetch;globalThis.fetch=(url,options)=>originalFetch(String(url).replace(/127\\.0\\.0\\.1:300[01]/u,'127.0.0.1:${port}'),options);`;
  for (const bootstrapLegacy of [false, true]) {
    const command = drainExecCommand({ command: "drain", leaseId: STATE.leaseId, bootstrapLegacy }, NONCE);
    const source = /^node -e "([^"]+)"$/u.exec(command)?.[1];
    assert.ok(source);
    const failure = await promisify(execFile)(process.execPath, ["-e", `${redirect}${source}`]).catch((error) => error);
    assert.equal(failure.code, 1);
    const message = JSON.parse(failure.stdout.trim().slice(`CANVAS_GENERATION_DRAIN:${NONCE}:`.length));
    assert.equal(message.protocolStatus, "error");
    assert.equal(message.errorCode, bootstrapLegacy ? undefined : "ECONNREFUSED");
    const fixture = cliFixture();
    const original = fixture.dependencies.runAzure;
    fixture.dependencies.runAzure = async (args) => args[1] === "exec" ? { code: 0, stdout: failure.stdout } : original(args);
    await assert.rejects(runCanvasGenerationDrain(["assert", "state.json"], fixture.dependencies), (error) => {
      assert.match(error.message, /Azure exec exit 0/u);
      if (bootstrapLegacy) {
        assert.match(error.message, /Legacy product health check failed/u);
        assert.doesNotMatch(error.message, /3001|bootstrap_generation_drain/u);
      } else {
        assert.match(error.message, /127\.0\.0\.1:3001 refused the connection \(ECONNREFUSED\)/u);
        assert.match(error.message, /Older Product images/u);
        assert.match(error.message, /pause new generation requests, let active generations finish/u);
        assert.match(error.message, /manually run Deploy Canvas on main with bootstrap_generation_drain=true/u);
      }
      return true;
    });
  }
});

test("remote failure markers include only the allowlisted cause code, never raw causes or stacks", async () => {
  const command = drainExecCommand({ command: "drain", leaseId: STATE.leaseId }, NONCE);
  const source = /^node -e "([^"]+)"$/u.exec(command)?.[1];
  assert.ok(source);
  for (const code of ["ECONNREFUSED", "https://private.example/?access_token=private-token"]) {
    const cause = { code, message: "private-token", stack: "private-stack", address: "private-address" };
    const setup = `globalThis.fetch=async()=>{throw new TypeError('fetch failed',{cause:${JSON.stringify(cause)}})};`;
    const failure = await promisify(execFile)(process.execPath, ["-e", `${setup}${source}`]).catch((error) => error);
    assert.equal(failure.code, 1);
    const message = JSON.parse(failure.stdout.trim().slice(`CANVAS_GENERATION_DRAIN:${NONCE}:`.length));
    assert.equal(message.errorCode, code === "ECONNREFUSED" ? code : undefined);
    assert.doesNotMatch(failure.stdout, /private|access_token|stack|address/u);
    assert.throws(() => parseDrainExecOutput(failure.stdout, NONCE), (error) => {
      assert.doesNotMatch(error.message, /private|access_token|stack|address/u);
      return true;
    });
  }
});

test("real loopback HTTP verifies POST, PUT and DELETE response parsing", async () => {
  const methods = [];
  const server = createServer((request, result) => {
    methods.push(request.method);
    result.setHeader("content-type", "application/json");
    result.end(JSON.stringify(request.method === "DELETE" ? released() : status()));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const localFetch = (url, options) => fetch(String(url).replace("127.0.0.1:3001", `127.0.0.1:${server.address().port}`), options);
    await executeDrainControl({ command: "drain", leaseId: STATE.leaseId }, { fetchImpl: localFetch, now: () => NOW });
    await executeDrainControl({ command: "resume", leaseId: STATE.leaseId }, { fetchImpl: localFetch, now: () => NOW });
    assert.deepEqual(methods, ["POST", "PUT", "DELETE"]);
  } finally { await new Promise((done) => server.close(done)); }
});

test("Linux wrapper supplies the terminal Azure CLI requires while preserving marker output and exit code", { skip: process.platform === "win32" }, async () => {
  const execute = promisify(execFile);
  const wrapper = fileURLToPath(new URL("../azure_containerapp_exec.py", import.meta.url));
  const probe = "import os,sys,tty; assert os.isatty(0); tty.setcbreak(0); print('CANVAS_PTY_OK'); sys.exit(0)";
  await assert.rejects(execute("python3", ["-c", probe]));
  const result = await execute("python3", [wrapper, "python3", "-c", probe]);
  assert.equal(result.stdout.trim(), "CANVAS_PTY_OK");
  await assert.rejects(execute("python3", [wrapper, "python3", "-c", "import sys; sys.exit(7)"]), (error) => error.code === 7);
});
