/* global console, process */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MANIFESTS = ["package.json", "apps/product/package.json", "apps/desktop/package.json"];
const SHA = /^(?!0{40}$)[a-f0-9]{40}$/u;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";

function gitResult(cwd, args, options = {}) {
  return spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });
}

function git(cwd, args, options) {
  const result = gitResult(cwd, args, options);
  // Git errors may contain authenticated remote URLs. Report the operation only.
  if (result.status !== 0) throw new Error(`Git ${args[0]} failed.`);
  return result.stdout;
}

function commitSha(value, name) {
  if (typeof value !== "string" || !SHA.test(value)) throw new Error(`${name} must be a full nonzero commit SHA.`);
  return value;
}

function cleanRoot(cwd) {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  if (resolve(cwd) !== resolve(root)) throw new Error("Run release preparation from the repository root.");
  if (git(root, ["status", "--porcelain=v1", "--untracked-files=normal"]).trim() !== "") {
    throw new Error("Release preparation requires a clean repository.");
  }
  return root;
}

function fetchCommits(cwd, shas) {
  const commits = [...new Set(shas.map((sha) => commitSha(sha, "Fetched revision")))];
  const shallow = git(cwd, ["rev-parse", "--is-shallow-repository"]).trim() === "true";
  git(cwd, ["fetch", "--no-tags", "--no-recurse-submodules", ...(shallow ? ["--unshallow"] : []), "origin", ...commits]);
  for (const sha of commits) git(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
}

function remoteMain(cwd) {
  const result = git(cwd, ["ls-remote", "--exit-code", "--refs", "origin", "refs/heads/main"]).trim();
  const match = /^([a-f0-9]{40})\trefs\/heads\/main$/u.exec(result);
  return commitSha(match?.[1], "Remote main");
}

function manifest(source, path) {
  const value = JSON.parse(source);
  if (typeof value.version !== "string" || !VERSION.test(value.version)) throw new Error(`${path} must have a valid release version.`);
  let depth = 0;
  const ranges = [];
  for (const token of source.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]/gu)) {
    if (token[0] === "{" || token[0] === "[") depth += 1;
    else if (token[0] === "}" || token[0] === "]") depth -= 1;
    else if (depth === 1 && JSON.parse(token[0]) === "version") {
      const field = /^\s*:\s*("(?:\\.|[^"\\])*")/u.exec(source.slice(token.index + token[0].length));
      if (field !== null) {
        const end = token.index + token[0].length + field[0].length;
        ranges.push({ start: end - field[1].length, end });
      }
    }
  }
  if (ranges.length !== 1) throw new Error(`${path} must have exactly one top-level version.`);
  const { start, end } = ranges[0];
  return { version: value.version, withoutVersion: `${source.slice(0, start)}<release-version>${source.slice(end)}` };
}

function manifestsAt(cwd, sha) {
  const manifests = MANIFESTS.map((path) => ({ path, ...manifest(git(cwd, ["show", `${sha}:${path}`]), path) }));
  const version = manifests[0].version;
  if (manifests.some((item) => item.version !== version)) throw new Error(`Release manifests at ${sha} must have matching versions.`);
  return { version, manifests };
}

function compareVersions(left, right) {
  const a = left.split(".").map(BigInt), b = right.split(".").map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function releaseVersion(source, base) {
  const order = compareVersions(source, base);
  if (order < 0) throw new Error(`Canvas version ${source} would downgrade the push baseline ${base}.`);
  if (order > 0) return source;
  const [major, minor, patch] = source.split(".").map(BigInt);
  return `${major}.${minor}.${patch + 1n}`;
}

function trailersAt(cwd, sha) {
  const message = git(cwd, ["show", "-s", "--format=%B", sha]);
  const parsed = git(cwd, ["interpret-trailers", "--parse"], { input: message }).trim().split("\n");
  const names = ["Source", "Base", "Version"];
  const fields = names.map((name) => parsed.filter((line) => line.startsWith(`Canvas-Release-${name}:`)));
  if (fields.every((values) => values.length === 0)) return undefined;
  if (fields.some((values) => values.length !== 1)) throw new Error("Prepared release must have one Source, Base and Version trailer.");
  const [sourceSha, baseSha, version] = fields.map((values) => values[0].split(":").slice(1).join(":").trim());
  commitSha(sourceSha, "Release source");
  commitSha(baseSha, "Release base");
  if (!VERSION.test(version)) throw new Error("Prepared release version trailer is invalid.");
  return { sourceSha, baseSha, version };
}

function validatePrepared(cwd, releaseSha, metadata) {
  if (metadata === undefined) throw new Error("HEAD is not a prepared Canvas release.");
  const { sourceSha, baseSha, version } = metadata;
  const header = git(cwd, ["cat-file", "-p", releaseSha]).split("\n\n", 1)[0];
  const parents = [...header.matchAll(/^parent ([a-f0-9]{40})$/gmu)].map((match) => match[1]);
  if (parents.length !== 1 || parents[0] !== sourceSha) throw new Error("Prepared release must have exactly its source commit as parent.");
  const identity = git(cwd, ["show", "-s", "--format=%an%n%ae%n%cn%n%ce", releaseSha]).trim().split("\n");
  if (identity.join("\n") !== [BOT_NAME, BOT_EMAIL, BOT_NAME, BOT_EMAIL].join("\n")) throw new Error("Prepared release must use the GitHub Actions bot identity.");
  if (baseSha === sourceSha || gitResult(cwd, ["merge-base", "--is-ancestor", baseSha, sourceSha]).status !== 0) {
    throw new Error("Release base must precede the source commit.");
  }
  const base = manifestsAt(cwd, baseSha), source = manifestsAt(cwd, sourceSha), prepared = manifestsAt(cwd, releaseSha);
  if (version !== releaseVersion(source.version, base.version) || prepared.version !== version || compareVersions(version, base.version) <= 0) {
    throw new Error("Prepared release version does not match its source and push baseline.");
  }
  const paths = git(cwd, ["diff", "--name-only", "-z", "--no-renames", sourceSha, releaseSha]).split("\0").filter(Boolean);
  if (paths.some((path) => !MANIFESTS.includes(path))) throw new Error("Prepared release may change only the three version manifests.");
  for (const [index, item] of source.manifests.entries()) {
    if (item.withoutVersion !== prepared.manifests[index].withoutVersion) throw new Error(`Prepared release changed non-version content in ${item.path}.`);
    const sourceMode = git(cwd, ["ls-tree", sourceSha, "--", item.path]).split(" ", 1)[0];
    const preparedMode = git(cwd, ["ls-tree", releaseSha, "--", item.path]).split(" ", 1)[0];
    if (sourceMode !== preparedMode) throw new Error(`Prepared release changed the mode of ${item.path}.`);
  }
  return { ...metadata, releaseSha };
}

export function checkPreparedCanvasRelease({ cwd = process.cwd() } = {}) {
  const root = cleanRoot(cwd);
  const releaseSha = commitSha(git(root, ["rev-parse", "HEAD"]).trim(), "HEAD");
  const metadata = trailersAt(root, releaseSha);
  if (metadata === undefined) throw new Error("HEAD is not a prepared Canvas release.");
  fetchCommits(root, [metadata.sourceSha, metadata.baseSha]);
  return validatePrepared(root, releaseSha, metadata);
}

function pushContext(env) {
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main") throw new Error("Release preparation requires a push to main.");
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const sourceSha = commitSha(env.GITHUB_SHA, "GITHUB_SHA"), baseSha = commitSha(event.before, "Push before");
  if (event.after !== sourceSha || event.ref !== env.GITHUB_REF || event.deleted === true || baseSha === sourceSha) throw new Error("Push event does not match the requested main source.");
  if (typeof env.GITHUB_REPOSITORY !== "string" || !/^[\w.-]+\/[\w.-]+$/u.test(env.GITHUB_REPOSITORY) || event.repository?.full_name !== env.GITHUB_REPOSITORY) {
    throw new Error("Push event must belong to the current repository.");
  }
  return { sourceSha, baseSha };
}

export function prepareCanvasRelease({ cwd = process.cwd(), env = process.env } = {}) {
  const context = pushContext(env);
  const root = cleanRoot(cwd);
  const { sourceSha, baseSha } = context;
  if (git(root, ["rev-parse", "HEAD"]).trim() !== sourceSha) throw new Error("Checkout must match the push source commit.");
  fetchCommits(root, [sourceSha, baseSha]);
  const sourceMetadata = trailersAt(root, sourceSha);
  let sourceRelease;
  if (sourceMetadata !== undefined) {
    fetchCommits(root, [sourceMetadata.sourceSha, sourceMetadata.baseSha]);
    sourceRelease = validatePrepared(root, sourceSha, sourceMetadata);
  }
  const source = manifestsAt(root, sourceSha), base = manifestsAt(root, baseSha);
  const version = sourceRelease?.version ?? releaseVersion(source.version, base.version);
  if (gitResult(root, ["merge-base", "--is-ancestor", baseSha, sourceSha]).status !== 0) throw new Error("Push before must be an ancestor of the source commit.");
  const superseded = (currentMain) => ({ ...context, version, status: "superseded", dispatchCi: false, currentMain });
  const reusable = (sha) => {
    fetchCommits(root, [sha]);
    const metadata = trailersAt(root, sha);
    if (metadata?.sourceSha !== sourceSha || metadata.baseSha !== baseSha) return undefined;
    return validatePrepared(root, sha, metadata);
  };
  let latest = remoteMain(root);
  if (latest !== sourceSha) {
    // Another preparation may have pushed successfully before its dispatch failed.
    const prepared = reusable(latest);
    return prepared === undefined ? superseded(latest) : { ...prepared, status: "reused", dispatchCi: true };
  }
  if (sourceRelease !== undefined) return { ...sourceRelease, status: "reused", dispatchCi: true };

  if (version !== source.version) {
    const bumped = spawnSync(process.execPath, [join(root, "scripts/canvas_version.mjs"), "patch"], { cwd: root, encoding: "utf8" });
    if (bumped.status !== 0) throw new Error("Canvas patch version preparation failed.");
  }
  const changes = git(root, ["status", "--porcelain=v1", "--untracked-files=normal"]).trimEnd().split("\n").filter(Boolean);
  if (changes.some((line) => !line.startsWith(" M ") || !MANIFESTS.includes(line.slice(3)))) throw new Error("Version preparation changed files outside the three manifests.");
  git(root, ["add", "--", ...MANIFESTS]);
  const message = `chore: prepare Canvas v${version}\n\nCanvas-Release-Source: ${sourceSha}\nCanvas-Release-Base: ${baseSha}\nCanvas-Release-Version: ${version}`;
  git(root, ["commit", "--allow-empty", "--no-gpg-sign", "-m", message], { env: { ...process.env,
    GIT_AUTHOR_NAME: BOT_NAME, GIT_AUTHOR_EMAIL: BOT_EMAIL, GIT_COMMITTER_NAME: BOT_NAME, GIT_COMMITTER_EMAIL: BOT_EMAIL,
  } });
  const releaseSha = commitSha(git(root, ["rev-parse", "HEAD"]).trim(), "Prepared HEAD");
  const prepared = validatePrepared(root, releaseSha, trailersAt(root, releaseSha));
  latest = remoteMain(root);
  if (latest !== sourceSha) return superseded(latest);
  const pushed = gitResult(root, ["push", "--porcelain", "origin", "HEAD:refs/heads/main"]);
  latest = remoteMain(root);
  if (latest === releaseSha) return { ...prepared, status: "prepared", dispatchCi: true };
  if (pushed.status !== 0 && latest === sourceSha) throw new Error("Could not push the prepared release. Check contents:write permission and main branch rules.");
  return superseded(latest);
}

function reportPreparation(result, env) {
  if (env.GITHUB_OUTPUT !== undefined) appendFileSync(env.GITHUB_OUTPUT, `release_sha=${result.releaseSha ?? ""}\nproduct_version=${result.version}\ndispatch_ci=${result.dispatchCi}\n`);
  const description = result.status === "superseded"
    ? `Canvas release skipped: source ${result.sourceSha} was superseded by main ${result.currentMain}.`
    : `Canvas v${result.version} ${result.status}: ${result.releaseSha} from source ${result.sourceSha} (push baseline ${result.baseSha}). CI dispatch is required.`;
  console.log(description);
  if (env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(env.GITHUB_STEP_SUMMARY, `${description}\n`);
}

if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [command, ...extra] = process.argv.slice(2);
    if (extra.length !== 0 || !["prepare", "check"].includes(command)) throw new Error("Usage: node scripts/prepare_canvas_release.mjs prepare|check");
    if (command === "prepare") reportPreparation(prepareCanvasRelease(), process.env);
    else {
      const result = checkPreparedCanvasRelease();
      console.log(`Canvas prepared release: ${result.version} (${result.releaseSha}).`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Canvas release preparation failed.");
    process.exitCode = 1;
  }
}
