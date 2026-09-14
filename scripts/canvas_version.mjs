/* global console, process, URL */
import { readFileSync, writeFileSync } from "node:fs";

const MANIFESTS = ["package.json", "apps/product/package.json", "apps/desktop/package.json"];
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

function versionRange(source, path) {
  let depth = 0;
  const ranges = [];
  for (const token of source.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/gu)) {
    if (token[0] === "{" || token[0] === "[") depth += 1;
    else if (token[0] === "}" || token[0] === "]") depth -= 1;
    else if (depth === 1 && JSON.parse(token[0]) === "version") {
      const value = /^\s*:\s*("(?:\\.|[^"\\])*")/u.exec(source.slice(token.index + token[0].length));
      if (value !== null) {
        const end = token.index + token[0].length + value[0].length;
        ranges.push({ start: end - value[1].length, end });
      }
    }
  }
  if (ranges.length !== 1) throw new Error(`${path} must contain exactly one top-level version string.`);
  return ranges[0];
}

try {
  const [command, ...extra] = process.argv.slice(2);
  if (!["patch", "minor", "major", "check"].includes(command) || extra.length !== 0) {
    throw new Error("Usage: node scripts/canvas_version.mjs patch|minor|major|check");
  }

  const manifests = MANIFESTS.map((path) => {
    const url = new URL(`../${path}`, import.meta.url);
    const source = readFileSync(url, "utf8");
    const manifest = JSON.parse(source);
    const version = manifest?.version;
    if (typeof version !== "string" || !RELEASE_VERSION.test(version)) {
      throw new Error(`${path} must use a release version in major.minor.patch form without leading zeroes.`);
    }
    return { path, url, source, version, range: versionRange(source, path) };
  });
  const current = manifests[0].version;
  for (const manifest of manifests) {
    if (manifest.version !== current) throw new Error(`${manifest.path} version ${manifest.version} does not match package.json version ${current}.`);
  }

  if (command === "check") {
    console.log(`Canvas version: ${current}`);
  } else {
    const [major, minor, patch] = current.split(".").map(BigInt);
    const next = (command === "major" ? [major + 1n, 0n, 0n]
      : command === "minor" ? [major, minor + 1n, 0n]
        : [major, minor, patch + 1n]).join(".");
    const updates = manifests.map((manifest) => ({
      ...manifest,
      updated: `${manifest.source.slice(0, manifest.range.start)}"${next}"${manifest.source.slice(manifest.range.end)}`,
    }));
    for (const { url, updated } of updates) writeFileSync(url, updated);
    console.log(`Canvas version: ${current} -> ${next}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Canvas version update failed.");
  process.exitCode = 1;
}
