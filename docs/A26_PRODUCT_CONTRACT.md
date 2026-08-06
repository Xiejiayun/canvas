# A26 Product Contract

Status: Freeze-0 frozen after independent blocker review on Saturday, July 18,
2026.

Deliberation input: `docs/A26_200_ROUND_CONVERGENCE.md`, containing 200 primary
rounds and 20 cross-challenge votes. That document is an immutable
decision-history ledger, not a second normative contract. This
`A26_PRODUCT_CONTRACT.md` is the sole normative Freeze-0 authority and
supersedes every earlier round or cross-vote where they conflict, including P0
naming, merge, offline, sharing, import, deployment, and scope decisions. Round
IDs may be cited as rationale, but implementation requirements, acceptance
manifests, and task contracts MUST cite a section of this Product Contract.
After freeze, implementation lanes may not reinterpret shared types,
persistence ownership, security boundaries, readiness, or P0 scope without
reopening this contract.

## 1. Product wedge

Canvas is a spatial product workspace for exploring multiple product directions
and safely Keep-ing the selected direction as a runnable React demo. Its
defensible mechanism is a selection-aware, candidate-first ChangeSet across
Prototype, CodeProject, Diagram, and conditional DataModel domains, with durable
lineage, trusted evidence, conflict handling, and atomic source-head advancement.

Canvas is not a generic whiteboard, opaque one-shot app builder, tiny IDE spread
across tiles, or promise of lossless visual/code round-tripping.

## 2. P0 user outcome

P0 is delivered through two sequential integration gates.

- **P0-A Runnable Truth:** one trusted Demo actor, one Project, one default
  branch, IntentBrief, one visually mature React/Vite/TypeScript CodeProject,
  versioned files, real local-isolated Preview, one selection-scoped candidate
  patch, trusted evidence, atomic Keep, PostgreSQL/runtime restart recovery, and
  reproducible ZIP.
- **P0-B Spatial Exploration:** begins only after independent P0-A green evidence
  and adds three variants, compare/promote/discard, branch review projections,
  DesignSystem candidate changes, and richer history.

Offline queue, branch merge, cross-user sharing, requirement traceability, and
persistent DataModel remain P1.

A new user can:

1. enter an outcome-oriented prompt and inspect/edit an IntentBrief;
2. choose Explore Prototype, Runnable Demo, or Promote Existing Prototype;
3. generate one visually mature React/Vite/TypeScript branch by default;
4. request and compare three named variants when exploring;
5. inspect a versioned file tree, diff, requirements, and design direction;
6. run the exact revision through a real local isolated Preview;
7. select a rendered region and propose a source-scoped candidate patch;
8. inspect functional, security, accessibility, responsive, and visual evidence;
9. Keep an atomic cross-artifact ChangeSet;
10. recover the Project after PostgreSQL and Preview restart;
11. restore/compare variants and export a reproducible secret-free ZIP; and
12. create a revision-pinned local review record/package for the trusted Demo actor.

No step may use fake Saved, fake Preview, client-only canonical state, hidden
manual repair, unversioned overwrite, silent binding drift, generic placeholder
content, or an unresolved visual blocker.

## 3. Durable domain boundaries

### 3.1 Artifact envelope

All Canvas-placeable artifacts share stable identity, Project, kind, immutable
revision history, provenance, capabilities, lineage, and placement reference.
Artifact identity records MUST NOT own a mutable active/current revision for A26.
`SolutionBranchHead` is the sole authority for active Spec, Code, future Data,
DesignSystem, and Requirement revisions. Existing
`prototype_artifact.current_revision_id` and
`PrototypeArtifactRecord.currentRevisionId` are cutover-only A25 fields; A26
writers MUST NOT advance or read them as canonical heads. Freeze-0 requires a
backfill, adapter cutover, and retirement test before branch implementation.
Kind bodies remain closed and validator-owned by their package.

P0 kinds:

- `PrototypeArtifact`: the existing `@societas/prototype-artifacts` authority for
  `ui`, `diagram`, and `blank` documents. `DiagramPrototypeDocument` remains the
  sole P0 durable Diagram document and store; Diagram is a product/selection
  domain, not a second artifact database authority;
- `CodeProjectArtifact`: normalized executable source tree and manifest;
- `DataModelArtifact`: a frozen extension contract only. P0 does not create
  persistent schemas, migrations, seeds, or `dataRevision` heads; static/mock
  data remains CodeProject source. The first release enabling DataModel must run
  staged migration activation successfully before a final transaction advances
  DataModel and SolutionBranch heads.

P0 MUST NOT create a second Diagram package, table, validator authority, or
current-head store. Future separation requires an explicit migration and adapter.

`DesignSystemRevision` is a Project-level versioned Resource, not a default
Canvas artifact. It may be projected through a reference tile or management view.

This is a pre-release contract migration. New canonical kind names and validators
replace the A25 demo-only Prototype encoding; implementation must not dual-write
old and new contracts or preserve misleading compatibility aliases. Existing
local Demo data may be migrated once or reset with an explicit receipt.

### 3.2 Solution branch

`SolutionBranchHead` is the consistency aggregate. It pins the active Spec,
Code, DesignSystem, and Requirement-set revisions plus parent and monotonic
sequence. P0 branch heads never contain a Data revision. Branch creation is
lightweight and shares immutable content.
P0-B supports create, compare, promote, and discard. Promote changes the active
head without deleting alternatives. Combining branch contents and producing a
`MergeCandidate` are P1. Every P0 revision therefore has exactly zero or one
`parentRevisionId`; branch combination is unsupported and MUST NOT be encoded as
a single-parent edit. Multi-parent provenance is introduced only with the P1
merge contract.

### 3.3 Code revision

`CodeProjectRevision` owns:

- normalized paths and modes;
- content-addressed text/binary blobs;
- tree and manifest hashes;
- package manager, runtime/toolchain versions and image digest;
- dependency manifest and lockfile;
- named entrypoints and runtime capability classification;
- environment schema containing names/types only;
- asset/provenance references; and
- parent revision and immutable creation provenance.

The Intent compiler output mode is named `Promote Existing Prototype`.
Promotion accepts only an existing Canvas Prototype revision in P0. If no
eligible Prototype revision exists, the option is disabled. Repository URLs,
ZIP uploads, arbitrary source trees, and Git imports return `planned` and never
enter the promotion path.

Build bundles, source indexes, selection handles, screenshots, diagnostics,
captures, and ZIP files are derived revision/attempt-scoped outputs.

### 3.3.1 Code blob persistence

`BlobStorePort` is the only canonical blob authority and supports explicit
classes `source`, `derived`, and `evidence`. P0 uses a PostgreSQL-backed
content-addressed adapter for bounded blobs; local filesystem and executor
workspace are never canonical. Candidate creation stages hash-verified,
Project-authorized immutable source blobs before Apply. The Keep UoW may
reference only existing staged blobs. Failed/rejected candidates leave
reclaimable staged blobs; retention-aware GC deletes only unreferenced blobs
after a grace period.

Only `source` blobs participate in CodeProject tree truth. `derived` and
`evidence` blobs remain immutable, Project-authorized, revision/Attempt/policy
scoped, content-hashed, and retention-classified. Evidence referenced by a Kept
revision or acceptance manifest MUST remain available for its audit-retention
period and cannot be collected as disposable Preview cache. Expired Preview
caches may be deleted and rebuilt. Reads verify class, hash, Project
authorization, media type, size, scope, and retention state. Object storage is a
later adapter behind the same port. No lane may store canonical CodeProject
files or durable evidence in a worktree, browser storage, executor filesystem,
or Git.

### 3.4 Binding model

Bindings, not source maps or DOM IDs, are canonical. A binding pins Spec and Code
revisions, semantic owner (`spec`, `code`, or `shared`), symbol fingerprint, and
state (`clean`, `drifted`, `unmapped`, or `conflicted`). Source indexes are
rebuildable. Preview selection handles are signed, opaque, revision/attempt-
scoped, expiring derivatives.

### 3.5 Project and session

Project owns durable domain truth, membership, default branch, context, and
Resources. WorkSession owns interaction continuity only: Project/branch,
conversation thread, last viewport/selection, actor, and activity. Home lists real
Projects and may expose recent Sessions; it never substitutes Session identity for
Project identity.

P0 is single trusted Demo-actor only. Membership, cross-user approval
enforcement, public/private review links, and anonymous access are contract-only
and not user-visible until an authentication/authorization slice ships.

## 4. ChangeSet and Keep

### 4.0 Draft change lifecycle

Direct user edits and agent proposals append immutable `CandidateRevision`s
inside a durable PostgreSQL `DraftChangeSet`; they never mutate Kept revisions
or exist only in client memory. `Saved Draft` means the CandidateRevision and
its base/read/write metadata are committed in PostgreSQL. A failed or unconfirmed
server write MUST NOT display Saved. Refresh and PostgreSQL/runtime restart
recover the latest durable Draft revision.

`Prepare review` seals exactly one CandidateRevision and computes its immutable
candidate/policy/evidence digest. A sealed revision cannot be mutated; later
edits append a new CandidateRevision and invalidate prior evidence and approval.
Keep may Apply only a sealed revision whose base and evidence remain valid.

Agents and visual tools never write Kept source heads directly. A
`ChangeSetCandidate` records:

- base SolutionBranchHead and read/write sets;
- selected entities and requirement references;
- typed Spec, Code, DesignSystem, and optional placement deltas;
- deterministic file operations with expected/result hashes;
- declared and actual writes plus allowed derived side effects;
- preview, diagnostic, build, test, responsive, accessibility, security, and visual evidence;
- risk, known limitations, explanation, and rollback/recovery path; and
- immutable candidate/policy/evidence digest.

Unexpected writes block readiness. Rebase creates a new candidate and evidence;
the old proposal remains reviewable but cannot Apply. Approval binds immutable
digest, scope, policy, reviewer role, conditions, and expiry.

Keep uses one PostgreSQL unit of work to advance P0 Spec/Code/DesignSystem
revisions, SolutionBranchHead, placement transaction, apply idempotency, approval
refs, and outbox. Build, Preview, and future Release are post-commit attempts
triggered by outbox. Their failure does not roll back Kept source and cannot claim
Ready. Persistent DataModel/migration execution is not a P0 delta or side effect.

### 4.1 Status and evidence authority

Generic `Ready` is forbidden in domain contracts. Use distinct closed states:
`CandidateStatus` (`draft`, `evaluating`, `ready_for_review`, `blocked`,
`applied`, `rejected`, `expired`), `RuntimeAttemptStatus` from Section 6.1,
`GenerationStatus`, and future `ReleaseStatus`. UI labels MUST name the subject.

Only a server-issued `EvidenceReceipt` from a registered trusted executor or
evaluator may satisfy a hard gate. A receipt pins subject revision, Attempt,
policy/evaluator/tool digest, input/output hashes, result, issuer, issued time,
and expiry. Agent narrative, client events, screenshots without receipt lineage,
and raw logs are untrusted explanations only.

## 5. Agent execution

The lifecycle is:

`Generation -> AgentRun[] -> Attempt[] -> CandidateSet[]`.

- Generation owns original prompt reference, accepted IntentBrief revision,
  scope, output mode, and base branch head.
- AgentRun owns one provider-neutral GenerationRecipe and provider execution.
- Attempt owns a concrete infrastructure execution/retry.
- CandidateSet owns proposal outputs.

GenerationRecipe pins IntentBrief, ProjectContext projection, schemas,
DesignSystem, references, constraints, rubric, tool capabilities, and budgets.
Provider-specific prompt compilation is derived provenance with adapter
conformance and loss reporting; it is not canonical.

AgentRun uses an authorized phase DAG such as interpret, spec, code, build, test,
render, critique, repair, and package. Nodes have explicit inputs, outputs,
capabilities, dependencies, budgets, and idempotency. Providers cannot add an
unauthorized phase such as Deploy.

Agent authority is task/attempt-scoped. It may read projected context, propose
within declared artifacts, run a named executor policy, or request availability
of a named secret binding. It cannot expand its scope, read omitted artifacts,
retrieve secret values, or Apply canonical heads.

## 6. Runtime, Preview, and Release

### 6.1 Executor

`ExecutorPort` accepts only revision and policy references and returns
attempt-scoped events/outputs. P0 implements `LocalIsolatedExecutor` with the
assurance label `demo-local`; it must truly install, build, and start with
OS-enforced isolation, but it is not a multi-tenant production claim.

The P0 adapter uses a Linux Docker container, not a raw host child process. It
runs non-root with a read-only root/source mount, a bounded ephemeral writable
layer, `--network none` by default, CPU/memory/PID/time/output limits, no Docker
socket, no host credential mounts, and explicit cleanup. Preview is exposed from
a distinct localhost origin/port through a controlled host proxy; the container
never receives editor cookies or ambient host environment variables.
If every required control cannot be enforced, executable Preview is unavailable
and MUST NOT degrade to an unisolated run; the structured result is
`executor_policy_unavailable`.

Required local policy:

- read-only materialized source plus ephemeral writable workspace;
- allowlisted captured outputs and cleanup receipt;
- pinned golden React/Vite/TypeScript/pnpm toolchain;
- dependency allowlist, reviewed manifest/lockfile changes, and a verified pnpm
  offline store baked into the pinned executor image;
- unprivileged process, CPU/memory/time/process/file/output quotas;
- outbound network denied by default; and
- non-secret environment configuration only.

Dependency installation runs `pnpm install --offline --frozen-lockfile` against
the image-baked verified store. The executor MUST NOT contact a package registry
or relax the lockfile. If any locked package or integrity entry is absent, the
Attempt fails with `dependency_not_available_offline`; registry traffic remains
zero and executable Preview is unavailable for that revision.

`SecretBindingRef` and injection ports may be frozen for forward compatibility,
but the `demo-local` executor implements zero secret bindings. Any Project that
requires a secret is `unsupported/planned` before build. Secret injection becomes
P1 only with a reviewed server-side store, scoped delivery, redaction, revocation,
and taint tests.

RuntimeAttempt truth is server-owned and event-reconstructable: queued,
preparing, installing, building, starting, ready, degraded, failed, stopped, or
expired. Retry creates a new Attempt and late events cannot overwrite it.

Every `RuntimeEvent` carries Attempt ID, executor fencing token, monotonic
per-Attempt sequence, phase, `observedAt`, and a deterministic event/payload
hash. Projection accepts only the current fencing token and exact next sequence,
or an idempotent duplicate with the same hash. Stale-token events, regressions,
sequence gaps, reordered events, and conflicting duplicate payloads are rejected
or quarantined and cannot change the current projection. Terminal Attempt states
are immutable.

### 6.2 Preview isolation

Executable Preview uses a separate origin, strict CSP/sandbox, no editor
credentials, and a versioned bounded bridge. Messages contain protocol, Attempt,
revision, request, nonce, origin, and capability checks. Only handshake,
viewport, selection handle, diagnostic, and reload classes are allowed.

Preview header must state Design Preview or Code Preview, exact source revision,
entrypoint, viewport, lifecycle, and executor assurance. `srcDoc`, stale capture,
stopped runtime, and live code must never share one ambiguous label.

### 6.3 Release

Preview and Release contracts are frozen separately. P0 implements local Preview
and reproducible ZIP only. Managed/static Release begins in P1 and only from a
Kept revision plus green trusted evidence, explicit environment/access/domain,
secret binding, observability, and rollback configuration.

## 7. Design intelligence and visual quality

Visual quality is not a prose prompt. The versioned system is:

`ProjectContextRevision + IntentBriefRevision + DesignSystemRevision +
GenerationRecipe + ComponentRegistry + EvaluationRun`.

IntentBrief preserves the immutable original prompt and marks confirmed versus
inferred audience, task, pages/routes, content/data assumptions, platform,
constraints, and visual direction. High-impact business assumptions require
confirmation; low-risk visual defaults may come from policy.

DesignSystemRevision includes semantic color, typography, spacing, radius,
surface/elevation, motion, icon, density, component guidance, examples, and
anti-examples. The system prompt must select and declare an art direction rather
than defaulting to generic gradients, glassmorphism, excessive cards/radii,
random icons, or template sameness.

Generation follows: interpret brief -> choose art direction -> define tokens ->
compose -> implement -> render -> critique -> bounded patch. Ready visual Drafts
require rendered screenshot evidence, not source-only claims.

Evaluation is non-compensatory:

- deterministic hard gates: overflow/overlap, required states/viewports,
  accessible name/focus, contrast, token drift, functional and security results;
- a versioned evidence-linked soft rubric with written anchor examples for every
  dimension and score band, a pinned evaluator, and a calibration corpus. The
  80-average/70-minimum threshold becomes blocking only after the evaluator
  reproduces the frozen corpus within documented tolerance. Until calibration
  passes, model scores are advisory and P0 visual acceptance requires an
  independent human `pass/no-blocker` decision. A model score never independently
  approves or rejects a hard gate; and
- independent human review for P0 visual acceptance or explicit owned/reasoned/expiring soft waiver.

No aesthetic score may compensate for functional, security, accessibility, or
responsive failure. Secret, origin, and security gates are non-waivable.

## 8. Product experience

- Home lists durable Projects, recent WorkSessions, real activity/state, search,
  archive, and one restrained outcome composer.
- The Canvas default remains visually quiet and spatial; CodeProject tiles show
  preview/capture, branch, entrypoint/device, runtime truth, Draft/Kept state, and
  minimal actions, never a full IDE.
- Focus mode is reversible and lazy-loaded: semantic file tree, revision-aware
  editor/diff, Preview, diagnostics/logs, Agent/history, and version context.
- Diff is the default AI trust surface and pairs file hunks with rendered
  before/after, affected requirements/nodes, and touched/untouched guarantees.
- Responsive Preview uses exact CSS-pixel presets/free resize and the same
  viewport dimensions as automated evidence.
- Critical surfaces expose normal, loading, empty, partial, error, offline,
  permission-denied, and success states where applicable.
- Keep summarizes requirements, branch, visual direction, files/data, gates,
  evidence, known limitations, and rollback before advancing heads.
- Undo, Restore, RevertChangeSet, and RollbackRelease are distinct append-only
  commands and labels.
- Artifact Restore accepts one immutable historical revision plus the exact
  expected current head. It appends a kept child revision whose document and
  content hash exactly match the source, records `restoredFromRevisionId`, and
  atomically repins every placement of that artifact on the Canvas. The source,
  current head, and all intermediate revisions remain immutable. Exact retries
  are write-free; stale heads, current-source requests, unplaced artifacts,
  cross-Project/artifact sources, or Board conflicts return a visible conflict
  instead of overwriting collaborator state.

## 9. Future offline behavior (P1)

P1 may queue schema-valid Draft Spec/placement operations and deterministic file
patches only when required base blobs are cached. Queued commands retain command,
idempotency, Project/branch, base revision, dependency, and typed payload. Their
state is `queued-local`, never Saved. Reconnect submits them in order and pauses
dependent commands at the first conflict. AgentRun, build, Preview, Keep, and
Deploy are unavailable offline and are never simulated.

## 10. Acceptance matrix

### 10.1 Screenshot evidence

Core states at 1440×900:

- Home empty/history;
- Canvas empty/populated;
- Prototype tile/focus;
- CodeProject tile and focused workbench;
- Design Preview and live Code Preview;
- Generation/build progress;
- diagnostics failure;
- three-branch comparison;
- ChangeSet diff/Keep; and
- restored history.

Home, Canvas, Preview, and generated app also cover 1920×1080 and 390×844.
Generated normal/loading/empty/error states cover 390 and 1440. Every screenshot
pins build, revision, viewport, state, and blocker annotations.
At 390×844, Canvas evidence covers review/Preview navigation only; full
spatial/code editing is not a P0 mobile requirement.

### 10.2 Performance budgets

Performance evidence pins production build, browser/version, viewport,
hardware/OS, fixture hash, warm/cold state, sample count (minimum 20 for p95),
trace artifact, and percentile calculation. Deliberate observation waits are
excluded from latency. Canvas animation uses frame-interval and dropped-frame
metrics, not a single action wall clock. The same fixture is measured twice and
the trace must permit recalculation.

The repository Canvas gate uses a loopback-only optimized acceptance build and
records two independent cohorts, verified visual feedback, raw equal-weight
samples, and a lightweight `blink.user_timing` trace covering every measured
sample. Separate main-thread/Paint traces replay two samples per interaction for
diagnosis only and MUST NOT be substituted into the measured percentiles.
Every diagnostic replay trace MUST independently contain its unique interaction
and iteration input/feedback pair plus RunTask and Paint evidence; aggregate event
counts cannot substitute for per-trace completeness. External target overrides
are rejected, and evidence records the freshly built local acceptance bundle as
its `targetSource`. All artifacts are hash-bound.

Local and GitHub-hosted runs default to `hosted-report`; GitHub-hosted runners
MUST NOT claim authority for the absolute frame budget. `dedicated-hard-gate`
must be explicitly requested from a clean worktree and is accepted only when the
observed hardware profile matches
`canvas-performance-win-epyc7763-16c`: Windows `win32`/`x64`, AMD EPYC 7763,
16 logical cores; an arbitrary environment-provided runner name is insufficient.
Branch protection remains an operator-owned release control.

- Home input and primary feedback: p95 <= 50 ms.
- Canvas select/zoom/pan response: p95 <= 100 ms.
- Drag/pan animation: frame interval p95 <= 20 ms, dropped-frame ratio < 5%, and
  no main-thread task > 50 ms on the frozen 10-artifact/500-object fixture.
- File tree selection/editor input: p95 <= 50 ms.
- Focus shell first visual <= 500 ms; heavy panes <= 1500 ms.
- Durable placeholder <= 300 ms.
- Hot patch to Preview feedback target <= 3 seconds.
- Golden cold build to Ready target <= 20 seconds on the documented Demo machine.
- Cached branch comparison <= 1 second; uncached target <= 5 seconds.

Hard interaction budget failures block. Journey targets may report Degraded only
with truthful staged feedback and never fake Ready.

### 10.3 Required evidence domains

- closed runtime validators and error taxonomy;
- DraftChangeSet durability across refresh/restart, immutable sealed revisions,
  and server-rejected writes that never display Saved;
- PostgreSQL contract/UoW/idempotency/restart tests;
- source/derived/evidence blob authorization, hash, retention, rebuild, and GC
  tests, including durable Kept evidence after executor cleanup;
- Generation/Run/Attempt lifecycle recovery;
- runtime fencing tests for stale Attempts, gaps, reordering, idempotent
  duplicates, conflicting duplicates, and immutable terminal states;
- sandbox threat and origin/bridge tests;
- zero-registry offline install tests, including
  `dependency_not_available_offline` for an absent locked package;
- trusted build/test/runtime receipts;
- selection-scoped patch with no collateral changes;
- functional, accessibility, responsive, and visual gates;
- browser critical journey and screenshot manifest;
- performance evidence;
- ZIP clean-sandbox reproduction; and
- P0 singular-parent enforcement and planned repository/ZIP import behavior; and
- independent blocker review.

A machine-readable acceptance manifest maps every P0 requirement to owner,
evidence hash, and blocking severity. Missing a hard gate yields `Incomplete`.

## 11. P0 non-goals

- arbitrary frameworks or languages;
- Next/serverful/API hosting;
- real third-party databases or authentication;
- persistent DataModel implementation and migration execution;
- executable Preview secrets and third-party API credentials;
- managed cloud deployment or multi-tenant production sandbox assurance;
- native iOS/Android code;
- existing repository import or Git synchronization;
- real-time multi-user code editing;
- offline command queue;
- branch merge and MergeCandidate;
- requirement traceability;
- plugin marketplace;
- arbitrary package installation or open network access;
- automatic infrastructure deployment;
- complete DesignSystem editor;
- full mobile spatial/code editing;
- cross-user sharing, public review links, and production approval enforcement;
- arbitrary design/Figma import; and
- lossless or pixel-perfect visual/code magic round-trip.

Intent compilation detects out-of-scope needs before Generation and returns a
structured `export-only`, `unsupported`, or `planned` result with reason. The UI,
documentation, and buttons must not imply unsupported capability.

## 12. Implementation dependency graph

### Freeze-0 — serial owner: CanvasCodex1

Freeze validators, type ownership, ports, errors, PostgreSQL unit-of-work boundary,
acceptance IDs, and lane write sets. No implementation lane starts on an
unfrozen shared type.

### Legacy cutover gate

A26 MUST NOT add parallel Project, artifact-head, Generation, Save, Undo, or
Preview truths beside A25. Before the A26 UI displays any truthful state,
Freeze-0 assigns every existing A25 route/store/action one disposition: `reuse`,
`adapt-behind-versioned-port`, `migrate`, or `retire`. Fixed `project-demo`
identity, empty restored intent/conversation, timer-driven Saved, client-only
canonical direct edits/undo, synchronous product Generation, `srcDoc` Code
Preview labeling, and mutable Prototype `currentRevisionId` MUST be removed from
the A26 path or isolated behind an explicitly A25-only adapter.

### Parallel Wave 1

Freeze-0 publishes pure contracts first and assigns one owner per shared symbol.
`GenerationRecipe` is owned by a dedicated provider-neutral recipe contract;
Design Intelligence compiles it and Agent Lifecycle consumes it.

Write ownership during parallel implementation:

- Artifact/branch lane writes pure CodeProject/branch/binding/blob ports and
  tests only; no SQL or product app.
- ChangeSet/Persistence lane is the sole writer of
  `packages/persistence-postgres/**`, migrations, cross-table UoW, and the
  PostgreSQL adapters, retention policy, and GC for all `source`, `derived`, and
  `evidence` blob classes.
- Agent lane writes Generation/Run/Attempt/evidence/capability packages only.
- Executor lane writes executor/preview-service packages only and consumes fake
  stores/ports.
- Design lane writes IntentBrief/DesignSystem/component/evaluation packages only.
- Codegen lane writes generator/binding/parity packages only and consumes frozen
  contracts/fake executor.
- Product lane writes `apps/product/**` and product-facing adapters only and
  consumes fake facades until serial integration.
- `packages/product-runtime/**`, root manifests/lockfile, exports, and final
  adapter wiring are serial integration-owner write sets.

No lane may add a shared dependency or edit another lane's package manifest.
Every task lists exact paths; any overlap becomes serial before work starts.

1. **Artifact/branch contracts:** new closed CodeProject, branch, binding,
   DesignSystem, DataModel extension-port, and blob/tree contracts plus tests.
2. **ChangeSet/UoW:** cross-artifact candidate payload, declared/actual writes,
   approvals, Apply unit of work, outbox, conflicts, and PostgreSQL contracts.
3. **Agent lifecycle:** Generation/Run/Attempt/phase DAG, recipe, capabilities,
   trusted evidence, restart/idempotency, and budget projection.
4. **Local executor:** ExecutorPort, policy, materialization, build/start, events,
   diagnostics, separate-origin Preview bridge, and threat fixtures.
5. **Design intelligence:** IntentBrief, DesignSystem, component registry,
   provider-neutral recipe compilation, hard/soft evaluation, and visual corpus.
6. **Code generation/bindings:** golden React project, semantic routes/components,
   three breakpoints, mock data/state matrix, deterministic patch, ZIP, and parity.
7. **Product truth:** real Project/Session history, conversations, server Save,
   direct edits, canonical recovery, variants, and truthful runtime projections.

### Parallel Wave 2

- focused Code workbench and visual shell redesign;
- branch compare/promote/discard review;
- end-to-end ChangeSet Preview/Keep;
- screenshot/performance/security acceptance harness; and
- Demo composition and independent review.

Each lane receives a disjoint write set or isolated worktree. Shared package
manifests/lockfile and serial integration remain owned by CanvasCodex1.
