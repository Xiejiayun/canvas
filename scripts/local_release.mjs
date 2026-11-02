import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareCanvasDeployment, verifyCanvasDeploymentEndpoints } from "./canvas_deployment.mjs";
import { drainEnvironment, runAzure, runCanvasGenerationDrain } from "./canvas_generation_drain.mjs";
import { verifyLocalCiReceipt } from "./local_ci.mjs";
import { resolveVerificationVm, runVmUiVerification, validateVmUiEvidence, verificationVmEnvironment } from "./local_vm_verification.mjs";

export const LOCAL_RELEASE_SCHEMA = "canvas-local-release@2";
// Resolved from aquasecurity/trivy v0.76.1 and Docker Hub on 2026-10-29.
export const TRIVY_IMAGE = "aquasec/trivy:0.76.1@sha256:790fd66d1697395d8693d1acaa1ea702406a20f109b6fc7bac8db623eca6c06c";
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const TASK_FILE = "canvas-local-release-task.yaml";
const IMAGE_NAMES = ["canvas-product", "canvas-browser-runner"];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const fileHash = (path) => sha256(readFileSync(path));
const canonical = (value) => JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
const equal = (left, right) => canonical(left) === canonical(right);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const saveJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

function value(input, name, pattern) {
  if (typeof input !== "string" || !pattern.test(input)) throw new Error(`${name} is missing or invalid.`);
  return input;
}

export function releaseEnvironment(env) {
  const origin = new URL(value(env.CANVAS_ACCOUNT_ORIGIN, "CANVAS_ACCOUNT_ORIGIN", /^https:\/\//u));
  if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") throw new Error("CANVAS_ACCOUNT_ORIGIN must be an HTTPS origin.");
  return {
    ...drainEnvironment(env),
    registry: value(env.AZURE_CONTAINER_REGISTRY, "AZURE_CONTAINER_REGISTRY", /^[a-z0-9]{5,50}$/u),
    copilotClientId: value(env.COPILOT_CLIENT_ID, "COPILOT_CLIENT_ID", /^[A-Za-z0-9_.-]{1,128}$/u),
    googleAccessRestricted: value(env.GOOGLE_ACCESS_RESTRICTED, "GOOGLE_ACCESS_RESTRICTED", /^(true|false)$/u) === "true",
    recoveryPolicy: value(env.CANVAS_RELEASE_RECOVERY_POLICY ?? "manual-data-recovery", "CANVAS_RELEASE_RECOVERY_POLICY", /^(manual-data-recovery|template-rollback)$/u),
    productUrl: origin.origin,
  };
}

export function assertNewerVersion(candidate, current) {
  const next = value(candidate, "candidate version", VERSION).split(".").map(BigInt);
  const previous = value(current, "production version", VERSION).split(".").map(BigInt);
  for (let index = 0; index < 3; index++) {
    if (next[index] > previous[index]) return;
    if (next[index] < previous[index]) break;
  }
  throw new Error(`Release ${candidate} must be newer than production ${current}. Resolve production source provenance before changing the version.`);
}

function resourceId(target) {
  return `/subscriptions/${target.subscriptionId}/resourceGroups/${target.resourceGroup}/providers/Microsoft.App/containerApps/${target.containerApp}`;
}

function baseline(resource) {
  const configuration = structuredClone(resource.properties?.configuration);
  configuration?.secrets?.sort((a, b) => a.name.localeCompare(b.name));
  return { id: resource.id, name: resource.name, identity: resource.identity, properties: {
    configuration, template: resource.properties?.template,
    latestRevisionName: resource.properties?.latestRevisionName,
    latestReadyRevisionName: resource.properties?.latestReadyRevisionName,
    provisioningState: resource.properties?.provisioningState,
  } };
}

function requireSameProduction(resource, expected) {
  if (!equal(baseline(resource), baseline(expected))) throw new Error("Production changed after release preparation; create a new plan before continuing.");
}

function privateDirectory(root, path) {
  const directory = resolve(root, path);
  const within = relative(root, directory);
  if (!within || isAbsolute(within) || within === ".." || within.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("Release state must be in an ignored directory inside this repository.");
  const ignored = spawnSync("git", ["check-ignore", "--quiet", "--", within], { cwd: root, windowsHide: true });
  if (ignored.status !== 0) throw new Error("Release state must be ignored by Git.");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Reject symlink/junction destinations that could escape the intended output.
  const actual = relative(realpathSync(root), realpathSync(directory));
  if (isAbsolute(actual) || actual === ".." || actual.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("Release directory resolves outside this repository.");
  return directory;
}

function localCommand(file, args, cwd) {
  const result = spawnSync(file, args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`${file} failed while preparing the exact committed build context.`);
}

function archiveSource(root, head, archivePath) {
  // Match committed bytes on Windows too; checkout line-ending conversion must
  // not change the scripts whose hashes are bound into the release plan.
  localCommand("git", ["-c", "core.autocrlf=false", "archive", "--format=tar", `--output=${archivePath}`, head], root);
}

function extractSource(archivePath, directory) {
  mkdirSync(directory, { mode: 0o700 });
  localCommand("tar", ["-xf", archivePath, "-C", directory], dirname(directory));
}

function committedSource(root, head, path) {
  const result = spawnSync("git", ["show", `${head}:${path}`], { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error("Unable to read the CI-bound committed verification script.");
  return result.stdout;
}

function dependencies(injected) {
  return { env: process.env, azure: runAzure, verifyCi: verifyLocalCiReceipt, prepare: prepareCanvasDeployment,
    verifyEndpoints: verifyCanvasDeploymentEndpoints, drain: runCanvasGenerationDrain,
    fetchImpl: fetch, archive: archiveSource, extract: extractSource, readCommitted: committedSource, sleep, now: Date.now,
    resolveVm: resolveVerificationVm, runVmVerification: runVmUiVerification, validateVmEvidence: validateVmUiEvidence,
    nonce: randomUUID, report: (message) => process.stdout.write(`${message}\n`), ...injected };
}

async function azureResult(deps, directory, args, label) {
  let result;
  try { result = await deps.azure(args); }
  catch { throw new Error(`${label} could not complete. Inspect Azure before retrying; no successful result was recorded.`); }
  if (result.code !== 0) {
    writeFileSync(join(directory, "azure-failure.log"), `${result.stdout ?? ""}\n${result.stderr ?? ""}`, { mode: 0o600 });
    throw new Error(`${label} failed; details are in the private release directory's azure-failure.log.`);
  }
  return result;
}

async function azure(deps, directory, args, label, json = true) {
  const result = await azureResult(deps, directory, [...args, "--only-show-errors", "--output", json ? "json" : "none"], label);
  if (!json) return;
  try { return JSON.parse(result.stdout); } catch { throw new Error(`${label} returned invalid JSON.`); }
}

async function queueAcrBuild(deps, directory, args) {
  // Azure CLI suppresses the result for --no-wait; its warning is the only
  // queued run ID. --verbose also overrides a configured only_show_errors.
  const result = await azureResult(deps, directory, [...args, "--verbose", "--output", "none"], "Queue ACR build and verification");
  const queued = (result.stderr ?? "").split(/\r?\n/u).filter((line) => line.includes("Queued a run with ID:"));
  const runId = queued.length === 1 ? /^WARNING: Queued a run with ID: ([a-z0-9]+)$/u.exec(queued[0])?.[1] : undefined;
  if (!runId) {
    writeFileSync(join(directory, "azure-failure.log"), `${result.stdout ?? ""}\n${result.stderr ?? ""}`, { mode: 0o600 });
    throw new Error("Azure did not identify exactly one queued ACR run. Inspect Azure and the private release directory's azure-failure.log before retrying.");
  }
  return runId;
}

function vmDependencies(deps, directory) {
  return { azure: async (args, label, options) => {
    if (!options?.sensitive) return azure(deps, directory, args, label, options?.json !== false);
    // Login tokens and protected RunCommand requests must never flow into the
    // generic failure log, even if Azure CLI echoes part of a rejected request.
    try {
      const result = await deps.azure([...args, "--only-show-errors", "--output", "json"]);
      if (result.code !== 0) throw new Error("Sensitive Azure operation failed");
      return JSON.parse(result.stdout);
    } catch { throw new Error(`${label} failed; sensitive command output was not retained.`); }
  },
    now: deps.now, sleep: deps.sleep, report: deps.report, nonce: deps.nonce };
}

async function requireSameVerificationVm(plan, deps, directory) {
  const current = await deps.resolveVm({ env: deps.env, subscriptionId: plan.target.subscriptionId }, vmDependencies(deps, directory));
  if (!equal(current, plan.verificationVm)) throw new Error("Image verification VM changed after planning; create a new plan.");
}

const acrArgs = (target) => ["--subscription", target.subscriptionId, "--resource-group", target.resourceGroup, "--registry", target.registry];
const appArgs = (target) => ["--subscription", target.subscriptionId, "--resource-group", target.resourceGroup, "--name", target.containerApp];
async function getApp(deps, directory, target) {
  return azure(deps, directory, ["rest", "--subscription", target.subscriptionId, "--method", "get", "--url", `https://management.azure.com${resourceId(target)}?api-version=2024-03-01`], "Read Canvas target");
}

async function checkAccount(deps, directory, target) {
  const account = await azure(deps, directory, ["account", "show", "--subscription", target.subscriptionId], "Read Azure account");
  if (account.id?.toLowerCase() !== target.subscriptionId.toLowerCase() || account.state !== "Enabled") throw new Error("The requested Azure subscription is not enabled for this login.");
}

async function onlineVersion(deps, target) {
  const response = await deps.fetchImpl(target.productUrl, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (response.status !== 200) throw new Error("Production homepage is not healthy.");
  const tags = ((await response.text()).match(/<meta\b[^>]*>/giu) ?? []).filter((tag) => /\sname\s*=\s*["']canvas-version["']/iu.test(tag));
  if (tags.length !== 1) throw new Error("Production must advertise exactly one product version.");
  return value(tags[0].match(/\scontent\s*=\s*["']([^"']*)["']/iu)?.[1], "production version", VERSION);
}

function prepareOptions(plan, images) {
  return { ...plan.target, productImage: images[0], browserRunnerImage: images[1],
    productVersion: plan.source.productVersion, revisionSuffix: plan.revisionSuffix };
}

export async function planLocalRelease({ root, receiptPath = "output/local-ci/receipt.json", directory }, injected = {}) {
  const deps = dependencies(injected);
  const target = releaseEnvironment(deps.env);
  const receipt = deps.verifyCi({ root, receiptPath, requireClean: true, env: deps.env });
  const id = value(deps.nonce(), "release id", /^[a-f0-9-]{36}$/u);
  const stateDirectory = privateDirectory(root, directory ?? `output/local-release/${id}`);
  const planPath = join(stateDirectory, "plan.json");
  if (existsSync(planPath)) throw new Error("This release directory already contains a plan; use a new directory.");
  await checkAccount(deps, stateDirectory, target);
  const verificationVm = await deps.resolveVm({ env: deps.env, subscriptionId: target.subscriptionId }, vmDependencies(deps, stateDirectory));
  const registry = await azure(deps, stateDirectory, ["acr", "show", "--subscription", target.subscriptionId, "--resource-group", target.resourceGroup, "--name", target.registry], "Read target registry");
  const expectedRegistry = `/subscriptions/${target.subscriptionId}/resourceGroups/${target.resourceGroup}/providers/Microsoft.ContainerRegistry/registries/${target.registry}`;
  if (registry.id?.toLowerCase() !== expectedRegistry.toLowerCase()) throw new Error("Registry does not match the explicit subscription, group and name.");
  value(registry.loginServer, "registry login server", /^[a-z0-9.-]+\.azurecr\.io$/u);
  const before = await getApp(deps, stateDirectory, target);
  const version = await onlineVersion(deps, target);
  assertNewerVersion(receipt.source.productVersion, version);
  const response = await deps.fetchImpl(`${target.productUrl}/api/auth/config`, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const auth = response.status === 200 ? await response.json() : {};
  if (typeof auth.accessRestricted !== "boolean") throw new Error("Current production login policy could not be verified.");
  await deps.verifyEndpoints(target.productUrl, deps.fetchImpl, { productVersion: version, googleAccessRestricted: auth.accessRestricted });
  const plan = { schema: LOCAL_RELEASE_SCHEMA, id, source: receipt.source, target,
    ...(verificationVm ? { verificationVm } : {}),
    registry: registry.loginServer, revisionSuffix: `local-${receipt.source.head.slice(0, 12)}-${id.slice(0, 8)}`,
    receiptPath: resolve(root, receiptPath), receiptSha256: fileHash(resolve(root, receiptPath)),
    previousVersion: version, previousAccessRestricted: auth.accessRestricted,
    beforeSha256: sha256(canonical(baseline(before))), trivyImage: TRIVY_IMAGE,
    plannedAt: new Date(deps.now()).toISOString(), status: "planned" };
  // Validate target layout with the existing containers' repositories. These
  // placeholders are used only for validation; build/deploy require ACR digests.
  const layout = deps.prepare(before, prepareOptions(plan, IMAGE_NAMES.map((name) => `${plan.registry}/${name}@sha256:${"0".repeat(64)}`)));
  if (layout.metadata.productUrl !== target.productUrl) throw new Error("Configured origin does not match the existing Product origin.");
  const archivePath = join(stateDirectory, "source.tar");
  await deps.archive(root, receipt.source.head, archivePath);
  plan.archiveSha256 = fileHash(archivePath);
  deps.verifyCi({ root, receiptPath, requireClean: true, env: deps.env });
  saveJson(join(stateDirectory, "before.json"), before);
  saveJson(planPath, plan);
  deps.report(`Prepared ${plan.source.productVersion} from ${plan.source.head}; current production is ${version}. Plan: ${planPath}`);
  return plan;
}

function loadPlan(root, planPath, deps) {
  const directory = privateDirectory(root, dirname(resolve(root, planPath)));
  const plan = readJson(resolve(root, planPath));
  if (plan.schema !== LOCAL_RELEASE_SCHEMA || plan.status !== "planned") throw new Error("A valid local release plan is required.");
  if (!equal(plan.target, releaseEnvironment(deps.env)) || plan.trivyImage !== TRIVY_IMAGE) throw new Error("Release environment or scanner changed; create a new plan.");
  const plannedVm = plan.verificationVm ? { resourceGroup: plan.verificationVm.resourceGroup, name: plan.verificationVm.name } : undefined;
  if (!equal(plannedVm, verificationVmEnvironment(deps.env))) throw new Error("Image verification VM configuration changed; create a new plan.");
  const receipt = deps.verifyCi({ root, receiptPath: plan.receiptPath, requireClean: true, env: deps.env });
  if (!equal(receipt.source, plan.source) || fileHash(plan.receiptPath) !== plan.receiptSha256) throw new Error("Local CI receipt changed after planning.");
  const before = readJson(join(directory, "before.json"));
  if (sha256(canonical(baseline(before))) !== plan.beforeSha256 || fileHash(join(directory, "source.tar")) !== plan.archiveSha256) throw new Error("Release source archive or production snapshot changed.");
  return { plan, directory, before, planSha256: fileHash(resolve(root, planPath)) };
}

export function buildVerificationTask(plan, readSource) {
  const tag = `local-${value(plan.source.head, "source commit", /^[a-f0-9]{40}$/u)}-${value(plan.id.slice(0, 8), "release tag", /^[a-f0-9]{8}$/u)}`;
  const images = IMAGE_NAMES.map((name) => `${value(plan.registry, "registry", /^[a-z0-9.-]+\.azurecr\.io$/u)}/${name}:${tag}`);
  const steps = images.map((image, index) => ({ id: `build-${index}`, build: `--pull --platform linux/amd64 -t ${image} -f ${index === 0 ? "Dockerfile" : "Dockerfile.browser-runner"} .`, env: ["DOCKER_BUILDKIT=1"], timeout: 1800 }));
  for (const [index, path, offline] of [
    [0, "scripts/verify_copilot_runtime.mjs", false], [0, "apps/product/scripts/verify-server-bundle.mjs", true],
    [1, "scripts/verify_diagram_renderer.mjs", true], [1, "scripts/verify_ui_renderer.mjs", true],
  ]) {
    if (plan.verificationVm && path === "scripts/verify_ui_renderer.mjs") continue;
    const encoded = Buffer.from(readSource(path)).toString("base64");
    // Feed the original source through stdin, as the existing Docker smoke
    // commands do. This preserves ESM resolution from /app and the nonroot
    // runtime user without requiring write access to the application directory.
    const wrapper = `import{spawnSync}from'node:child_process';const r=spawnSync(process.execPath,['--input-type=module'],{input:Buffer.from('${encoded}','base64'),stdio:['pipe','inherit','inherit']});if(r.error)throw r.error;process.exitCode=r.status??1`;
    steps.push({ id: `smoke-${steps.length - 2}`, cmd: `${images[index]} ${index === 0 ? "" : "node "}--input-type=module -e "${wrapper}"`,
      ...(index === 0 ? { entryPoint: "node" } : {}),
      workingDirectory: "/app", disableWorkingDirectoryOverride: true, timeout: 180,
      ...(offline ? { network: "none" } : {}) });
  }
  for (const [index, image] of images.entries()) {
    // `docker` is the documented ACR Tasks Docker command. Export the exact
    // locally built image so Trivy needs neither registry credentials nor an
    // exposed Docker socket. Only the DB download needs network access.
    steps.push({ id: `export-${index}`, cmd: `docker save --output /workspace/canvas-image-${index}.tar ${image}`, timeout: 300 });
    steps.push({ id: `scan-${index}`, cmd: `${TRIVY_IMAGE} image --input /workspace/canvas-image-${index}.tar --scanners vuln --severity CRITICAL --ignore-unfixed=false --exit-code 1 --timeout 10m --format table`, timeout: 660 });
  }
  steps.push({ id: "publish", push: images, timeout: 600 });
  return { task: { version: "v1.1.0", stepTimeout: 1800, steps }, images, tag };
}

export function verifiedRunImages(run, plan, tag) {
  if (run.status !== "Succeeded" || !/^[a-z0-9]+$/u.test(run.runId ?? "")) throw new Error("ACR did not confirm a successful build and image verification run.");
  if (!Array.isArray(run.outputImages) || run.outputImages.length !== 2) throw new Error("ACR must record exactly two verified output images.");
  return IMAGE_NAMES.map((repository) => {
    const matches = run.outputImages.filter((image) => image.repository === repository && image.registry === plan.registry && image.tag === tag);
    if (matches.length !== 1 || !DIGEST.test(matches[0].digest ?? "")) throw new Error("ACR output image does not match the planned registry, repository, tag and digest.");
    return `${plan.registry}/${repository}@${matches[0].digest}`;
  });
}

async function showRun(deps, directory, plan, runId) {
  const run = await azure(deps, directory, ["acr", "task", "show-run", ...acrArgs(plan.target), "--run-id", runId], "Read ACR verification run");
  if (run.runId !== runId) throw new Error("ACR returned a different verification run.");
  return run;
}

export async function buildLocalRelease({ root, planPath }, injected = {}) {
  const deps = dependencies(injected);
  const { plan, directory, before, planSha256 } = loadPlan(root, planPath, deps);
  if (existsSync(join(directory, "build.json"))) throw new Error("A build was already requested for this plan; inspect its run before creating a new plan.");
  await checkAccount(deps, directory, plan.target);
  await requireSameVerificationVm(plan, deps, directory);
  requireSameProduction(await getApp(deps, directory, plan.target), before);
  if (await onlineVersion(deps, plan.target) !== plan.previousVersion) throw new Error("Production version changed; create a new release plan.");
  const context = join(directory, "context");
  await deps.extract(join(directory, "source.tar"), context);
  if (existsSync(join(context, TASK_FILE))) throw new Error("Reserved local release task filename exists in the source archive.");
  const { task, tag } = buildVerificationTask(plan, (path) => readFileSync(join(context, path)));
  saveJson(join(context, TASK_FILE), task);
  const build = { schema: LOCAL_RELEASE_SCHEMA, status: "queueing", planSha256, taskSha256: fileHash(join(context, TASK_FILE)), tag,
    source: plan.source.head, verification: plan.verificationVm
      ? "Azure ACR Tasks: image build, three packaged smoke checks, Trivy CRITICAL including unfixed; bound Linux VM: original UI smoke on the exact candidate digest"
      : "Azure ACR Tasks: image build, four packaged smoke checks, Trivy CRITICAL including unfixed", startedAt: new Date(deps.now()).toISOString() };
  saveJson(join(directory, "build.json"), build);
  try {
    build.runId = await queueAcrBuild(deps, directory, ["acr", "run", ...acrArgs(plan.target), "--file", TASK_FILE, "--platform", "linux/amd64", "--timeout", "3600", "--no-wait", "--no-logs", context]);
    build.status = "running";
    saveJson(join(directory, "build.json"), build);
    deps.report(`ACR image verification queued: ${build.runId}. Application CI remains the local receipt.`);
    const deadline = deps.now() + 65 * 60_000;
    let lastStatus;
    while (true) {
      const run = await showRun(deps, directory, plan, build.runId);
      if (run.status !== lastStatus) { deps.report(`ACR ${build.runId}: ${run.status}`); lastStatus = run.status; }
      if (run.status === "Succeeded") { build.images = verifiedRunImages(run, plan, tag); saveJson(join(directory, "acr-run.json"), run); break; }
      if (!["Queued", "Started", "Running"].includes(run.status)) throw new Error(`ACR image verification ended with ${run.status}; deployment is blocked.`);
      if (deps.now() >= deadline) throw new Error(`ACR run ${build.runId} is still pending; inspect it before any retry.`);
      await deps.sleep(10_000);
    }
    for (const [index, image] of build.images.entries()) {
      const registryImage = await azure(deps, directory, ["acr", "repository", "show", "--subscription", plan.target.subscriptionId, "--name", plan.target.registry, "--image", `${IMAGE_NAMES[index]}:${tag}`], "Verify pushed image digest");
      if (registryImage.digest !== image.split("@")[1]) throw new Error("Published image tag no longer matches the verified ACR output digest.");
    }
    if (plan.verificationVm) {
      const source = deps.readCommitted(root, plan.source.head, "scripts/verify_ui_renderer.mjs");
      const evidence = await deps.runVmVerification({ plan, directory, images: build.images, source }, vmDependencies(deps, directory));
      deps.validateVmEvidence({ plan, directory, images: build.images, source, evidence });
      build.vmEvidenceSha256 = fileHash(join(directory, "vm-ui-verification.json"));
      await requireSameVerificationVm(plan, deps, directory);
    }
    loadPlan(root, planPath, deps);
    build.status = "verified";
    build.completedAt = new Date(deps.now()).toISOString();
    saveJson(join(directory, "build.json"), build);
    return build;
  } catch (error) {
    build.status = "failed"; build.error = error.message;
    saveJson(join(directory, "build.json"), build);
    throw error;
  }
}

function comparableTemplate(template) {
  const result = structuredClone(template);
  for (const container of [...(result?.containers ?? []), ...(result?.initContainers ?? [])]) {
    if (container.imageType === null || container.imageType === "ContainerImage") delete container.imageType;
  }
  return result;
}

export function assertOwnedRevision(resource, revision, template) {
  if (resource.properties?.latestRevisionName !== revision || resource.properties.latestReadyRevisionName !== revision
    || resource.properties.provisioningState !== "Succeeded" || !equal(comparableTemplate(resource.properties.template), comparableTemplate(template))) {
    throw new Error("Canvas revision or template is no longer owned by this release; refusing to overwrite another rollout.");
  }
}

async function waitReady(deps, directory, target, revision, template) {
  const deadline = deps.now() + 10 * 60_000;
  while (true) {
    const app = await getApp(deps, directory, target);
    const properties = app.properties;
    if (properties?.latestRevisionName === revision && properties.latestReadyRevisionName === revision && properties.provisioningState === "Succeeded") {
      assertOwnedRevision(app, revision, template);
      return;
    }
    if (properties?.provisioningState === "Failed") throw new Error("Azure revision provisioning failed.");
    if (deps.now() >= deadline) throw new Error("Azure revision readiness timed out; inspect rollout state.");
    await deps.sleep(10_000);
  }
}

export async function deployLocalRelease({ root, planPath }, injected = {}) {
  const deps = dependencies(injected);
  const { plan, directory, before, planSha256 } = loadPlan(root, planPath, deps);
  const journalPath = join(directory, "deployment.json");
  if (existsSync(journalPath)) throw new Error("Deployment was already attempted for this plan; inspect the saved journal before making a new plan.");
  const build = readJson(join(directory, "build.json"));
  if (build.schema !== LOCAL_RELEASE_SCHEMA || build.status !== "verified" || build.planSha256 !== planSha256 || build.source !== plan.source.head) throw new Error("A verified image build bound to this plan is required.");
  const expectedTask = buildVerificationTask(plan, (path) => deps.readCommitted(root, plan.source.head, path));
  const savedTask = readJson(join(directory, "context", TASK_FILE));
  if (fileHash(join(directory, "context", TASK_FILE)) !== build.taskSha256 || !equal(savedTask, expectedTask.task) || build.tag !== expectedTask.tag) throw new Error("Image verification task changed after the build.");
  if (plan.verificationVm) {
    const path = join(directory, "vm-ui-verification.json");
    if (!existsSync(path) || fileHash(path) !== build.vmEvidenceSha256) throw new Error("Linux VM image verification evidence is missing or changed.");
    deps.validateVmEvidence({ plan, directory, images: build.images,
      source: deps.readCommitted(root, plan.source.head, "scripts/verify_ui_renderer.mjs"), evidence: readJson(path) });
  }
  const journal = { schema: LOCAL_RELEASE_SCHEMA, source: plan.source.head, version: plan.source.productVersion,
    recoveryPolicy: plan.target.recoveryPolicy,
    runId: build.runId, images: build.images, status: "validating", startedAt: new Date(deps.now()).toISOString() };
  // An atomic, permanent claim prevents two processes from sharing one plan's
  // generation lease. Keep it after failure/crash; recovery requires inspecting
  // the journal and creating a new plan rather than guessing that a PID died.
  try { writeFileSync(join(directory, "deployment.lock"), `${JSON.stringify({ pid: process.pid, ...journal })}\n`, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("Deployment was already claimed for this plan; inspect deployment.lock and create a new plan.");
    throw error;
  }
  saveJson(journalPath, journal);
  const drainPath = join(directory, "generation-drain.json");
  const leaseId = `local-${plan.id}`;
  const drainDeps = { env: deps.env, runAzure: deps.azure };
  let patchAttempted = false, drainAttempted = false, failure, prepared;
  try {
    await checkAccount(deps, directory, plan.target);
    await requireSameVerificationVm(plan, deps, directory);
    const run = await showRun(deps, directory, plan, value(build.runId, "ACR run id", /^[a-z0-9]+$/u));
    if (!equal(build.images, verifiedRunImages(run, plan, build.tag))) throw new Error("Built image digest evidence changed.");
    const current = await getApp(deps, directory, plan.target);
    requireSameProduction(current, before);
    if (await onlineVersion(deps, plan.target) !== plan.previousVersion) throw new Error("Production version changed; create a new release plan.");
    assertNewerVersion(plan.source.productVersion, plan.previousVersion);
    prepared = deps.prepare(current, prepareOptions(plan, build.images));
    if (prepared.metadata.productUrl !== plan.target.productUrl) throw new Error("Prepared deployment origin differs from the release plan.");
    saveJson(join(directory, "patch.json"), prepared.patch);
    saveJson(join(directory, "rollback.json"), prepared.rollback);
    journal.status = "draining"; saveJson(journalPath, journal);
    drainAttempted = true;
    await deps.drain(["drain", drainPath, leaseId], drainDeps);
    requireSameProduction(await getApp(deps, directory, plan.target), before);
    loadPlan(root, planPath, deps);
    await deps.drain(["assert", drainPath], drainDeps);
    // The existing deployment helper derives this Key Vault reference from the
    // assigned Google identity. Even this configuration change must wait for
    // the generation lease; no secret values are fetched or printed.
    const expected = structuredClone(before);
    const reference = /^github-copilot-client-secret=keyvaultref:(.+),identityref:(.+)$/u.exec(prepared.metadata.secretReference);
    if (!reference) throw new Error("Unexpected Copilot Key Vault reference.");
    const secret = { name: "github-copilot-client-secret", keyVaultUrl: reference[1], identity: reference[2] };
    const existingSecret = before.properties.configuration.secrets.find((entry) => entry.name === secret.name);
    if (!equal(existingSecret, secret)) await azure(deps, directory, ["containerapp", "secret", "set", ...appArgs(plan.target), "--secrets", prepared.metadata.secretReference], "Set Copilot Key Vault reference", false);
    const afterSecret = await getApp(deps, directory, plan.target);
    expected.properties.configuration.secrets = expected.properties.configuration.secrets.filter((entry) => entry.name !== secret.name).concat(secret);
    requireSameProduction(afterSecret, expected);
    await deps.drain(["assert", drainPath], drainDeps);
    // Azure exec can take seconds. Re-read after the final lease assertion so
    // configuration changes made during exec are not overwritten by this patch.
    // ARM provides no ETag here; operators must also exclude parallel manual
    // configuration writes during the final read/PATCH window.
    requireSameProduction(await getApp(deps, directory, plan.target), expected);
    journal.status = "deploying"; saveJson(journalPath, journal);
    patchAttempted = true;
    await azure(deps, directory, ["rest", "--subscription", plan.target.subscriptionId, "--method", "patch", "--url", `https://management.azure.com${prepared.metadata.resourceId}?api-version=2024-03-01`, "--body", `@${join(directory, "patch.json")}`], "Deploy verified Canvas images", false);
    await waitReady(deps, directory, plan.target, prepared.metadata.revisionName, prepared.patch.properties.template);
    await deps.verifyEndpoints(plan.target.productUrl, deps.fetchImpl, { productVersion: plan.source.productVersion, googleAccessRestricted: plan.target.googleAccessRestricted });
    assertOwnedRevision(await getApp(deps, directory, plan.target), prepared.metadata.revisionName, prepared.patch.properties.template);
    journal.status = "deployed";
  } catch (error) {
    failure = error;
    journal.status = "failed"; journal.error = error.message;
    if (patchAttempted && plan.target.recoveryPolicy === "manual-data-recovery") {
      // A new process may migrate or write data before readiness is confirmed.
      // Never assume that the previous binary can read that data, even when the
      // management PATCH timed out. Preserve both the live state and evidence.
      journal.status = "manual-recovery-required";
      journal.recoveryReason = "Candidate processes may have changed data. Inspect rollout and database state before any template rollback or data restore.";
      journal.generationLeaseCleanup = "not-attempted-manual-recovery";
    } else if (patchAttempted) {
      try {
        // Never roll back across active generations or an unconfirmed rollout.
        // A newer operator's revision must never inherit this release's rollback.
        assertOwnedRevision(await getApp(deps, directory, plan.target), prepared.metadata.revisionName, prepared.patch.properties.template);
        await deps.drain(["drain", drainPath, leaseId], drainDeps);
        assertOwnedRevision(await getApp(deps, directory, plan.target), prepared.metadata.revisionName, prepared.patch.properties.template);
        await deps.drain(["assert", drainPath], drainDeps);
        assertOwnedRevision(await getApp(deps, directory, plan.target), prepared.metadata.revisionName, prepared.patch.properties.template);
        await azure(deps, directory, ["rest", "--subscription", plan.target.subscriptionId, "--method", "patch", "--url", `https://management.azure.com${prepared.metadata.resourceId}?api-version=2024-03-01`, "--body", `@${join(directory, "rollback.json")}`], "Restore previous Canvas template", false);
        const rollbackRevision = `${plan.target.containerApp}--${prepared.rollback.properties.template.revisionSuffix}`;
        await waitReady(deps, directory, plan.target, rollbackRevision, prepared.rollback.properties.template);
        await deps.verifyEndpoints(plan.target.productUrl, deps.fetchImpl, { productVersion: plan.previousVersion, googleAccessRestricted: plan.previousAccessRestricted });
        assertOwnedRevision(await getApp(deps, directory, plan.target), rollbackRevision, prepared.rollback.properties.template);
        journal.status = "rolled-back";
      } catch (rollbackError) { journal.status = "rollback-unconfirmed"; journal.rollbackError = rollbackError.message; }
    }
  } finally {
    if (drainAttempted && existsSync(drainPath) && journal.status !== "manual-recovery-required") {
      try { await deps.drain(["resume", drainPath], drainDeps); }
      catch (error) { journal.resumeError = error.message; failure ??= error; if (journal.status === "deployed") journal.status = "deployed-resume-unconfirmed"; }
    }
    journal.completedAt = new Date(deps.now()).toISOString();
    saveJson(journalPath, journal);
  }
  if (failure) throw new Error(`Local deployment ${journal.status}; inspect deployment.json in the private release directory. ${journal.error ?? journal.resumeError}`);
  deps.report(`Canvas ${plan.source.productVersion} deployed and endpoint checks passed: ${plan.target.productUrl}`);
  return journal;
}

export function parseReleaseArguments(args) {
  const [command, ...flags] = args;
  if (!["plan", "build", "deploy"].includes(command)) throw new Error("Usage: local_release.mjs plan [--receipt path] [--directory path] | build --plan path | deploy --plan path");
  const result = { command };
  for (let index = 0; index < flags.length; index += 2) {
    const key = command === "plan" ? { "--receipt": "receiptPath", "--directory": "directory" }[flags[index]] : { "--plan": "planPath" }[flags[index]];
    if (!key || !flags[index + 1] || flags[index + 1].startsWith("--") || result[key]) throw new Error("Unknown, repeated or incomplete local release option.");
    result[key] = flags[index + 1];
  }
  if (command !== "plan" && !result.planPath) throw new Error("An explicit --plan path is required.");
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { command, ...options } = parseReleaseArguments(process.argv.slice(2));
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    await { plan: planLocalRelease, build: buildLocalRelease, deploy: deployLocalRelease }[command]({ root, ...options });
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
