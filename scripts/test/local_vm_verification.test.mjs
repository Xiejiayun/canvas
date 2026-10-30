import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import { resolveVerificationVm, runVmUiVerification, validateVmUiEvidence, verificationVmEnvironment } from "../local_vm_verification.mjs";

const SUBSCRIPTION = "11111111-2222-3333-4444-555555555555";
const ATTEMPT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const VM_ID = "22222222-3333-4444-5555-666666666666";
const VM_RESOURCE = `/subscriptions/${SUBSCRIPTION}/resourceGroups/verifiers/providers/Microsoft.Compute/virtualMachines/checker`;
const ENV = { AZURE_IMAGE_VERIFICATION_VM: "checker", AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP: "verifiers" };
const SOURCE = Buffer.from("import assert from 'node:assert/strict';\nassert.equal(2 + 2, 4);\n");
const IMAGES = ["canvas-product", "canvas-browser-runner"].map((name, index) => `registry.azurecr.io/${name}@sha256:${String(index + 1).repeat(64)}`);
const MARKER = "CANVAS_VM_UI_VERIFICATION:";
const TOKEN = "fake-private-token-do-not-log";
const hash = (value) => createHash("sha256").update(value).digest("hex");

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "canvas-vm-verification-test-"));
  t.after(() => {
    const within = relative(tmpdir(), directory);
    assert.ok(!isAbsolute(within) && within.startsWith("canvas-vm-verification-test-") && !within.includes(".."));
    rmSync(directory, { recursive: true, force: true });
  });
  const vm = { subscriptionId: SUBSCRIPTION, resourceGroup: "verifiers", name: "checker", resourceId: VM_RESOURCE, vmId: VM_ID, location: "japaneast" };
  const plan = { id: "01234567-89ab-cdef-0123-456789abcdef", source: { head: "a".repeat(40) }, target: { subscriptionId: SUBSCRIPTION, registry: "registry" }, registry: "registry.azurecr.io", verificationVm: vm };
  const state = { calls: [], clock: Date.parse("2026-10-29T04:00:00Z"), list: [], states: ["Succeeded"], reads: 0,
    resource: { id: VM_RESOURCE, name: "checker", location: "japaneast", properties: { vmId: VM_ID, provisioningState: "Succeeded",
      storageProfile: { osDisk: { osType: "Linux" } }, instanceView: { statuses: [{ code: "PowerState/running" }] } } } };
  const read = (name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
  const deps = {
    now: () => state.clock, nonce: () => ATTEMPT, async sleep(ms) { state.clock += ms; }, report() {},
    async azure(args, label, options) {
      state.calls.push({ args, label, options });
      assert.equal(args.includes(TOKEN), false);
      const option = (name) => args[args.indexOf(name) + 1];
      if (args[0] === "acr") {
        assert.deepEqual(options, { sensitive: true });
        assert.equal(option("--name"), plan.target.registry);
        return { loginServer: state.wrongRegistry ? "other.azurecr.io" : plan.registry, accessToken: TOKEN };
      }
      assert.equal(args[0], "rest");
      const url = new URL(option("--url")), method = option("--method");
      assert.equal(url.searchParams.get("api-version"), "2025-04-01");
      if (method === "get" && url.pathname === VM_RESOURCE) return structuredClone(state.resource);
      if (method === "get" && url.pathname === `${VM_RESOURCE}/runCommands`) {
        if (state.deleted && (state.deleteNeverCompletes || state.deletePendingReads > 0)) {
          state.deletePendingReads--;
          return { value: [{ id: state.deleted, name: read("vm-ui-verification.claim.json").commandName }] };
        }
        return { value: state.list, ...(state.nextLink ? { nextLink: state.nextLink } : {}) };
      }
      if (method === "put") {
        assert.deepEqual(options, { sensitive: true });
        state.requestPath = option("--body").slice(1);
        assert.equal(existsSync(state.requestPath), true);
        if (process.platform !== "win32") assert.equal(statSync(state.requestPath).mode & 0o777, 0o600);
        state.request = JSON.parse(readFileSync(state.requestPath, "utf8"));
        assert.deepEqual(state.request.properties.protectedParameters, [{ name: "CANVAS_ACR_TOKEN", value: TOKEN }]);
        if (state.putFailure) throw new Error(`Sensitive Azure failure: ${TOKEN}`);
        return { id: url.pathname, properties: { provisioningState: "Succeeded" } };
      }
      if (method === "delete") {
        assert.deepEqual(options, { json: false }, "Azure DELETE may return an empty successful body.");
        if (state.deleteFailure) throw new Error("Delete failed");
        state.deleted = url.pathname;
        return undefined;
      }
      assert.equal(method, "get");
      assert.equal(existsSync(state.requestPath), false, "Private request must be removed before polling.");
      const claim = read("vm-ui-verification.claim.json");
      const marker = { ...claim.binding, attemptId: claim.attemptId, commandName: claim.commandName, status: "passed",
        kernel: "7.0.0-1014-azure", hostSeccompFilters: 0, dockerVersion: "28.5.1" };
      state.mutateMarker?.(marker);
      const executionState = state.states[Math.min(state.reads++, state.states.length - 1)];
      const result = { id: url.pathname, name: claim.commandName, location: vm.location, tags: structuredClone(state.request.tags), properties: {
        source: { script: state.request.properties.source.script }, provisioningState: "Succeeded", instanceView: {
          executionState, exitCode: state.exitCode === undefined ? 0 : state.exitCode,
          startTime: new Date(Date.parse(claim.requestedAt) + 1000).toISOString(),
          endTime: new Date(Date.parse(claim.requestedAt) + 2000).toISOString(),
          output: `${MARKER}${JSON.stringify(marker)}\n`, error: "",
        },
      } };
      state.mutateResponse?.(result, state.reads);
      return result;
    },
  };
  const input = { plan, directory, images: IMAGES, source: SOURCE };
  return { state, deps, plan, directory, read, input, run: () => runVmUiVerification(input, deps),
    validate: (evidence, overrides = {}) => validateVmUiEvidence({ ...input, evidence, ...overrides }) };
}

test("verification VM selection is optional, paired and strictly validated", () => {
  assert.equal(verificationVmEnvironment({}), undefined);
  assert.deepEqual(verificationVmEnvironment(ENV), { resourceGroup: "verifiers", name: "checker" });
  for (const env of [{ AZURE_IMAGE_VERIFICATION_VM: "checker" }, { AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP: "verifiers" },
    { ...ENV, AZURE_IMAGE_VERIFICATION_VM: "" }, { ...ENV, AZURE_IMAGE_VERIFICATION_VM: "vm;touch-x" },
    { ...ENV, AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP: "group/other" }]) assert.throws(() => verificationVmEnvironment(env), /missing or invalid/u);
});

test("VM resolution binds ARM identity, unique VM id and running Linux state without writes", async (t) => {
  const f = fixture(t);
  assert.equal(await resolveVerificationVm({ env: {}, subscriptionId: SUBSCRIPTION }), undefined);
  assert.deepEqual(await resolveVerificationVm({ env: ENV, subscriptionId: SUBSCRIPTION }, f.deps), f.plan.verificationVm);
  assert.ok(f.state.calls.every(({ args }) => args[args.indexOf("--method") + 1] === "get"));
  for (const mutate of [
    (resource) => { resource.id += "-different"; },
    (resource) => { resource.properties.vmId = "missing"; },
    (resource) => { resource.properties.storageProfile.osDisk.osType = "Windows"; },
    (resource) => { resource.properties.instanceView.statuses[0].code = "PowerState/stopped"; },
  ]) {
    const original = structuredClone(f.state.resource); mutate(f.state.resource);
    await assert.rejects(resolveVerificationVm({ env: ENV, subscriptionId: SUBSCRIPTION }, f.deps));
    f.state.resource = original;
  }
});

test("exact image and untouched source are verified with protected credentials and owned cleanup", async (t) => {
  const f = fixture(t), evidence = await f.run();
  assert.equal(evidence.status, "verified");
  assert.equal(evidence.commandCleanup, "deleted");
  assert.equal(evidence.logScope, "instanceView-last-4KB");
  assert.deepEqual(f.validate(evidence), evidence);
  assert.deepEqual(f.read("vm-ui-verification.json"), evidence);
  assert.equal(existsSync(f.state.requestPath), false);
  assert.equal(readdirSync(f.directory).some((name) => name.startsWith("vm-ui-request-")), false);
  assert.ok(f.state.deleted.endsWith(f.read("vm-ui-verification.claim.json").commandName));
  const script = f.state.request.properties.source.script;
  assert.ok(script.includes(SOURCE.toString("base64")));
  assert.ok(script.includes(hash(SOURCE)));
  assert.ok(script.includes(IMAGES[1]));
  assert.match(script, /--network none --cpus 2 --memory 3g --pids-limit 512 --workdir \/app/u);
  assert.match(script, /"pwuser"\|\["\/usr\/bin\/tini","--"\]\|linux\|amd64/u);
  assert.match(script, /CANVAS_ACR_TOKEN:\?Missing protected registry token/u);
  assert.match(script, /Seccomp_filters:/u);
  assert.match(script, /owner.*canvas.verification.attempt/u);
  assert.match(script, /if \[ "\$owner" = "\$attempt" \]/u);
  assert.doesNotMatch(script, /--entrypoint|--privileged|--cap-add|--mount|--volume|--publish|--user |seccomp=unconfined|docker.*prune/u);
  assert.ok(script.indexOf("unset CANVAS_ACR_TOKEN") < script.indexOf("$(id -u)"));
  assert.equal(script.includes(TOKEN), false);
  for (const name of readdirSync(f.directory)) assert.equal(readFileSync(join(f.directory, name), "utf8").includes(TOKEN), false);
  assert.equal(f.state.request.properties.asyncExecution, true);
  assert.equal(f.state.request.properties.timeoutInSeconds, 900);
  assert.equal(f.state.request.properties.treatFailureAsDeploymentFailure, true);
});

test("a provisioning success and default exit zero cannot authorize a pending execution", async (t) => {
  const f = fixture(t); f.state.states = ["Pending", "Running", "Succeeded"];
  const result = await f.run();
  assert.equal(result.status, "verified");
  assert.equal(f.state.clock, Date.parse("2026-10-29T04:00:20Z"));
  assert.ok(f.state.reads >= 4);
});

test("ACR resource name is independent of its DNL login server", async (t) => {
  const f = fixture(t);
  f.plan.target.registry = "jiaxie";
  f.plan.registry = "jiaxie-gub0emb9hub9e4f5.azurecr.io";
  f.input.images = IMAGES.map((image) => image.replace("registry.azurecr.io", f.plan.registry));
  const evidence = await f.run();
  assert.equal(evidence.status, "verified");
  assert.ok(f.state.request.properties.source.script.includes(`login '${f.plan.registry}'`));
  const call = f.state.calls.find(({ args }) => args[0] === "acr");
  assert.equal(call.args[call.args.indexOf("--name") + 1], "jiaxie");
});

test("missing, ambiguous, malformed and mismatched execution markers fail closed", async (t) => {
  const cases = [
    ["missing", (resource) => { resource.properties.instanceView.output = ""; }],
    ["ambiguous", (resource) => { resource.properties.instanceView.output += resource.properties.instanceView.output; }],
    ["prefixed", (resource) => { resource.properties.instanceView.output = `prefix${resource.properties.instanceView.output}`; }],
    ["malformed", (resource) => { resource.properties.instanceView.output = `${MARKER}{`; }],
    ["null", (resource) => { resource.properties.instanceView.output = `${MARKER}null`; }],
    ["oversized", (resource) => { resource.properties.instanceView.output += "x".repeat(4096); }],
  ];
  for (const [name, mutate] of cases) await t.test(name, async (t) => {
    const f = fixture(t); f.state.mutateResponse = mutate;
    await assert.rejects(f.run(), /marker|output/u);
    assert.equal(f.read("vm-ui-verification.json").status, "failed");
    assert.equal(f.state.deleted, undefined, "An invalid marker cannot prove host cleanup; retain the command.");
    assert.equal(f.read("vm-ui-verification.json").commandCleanup, "retained-unconfirmed");
  });
  for (const [name, value] of [["image", IMAGES[0]], ["sourceSha256", "b".repeat(64)], ["vmId", ATTEMPT],
    ["attemptId", VM_ID], ["head", "c".repeat(40)], ["planId", VM_ID], ["vmResourceId", `${VM_RESOURCE}-other`]]) {
    await t.test(name, async (t) => {
      const f = fixture(t); f.state.mutateMarker = (marker) => { marker[name] = value; };
      await assert.rejects(f.run(), /marker does not match/u);
    });
  }
});

test("failed, canceled, timed out and nonnumeric exit statuses cannot pass", async (t) => {
  for (const [state, exitCode] of [["Failed", 0], ["TimedOut", 0], ["Canceled", 0], ["Succeeded", 1], ["Succeeded", "0"], ["Succeeded", null]]) {
    await t.test(`${state}/${exitCode}`, async (t) => {
      const f = fixture(t); f.state.states = [state]; f.state.exitCode = exitCode;
      await assert.rejects(f.run(), /numeric exit code zero|host cleanup is unconfirmed/u);
      assert.equal(f.read("vm-ui-verification.json").status, "failed");
      assert.equal(f.state.deleted, undefined);
      assert.equal(f.read("vm-ui-verification.json").commandCleanup, "retained-unconfirmed");
    });
  }
});

test("missing instance view times and stale executions fail even with a valid marker", async (t) => {
  for (const mutate of [
    (view) => { delete view.startTime; },
    (view) => { view.startTime = "2026-10-28T00:00:00Z"; },
    (view) => { view.endTime = "2026-10-29T05:00:00Z"; },
  ]) await t.test("timestamp", async (t) => {
    const f = fixture(t); f.state.mutateResponse = (resource) => mutate(resource.properties.instanceView);
    await assert.rejects(f.run(), /timestamps/u);
  });
});

test("never-confirmed execution retains its claim and command for inspection without retrying writes", async (t) => {
  const f = fixture(t); f.state.states = ["Running"];
  f.deps.sleep = async () => { f.state.clock += 18 * 60_000; };
  await assert.rejects(f.run(), /still unconfirmed/u);
  assert.equal(f.state.deleted, undefined);
  assert.equal(f.read("vm-ui-verification.json").commandCleanup, "retained-unconfirmed");
  await assert.rejects(f.run(), /already exists/u);
  assert.equal(f.state.calls.filter(({ args }) => args.includes("put")).length, 1);
});

test("claim, existing command and changed VM identities prevent submission", async (t) => {
  await t.test("exclusive claim", async (t) => {
    const f = fixture(t); writeFileSync(join(f.directory, "vm-ui-verification.claim.json"), "{}");
    await assert.rejects(f.run(), /already claimed/u);
    assert.equal(f.state.calls.length, 0);
  });
  await t.test("existing remote command", async (t) => {
    const f = fixture(t);
    f.state.list = [{ name: `canvas-ui-${f.plan.id.slice(0, 8)}-${ATTEMPT.replaceAll("-", "")}` }];
    await assert.rejects(f.run(), /refusing to overwrite/u);
    assert.ok(f.state.calls.every(({ args }) => !args.includes("put") && args[0] !== "acr"));
  });
  await t.test("replaced VM", async (t) => {
    const f = fixture(t); f.state.resource.properties.vmId = ATTEMPT;
    await assert.rejects(f.run(), /changed after planning/u);
    assert.ok(f.state.calls.every(({ args }) => !args.includes("put")));
  });
  await t.test("foreign pagination", async (t) => {
    const f = fixture(t); f.state.nextLink = "https://example.invalid/anything";
    await assert.rejects(f.run(), /pagination/u);
    assert.ok(f.state.calls.every(({ args }) => !args.some((arg) => arg.includes("example.invalid"))));
  });
});

test("sensitive submission errors remove private request and never persist their contents", async (t) => {
  const f = fixture(t); f.state.putFailure = true;
  await assert.rejects(f.run(), (error) => !error.message.includes(TOKEN) && /unconfirmed/u.test(error.message));
  assert.equal(existsSync(f.state.requestPath), false);
  assert.equal(f.state.deleted, undefined, "An uncertain PUT is retained for explicit inspection.");
  for (const name of readdirSync(f.directory)) assert.equal(readFileSync(join(f.directory, name), "utf8").includes(TOKEN), false);
});

test("command ownership changes and cleanup errors cannot produce verified evidence", async (t) => {
  for (const target of ["script", "identity", "tag", "cleanup-race", "delete-failure"]) await t.test(target, async (t) => {
    const f = fixture(t);
    if (target === "delete-failure") f.state.deleteFailure = true;
    else f.state.mutateResponse = (resource, reads) => {
      if (target === "script" || target === "cleanup-race" && reads > 1) resource.properties.source.script += "\n# changed";
      if (target === "identity") resource.id += "-other";
      if (target === "tag") resource.tags["canvas-verification-attempt"] = VM_ID;
    };
    await assert.rejects(f.run(), /attempt|delete|Delete/u);
    assert.equal(f.state.deleted, undefined);
    assert.equal(f.read("vm-ui-verification.json").status, "failed");
  });
});

test("accepted asynchronous deletion must become absent before evidence is verified", async (t) => {
  const f = fixture(t); f.state.deletePendingReads = 2;
  const evidence = await f.run();
  assert.equal(evidence.commandCleanup, "deleted");
  assert.equal(f.state.clock, Date.parse("2026-10-29T04:00:10Z"));
  const listingCalls = f.state.calls.filter(({ args }) => args.includes("get") && new URL(args[args.indexOf("--url") + 1]).pathname.endsWith("/runCommands"));
  assert.equal(listingCalls.length, 4, "Initial ownership listing plus three deletion polls.");
});

test("a deletion accepted but never completed remains unconfirmed and blocks verification", async (t) => {
  const f = fixture(t); f.state.deleteNeverCompletes = true;
  f.deps.sleep = async () => { f.state.clock += 3 * 60_000; };
  await assert.rejects(f.run(), /not confirmed verification command deletion/u);
  const evidence = f.read("vm-ui-verification.json");
  assert.equal(evidence.status, "failed");
  assert.equal(evidence.commandCleanup, "deletion-unconfirmed");
  assert.throws(() => f.validate(evidence), /evidence/u);
  assert.equal(f.state.calls.filter(({ args }) => args.includes("delete")).length, 1);
});

test("deployment revalidation rejects changed source, digest, VM, claim and replayed evidence", async (t) => {
  const f = fixture(t), evidence = await f.run();
  assert.throws(() => f.validate(evidence, { source: Buffer.from("changed") }), /claim/u);
  assert.throws(() => f.validate(evidence, { images: [IMAGES[0], IMAGES[1].replace(/2$/u, "3")] }), /claim/u);
  const otherPlan = structuredClone(f.plan); otherPlan.verificationVm.vmId = ATTEMPT;
  assert.throws(() => f.validate(evidence, { plan: otherPlan }), /claim/u);
  const missing = structuredClone(evidence); missing.command.instanceView.exitCode = null;
  assert.throws(() => f.validate(missing), /numeric exit code zero/u);
  const changedScript = structuredClone(evidence); changedScript.command.scriptSha256 = "f".repeat(64);
  assert.throws(() => f.validate(changedScript), /script changed/u);
  const uncleared = structuredClone(evidence); uncleared.commandCleanup = "retained-unconfirmed";
  assert.throws(() => f.validate(uncleared), /evidence/u);
  const claimPath = join(f.directory, "vm-ui-verification.claim.json"), original = f.read("vm-ui-verification.claim.json");
  const replay = structuredClone(original); replay.attemptId = VM_ID;
  replay.commandName = `canvas-ui-${f.plan.id.slice(0, 8)}-${VM_ID.replaceAll("-", "")}`;
  writeFileSync(claimPath, JSON.stringify(replay));
  assert.throws(() => f.validate(evidence), /evidence/u);
  writeFileSync(claimPath, JSON.stringify(original));
  assert.deepEqual(f.validate(evidence), evidence);
});

test("mutable tags and empty source are rejected before creating a claim or Azure writes", async (t) => {
  const f = fixture(t);
  await assert.rejects(runVmUiVerification({ ...f.input, images: [IMAGES[0], "registry.azurecr.io/canvas-browser-runner:latest"] }, f.deps), /digests/u);
  await assert.rejects(runVmUiVerification({ ...f.input, source: Buffer.alloc(0) }, f.deps), /source/u);
  assert.equal(f.state.calls.length, 0);
  assert.deepEqual(readdirSync(f.directory), []);
});
