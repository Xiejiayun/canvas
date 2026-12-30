# Local Canvas CI

[Hosted CI](../.github/workflows/ci.yml) runs on pull requests and on explicit
dispatch, including dispatch by [release preparation](../.github/workflows/prepare-canvas-release.yml)
after a push to `main`. It runs selected PostgreSQL contracts, not the full
local PostgreSQL and root E2E stages. See the [release flow](../README.md#release-flow)
before merging: a current verified release can deploy automatically.

[Local publication](LOCAL_RELEASE.md) requires the nine stages below and a
verified receipt for the exact clean commit. Keep the receipt and hashed logs
with the release evidence. Neither hosted CI nor a local receipt substitutes
for the other.

## Toolchain

Use Node.js 24+, Python 3.11+ available as `python`, and the exact pnpm version in
the root `packageManager` field (currently 10.33.0). Both the outer command and
nested workspace scripts must resolve that version. On Windows, a project-local
Corepack shim avoids changing a machine's global pnpm installation:

```powershell
New-Item -ItemType Directory -Force -Path output/toolchain/bin | Out-Null
corepack enable --install-directory output/toolchain/bin
$env:PATH = (Join-Path $PWD 'output/toolchain/bin') + ';' + $env:PATH
corepack pnpm --version
corepack pnpm exec pnpm --version
python --version
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @societas/browser-runner exec playwright install chromium firefox
```

Add an installed Python directory to this shell's PATH if needed. Linux browser
hosts may also require Playwright's `--with-deps` setup. Do not silently substitute
a different package manager or disable lockfile verification.

## Real PostgreSQL

By default, integration and browser persistence tests start PostgreSQL 16.14
through Testcontainers. This requires a working Docker daemon. An alternative is
an isolated native PostgreSQL 16 server on loopback. Set
`CANVAS_TEST_POSTGRES_ADMIN_URL` to its `postgres` maintenance database before
running the tests. The helper rejects remote hosts, other databases, and query
parameters. It also checks the actual server address and database after login.

Each test server request creates a random `canvas_test_…` database. Cleanup checks
its database OID and removes only that invocation's database. Existing server
roles are not modified. The test administrator must be allowed to create and
drop test databases. Use a disposable test instance, not a business database.

Windows x64 hosts can use the checked native lifecycle helper:

```powershell
npm install --prefix output/local-tools --no-save --ignore-scripts @embedded-postgres/windows-x64@16.14.0-beta.17
corepack pnpm postgres:setup
corepack pnpm postgres:start
$env:CANVAS_TEST_POSTGRES_ADMIN_URL = (Get-Content -LiteralPath output/local-postgres/state.json -Raw | ConvertFrom-Json).adminUrl
corepack pnpm postgres:status
```

This tools-only install is outside the workspace dependency graph. The helper
checks the package and binary versions, creates a private directory under
`output/local-postgres`, generates temporary credentials, and binds only to
`127.0.0.1`. It verifies the PID, executable, data directory, cluster identity,
and server start time before controlling the process. Do not copy its state file
into a PR or log. Stop the instance after testing with `pnpm postgres:stop`;
`pnpm postgres:start` reuses that same owned instance. There is no reset/delete
command; failed initialization is retained for inspection.

## Required gate

From a clean committed repository root:

```sh
corepack pnpm ci:local
corepack pnpm ci:verify
```

The driver runs frozen install, version consistency, repository-wide lint,
workspace type checks, all unit/contract tests, production builds, both full
PostgreSQL suites, renderer measurement, and browser E2E in order. Any failed
stage stops the run. There is no skip-stage or accept-failure publication mode.

The default `output/local-ci/receipt.json` records HEAD, branch, version, dirty
state, source and lockfile SHA-256, tool versions, stage commands, timestamps,
per-stage `durationMs`, top-level `totalDurationMs`, exit codes, and log hashes.
Logs are retained under `output/local-ci/runs/`.
Changed source during a run fails it. Publication verification also requires
the same clean commit, source bytes, lockfile, toolchain, and unmodified logs.
`--output` / `--receipt` may select another ignored output location.

To inspect per-stage timings, slowest stages, and repeated `artifacts:prepare`
invocations from a receipt (including fast-mode receipts):

```sh
node scripts/prepare_artifacts.mjs --analyze-receipt output/local-ci/receipt.json
```

`pnpm typecheck` checks the root TypeScript acceptance scripts as well as each
workspace package. To isolate script diagnostics after artifact preparation, run
`pnpm exec tsc -p scripts/tsconfig.json`. This does not run the scripts, connect
to PostgreSQL or call a live model.

### Cached artifact preparation

Workspace validation scripts (`typecheck`, `test`, `build`, `test:postgres`,
`performance:canvas`, `test:e2e`, and local dev/packaging scripts) invoke
`pnpm artifacts:prepare:cached` (`node scripts/prepare_artifacts.mjs --prepare`)
so repeated stages within a run skip redundant rebuilds of
`@societas/poster-core`, `@societas/poster-editor`, and `@societas/scene-editor`
when inputs and compiled outputs are unchanged.

- The cache stamp is written atomically to
  `output/artifact-build-cache/stamp.json` (git-ignored) and records both
  `inputsSha256` and `distSha256`.
- `inputsSha256` hashes raw bytes (including unstaged/untracked working-tree
  edits) of root manifests (`package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, `tsconfig.base.json`), the three compiled packages, and
  all transitive `workspace:*` dependencies (`packages/scene-core`,
  `packages/blob-store-contracts`, `packages/board-schema`), while ignoring
  generated directories (`dist`, `node_modules`, `.turbo`, `coverage`).
- Any source/config edit, missing or tampered `dist/` file, or corrupted stamp
  immediately invalidates the cache and triggers a full rebuild.
- To force an uncached rebuild at any time:
  - `pnpm artifacts:prepare` runs the direct uncached 3-package build (also used
    by container builds without `scripts/`).
  - `pnpm artifacts:prepare:force` forces a full rebuild and refreshes the cache
    stamp.
  - Setting `CANVAS_FORCE_ARTIFACTS_PREPARE=1` forces rebuilds through
    `pnpm artifacts:prepare:cached` (for example,
    `CANVAS_FORCE_ARTIFACTS_PREPARE=1 corepack pnpm ci:local`).

Do **not** execute `postgres` (`test:postgres`) and `e2e` (`test:e2e`)
concurrently in the same working directory. Both scripts begin by running
`pnpm artifacts:prepare:cached`, which on a cache miss writes compiled files
into the same `packages/*/dist/` directories and triggers pnpm's
`syncInjectedDepsAfterScripts` sync into shared injected workspace copies under
`node_modules/.pnpm`; running them in parallel in one checkout races on those
shared outputs and injected copies.

On Windows, a reader holding the existing receipt can temporarily prevent its
atomic replacement. The runner reports this and retries that rename up to 20
times with a 50 ms delay for `EPERM`, `EACCES`, or `EBUSY`. It does not rerun or
skip checks. Persistent failures still stop the run; the previous complete
receipt and the unsaved `.tmp` file remain available for diagnosis. A `.tmp`
file is not a successful receipt and must not be used to approve publication.

### Fast developer-feedback mode

For rapid local iteration without waiting on Docker/PostgreSQL, renderer
measurements, or browser E2E, run the fast developer-feedback mode:

```sh
corepack pnpm ci:fast
```

By default, `pnpm ci:fast` runs `version`, `lint`, `types`, `tests`, and `build`
with cached artifact preparation, and writes a separate receipt to
`output/local-ci/fast-receipt.json` (`schema: "canvas-local-ci-fast@1"`,
`releaseGateEligible: false`) so it never overwrites `output/local-ci/receipt.json`.
You can also scope a fast run to specific stages (executed in canonical order):

```sh
corepack pnpm ci:fast -- --stages lint,types
node scripts/local_ci.mjs fast --stages version,lint,tests
```

`pnpm ci:fast` and `pnpm verify` are developer-feedback checks only and are
**not** the release gate. `pnpm ci:verify` rejects `canvas-local-ci-fast@1`
receipts. Before merging or releasing, commit your changes and run the complete
9-stage `corepack pnpm ci:local` and `corepack pnpm ci:verify` gate again.

## What the evidence establishes

- PostgreSQL tests use a real database; browser E2E runs the real Product server
  and browser while using controlled account/model fixtures.
- These tests do not establish live Google OAuth, Copilot entitlement, or live
  model inference. Those require separately configured accounts.
- Renderer output is a `hosted-report` measurement. It does not claim that
  dedicated-runner performance budgets passed. The renderer publishes a new
  report only after Chromium and the preview server close. If shutdown fails,
  check the run’s `failure.json` for `cleanupErrors` and use the run ID to
  distinguish partial traces from the previous completed report.
- Source CI does not build or scan Linux container images. Publication must also
  validate the exact Product and Browser Runner image digests, including their
  existing smoke checks and vulnerability policy. Follow [local publication](LOCAL_RELEASE.md).

Retain the receipt and complete stage logs together outside an ephemeral
checkout before pruning local output. Use [evidence retention](EVIDENCE.md) and
[generation deployment](GENERATION_DEPLOYMENT.md) for release records and drain /
rollback requirements.
