import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const API_VERSION = "2025-04-01";
const SCHEMA = "canvas-vm-ui-verification@1";
const CLAIM_FILE = "vm-ui-verification.claim.json";
const EVIDENCE_FILE = "vm-ui-verification.json";
const MARKER = "CANVAS_VM_UI_VERIFICATION:";
const TOKEN_PARAMETER = "CANVAS_ACR_TOKEN";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const HASH = /^[a-f0-9]{64}$/u;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item);
const equal = (left, right) => canonical(left) === canonical(right);
const sameId = (left, right) => typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
const saveJson = (path, data, flag = "w") => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { flag, mode: 0o600 });
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function value(input, label, pattern) {
  if (typeof input !== "string" || !pattern.test(input)) throw new Error(`${label} is missing or invalid.`);
  return input;
}

function dependencies(injected) {
  if (typeof injected.azure !== "function") throw new Error("An Azure JSON command adapter is required.");
  return { now: Date.now, sleep, nonce: randomUUID, report() {}, ...injected };
}

// Sensitive adapters must suppress raw CLI output/errors, including failure logs.
async function azure(deps, args, label, options) {
  try { return await deps.azure(args, label, options); }
  catch { throw new Error(`${label} failed; verification remains unconfirmed.`); }
}

const restArgs = (subscription, method, url) => ["rest", "--subscription", subscription, "--method", method, "--url", url];
const vmUrl = (vm) => `https://management.azure.com${vm.resourceId}?api-version=${API_VERSION}&$expand=instanceView`;
const commandUrl = (vm, name, expand = false) => `https://management.azure.com${vm.resourceId}/runCommands/${name}?api-version=${API_VERSION}${expand ? "&$expand=instanceView" : ""}`;

export function verificationVmEnvironment(env) {
  const name = env.AZURE_IMAGE_VERIFICATION_VM;
  const resourceGroup = env.AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP;
  if (name === undefined && resourceGroup === undefined) return undefined;
  return {
    resourceGroup: value(resourceGroup, "AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP", /^[A-Za-z0-9_().-]{1,90}$/u),
    name: value(name, "AZURE_IMAGE_VERIFICATION_VM", /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u),
  };
}

function validateVm(vm) {
  if (!vm || typeof vm !== "object") throw new Error("A planned verification VM is required.");
  value(vm.subscriptionId, "VM subscription", UUID);
  verificationVmEnvironment({ AZURE_IMAGE_VERIFICATION_VM: vm.name, AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP: vm.resourceGroup });
  value(vm.vmId, "VM unique id", UUID);
  value(vm.location, "VM location", /^[a-z0-9]+$/u);
  const expected = `/subscriptions/${vm.subscriptionId}/resourceGroups/${vm.resourceGroup}/providers/Microsoft.Compute/virtualMachines/${vm.name}`;
  if (!sameId(vm.resourceId, expected)) throw new Error("VM resource identity does not match its subscription, group and name.");
  return vm;
}

function resolvedVm(resource, target) {
  if (!sameId(resource?.id, target.resourceId) || resource?.name !== target.name
    || resource?.properties?.storageProfile?.osDisk?.osType !== "Linux"
    || resource?.properties?.provisioningState !== "Succeeded"
    || !resource?.properties?.instanceView?.statuses?.some((status) => status.code === "PowerState/running")) {
    throw new Error("The verification target must be the requested, running Linux VM.");
  }
  return validateVm({ ...target, resourceId: resource.id, vmId: resource.properties.vmId, location: resource.location });
}

export async function resolveVerificationVm({ env, subscriptionId }, injected = {}) {
  const selection = verificationVmEnvironment(env);
  if (!selection) return undefined;
  value(subscriptionId, "VM subscription", UUID);
  const target = { subscriptionId, ...selection,
    resourceId: `/subscriptions/${subscriptionId}/resourceGroups/${selection.resourceGroup}/providers/Microsoft.Compute/virtualMachines/${selection.name}` };
  const deps = dependencies(injected);
  return resolvedVm(await azure(deps, restArgs(subscriptionId, "get", vmUrl(target)), "Read image verification VM"), target);
}

function bindingFor(plan, images, source) {
  value(plan?.id, "plan id", UUID);
  value(plan?.source?.head, "source head", /^[a-f0-9]{40}$/u);
  value(plan?.registry, "registry", /^[a-z0-9.-]+\.azurecr\.io$/u);
  value(plan?.target?.registry, "registry resource name", /^[a-z0-9]{5,50}$/u);
  const vm = validateVm(plan.verificationVm);
  if (vm.subscriptionId !== plan.target?.subscriptionId) throw new Error("Verification VM and release subscriptions differ.");
  if (!Buffer.isBuffer(source) || source.length === 0) throw new Error("The original committed UI smoke source is required.");
  if (!Array.isArray(images) || images.length !== 2 || images.some((image, index) => {
    const prefix = `${plan.registry}/${index === 0 ? "canvas-product" : "canvas-browser-runner"}@sha256:`;
    return typeof image !== "string" || !image.startsWith(prefix) || !HASH.test(image.slice(prefix.length));
  })) throw new Error("Exactly two planned repository image digests are required.");
  return { schema: SCHEMA, planId: plan.id, head: plan.source.head, image: images[1], sourceSha256: sha256(source),
    vmId: vm.vmId, vmResourceId: vm.resourceId, vmLocation: vm.location };
}

function makeClaim(binding, deps) {
  const attemptId = value(deps.nonce(), "verification attempt", UUID);
  return { schema: SCHEMA, binding, attemptId, commandName: `canvas-ui-${binding.planId.slice(0, 8)}-${attemptId.replaceAll("-", "")}`,
    requestedAt: new Date(deps.now()).toISOString() };
}

function markerBinding(claim) {
  return { ...claim.binding, attemptId: claim.attemptId, commandName: claim.commandName, status: "passed" };
}

// Keep the smoke bytes unchanged and preserve the image's USER and tini entrypoint.
// Only the host wrapper handles credentials, Docker limits and the success marker.
function hostScript(claim, source) {
  const binding = markerBinding(claim);
  const container = `${claim.commandName}-runner`;
  const registry = binding.image.split("/")[0];
  return `#!/bin/bash
set -euo pipefail
umask 077
acr_token=\${${TOKEN_PARAMETER}:?Missing protected registry token}
unset ${TOKEN_PARAMETER}
work=''
container_requested=0
smoke_passed=0
phase=preflight
container='${container}'
attempt='${claim.attemptId}'
docker_local() { timeout 30 docker --host unix:///var/run/docker.sock --config "$work/auth" "$@"; }
finish() {
  original=$?
  trap - EXIT INT TERM
  set +e
  cleanup=0
  if [ "$container_requested" = 1 ]; then
    ids=$(docker_local container ls --all --filter "name=^/$container$" --format '{{.ID}}')
    if [ $? != 0 ]; then cleanup=1
    elif [ -n "$ids" ]; then
      owner=$(docker_local container inspect --format '{{index .Config.Labels "canvas.verification.attempt"}}' "$container")
      if [ "$owner" = "$attempt" ]; then docker_local container rm --force "$container" >/dev/null 2>&1 || cleanup=1
      else cleanup=1; fi
    fi
  fi
  if [ "$original" != 0 ] || [ "$smoke_passed" != 1 ]; then
    printf 'UI verification failed during %s; only truncated smoke diagnostics follow.\\n' "$phase" >&2
    if [ -n "$work" ]; then
      for log in "$work/ui.stdout" "$work/ui.stderr"; do
        if [ -f "$log" ]; then tail -c 1200 "$log" >&2; fi
      done
    fi
  fi
  if [ -n "$work" ]; then
    case "$work" in /tmp/canvas-ui-verify.*)
      if [ -d "$work" ] && [ ! -L "$work" ]; then rm -rf -- "$work" || cleanup=1; else cleanup=1; fi;;
      *) cleanup=1;;
    esac
  fi
  if [ "$original" = 0 ] && [ "$smoke_passed" = 1 ] && [ "$cleanup" = 0 ]; then
    binding=$(printf '%s' '${Buffer.from(JSON.stringify(binding)).toString("base64")}' | base64 --decode)
    printf '${MARKER}%s,"kernel":"%s","hostSeccompFilters":%s,"dockerVersion":"%s"}\\n' "\${binding%?}" "$kernel" "$filters" "$docker_version"
    exit 0
  fi
  if [ "$original" != 0 ]; then exit "$original"; fi
  exit 1
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
[ "$(id -u)" = 0 ]
for executable in docker timeout sha256sum base64 mktemp awk; do command -v "$executable" >/dev/null; done
kernel=$(uname -r)
[[ "$kernel" =~ ^[A-Za-z0-9._+-]+$ ]]
filters=$(awk '/^Seccomp_filters:/ {print $2}' /proc/self/status)
[[ "$filters" =~ ^[0-9]+$ ]]
work=$(mktemp -d /tmp/canvas-ui-verify.XXXXXXXX)
mkdir -m 700 "$work/auth"
docker_version=$(docker_local version --format '{{.Server.Version}}')
[[ "$docker_version" =~ ^[A-Za-z0-9._+-]+$ ]]
existing=$(docker_local container ls --all --filter "name=^/$container$" --format '{{.ID}}')
[ -z "$existing" ]
phase=registry-login
printf '%s' "$acr_token" | docker_local login '${registry}' --username 00000000-0000-0000-0000-000000000000 --password-stdin >"$work/login.stdout" 2>"$work/login.stderr"
unset acr_token
phase=image-pull
timeout 600 docker --host unix:///var/run/docker.sock --config "$work/auth" pull '${binding.image}' >"$work/pull.stdout" 2>"$work/pull.stderr"
image_config=$(docker_local image inspect --format '{{json .Config.User}}|{{json .Config.Entrypoint}}|{{.Os}}|{{.Architecture}}' '${binding.image}')
[ "$image_config" = '"pwuser"|["/usr/bin/tini","--"]|linux|amd64' ]
printf '%s' '${source.toString("base64")}' | base64 --decode >"$work/smoke.mjs"
[ "$(sha256sum "$work/smoke.mjs" | awk '{print $1}')" = '${binding.sourceSha256}' ]
phase=ui-smoke
container_requested=1
timeout --signal=TERM --kill-after=15 180 docker --host unix:///var/run/docker.sock --config "$work/auth" run --interactive --name "$container" --label "canvas.verification.attempt=$attempt" --network none --cpus 2 --memory 3g --pids-limit 512 --workdir /app '${binding.image}' node --input-type=module <"$work/smoke.mjs" >"$work/ui.stdout" 2>"$work/ui.stderr"
smoke_passed=1
`;
}

function claimFor({ plan, directory, images, source }) {
  const claim = readJson(join(directory, CLAIM_FILE));
  const expected = bindingFor(plan, images, source);
  if (claim.schema !== SCHEMA || !equal(claim.binding, expected) || !UUID.test(claim.attemptId ?? "")
    || claim.commandName !== `canvas-ui-${plan.id.slice(0, 8)}-${claim.attemptId.replaceAll("-", "")}`
    || !Number.isFinite(Date.parse(claim.requestedAt))) throw new Error("The VM verification claim does not match this release attempt.");
  return claim;
}

function parseMarker(output, claim) {
  if (typeof output !== "string" || Buffer.byteLength(output) > 4096) throw new Error("VM verification output is missing or oversized.");
  const lines = output.split(/\r?\n/u).filter((line) => line.includes(MARKER));
  if (lines.length !== 1 || !lines[0].startsWith(MARKER)) throw new Error("Exactly one VM UI verification marker is required.");
  let marker;
  try { marker = JSON.parse(lines[0].slice(MARKER.length)); } catch { throw new Error("VM UI verification marker is invalid JSON."); }
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) throw new Error("VM UI verification marker must be an object.");
  const { kernel, hostSeccompFilters, dockerVersion, ...binding } = marker;
  if (!equal(binding, markerBinding(claim)) || typeof kernel !== "string" || !/^[A-Za-z0-9._+-]+$/u.test(kernel)
    || !Number.isSafeInteger(hostSeccompFilters) || hostSeccompFilters < 0
    || typeof dockerVersion !== "string" || !/^[A-Za-z0-9._+-]+$/u.test(dockerVersion)) {
    throw new Error("VM UI verification marker does not match the source, image, VM and fresh attempt.");
  }
  return marker;
}

function validateExecution(command, claim, script, observedAt) {
  if (!sameId(command.resourceId, `${claim.binding.vmResourceId}/runCommands/${claim.commandName}`)
    || command.name !== claim.commandName || command.scriptSha256 !== sha256(script)
    || !equal(command.protectedParameterNames, [TOKEN_PARAMETER])) throw new Error("VM verification command ownership or script changed.");
  const view = command.instanceView;
  if (view?.executionState !== "Succeeded" || view.exitCode !== 0) throw new Error("VM UI execution did not succeed with numeric exit code zero.");
  const requested = Date.parse(claim.requestedAt), start = Date.parse(view.startTime), end = Date.parse(view.endTime), observed = Date.parse(observedAt);
  if (![requested, start, end, observed].every(Number.isFinite) || start < requested - 30_000 || end < start
    || end > observed + 30_000 || observed < requested || observed - requested > 20 * 60_000) {
    throw new Error("VM execution timestamps do not identify a fresh, completed verification.");
  }
  return parseMarker(view.output, claim);
}

export function validateVmUiEvidence({ plan, directory, images, source, evidence }) {
  const claim = claimFor({ plan, directory, images, source });
  if (evidence?.schema !== SCHEMA || evidence.status !== "verified" || evidence.claimSha256 !== sha256(canonical(claim))
    || evidence.commandCleanup !== "deleted" || evidence.logScope !== "instanceView-last-4KB"
    || !sameId(evidence.commandResourceId, `${claim.binding.vmResourceId}/runCommands/${claim.commandName}`)) {
    throw new Error("Completed VM UI verification evidence bound to this claim is required.");
  }
  const marker = validateExecution(evidence.command, claim, hostScript(claim, source), evidence.observedAt);
  if (!equal(evidence.marker, marker)) throw new Error("Saved VM UI marker differs from the execution output.");
  return evidence;
}

function ownsCommand(resource, vm, claim, script) {
  return sameId(resource?.id, `${vm.resourceId}/runCommands/${claim.commandName}`)
    && resource?.name === claim.commandName && resource?.location === vm.location
    && resource?.tags?.["canvas-verification-attempt"] === claim.attemptId
    && resource?.properties?.source?.script === script;
}

function commandEvidence(resource) {
  const view = resource.properties?.instanceView;
  return { resourceId: resource.id, name: resource.name, scriptSha256: sha256(resource.properties?.source?.script ?? ""),
    protectedParameterNames: [TOKEN_PARAMETER], instanceView: view ? Object.fromEntries(
      ["executionState", "exitCode", "startTime", "endTime", "output", "error"].filter((key) => view[key] !== undefined).map((key) => [key, view[key]])) : {} };
}

async function commandExists(deps, vm, name) {
  let next = `https://management.azure.com${vm.resourceId}/runCommands?api-version=${API_VERSION}`;
  const visited = new Set();
  while (next) {
    const url = new URL(next);
    if (url.origin !== "https://management.azure.com" || !sameId(url.pathname, `${vm.resourceId}/runCommands`)
      || url.username || url.password || visited.has(next) || visited.size >= 100) throw new Error("Unexpected verification command listing pagination.");
    visited.add(next);
    const page = await azure(deps, restArgs(vm.subscriptionId, "get", next), "Check verification command ownership");
    if (!Array.isArray(page?.value)) throw new Error("Azure did not return verification command ownership information.");
    if (page.value.some((entry) => entry.name === name || sameId(entry.id, `${vm.resourceId}/runCommands/${name}`))) return true;
    next = page.nextLink;
  }
  return false;
}

function restrictSecretFile(path) {
  // POSIX mode bits do not protect Windows files. Restrict the empty file first,
  // then write the token; the token never appears in command-line arguments.
  if (process.platform !== "win32") return;
  const identity = execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
  const sid = identity.match(/"(S-\d(?:-\d+)+)"/u)?.[1];
  if (!sid) throw new Error("Unable to identify the current account for the private request file.");
  execFileSync("icacls.exe", [path, "/inheritance:r", "/grant:r", `*${sid}:(F)`], { windowsHide: true, stdio: "pipe" });
}

async function submitCommand(deps, directory, vm, claim, script, registry, registryName) {
  const auth = await azure(deps, ["acr", "login", "--subscription", vm.subscriptionId, "--name", registryName, "--expose-token"], "Get temporary image pull credential", { sensitive: true });
  if (auth?.loginServer !== registry || typeof auth?.accessToken !== "string" || !auth.accessToken || /[\r\n\0]/u.test(auth.accessToken)) {
    throw new Error("Azure did not return a valid credential for the planned registry.");
  }
  const path = join(directory, `vm-ui-request-${claim.attemptId}.json`);
  const fd = openSync(path, "wx", 0o600);
  closeSync(fd);
  try {
    restrictSecretFile(path);
    saveJson(path, { location: vm.location, tags: { "canvas-verification-attempt": claim.attemptId }, properties: {
      source: { script }, asyncExecution: true, timeoutInSeconds: 900, treatFailureAsDeploymentFailure: true,
      parameters: [], protectedParameters: [{ name: TOKEN_PARAMETER, value: auth.accessToken }],
    } });
    await azure(deps, [...restArgs(vm.subscriptionId, "put", commandUrl(vm, claim.commandName)), "--body", `@${path}`], "Create protected VM UI verification", { sensitive: true });
  } finally {
    auth.accessToken = undefined;
    unlinkSync(path);
  }
}

export async function runVmUiVerification({ plan, directory, images, source }, injected = {}) {
  const deps = dependencies(injected);
  const binding = bindingFor(plan, images, source);
  const claim = makeClaim(binding, deps);
  if (existsSync(join(directory, EVIDENCE_FILE))) throw new Error("VM UI evidence already exists; inspect it before creating a new release plan.");
  try { saveJson(join(directory, CLAIM_FILE), claim, "wx"); }
  catch (error) {
    if (error.code === "EEXIST") throw new Error("VM UI verification was already claimed; inspect the saved attempt before creating a new plan.");
    throw error;
  }
  const evidence = { schema: SCHEMA, status: "pending", claimSha256: sha256(canonical(claim)),
    commandResourceId: `${plan.verificationVm.resourceId}/runCommands/${claim.commandName}`,
    commandCleanup: "not-created", logScope: "instanceView-last-4KB" };
  saveJson(join(directory, EVIDENCE_FILE), evidence);
  const vm = plan.verificationVm, script = hostScript(claim, source);
  let terminal;
  try {
    const current = resolvedVm(await azure(deps, restArgs(vm.subscriptionId, "get", vmUrl(vm)), "Recheck verification VM"),
      { subscriptionId: vm.subscriptionId, resourceGroup: vm.resourceGroup, name: vm.name, resourceId: vm.resourceId });
    if (!equal(current, vm)) throw new Error("The verification VM changed after planning.");
    if (await commandExists(deps, vm, claim.commandName)) throw new Error("The verification command already exists; refusing to overwrite it.");
    evidence.commandCleanup = "retained-unconfirmed";
    saveJson(join(directory, EVIDENCE_FILE), evidence);
    await submitCommand(deps, directory, vm, claim, script, plan.registry, plan.target.registry);
    deps.report(`Verifying the exact Browser Runner digest on ${vm.name}: ${claim.commandName}.`);
    const deadline = Date.parse(claim.requestedAt) + 17 * 60_000;
    while (true) {
      const resource = await azure(deps, restArgs(vm.subscriptionId, "get", commandUrl(vm, claim.commandName, true)), "Read VM UI execution");
      if (!ownsCommand(resource, vm, claim, script)) throw new Error("The VM verification command no longer belongs to this attempt.");
      evidence.command = commandEvidence(resource);
      evidence.observedAt = new Date(deps.now()).toISOString();
      const state = resource.properties?.instanceView?.executionState;
      if (["Succeeded", "Failed"].includes(state)) {
        // Only the validated success marker proves that the host cleanup trap
        // completed. Preserve every failed/ambiguous run for inspection.
        evidence.marker = validateExecution(evidence.command, claim, script, evidence.observedAt);
        terminal = resource;
        break;
      }
      // Forced termination does not guarantee that the host EXIT trap ran.
      // Retain the command and its owned-resource names for explicit inspection.
      if (["TimedOut", "Canceled"].includes(state)) throw new Error(`VM UI execution ${state}; host cleanup is unconfirmed and its command is retained.`);
      if (state !== undefined && !["Pending", "Running", "Unknown"].includes(state)) throw new Error("Azure returned an unknown UI execution state.");
      if (deps.now() >= deadline) throw new Error("VM UI verification is still unconfirmed; inspect its retained command and owned container before retrying.");
      saveJson(join(directory, EVIDENCE_FILE), evidence);
      await deps.sleep(10_000);
    }
    evidence.status = "verified";
  } catch (error) {
    evidence.status = "failed";
    evidence.error = error.message;
  }
  if (terminal) {
    let deletionRequested = false;
    try {
      const current = await azure(deps, restArgs(vm.subscriptionId, "get", commandUrl(vm, claim.commandName, true)), "Recheck terminal VM command ownership");
      if (!ownsCommand(current, vm, claim, script) || !equal(commandEvidence(current), commandEvidence(terminal))) {
        throw new Error("Terminal verification command changed; refusing to delete it.");
      }
      deletionRequested = true;
      await azure(deps, restArgs(vm.subscriptionId, "delete", commandUrl(vm, claim.commandName)), "Delete owned terminal VM verification command", { json: false });
      // REST DELETE can return 202 before the resource is removed. An accepted
      // deletion is not sufficient evidence of completed command cleanup.
      const deadline = deps.now() + 2 * 60_000;
      while (await commandExists(deps, vm, claim.commandName)) {
        if (deps.now() >= deadline) throw new Error("Azure has not confirmed verification command deletion; cleanup remains unconfirmed.");
        await deps.sleep(5_000);
      }
      evidence.commandCleanup = "deleted";
    } catch (error) {
      evidence.status = "failed";
      evidence.error = error.message;
      evidence.commandCleanup = deletionRequested ? "deletion-unconfirmed" : "retained-unconfirmed";
    }
  }
  saveJson(join(directory, EVIDENCE_FILE), evidence);
  if (evidence.status !== "verified") throw new Error(evidence.error ?? "VM UI verification did not complete.");
  return validateVmUiEvidence({ plan, directory, images, source, evidence });
}
