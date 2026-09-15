/* global process, URL */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkPreparedCanvasRelease, prepareCanvasRelease } from "../prepare_canvas_release.mjs";

const MANIFESTS = ["package.json", "apps/product/package.json", "apps/desktop/package.json"];
const CLI = fileURLToPath(new URL("../prepare_canvas_release.mjs", import.meta.url));
const BOT = { ...process.env, GIT_AUTHOR_NAME: "github-actions[bot]", GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: "github-actions[bot]", GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com" };

function git(cwd, args, options = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "canvas-release-test-"));
  t.after(() => {
    const target = resolve(directory), path = relative(resolve(tmpdir()), target);
    assert.ok(!isAbsolute(path) && path.startsWith("canvas-release-test-") && !path.includes(".."));
    rmSync(target, { recursive: true, force: true });
  });
  const cwd = join(directory, "work"), origin = join(directory, "origin.git");
  mkdirSync(cwd);
  git(directory, ["init", "--bare", "--initial-branch=main", origin]);
  git(cwd, ["init", "--initial-branch=main"]);
  git(cwd, ["config", "user.name", "Release tests"]);
  git(cwd, ["config", "user.email", "release-tests@example.invalid"]);
  git(cwd, ["config", "core.autocrlf", "false"]);
  git(cwd, ["config", "commit.gpgsign", "false"]);
  for (const [index, path] of MANIFESTS.entries()) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), index === 0
      ? '{\n  "name": "canvas",\n  "custom": { "version": "keep" },\n  "version": "1.1.0"\n}\n'
      : `{ "name": "manifest-${index}", "version" : "1.1.0" }\n`);
  }
  mkdirSync(join(cwd, "scripts"));
  copyFileSync(new URL("../canvas_version.mjs", import.meta.url), join(cwd, "scripts/canvas_version.mjs"));
  writeFileSync(join(cwd, "README.md"), "Initial project\n");
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "-m", "Baseline"]);
  const baseSha = git(cwd, ["rev-parse", "HEAD"]);
  git(cwd, ["remote", "add", "origin", origin]);
  git(cwd, ["push", "origin", "HEAD:refs/heads/main"]);
  writeFileSync(join(cwd, "README.md"), "Initial project\nNew feature\n");
  git(cwd, ["commit", "-am", "Feature"]);
  let sourceSha = git(cwd, ["rev-parse", "HEAD"]);
  git(cwd, ["push", "origin", "HEAD:refs/heads/main"]);
  const eventPath = join(directory, "event.json");
  const environment = (after = sourceSha, before = baseSha) => {
    writeFileSync(eventPath, JSON.stringify({ ref: "refs/heads/main", before, after, repository: { full_name: "fixture/canvas" } }));
    return { ...process.env, GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_SHA: after,
      GITHUB_REPOSITORY: "fixture/canvas", GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: join(directory, "outputs.txt"), GITHUB_STEP_SUMMARY: join(directory, "summary.md") };
  };
  const read = () => MANIFESTS.map((path) => readFileSync(join(cwd, path), "utf8"));
  const setVersion = (version) => {
    for (const path of MANIFESTS) {
      const source = readFileSync(join(cwd, path), "utf8");
      writeFileSync(join(cwd, path), source.replace(/("version"\s*:\s*")[0-9]+\.[0-9]+\.[0-9]+(")/u, `$1${version}$2`));
    }
  };
  const commit = (message = "Update source") => {
    git(cwd, ["add", "."]);
    git(cwd, ["commit", "-m", message]);
    sourceSha = git(cwd, ["rev-parse", "HEAD"]);
    return sourceSha;
  };
  return { directory, cwd, origin, baseSha, get sourceSha() { return sourceSha; }, environment, read, setVersion, commit,
    publish: () => git(cwd, ["push", "origin", "HEAD:refs/heads/main"]),
    remoteHead: () => git(directory, ["--git-dir", origin, "rev-parse", "refs/heads/main"]),
    prepare: () => prepareCanvasRelease({ cwd, env: environment() }),
  };
}

test("prepare CLI commits one patch, records provenance, and check accepts the exact published tree", (t) => {
  const repo = fixture(t), original = repo.read();
  const env = repo.environment();
  const result = spawnSync(process.execPath, [CLI, "prepare"], { cwd: repo.cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const prepared = checkPreparedCanvasRelease({ cwd: repo.cwd });
  assert.equal(prepared.sourceSha, repo.sourceSha);
  assert.equal(prepared.baseSha, repo.baseSha);
  assert.equal(prepared.version, "1.1.1");
  assert.equal(repo.remoteHead(), prepared.releaseSha);
  assert.equal(git(repo.cwd, ["rev-parse", "HEAD^"]), repo.sourceSha);
  assert.deepEqual(git(repo.cwd, ["diff", "--name-only", repo.sourceSha, prepared.releaseSha]).split("\n").sort(), [...MANIFESTS].sort());
  assert.deepEqual(repo.read(), original.map((value) => value.replace('"1.1.0"', '"1.1.1"')));
  assert.equal(git(repo.cwd, ["status", "--porcelain"]), "");
  const outputs = readFileSync(env.GITHUB_OUTPUT, "utf8");
  assert.match(outputs, new RegExp(`release_sha=${prepared.releaseSha}`, "u"));
  assert.match(outputs, /product_version=1\.1\.1\ndispatch_ci=true/u);
  assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /1\.1\.1 prepared/u);
  const checked = spawnSync(process.execPath, [CLI, "check"], { cwd: repo.cwd, encoding: "utf8" });
  assert.equal(checked.status, 0, checked.stderr);
});

test("rerunning the source after a successful push reuses the same commit and patch", (t) => {
  const repo = fixture(t), first = repo.prepare();
  const retryCheckout = join(repo.directory, "retry");
  git(repo.directory, ["clone", repo.origin, retryCheckout]);
  git(retryCheckout, ["checkout", "--detach", repo.sourceSha]);
  const retry = prepareCanvasRelease({ cwd: retryCheckout, env: repo.environment() });
  assert.equal(retry.status, "reused");
  assert.equal(retry.dispatchCi, true);
  assert.equal(retry.releaseSha, first.releaseSha);
  assert.equal(retry.version, "1.1.1");
  assert.equal(repo.remoteHead(), first.releaseSha);
  assert.equal(git(retryCheckout, ["rev-parse", "HEAD"]), repo.sourceSha);
});

test("an accidental push event for the prepared commit never creates another version", (t) => {
  const repo = fixture(t), first = repo.prepare();
  const rerun = prepareCanvasRelease({ cwd: repo.cwd, env: repo.environment(first.releaseSha, repo.sourceSha) });
  assert.equal(rerun.status, "reused");
  assert.equal(rerun.releaseSha, first.releaseSha);
  assert.equal(rerun.version, "1.1.1");
  assert.equal(repo.remoteHead(), first.releaseSha);
});

test("a malformed same-source prepared successor fails instead of silently skipping CI dispatch", (t) => {
  const repo = fixture(t), prepared = repo.prepare();
  repo.setVersion("1.1.9");
  git(repo.cwd, ["add", "--", ...MANIFESTS]);
  git(repo.cwd, ["commit", "--amend", "--no-edit", "--no-gpg-sign"], { env: BOT });
  const invalid = git(repo.cwd, ["rev-parse", "HEAD"]);
  git(repo.cwd, ["push", "origin", `${invalid}:refs/heads/invalid`]);
  git(repo.directory, ["--git-dir", repo.origin, "update-ref", "refs/heads/main", invalid, prepared.releaseSha]);
  git(repo.cwd, ["checkout", "--detach", repo.sourceSha]);
  assert.throws(() => repo.prepare(), /does not match its source and push baseline/u);
  assert.equal(repo.remoteHead(), invalid);
  assert.equal(git(repo.cwd, ["rev-parse", "HEAD"]), repo.sourceSha);
});

for (const version of ["1.2.0", "2.0.0"]) {
  test(`preserves a manual ${version} bump followed by more commits in the same push`, (t) => {
    const repo = fixture(t);
    repo.setVersion(version);
    repo.commit("Manual release version");
    writeFileSync(join(repo.cwd, "README.md"), "More work after the manual bump\n");
    repo.commit("Finish feature");
    repo.publish();
    assert.equal(JSON.parse(git(repo.cwd, ["show", "HEAD^:package.json"])).version, version);
    const prepared = repo.prepare();
    assert.equal(prepared.version, version);
    assert.equal(git(repo.cwd, ["diff", "--name-only", repo.sourceSha, prepared.releaseSha]), "");
    assert.equal(git(repo.cwd, ["rev-parse", "HEAD^"]), repo.sourceSha);
    assert.equal(checkPreparedCanvasRelease({ cwd: repo.cwd }).version, version);
  });
}

for (const [name, mutate, message] of [
  ["downgrade", (repo) => repo.setVersion("1.0.9"), /downgrade/u],
  ["invalid version", (repo) => repo.setVersion("1.01.0"), /valid release version/u],
  ["mismatched manifests", (repo) => writeFileSync(join(repo.cwd, MANIFESTS[2]), '{"version":"1.2.0"}\n'), /matching versions/u],
  ["duplicate version", (repo) => writeFileSync(join(repo.cwd, MANIFESTS[0]), '{"version":"1.1.0","version":"1.1.0"}\n'), /exactly one top-level version/u],
]) {
  test(`${name} fails before committing or changing manifests`, (t) => {
    const repo = fixture(t);
    mutate(repo);
    repo.commit();
    repo.publish();
    const before = repo.read();
    assert.throws(() => repo.prepare(), message);
    assert.deepEqual(repo.read(), before);
    assert.equal(git(repo.cwd, ["rev-parse", "HEAD"]), repo.sourceSha);
    assert.equal(repo.remoteHead(), repo.sourceSha);
    assert.equal(git(repo.cwd, ["status", "--porcelain"]), "");
  });
}

test("a newer unrelated main supersedes the old source without modifying it", (t) => {
  const repo = fixture(t), oldSource = repo.sourceSha, before = repo.read();
  writeFileSync(join(repo.cwd, "README.md"), "A newer main commit\n");
  const newer = repo.commit();
  repo.publish();
  git(repo.cwd, ["checkout", "--detach", oldSource]);
  const result = prepareCanvasRelease({ cwd: repo.cwd, env: repo.environment(oldSource) });
  assert.equal(result.status, "superseded");
  assert.equal(result.dispatchCi, false);
  assert.equal(result.releaseSha, undefined);
  assert.equal(repo.remoteHead(), newer);
  assert.equal(git(repo.cwd, ["rev-parse", "HEAD"]), oldSource);
  assert.deepEqual(repo.read(), before);
});

test("a real non-fast-forward push race never overwrites the competing main commit", (t) => {
  const repo = fixture(t);
  const tree = git(repo.cwd, ["rev-parse", "HEAD^{tree}"]);
  const competing = git(repo.cwd, ["commit-tree", tree, "-p", repo.sourceSha, "-m", "Concurrent main update"]);
  git(repo.cwd, ["push", "origin", `${competing}:refs/heads/competing`]);
  const quote = (value) => `'${value.replaceAll("'", "'\"'\"'")}'`;
  const hook = join(repo.cwd, ".git/hooks/pre-push");
  writeFileSync(hook, `#!/bin/sh\ngit --git-dir=${quote(repo.origin.replaceAll("\\", "/"))} update-ref refs/heads/main ${competing} ${repo.sourceSha}\n`);
  chmodSync(hook, 0o755);
  const result = repo.prepare();
  assert.equal(result.status, "superseded");
  assert.equal(result.dispatchCi, false);
  assert.equal(repo.remoteHead(), competing);
  assert.notEqual(git(repo.cwd, ["rev-parse", "HEAD"]), competing);
});

test("a denied push with unchanged main fails instead of claiming supersession", (t) => {
  const repo = fixture(t), hook = join(repo.cwd, ".git/hooks/pre-push");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  assert.throws(() => repo.prepare(), /contents:write permission and main branch rules/u);
  assert.equal(repo.remoteHead(), repo.sourceSha);
});

test("only a clean root checkout of the matching same-repository main push may prepare", (t) => {
  const repo = fixture(t), env = repo.environment();
  for (const overrides of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "pull_request_target" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_SHA: repo.baseSha },
    { GITHUB_REPOSITORY: "fork/canvas" },
  ]) assert.throws(() => prepareCanvasRelease({ cwd: repo.cwd, env: { ...env, ...overrides } }));
  assert.throws(() => prepareCanvasRelease({ cwd: join(repo.cwd, "scripts"), env }), /repository root/u);
  writeFileSync(join(repo.cwd, "untracked.txt"), "Keep this file\n");
  assert.throws(() => repo.prepare(), /clean repository/u);
  assert.equal(repo.remoteHead(), repo.sourceSha);
  assert.equal(readFileSync(join(repo.cwd, "untracked.txt"), "utf8"), "Keep this file\n");
});

test("check rejects an ordinary commit without preparation trailers", (t) => {
  const repo = fixture(t);
  assert.throws(() => checkPreparedCanvasRelease({ cwd: repo.cwd }), /not a prepared Canvas release/u);
});

for (const [name, mutate, message] of [
  ["unrelated file", (repo) => writeFileSync(join(repo.cwd, "README.md"), "Tampered code\n"), /only the three version manifests/u],
  ["non-version manifest content", (repo) => writeFileSync(join(repo.cwd, "package.json"), readFileSync(join(repo.cwd, "package.json"), "utf8").replace('"canvas"', '"tampered"')), /non-version content/u],
  ["wrong actual version", (repo) => repo.setVersion("1.1.9"), /does not match/u],
]) {
  test(`check rejects a prepared commit with ${name}`, (t) => {
    const repo = fixture(t);
    repo.prepare();
    mutate(repo);
    git(repo.cwd, ["add", "."]);
    git(repo.cwd, ["commit", "--amend", "--no-edit", "--no-gpg-sign"], { env: BOT });
    assert.throws(() => checkPreparedCanvasRelease({ cwd: repo.cwd }), message);
  });
}

test("check rejects duplicate, partial and mismatched provenance trailers", (t) => {
  const repo = fixture(t), prepared = repo.prepare();
  const original = git(repo.cwd, ["show", "-s", "--format=%B", prepared.releaseSha]);
  for (const [message, expected] of [
    [`${original}\nCanvas-Release-Version: 1.1.1`, /one Source, Base and Version/u],
    [original.replace(/^Canvas-Release-Base:.*\n/mu, ""), /one Source, Base and Version/u],
    [original.replace(`Canvas-Release-Source: ${repo.sourceSha}`, `Canvas-Release-Source: ${repo.baseSha}`), /exactly its source commit as parent/u],
    [original.replace("Canvas-Release-Version: 1.1.1", "Canvas-Release-Version: 1.2.0"), /does not match/u],
  ]) {
    git(repo.cwd, ["checkout", "--detach", prepared.releaseSha]);
    git(repo.cwd, ["commit", "--amend", "--no-gpg-sign", "-m", message], { env: BOT });
    assert.throws(() => checkPreparedCanvasRelease({ cwd: repo.cwd }), expected);
  }
});

test("check rejects a forged non-bot preparation commit", (t) => {
  const repo = fixture(t);
  repo.prepare();
  git(repo.cwd, ["commit", "--amend", "--no-edit", "--no-gpg-sign"]);
  assert.throws(() => checkPreparedCanvasRelease({ cwd: repo.cwd }), /GitHub Actions bot identity/u);
});

test("check fetches the marked history when CI checked out a shallow prepared commit", (t) => {
  const repo = fixture(t), prepared = repo.prepare(), shallow = join(repo.directory, "shallow");
  git(repo.directory, ["clone", "--depth=1", pathToFileUri(repo.origin), shallow]);
  assert.equal(git(shallow, ["rev-parse", "--is-shallow-repository"]), "true");
  assert.equal(checkPreparedCanvasRelease({ cwd: shallow }).releaseSha, prepared.releaseSha);
});

function pathToFileUri(path) {
  return new URL(`file:///${resolve(path).replaceAll("\\", "/").replace(/^\//u, "")}`).href;
}
