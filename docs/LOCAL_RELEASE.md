# Publish Canvas from verified local source

This procedure uses local application CI and Azure ACR Tasks for Linux image
builds and image verification. It does not invoke GitHub Actions. A pull request,
local checks, image verification, merge, and deployment are separate states;
record the exact commit used for each. The operator selects the clean source
commit, including a reviewed PR branch when explicitly publishing that branch.

## Before publication

1. Establish the intended source and version. If production is newer or its
   source is unknown, resolve that difference first. The tool rejects equal or
   lower release versions; a numeric bump alone is not source reconciliation.
2. Run the complete [local CI](LOCAL_CI.md) from a clean commit. Keep its receipt
   and all hashed stage logs. Do not change branches, amend, merge, or modify
   source after that run; any such change requires a new complete run.
3. Sign into Azure with access to the configured existing subscription, app,
   registry, and their exec/build operations. Coordinate a single release
   window: no concurrent Azure portal changes or other deployment tools.

The saved plan is compared with the current app before build and rollout. A
local exclusive claim prevents repeated/concurrent deployment of the same plan.
The generation lease protects participating releases, but Azure Container Apps
does not provide a verified atomic compare-and-swap boundary in this tool.
Snapshot checks cannot exclude an unrelated external write between the final
read and PATCH. Coordinate external writers throughout rollout and rollback.

## Configure and plan

In the same shell/toolchain used for CI, set the exact target. These values are
configuration, not credentials:

```powershell
$env:AZURE_SUBSCRIPTION_ID = '<configured subscription UUID>'
$env:AZURE_RESOURCE_GROUP = '<existing resource group>'
$env:AZURE_CONTAINER_APP = '<existing app name>'
$env:AZURE_CONTAINER_REGISTRY = '<existing ACR name>'
$env:COPILOT_CLIENT_ID = '<configured OAuth application client ID>'
$env:CANVAS_ACCOUNT_ORIGIN = 'https://canvas.jeremyxie.com'
$env:GOOGLE_ACCESS_RESTRICTED = 'false'
node scripts/local_release.mjs plan --receipt output/local-ci/receipt.json
```

Set `GOOGLE_ACCESS_RESTRICTED` explicitly to the intended policy. `true` requires
an existing allowlist; `false` removes allowlist settings from the new Product
template. Preserve the current policy unless a policy change is intended.
Never place OAuth secrets or database passwords in these inputs.

`plan` performs read-only Azure and public endpoint checks. It saves the source
archive, exact original app snapshot, version, login policy, target, receipt
hash, and planned revision under a new ignored `output/local-release/<id>/`
directory. A plan does not publish an image or change the app. Its output prints
the precise `plan.json` path to use below. Keep the directory private: app
snapshots can contain operational configuration.

## Build and validate images

```powershell
node scripts/local_release.mjs build --plan 'output/local-release/<id>/plan.json'
```

The build context comes from `git archive` of the receipt's commit, excluding
untracked/ignored files. ACR Tasks builds both Linux images, executes the four
existing packaged smoke checks (Copilot runtime, server bundle, diagram renderer,
UI renderer), scans both with pinned Trivy, and publishes only after all steps
succeed. CRITICAL vulnerabilities, including unfixed findings, fail the gate.
Product CI remains local; container execution occurs in Azure.

The build record binds the source, exact task, ACR run ID, and both immutable
image digests. A failed, incomplete, or changed record blocks deployment. If the
build is interrupted, inspect the recorded ACR run before creating a new plan;
do not fabricate a verified record or bypass a failed scanner/smoke check.

## Deploy and recover

```powershell
node scripts/local_release.mjs deploy --plan 'output/local-release/<id>/plan.json'
```

Deployment revalidates the local receipt, source, task, ACR result, image digests,
and unchanged production snapshot. It drains active generation and checks the
exact lease before changing secret references or the template. It verifies the
ready revision, complete candidate template/images, displayed version, health,
readiness, authentication configuration, and protected Copilot routes.

A failed rollout may restore the recorded previous template only while the
current app still belongs to this release. Rollback drains again, rechecks
ownership, and verifies the previous version and login policy. A newer revision
or unexpected configuration change stops automatic rollback. Generation resumes
only after Azure confirms a stable state. See the [generation protocol](GENERATION_DEPLOYMENT.md)
for lease expiry and limitations.

The permanent deployment claim prevents automatic retries after interruption.
Inspect `deployment.json`, Azure provisioning state, revision, images, and lease
before proceeding. A `rollback-unconfirmed` result requires operator diagnosis;
do not overwrite the journal or remove the claim to force another attempt.
There is no legacy drain bypass in this entry point.

## Handoff evidence

Retain the PR link, local CI receipt/logs, `plan.json`, `build.json`, ACR logs and
run ID, both image digests, original snapshot, rollback template, and deployment
journal. Report the published commit/version/revision separately from PR merge
status. Public endpoint checks do not prove a user's live OAuth login, Copilot
entitlement, or a full live-model generation; report those separately when run.
