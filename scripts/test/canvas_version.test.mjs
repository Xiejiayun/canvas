/* global process, URL */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import test from "node:test";

const MANIFESTS = ["package.json", "apps/product/package.json", "apps/desktop/package.json"];

function fixture(t, version = "1.0.0") {
  const directory = mkdtempSync(join(tmpdir(), "canvas-version-test-"));
  t.after(() => {
    const relativePath = relative(tmpdir(), directory);
    assert.ok(!isAbsolute(relativePath) && relativePath.startsWith("canvas-version-test-") && !relativePath.includes(".."));
    rmSync(directory, { recursive: true, force: true });
  });
  const sources = [
    `{\n  "custom": { "version": "keep" },\n  "version": "${version}",\n  "name": "canvas"\n}\n`,
    `{"name":"product","version" : "${version}","custom":{"version":"keep"}}`,
    `{\r\n\t"name": "desktop",\r\n\t"version": "${version}"\r\n}\r\n`,
  ];
  for (const [index, path] of MANIFESTS.entries()) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), sources[index]);
  }
  mkdirSync(join(directory, "scripts"));
  copyFileSync(new URL("../canvas_version.mjs", import.meta.url), join(directory, "scripts/canvas_version.mjs"));
  return {
    directory,
    sources,
    read: () => MANIFESTS.map((path) => readFileSync(join(directory, path), "utf8")),
    run: (...args) => spawnSync(process.execPath, [join(directory, "scripts/canvas_version.mjs"), ...args], {
      cwd: join(directory, "scripts"),
      encoding: "utf8",
    }),
  };
}

test("check accepts a synchronized release without changing any manifest", (t) => {
  const repo = fixture(t);
  const result = repo.run("check");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Canvas version: 1\.0\.0/u);
  assert.deepEqual(repo.read(), repo.sources);
});

for (const [command, current, next] of [
  ["patch", "1.0.0", "1.0.1"],
  ["patch", "1.0.9", "1.0.10"],
  ["minor", "1.0.9", "1.1.0"],
  ["major", "1.4.2", "2.0.0"],
]) {
  test(`${command} changes ${current} to ${next} while preserving other content and formatting`, (t) => {
    const repo = fixture(t, current);
    const result = repo.run(command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `Canvas version: ${current} -> ${next}`);
    assert.deepEqual(repo.read(), repo.sources.map((source) => source.replace(`"${current}"`, `"${next}"`)));
    assert.equal(repo.run("check").status, 0);
  });
}

for (const command of ["check", "patch"]) {
  test(`${command} rejects a differing desktop version before changing any manifest`, (t) => {
    const repo = fixture(t);
    writeFileSync(join(repo.directory, MANIFESTS[2]), repo.sources[2].replace("1.0.0", "1.0.1"));
    const before = repo.read();
    const result = repo.run(command);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /apps\/desktop\/package\.json version 1\.0\.1 does not match/u);
    assert.deepEqual(repo.read(), before);
  });
}

for (const version of ["1.01.0", "v1.0.0", "1.0", "1.0.0-beta", "1.0.0+build"]) {
  test(`rejects invalid release version ${version} without writes`, (t) => {
    const repo = fixture(t, version);
    const result = repo.run("patch");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /major\.minor\.patch/u);
    assert.deepEqual(repo.read(), repo.sources);
  });
}

test("validates the last manifest before writing earlier manifests", (t) => {
  const repo = fixture(t);
  writeFileSync(join(repo.directory, MANIFESTS[2]), "{ invalid JSON }");
  const before = repo.read();
  assert.equal(repo.run("minor").status, 1);
  assert.deepEqual(repo.read(), before);
});

test("rejects duplicate top-level versions without writes", (t) => {
  const repo = fixture(t);
  writeFileSync(join(repo.directory, MANIFESTS[0]), '{"version":"1.0.0","version":"1.0.0"}\n');
  const before = repo.read();
  const result = repo.run("major");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exactly one top-level version/u);
  assert.deepEqual(repo.read(), before);
});

for (const args of [[], ["invalid"], ["patch", "extra"]]) {
  test(`rejects invalid arguments ${JSON.stringify(args)} without writes`, (t) => {
    const repo = fixture(t);
    const result = repo.run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/u);
    assert.deepEqual(repo.read(), repo.sources);
  });
}
