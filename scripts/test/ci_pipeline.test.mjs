import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import { createReleaseManifest, releaseArtifactName, resolveVerifiedCiRun, validateCiRun, validateReleaseManifest } from "../canvas_release.mjs";

const PREFLIGHT = ["quality", "tests", "postgres", "renderer-performance", "product-image", "browser-runner-image"];
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = (name) => parse(read(`.github/workflows/${name}.yml`));
const ci = workflow("ci");
const image = workflow("build-image");
const deploy = workflow("deploy-canvas");
const prepare = workflow("prepare-canvas-release");
const runText = (job) => (job.steps ?? []).map((step) => step.run ?? "").join("\n");
const evaluate = (expression, context) => runInNewContext(expression
  .replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/gu, "")
  .replace(/(steps|needs)\.([\w-]+)/gu, "$1['$2']"), context, { timeout: 1_000 });

function assertReleaseGraph(pipeline) {
  assert.equal(pipeline.concurrency, undefined, "A newer CI run must not cancel an active production update");
  assert.deepEqual([...pipeline.jobs.verify.needs].sort(), [...PREFLIGHT].sort(), "verify must include every preflight gate");
  assert.equal(evaluate(pipeline.jobs.verify.if, { always: () => true }), true);
  assert.equal(pipeline.jobs.deploy, undefined, "Deploy must have its own workflow result");
  for (const name of PREFLIGHT) {
    const job = pipeline.jobs[name];
    assert.equal(job.needs, "release-source", `${name} must wait for the prepared source gate, then run in parallel`);
    assert.notEqual(job["continue-on-error"], true, `${name} must remain required`);
    for (const step of job.steps ?? []) assert.notEqual(step["continue-on-error"], true);
  }
  for (const name of ["product", "browser-runner"]) {
    assert.equal(pipeline.jobs[`${name}-image`].uses, "./.github/workflows/build-image.yml");
    assert.equal(pipeline.jobs[`${name}-image`].with.image, name);
    const release = pipeline.jobs.verify.steps.find((step) => step.run?.includes("canvas_release.mjs create"));
    const key = name === "product" ? "PRODUCT_IMAGE" : "BROWSER_RUNNER_IMAGE";
    assert.equal(release.env[key], `\${{ needs.${name}-image.outputs.image }}`, "Release metadata must consume verified image outputs");
  }
}

test("CI retains every parallel required check while Deploy Canvas has an independent result", () => {
  assert.deepEqual(Object.keys(ci.on).sort(), ["pull_request", "workflow_dispatch"]);
  assert.equal(ci.on.workflow_dispatch.inputs.expected_source_sha.type, "string");
  assert.deepEqual(Object.keys(image.on), ["workflow_call"]);
  assert.deepEqual(Object.keys(deploy.on).sort(), ["workflow_dispatch", "workflow_run"]);
  assert.deepEqual(deploy.on.workflow_run, { workflows: ["CI"], types: ["completed"], branches: ["main"] });
  assert.deepEqual(Object.keys(deploy.on.workflow_dispatch.inputs).sort(), ["bootstrap_generation_drain", "ci_run_id"]);
  assert.equal(deploy.on.workflow_dispatch.inputs.ci_run_id.required, true);
  assert.equal(deploy.on.workflow_dispatch.inputs.ci_run_id.type, "string");
  assertReleaseGraph(ci);
});

test("only main pushes can prepare a version and explicitly dispatch its CI with write permissions", () => {
  assert.deepEqual(prepare.on, { push: { branches: ["main"] } });
  assert.deepEqual(prepare.permissions, { contents: "read" });
  assert.deepEqual(prepare.jobs.prepare.permissions, { contents: "write", actions: "write" });
  assert.deepEqual(prepare.jobs.prepare.concurrency, { group: "canvas-release-preparation", "cancel-in-progress": false });
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/1/merge"]) {
    assert.equal(evaluate(prepare.jobs.prepare.if, { github: { ref } }), ref === "refs/heads/main");
  }
  assert.equal(prepare.jobs.prepare.steps.find((step) => step.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 0);
  const version = prepare.jobs.prepare.steps.findIndex((step) => step.run === "node scripts/prepare_canvas_release.mjs prepare");
  const dispatch = prepare.jobs.prepare.steps.findIndex((step) => step.run?.includes("actions/workflows/ci.yml/dispatches"));
  assert.ok(version >= 0 && dispatch > version);
  const step = prepare.jobs.prepare.steps[dispatch];
  assert.equal(step.env.RELEASE_SHA, "${{ steps.version.outputs.release_sha }}");
  assert.ok(step.run.includes('-f ref=main -f "inputs[expected_source_sha]=$RELEASE_SHA" -F return_run_details=true'));
  assert.ok(step.run.includes("--jq '.workflow_run_id'"));
  assert.ok(step.run.includes('[[ "$run_id" =~ ^[1-9][0-9]*$ ]]'));
  assert.equal(prepare.jobs.prepare.outputs.ci_run_id, "${{ steps.ci.outputs.run_id }}");
  for (const dispatch_ci of ["true", "false", ""]) {
    assert.equal(evaluate(step.if, { steps: { version: { outputs: { dispatch_ci } } } }), dispatch_ci === "true");
  }
});

test("release deployment waits outside the preparation lock and dispatches only after its exact CI succeeds", () => {
  const job = prepare.jobs.deploy;
  assert.equal(job.needs, "prepare");
  assert.equal(job.concurrency, undefined, "Waiting for CI must not hold the version preparation lock");
  const maximumCiMinutes = ci.jobs["release-source"]["timeout-minutes"] + Math.max(...PREFLIGHT.map((name) => ci.jobs[name]["timeout-minutes"] ?? image.jobs.build["timeout-minutes"])) + ci.jobs.verify["timeout-minutes"];
  assert.ok(job["timeout-minutes"] > maximumCiMinutes, "Wait through the complete CI budget with room for job scheduling");
  assert.deepEqual(job.permissions, { contents: "read", actions: "write", checks: "read" });
  assert.equal(job.env.CI_RUN_ID, "${{ needs.prepare.outputs.ci_run_id }}");
  assert.equal(job.env.RELEASE_SHA, "${{ needs.prepare.outputs.release_sha }}");
  for (const ci_run_id of ["12345", ""]) {
    assert.equal(evaluate(job.if, { needs: { prepare: { outputs: { ci_run_id } } } }), ci_run_id !== "");
  }
  const [wait, dispatch] = job.steps;
  assert.ok(wait.run.includes('"$source" == "$RELEASE_SHA"'));
  assert.ok(wait.run.includes('gh run watch "$CI_RUN_ID" --repo "$GITHUB_REPOSITORY" --compact --exit-status'));
  assert.match(wait.run, /set -euo pipefail/u);
  assert.notEqual(wait["continue-on-error"], true);
  assert.equal(dispatch.if, undefined, "Deploy must retain GitHub's default successful-previous-steps condition");
  assert.match(dispatch.run, /set -euo pipefail/u);
  assert.ok(dispatch.run.includes('"$latest" != "$RELEASE_SHA"'));
  assert.ok(dispatch.run.indexOf('exit 0') < dispatch.run.indexOf('gh workflow run deploy-canvas.yml'));
  assert.ok(dispatch.run.includes('--ref main -f ci_run_id="$CI_RUN_ID"'));
});

test("release observation retries transient reads of the same CI run without accepting other failures", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-ci-watch-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const bash = process.platform === "win32"
    ? join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe")
    : "bash";
  const script = `
    gh() {
      if [[ "$*" == "api repos/example/canvas/actions/runs/471 --jq .head_sha" ]]; then echo "$SOURCE"; return; fi
      [[ "$*" == "run watch 471 --repo example/canvas --compact --exit-status --interval 30" ]] || exit 88
      echo "watch 471"
      if [[ "$result" == success ]]; then return 0; fi
      echo "$result" >&2
      return 1
    }
    sleep() { echo "delay $1"; read -r result; }
    read -r result
    ${prepare.jobs.deploy.steps[0].run}`;
  const observe = (results, source = "expected") => {
    const run = spawnSync(bash, ["--noprofile", "--norc", "-c", script], {
      cwd: directory, input: `${results.join("\n")}\n`, encoding: "utf8", timeout: 10_000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, RUNNER_TEMP: ".", GITHUB_REPOSITORY: "example/canvas", CI_RUN_ID: "471", RELEASE_SHA: "expected", SOURCE: source },
    });
    assert.ifError(run.error);
    return [run.status, ...run.stdout.split(/\r?\n/u).filter(line => /^(watch|delay) /u.test(line))];
  };
  const unavailable = "failed to get jobs: HTTP 503: temporarily unavailable";
  assert.deepEqual(observe(["success"], "other"), [1]);
  assert.deepEqual(observe(["success"]), [0, "watch 471"]);
  assert.deepEqual(observe([unavailable, "success"]), [0, "watch 471", "delay 10", "watch 471"]);
  assert.deepEqual(observe([unavailable, unavailable, unavailable, "success"]), [1, "watch 471", "delay 10", "watch 471", "delay 20", "watch 471"]);
  for (const failure of ["CI failed", "cancelled", "failed to get jobs: HTTP 403: denied"]) {
    assert.deepEqual(observe([unavailable, failure, "success"]), [1, "watch 471", "delay 10", "watch 471"]);
  }
});

test("a stale or unprepared dispatch cannot start any release job or cancel another source's checks", () => {
  const gate = ci.jobs["release-source"];
  assert.equal(gate.steps[0].env.EXPECTED_SOURCE_SHA, "${{ inputs.expected_source_sha }}");
  assert.ok(gate.steps[0].run.includes('"$EXPECTED_SOURCE_SHA" == "$GITHUB_SHA"'));
  assert.match(gate.steps[0].run, /\[a-f0-9\]\{40\}/u);
  assert.equal(gate.steps.find((step) => step.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 0);
  assert.match(runText(gate), /prepare_canvas_release\.mjs check/u);
  for (const [event_name, ref, result, expected] of [
    ["pull_request", "refs/pull/1/merge", "skipped", true],
    ["workflow_dispatch", "refs/heads/feature", "skipped", true],
    ["workflow_dispatch", "refs/heads/main", "success", true],
    ["workflow_dispatch", "refs/heads/main", "failure", false],
    ["workflow_dispatch", "refs/heads/main", "skipped", false],
    ["workflow_dispatch", "refs/heads/main", "cancelled", false],
  ]) {
    assert.equal(evaluate(gate.if, { github: { event_name, ref } }), event_name === "workflow_dispatch" && ref === "refs/heads/main");
    for (const name of PREFLIGHT) {
      for (const cancelled of [false, true]) {
        assert.equal(evaluate(ci.jobs[name].if, { cancelled: () => cancelled, github: { event_name, ref }, needs: { "release-source": { result } } }), expected && !cancelled, name);
      }
    }
  }
  for (const job of [ci.jobs.quality, ci.jobs.tests, ci.jobs.postgres, ci.jobs["renderer-performance"], image.jobs.build]) {
    assert.ok(job.concurrency.group.includes("github.event_name == 'workflow_dispatch' && github.sha || github.ref"));
  }
  assert.deepEqual(ci.permissions, { contents: "read" });
  assert.equal(ci.jobs["release-source"].permissions?.contents ?? ci.permissions.contents, "read");
});

test("the release graph rejects missing gates, unchecked image refs and cancellation of production", () => {
  const mutations = [
    (value) => { value.jobs.verify.needs = value.jobs.verify.needs.filter((name) => name !== "postgres"); },
    (value) => { value.jobs.deploy = { uses: "./.github/workflows/deploy-canvas.yml" }; },
    (value) => { value.jobs.verify.steps.find((step) => step.env?.PRODUCT_IMAGE).env.PRODUCT_IMAGE = "registry.azurecr.io/canvas-product:latest"; },
    (value) => { value.concurrency = { group: "ci-main", "cancel-in-progress": true }; },
    (value) => { value.jobs.tests["continue-on-error"] = true; },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(ci);
    mutate(changed);
    assert.throws(() => assertReleaseGraph(changed), assert.AssertionError);
  }
});

test("the actual aggregate script rejects failure, cancellation and skipped checks for every dependency", () => {
  const step = ci.jobs.verify.steps.find((value) => value.env?.RESULTS);
  assert.equal(step.env.RESULTS, "${{ toJSON(needs) }}");
  const script = step.run.match(/node --input-type=module <<'NODE'\r?\n([\s\S]+)\r?\nNODE/u)?.[1];
  assert.ok(script, "The aggregate gate must contain an executable Node script");
  const execute = (results) => spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
    env: { ...process.env, RESULTS: JSON.stringify(results) }, encoding: "utf8",
  });
  const successful = Object.fromEntries(PREFLIGHT.map((name) => [name, { result: "success" }]));
  assert.equal(execute(successful).status, 0);
  for (const name of PREFLIGHT) {
    for (const result of ["failure", "cancelled", "skipped"]) {
      const outcome = execute({ ...successful, [name]: { result } });
      assert.equal(outcome.status, 1, `${name}: ${result} must block the release`);
      assert.ok(outcome.stderr.includes(`${name}: ${result}`));
    }
  }
});

test("CI only publishes main push or manual images and never dispatches a deployment", () => {
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/42/merge"]) {
    for (const event_name of ["push", "pull_request", "workflow_dispatch"]) {
      for (const requested of [false, true]) {
        const context = { github: { ref, event_name } };
        const expected = ref === "refs/heads/main" && ["push", "workflow_dispatch"].includes(event_name);
        for (const name of ["product-image", "browser-runner-image"]) assert.equal(evaluate(ci.jobs[name].with.publish, context), expected);
        const publish = evaluate(image.jobs.build.env.PUBLISH_IMAGE, { ...context, inputs: { publish: requested } });
        assert.equal(publish, requested && ref === "refs/heads/main" && ["push", "workflow_dispatch"].includes(event_name));
      }
    }
  }
  assert.doesNotMatch(read(".github/workflows/ci.yml"), /deploy-canvas|bootstrap_generation_drain|workflow run|repository_dispatch/u);
});

test("Deploy accepts legacy main push completion and explicit prepared release deployment", () => {
  for (const event_name of ["workflow_run", "workflow_dispatch", "push", "pull_request"]) {
    for (const ref of ["refs/heads/main", "refs/heads/feature"]) {
      for (const event of ["push", "workflow_dispatch", "pull_request"]) {
        for (const conclusion of ["success", "failure", "cancelled", "skipped", null]) {
          for (const head_branch of ["main", "feature"]) {
            for (const full_name of ["owner/canvas", "fork/canvas"]) {
              const context = { github: { event_name, ref, repository: "owner/canvas", event: { workflow_run: { event, conclusion, head_branch, head_repository: { full_name } } } } };
              const expected = (event_name === "workflow_dispatch" && ref === "refs/heads/main") ||
                (event_name === "workflow_run" && event === "push" && conclusion === "success" && head_branch === "main" && full_name === "owner/canvas");
              assert.equal(evaluate(deploy.jobs.deploy.if, context), expected);
            }
          }
        }
      }
    }
  }
});

test("the release artifact is uploaded only after every validation and only for published main images", () => {
  const steps = ci.jobs.verify.steps;
  const gate = steps.findIndex((step) => step.env?.RESULTS);
  const create = steps.findIndex((step) => step.run?.includes("canvas_release.mjs create"));
  const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.ok(gate >= 0 && gate < create && create < upload);
  assert.equal(steps[upload].with.name, "canvas-release-${{ github.run_id }}-${{ github.run_attempt }}");
  assert.equal(steps[upload].with.path, "${{ runner.temp }}/canvas-release/release.json");
  assert.equal(steps[upload].with["if-no-files-found"], "error");
  assert.notEqual(steps[upload]["continue-on-error"], true);
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/42/merge"]) {
    for (const event_name of ["push", "pull_request", "workflow_dispatch"]) {
      for (const success of [false, true]) {
        for (const step of steps.slice(gate + 1)) {
          assert.equal(evaluate(step.if, { success: () => success, github: { ref, event_name } }), success && ref === "refs/heads/main" && ["push", "workflow_dispatch"].includes(event_name));
        }
      }
    }
  }
});

test("legacy generation bootstrap remains an explicit Deploy Canvas manual input", () => {
  const input = deploy.on.workflow_dispatch.inputs.bootstrap_generation_drain;
  assert.equal(input.type, "boolean");
  assert.equal(input.default, false);
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/42/merge"]) {
    for (const event_name of ["workflow_run", "workflow_dispatch"]) {
      for (const bootstrap of [false, true]) {
        const context = { github: { ref, event_name, event: { workflow_run: {} } }, inputs: { bootstrap_generation_drain: bootstrap } };
        const releaseAllowed = evaluate(deploy.jobs.deploy.if, context);
        for (const step of deploy.jobs.deploy.steps.filter((value) => value.env?.BOOTSTRAP_GENERATION_DRAIN)) {
          const enabled = evaluate(step.env.BOOTSTRAP_GENERATION_DRAIN, context);
          assert.equal(releaseAllowed && enabled, ref === "refs/heads/main" && event_name === "workflow_dispatch" && bootstrap);
        }
      }
    }
  }
  assert.equal(deploy.jobs.deploy.steps.filter((step) => step.env?.BOOTSTRAP_GENERATION_DRAIN).length, 2);
});

test("root verification scripts can import the product runtime's Copilot SDK version", async () => {
  const { CopilotClient } = await import("@github/copilot-sdk");
  assert.equal(typeof CopilotClient, "function");
  const runtime = JSON.parse(read("packages/product-runtime/package.json"));
  assert.equal(JSON.parse(read("package.json")).devDependencies["@github/copilot-sdk"], runtime.dependencies["@github/copilot-sdk"]);
});

test("root verification scripts can import the browser runner's Playwright version", async () => {
  const { chromium } = await import("playwright");
  assert.equal(typeof chromium.launch, "function");
  const runner = JSON.parse(read("apps/browser-runner/package.json"));
  assert.equal(JSON.parse(read("package.json")).devDependencies.playwright, runner.dependencies.playwright);
});

test("root verification scripts use the product runtime's PostgreSQL client and types", async () => {
  const { Pool } = await import("pg");
  assert.equal(typeof Pool, "function");
  const runtime = JSON.parse(read("packages/product-runtime/package.json"));
  const { devDependencies } = JSON.parse(read("package.json"));
  assert.equal(devDependencies.pg, runtime.dependencies.pg);
  assert.equal(devDependencies["@types/pg"], runtime.devDependencies["@types/pg"]);
});

test("root typecheck covers TypeScript acceptance scripts and workspace packages", async () => {
  const { typecheck } = JSON.parse(read("package.json")).scripts;
  assert.match(typecheck, /\btsc -p scripts\/tsconfig\.json\b/u);
  assert.match(typecheck, /pnpm --recursive --if-present run typecheck/u);
  const { default: ts } = await import("typescript");
  const directory = fileURLToPath(new URL("../", import.meta.url));
  const config = ts.parseJsonConfigFileContent(JSON.parse(read("scripts/tsconfig.json")), ts.sys, directory);
  assert.deepEqual(config.errors, []);
  assert.equal(config.options.strict, true);
  assert.equal(config.options.noEmit, true);
  const scripts = ts.sys.readDirectory(directory, [".ts"], ["**/node_modules/**"], ["**/*.ts"]);
  assert.deepEqual(config.fileNames.sort(), scripts.sort());
});

test("workspace verification is performed once and retains database, browser and performance coverage", () => {
  const scripts = Object.values(ci.jobs).map(runText).join("\n");
  for (const command of ["version:check", "lint", "typecheck", "test", "build"]) {
    assert.equal([...scripts.matchAll(new RegExp(`pnpm ${command}(?=\\s|$)`, "gu"))].length, 1, `${command} should run exactly once`);
  }
  assert.doesNotMatch(scripts, /pnpm verify/u);
  assert.match(runText(ci.jobs.postgres), /postgres\.contract\.test\.ts/u);
  for (const name of ["canvas-session", "personal-workspace", "personal-workspace-runtime", "generation-recovery"]) assert.ok(runText(ci.jobs.postgres).includes(`${name}.contract.test.ts`));
  assert.match(runText(ci.jobs["renderer-performance"]), /pnpm performance:canvas/u);
  assert.equal(ci.jobs.tests.steps.find((step) => step.with?.browsers).with.browsers, "chromium firefox");
  assert.equal(ci.jobs["renderer-performance"].steps.find((step) => step.with?.browsers).with.browsers, "chromium");
  const setup = parse(read(".github/actions/setup-workspace/action.yml"));
  assert.match(runText(setup.runs), /pnpm install --frozen-lockfile/u);
  assert.match(runText(setup.runs), /playwright install --with-deps/u);
  assert.match(runText(setup.runs), /setup_ci_chromium_sandbox\.sh/u);
  const script = JSON.parse(read("package.json")).scripts["test:ci"];
  assert.ok(script.includes("scripts/test/ci_pipeline.test.mjs"));
  assert.ok(script.includes("scripts/test/canvas_deployment.test.mjs"));
  assert.match(JSON.parse(read("package.json")).scripts.test, /pnpm test:ci/u);
});

test("one image build preserves release attestations and only exposes refs after packaged smoke checks", () => {
  const build = image.jobs.build;
  const builds = build.steps.filter((step) => step.uses?.startsWith("docker/build-push-action@"));
  assert.equal(builds.length, 1);
  const action = builds[0];
  for (const publish of [false, true]) {
    const context = { env: { PUBLISH_IMAGE: String(publish) } };
    assert.equal(evaluate(action.with.push, context), publish);
    assert.equal(evaluate(action.with.load, context), !publish);
    assert.equal(evaluate(action.with.provenance, context), publish ? "mode=max" : "false");
    assert.equal(evaluate(action.with.sbom, context), publish);
    for (const step of build.steps.filter((value) => value.uses?.startsWith("azure/login@") || value.id === "registry")) assert.equal(evaluate(step.if, context), publish);
    assert.equal(evaluate(build.steps.find((step) => step.id === "verified").if, context), publish);
  }
  const reference = build.steps.find((step) => step.id === "reference");
  assert.equal(reference.env.DIGEST, "${{ steps.image.outputs.digest }}");
  assert.ok(reference.run.includes('image="$REGISTRY/$IMAGE_NAME@$DIGEST"'));
  assert.ok(reference.run.includes('[[ "$DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]'));
  const verifiedIndex = build.steps.findIndex((step) => step.id === "verified");
  for (const script of ["scripts/verify_copilot_runtime.mjs", "apps/product/scripts/verify-server-bundle.mjs", "scripts/verify_diagram_renderer.mjs", "scripts/verify_ui_renderer.mjs"]) {
    const index = build.steps.findIndex((step) => step.run?.includes(script));
    assert.ok(index > build.steps.indexOf(reference) && index < verifiedIndex, `${script} must pass before publishing the output`);
    assert.notEqual(build.steps[index]["continue-on-error"], true);
    const selected = script.includes("renderer") ? "browser-runner" : "product";
    for (const name of ["product", "browser-runner"]) assert.equal(evaluate(build.steps[index].if, { inputs: { image: name } }), name === selected);
    assert.ok(Object.values(build.steps[index].env).includes("${{ steps.reference.outputs.image }}"));
  }
  assert.equal(build.steps[verifiedIndex].env.IMAGE, "${{ steps.reference.outputs.image }}");
  assert.equal(build.outputs.image, "${{ steps.verified.outputs.image }}");
  assert.equal(image.on.workflow_call.outputs.image.value, "${{ jobs.build.outputs.image }}");
});

test("only current main releases acquire production access and their rollback cannot be canceled by newer checks", () => {
  assert.equal(deploy.concurrency, undefined);
  assert.deepEqual(deploy.jobs.deploy.concurrency, { group: "canvas-production", "cancel-in-progress": false });
  for (const name of ["quality", "tests", "postgres", "renderer-performance"]) assert.equal(ci.jobs[name].concurrency["cancel-in-progress"], true);
  assert.equal(image.jobs.build.concurrency["cancel-in-progress"], true);
  const steps = deploy.jobs.deploy.steps;
  const current = steps.findIndex((step) => step.id === "current");
  const source = steps.findIndex((step) => step.id === "source");
  const checkout = steps.findIndex((step) => step.with?.ref);
  const images = steps.findIndex((step) => step.id === "images");
  const login = steps.findIndex((step) => step.uses?.startsWith("azure/login@"));
  assert.ok(source >= 0 && source < current && current < checkout && checkout < images && images < login);
  assert.equal(deploy.jobs.deploy.permissions.actions, "read");
  assert.equal(steps[source].env.CI_RUN_ID, "${{ github.event.workflow_run.id || inputs.ci_run_id }}");
  assert.equal(steps[checkout].with.ref, "${{ steps.source.outputs.source_sha }}");
  assert.equal(steps[images].env.CI_RUN_ID, "${{ steps.source.outputs.run_id }}");
  assert.equal(steps[images].env.RELEASE_ARTIFACT, "${{ steps.source.outputs.artifact_name }}");
  assert.match(steps[images].run, /gh run download "\$CI_RUN_ID" --repo "\$GITHUB_REPOSITORY" --name "\$RELEASE_ARTIFACT"/u);
  assert.match(steps[images].run, /canvas_release\.mjs verify/u);
  assert.equal(steps.find((step) => step.id === "release").env.PRODUCT_IMAGE, "${{ steps.images.outputs.product_image }}");
  assert.equal(steps.find((step) => step.id === "release").env.PRODUCT_VERSION, "${{ steps.images.outputs.product_version }}");
  assert.equal(steps.find((step) => step.id === "release").env.BROWSER_RUNNER_IMAGE, "${{ steps.images.outputs.browser_runner_image }}");
  assert.match(steps[current].run, /set -euo pipefail/u);
  assert.ok(steps[current].run.includes('gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main"'));
  assert.ok(steps[current].run.includes('"$latest" != "$SOURCE_SHA"'));
  assert.equal(steps[current].env.SOURCE_SHA, "${{ steps.source.outputs.source_sha }}");
  assert.doesNotMatch(read(".github/workflows/deploy-canvas.yml"), /github\.sha|GITHUB_SHA/u);
  for (const step of steps.slice(current + 1)) {
    assert.ok(step.if?.includes("steps.current.outputs.deploy == 'true'") || step.if?.includes("failure()"), `${step.name} must skip a superseded release`);
  }
  const rollbackDrain = steps.find((step) => step.id === "rollback-drain");
  assert.ok(rollbackDrain.if.includes("env.CANVAS_RELEASE_RECOVERY_POLICY == 'template-rollback'"));
  assert.ok(rollbackDrain.if.includes("steps.release.outcome == 'success'"));
  assert.ok(rollbackDrain.if.includes("steps.deploy.outcome == 'success' || steps.deploy.outcome == 'failure'"));
  const rollbackConfirm = steps.find((step) => step.id === "rollback-confirm");
  const rollback = steps.find((step) => step.id === "rollback");
  assert.ok(rollbackConfirm.if.includes("env.CANVAS_RELEASE_RECOVERY_POLICY == 'template-rollback'"));
  assert.ok(rollbackConfirm.if.includes("steps.rollback-drain.outcome == 'success'"));
  assert.ok(rollback.if.includes("env.CANVAS_RELEASE_RECOVERY_POLICY == 'template-rollback'"));
  assert.ok(rollback.if.includes("steps.rollback-confirm.outcome == 'success'"));
  assert.match(rollback.run, /canvas-rollback\.json/u);
  assert.equal(deploy.jobs.deploy.env.CANVAS_RELEASE_RECOVERY_POLICY, "${{ vars.CANVAS_RELEASE_RECOVERY_POLICY || 'manual-data-recovery' }}");
  const drain = steps.find((step) => step.id === "generation-drain");
  const confirm = steps.find((step) => step.name === "Confirm the generation lease before rollout");
  const cleanup = steps.find((step) => step.name === "Resume generation if the drained instance is still running");
  for (const currentRelease of ["true", "false"]) {
    const context = { always: () => true, failure: () => false, env: { CANVAS_RELEASE_RECOVERY_POLICY: "manual-data-recovery" }, steps: { current: { outputs: { deploy: currentRelease } }, "generation-drain": { outcome: "success" }, deploy: { outcome: "success" } } };
    for (const step of [drain, confirm, cleanup]) assert.equal(evaluate(step.if, context), currentRelease === "true");
  }
  for (const outcome of ["success", "failure", "cancelled", "skipped", ""]) {
    assert.equal(evaluate(cleanup.if, { always: () => true, failure: () => false, env: { CANVAS_RELEASE_RECOVERY_POLICY: "manual-data-recovery" }, steps: { current: { outputs: { deploy: "true" } }, "generation-drain": { outcome }, deploy: { outcome: "success" } } }), !["skipped", ""].includes(outcome));
  }
  assert.equal(evaluate(cleanup.if, { always: () => true, failure: () => true, env: { CANVAS_RELEASE_RECOVERY_POLICY: "manual-data-recovery" }, steps: { current: { outputs: { deploy: "true" } }, "generation-drain": { outcome: "success" }, deploy: { outcome: "success" } } }), false, "Manual recovery must preserve the drain lease after candidate deploy failure");
  assert.equal(evaluate(cleanup.if, { always: () => true, failure: () => true, env: { CANVAS_RELEASE_RECOVERY_POLICY: "template-rollback" }, steps: { current: { outputs: { deploy: "true" } }, "generation-drain": { outcome: "success" }, deploy: { outcome: "success" } } }), true);
  assert.equal(deploy.jobs.deploy["timeout-minutes"], 60, "Allow the drain and complete rollback while retaining per-step lease bounds");
  assert.doesNotMatch(runText(deploy.jobs.deploy), /pnpm (?:install|verify)|docker (?:build|pull|run)/u);
});

const SOURCE_SHA = "a".repeat(40);
const CI_RUN = {
  id: 12345, run_attempt: 2, path: ".github/workflows/ci.yml", event: "push",
  status: "completed", conclusion: "success", head_branch: "main", head_sha: SOURCE_SHA,
  repository: { id: 66, full_name: "owner/canvas" }, head_repository: { id: 66, full_name: "owner/canvas" },
};
const CI_CONTEXT = { repository: "owner/canvas", repositoryId: "66", runId: "12345", eventName: "workflow_dispatch" };
const IMAGES = {
  productVersion: JSON.parse(read("package.json")).version,
  productImage: `registry.azurecr.io/canvas-product@sha256:${"a".repeat(64)}`,
  browserRunnerImage: `registry.azurecr.io/canvas-browser-runner@sha256:${"b".repeat(64)}`,
};

test("CI lookup verifies the workflow, run, source repository, branch, SHA and successful completion", () => {
  assert.equal(validateCiRun(CI_RUN, CI_CONTEXT).sourceSha, SOURCE_SHA);
  assert.equal(validateCiRun({ ...CI_RUN, event: "workflow_dispatch" }, CI_CONTEXT).event, "workflow_dispatch");
  for (const patch of [
    { id: 12346 }, { run_attempt: 0 }, { head_sha: "main" },
    { path: ".github/workflows/deploy-canvas.yml" }, { head_branch: "feature" },
    { status: "in_progress" }, { conclusion: "failure" }, { conclusion: "cancelled" }, { conclusion: null },
    { event: "pull_request" }, { event: "pull_request_target" },
    { repository: { id: 67, full_name: "owner/canvas" } }, { repository: { id: 66, full_name: "fork/canvas" } },
    { head_repository: { id: 67, full_name: "owner/canvas" } }, { head_repository: { id: 66, full_name: "fork/canvas" } },
    { head_repository: null },
  ]) assert.throws(() => validateCiRun({ ...CI_RUN, ...patch }, CI_CONTEXT), Error, JSON.stringify(patch));
  assert.throws(() => validateCiRun(CI_RUN, { ...CI_CONTEXT, eventName: "pull_request" }), /Unsupported/u);
});

test("automatic deployment binds the triggering CI run attempt and SHA, including prepared dispatches", async () => {
  const context = { ...CI_CONTEXT, eventName: "workflow_run", eventRun: CI_RUN, apiUrl: "https://api.github.com", token: "test-token" };
  const source = await resolveVerifiedCiRun(context, async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/owner/canvas/actions/runs/12345/attempts/2");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return Response.json(CI_RUN);
  });
  assert.equal(source.runAttempt, "2");
  for (const patch of [
    { id: 999 }, { run_attempt: 1 }, { head_sha: "b".repeat(40) },
    { path: ".github/workflows/other.yml" }, { event: "workflow_dispatch" }, { head_branch: "feature" },
    { status: "in_progress" }, { conclusion: "failure" },
    { head_repository: { id: 67, full_name: "owner/canvas" } }, { head_repository: { id: 66, full_name: "fork/canvas" } },
  ]) assert.throws(() => validateCiRun(CI_RUN, { ...context, eventRun: { ...CI_RUN, ...patch } }), /triggering/u);
  const manual = { ...CI_RUN, event: "workflow_dispatch" };
  assert.equal(validateCiRun(manual, { ...context, eventRun: manual }).event, "workflow_dispatch");
  await assert.rejects(resolveVerifiedCiRun({ ...context, eventRun: { ...CI_RUN, run_attempt: undefined } }), /attempt/u);
});

test("manual deployment resolves the latest successful attempt and API errors fail closed", async () => {
  const context = { ...CI_CONTEXT, apiUrl: "https://api.github.com", token: "test-token" };
  const source = await resolveVerifiedCiRun(context, async (url) => {
    assert.equal(url, "https://api.github.com/repos/owner/canvas/actions/runs/12345");
    return Response.json({ ...CI_RUN, run_attempt: 3 });
  });
  assert.equal(source.runAttempt, "3");
  for (const status of [403, 404, 500]) await assert.rejects(resolveVerifiedCiRun(context, async () => new Response(null, { status })), new RegExp(`HTTP ${status}`, "u"));
  await assert.rejects(resolveVerifiedCiRun(context, async () => { throw new Error("fetch failed"); }), /fetch failed/u);
  await assert.rejects(resolveVerifiedCiRun(context, async () => Response.json({ ...CI_RUN, conclusion: "failure" })), /successful/u);
  await assert.rejects(resolveVerifiedCiRun({ ...context, runId: "../12345" }, async () => assert.fail("Invalid run IDs must not call the API")), /run ID/u);
});

test("release metadata preserves exact verified digests and rejects missing or mismatched artifacts", () => {
  const source = validateCiRun(CI_RUN, CI_CONTEXT);
  const release = createReleaseManifest(source, IMAGES);
  assert.equal(releaseArtifactName(source), "canvas-release-12345-2");
  assert.deepEqual(validateReleaseManifest(release, source, IMAGES.productVersion), { ...source, ...IMAGES });
  for (const key of Object.keys(source)) {
    assert.throws(() => validateReleaseManifest({ ...release, [key]: "different" }, source, IMAGES.productVersion), /does not match/u, key);
    const missing = { ...release };
    delete missing[key];
    assert.throws(() => validateReleaseManifest(missing, source, IMAGES.productVersion), /does not match/u, key);
  }
  for (const badImages of [
    { productImage: "registry.azurecr.io/canvas-product:latest" },
    { productImage: IMAGES.browserRunnerImage }, { productImage: "" },
    { browserRunnerImage: undefined }, { browserRunnerImage: `${IMAGES.browserRunnerImage}\nextra=value` },
    { browserRunnerImage: IMAGES.browserRunnerImage.replace("registry", "other") },
  ]) assert.throws(() => validateReleaseManifest({ ...release, ...badImages }, source, IMAGES.productVersion), /digest-pinned|one registry/u);
  assert.throws(() => validateReleaseManifest(undefined, source, IMAGES.productVersion), /does not match/u);
  for (const productVersion of [undefined, "", "1.01.0", "1.0", "1.0.0-beta"]) {
    assert.throws(() => createReleaseManifest(source, { ...IMAGES, productVersion }), /product version/u);
  }
  assert.throws(() => validateReleaseManifest(release, source, "9.0.0"), /version does not match/u);
  assert.throws(() => validateReleaseManifest({ ...release, productVersion: undefined }, source, IMAGES.productVersion), /version does not match/u);
});

test("the real release CLI writes CI metadata and consumes it without using the Deploy workflow SHA", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-release-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = validateCiRun(CI_RUN, CI_CONTEXT);
  const sourcePath = join(directory, "source.json");
  const manifestPath = join(directory, "artifact", "release.json");
  const outputPath = join(directory, "outputs");
  const env = {
    ...process.env, GITHUB_REPOSITORY: source.repository, GITHUB_REPOSITORY_ID: source.repositoryId,
    GITHUB_WORKFLOW_REF: `${source.repository}/${source.workflow}@refs/heads/main`, GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: source.runId, GITHUB_RUN_ATTEMPT: source.runAttempt, GITHUB_SHA: source.sourceSha, GITHUB_EVENT_NAME: source.event,
    GITHUB_OUTPUT: outputPath, PRODUCT_IMAGE: IMAGES.productImage, BROWSER_RUNNER_IMAGE: IMAGES.browserRunnerImage,
  };
  const execute = (args, overrides = {}) => spawnSync(process.execPath, ["scripts/canvas_release.mjs", ...args], { env: { ...env, ...overrides }, encoding: "utf8" });
  const created = execute(["create", manifestPath]);
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, "utf8")), { ...source, ...IMAGES });
  writeFileSync(sourcePath, JSON.stringify(source));
  const verified = execute(["verify", sourcePath, manifestPath], { GITHUB_SHA: "b".repeat(40), GITHUB_RUN_ID: "99999", GITHUB_RUN_ATTEMPT: "1" });
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(readFileSync(outputPath, "utf8"), `product_image=${IMAGES.productImage}\nbrowser_runner_image=${IMAGES.browserRunnerImage}\nproduct_version=${IMAGES.productVersion}\n`);
  for (const overrides of [{ GITHUB_REF: "refs/heads/feature" }, { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_WORKFLOW_REF: "owner/canvas/.github/workflows/other.yml@refs/heads/main" }]) {
    assert.equal(execute(["create", manifestPath], overrides).status, 1);
  }
  writeFileSync(manifestPath, JSON.stringify({ ...source, ...IMAGES, runAttempt: "1" }));
  const rejected = execute(["verify", sourcePath, manifestPath]);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /does not match/u);
  assert.equal(readFileSync(outputPath, "utf8"), `product_image=${IMAGES.productImage}\nbrowser_runner_image=${IMAGES.browserRunnerImage}\nproduct_version=${IMAGES.productVersion}\n`, "Rejected metadata must not emit image outputs");
  assert.equal(execute(["verify", sourcePath, join(directory, "missing.json")]).status, 1);
});
