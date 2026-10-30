import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import { detectToolchain, executeStage, LOCAL_CI_STAGES, pnpmInvocation, runLocalCi, sourceSnapshot, verifyLocalCiReceipt } from "../local_ci.mjs";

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

test("runs every fixed stage and verifies a receipt from the unchanged clean commit", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain });
  assert.equal(receipt.status, "passed", receipt.error);
  assert.deepEqual(repo.calls, ["install", "version", "lint", "types", "tests", "build", "postgres", "renderer", "e2e"]);
  assert.equal(receipt.scope.rendererBudgetGate, false);
  assert.equal(receipt.scope.liveModelAndOAuthVerified, false);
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
  assert.ok(!repo.calls.includes("renderer"));
  assert.ok(!repo.calls.includes("e2e"));
  assert.throws(() => verifyLocalCiReceipt({ root: repo.root, toolchain }), /passed local CI/u);
});

test("toolchain preflight errors are persisted as failed receipts without running checks", async (t) => {
  const repo = fixture(t);
  const receipt = await runLocalCi({ ...repo, toolchain: () => { throw new Error("Wrong pnpm version"); } });
  assert.equal(receipt.status, "failed");
  assert.equal(repo.readReceipt().error, "Wrong pnpm version");
  assert.deepEqual(repo.calls, []);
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

test("direct invocation uses Corepack instead of unpinned global pnpm", () => {
  assert.deepEqual(pnpmInvocation({}, "linux"), { file: "corepack", prefix: ["pnpm"] });
  assert.deepEqual(pnpmInvocation({ ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32"), { file: "C:\\Windows\\System32\\cmd.exe", prefix: ["/d", "/s", "/c", "corepack", "pnpm"] });
});
