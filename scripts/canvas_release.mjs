/* global AbortSignal, fetch, URL */
import console from "node:console";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const CI_WORKFLOW = ".github/workflows/ci.yml";
const PRODUCT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const METADATA_KEYS = ["repository", "repositoryId", "workflow", "runId", "runAttempt", "sourceSha", "event"];
const positiveId = (value) => typeof value === "string" && /^[1-9][0-9]*$/u.test(value) && Number.isSafeInteger(Number(value));

function validateMetadata(metadata) {
  if (!metadata || typeof metadata.repository !== "string" || !/^[\w.-]+\/[\w.-]+$/u.test(metadata.repository)) throw new Error("Invalid release repository.");
  for (const key of ["repositoryId", "runId", "runAttempt"]) {
    if (!positiveId(metadata[key])) throw new Error(`Invalid release ${key}.`);
  }
  if (metadata.workflow !== CI_WORKFLOW) throw new Error("Release must come from the CI workflow.");
  if (typeof metadata.sourceSha !== "string" || !/^[a-f0-9]{40}$/u.test(metadata.sourceSha)) throw new Error("Invalid release source SHA.");
  if (!["push", "workflow_dispatch"].includes(metadata.event)) throw new Error("Release must come from a main push or manual CI run.");
}

export function validateCiRun(run, context) {
  const metadata = {
    repository: run.repository?.full_name,
    repositoryId: String(run.repository?.id),
    workflow: run.path,
    runId: String(run.id),
    runAttempt: String(run.run_attempt),
    sourceSha: run.head_sha,
    event: run.event,
  };
  validateMetadata(metadata);
  if (metadata.runId !== context.runId || metadata.repository !== context.repository || metadata.repositoryId !== context.repositoryId ||
      run.head_repository?.full_name !== context.repository || String(run.head_repository?.id) !== context.repositoryId) {
    throw new Error("CI run or source repository does not match the requested release.");
  }
  if (run.head_branch !== "main" || run.status !== "completed" || run.conclusion !== "success") {
    throw new Error("Deployment requires a successful, completed CI run on main.");
  }
  if (context.eventName === "workflow_run") {
    const eventRun = context.eventRun;
    if (!["push", "workflow_dispatch"].includes(metadata.event) || !eventRun ||
        ["id", "run_attempt", "head_sha", "path", "event", "head_branch", "status", "conclusion"].some((key) => run[key] !== eventRun[key]) ||
        eventRun.head_repository?.full_name !== context.repository || String(eventRun.head_repository?.id) !== context.repositoryId) {
      throw new Error("CI run does not match the triggering main release and attempt.");
    }
  } else if (context.eventName !== "workflow_dispatch") {
    throw new Error("Unsupported deployment trigger.");
  }
  return metadata;
}

export async function resolveVerifiedCiRun(context, fetchImpl = fetch) {
  if (!positiveId(context.runId)) throw new Error("A valid CI run ID is required.");
  let endpoint = `${context.apiUrl}/repos/${context.repository}/actions/runs/${context.runId}`;
  if (context.eventName === "workflow_run") {
    const attempt = String(context.eventRun?.run_attempt);
    if (!positiveId(attempt)) throw new Error("A valid triggering CI attempt is required.");
    endpoint += `/attempts/${attempt}`;
  }
  const response = await fetchImpl(endpoint, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${context.token}`, "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Unable to read the CI run (HTTP ${response.status}).`);
  return validateCiRun(await response.json(), context);
}

export function releaseArtifactName(metadata) {
  validateMetadata(metadata);
  return `canvas-release-${metadata.runId}-${metadata.runAttempt}`;
}

export function createReleaseManifest(metadata, images) {
  validateMetadata(metadata);
  if (typeof images.productVersion !== "string" || !PRODUCT_VERSION.test(images.productVersion)) throw new Error("Release requires a valid product version.");
  for (const [key, repository] of [["productImage", "canvas-product"], ["browserRunnerImage", "canvas-browser-runner"]]) {
    if (typeof images[key] !== "string" || !new RegExp(`^[a-z0-9.-]+\\.azurecr\\.io/${repository}@sha256:[a-f0-9]{64}$`, "u").test(images[key])) {
      throw new Error(`${key} must be the verified digest-pinned image.`);
    }
  }
  if (images.productImage.split("/")[0] !== images.browserRunnerImage.split("/")[0]) throw new Error("Release images must share one registry.");
  return { ...metadata, productVersion: images.productVersion, productImage: images.productImage, browserRunnerImage: images.browserRunnerImage };
}

export function validateReleaseManifest(manifest, source, expectedProductVersion) {
  validateMetadata(source);
  if (!manifest || METADATA_KEYS.some((key) => manifest[key] !== source[key])) throw new Error("Release artifact does not match the verified CI run, attempt and source SHA.");
  if (manifest.productVersion !== expectedProductVersion) throw new Error("Release product version does not match the verified source package.json.");
  return createReleaseManifest(source, manifest);
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeOutputs(values) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [command, firstPath, secondPath] = process.argv.slice(2);
    const env = process.env;
    if (command === "create") {
      if (env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_WORKFLOW_REF !== `${env.GITHUB_REPOSITORY}/${CI_WORKFLOW}@refs/heads/main`) throw new Error("Only CI on main may publish release metadata.");
      writeJson(firstPath, createReleaseManifest({
        repository: env.GITHUB_REPOSITORY, repositoryId: env.GITHUB_REPOSITORY_ID, workflow: CI_WORKFLOW,
        runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, sourceSha: env.GITHUB_SHA, event: env.GITHUB_EVENT_NAME,
      }, { productVersion: JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version, productImage: env.PRODUCT_IMAGE, browserRunnerImage: env.BROWSER_RUNNER_IMAGE }));
    } else if (command === "resolve") {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      const source = await resolveVerifiedCiRun({
        repository: env.GITHUB_REPOSITORY, repositoryId: env.GITHUB_REPOSITORY_ID, runId: env.CI_RUN_ID,
        eventName: env.GITHUB_EVENT_NAME, eventRun: event.workflow_run, apiUrl: env.GITHUB_API_URL, token: env.GH_TOKEN,
      });
      writeJson(firstPath, source);
      writeOutputs({ source_sha: source.sourceSha, run_id: source.runId, run_attempt: source.runAttempt, artifact_name: releaseArtifactName(source) });
    } else if (command === "verify") {
      const release = validateReleaseManifest(JSON.parse(readFileSync(secondPath, "utf8")), JSON.parse(readFileSync(firstPath, "utf8")), JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      writeOutputs({ product_image: release.productImage, browser_runner_image: release.browserRunnerImage, product_version: release.productVersion });
    } else {
      throw new Error("Usage: canvas_release.mjs create <manifest> | resolve <source> | verify <source> <manifest>");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
