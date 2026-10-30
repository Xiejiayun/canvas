// Reproduce this extraction from the immutable source commit. Never reads source
// working-tree file bytes or overwrites an existing extraction.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adaptUpstream } from "./upstream-adaptations.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const repository = process.argv[2];
const commit = "8627c60533f3f093eb3e5f4409a0fa9f902db9ac";
if (!repository || process.argv[3] !== "--import") throw new Error("Usage: node scripts/vendor-upstream.mjs <poster-checkout> --import");
if (existsSync(resolve(root, "upstream-manifest.json"))) throw new Error("Extraction already exists; review changes instead of overwriting it");
const git = (...args) => execFileSync("git", ["-C", repository, ...args], { maxBuffer: 64 * 1024 * 1024 });
if (git("rev-parse", `${commit}^{commit}`).toString().trim() !== commit) throw new Error("Source commit unavailable");
const paths = git("ls-tree", "-r", "--name-only", commit).toString().trim().split("\n");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const records = [];
const write = (sourcePath, targetPath, transform = bytes => bytes, transformation = "identity") => {
  const original = git("show", `${commit}:${sourcePath}`), transformed = transform(original);
  const { bytes, adaptations } = adaptUpstream(targetPath, transformed);
  const destination = resolve(root, targetPath);
  if (!destination.startsWith(root) || existsSync(destination)) throw new Error(`Unsafe or existing destination: ${targetPath}`);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
  records.push({ sourcePath, targetPath, sourceSha256: digest(original), sha256: digest(bytes), transformation,
    ...(adaptations.length ? { preAdaptationSha256: digest(transformed), adaptations } : {}) });
};
for (const path of paths) {
  if (path.startsWith("packages/doctype-poster/src/") && !/^packages\/doctype-poster\/src\/(agent|index)\.ts$/.test(path)) {
    write(path, path.replace("packages/doctype-poster/src/", "src/upstream/"));
  } else if (path.startsWith("packages/doctype-poster/assets/")) {
    write(path, path.replace("packages/doctype-poster/", ""));
  } else if (/^packages\/view-poster\/assets\/(fonts|photos)\//.test(path)) {
    write(path, path.replace("packages/view-poster/", ""));
  } else if (path === "LICENSE") write(path, "LICENSE");
}

// Reuse source-only regression suites. Host/View/Agent integration suites remain
// in the source repository and are explicitly outside this package's checks.
const excludedTests = [];
for (const path of paths.filter(path => /^tests\/core\/.*\.test\.ts$/.test(path))) {
  const source = git("show", `${commit}:${path}`).toString();
  if (["tests/core/model-v4.test.ts", "tests/core/page-sizes-v3.test.ts"].includes(path)
    || /createPosterAgent|createPosterDocumentType|createPosterAgentKind|view-poster\/src|scripts\/|\.\.\/e2e|src\/agent\.js/.test(source)) {
    excludedTests.push(path); continue;
  }
  const transform = bytes => Buffer.from(bytes.toString()
    .replaceAll("../../packages/doctype-poster/src/index.js", "../../src/index.js")
    .replaceAll("../../packages/doctype-poster/src/", "../../src/upstream/")
    .replaceAll("packages/doctype-poster/assets/", "assets/")
    .replaceAll("packages/view-poster/assets/", "assets/")
    .replaceAll("tests/fixtures/", "test/fixtures/"));
  write(path, path.replace("tests/core/", "test/upstream/"), transform, "test-import-and-resource-paths-only");
}
for (const name of ["v4-test-support.ts", "merge-v4-test-support.ts"]) {
  write(`tests/core/${name}`, `test/upstream/${name}`, bytes => Buffer.from(bytes.toString().replaceAll("../../packages/doctype-poster/src/", "../../src/upstream/")), "test-import-paths-only");
}
// The v4 model suite uses frozen pre-v4 snapshots and the font suite uses a
// real CFF2 fixture. Pixel/Host archives are not imported as passing evidence.
for (const path of paths) {
  if (/^tests\/fixtures\/(m4-fonts|v1)\//.test(path)
    || /^tests\/fixtures\/m5\/pdf-capacity(-scene)?\.ts$/.test(path)
    || /^tests\/fixtures\/v[123]\/(initial-v[123]\.svalue|formal-v[123]\.svalue|native-v[123]\.poster|manifest\.json|contracts\/.*|assets\/.*|licenses\/.*|README\.md)$/.test(path)) {
    const transform = path.endsWith(".ts") ? bytes => Buffer.from(bytes.toString()
      .replaceAll("../../packages/doctype-poster/src/index.js", "../../src/index.js")
      .replaceAll("../../../packages/doctype-poster/src/", "../../../src/upstream/")) : bytes => bytes;
    write(path, path.replace("tests/", "test/"), transform, path.endsWith(".ts") ? "fixture-import-paths-only" : "identity");
  }
}
writeFileSync(resolve(root, "upstream-manifest.json"), JSON.stringify({
  format: "societas-poster-upstream/1", commit,
  source: "Poster repository; extract from Git objects, never the dirty working tree",
  excludedCoreWorkingTreeChanges: ["packages/doctype-poster/src/merge-v4.ts", "packages/doctype-poster/src/merge-v4-types.ts"],
  excludedTests, files: records.sort((a, b) => a.targetPath.localeCompare(b.targetPath)),
}, null, 2) + "\n");
console.log(`Imported ${records.length} files from ${commit}; ${excludedTests.length} Host/View/Agent suites excluded`);
