/* global URL, structuredClone */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";

const PREFLIGHT = ["quality", "tests", "postgres", "renderer-performance", "product-image", "browser-runner-image"];
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = (name) => parse(read(`.github/workflows/${name}.yml`));
const ci = workflow("ci");
const image = workflow("build-image");
const deploy = workflow("deploy-canvas");
const runText = (job) => (job.steps ?? []).map((step) => step.run ?? "").join("\n");
const evaluate = (expression, context) => runInNewContext(expression
  .replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/gu, "")
  .replace(/steps\.([\w-]+)/gu, "steps['$1']"), context, { timeout: 100 });

function assertReleaseGraph(pipeline) {
  assert.equal(pipeline.concurrency, undefined, "A newer CI run must not cancel an active production update");
  assert.deepEqual([...pipeline.jobs.verify.needs].sort(), [...PREFLIGHT].sort(), "verify must include every preflight gate");
  assert.equal(evaluate(pipeline.jobs.verify.if, { always: () => true }), true);
  assert.deepEqual([...pipeline.jobs.deploy.needs].sort(), ["browser-runner-image", "product-image", "verify"]);
  assert.equal(pipeline.jobs.deploy.uses, "./.github/workflows/deploy-canvas.yml");
  for (const name of PREFLIGHT) {
    const job = pipeline.jobs[name];
    assert.equal(job.needs, undefined, `${name} must run independently`);
    assert.notEqual(job["continue-on-error"], true, `${name} must remain required`);
    for (const step of job.steps ?? []) assert.notEqual(step["continue-on-error"], true);
  }
  for (const name of ["product", "browser-runner"]) {
    assert.equal(pipeline.jobs[`${name}-image`].uses, "./.github/workflows/build-image.yml");
    assert.equal(pipeline.jobs[`${name}-image`].with.image, name);
    assert.equal(pipeline.jobs.deploy.with[`${name}-image`], `\${{ needs.${name}-image.outputs.image }}`, "Deploy must consume verified image outputs");
  }
}

test("one CI entry point runs all preflight checks independently before the production gate", () => {
  assert.deepEqual(Object.keys(ci.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(ci.on.push.branches, ["main"]);
  assert.equal(ci.on.workflow_dispatch.inputs.deploy.default, false);
  assert.deepEqual(Object.keys(image.on), ["workflow_call"]);
  assert.deepEqual(Object.keys(deploy.on), ["workflow_call"]);
  assertReleaseGraph(ci);
});

test("the release graph rejects missing gates, unchecked image refs and cancellation of production", () => {
  const mutations = [
    (value) => { value.jobs.verify.needs = value.jobs.verify.needs.filter((name) => name !== "postgres"); },
    (value) => { value.jobs.deploy.needs = value.jobs.deploy.needs.filter((name) => name !== "verify"); },
    (value) => { value.jobs.deploy.with["product-image"] = "registry.azurecr.io/canvas-product:latest"; },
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

test("PRs and ordinary manual checks cannot publish images or deploy, even with main-like inputs", () => {
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/42/merge"]) {
    for (const event_name of ["push", "pull_request", "workflow_dispatch"]) {
      for (const requested of [false, true]) {
        const context = { github: { ref, event_name }, inputs: { deploy: requested } };
        const expected = ref === "refs/heads/main" && (event_name === "push" || (event_name === "workflow_dispatch" && requested));
        assert.equal(evaluate(ci.jobs.deploy.if, context), expected);
        for (const name of ["product-image", "browser-runner-image"]) assert.equal(evaluate(ci.jobs[name].with.publish, context), expected);
        const publish = evaluate(image.jobs.build.env.PUBLISH_IMAGE, { ...context, inputs: { publish: requested } });
        assert.equal(publish, requested && ref === "refs/heads/main" && ["push", "workflow_dispatch"].includes(event_name));
      }
    }
  }
});

test("legacy generation bootstrap is forwarded only for an explicitly requested manual release", () => {
  for (const input of [ci.on.workflow_dispatch.inputs.bootstrap_generation_drain, deploy.on.workflow_call.inputs.bootstrap_generation_drain]) {
    assert.equal(input.type, "boolean");
    assert.equal(input.default, false);
  }
  for (const ref of ["refs/heads/main", "refs/heads/feature", "refs/pull/42/merge"]) {
    for (const event_name of ["push", "pull_request", "workflow_dispatch"]) {
      for (const requested of [false, true]) {
        for (const bootstrap of [false, true]) {
          const context = { github: { ref, event_name }, inputs: { deploy: requested, bootstrap_generation_drain: bootstrap } };
          const forwarded = evaluate(ci.jobs.deploy.with.bootstrap_generation_drain, context);
          assert.equal(forwarded, event_name === "workflow_dispatch" && requested && bootstrap);
          const releaseAllowed = evaluate(ci.jobs.deploy.if, context);
          for (const step of deploy.jobs.deploy.steps.filter((value) => value.env?.BOOTSTRAP_GENERATION_DRAIN)) {
            const enabled = evaluate(step.env.BOOTSTRAP_GENERATION_DRAIN, { ...context, inputs: { bootstrap_generation_drain: forwarded } });
            assert.equal(releaseAllowed && enabled, ref === "refs/heads/main" && event_name === "workflow_dispatch" && requested && bootstrap);
          }
        }
      }
    }
  }
  assert.equal(deploy.jobs.deploy.steps.filter((step) => step.env?.BOOTSTRAP_GENERATION_DRAIN).length, 2);
});

test("workspace verification is performed once and retains database, browser and performance coverage", () => {
  const scripts = Object.values(ci.jobs).map(runText).join("\n");
  for (const command of ["version:check", "lint", "typecheck", "test", "build"]) {
    assert.equal([...scripts.matchAll(new RegExp(`pnpm ${command}(?=\\s|$)`, "gu"))].length, 1, `${command} should run exactly once`);
  }
  assert.doesNotMatch(scripts, /pnpm verify/u);
  assert.match(runText(ci.jobs.postgres), /postgres\.contract\.test\.ts/u);
  for (const name of ["canvas-session", "personal-workspace", "personal-workspace-runtime"]) assert.ok(runText(ci.jobs.postgres).includes(`${name}.contract.test.ts`));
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
  const login = steps.findIndex((step) => step.uses?.startsWith("azure/login@"));
  assert.ok(current >= 0 && current < login);
  assert.match(steps[current].run, /set -euo pipefail/u);
  assert.ok(steps[current].run.includes('gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main"'));
  assert.ok(steps[current].run.includes('"$latest" != "$GITHUB_SHA"'));
  for (const step of steps.slice(current + 1)) {
    assert.ok(step.if?.includes("steps.current.outputs.deploy == 'true'") || step.if?.includes("failure()"), `${step.name} must skip a superseded release`);
  }
  const rollbackDrain = steps.find((step) => step.id === "rollback-drain");
  assert.ok(rollbackDrain.if.includes("steps.release.outcome == 'success'"));
  assert.ok(rollbackDrain.if.includes("steps.deploy.outcome == 'success' || steps.deploy.outcome == 'failure'"));
  const rollbackConfirm = steps.find((step) => step.id === "rollback-confirm");
  const rollback = steps.find((step) => step.id === "rollback");
  assert.ok(rollbackConfirm.if.includes("steps.rollback-drain.outcome == 'success'"));
  assert.ok(rollback.if.includes("steps.rollback-confirm.outcome == 'success'"));
  assert.match(rollback.run, /canvas-rollback\.json/u);
  const drain = steps.find((step) => step.id === "generation-drain");
  const confirm = steps.find((step) => step.name === "Confirm the generation lease before rollout");
  const cleanup = steps.find((step) => step.name === "Resume generation if the drained instance is still running");
  for (const currentRelease of ["true", "false"]) {
    const context = { always: () => true, steps: { current: { outputs: { deploy: currentRelease } }, "generation-drain": { outcome: "success" } } };
    for (const step of [drain, confirm, cleanup]) assert.equal(evaluate(step.if, context), currentRelease === "true");
  }
  for (const outcome of ["success", "failure", "cancelled", "skipped", ""]) {
    assert.equal(evaluate(cleanup.if, { always: () => true, steps: { current: { outputs: { deploy: "true" } }, "generation-drain": { outcome } } }), !["skipped", ""].includes(outcome));
  }
  assert.equal(deploy.jobs.deploy["timeout-minutes"], 60, "Allow the drain and complete rollback while retaining per-step lease bounds");
  assert.doesNotMatch(runText(deploy.jobs.deploy), /pnpm (?:install|verify)|docker (?:build|pull|run)/u);
});
