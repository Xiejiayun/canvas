import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import { assertNewerVersion, assertOwnedRevision, buildLocalRelease, buildVerificationTask, deployLocalRelease, parseReleaseArguments, planLocalRelease, releaseEnvironment, TRIVY_IMAGE, verifiedRunImages } from "../local_release.mjs";

const ENV = {
  AZURE_SUBSCRIPTION_ID: "11111111-2222-3333-4444-555555555555", AZURE_RESOURCE_GROUP: "canvas-rg",
  AZURE_CONTAINER_APP: "canvas", AZURE_CONTAINER_REGISTRY: "registry", COPILOT_CLIENT_ID: "public-client",
  CANVAS_ACCOUNT_ORIGIN: "https://canvas.example.com", GOOGLE_ACCESS_RESTRICTED: "false",
  CANVAS_RELEASE_RECOVERY_POLICY: "template-rollback",
};
const ID = "01234567-89ab-cdef-0123-456789abcdef";
const RESOURCE_ID = `/subscriptions/${ENV.AZURE_SUBSCRIPTION_ID}/resourceGroups/canvas-rg/providers/Microsoft.App/containerApps/canvas`;
const IMAGES = ["canvas-product", "canvas-browser-runner"];
const DIGESTS = ["a", "b"].map((letter) => `sha256:${letter.repeat(64)}`);
const SCRIPTS = ["scripts/verify_copilot_runtime.mjs", "apps/product/scripts/verify-server-bundle.mjs", "scripts/verify_diagram_renderer.mjs", "scripts/verify_ui_renderer.mjs"];

function existingApp() {
  return { id: RESOURCE_ID, name: "canvas", identity: { type: "SystemAssigned" }, properties: {
    provisioningState: "Succeeded", latestRevisionName: "canvas--previous", latestReadyRevisionName: "canvas--previous",
    configuration: { activeRevisionsMode: "Single", ingress: { fqdn: "canvas.example.com" }, secrets: [
      { name: "google-client-secret", keyVaultUrl: "https://canvas-kv.vault.azure.net/secrets/google-client-secret", identity: "system" },
    ] },
    template: { revisionSuffix: "previous", containers: [
      { name: "product", image: `registry.azurecr.io/canvas-product@sha256:${"c".repeat(64)}`, env: [
        { name: "PRODUCT_PUBLIC_ORIGIN", value: ENV.CANVAS_ACCOUNT_ORIGIN }, { name: "DATABASE_URL", secretRef: "database-url" },
      ], volumeMounts: [{ mountPath: "/mnt/product-secrets", volumeName: "product-secrets" }] },
      { name: "browser-runner", image: `registry.azurecr.io/canvas-browser-runner@sha256:${"d".repeat(64)}` },
    ], volumes: [{ name: "product-secrets", storageType: "Secret", secrets: [{ path: "database-url", secretRef: "database-url" }] }], scale: { minReplicas: 1, maxReplicas: 1 } },
  } };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "canvas-local-release-test-"));
  t.after(() => {
    const target = relative(tmpdir(), root);
    assert.ok(!isAbsolute(target) && target.startsWith("canvas-local-release-test-") && !target.includes(".."));
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "--initial-branch=main");
  git("config", "user.name", "Local release fixture"); git("config", "user.email", "release@example.invalid");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(root, ".gitignore"), "/output/\n");
  writeFileSync(join(root, "package.json"), '{"version":"1.1.8"}\n');
  for (const script of SCRIPTS) { mkdirSync(dirname(join(root, script)), { recursive: true }); writeFileSync(join(root, script), "import assert from 'node:assert/strict'; assert.equal(2 + 2, 4);\n"); }
  git("add", "."); git("commit", "-m", "Release fixture");
  const source = { root, head: git("rev-parse", "HEAD"), branch: "main", dirty: false, productVersion: "1.1.8", sourceSha256: "test-source", lockSha256: "test-lock", packageManager: "pnpm@10.33.0" };
  const receiptPath = join(root, "output/local-ci/receipt.json");
  mkdirSync(dirname(receiptPath), { recursive: true }); writeFileSync(receiptPath, JSON.stringify({ source }));
  const directory = join(root, "output/local-release/fixture");
  const planPath = join(directory, "plan.json");
  const state = { app: existingApp(), version: "1.1.7", runStatus: "Succeeded", calls: [], events: [], ciCalls: [], endpoints: [], source, runId: "ca123", stale: false };
  const deps = {
    env: { ...ENV }, nonce: () => ID, report() {},
    verifyCi(options) { state.ciCalls.push(options); assert.equal(options.requireClean, true); if (state.stale) throw new Error("Local CI receipt is stale"); return { source }; },
    // Azure and HTTP fixtures exercise orchestration without cloud writes;
    // the real deployment and drain helpers have separate integration tests.
    async azure(args) {
      state.calls.push(args);
      const option = (name) => args[args.indexOf(name) + 1];
      const result = (data) => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
      if (args[0] === "account") return result({ id: ENV.AZURE_SUBSCRIPTION_ID, state: "Enabled" });
      if (args[0] === "acr" && args[1] === "show") return result({ id: `/subscriptions/${ENV.AZURE_SUBSCRIPTION_ID}/resourceGroups/canvas-rg/providers/Microsoft.ContainerRegistry/registries/registry`, loginServer: "registry.azurecr.io" });
      if (args[0] === "rest" && option("--method") === "get") return result(state.app);
      if (args[0] === "acr" && args[1] === "run") {
        state.task = JSON.parse(readFileSync(join(directory, "context/canvas-local-release-task.yaml"), "utf8"));
        state.tag = state.task.steps.at(-1).push[0].split(":").at(-1);
        // The real CLI's --no-wait path discards JSON output. The queued ID
        // is only available as a warning on stderr, even with --output none.
        return state.queueResponse ?? { code: 0, stdout: "", stderr: `WARNING: Packing source code into tar to upload...\r\nWARNING: Queued a run with ID: ${state.runId}\r\nINFO: Command ran successfully.\r\n` };
      }
      if (args[0] === "acr" && args[1] === "task" && args[2] === "show-run") return result({ runId: state.shownRunId ?? state.runId, status: state.runStatus,
        outputImages: IMAGES.map((repository, index) => ({ registry: "registry.azurecr.io", repository, tag: state.tag, digest: state.badDigest ? "sha256:wrong" : DIGESTS[index] })) });
      if (args[0] === "acr" && args[1] === "repository") return result({ digest: DIGESTS[option("--image").startsWith("canvas-product:") ? 0 : 1] });
      if (args[0] === "containerapp" && args[1] === "secret") {
        state.events.push("secret");
        state.app.properties.configuration.secrets.push({ name: "github-copilot-client-secret", keyVaultUrl: "https://canvas-kv.vault.azure.net/secrets/github-copilot-client-secret", identity: "system" });
        if (state.mutateOnSecret) state.app.properties.template.scale.maxReplicas = 2;
        return result(null);
      }
      if (args[0] === "rest" && option("--method") === "patch") {
        const rollback = option("--body").includes("rollback.json");
        state.events.push(rollback ? "rollback" : "patch");
        const patch = JSON.parse(readFileSync(option("--body").slice(1), "utf8"));
        state.app.properties.template = patch.properties.template;
        state.app.properties.latestRevisionName = `canvas--${patch.properties.template.revisionSuffix}`;
        state.app.properties.latestReadyRevisionName = state.app.properties.latestRevisionName;
        state.version = rollback ? "1.1.7" : "1.1.8";
        return result(null);
      }
      throw new Error(`Unexpected fixture command: ${args.slice(0, 3).join(" ")}`);
    },
    async fetchImpl(url) { return String(url).endsWith("/api/auth/config")
      ? { status: 200, json: async () => ({ accessRestricted: false }) }
      : { status: 200, text: async () => `<meta name="canvas-version" content="${state.version}">` }; },
    async verifyEndpoints(_url, _fetch, options) {
      state.endpoints.push(options.productVersion);
      if (options.productVersion === "1.1.8" && state.failEndpoint) throw new Error("Candidate endpoint health failed");
    },
    async drain([command, path]) {
      state.events.push(command);
      if (command === "drain" && state.failRollbackDrain && state.events.includes("patch")) throw new Error("Azure rollout is still pending");
      writeFileSync(path, JSON.stringify({ phase: command }));
      if (command === "drain" && state.mutateOnDrain) state.app.properties.template.scale.maxReplicas = 2;
    },
  };
  return { root, receiptPath, directory, planPath, state, deps,
    async plan() { return planLocalRelease({ root, receiptPath, directory }, deps); },
    async build() { return buildLocalRelease({ root, planPath }, deps); },
    async deploy() { return deployLocalRelease({ root, planPath }, deps); },
    read(name) { return JSON.parse(readFileSync(join(directory, name), "utf8")); },
  };
}

function enableVmVerification(repo) {
  Object.assign(repo.deps.env, { AZURE_IMAGE_VERIFICATION_VM: "canvas-verifier", AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP: "verification-rg" });
  repo.state.vm = { subscriptionId: ENV.AZURE_SUBSCRIPTION_ID, resourceGroup: "verification-rg", name: "canvas-verifier",
    resourceId: `/subscriptions/${ENV.AZURE_SUBSCRIPTION_ID}/resourceGroups/verification-rg/providers/Microsoft.Compute/virtualMachines/canvas-verifier`,
    vmId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", location: "japaneast" };
  repo.deps.resolveVm = async () => structuredClone(repo.state.vm);
  repo.deps.runVmVerification = async ({ plan, directory, images, source }) => {
    repo.state.events.push("ui-verify");
    assert.equal(repo.read("build.json").status, "running");
    assert.equal(repo.state.task.steps.some((step) => step.id === "scan-1"), true);
    if (repo.state.failVm) throw new Error("VM UI sandbox verification failed");
    const evidence = { planId: plan.id, head: plan.source.head, image: images[1], source: source.toString("base64") };
    writeFileSync(join(directory, "vm-ui-verification.json"), JSON.stringify(evidence));
    return evidence;
  };
  // The VM helper's tests cover its Azure receipt, nonce and sandbox boundaries;
  // this fixture checks the release state machine and exact source handoff.
  repo.deps.validateVmEvidence = ({ plan, images, source, evidence }) => {
    assert.deepEqual(evidence, { planId: plan.id, head: plan.source.head, image: images[1], source: source.toString("base64") });
    if (repo.state.invalidVmEvidence) throw new Error("VM UI evidence is not valid");
    repo.state.events.push("ui-evidence");
  };
}

test("VM verification preserves scanners and blocks verified status until the exact image passes UI smoke", async (t) => {
  const repo = fixture(t); enableVmVerification(repo);
  const azure = repo.deps.azure, verify = repo.deps.runVmVerification;
  repo.deps.azure = (args) => args[0] === "delete-fixture"
    ? { code: 0, stdout: "", stderr: "" } : azure(args);
  repo.deps.runVmVerification = async (options, deps) => {
    assert.equal(await deps.azure(["delete-fixture"], "Delete owned verification", { json: false }), undefined);
    return verify(options, deps);
  };
  const plan = await repo.plan();
  assert.deepEqual(plan.verificationVm, repo.state.vm);
  const result = await repo.build();
  assert.equal(result.status, "verified");
  assert.match(result.vmEvidenceSha256, /^[a-f0-9]{64}$/u);
  assert.equal(repo.state.task.steps.length, 10);
  assert.deepEqual(repo.state.task.steps.filter((step) => step.id.startsWith("smoke-")).map((step) => step.network), [undefined, "none", "none"]);
  assert.equal(repo.state.task.steps.filter((step) => step.id.startsWith("scan-")).length, 2);
  await repo.deploy();
  assert.ok(repo.state.events.indexOf("ui-verify") < repo.state.events.indexOf("patch"));
  assert.equal(repo.state.events.filter((event) => event === "ui-evidence").length, 2);
});

test("a failed VM smoke leaves pushed candidate images ineligible for deployment", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan(); repo.state.failVm = true;
  await assert.rejects(repo.build(), /VM UI sandbox verification failed/u);
  assert.equal(repo.read("build.json").status, "failed");
  assert.equal(repo.read("build.json").images.length, 2);
  await assert.rejects(repo.deploy(), /verified image build/u);
  assert.equal(repo.state.events.includes("patch"), false);
});

test("VM evidence is required and revalidated before deployment can claim or mutate production", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan(); await repo.build();
  repo.state.invalidVmEvidence = true;
  await assert.rejects(repo.deploy(), /VM UI evidence is not valid/u);
  assert.equal(existsSync(join(repo.directory, "deployment.lock")), false);
  repo.state.invalidVmEvidence = false;
  writeFileSync(join(repo.directory, "vm-ui-verification.json"), "{}");
  await assert.rejects(repo.deploy(), /evidence is missing or changed/u);
  assert.equal(repo.state.events.includes("patch"), false);
});

test("a different verification VM or changed VM environment invalidates a prepared release", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan();
  repo.state.vm.vmId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
  await assert.rejects(repo.build(), /verification VM changed/u);
  assert.equal(repo.state.calls.some((args) => args[0] === "acr" && args[1] === "run"), false);
  delete repo.deps.env.AZURE_IMAGE_VERIFICATION_VM;
  delete repo.deps.env.AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP;
  await assert.rejects(repo.build(), /VM configuration changed/u);
});

test("sensitive VM registry operations cannot leak echoed credentials into release failure logs", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan();
  const originalAzure = repo.deps.azure;
  repo.deps.azure = (args) => args[0] === "sensitive-fixture"
    ? { code: 1, stdout: "private-token-fixture", stderr: "Azure echoed private-token-fixture" }
    : originalAzure(args);
  repo.deps.runVmVerification = (_options, deps) => deps.azure(["sensitive-fixture"], "Submit protected verification", { sensitive: true });
  await assert.rejects(repo.build(), /^Error: Submit protected verification failed; sensitive command output was not retained\.$/u);
  assert.equal(existsSync(join(repo.directory, "azure-failure.log")), false);
  assert.equal(readFileSync(join(repo.directory, "build.json"), "utf8").includes("private-token-fixture"), false);
  await assert.rejects(repo.deploy(), /verified image build/u);
});

test("replacement of the VM during image verification prevents a verified build", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan();
  const verify = repo.deps.runVmVerification;
  repo.deps.runVmVerification = async (...args) => {
    const evidence = await verify(...args);
    repo.state.vm.vmId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
    return evidence;
  };
  await assert.rejects(repo.build(), /verification VM changed/u);
  assert.equal(repo.read("build.json").status, "failed");
  await assert.rejects(repo.deploy(), /verified image build/u);
  assert.equal(repo.state.events.includes("patch"), false);
});

test("replacement of the VM after verification blocks all production mutations", async (t) => {
  const repo = fixture(t); enableVmVerification(repo); await repo.plan(); await repo.build();
  repo.state.vm.vmId = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
  await assert.rejects(repo.deploy(), /verification VM changed/u);
  assert.equal(repo.read("deployment.json").status, "failed");
  assert.equal(repo.state.events.some((event) => ["drain", "secret", "patch", "rollback", "resume"].includes(event)), false);
});

test("release arguments require an explicit plan and an explicit login access policy", () => {
  assert.deepEqual(parseReleaseArguments(["build", "--plan", "output/release/plan.json"]), { command: "build", planPath: "output/release/plan.json" });
  for (const args of [["build"], ["deploy", "--skip-ci"], ["plan", "--directory"], ["plan", "--receipt", "a", "--receipt", "b"]]) assert.throws(() => parseReleaseArguments(args));
  assert.equal(releaseEnvironment(ENV).googleAccessRestricted, false);
  assert.equal(releaseEnvironment({ ...ENV, CANVAS_RELEASE_RECOVERY_POLICY: undefined }).recoveryPolicy, "manual-data-recovery");
  assert.throws(() => releaseEnvironment({ ...ENV, CANVAS_RELEASE_RECOVERY_POLICY: "ignore" }), /CANVAS_RELEASE_RECOVERY_POLICY/u);
  assert.throws(() => releaseEnvironment({ ...ENV, GOOGLE_ACCESS_RESTRICTED: undefined }), /GOOGLE_ACCESS_RESTRICTED/u);
  assert.throws(() => releaseEnvironment({ ...ENV, CANVAS_ACCOUNT_ORIGIN: "https://user:pass@canvas.example.com" }), /HTTPS origin/u);
  assert.throws(() => assertNewerVersion("1.1.4", "1.1.7"), /newer than production/u);
  assert.throws(() => assertNewerVersion("1.1.7", "1.1.7"), /newer than production/u);
  assert.throws(() => assertNewerVersion("1.1.8-preview", "1.1.7"), /candidate version/u);
  assertNewerVersion("1.1.10", "1.1.9");
  assertNewerVersion("2.0.0", "1.99999999999999999999999999.0");
});

test("ACR task preserves all packaged smoke checks, offline modes and critical scans before publishing", () => {
  const plan = { registry: "registry.azurecr.io", source: { head: "a".repeat(40) }, id: ID };
  const read = [];
  const { task } = buildVerificationTask(plan, (path) => { read.push(path); return "import assert from 'node:assert/strict'; assert.equal(42, 42);"; });
  assert.deepEqual(read, SCRIPTS);
  assert.equal(task.steps.length, 11);
  assert.ok(task.steps.slice(0, 2).every((step) => step.env.includes("DOCKER_BUILDKIT=1") && step.build.includes("--platform linux/amd64")));
  const smoke = task.steps.slice(2, 6);
  assert.deepEqual(smoke.map((step) => step.network), [undefined, "none", "none", "none"]);
  assert.ok(smoke.every((step) => step.workingDirectory === "/app" && step.disableWorkingDirectoryOverride));
  assert.ok(smoke.slice(0, 2).every((step) => step.entryPoint === "node"));
  assert.ok(smoke.slice(2).every((step) => step.entryPoint === undefined && step.cmd.includes(" node --input-type=module")));
  assert.ok(task.steps.filter((step) => step.id.startsWith("scan-")).every((step) => step.cmd.includes(TRIVY_IMAGE) && step.cmd.includes("--ignore-unfixed=false --exit-code 1") && step.cmd.includes("--severity CRITICAL")));
  assert.equal(task.steps.at(-1).id, "publish");
  assert.ok(task.steps.every((step) => !step.ignoreErrors && !step.when));
  const wrapper = smoke[0].cmd.split(' -e "')[1].slice(0, -1);
  const passed = spawnSync(process.execPath, ["--input-type=module", "-e", wrapper], { encoding: "utf8", windowsHide: true });
  assert.equal(passed.status, 0, passed.stderr);
  const failing = buildVerificationTask(plan, () => "process.exitCode = 7;").task.steps[2].cmd.split(' -e "')[1].slice(0, -1);
  assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", failing], { windowsHide: true }).status, 7);
});

test("ACR verification accepts only the expected successful run outputs with pinned digests", () => {
  const plan = { registry: "registry.azurecr.io" };
  const run = { runId: "ca123", status: "Succeeded", outputImages: IMAGES.map((repository, index) => ({ registry: plan.registry, repository, tag: "release", digest: DIGESTS[index] })) };
  assert.deepEqual(verifiedRunImages(run, plan, "release"), IMAGES.map((name, index) => `${plan.registry}/${name}@${DIGESTS[index]}`));
  for (const mutate of [
    (copy) => { copy.status = "Failed"; }, (copy) => { copy.outputImages[0].digest = "latest"; },
    (copy) => { copy.outputImages[0].tag = "different"; }, (copy) => { copy.outputImages[1].repository = "other"; },
    (copy) => { copy.outputImages.push(copy.outputImages[0]); },
  ]) { const copy = structuredClone(run); mutate(copy); assert.throws(() => verifiedRunImages(copy, plan, "release")); }
});

test("revision ownership requires readiness and the exact images and template", () => {
  const app = existingApp();
  const template = structuredClone(app.properties.template);
  app.properties.template.containers[0].imageType = null;
  assertOwnedRevision(app, "canvas--previous", template);
  for (const mutate of [
    (copy) => { copy.properties.provisioningState = "Updating"; },
    (copy) => { copy.properties.latestReadyRevisionName = "canvas--older"; },
    (copy) => { copy.properties.template.containers[0].image = `registry.azurecr.io/canvas-product@${DIGESTS[0]}`; },
    (copy) => { copy.properties.template.containers[0].env.push({ name: "CONCURRENT_CONFIG", value: "preserve" }); },
  ]) { const copy = structuredClone(app); mutate(copy); assert.throws(() => assertOwnedRevision(copy, "canvas--previous", template), /no longer owned/u); }
});

test("plan is read-only in Azure and binds a clean CI receipt, exact Git archive and production snapshot", async (t) => {
  const repo = fixture(t);
  const plan = await repo.plan();
  assert.equal(plan.previousVersion, "1.1.7"); assert.equal(plan.source.productVersion, "1.1.8");
  assert.equal(plan.source.head, repo.state.source.head); assert.match(plan.archiveSha256, /^[a-f0-9]{64}$/u);
  assert.equal(repo.state.ciCalls.length, 2); assert.deepEqual(repo.state.endpoints, ["1.1.7"]);
  assert.ok(repo.state.calls.every((args) => args.includes("--subscription")));
  assert.ok(repo.state.calls.every((args) => !args.includes("patch") && !args.includes("set") && !args.includes("run")));
  assert.throws(() => JSON.parse(readFileSync(join(repo.directory, "build.json"), "utf8")));
  await assert.rejects(repo.plan(), /already contains a plan/u);
});

test("downgrades and foreign origins fail before queuing any image build", async (t) => {
  const repo = fixture(t);
  repo.state.source.productVersion = "1.1.4";
  await assert.rejects(repo.plan(), /newer than production 1.1.7/u);
  repo.state.source.productVersion = "1.1.8";
  repo.deps.env.CANVAS_ACCOUNT_ORIGIN = "https://other.example.com";
  await assert.rejects(repo.plan(), /origin does not match/u);
  assert.equal(existsSync(repo.planPath), false);
  assert.equal(repo.state.calls.some((args) => args.includes("run") || args.includes("patch")), false);
});

test("build archives committed files, records the ACR run and requires both pushed digests", async (t) => {
  const repo = fixture(t);
  const config = spawnSync("git", ["config", "core.autocrlf", "true"], { cwd: repo.root, windowsHide: true });
  assert.equal(config.status, 0);
  await repo.plan();
  writeFileSync(join(repo.root, "output/local-secret.txt"), "ignored data must not enter the build");
  const build = await repo.build();
  assert.equal(build.status, "verified"); assert.equal(build.runId, "ca123");
  assert.equal(existsSync(join(repo.directory, "context/output/local-secret.txt")), false);
  for (const script of SCRIPTS) assert.equal(readFileSync(join(repo.directory, "context", script), "utf8"), readFileSync(join(repo.root, script), "utf8"), "Archive must preserve committed script bytes despite autocrlf");
  assert.equal(build.images.length, 2);
  assert.ok(build.images.every((image) => image.includes("@sha256:")));
  const queued = repo.state.calls.find((args) => args[0] === "acr" && args[1] === "run");
  assert.ok(queued.includes("--no-wait") && queued.includes("--no-logs"));
  assert.ok(queued.includes("--verbose") && !queued.includes("--only-show-errors"));
  assert.equal(queued[queued.indexOf("--output") + 1], "none");
  const polled = repo.state.calls.find((args) => args[2] === "show-run");
  assert.equal(polled[polled.indexOf("--run-id") + 1], "ca123");
  assert.ok(polled.includes("--only-show-errors"));
  assert.deepEqual(repo.read("acr-run.json").outputImages.map((item) => item.digest), DIGESTS);
  await assert.rejects(repo.build(), /already requested/u);
});

test("queue output must identify one complete, unambiguous ACR run before polling", async (t) => {
  for (const [name, response] of [
    ["empty output", { code: 0, stdout: "", stderr: "" }],
    ["JSON is not the no-wait contract", { code: 0, stdout: '{"runId":"ca123"}', stderr: "" }],
    ["wrong log level", { code: 0, stdout: "", stderr: "INFO: Queued a run with ID: ca123\n" }],
    ["invalid run ID", { code: 0, stdout: "", stderr: "WARNING: Queued a run with ID: ca123/other\n" }],
    ["two run IDs", { code: 0, stdout: "", stderr: "WARNING: Queued a run with ID: ca123\nWARNING: Queued a run with ID: ca456\n" }],
    ["duplicate confirmation", { code: 0, stdout: "", stderr: "WARNING: Queued a run with ID: ca123\nWARNING: Queued a run with ID: ca123\n" }],
    ["malformed and valid confirmations", { code: 0, stdout: "", stderr: "WARNING: Queued a run with ID: ?\nWARNING: Queued a run with ID: ca123\n" }],
  ]) await t.test(name, async (t) => {
    const repo = fixture(t); await repo.plan(); repo.state.queueResponse = response;
    await assert.rejects(repo.build(), /exactly one queued ACR run/u);
    assert.equal(repo.read("build.json").status, "failed");
    assert.equal(repo.read("build.json").runId, undefined);
    assert.equal(repo.state.calls.some((args) => args[2] === "show-run"), false);
    assert.equal(readFileSync(join(repo.directory, "azure-failure.log"), "utf8"), `${response.stdout}\n${response.stderr}`);
    await assert.rejects(repo.build(), /already requested/u);
    await assert.rejects(repo.deploy(), /verified image build/u);
    assert.equal(repo.state.calls.filter((args) => args[0] === "acr" && args[1] === "run").length, 1);
  });
});

test("a failed queue command cannot authorize its logged run ID", async (t) => {
  const repo = fixture(t); await repo.plan();
  repo.state.queueResponse = { code: 1, stdout: "", stderr: "WARNING: Queued a run with ID: ca123\nERROR: request failed\n" };
  await assert.rejects(repo.build(), /Queue ACR build and verification failed/u);
  assert.equal(repo.read("build.json").status, "failed");
  assert.equal(repo.read("build.json").runId, undefined);
  assert.equal(repo.state.calls.some((args) => args[2] === "show-run"), false);
  await assert.rejects(repo.build(), /already requested/u);
  await assert.rejects(repo.deploy(), /verified image build/u);
});

test("the polled ACR run must match the authoritative queue confirmation", async (t) => {
  const repo = fixture(t); await repo.plan(); repo.state.shownRunId = "ca456";
  await assert.rejects(repo.build(), /different verification run/u);
  assert.equal(repo.read("build.json").status, "failed");
  assert.equal(repo.read("build.json").runId, "ca123");
  assert.equal(existsSync(join(repo.directory, "acr-run.json")), false);
  await assert.rejects(repo.deploy(), /verified image build/u);
});

test("a failed ACR smoke or vulnerability run cannot authorize deployment", async (t) => {
  const repo = fixture(t); await repo.plan(); repo.state.runStatus = "Failed";
  await assert.rejects(repo.build(), /verification ended with Failed/u);
  assert.equal(repo.read("build.json").status, "failed");
  await assert.rejects(repo.deploy(), /verified image build/u);
  assert.equal(repo.state.calls.some((args) => args.includes("patch") || args.includes("set")), false);
});

test("deploy rechecks evidence, drains, asserts, patches, verifies endpoints and resumes", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build();
  const result = await repo.deploy();
  assert.equal(result.status, "deployed");
  assert.deepEqual(repo.state.events, ["drain", "assert", "secret", "assert", "patch", "resume"]);
  assert.deepEqual(repo.state.endpoints, ["1.1.7", "1.1.8"]);
  assert.equal(repo.state.app.properties.template.containers[0].image, `registry.azurecr.io/canvas-product@${DIGESTS[0]}`);
  await assert.rejects(repo.deploy(), /already attempted/u);
});

test("stale local CI and tampered verification tasks fail before deployment writes", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build();
  repo.state.stale = true;
  await assert.rejects(repo.deploy(), /receipt is stale/u);
  repo.state.stale = false;
  const taskPath = join(repo.directory, "context/canvas-local-release-task.yaml");
  writeFileSync(taskPath, JSON.stringify({ version: "v1.1.0", steps: [] }));
  await assert.rejects(repo.deploy(), /task changed/u);
  assert.deepEqual(repo.state.events, []);
});

test("production drift while draining prevents patch and releases the existing lease", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.mutateOnDrain = true;
  await assert.rejects(repo.deploy(), /Production changed/u);
  assert.deepEqual(repo.state.events, ["drain", "resume"]);
  assert.equal(repo.read("deployment.json").status, "failed");
});

test("manual data recovery preserves a possibly migrated candidate after endpoint failure", async (t) => {
  const repo = fixture(t);
  delete repo.deps.env.CANVAS_RELEASE_RECOVERY_POLICY;
  const plan = await repo.plan(); await repo.build(); repo.state.failEndpoint = true;
  assert.equal(plan.target.recoveryPolicy, "manual-data-recovery");
  await assert.rejects(repo.deploy(), /manual-recovery-required/u);
  assert.deepEqual(repo.state.events, ["drain", "assert", "secret", "assert", "patch"]);
  assert.equal(repo.state.version, "1.1.8");
  const journal = repo.read("deployment.json");
  assert.equal(journal.recoveryPolicy, "manual-data-recovery");
  assert.equal(journal.generationLeaseCleanup, "not-attempted-manual-recovery");
  assert.match(journal.recoveryReason, /may have changed data/u);
  assert.equal(existsSync(join(repo.directory, "rollback.json")), true);
  assert.equal(existsSync(join(repo.directory, "deployment.lock")), true);
});

test("an uncertain management PATCH also requires manual recovery without resuming generation", async (t) => {
  const repo = fixture(t);
  delete repo.deps.env.CANVAS_RELEASE_RECOVERY_POLICY;
  await repo.plan(); await repo.build();
  const azure = repo.deps.azure;
  repo.deps.azure = async (args) => {
    const result = await azure(args);
    if (args[0] === "rest" && args[args.indexOf("--method") + 1] === "patch") throw new Error("Management response was lost");
    return result;
  };
  await assert.rejects(repo.deploy(), /manual-recovery-required/u);
  assert.equal(repo.state.version, "1.1.8");
  assert.equal(repo.state.events.includes("rollback"), false);
  assert.equal(repo.state.events.includes("resume"), false);
});

test("manual recovery mode still resumes on success or a failure before changing the template", async (t) => {
  const repo = fixture(t);
  delete repo.deps.env.CANVAS_RELEASE_RECOVERY_POLICY;
  await repo.plan(); await repo.build();
  assert.equal((await repo.deploy()).status, "deployed");
  assert.equal(repo.state.events.at(-1), "resume");
  const beforePatch = fixture(t);
  delete beforePatch.deps.env.CANVAS_RELEASE_RECOVERY_POLICY;
  await beforePatch.plan(); await beforePatch.build(); beforePatch.state.mutateOnSecret = true;
  await assert.rejects(beforePatch.deploy(), /Production changed/u);
  assert.deepEqual(beforePatch.state.events, ["drain", "assert", "secret", "resume"]);
  assert.equal(beforePatch.read("deployment.json").status, "failed");
});

test("a recovery policy change invalidates a prepared release before any cloud mutation", async (t) => {
  const repo = fixture(t);
  delete repo.deps.env.CANVAS_RELEASE_RECOVERY_POLICY;
  await repo.plan(); await repo.build();
  repo.deps.env.CANVAS_RELEASE_RECOVERY_POLICY = "template-rollback";
  await assert.rejects(repo.deploy(), /Release environment or scanner changed/u);
  assert.equal(existsSync(join(repo.directory, "deployment.lock")), false);
  assert.equal(repo.state.events.includes("patch"), false);
});

test("endpoint failure drains again and verifies the previous version after rollback", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.failEndpoint = true;
  await assert.rejects(repo.deploy(), /rolled-back/u);
  assert.deepEqual(repo.state.events, ["drain", "assert", "secret", "assert", "patch", "drain", "assert", "rollback", "resume"]);
  assert.deepEqual(repo.state.endpoints, ["1.1.7", "1.1.8", "1.1.7"]);
  assert.equal(repo.read("deployment.json").status, "rolled-back");
  assert.equal(repo.state.app.properties.template.containers[0].image, `registry.azurecr.io/canvas-product@sha256:${"c".repeat(64)}`);
});

test("an unconfirmed rollout blocks rollback rather than bypassing generation leases", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.failEndpoint = true; repo.state.failRollbackDrain = true;
  await assert.rejects(repo.deploy(), /rollback-unconfirmed/u);
  const journal = repo.read("deployment.json");
  assert.equal(journal.status, "rollback-unconfirmed"); assert.match(journal.rollbackError, /pending/u);
  assert.equal(repo.state.events.includes("rollback"), false);
});

test("secret changes require an asserted lease and concurrent configuration changes prevent patching", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.mutateOnSecret = true;
  await assert.rejects(repo.deploy(), /Production changed/u);
  assert.deepEqual(repo.state.events, ["drain", "assert", "secret", "resume"]);
});

test("two concurrent deploys of the same plan cannot share a generation lease", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build();
  const results = await Promise.allSettled([repo.deploy(), repo.deploy()]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.match(results.find((result) => result.status === "rejected").reason.message, /already (?:attempted|claimed)/u);
  assert.equal(repo.state.events.filter((event) => event === "patch").length, 1);
  assert.equal(repo.state.events.filter((event) => event === "drain").length, 1);
  assert.equal(existsSync(join(repo.directory, "deployment.lock")), true);
});

function anotherOperatorDeployed(state) {
  state.app.properties.latestRevisionName = "canvas--other-operator";
  state.app.properties.latestReadyRevisionName = "canvas--other-operator";
  state.app.properties.template.revisionSuffix = "other-operator";
  state.app.properties.template.containers[0].image = `registry.azurecr.io/canvas-product@sha256:${"e".repeat(64)}`;
  state.app.properties.template.containers[0].env.push({ name: "OTHER_OPERATOR", value: "preserve-me" });
  state.version = "1.1.9";
}

test("a failed candidate check cannot roll back a newer operator's revision", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build();
  const verify = repo.deps.verifyEndpoints;
  repo.deps.verifyEndpoints = async (...args) => {
    await verify(...args);
    if (args[2].productVersion === "1.1.8") { anotherOperatorDeployed(repo.state); throw new Error("Candidate changed during health check"); }
  };
  await assert.rejects(repo.deploy(), /rollback-unconfirmed/u);
  assert.equal(repo.state.version, "1.1.9");
  assert.equal(repo.state.app.properties.latestRevisionName, "canvas--other-operator");
  assert.equal(repo.state.app.properties.template.containers[0].env.at(-1).value, "preserve-me");
  assert.equal(repo.state.events.includes("rollback"), false);
  assert.equal(repo.state.events.filter((event) => event === "drain").length, 1);
  assert.match(repo.read("deployment.json").rollbackError, /no longer owned/u);
});

test("rollback rechecks ownership after draining and preserves a concurrently replaced template", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.failEndpoint = true;
  const drain = repo.deps.drain;
  repo.deps.drain = async (...args) => {
    await drain(...args);
    if (args[0][0] === "drain" && repo.state.events.includes("patch")) anotherOperatorDeployed(repo.state);
  };
  await assert.rejects(repo.deploy(), /rollback-unconfirmed/u);
  assert.equal(repo.state.version, "1.1.9");
  assert.equal(repo.state.events.filter((event) => event === "drain").length, 2);
  assert.equal(repo.state.events.includes("rollback"), false);
  assert.match(repo.read("deployment.json").rollbackError, /no longer owned/u);
});

test("configuration changes during the final remote lease assertion are not overwritten", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build();
  const drain = repo.deps.drain;
  let assertions = 0;
  repo.deps.drain = async (...args) => {
    await drain(...args);
    if (args[0][0] === "assert" && ++assertions === 2) repo.state.app.properties.template.containers[0].env.push({ name: "CONCURRENT_CONFIG", value: "preserve-me" });
  };
  await assert.rejects(repo.deploy(), /Production changed/u);
  assert.equal(repo.state.events.includes("patch"), false);
  assert.equal(repo.state.app.properties.template.containers[0].env.at(-1).value, "preserve-me");
});

test("rollback rechecks ownership after its final remote lease assertion", async (t) => {
  const repo = fixture(t); await repo.plan(); await repo.build(); repo.state.failEndpoint = true;
  const drain = repo.deps.drain;
  repo.deps.drain = async (...args) => {
    await drain(...args);
    if (args[0][0] === "assert" && repo.state.events.includes("patch")) anotherOperatorDeployed(repo.state);
  };
  await assert.rejects(repo.deploy(), /rollback-unconfirmed/u);
  assert.equal(repo.state.events.includes("rollback"), false);
  assert.equal(repo.state.version, "1.1.9");
});
