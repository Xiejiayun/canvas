import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pnpmInvocation } from "./local_ci.mjs";

export const ARTIFACT_PREPARE_PACKAGES = Object.freeze([
  "packages/poster-core",
  "packages/poster-editor",
  "packages/scene-editor",
]);

const ARTIFACT_CACHE_SCHEMA = "canvas-artifact-build-cache@1";
const DEFAULT_STAMP_PATH = "output/artifact-build-cache/stamp.json";
const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT_INPUT_FILES = Object.freeze(["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"]);
const IGNORED_INPUT_DIRS = new Set(["dist", "node_modules", ".turbo", "coverage"]);

// Verified against packages/*/scripts/build.mjs and packages/*/package.json.
const EXPECTED_ARTIFACT_OUTPUT_RELATIVE_PATHS = Object.freeze([
  "packages/poster-core/dist/index.js",
  "packages/poster-core/dist/index.d.ts",
  "packages/poster-core/dist/domain/index.js",
  "packages/poster-core/dist/domain/index.d.ts",
  "packages/poster-core/dist/text-layout/index.js",
  "packages/poster-core/dist/text-layout/index.d.ts",
  "packages/poster-core/dist/node.js",
  "packages/poster-core/dist/node.d.ts",
  "packages/poster-editor/dist/index.js",
  "packages/poster-editor/dist/index.d.ts",
  "packages/poster-editor/dist/index.css",
  "packages/poster-editor/dist/entry.js",
  "packages/poster-editor/dist/snapshot-entry.js",
  "packages/poster-editor/dist/snapshot-entry.d.ts",
  "packages/poster-editor/dist/preview-entry.js",
  "packages/poster-editor/dist/preview-entry.d.ts",
  "packages/scene-editor/dist/index.js",
  "packages/scene-editor/dist/index.d.ts",
  "packages/scene-editor/dist/index.css",
  "packages/scene-editor/dist/entry.js",
  "packages/scene-editor/dist/snapshot-entry.js",
  "packages/scene-editor/dist/snapshot-entry.d.ts",
  "packages/scene-editor/dist/preview-entry.js",
  "packages/scene-editor/dist/preview-entry.d.ts",
]);

const SUPPORTED_RECEIPT_SCHEMAS = new Set([
  "canvas-local-ci@1",
  "canvas-local-ci-fast@1",
  "canvas-web-validation@1",
]);

const ARTIFACTS_PREPARE_STAGE_IDS = new Set([
  "artifacts:prepare",
  "artifacts:prepare:cached",
  "artifacts:prepare:force",
  "prepare-web-editors",
]);

const ARTIFACTS_PREPARE_SCRIPTS = new Set([
  "artifacts:prepare",
  "artifacts:prepare:cached",
  "artifacts:prepare:force",
  "build",
  "desktop:dev",
  "desktop:package:macos",
  "desktop:package:windows",
  "dev",
  "performance:canvas",
  "test",
  "test:e2e",
  "test:native-quality:live",
  "test:postgres",
  "typecheck",
]);

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const compareCodeUnits = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const toPosixPath = (value) => value.split(sep).join("/");
const elapsedMs = (startedAt) => Math.max(0, Math.round(performance.now() - startedAt));

function collectFileEntry(absPath, relPath, stat) {
  if (!stat) return { path: relPath, kind: "missing", digest: "", isInputFile: false };
  if (stat.isSymbolicLink()) return { path: relPath, kind: "symlink", digest: sha256(readlinkSync(absPath)), isInputFile: true };
  if (stat.isFile()) return { path: relPath, kind: "file", digest: sha256(readFileSync(absPath)), isInputFile: true };
  throw new Error(`Unsupported artifact input entry: ${relPath}`);
}

function collectPackageEntries(resolvedRoot, pkgRel, entries) {
  const pkgAbs = join(resolvedRoot, pkgRel);
  const pkgStat = lstatSync(pkgAbs, { throwIfNoEntry: false });
  if (!pkgStat) {
    entries.push({ path: pkgRel, kind: "missing-dir", digest: "", isInputFile: false });
    return;
  }
  if (!pkgStat.isDirectory()) throw new Error(`Expected package directory at ${pkgRel}.`);

  const walk = (dirAbs, dirRel) => {
    const items = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const item of items) {
      if (IGNORED_INPUT_DIRS.has(item.name)) continue;
      const childAbs = join(dirAbs, item.name);
      const childRel = `${dirRel}/${item.name}`;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) walk(childAbs, childRel);
      else entries.push(collectFileEntry(childAbs, childRel, stat));
    }
  };
  walk(pkgAbs, pkgRel);
}

function indexWorkspacePackages(resolvedRoot) {
  const byName = new Map();
  for (const container of ["packages", "apps"]) {
    const containerAbs = join(resolvedRoot, container);
    const stat = lstatSync(containerAbs, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) continue;
    for (const entry of readdirSync(containerAbs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const relPath = `${container}/${entry.name}`;
      const manifestPath = join(resolvedRoot, relPath, "package.json");
      const manifestStat = lstatSync(manifestPath, { throwIfNoEntry: false });
      if (!manifestStat || !manifestStat.isFile()) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (typeof manifest?.name === "string" && manifest.name) {
          byName.set(manifest.name, relPath);
        }
      } catch {
        // Ignore unreadable manifests; direct package inputs still hash raw bytes.
      }
    }
  }
  return byName;
}

/** Resolve ARTIFACT_PREPARE_PACKAGES plus any transitive workspace:* dependencies. */
export function resolveArtifactInputPackages(root = DEFAULT_REPO_ROOT) {
  const resolvedRoot = realpathSync(resolve(root));
  const workspacePackages = indexWorkspacePackages(resolvedRoot);
  const visited = new Set(ARTIFACT_PREPARE_PACKAGES);
  const queue = [...ARTIFACT_PREPARE_PACKAGES];
  for (let index = 0; index < queue.length; index++) {
    const pkgRel = queue[index];
    const manifestPath = join(resolvedRoot, pkgRel, "package.json");
    const manifestStat = lstatSync(manifestPath, { throwIfNoEntry: false });
    if (!manifestStat || !manifestStat.isFile()) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      continue;
    }
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const deps = manifest?.[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [depName, depSpec] of Object.entries(deps)) {
        if (typeof depSpec !== "string" || !depSpec.startsWith("workspace:")) continue;
        const depRel = workspacePackages.get(depName);
        if (depRel && !visited.has(depRel)) {
          visited.add(depRel);
          queue.push(depRel);
        }
      }
    }
  }
  return [...visited].sort(compareCodeUnits);
}

function isForceEnvEnabled(env = process.env) {
  const value = env?.CANVAS_FORCE_ARTIFACTS_PREPARE;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

/** Deterministically hash root toolchain manifests and source/asset inputs for the prepared packages and their workspace dependencies. */
export function computeArtifactInputsHash(root = DEFAULT_REPO_ROOT) {
  const resolvedRoot = realpathSync(resolve(root));
  const entries = [];
  for (const relPath of ROOT_INPUT_FILES) {
    const absPath = join(resolvedRoot, relPath);
    entries.push(collectFileEntry(absPath, relPath, lstatSync(absPath, { throwIfNoEntry: false })));
  }
  for (const pkgRel of resolveArtifactInputPackages(resolvedRoot)) {
    collectPackageEntries(resolvedRoot, pkgRel, entries);
  }
  entries.sort((left, right) => compareCodeUnits(left.path, right.path));

  const hasher = createHash("sha256");
  let fileCount = 0;
  for (const entry of entries) {
    hasher.update(JSON.stringify([entry.path, entry.kind, entry.digest])).update("\n");
    if (entry.isInputFile) fileCount += 1;
  }
  return { inputsSha256: hasher.digest("hex"), fileCount };
}

/** Return absolute paths to every expected compiled artifact produced by `pnpm artifacts:prepare`. */
export function expectedArtifactOutputs(root = DEFAULT_REPO_ROOT) {
  const resolvedRoot = resolve(root);
  return EXPECTED_ARTIFACT_OUTPUT_RELATIVE_PATHS.map((relPath) => join(resolvedRoot, relPath));
}

function inspectExpectedOutputs(resolvedRoot) {
  const outputs = [];
  const missing = [];
  const hasher = createHash("sha256");
  for (const absPath of expectedArtifactOutputs(resolvedRoot)) {
    const relPosix = toPosixPath(relative(resolvedRoot, absPath));
    const stat = lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) {
      missing.push(relPosix);
      continue;
    }
    const digest = sha256(readFileSync(absPath));
    outputs.push({ path: relPosix, sha256: digest });
    hasher.update(JSON.stringify([relPosix, digest])).update("\n");
  }
  return {
    distSha256: missing.length === 0 ? hasher.digest("hex") : null,
    outputs,
    missing,
  };
}

function assertNoSymlinkPrefix(resolvedRoot, relPosix) {
  const parts = relPosix.split("/").filter(Boolean);
  let current = resolvedRoot;
  for (const part of parts) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new Error(`Artifact cache stamp path must not traverse a symlink: ${toPosixPath(relative(resolvedRoot, current))}`);
    }
  }
}

function resolveStampDestination(resolvedRoot, stampPath) {
  if (typeof stampPath !== "string" || !stampPath.trim()) {
    throw new Error("Artifact cache stamp path must be a non-empty string.");
  }
  const destination = resolve(resolvedRoot, stampPath);
  const rel = relative(resolvedRoot, destination);
  const relPosix = toPosixPath(rel);
  if (!rel || isAbsolute(rel) || rel === ".." || relPosix.startsWith("../") || !relPosix.startsWith("output/") || relPosix === "output/") {
    throw new Error("Artifact cache stamp must reside inside the ignored output/ directory.");
  }
  assertNoSymlinkPrefix(resolvedRoot, relPosix);

  const gitTop = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: resolvedRoot, encoding: "utf8", windowsHide: true });
  if (gitTop.status === 0 && gitTop.stdout.trim() && realpathSync(gitTop.stdout.trim()) === resolvedRoot) {
    const tracked = spawnSync("git", ["ls-files", "--error-unmatch", "--", relPosix], { cwd: resolvedRoot, windowsHide: true });
    if (tracked.status === 0) {
      throw new Error("Artifact cache stamp cannot overwrite a tracked repository file.");
    }
    if (existsSync(join(resolvedRoot, ".gitignore"))) {
      const ignored = spawnSync("git", ["check-ignore", "--quiet", "--", relPosix], { cwd: resolvedRoot, windowsHide: true });
      if (ignored.status !== 0) {
        throw new Error("Artifact cache stamp must be in a git-ignored output/ location.");
      }
    }
  }
  return destination;
}

function readValidCachedStamp(resolvedRoot, destination, inputsSha256) {
  const stat = lstatSync(destination, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return null;
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(destination, "utf8"));
  } catch {
    return null;
  }
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp)) return null;
  if (stamp.schema !== ARTIFACT_CACHE_SCHEMA || stamp.inputsSha256 !== inputsSha256) return null;
  if (typeof stamp.distSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(stamp.distSha256)) return null;
  const { distSha256, missing } = inspectExpectedOutputs(resolvedRoot);
  if (missing.length > 0 || distSha256 !== stamp.distSha256) return null;
  return distSha256;
}

async function writeJsonAtomically(resolvedRoot, destination, value) {
  mkdirSync(dirname(destination), { recursive: true });
  const outputRoot = realpathSync(join(resolvedRoot, "output"));
  const parentRel = toPosixPath(relative(outputRoot, realpathSync(dirname(destination))));
  if (isAbsolute(parentRel) || parentRel === ".." || parentRel.startsWith("../")) {
    throw new Error("Artifact cache stamp directory resolves outside output/.");
  }
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, destination);
        return;
      } catch (error) {
        if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || attempt >= 20) {
          throw error;
        }
        await delay(50);
      }
    }
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

async function defaultRunBuild({ root, env = process.env }) {
  const invocation = pnpmInvocation(env);
  await new Promise((resolveBuild, rejectBuild) => {
    const child = spawn(invocation.file, [...invocation.prefix, "run", "artifacts:prepare"], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: "inherit",
    });
    child.on("error", rejectBuild);
    child.on("close", (exitCode, signal) => {
      if (exitCode === 0 && !signal) resolveBuild();
      else rejectBuild(new Error(`pnpm run artifacts:prepare failed (exit ${exitCode ?? signal}).`));
    });
  });
}

/**
 * Prepare compiled Poster/Scene artifacts if missing or stale relative to `inputsSha256` and `distSha256`.
 * Writes an atomic cache stamp under `output/` after verifying all expected built outputs exist.
 */
export async function prepareArtifacts({
  root = DEFAULT_REPO_ROOT,
  force = false,
  stampPath = DEFAULT_STAMP_PATH,
  runBuild,
  env = process.env,
} = {}) {
  const startedAt = performance.now();
  const resolvedRoot = realpathSync(resolve(root));
  const destination = resolveStampDestination(resolvedRoot, stampPath);
  const { inputsSha256, fileCount } = computeArtifactInputsHash(resolvedRoot);
  const effectiveForce = Boolean(force) || isForceEnvEnabled(env);

  if (!effectiveForce) {
    const cachedDist = readValidCachedStamp(resolvedRoot, destination, inputsSha256);
    if (cachedDist) {
      return {
        status: "cached",
        durationMs: elapsedMs(startedAt),
        inputsSha256,
        distSha256: cachedDist,
        stampPath: destination,
      };
    }
  }

  const buildFn = runBuild ?? (() => defaultRunBuild({ root: resolvedRoot, env }));
  await buildFn({ root: resolvedRoot, env });

  const { distSha256, outputs, missing } = inspectExpectedOutputs(resolvedRoot);
  if (missing.length > 0) {
    throw new Error(`Artifact preparation did not produce expected output(s): ${missing.join(", ")}`);
  }

  await writeJsonAtomically(resolvedRoot, destination, {
    schema: ARTIFACT_CACHE_SCHEMA,
    createdAt: new Date().toISOString(),
    packages: [...ARTIFACT_PREPARE_PACKAGES],
    inputsSha256,
    inputFileCount: fileCount,
    distSha256,
    outputs,
  });

  return {
    status: "rebuilt",
    durationMs: elapsedMs(startedAt),
    inputsSha256,
    distSha256,
    stampPath: destination,
  };
}

function parseTimestampDuration(startedAt, completedAt) {
  if (typeof startedAt !== "string" || typeof completedAt !== "string") return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function resolveStageDurationMs(stage) {
  if (typeof stage.durationMs === "number" && Number.isFinite(stage.durationMs) && stage.durationMs >= 0) {
    return stage.durationMs;
  }
  return parseTimestampDuration(stage.startedAt, stage.completedAt) ?? 0;
}

function formatStageCommand(stage) {
  const raw = stage.command ?? stage.cmd ?? (Array.isArray(stage.args) ? stage.args : null);
  if (Array.isArray(raw)) return raw.map((part) => String(part)).join(" ").trim() || null;
  if (typeof raw === "string") return raw.trim() || null;
  return null;
}

function subcommandInvokesArtifactsPrepare(tokens) {
  if (tokens.some((token) => ARTIFACTS_PREPARE_STAGE_IDS.has(token))) {
    return true;
  }
  const hasPackageManager = tokens.some((token) => /(?:^|[\\/])?(?:pnpm|npm)(?:\.c?js)?$/iu.test(token));
  if (!hasPackageManager) return false;
  if (tokens.some((token) => token === "--filter" || token.startsWith("--filter=") || token === "-F" || token === "--recursive" || token === "-r" || token === "--dir" || token === "-C")) {
    return false;
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "corepack" || token === "run" || token.startsWith("-") || /(?:^|[\\/])?(?:pnpm|npm)(?:\.c?js)?$/iu.test(token)) {
      continue;
    }
    return ARTIFACTS_PREPARE_SCRIPTS.has(token);
  }
  return false;
}

function detectsArtifactsPrepare(stageId, commandText) {
  if (ARTIFACTS_PREPARE_STAGE_IDS.has(stageId)) return true;
  if (!commandText) return ARTIFACTS_PREPARE_SCRIPTS.has(stageId);
  return commandText
    .split(/\s*(?:&&|\|\||;)\s*/u)
    .some((segment) => subcommandInvokesArtifactsPrepare(segment.trim().split(/\s+/u).filter(Boolean)));
}

/** Summarize per-stage durations, slowest stages, and repeated `artifacts:prepare` stages from a CI receipt. */
export function summarizeCiReceiptTimings(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    throw new Error("CI receipt must be a JSON object.");
  }
  if (!SUPPORTED_RECEIPT_SCHEMAS.has(receipt.schema)) {
    throw new Error(`Unsupported CI receipt schema: ${String(receipt.schema)}.`);
  }
  if (!Array.isArray(receipt.stages)) {
    throw new Error("CI receipt stages must be an array.");
  }

  const rawStages = receipt.stages.map((stage, index) => {
    const item = stage && typeof stage === "object" ? stage : {};
    const id = typeof item.id === "string" && item.id
      ? item.id
      : typeof item.name === "string" && item.name
        ? item.name
        : `stage-${index + 1}`;
    const command = formatStageCommand(item);
    const durationMs = resolveStageDurationMs(item);
    return {
      id,
      command,
      status: typeof item.status === "string" ? item.status : null,
      durationMs,
      invokesArtifactsPrepare: detectsArtifactsPrepare(id, command),
    };
  });

  const stageDurationSumMs = rawStages.reduce((sum, stage) => sum + stage.durationMs, 0);
  let totalDurationMs;
  if (typeof receipt.totalDurationMs === "number" && Number.isFinite(receipt.totalDurationMs) && receipt.totalDurationMs >= 0) {
    totalDurationMs = receipt.totalDurationMs;
  } else if (typeof receipt.durationMs === "number" && Number.isFinite(receipt.durationMs) && receipt.durationMs >= 0) {
    totalDurationMs = receipt.durationMs;
  } else {
    totalDurationMs = parseTimestampDuration(receipt.startedAt, receipt.completedAt) ?? stageDurationSumMs;
  }

  const shareDenominator = totalDurationMs > 0 ? totalDurationMs : stageDurationSumMs;
  const stages = rawStages.map((stage) => ({
    ...stage,
    sharePercent: shareDenominator > 0 ? Math.round((stage.durationMs / shareDenominator) * 10_000) / 100 : 0,
  }));
  const slowestStages = [...stages].sort((left, right) => right.durationMs - left.durationMs);
  const artifactsPrepareStages = stages.filter((stage) => stage.invokesArtifactsPrepare);

  return {
    schema: receipt.schema,
    status: typeof receipt.status === "string" ? receipt.status : null,
    totalDurationMs,
    stageDurationSumMs,
    stageCount: stages.length,
    stages,
    slowestStages,
    artifactsPrepareStages,
    repeatedArtifactsPrepareStages: artifactsPrepareStages.length > 1 ? artifactsPrepareStages : [],
  };
}

function parseCliArguments(args) {
  const usage = "Usage: node scripts/prepare_artifacts.mjs --analyze-receipt <path> | (--check | --prepare) [--force] [--stamp <path>]";
  if (args.length === 0) throw new Error(usage);

  let mode;
  let receiptPath;
  let force = false;
  let stampPath;

  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--analyze-receipt") {
      if (mode) throw new Error(usage);
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error("Expected a receipt path after --analyze-receipt.");
      mode = "analyze";
      receiptPath = value;
    } else if (flag === "--check" || flag === "--prepare") {
      if (mode) throw new Error(usage);
      mode = "prepare";
    } else if (flag === "--force") {
      if (force) throw new Error("Repeated --force flag.");
      force = true;
    } else if (flag === "--stamp") {
      const value = args[++index];
      if (!value || value.startsWith("--") || stampPath) throw new Error("Expected one path after --stamp.");
      stampPath = value;
    } else {
      throw new Error(`Unsupported argument: ${flag}`);
    }
  }

  if (mode === "analyze") {
    if (force || stampPath) throw new Error(usage);
    return { mode, receiptPath };
  }
  if (mode === "prepare") {
    return { mode, force, ...(stampPath ? { stampPath } : {}) };
  }
  throw new Error(usage);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const parsed = parseCliArguments(process.argv.slice(2));
    if (parsed.mode === "analyze") {
      const cwdCandidate = resolve(process.cwd(), parsed.receiptPath);
      const target = existsSync(cwdCandidate) ? cwdCandidate : resolve(DEFAULT_REPO_ROOT, parsed.receiptPath);
      const summary = summarizeCiReceiptTimings(JSON.parse(readFileSync(target, "utf8")));
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      const result = await prepareArtifacts({
        root: DEFAULT_REPO_ROOT,
        force: parsed.force,
        ...(parsed.stampPath ? { stampPath: parsed.stampPath } : {}),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
