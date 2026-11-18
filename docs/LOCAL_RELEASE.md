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
$env:CANVAS_RELEASE_RECOVERY_POLICY = 'manual-data-recovery'
node scripts/local_release.mjs plan --receipt output/local-ci/receipt.json
```

Set `GOOGLE_ACCESS_RESTRICTED` explicitly to the intended policy. `true` requires
an existing allowlist; `false` removes allowlist settings from the new Product
template. Preserve the current policy unless a policy change is intended.
Never place OAuth secrets or database passwords in these inputs.

`CANVAS_RELEASE_RECOVERY_POLICY` defaults to `manual-data-recovery` and is bound
to the plan, build, and deployment evidence. Use this policy for the 1.1.8 native
artifact release: older binaries cannot interpret the new artifact kinds,
`restoreElements`, or repeated undo / redo history. Changing the policy after
planning invalidates the plan. `template-rollback` is available only when the
operator has established that the previous binary can safely use all schema and
data the new version may write; a database backup alone does not establish this.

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

The UI renderer smoke also runs the compiled Poster / Scene renderer with real
font and GLB resources, verifies six visual export formats and PDF page order,
and checks request integrity, cancellation, process cleanup and sandbox network
isolation. Its native renderer check requires a Linux non-root runtime; a
Windows development smoke does not satisfy this image gate.

Firefox sandbox verification requires the host kernel to expose
`/proc/<pid>/status`'s `Seccomp_filters` field (Linux 5.9 or newer). ACR workers
using Linux 5.4 cannot satisfy this check, even with a newer container image.
Treat that failure as a release blocker; do not disable the runtime sandbox
check or mark the image verified.

For such workers, prepare an authorized Linux Azure VM with Docker and a
compatible kernel, then set both values **before creating the plan**:

```powershell
$env:AZURE_IMAGE_VERIFICATION_VM = '<existing verification VM>'
$env:AZURE_IMAGE_VERIFICATION_RESOURCE_GROUP = '<verification VM resource group>'
```

The plan binds this VM's resource ID and unique VM ID in the selected
subscription. This mode keeps the first three smoke checks and both scanners in
ACR, which pushes candidate images only after those checks pass. The original
UI smoke script from the verified source commit then runs against the exact
Browser Runner digest on that VM. It retains the image's non-root user and
`tini`, uses `/app` and Docker's `--network none`, and has no host mounts or
published ports. The build remains ineligible for deployment until the VM
check and its owned-resource cleanup succeed.

The operator must authorize VM provisioning or system changes separately. The
release driver does not create VMs or install Docker. It uses a fresh managed
RunCommand and a protected, short-lived registry token, removes its temporary
authentication files, and records the source, wrapper, image, VM and attempt
identity. RunCommand's instance view contains only output tails, not a complete
log archive. Keep the verification VM available through deployment validation;
remove an authorized temporary VM only after the release or its recovery is
finished. Failed or timed-out verification remains a release blocker and needs
inspection before retrying with a new plan.

The build record binds the source, exact task, ACR run ID, and both immutable
image digests. A failed, incomplete, or changed record blocks deployment. If the
build is interrupted, inspect the recorded ACR run before creating a new plan;
do not fabricate a verified record or bypass a failed scanner/smoke check.
An interruption during queueing can leave an Azure run even when `build.json`
has no run ID. Check the private `azure-failure.log` and the registry's run
history before retrying; a missing local ID does not prove that nothing queued.

## Deploy and recover

```powershell
node scripts/local_release.mjs deploy --plan 'output/local-release/<id>/plan.json'
```

Deployment revalidates the local receipt, source, task, ACR result, image digests,
and unchanged production snapshot. It drains active generation and checks the
exact lease before changing secret references or the template. It verifies the
ready revision, complete candidate template/images, displayed version, health,
readiness, authentication configuration, and protected Copilot routes.

With `manual-data-recovery`, any failure after attempting the template PATCH
records `manual-recovery-required`, retains the current cloud state and local
evidence, and does not roll back the template or automatically resume generation.
Even a failed or timed-out PATCH may have started a process that migrated or wrote
data before readiness. Before touching Azure configuration or deciding on recovery,
you can run the read-only entry diagnostic `scripts/diagnose_production_entry.mjs`
(writing any report only outside the repository or to a Git-ignored path such as
`output/diagnostics/production-entry.json`) to classify unrouted 404s, 5xx/timeout
failures, or version/auth policy drift. Inspect the actual revision, transition,
images, database ledger and writes before choosing a forward fix or a reviewed data
recovery. The saved old template remains a recovery artifact, not proof it is safe
to run.

The generation lease lasts fifteen minutes and does not stop ordinary saves,
uploads, exports, or background workers. Keeping it after a failure is not a
durable maintenance mode or an all-writer pause. Before restoring data, stop all
Product processes and other clients that can write the Canvas schema, preserve
a separate copy of the failed database state, verify the backup and owner / ACL
restore procedure, and account for writes since the backup. Do not automatically
restore an old snapshot over newer user data. Do not drop a shared database or
use `DROP SCHEMA ... CASCADE` as a shortcut.
Use `scripts/verify_managed_recovery_plan.mjs` during managed database recovery
preflight and verification: `--verify-pause <pause.json>` rejects generation-drain-only
evidence and requires zero active writable replicas/workers/external writers/transactions/connections;
`--filter-toc <toc-file>` strips only `SCHEMA - canvas`, `COMMENT - SCHEMA canvas`,
and `ACL - SCHEMA canvas` while rejecting unsupported DDL or foreign schemas;
`--rewrite-timeouts <sql-file>` enforces and rewrites the four PG17 `SET *_timeout = 0;`
header statements to bounded `SET LOCAL` values (`60s` / `5s` / `60s` / `120s`) and rejects
any subsequent timeout override, `RESET ALL`, `set_config`, or role switch; and
`--verify-parity <before.json> <after.json>` verifies migration ledger, table row-count
and sorted SHA-256 content digest, sequence state, and optional namespace parity.
The [native artifact release and recovery notes](NATIVE_ARTIFACT_RELEASE.md)
record the actual owner permissions, source comparison limits, and rehearsed
namespace-preserving recovery for migrations 39–43.

With the explicitly selected `template-rollback` policy, a failed rollout may
restore the recorded previous template only while the current app still belongs
to this release. Rollback drains again, rechecks ownership, and verifies the
previous version and login policy. A newer revision or unexpected configuration
change stops automatic rollback. Successful deployments and failures before the
template PATCH retain the existing lease cleanup checks. See the
[generation protocol](GENERATION_DEPLOYMENT.md) for lease expiry and limitations.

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
