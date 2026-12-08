import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import {
  detectPythonVersion,
  detectToolchain,
  executeStage,
  LOCAL_CI_FAST_SCHEMA,
  LOCAL_CI_FAST_STAGES,
  LOCAL_CI_STAGES,
  parseArguments,
  pnpmInvocation,
  resolveFastStages,
  runFastLocalCi,
  runLocalCi,
  sourceSnapshot,
  verifyLocalCiReceipt,
} from "../local_ci.mjs";

const toolchain = () => ({ node: process.version, pnpm: "10.33.0", nestedPnpm: "10.33.0", python: "Python 3.12.0", platform: process.platform, arch: process.arch });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "canvas-local-ci-test-"));
  t.after(() => {
    const target = relative(tmpdir(), root);
    assert.ok(!isAbsolute(target) && target.startsWith("canvas-local-ci-test-") && !target.includes(".."));
    rmSync(root, { recursive: true, force: true });
  });
  function git(...args) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git("init", "--initial-branch=main");
  git("config", "user.name", "Local CI fixture");
  git("config", "user.email", "local-ci@example.invalid");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.1.3", packageManager: "pnpm@10.33.0", scripts: Object.fromEntries(LOCAL_CI_STAGES.filter(({ id }) => id !== "install").map(({ args }) => [args[1], "node fixture.mjs"])) }));
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(root, ".gitignore"), "/output/\n");
  writeFileSync(join(root, "source.txt"), "original\n");
  git("add", ".");
  git("commit", "-m", "test fixture");
  const calls = [];
  const runStage = async ({ stage, logPath }) => {
    calls.push(stage.id);
    // Unit-test fixture executor only; the CLI always invokes the real pnpm
    // process. These tests exercise receipt handling, not application checks.
    writeFileSync(logPath, `fixture execution for ${stage.id}\n`);
    return { exitCode: 0, signal: null };
  };
  return { root, git, calls, runStage, report() {}, readReceipt: () => JSON.parse(readFileSync(join(root, "output/local-ci/receipt.json"), "utf8")) };
}

// Node's Windows replacement fails with EPERM while the destination is open,
// including read handles with delete sharing. Use a real handle, not a mock.
function holdReceipt(path, releaseAfterMs = 100) {
  let descriptor = openSync(path, "r");
  let timer;
  const release = () => {
    clearTimeout(timer);
    if (descriptor !== undefined) { closeSync(descriptor); descriptor = undefined; }
  };
  if (releaseAfterMs !== null) timer = setTimeout(release, releaseAfterMs);
  return release;
}

const windowsReceiptTest = { skip: process.platform !== "win32", timeout: 15_000 };

test("Windows receipt replacement waits for a temporary reader before starting all stages", windowsReceiptTest, async (t) => {
  const repo = fixture(t);
  const path = join(repo.root, "output/local-ci/receipt.json");
  mkdirSync(join(repo.root, "output/local-ci"), { recursive: true });
  writeFileSync(path, JSON.stringify({ runId: "previous-run", status: "passed" }));
  const release = holdReceipt(path);
  const messages = [];
  try {
    const pending = runLocalCi({ ...repo, toolchain, report: (message) => messages.push(message) });
    assert.equal(repo.readReceipt().runId, "previous-run", "Readers keep the previous complete JSON until atomic replacement");
    assert.deepEqual(repo.calls, [], "No stage may run before its initial receipt is saved");
    const receipt = await pending;
    assert.equal(receipt.status, "passed", receipt.error);
    assert.deepEqual(repo.calls, LOCAL_CI_STAGES.map(({ id }) => id));
    assert.equal(verifyLocalCiReceipt({ root: repo.root, requireClean: true, toolchain }).runId, receipt.runId);
    assert.equal(existsSync(`${path}.${process.pid}.tmp`), false);
    assert.equal(messages.filter((message) => message.includes("retrying the atomic write")).length, 1);
  } finally { release(); }
});

test("Windows receipt replacement preserves a failed stage after a temporary reader closes", windowsReceiptTest, async (t) => {
  const repo = fixture(t);
  let release;
  try {
    const receipt = await runLocalCi({ ...repo, toolchain, runStage: async (input) => {
      const result = await repo.runStage(input);
      if (input.stage.id !== "postgres") return result;
      release = holdReceipt(join(repo.root, "output/local-ci/receipt.json"));
      return { ...result, exitCode: 7 };
    } });
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.stages.at(-1).id, "postgres");
    assert.equal(receipt.stages.at(-1).exitCode, 7);
    assert.equal(repo.readReceipt().status, "failed");
    assert.ok(!repo.calls.includes("renderer"));
    assert.ok(!repo.calls.includes("e2e"));
    assert.throws(() => verifyLocalCiReceipt({ root: repo.root, toolchain }), /passed local CI/u);
  } finally { release?.(); }
});

test("Windows receipt replacement waits for the final stage result before reporting completion", windowsReceiptTest, async (t) => {
  const repo = fixture(t);
  let release;
  try {
    const receipt = await runLocalCi({ ...repo, toolchain, runStage: async (input) => {
      const result = await repo.runStage(input);
      if (input.stage.id === "e2e") release = holdReceipt(join(repo.root, "output/local-ci/receipt.json"));
      return result;
    } });
    assert.equal(receipt.status, "passed", receipt.error);
    assert.equal(repo.readReceipt().status, "passed");
    assert.equal(verifyLocalCiReceipt({ root: repo.root, requireClean: true, toolchain }).runId, receipt.runId);
  } finally { release?.(); }
});

test("Windows receipt replacement rejects persistent locking and retains the unsaved evidence", windowsReceiptTest, async (t) => {
  const repo = fixture(t);
  const path = join(repo.root, "output/local-ci/receipt.json");
  mkdirSync(join(repo.root, "output/local-ci"), { recursive: true });
  const previous = JSON.stringify({ runId: "previous-run", status: "passed" });
  writeFileSync(path, previous);
  const release = holdReceipt(path, null);
  try {
    await assert.rejects(runLocalCi({ ...repo, toolchain }), { code: "EPERM" });
    assert.deepEqual(repo.calls, []);
    assert.equal(readFileSync(path, "utf8"), previous);
    const unsaved = JSON.parse(readFileSync(`${path}.${process.pid}.tmp`, "utf8"));
    assert.equal(unsaved.status, "running");
    assert.notEqual(unsaved.runId, "previous-run");
    assert.equal(unsaved.source.head, repo.git("rev-parse", "HEAD"));
    assert.deepEqual(unsaved.stages, []);
    assert.throws(() => verifyLocalCiReceipt({ root: repo.root, toolchain }), /passed local CI/u);
  } finally { release(); }
});

function assertNonNegativeInteger(value, label) {
  assert.ok(Number.isFinite(value) && Number.isInteger(value) && value >= 0, `${label} must be a non-negative finite integer, received ${value}`);
}

test("runs every fixed stage and verifies a receipt from the unchanged clean commit", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain });
  assert.equal(receipt.status, "passed", receipt.error);
  assert.deepEqual(repo.calls, ["install", "version", "lint", "types", "tests", "build", "postgres", "renderer", "e2e"]);
  assert.equal(receipt.scope.rendererBudgetGate, false);
  assert.equal(receipt.scope.liveModelAndOAuthVerified, false);
  assertNonNegativeInteger(receipt.totalDurationMs, "receipt.totalDurationMs");
  assert.equal(receipt.totalDurationMs, Math.max(0, Date.parse(receipt.completedAt) - Date.parse(receipt.startedAt)));
  for (const stage of receipt.stages) {
    assertNonNegativeInteger(stage.durationMs, `stage ${stage.id}.durationMs`);
    assert.equal(stage.durationMs, Math.max(0, Date.parse(stage.completedAt) - Date.parse(stage.startedAt)));
  }
  assert.equal(verifyLocalCiReceipt({ root: repo.root, requireClean: true, toolchain }).runId, receipt.runId);
});

test("a failed database check stops the pipeline and cannot produce release approval", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain, runStage: async (input) => {
    const result = await repo.runStage(input);
    return input.stage.id === "postgres" ? { ...result, exitCode: 1 } : result;
  } });
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.stages.at(-1).id, "postgres");
  assertNonNegativeInteger(receipt.totalDurationMs, "failed receipt.totalDurationMs");
  for (const stage of receipt.stages) {
    assertNonNegativeInteger(stage.durationMs, `stage ${stage.id}.durationMs`);
    assert.equal(stage.durationMs, Math.max(0, Date.parse(stage.completedAt) - Date.parse(stage.startedAt)));
  }
  assert.ok(!repo.calls.includes("renderer"));
  assert.ok(!repo.calls.includes("e2e"));
  assert.throws(() => verifyLocalCiReceipt({ root: repo.root, toolchain }), /passed local CI/u);
});

test("toolchain preflight errors are persisted as failed receipts without running checks", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain: () => { throw new Error("Wrong pnpm version"); } });
  assert.equal(receipt.status, "failed");
  assertNonNegativeInteger(receipt.totalDurationMs, "preflight failed receipt.totalDurationMs");
  assert.equal(repo.readReceipt().error, "Wrong pnpm version");
  assert.deepEqual(repo.calls, []);
});

test("receipt verification remains backwards-compatible with legacy receipts omitting duration fields", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain });
  delete receipt.totalDurationMs;
  for (const stage of receipt.stages) delete stage.durationMs;
  writeFileSync(join(repo.root, "output/local-ci/receipt.json"), JSON.stringify(receipt, null, 2));
  assert.equal(verifyLocalCiReceipt({ root: repo.root, requireClean: true, toolchain }).runId, receipt.runId);
});

test("preflight rejects a different nested pnpm even when the top-level pin is correct", (t) => {
  const repo = fixture(t);
  const entry = join(repo.root, "pnpm.cjs");
  writeFileSync(entry, "process.stdout.write(process.argv.includes('exec') ? '11.25.0\\n' : '10.33.0\\n');\n");
  assert.throws(() => detectToolchain(repo.root, { ...process.env, npm_execpath: entry }), /Root scripts resolve pnpm 11.25.0 instead of 10.33.0/u);
});

test("the subprocess executor preserves a real nonzero exit and its output", async (t) => {
  const repo = fixture(t);
  const entry = join(repo.root, "pnpm.cjs");
  writeFileSync(entry, "process.stderr.write('intentional fixture failure\\n'); process.exitCode = 7;\n");
  const logPath = join(repo.root, "executor.log");
  const result = await executeStage({ root: repo.root, stage: LOCAL_CI_STAGES[6], logPath, env: { ...process.env, npm_execpath: entry } });
  assert.equal(result.exitCode, 7);
  assert.match(readFileSync(logPath, "utf8"), /intentional fixture failure/u);
});

test("a zero exit without execution evidence cannot produce a passed receipt", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain, runStage: async () => ({ exitCode: 0, signal: null }) });
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error, /did not produce its log/u);
});

test("source changes during verification invalidate otherwise successful checks", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain, runStage: async (input) => {
    const result = await repo.runStage(input);
    if (input.stage.id === "e2e") writeFileSync(join(repo.root, "source.txt"), "changed during verification\n");
    return result;
  } });
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error, /Source changed/u);
});

for (const mutation of ["tracked", "untracked", "lockfile", "head", "log", "toolchain", "missing-stage", "wrong-command"]) {
  test(`receipt verification rejects ${mutation} drift`, async (t) => {
    const repo = fixture(t);
    const receipt = await runLocalCi({ ...repo, toolchain });
    assert.equal(receipt.status, "passed", receipt.error);
    if (mutation === "tracked") writeFileSync(join(repo.root, "source.txt"), "different\n");
    if (mutation === "untracked") writeFileSync(join(repo.root, "new-source.txt"), "new\n");
    if (mutation === "lockfile") writeFileSync(join(repo.root, "pnpm-lock.yaml"), "different lock\n");
    if (mutation === "head") repo.git("commit", "--allow-empty", "-m", "new head");
    if (mutation === "log") writeFileSync(receipt.stages[0].logPath, "changed log");
    if (mutation === "missing-stage" || mutation === "wrong-command") {
      if (mutation === "missing-stage") receipt.stages.pop();
      else receipt.stages[6].command = ["pnpm", "run", "test"];
      writeFileSync(join(repo.root, "output/local-ci/receipt.json"), JSON.stringify(receipt));
    }
    assert.throws(() => verifyLocalCiReceipt({ root: repo.root, toolchain: mutation === "toolchain" ? () => ({ ...toolchain(), pnpm: "11.0.0" }) : toolchain }));
  });
}

test("dirty development verification remains usable locally but is rejected for publishing", async (t) => {
  const repo = fixture(t);
  writeFileSync(join(repo.root, "source.txt"), "uncommitted source\n");
  const receipt = await runLocalCi({ ...repo, toolchain });
  assert.equal(receipt.status, "passed", receipt.error);
  assert.equal(receipt.source.dirty, true);
  assert.equal(verifyLocalCiReceipt({ root: repo.root, toolchain }).status, "passed");
  assert.throws(() => verifyLocalCiReceipt({ root: repo.root, requireClean: true, toolchain }), /clean working tree/u);
});

test("tracked bytes and new nonignored files are hashed while generated output is excluded", (t) => {
  const repo = fixture(t);
  const original = sourceSnapshot(repo.root);
  mkdirSync(join(repo.root, "output"));
  writeFileSync(join(repo.root, "output/generated.log"), "generated\n");
  assert.equal(sourceSnapshot(repo.root).sourceSha256, original.sourceSha256);
  writeFileSync(join(repo.root, "source.txt"), "original\r\n");
  assert.notEqual(sourceSnapshot(repo.root).sourceSha256, original.sourceSha256);
  writeFileSync(join(repo.root, "source.txt"), "original\n");
  writeFileSync(join(repo.root, "extra.txt"), "new\n");
  assert.notEqual(sourceSnapshot(repo.root).sourceSha256, original.sourceSha256);
});

test("receipt destination cannot overwrite tracked or nonignored source", async (t) => {
  const repo = fixture(t);
  await assert.rejects(runLocalCi({ ...repo, toolchain, output: "source.txt" }), /ignored output/u);
  assert.equal(readFileSync(join(repo.root, "source.txt"), "utf8"), "original\n");
  await assert.rejects(runLocalCi({ ...repo, toolchain, output: "new-receipt.json" }), /ignored output/u);
});

test("direct invocation uses Corepack when available and falls back to pnpm on PATH when Corepack is absent", (t) => {
  assert.deepEqual(pnpmInvocation({}, "linux"), { file: "corepack", prefix: ["pnpm"] });
  assert.deepEqual(pnpmInvocation({ ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32"), { file: "C:\\Windows\\System32\\cmd.exe", prefix: ["/d", "/s", "/c", "corepack", "pnpm"] });

  const binDir = mkdtempSync(join(tmpdir(), "canvas-pnpm-fallback-test-"));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  writeFileSync(join(binDir, "pnpm"), "#!/bin/sh\n");
  writeFileSync(join(binDir, "pnpm.cmd"), "@echo off\r\n");

  assert.deepEqual(pnpmInvocation({ PATH: binDir }, "linux"), { file: "pnpm", prefix: [] });
  assert.deepEqual(
    pnpmInvocation({ PATH: binDir, ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32"),
    { file: "C:\\Windows\\System32\\cmd.exe", prefix: ["/d", "/s", "/c", "pnpm"] },
  );

  // If corepack is also present on PATH, prefer Corepack.
  writeFileSync(join(binDir, "corepack"), "#!/bin/sh\n");
  writeFileSync(join(binDir, "corepack.cmd"), "@echo off\r\n");
  assert.deepEqual(pnpmInvocation({ PATH: binDir }, "linux"), { file: "corepack", prefix: ["pnpm"] });
  assert.deepEqual(
    pnpmInvocation({ PATH: binDir, ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32"),
    { file: "C:\\Windows\\System32\\cmd.exe", prefix: ["/d", "/s", "/c", "corepack", "pnpm"] },
  );
});

test("detectPythonVersion probes python3, py -3, and python while skipping Windows Store stubs", () => {
  const probed = [];
  const winVersion = detectPythonVersion(".", {}, "win32", (file, args) => {
    probed.push([file, ...args]);
    if (file === "python3") return { status: 9009, stdout: "", stderr: "Python was not found" };
    if (file === "py") return { status: 0, stdout: "Python 3.12.4\r\n", stderr: "" };
    return { status: 9009, stdout: "", stderr: "" };
  });
  assert.equal(winVersion, "Python 3.12.4");
  assert.deepEqual(probed, [["python3", "--version"], ["py", "-3", "--version"]]);

  const linuxProbed = [];
  const linuxVersion = detectPythonVersion(".", {}, "linux", (file, args) => {
    linuxProbed.push([file, ...args]);
    if (file === "python3") return { status: 0, stdout: "Python 3.11.9\n", stderr: "" };
    return { status: 127, stdout: "", stderr: "" };
  });
  assert.equal(linuxVersion, "Python 3.11.9");
  assert.deepEqual(linuxProbed, [["python3", "--version"]]);

  assert.throws(
    () => detectPythonVersion(".", {}, "win32", () => ({ status: 0, stdout: "Python 3.10.12\n", stderr: "" })),
    /Python 3\.11 or newer/u,
  );
  assert.throws(
    () => detectPythonVersion(".", {}, "win32", () => ({ status: 9009, stdout: "", stderr: "" })),
    /Python 3\.11 or newer/u,
  );
});

test("fast local CI runs default fast stages into a separate receipt and cannot pass release verification", async (t) => {
  const repo = fixture(t);
  // Seed a full receipt first to prove fast mode never overwrites it.
  const fullReceipt = await runLocalCi({ ...repo, toolchain });
  assert.equal(fullReceipt.status, "passed", fullReceipt.error);
  repo.calls.length = 0;

  writeFileSync(join(repo.root, "source.txt"), "dirty dev edit\n");
  const fastReceipt = await runFastLocalCi({ ...repo, toolchain });
  assert.equal(fastReceipt.status, "passed", fastReceipt.error);
  assert.equal(fastReceipt.schema, LOCAL_CI_FAST_SCHEMA);
  assert.equal(fastReceipt.mode, "fast");
  assert.equal(fastReceipt.releaseGateEligible, false);
  assert.deepEqual(fastReceipt.selectedStages, LOCAL_CI_FAST_STAGES.map(({ id }) => id));
  assert.deepEqual(repo.calls, ["version", "lint", "types", "tests", "build"]);
  assertNonNegativeInteger(fastReceipt.totalDurationMs, "fastReceipt.totalDurationMs");

  // Full receipt file must remain untouched.
  assert.equal(repo.readReceipt().runId, fullReceipt.runId);
  // Fast receipt must be written to output/local-ci/fast-receipt.json.
  const persistedFast = JSON.parse(readFileSync(join(repo.root, "output/local-ci/fast-receipt.json"), "utf8"));
  assert.equal(persistedFast.runId, fastReceipt.runId);
  // Release gate verifier must reject a fast receipt even when passed explicitly.
  assert.throws(
    () => verifyLocalCiReceipt({ root: repo.root, receiptPath: "output/local-ci/fast-receipt.json", toolchain }),
    /passed local CI receipt/u,
  );
});

test("fast local CI supports targeted --stages in canonical order and rejects invalid stage selections", async (t) => {
  const repo = fixture(t);
  const receipt = await runFastLocalCi({ ...repo, stages: ["tests", "lint"], toolchain });
  assert.equal(receipt.status, "passed", receipt.error);
  assert.deepEqual(repo.calls, ["lint", "tests"]);
  assert.deepEqual(receipt.selectedStages, ["lint", "tests"]);

  assert.deepEqual(parseArguments(["fast"]), { command: "fast" });
  assert.deepEqual(parseArguments(["fast", "--stages", "lint,types", "--output", "output/local-ci/custom.json"]), {
    command: "fast",
    stages: ["lint", "types"],
    output: "output/local-ci/custom.json",
  });

  assert.throws(() => resolveFastStages([]), /at least one stage/u);
  assert.throws(() => resolveFastStages(["unknown-stage"]), /Unsupported fast local CI stage/u);
  assert.throws(() => resolveFastStages(["lint", "lint"]), /Duplicate fast local CI stage/u);
  assert.throws(() => parseArguments(["run", "--stages", "lint"]), /Unsupported argument/u);
  assert.throws(() => parseArguments(["fast", "--require-clean"]), /Unsupported argument/u);
});

test("fast local CI fails if source changes mid-run", async (t) => {
  const repo = fixture(t);
  const receipt = await runFastLocalCi({
    ...repo,
    stages: ["lint", "types"],
    toolchain,
    runStage: async (input) => {
      const result = await repo.runStage(input);
      if (input.stage.id === "types") writeFileSync(join(repo.root, "source.txt"), "mutated mid-fast-run\n");
      return result;
    },
  });
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error, /Source changed/u);
});
