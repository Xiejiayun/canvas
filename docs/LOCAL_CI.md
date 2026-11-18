# Local Canvas CI

The GitHub application CI and existing-app release workflows are disabled.
Run the required checks locally and retain their
evidence with the pull request and release. A local receipt is evidence from a
trusted operator's machine, not a hosted CI attestation.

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
invocations from a receipt:

```sh
node scripts/prepare_artifacts.mjs --analyze-receipt output/local-ci/receipt.json
```

You can also prebuild or verify the compiled `@societas/poster-core`,
`@societas/poster-editor`, and `@societas/scene-editor` outputs against an
input/output SHA-256 cache stamp at `output/artifact-build-cache/stamp.json`:

```sh
node scripts/prepare_artifacts.mjs --prepare
```

Do **not** execute `postgres` (`test:postgres`) and `e2e` (`test:e2e`)
concurrently in the same working directory. Both scripts begin by running
`pnpm artifacts:prepare`, which writes compiled files into the same
`packages/*/dist/` directories and triggers pnpm's `syncInjectedDepsAfterScripts`
sync into shared injected workspace copies under `node_modules/.pnpm`; running
them in parallel in one checkout races on those shared outputs and injected
copies.

On Windows, a reader holding the existing receipt can temporarily prevent its
atomic replacement. The runner reports this and retries that rename up to 20
times with a 50 ms delay for `EPERM`, `EACCES`, or `EBUSY`. It does not rerun or
skip checks. Persistent failures still stop the run; the previous complete
receipt and the unsaved `.tmp` file remain available for diagnosis. A `.tmp`
file is not a successful receipt and must not be used to approve publication.

`pnpm verify` remains a shorter developer check and is not the release gate.
Run the complete gate again after committing any subsequent source change or
after a merge produces a different commit.

## What the evidence establishes

- PostgreSQL tests use a real database; browser E2E runs the real Product server
  and browser while using controlled account/model fixtures.
- These tests do not establish live Google OAuth, Copilot entitlement, or live
  model inference. Those require separately configured accounts.
- Renderer output is a `hosted-report` measurement. It does not claim that
  dedicated-runner performance budgets passed.
- Source CI does not build or scan Linux container images. Publication must also
  validate the exact Product and Browser Runner image digests, including their
  existing smoke checks and vulnerability policy. Follow [local publication](LOCAL_RELEASE.md).

Retain the receipt and complete stage logs together outside an ephemeral
checkout before pruning local output. Use [evidence retention](EVIDENCE.md) and
[generation deployment](GENERATION_DEPLOYMENT.md) for release records and drain /
rollback requirements.
