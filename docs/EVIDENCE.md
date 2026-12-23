# Documentation and evidence lifecycle

The [README](../README.md) and its linked feature guides describe the supported
product. Plans, design discussions and acceptance records describe the version
and scope stated in each record; they do not establish that the current checkout
or a deployed release has passed those checks.

## Historical records

- [Main quality review: resolved issues](MAIN_QUALITY_RESOLVED.zh-CN.md) and
  [remaining observations](MAIN_QUALITY_REMAINING.zh-CN.md) cover the December
  2026 reviews through v1.4.115, including failed runs, follow-up criteria and
  verification limits. The earlier v1.4.72 records remain in both documents.
- [Original innovation proposal](archive/2026-07-16-innovation-plan.md): the
  July 2026 Skill-to-product proposal. Its repository layout and capability
  inventory predate this product monorepo.
- [Technical design](../DESIGN.md): retained at its original path because source
  contracts cite its sections. Implementation status is documented in current
  feature guides, not inferred from the design.
- A24/A25 contracts and convergence notes record earlier product decisions.
  [The A26 contract](A26_PRODUCT_CONTRACT.md) retains its stated precedence;
  its [discussion ledger](A26_200_ROUND_CONVERGENCE.md) is historical rationale.
- [Capability completion log](SPINE_CAPABILITY_COMPLETION_PLAN.md) and
  [dated specs and plans](superpowers/README.md) retain implementation history
  and unresolved items. Historical approval, completion, or deployment text is
  not authorization to perform a new action.
- [Windows 0.1.0 acceptance](DESKTOP_WINDOWS_RELEASE.md),
  [HTML Apps acceptance](HTML_APPS_ACCEPTANCE.md), and
  [Web/Mobile acceptance](WEB_MOBILE_PROTOTYPES_ACCEPTANCE.md) are historical
  reports. Use the README release flow and current platform guides for releases.

## Evidence storage

New machine-generated logs, snapshots, screenshots and exports go under ignored
`output/`, separated by scenario and run identifier. Record the source commit,
working-tree state or source hashes, environment, commands, timestamps, result,
and the exact scope of real services versus fixtures. Keep a failed or partial
result visibly distinct from a passing result.

An ignored local path is not a portable documentation attachment. Historical
paths whose files are not included are written as code, with their availability
stated explicitly. Do not invent replacement artifacts or upgrade an old test
result to a current acceptance claim. To share a new result, publish a sanitized
versioned artifact through the authorized verification/release process and link
its actual location; retain source identity and hashes with it. Local results
remain under ignored `output/` until explicitly cleaned. Do not rely on an
unpublished local directory as the only copy of shared release evidence.

The 52 local attachment paths in the two September prototype acceptance records
are absent from a clean checkout. Their old logs, screenshots and exports have
not been recreated by documentation cleanup. Reproduction starts with
[HTML Apps verification](HTML_APPS.md#verification) or
[Web/Mobile verification](WEB_MOBILE_PROTOTYPES.md#reproduce-verification).
Live model scripts require the accounts and services described there.

The small checked-in [July acceptance snapshots](../artifacts/a24-acceptance/README.md)
and [September visual evidence](evidence/commercial-design-assets/README.md)
remain historical records. The [interactive design showcase](examples/design-library-showcase.html)
also remains available: it is a useful referenced example, and there is no
replacement archive URL. Runtime asset sources, provenance and licenses remain
in the repository for reproducible generation and redistribution.

## Legacy restart comparison

The legacy HTTP harness is for a configured local development runtime whose
authentication and API match the harness. It is not a production release gate.
`run-checkpoint.ts` retains the old node-UI export expectations; use the current
feature verification above for native HTML Apps. `run-recovery.ts` generates and
keeps a diagram and reads the configured local PostgreSQL container; it changes
the selected test project and may call its configured model provider.

Checkpoint and recovery output now goes to `output/a26-acceptance/`. Restart
comparison requires an explicit target, project, artifact, revision and fresh
run ID. Select a kept diagram in an isolated test project, then, in PowerShell:

```powershell
$env:A26_BASE_URL = 'http://127.0.0.1:3300'
$env:A26_PROJECT_ID = '<test project ID>'
$env:A26_ARTIFACT_ID = '<kept diagram artifact ID>'
$env:A26_REVISION_ID = '<kept revision ID>'
$env:A26_RESTART_RUN_ID = [guid]::NewGuid().ToString()
pnpm exec tsx scripts/a24-acceptance/freeze-restart-baseline.ts
```

Stop and restart that test runtime using its normal process controls while
preserving its database; record the old/new process identity separately. Keep
the same environment values and then run:

```powershell
pnpm exec tsx scripts/a24-acceptance/run-restart-after.ts
```

Both commands use `output/a26-acceptance/<run ID>/`. Baseline creation refuses to
overwrite an existing run. Comparison rejects a different run, target, project,
artifact or revision. The baseline records hashes and identities, not a full
workspace dump. A passing comparison establishes that the recorded state was
read back unchanged; by itself it cannot prove that a process restart occurred.

The active renderer benchmark still uses `pnpm performance:canvas`, writes to
`output/performance/canvas/`, and also runs the 100-card resource measurement in
`output/performance/resource-canvas/`. The latter uses deterministic cached PNG
fixtures with the actual production Canvas component; it excludes cold rendering,
backend persistence and physical mobile devices. Both remain part of project
validation and report host measurements without claiming a dedicated-runner
performance budget pass. They are independent of these old
manual harnesses.

## Local link check

Run `node scripts/check_documentation_links.mjs` to check local Markdown file
links in the root documentation and `docs/`. It checks repository paths and
rejects links into transient output directories. It does not access remote URLs
or certify heading anchors, historical claims, or artifact contents.
