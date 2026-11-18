import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import {
  ARTIFACT_PREPARE_PACKAGES,
  computeArtifactInputsHash,
  expectedArtifactOutputs,
  prepareArtifacts,
  summarizeCiReceiptTimings,
} from "../prepare_artifacts.mjs";

function createArtifactFixture(t, { withGit = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "canvas-prepare-artifacts-test-"));
  t.after(() => {
    const rel = relative(tmpdir(), root);
    assert.ok(!isAbsolute(rel) && rel.startsWith("canvas-prepare-artifacts-test-") && !rel.includes(".."));
    rmSync(root, { recursive: true, force: true });
  });

  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }, null, 2));
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(root, "tsconfig.base.json"), JSON.stringify({ compilerOptions: { strict: true } }, null, 2));

  for (const pkgRel of ARTIFACT_PREPARE_PACKAGES) {
    mkdirSync(join(root, pkgRel, "src"), { recursive: true });
    mkdirSync(join(root, pkgRel, "scripts"), { recursive: true });
    mkdirSync(join(root, pkgRel, "assets"), { recursive: true });
    writeFileSync(join(root, pkgRel, "package.json"), JSON.stringify({ name: pkgRel, version: "0.0.0" }));
    writeFileSync(join(root, pkgRel, "tsconfig.json"), "{}");
    writeFileSync(join(root, pkgRel, "scripts/build.mjs"), "// build script\n");
    writeFileSync(join(root, pkgRel, "src/index.ts"), `export const pkg = "${pkgRel}";\n`);
    writeFileSync(join(root, pkgRel, "assets/info.json"), `{"pkg":"${pkgRel}"}\n`);
  }

  if (withGit) {
    const git = (...args) => {
      const res = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };
    git("init", "--initial-branch=main");
    git("config", "user.name", "Prepare Artifacts Fixture");
    git("config", "user.email", "prepare-artifacts@example.invalid");
    git("config", "core.autocrlf", "false");
    writeFileSync(join(root, ".gitignore"), "/output/\ndist/\nnode_modules/\n");
    git("add", ".");
    git("commit", "-m", "fixture");
  }

  return root;
}

function writeExpectedOutputs(root, tag = "v1") {
  for (const outputPath of expectedArtifactOutputs(root)) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `/* ${tag}: ${relative(root, outputPath)} */\n`);
  }
}

test("ARTIFACT_PREPARE_PACKAGES and expectedArtifactOutputs match the three compiled packages", (t) => {
  assert.deepEqual([...ARTIFACT_PREPARE_PACKAGES], [
    "packages/poster-core",
    "packages/poster-editor",
    "packages/scene-editor",
  ]);
  const root = createArtifactFixture(t);
  const outputs = expectedArtifactOutputs(root).map((path) => relative(root, path).replaceAll("\\", "/"));
  assert.deepEqual(outputs, [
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
    "packages/scene-editor/dist/index.js",
    "packages/scene-editor/dist/index.d.ts",
    "packages/scene-editor/dist/index.css",
    "packages/scene-editor/dist/entry.js",
  ]);
});

test("computeArtifactInputsHash detects source and config edits while ignoring generated directories", (t) => {
  const root = createArtifactFixture(t);
  const baseline = computeArtifactInputsHash(root);
  assert.match(baseline.inputsSha256, /^[a-f0-9]{64}$/u);
  assert.ok(baseline.fileCount >= 18);

  // Changes inside dist/, node_modules/, .turbo/, coverage/ must not alter the hash or fileCount.
  for (const ignoredDir of ["dist", "node_modules", ".turbo", "coverage"]) {
    const dir = join(root, "packages/poster-core", ignoredDir, "nested");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "generated.js"), "ignored output\n");
  }
  assert.deepEqual(computeArtifactInputsHash(root), baseline);

  // Edits inside package source, manifest, asset, or root config must change the hash.
  writeFileSync(join(root, "packages/scene-editor/src/index.ts"), "export const pkg = 'updated';\n");
  const afterSourceEdit = computeArtifactInputsHash(root);
  assert.notEqual(afterSourceEdit.inputsSha256, baseline.inputsSha256);
  assert.equal(afterSourceEdit.fileCount, baseline.fileCount);

  writeFileSync(join(root, "tsconfig.base.json"), JSON.stringify({ compilerOptions: { strict: false } }));
  const afterConfigEdit = computeArtifactInputsHash(root);
  assert.notEqual(afterConfigEdit.inputsSha256, afterSourceEdit.inputsSha256);

  writeFileSync(join(root, "packages/poster-editor/assets/new.txt"), "asset\n");
  const afterAssetAdd = computeArtifactInputsHash(root);
  assert.notEqual(afterAssetAdd.inputsSha256, afterConfigEdit.inputsSha256);
  assert.equal(afterAssetAdd.fileCount, afterConfigEdit.fileCount + 1);
});

test("prepareArtifacts builds on cold cache, hits cache on repeat, invalidates on drift, and supports force", async (t) => {
  const root = createArtifactFixture(t, { withGit: true });
  let buildCount = 0;
  let buildTag = "build-1";
  const runBuild = async () => {
    buildCount += 1;
    writeExpectedOutputs(root, buildTag);
  };

  // Cold cache -> rebuilt
  const first = await prepareArtifacts({ root, runBuild });
  assert.equal(first.status, "rebuilt");
  assert.equal(buildCount, 1);
  assert.ok(Number.isInteger(first.durationMs) && first.durationMs >= 0);
  assert.match(first.inputsSha256, /^[a-f0-9]{64}$/u);
  assert.match(first.distSha256, /^[a-f0-9]{64}$/u);
  assert.ok(existsSync(first.stampPath));
  assert.equal(readdirSync(dirname(first.stampPath)).filter((name) => name.endsWith(".tmp")).length, 0);
  const savedStamp = JSON.parse(readFileSync(first.stampPath, "utf8"));
  assert.equal(savedStamp.schema, "canvas-artifact-build-cache@1");
  assert.equal(savedStamp.inputsSha256, first.inputsSha256);
  assert.equal(savedStamp.distSha256, first.distSha256);
  assert.deepEqual(savedStamp.packages, [...ARTIFACT_PREPARE_PACKAGES]);
  assert.equal(savedStamp.outputs.length, 16);

  // Warm cache -> cached without calling runBuild
  const second = await prepareArtifacts({ root, runBuild });
  assert.equal(second.status, "cached");
  assert.equal(buildCount, 1);
  assert.equal(second.inputsSha256, first.inputsSha256);
  assert.equal(second.distSha256, first.distSha256);

  // Tampering a dist output invalidates cache
  writeFileSync(join(root, "packages/poster-editor/dist/entry.js"), "tampered\n");
  buildTag = "build-2";
  const afterDistTamper = await prepareArtifacts({ root, runBuild });
  assert.equal(afterDistTamper.status, "rebuilt");
  assert.equal(buildCount, 2);
  assert.notEqual(afterDistTamper.distSha256, first.distSha256);

  // Deleting a dist output invalidates cache
  rmSync(join(root, "packages/poster-core/dist/node.js"));
  const afterDistDelete = await prepareArtifacts({ root, runBuild });
  assert.equal(afterDistDelete.status, "rebuilt");
  assert.equal(buildCount, 3);

  // Mutating source invalidates cache
  writeFileSync(join(root, "packages/poster-core/src/index.ts"), "export const changed = true;\n");
  buildTag = "build-3";
  const afterSourceEdit = await prepareArtifacts({ root, runBuild });
  assert.equal(afterSourceEdit.status, "rebuilt");
  assert.equal(buildCount, 4);
  assert.notEqual(afterSourceEdit.inputsSha256, first.inputsSha256);

  // Corrupting stamp triggers rebuild
  writeFileSync(first.stampPath, "{not valid json");
  const afterCorruptStamp = await prepareArtifacts({ root, runBuild });
  assert.equal(afterCorruptStamp.status, "rebuilt");
  assert.equal(buildCount, 5);

  // Force rebuild bypasses valid cache
  const forced = await prepareArtifacts({ root, force: true, runBuild });
  assert.equal(forced.status, "rebuilt");
  assert.equal(buildCount, 6);
});

test("prepareArtifacts rejects non-output stamp destinations and incomplete builds", async (t) => {
  const root = createArtifactFixture(t, { withGit: true });
  let called = 0;
  const runBuild = async () => {
    called += 1;
    writeExpectedOutputs(root);
  };

  for (const badPath of ["package.json", "scripts/stamp.json", "../outside.json", "output/", "output/../package.json"]) {
    await assert.rejects(
      prepareArtifacts({ root, stampPath: badPath, runBuild }),
      /output\/|tracked/u,
      `Expected stampPath ${badPath} to be rejected`,
    );
  }
  assert.equal(called, 0);

  // Incomplete build fails without writing stamp
  const stampPath = "output/artifact-build-cache/incomplete-stamp.json";
  await assert.rejects(
    prepareArtifacts({
      root,
      stampPath,
      runBuild: async () => {
        mkdirSync(join(root, "packages/poster-core/dist"), { recursive: true });
        writeFileSync(join(root, "packages/poster-core/dist/index.js"), "partial\n");
      },
    }),
    /did not produce expected output/u,
  );
  assert.equal(existsSync(join(root, stampPath)), false);
});

test("summarizeCiReceiptTimings analyzes canvas-local-ci@1 and canvas-web-validation@1 receipts", () => {
  const localCiReceipt = {
    schema: "canvas-local-ci@1",
    status: "passed",
    startedAt: "2026-11-18T00:00:00.000Z",
    completedAt: "2026-11-18T00:00:10.000Z",
    totalDurationMs: 10_000,
    stages: [
      { id: "install", command: ["pnpm", "install", "--frozen-lockfile"], durationMs: 500, status: "passed" },
      { id: "version", command: ["pnpm", "run", "version:check"], durationMs: 100, status: "passed" },
      { id: "lint", command: ["pnpm", "run", "lint"], durationMs: 800, status: "passed" },
      { id: "types", command: ["pnpm", "run", "typecheck"], durationMs: 1500, status: "passed" },
      { id: "tests", command: ["pnpm", "run", "test"], durationMs: 2000, status: "passed" },
      { id: "build", command: ["pnpm", "run", "build"], durationMs: 1200, status: "passed" },
      { id: "postgres", command: ["pnpm", "run", "test:postgres"], durationMs: 1400, status: "passed" },
      { id: "renderer", command: ["pnpm", "run", "performance:canvas"], durationMs: 400, status: "passed" },
      // Verify timestamp fallback when durationMs is missing on a stage
      {
        id: "e2e",
        command: ["pnpm", "run", "test:e2e"],
        startedAt: "2026-11-18T00:00:07.900Z",
        completedAt: "2026-11-18T00:00:10.000Z",
        status: "passed",
      },
    ],
  };

  const localSummary = summarizeCiReceiptTimings(localCiReceipt);
  assert.equal(localSummary.schema, "canvas-local-ci@1");
  assert.equal(localSummary.totalDurationMs, 10_000);
  assert.equal(localSummary.stageDurationSumMs, 10_000);
  assert.deepEqual(
    localSummary.slowestStages.map((stage) => stage.id),
    ["e2e", "tests", "types", "postgres", "build", "lint", "install", "renderer", "version"],
  );
  assert.equal(localSummary.slowestStages[0].durationMs, 2100);
  assert.equal(localSummary.slowestStages[0].sharePercent, 21);
  assert.deepEqual(
    localSummary.repeatedArtifactsPrepareStages.map((stage) => stage.id),
    ["types", "tests", "build", "postgres", "renderer", "e2e"],
  );

  const webValidationReceipt = {
    schema: "canvas-web-validation@1",
    status: "passed",
    startedAt: "2026-11-18T01:00:00.000Z",
    completedAt: "2026-11-18T01:00:05.000Z",
    stages: [
      {
        id: "prepare-web-editors",
        startedAt: "2026-11-18T01:00:00.000Z",
        completedAt: "2026-11-18T01:00:01.000Z",
        status: "passed",
      },
      {
        id: "product-build",
        command: "pnpm --filter @societas/product build",
        startedAt: "2026-11-18T01:00:01.000Z",
        completedAt: "2026-11-18T01:00:02.500Z",
        status: "passed",
      },
      {
        id: "e2e",
        command: "pnpm run test:e2e",
        startedAt: "2026-11-18T01:00:02.500Z",
        completedAt: "2026-11-18T01:00:05.000Z",
        status: "passed",
      },
    ],
  };

  const webSummary = summarizeCiReceiptTimings(webValidationReceipt);
  assert.equal(webSummary.schema, "canvas-web-validation@1");
  assert.equal(webSummary.totalDurationMs, 5000);
  assert.equal(webSummary.slowestStages[0].id, "e2e");
  assert.equal(webSummary.slowestStages[0].sharePercent, 50);
  assert.deepEqual(
    webSummary.repeatedArtifactsPrepareStages.map((stage) => stage.id),
    ["prepare-web-editors", "e2e"],
  );

  // Single artifacts:prepare stage is not repeated
  const singlePrepare = summarizeCiReceiptTimings({
    schema: "canvas-web-validation@1",
    stages: [
      { id: "artifacts:prepare", durationMs: 100 },
      { id: "lint", command: ["pnpm", "run", "lint"], durationMs: 200 },
    ],
  });
  assert.equal(singlePrepare.totalDurationMs, 300);
  assert.deepEqual(singlePrepare.repeatedArtifactsPrepareStages, []);

  assert.throws(() => summarizeCiReceiptTimings({ schema: "unknown@1", stages: [] }), /Unsupported CI receipt schema/u);
});

test("CLI --analyze-receipt prints formatted timing JSON and rejects invalid options", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "canvas-prepare-cli-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const receiptPath = join(dir, "receipt.json");
  writeFileSync(receiptPath, JSON.stringify({
    schema: "canvas-local-ci@1",
    status: "passed",
    totalDurationMs: 400,
    stages: [
      { id: "types", command: ["pnpm", "run", "typecheck"], durationMs: 100 },
      { id: "tests", command: ["pnpm", "run", "test"], durationMs: 300 },
    ],
  }));

  const analyzed = spawnSync(process.execPath, ["scripts/prepare_artifacts.mjs", "--analyze-receipt", receiptPath], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(analyzed.status, 0, analyzed.stderr);
  const summary = JSON.parse(analyzed.stdout);
  assert.equal(summary.totalDurationMs, 400);
  assert.equal(summary.slowestStages[0].id, "tests");
  assert.equal(summary.repeatedArtifactsPrepareStages.length, 2);

  const rejected = spawnSync(process.execPath, ["scripts/prepare_artifacts.mjs", "--prepare", "--stamp", "package.json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /output\//u);
});
