import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LOCAL_CI_SCHEMA = "canvas-local-ci@1";
export const LOCAL_CI_FAST_SCHEMA = "canvas-local-ci-fast@1";
export const LOCAL_CI_STAGES = Object.freeze([
  { id: "install", args: ["install", "--frozen-lockfile"] },
  { id: "version", args: ["run", "version:check"] },
  { id: "lint", args: ["run", "lint"] },
  { id: "types", args: ["run", "typecheck"] },
  { id: "tests", args: ["run", "test"] },
  { id: "build", args: ["run", "build"] },
  { id: "postgres", args: ["run", "test:postgres"] },
  { id: "renderer", args: ["run", "performance:canvas"] },
  { id: "e2e", args: ["run", "test:e2e"] },
].map((stage) => Object.freeze({ ...stage, args: Object.freeze(stage.args) })));
export const LOCAL_CI_FAST_STAGE_IDS = Object.freeze(["version", "lint", "types", "tests", "build"]);
export const LOCAL_CI_FAST_STAGES = Object.freeze(
  LOCAL_CI_STAGES.filter((stage) => LOCAL_CI_FAST_STAGE_IDS.includes(stage.id)),
);

const LOCAL_CI_STAGE_MAP = new Map(LOCAL_CI_STAGES.map((stage) => [stage.id, stage]));

export function resolveFastStages(stageIds) {
  if (stageIds === undefined) return LOCAL_CI_FAST_STAGES;
  if (!Array.isArray(stageIds) || stageIds.length === 0) {
    throw new Error("Expected at least one stage ID for fast local CI.");
  }
  const seen = new Set();
  for (const rawId of stageIds) {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id || !LOCAL_CI_STAGE_MAP.has(id)) {
      throw new Error(`Unsupported fast local CI stage: ${String(rawId)}. Valid stages: ${LOCAL_CI_STAGES.map((s) => s.id).join(", ")}.`);
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate fast local CI stage: ${id}.`);
    }
    seen.add(id);
  }
  return Object.freeze(LOCAL_CI_STAGES.filter((stage) => seen.has(stage.id)));
}

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function commandOutput(file, args, root, env = process.env, trim = true) {
  const result = spawnSync(file, args, { cwd: root, env, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`${file} ${args.join(" ")} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return trim ? result.stdout.trim() : result.stdout;
}

function git(root, args) {
  return commandOutput("git", args, root, process.env, !args.includes("-z"));
}

export function sourceSnapshot(directory) {
  const root = realpathSync(directory);
  if (realpathSync(git(root, ["rev-parse", "--show-toplevel"])) !== root) throw new Error("Local CI must run at the repository root.");
  const head = git(root, ["rev-parse", "HEAD"]);
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  // Hash actual bytes, including unstaged and untracked source. Git's diff alone
  // omits untracked files and can normalize line endings before comparison.
  const paths = [...new Set(git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean))].sort();
  const contents = createHash("sha256");
  for (const path of paths) {
    const absolute = join(root, path);
    let kind = "deleted", digest = "";
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isSymbolicLink()) { kind = "symlink"; digest = sha256(readlinkSync(absolute)); }
      else if (stat.isFile()) { kind = `file:${stat.mode & 0o111}`; digest = sha256(readFileSync(absolute)); }
      else throw new Error(`Unsupported source entry: ${path}`);
    }
    contents.update(JSON.stringify([path, kind, digest])).update("\n");
  }
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return {
    root, head, branch,
    dirty: git(root, ["status", "--porcelain=v1", "--untracked-files=all"]).length > 0,
    sourceSha256: contents.digest("hex"),
    lockSha256: sha256(readFileSync(join(root, "pnpm-lock.yaml"))),
    productVersion: manifest.version,
    packageManager: manifest.packageManager,
  };
}

function executableOnPath(name, env = process.env, platform = process.platform) {
  const pathValue = env.PATH ?? env.Path ?? env.path;
  if (typeof pathValue !== "string" || pathValue.trim() === "") return null;
  const directories = pathValue.split(platform === "win32" ? ";" : delimiter).map((entry) => entry.trim().replace(/^"|"$/gu, "")).filter(Boolean);
  const extensions = platform === "win32"
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").map((ext) => ext.trim().toLowerCase()).filter(Boolean)
    : [""];
  const hasExtension = platform === "win32" && /\.[a-z0-9]+$/iu.test(name);
  for (const dir of directories) {
    const candidates = hasExtension ? [join(dir, name)] : extensions.map((ext) => join(dir, `${name}${ext}`));
    for (const candidate of candidates) {
      try {
        if (existsSync(candidate) && lstatSync(candidate).isFile()) return candidate;
      } catch {
        // Ignore inaccessible PATH entries.
      }
    }
  }
  return null;
}

export function pnpmInvocation(env = process.env, platform = process.platform) {
  const entry = env.npm_execpath;
  if (entry && /(?:^|[\\/])pnpm(?:\.c?js)?$/iu.test(entry) && existsSync(entry)) {
    return { file: process.execPath, prefix: [entry] };
  }
  // Prefer Corepack so packageManager is honored when Corepack is installed.
  // When PATH is explicitly present without corepack (e.g. standalone pnpm
  // installs on Windows/CI), fall back to pnpm on PATH; detectToolchain still
  // strictly verifies the exact pinned pnpm version.
  const hasPath = typeof (env.PATH ?? env.Path ?? env.path) === "string" && (env.PATH ?? env.Path ?? env.path).trim() !== "";
  const useDirectPnpm = hasPath && !executableOnPath("corepack", env, platform) && Boolean(executableOnPath("pnpm", env, platform));
  if (useDirectPnpm) {
    return platform === "win32"
      ? { file: env.ComSpec || "cmd.exe", prefix: ["/d", "/s", "/c", "pnpm"] }
      : { file: "pnpm", prefix: [] };
  }
  return platform === "win32"
    ? { file: env.ComSpec || "cmd.exe", prefix: ["/d", "/s", "/c", "corepack", "pnpm"] }
    : { file: "corepack", prefix: ["pnpm"] };
}

export function detectPythonVersion(root, env = process.env, platform = process.platform, run = spawnSync) {
  const candidates = [];
  const explicit = env.CANVAS_PYTHON?.trim() || env.PYTHON?.trim();
  if (explicit) candidates.push({ file: explicit, args: ["--version"] });
  if (platform === "win32") {
    candidates.push(
      { file: "python3", args: ["--version"] },
      { file: "py", args: ["-3", "--version"] },
      { file: "python", args: ["--version"] },
    );
    if (run === spawnSync) {
      const pathValue = env.PATH ?? env.Path ?? "";
      for (const rawDir of pathValue.split(";")) {
        const dir = rawDir.trim().replace(/^"|"$/gu, "");
        if (/[\\/]Azure[\\/]CLI2[\\/]wbin$/iu.test(dir)) {
          const azurePython = resolve(dir, "..", "python.exe");
          if (existsSync(azurePython)) candidates.push({ file: azurePython, args: ["--version"] });
        }
      }
      for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean)) {
        const azurePython = join(base, "Microsoft SDKs", "Azure", "CLI2", "python.exe");
        if (existsSync(azurePython) && !candidates.some((entry) => entry.file === azurePython)) {
          candidates.push({ file: azurePython, args: ["--version"] });
        }
      }
    }
  } else {
    candidates.push(
      { file: "python3", args: ["--version"] },
      { file: "python", args: ["--version"] },
    );
  }
  for (const candidate of candidates) {
    const result = run(candidate.file, candidate.args, {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    if (result.error) continue;
    // Skip Windows App Execution Alias stubs (exit 9009) and non-zero exits.
    if (result.status !== 0) continue;
    const versionText = (result.stdout || result.stderr || "").trim();
    const match = /^Python ([0-9]+)\.([0-9]+)\./u.exec(versionText);
    if (!match) continue;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (major > 3 || (major === 3 && minor >= 11)) {
      return versionText;
    }
  }
  throw new Error("Local CI requires Python 3.11 or newer (tried python3, py -3, and python).");
}

export function detectToolchain(root, env = process.env) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const expected = /^pnpm@([0-9]+\.[0-9]+\.[0-9]+)(?:\+.*)?$/u.exec(manifest.packageManager ?? "")?.[1];
  if (!expected) throw new Error("packageManager must pin an exact pnpm version.");
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Local CI requires Node.js 24 or newer.");
  const invocation = pnpmInvocation(env);
  const pnpm = commandOutput(invocation.file, [...invocation.prefix, "--version"], root, env);
  if (pnpm !== expected) throw new Error(`Local CI requires pnpm ${expected}; received ${pnpm}. Run through corepack pnpm ci:local.`);
  const nestedPnpm = commandOutput(invocation.file, [...invocation.prefix, "exec", "pnpm", "--version"], root, env);
  if (nestedPnpm !== expected) throw new Error(`Root scripts resolve pnpm ${nestedPnpm} instead of ${expected}. Put local Corepack shims first on PATH before running local CI.`);
  const python = detectPythonVersion(root, env);
  for (const { id, args } of LOCAL_CI_STAGES) {
    if (id !== "install" && typeof manifest.scripts?.[args[1]] !== "string") throw new Error(`Missing required root script: ${args[1]}`);
  }
  return { node: process.version, pnpm, nestedPnpm, python, platform: process.platform, arch: process.arch };
}

function sourceMatches(before, after) {
  return ["root", "head", "branch", "dirty", "sourceSha256", "lockSha256", "productVersion", "packageManager"].every((key) => before[key] === after[key]);
}

function receiptDestination(root, output) {
  const destination = resolve(root, output);
  const path = relative(root, destination);
  if (path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`))) {
    const ignored = spawnSync("git", ["check-ignore", "--quiet", "--", path], { cwd: root, windowsHide: true });
    if (ignored.status !== 0) throw new Error("The receipt must be outside the repository or in an ignored output directory.");
  }
  return destination;
}

async function writeReceipt(path, receipt, report) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(receipt, null, 2)}\n`);
  // Windows can reject replacement while a monitoring reader briefly holds the
  // old receipt. Retry only the atomic rename; never rerun a stage, truncate the
  // previous receipt or discard the unsaved evidence on persistent failure.
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temporary, path); return; }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || attempt >= 20) throw error;
      if (attempt === 0) report(`[local-ci] Receipt replacement is busy on Windows (${error.code}); retrying the atomic write.\n`);
      await delay(50);
    }
  }
}

export async function executeStage({ root, stage, logPath, env = process.env }) {
  const invocation = pnpmInvocation(env);
  const log = createWriteStream(logPath, { flags: "wx" });
  return await new Promise((resolveResult) => {
    let launchError, logError;
    const child = spawn(invocation.file, [...invocation.prefix, ...stage.args], {
      cwd: root, windowsHide: true,
      env: { ...env, CI: "true", A26_PERFORMANCE_AUTHORITY: "hosted-report" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    log.on("error", (error) => { logError = error; child.kill(); });
    child.stdout.on("data", (chunk) => { log.write(chunk); process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { log.write(chunk); process.stderr.write(chunk); });
    child.on("error", (error) => { launchError = error; });
    child.on("close", (exitCode, signal) => {
      log.end(() => resolveResult({
        exitCode: launchError || logError ? null : exitCode,
        signal,
        ...(launchError || logError ? { error: (launchError || logError).message } : {}),
      }));
    });
  });
}

async function executeLocalCiPipeline({
  root,
  output,
  schema,
  stages,
  extraFields = {},
  logPrefix = "[local-ci]",
  env = process.env,
  runStage = executeStage,
  toolchain = detectToolchain,
  report = (message) => process.stdout.write(message),
}) {
  root = realpathSync(root);
  const destination = receiptDestination(root, output);
  const startedAt = new Date().toISOString();
  const runId = randomUUID();
  const logs = join(dirname(destination), "runs", runId);
  mkdirSync(logs, { recursive: true });
  const receipt = {
    schema, runId, status: "running", startedAt,
    ...extraFields,
    source: sourceSnapshot(root),
    scope: {
      rendererAuthority: "hosted-report",
      rendererBudgetGate: false,
      browserProviders: "controlled-fixtures",
      liveModelAndOAuthVerified: false,
    },
    stages: [],
  };
  await writeReceipt(destination, receipt, report);
  try {
    receipt.toolchain = toolchain(root, env);
    for (const [index, stage] of stages.entries()) {
      const result = { id: stage.id, command: ["pnpm", ...stage.args], startedAt: new Date().toISOString(), status: "running", logPath: join(logs, `${String(index + 1).padStart(2, "0")}-${stage.id}.log`) };
      receipt.stages.push(result);
      await writeReceipt(destination, receipt, report);
      report(`\n${logPrefix} ${stage.id}: ${result.command.join(" ")}\n`);
      const outcome = await runStage({ root, stage, logPath: result.logPath, env });
      const completedAt = new Date().toISOString();
      Object.assign(result, outcome, {
        completedAt,
        durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(result.startedAt)),
        status: outcome.exitCode === 0 && !outcome.signal && !outcome.error ? "passed" : "failed",
      });
      if (existsSync(result.logPath)) result.logSha256 = sha256(readFileSync(result.logPath));
      await writeReceipt(destination, receipt, report);
      if (result.status !== "passed") throw new Error(`Required stage ${stage.id} failed; see ${result.logPath}.`);
      if (!result.logSha256) throw new Error(`Required stage ${stage.id} did not produce its log.`);
    }
    receipt.finalSource = sourceSnapshot(root);
    if (!sourceMatches(receipt.source, receipt.finalSource)) throw new Error("Source changed during local CI. Commit the intended source and run the complete pipeline again.");
    receipt.status = "passed";
  } catch (error) {
    receipt.status = "failed";
    receipt.error = error instanceof Error ? error.message : String(error);
  }
  receipt.completedAt = new Date().toISOString();
  receipt.totalDurationMs = Math.max(0, Date.parse(receipt.completedAt) - Date.parse(receipt.startedAt));
  await writeReceipt(destination, receipt, report);
  return receipt;
}

export async function runLocalCi({ root, output = "output/local-ci/receipt.json", env = process.env, runStage = executeStage, toolchain = detectToolchain, report = (message) => process.stdout.write(message) }) {
  return await executeLocalCiPipeline({
    root,
    output,
    schema: LOCAL_CI_SCHEMA,
    stages: LOCAL_CI_STAGES,
    logPrefix: "[local-ci]",
    env,
    runStage,
    toolchain,
    report,
  });
}

export async function runFastLocalCi({ root, stages, output = "output/local-ci/fast-receipt.json", env = process.env, runStage = executeStage, toolchain = detectToolchain, report = (message) => process.stdout.write(message) }) {
  const selectedStages = resolveFastStages(stages);
  return await executeLocalCiPipeline({
    root,
    output,
    schema: LOCAL_CI_FAST_SCHEMA,
    stages: selectedStages,
    extraFields: {
      mode: "fast",
      releaseGateEligible: false,
      selectedStages: selectedStages.map((stage) => stage.id),
    },
    logPrefix: "[local-ci:fast]",
    env,
    runStage,
    toolchain,
    report,
  });
}

export function verifyLocalCiReceipt({ root, receiptPath = "output/local-ci/receipt.json", requireClean = false, env = process.env, toolchain = detectToolchain }) {
  const receipt = JSON.parse(readFileSync(resolve(root, receiptPath), "utf8"));
  if (receipt.schema !== LOCAL_CI_SCHEMA || receipt.status !== "passed") throw new Error("A passed local CI receipt is required.");
  if (!receipt.source || !receipt.finalSource || !sourceMatches(receipt.source, receipt.finalSource)) throw new Error("The receipt does not bind one unchanged source snapshot.");
  if (!Array.isArray(receipt.stages) || receipt.stages.length !== LOCAL_CI_STAGES.length) throw new Error("The receipt must contain every required local CI stage.");
  for (const [index, expected] of LOCAL_CI_STAGES.entries()) {
    const actual = receipt.stages[index];
    if (actual.id !== expected.id || !same(actual.command, ["pnpm", ...expected.args]) || actual.status !== "passed" || actual.exitCode !== 0 || actual.signal || actual.error) throw new Error(`Required stage ${expected.id} did not pass with the expected command.`);
    if (!actual.startedAt || !actual.completedAt || !actual.logSha256 || sha256(readFileSync(actual.logPath)) !== actual.logSha256) throw new Error(`Required stage ${expected.id} has missing or changed execution evidence.`);
  }
  const source = sourceSnapshot(root);
  if (!sourceMatches(receipt.source, source)) throw new Error("Local CI receipt is stale: HEAD, working tree, version or lockfile changed.");
  if (requireClean && (source.dirty || receipt.source.dirty)) throw new Error("Publishing requires a clean working tree and a receipt produced from that clean commit.");
  if (!same(receipt.toolchain, toolchain(root, env))) throw new Error("The local toolchain changed after verification.");
  return receipt;
}

export function parseArguments(args) {
  const [command, ...options] = args;
  if (!["run", "fast", "verify"].includes(command)) {
    throw new Error("Usage: node scripts/local_ci.mjs run [--output path] | fast [--stages id1,id2,...] [--output path] | verify [--receipt path] [--require-clean]");
  }
  const parsed = { command };
  for (let index = 0; index < options.length; index++) {
    const flag = options[index];
    if (flag === "--require-clean" && command === "verify" && !parsed.requireClean) parsed.requireClean = true;
    else if ((flag === "--output" && (command === "run" || command === "fast")) || (flag === "--receipt" && command === "verify")) {
      const key = command === "verify" ? "receiptPath" : "output";
      const value = options[++index];
      if (!value || value.startsWith("--") || parsed[key]) throw new Error(`Expected one path after ${flag}.`);
      parsed[key] = value;
    } else if (flag === "--stages" && command === "fast") {
      const value = options[++index];
      if (!value || value.startsWith("--") || parsed.stages) throw new Error("Expected a comma-separated stage list after --stages.");
      parsed.stages = value.split(",");
    } else throw new Error(`Unsupported argument: ${flag}`);
  }
  if (command === "fast" && parsed.stages) {
    resolveFastStages(parsed.stages);
  }
  return parsed;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { command, ...options } = parseArguments(process.argv.slice(2));
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const receipt = command === "run"
      ? await runLocalCi({ root, ...options })
      : command === "fast"
        ? await runFastLocalCi({ root, ...options })
        : verifyLocalCiReceipt({ root, ...options });
    const label = command === "fast" ? "Local CI (fast)" : "Local CI";
    process.stdout.write(`${label} ${receipt.status}: ${receipt.source.head} (${receipt.source.productVersion}).\n`);
    if (receipt.status !== "passed") { process.stderr.write(`${receipt.error}\n`); process.exitCode = 1; }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
