# Canvas Capability Completion Plan

Status: Historical implementation plan and batch log
Owner: Canvas product and engineering
Started: 2026-07-31

This record preserves the original phases, batch results and outstanding release
evidence. It is not a current capability or release checklist. Revalidate open
items against current source and the [README](../README.md) before scheduling
new work; follow the [evidence lifecycle](EVIDENCE.md) for historical results.

## 1. Outcome

Deliver a production-quality, AI-native spatial workspace that combines:

- responsive direct manipulation and native editable artifacts;
- explicit workflow blocks, persisted context edges, and dependency-aware runs;
- strong, observable Agent orchestration with reviewable candidate changes;
- reusable context, branch/rerun, variants, research ingestion, and polished
  deliverables;
- team sharing, public automation surfaces, and Azure deployment readiness.

Every implementation batch must be reviewed, pass its narrow tests and the
repository-wide verification gate, receive real UI or API acceptance where
applicable, then land as one coherent commit on `main` and be pushed before the
next batch starts.

## 2. Non-negotiable product rules

1. A UI label is truthful only when the durable server path implements it.
2. Agent output is proposed state until an explicit candidate review/apply step.
3. Artifact semantics remain owned by their artifact package; workflow metadata
   must not turn the board schema into a universal document format.
4. Humans and Agents operate on the same persisted graph and revision identities.
5. Long-running work is asynchronous, observable, retryable, and idempotent.
6. Generated executable content never shares the editor origin or ambient secrets.
7. Performance, accessibility, recovery, and visual quality are release gates.

## 3. Delivery phases

### Phase 0 — Publish the current UI and native Diagram baseline

Scope:

- finish and review the current infinite-canvas UI changes;
- preserve native editable UI/Diagram documents and Diagram SVG/PNG export;
- verify the expanded Diagram vocabulary, generation validation, workspace
  persistence, object manipulation, preview, Keep, and Discard paths;
- exclude local browser logs and generated output from source control.

Acceptance:

- repository-wide lint, typecheck, tests, and build pass;
- entry, generation, editing, export, and recovery evidence is reviewable;
- the diff is one coherent baseline feature and has no unrelated generated files.

### Phase 1 — Make selection-aware generation true end to end

Scope:

- send the selected artifact revision, page, semantic object IDs, and bounded
  context projection to the server;
- create a durable Agent task whose output is a CandidateRevision, never a direct
  replacement of canonical state;
- expose progress, candidate preview, conflict state, Apply/Keep, retry, cancel,
  and failure recovery in the current workspace;
- persist direct edits as draft revisions instead of showing client-timer Saved.

Acceptance:

- a prompt scoped to one selected object changes only its declared write set;
- refresh/restart recovers the draft and task state;
- stale base revisions produce a visible conflict and cannot overwrite newer work;
- one Apply produces one undoable durable transaction.

### Phase 2 — Add the workflow graph

Scope:

- introduce persisted WorkflowBlock and WorkflowEdge contracts without changing
  UI/Diagram artifact ownership;
- ship initial Input/Source, Prompt/Research, Prototype/Diagram, Review, and Export
  blocks;
- implement acyclic graph validation, topological execution, bounded parallelism,
  cancellation, retries, run snapshots, and per-block status;
- support direct block creation, connection, configuration, and execution on the
  infinite canvas.

Acceptance:

- connected blocks pass typed context and run in dependency order;
- independent branches execute concurrently within a configured limit;
- cycles and incompatible context fail before execution with actionable UI errors;
- a completed run can be reconstructed from persisted graph and event history.

### Phase 3 — Complete Agent orchestration and observability

Scope:

- connect the existing Agent lifecycle, worker, candidate, and presence services to
  the product UI;
- add planning, strategist, specialist Persona, reviewer, and atomic operator roles;
- render the live task tree, dependencies, handoffs, sources, budgets, progress,
  intermediate artifacts, and reviewer findings;
- add model capability routing, a curated model registry, fallbacks, and policy
  controls without coupling documents to provider identifiers.

Acceptance:

- a complex request visibly decomposes into parallel and dependent tasks;
- reviewer failure blocks candidate readiness and can trigger a bounded repair;
- retries create new Attempts without corrupting earlier evidence;
- every final claim links to its task, source, and artifact lineage.

### Phase 4 — Context, branching, variants, and large-canvas navigation

Scope:

- implement explicit edges, `@` references, project memory, context previews, and
  token/cost estimates;
- add local rerun versus downstream branch rerun, immutable branch lineage,
  compare/promote/discard, and true multi-model variants;
- add content search, jump-to-result, frames, collapse/expand, bookmarks, and
  scalable canvas organization.

Acceptance:

- rerunning an upstream block invalidates and recomputes only the selected branch;
- variants share a verified base revision and preserve independent lineage;
- search covers labels and artifact content and navigates to the exact object;
- collapsed groups still execute and propagate context correctly.

### Phase 5 — Research ingestion and finished deliverables

Scope:

- add Note, File, URL/Web Page, YouTube transcript, Folder, Folder Synthesis, List,
  Table, Deep Research, and controlled Browser blocks;
- add image generation/editing through capability-gated providers;
- deliver reproducible React/HTML/ZIP first, followed by PDF/PNG, PPTX, DOCX, and
  XLSX artifact builders with rendered verification;
- expose hosted preview, download, provenance, citations, and artifact history.

Acceptance:

- imported sources are hash-addressed, permission-scoped, reusable, and searchable;
- Folder Synthesis processes files independently before aggregation;
- browser actions run in an isolated, allowlisted environment with an audit trail;
- every exported file passes format validation and visual/rendered QA.

### Phase 6 — Sharing, collaboration, and automation surfaces

Scope:

- add authenticated team workspaces, owner/editor/commenter/viewer permissions,
  canvas and deliverable links, comments, presence, and access requests;
- expose versioned asynchronous Run, status, graph, task, artifact, and webhook APIs;
- ship TypeScript and Python clients plus an authenticated MCP server;
- add reusable templates, variables, scheduled runs, delivery integrations, quotas,
  usage visibility, and signed webhook verification/retry.

Acceptance:

- permissions are enforced server-side on HTTP, WebSocket, artifact, and Agent paths;
- collaborators converge without losing accepted durable operations;
- API runs are idempotent, inspectable, webhook-driven, and SDK compatible;
- scheduled runs produce immutable run history and never silently replace results.

### Phase 7 — Production quality gate

Scope:

- benchmark large workflows, artifact rendering, graph execution, and collaboration;
- complete keyboard, screen-reader, contrast, responsive, and reduced-motion support;
- exercise threat modeling, sandboxing, secret isolation, rate limits, audit retention,
  backup/restore, migrations, observability, chaos/restart, and rollback;
- complete visual review of entry, empty, loading, success, partial, conflict, error,
  share, and mobile layouts.

Acceptance:

- defined interaction and run latency budgets pass on representative workloads;
- no critical accessibility, security, data-loss, or visual blockers remain;
- PostgreSQL/runtime/realtime/worker restarts preserve or recover all durable truth;
- the complete journey passes from empty project to shared, exported deliverable.

### Phase 8 — Azure release readiness

Scope:

- define production topology, environments, identities, networking, storage,
  databases, queues, secrets, observability, domains, backups, and cost controls;
- provide IaC, OIDC CI/CD, migrations, smoke tests, staged rollout, rollback, and
  disaster-recovery procedures;
- generate the final operator checklist containing the exact tenant/subscription,
  DNS, identity, provider credential, policy, and approval actions still requiring
  the deployment owner.

Acceptance:

- staging deployment and end-to-end smoke tests pass from a clean environment;
- production deployment is reproducible and requires no local developer state;
- rollback and restore are exercised, not documented only;
- the final Azure action list clearly separates automated steps from owner actions.

## 4. Per-batch review gate

Before every commit and push:

1. inspect the complete diff and remove generated or unrelated changes;
2. run `git diff --check`;
3. run the narrow tests for the affected contracts and behavior;
4. run `pnpm verify`;
5. exercise the affected user-visible path or API end to end;
6. record evidence and known limits in the relevant contract or acceptance artifact;
7. commit one coherent capability and push `main`;
8. confirm local `main` and `origin/main` point to the same commit.

## 5. Spine reference baseline

Verified against Spine's official public documentation and product site on
2026-07-31. The comparison baseline includes:

- [visual Canvas and Swarm/Manual hybrid operation](https://docs.getspine.ai/app/what-is-spine);
- [multi-Agent architecture](https://docs.getspine.ai/app/advanced/agent-architecture),
  [context management](https://docs.getspine.ai/app/advanced/context-management),
  [branch/rerun](https://docs.getspine.ai/app/advanced/duplicate-rerun-branch), and
  [cross-model variations](https://docs.getspine.ai/app/advanced/cross-model-variations);
- the documented block surface, including Deep Research, Browser Use, File,
  Folder Synthesis, Web Page, YouTube, Image Generation, Slides, Excel, and App;
- [scheduled runs](https://docs.getspine.ai/app/advanced/scheduled-runs),
  [shared workspaces](https://docs.getspine.ai/app/team/shared-workspaces),
  [MCP](https://docs.getspine.ai/app/advanced/mcp), asynchronous Run/task/DAG APIs,
  webhooks, and TypeScript/Python SDKs;
- the product claim of parallel Agent swarms across 300+ models producing
  reports, PPTX, DOCX, formula-bearing spreadsheets, and interactive dashboards
  from the [Spine product site](https://www.getspine.ai/).

This evidence confirms that the remaining gap is not one feature but the full
workflow from native artifact editing through orchestration, branching,
research, deliverables, collaboration, automation, and production operations.
Phases 1–8 remain the implementation order because each later capability
depends on durable revision, graph, and Agent truth established earlier.

## 6. Progress ledger

- Phase 0 is complete: the current product ships an editable infinite Canvas,
  native UI/Diagram artifacts, Diagram export, draft recovery, Keep, and Discard.
- Phase 1 batch 1 is complete: direct edits auto-save durably; selected Board
  elements can enter an observable Agent task, Candidate Preview/Apply, and
  visible conflict flow without direct Agent write authority.
- Phase 1 batch 2 is complete: Page/Selection identities are closed server
  contracts; semantic Candidate payloads are staged by hash; Preview resolves
  artifact drift; Apply atomically creates one formal Prototype revision, pins
  the Board element, records lineage, and retains the payload. Selection changes
  only its declared semantic nodes, while Page edits declare the selected page.
- Phase 1 batch 3 is complete: Generation and direct Draft saves commit artifact
  revision plus Board placement/pin in one PostgreSQL transaction with exact
  replay and zero-increment rollback on conflict; click selection and equivalent
  reducer mutations no longer create no-op Draft revisions.
- Phase 1 batch 4 is complete: semantic edits use the configured deterministic
  or Aerial provider with no hidden production fallback; Aerial receives a
  size-bounded Page/Selection projection, returns a closed schema patch, and gets
  one context-preserving repair attempt before failing closed. Candidate Preview
  derives Page/Object field changes from the hash-addressed staged artifact bytes
  and renders the exact Page/Object path before Apply.
- Phase 1 is complete: full verification, 105 PostgreSQL contracts, the runtime
  PostgreSQL end-to-end test, and browser acceptance proved that one selected
  heading alone moved from `(260, 100)` to `(284, 116)`, the Candidate applied,
  and refresh recovered the resulting `web · v2 / kept` revision.
- Phase 2 batch 1 is complete: Workflow Graph is a separate domain from Board
  and Agent phase DAGs, with eight closed initial block kinds, derived typed
  ports, deterministic topological ordering, and fail-closed block, port,
  cardinality, context, duplicate-route, and cycle validation. PostgreSQL v9
  stores immutable graph revisions behind a deferred-FK CAS head with exact
  replay, Project isolation, concurrent single-winner semantics, and atomic
  rollback; the complete 110-case PostgreSQL suite and repository verification
  pass.
- Phase 2 batch 2 is complete: each Workflow Run pins one immutable graph
  revision and persists an idempotent, hash-verified event log plus a
  reconstructable run/per-block/attempt snapshot. The executor preflights
  required ports, passes typed context in dependency order, caps parallel work,
  bounds retry attempts, durably requests cancellation, aborts in-flight work,
  and fences late or malformed block output. PostgreSQL v10 serializes
  concurrent events into a gap-free sequence and atomically rolls back event and
  projection failures; 13 Workflow domain tests, 85 persistence unit tests, the
  complete 115-case PostgreSQL suite, and repository verification pass.
- Phase 2 batch 3 is complete: the product server exposes Project-authorized
  Workflow Graph list/create/read/save routes backed by the PostgreSQL revision
  store. Project, Board, actor, version, timestamps, and stable create identity
  are server-owned; exact create/save retries are write-free, stale saves return
  actionable conflicts, invalid typed graphs never reach persistence, and a
  real runtime restart recovers the latest graph revision.
- Phase 2 batch 4 is complete: Project-authorized Run create/read/events/cancel/
  retry APIs pin immutable graph revisions and feed a renewable, version-fenced
  PostgreSQL v11 execution lease. The product runtime supervises Agent and
  Workflow workers together; shutdown interrupts provider work, releases the
  lease, and lets the next worker record a retryable interrupted Attempt before
  continuing. Input, Source, Prompt, Research, Prototype/Diagram, Review, and
  Export execute through product ports; deterministic Research is explicitly
  marked simulated, Aerial Research is closed-schema live output, and artifact
  blocks reuse durable workspace generation/read/export routes. The 17 Workflow
  tests, 86 persistence unit tests, 39 product-runtime tests, complete 116-case
  PostgreSQL suite, real runtime create/execute/restart E2E, 136 product tests,
  and repository-wide verification all pass.
- Phase 2 batch 5 is complete: Workflow is a first-class workspace view beside
  the Artifact Canvas, including an empty-Project entry, eight-block palette,
  infinite React Flow canvas, typed input/output handles, compatible connection
  gating, block configuration, deletion, positioning, explicit save/version
  state, runnable preflight, Run/cancel/retry controls, per-block Attempt status
  and output inspection, durable event timeline, and latest-Run refresh recovery.
  A browser-safe Workflow domain entry keeps Node-only event hashing out of the
  client bundle. Active monitoring uses strict `afterSequence` cursors backed by
  an indexed PostgreSQL range query instead of repeatedly transferring the full
  event history. Product tests pass 142/142, Workflow tests 17/17, Product
  Runtime tests 39/39, the complete 116-case PostgreSQL suite and real runtime
  E2E pass, and repository-wide verification succeeds. Playwright acceptance
  created and edited a two-block graph, connected Input to Prompt, saved v2,
  completed a six-event Run, restored it after runtime/browser refresh, observed
  cursor progress from `afterSequence=0` to `afterSequence=5`, and reported zero
  browser errors or warnings.
- Phase 2 is complete. Phase 3 Agent orchestration and observability is next.
- Phase 3 batch 1 is complete: the provider-neutral AgentRun plan now owns one
  planner-rooted task hierarchy with strategist, specialist Persona, reviewer,
  and atomic operator roles; explicit dependencies, sources, model capability
  requirements, per-node budgets, and bounded repair policy are closed runtime
  contracts. The observable Run snapshot links Attempts, progress, usage,
  intermediate artifacts, handoffs, and reviewer findings back to declared
  nodes. Candidate readiness fails closed on incomplete work, budget overflow,
  or unresolved blocker/major findings. A curated model registry and deterministic
  policy router select by capability, context window, data class, and explicit
  fallback rules without placing provider identifiers in individual work
  nodes. All 33 Agent lifecycle contract tests and repository-wide verification
  pass.
- Phase 3 batch 2 is complete: PostgreSQL v12 stores each immutable AgentRun
  plan behind a versioned AgentRunObservation head tied to the durable Agent
  task. Project/Board/Task identity, content hashes, exact idempotency replay,
  optimistic CAS, concurrent single-winner updates, immutable history, and
  transaction rollback are enforced. Observation transitions preserve Attempt
  order, cumulative usage, sources, intermediate artifacts, handoffs, findings,
  and terminal evidence; retries append new Attempts instead of rewriting prior
  proof. All 34 Agent lifecycle contract tests, 87 PostgreSQL unit tests, the
  complete 123-case real PostgreSQL contract suite, and repository-wide
  verification pass.
- Phase 3 batch 3 is complete: the Agent runtime builds a provider-neutral
  planner-rooted swarm with strategist, parallel research/build specialists,
  atomic operator, reviewer, one bounded repair, final review, and package
  stages. It schedules dependency-ready nodes with bounded parallelism, routes
  each Attempt through the curated capability policy, uses the next eligible
  fallback after failure, preserves per-Attempt model routes, and fails closed on
  node budget overflow. Restart recovery records an interrupted Attempt as
  failed before appending a retry; a second caller cannot fence active work
  without explicit recovery authority. Reviewer blocker/major findings prevent
  readiness, trigger the declared repair when available, and fail the Run when
  unresolved. All 13 Agent runtime tests, 34 Agent lifecycle contract tests, the
  7 real PostgreSQL orchestration contracts, and repository-wide verification
  pass.
- Phase 3 batch 4 is complete: every product Candidate attempt now executes one
  durable Agent orchestration Run before Candidate creation, and Candidate
  readiness fails closed unless the Run succeeds. Deterministic and Aerial node
  executors persist each of the nine node outputs as a hash-addressed referenced
  blob with its exact Attempt, model route, dependency outputs, findings, and
  repair lineage. Board/Task-authorized read APIs list Runs, return the complete
  Run snapshot, and resolve intermediate artifact payloads through their exact
  blob scope. Product Runtime tests pass 46/46, Product tests 148/148, Blob
  contracts 6/6, Agent Runtime tests 13/13, the 7 real PostgreSQL orchestration
  contracts pass, and the runtime PostgreSQL E2E proves one successful nine-node
  Run, one reviewer blocker resolved by repair, 19 immutable observation
  revisions, nine stored node-output blobs, and byte-identical Run/artifact reads
  after runtime restart. Repository-wide verification passes.
- Phase 3 batch 5 is complete: the browser client now closed-decodes Run plans,
  observations, node Attempts/routes, budgets, sources, handoffs, findings, and
  exact Attempt-scoped artifact payloads, and refreshes them beside lifecycle
  status and incremental events. Canvas Chat renders the live hierarchy,
  dependency/progress state, aggregate and per-node usage, selected model,
  reviewer blocker, bounded repair closure, lineage, and inspectable outputs.
  Fastify accepts bounded 512-character route parameters so real hash-addressed
  artifact refs do not fail at its former 100-character default. Product tests
  pass 151/151 and repository-wide verification passes. Clean-browser acceptance
  reopened a persisted workspace, created a reviewed Prototype task, observed
  three incremental lifecycle/Run polls, rendered all nine successful nodes and
  19 observation revisions, showed one blocker resolved by repair, fetched the
  repair artifact with HTTP 200, displayed its dependency/model/resolution
  lineage, and reported zero browser errors or warnings.
- Phase 3 is complete.
- Phase 4 batch 1 is complete: PostgreSQL v13 stores immutable Project Context
  revisions behind a deferred-FK CAS head with hash verification, semantic
  idempotency that excludes server-generated identity/time, Project isolation,
  concurrent single-winner successors, and rollback on late failure. The
  Product runtime exposes Project-authorized Context GET/save routes and binds
  each saved revision to the Board with an explicit Board revision precondition
  in one transaction; exact replay is write-free, while stale Context or Board
  state leaves no orphan revision, idempotency record, Board transaction, or
  head advance. The development baseline now creates a real `context-demo`
  revision instead of a dangling identifier. Project Runtime tests pass 49/49,
  Persistence unit tests 88/88, Product tests 155/155, the complete 130-case
  real PostgreSQL contract suite and runtime PostgreSQL E2E pass, and
  repository-wide verification succeeds. The E2E reads the initial Context,
  saves and replays one successor, proves Context/Board atomicity and stale
  rollback, and recovers byte-equivalent Context and Board pins after restart.
- Phase 4 batch 2 is complete: the left rail opens a responsive Project Memory
  editor for goals, audiences, brand voice, semantic rationale, accessibility,
  and forbidden patterns, with dirty/saving/saved/conflict states and Board
  refresh after every successful revision. Canvas Chat offers durable `@`
  autocomplete for up to four Board artifacts, displays exact artifact revision
  chips, and previews the active scope, selection, pinned Memory, reference
  excerpts, truncation, character count, and deterministic token estimate before
  submit. One shared fail-closed projection bounds Memory to 4,000 characters,
  each reference to 1,800, and the provider context to 12,000; the server
  re-resolves every Context and artifact revision against the pinned Board
  snapshot rather than trusting client excerpts. The verified projection reaches
  Agent orchestration, Aerial semantic edit, and Aerial artifact generation,
  while stale or cross-Project pins fail before provider execution. Project
  Context tests pass 12/12, Product Runtime tests 51/51, Product tests 156/156,
  the complete 130-case PostgreSQL suite and runtime PostgreSQL E2E pass.
  Production-build browser acceptance saved Memory r2, completed an exact `@`
  reference Generation, rendered two surfaces, forced a concurrent r3 conflict,
  recovered the latest revision, and found no page overflow at 1440x1000.
- Phase 4 batch 3 is complete: each Workflow branch is an immutable Run lineage
  pinned to its base Run, graph revision, rerun root, local/downstream mode,
  reused block outputs, and optional server-resolved model route. Local rerun
  executes only the selected block; downstream rerun invalidates its exact
  descendants; unchanged branches reuse byte-equivalent typed outputs without
  synthetic Attempts. Compare reports changed/unchanged/reused/incomplete output
  states, while Promote and Discard append one terminal decision instead of
  rewriting lineage. Cross-model Workflow variants create independent Runs, and
  Canvas variants persist a separate Prototype branch ID, base revision/hash,
  and concrete provider/model route through later child edits. The fake runtime
  exposes two truthful model routes by default; Aerial deployments opt into
  additional routes with `ENABLED_MODEL_IDS`. Workflow tests pass 19/19,
  Product Runtime tests 54/54, Product tests 168/168, Persistence unit tests
  90/90, the complete 132-case real PostgreSQL suite and runtime PostgreSQL E2E
  pass, and repository-wide verification succeeds. PostgreSQL v15 adds indexed
  branch-family lookup without changing the checksum of the already-applied v14
  migration. Production-build browser acceptance completed two Workflow model
  branches with Compare, Promote, and Discard, then completed two Canvas model
  variants sequentially through Board CAS. Browser refresh and runtime restart
  restored the base Run plus both siblings; the discarded branch automatically
  restored its terminal comparison decision with invalid Promote/Discard actions
  disabled. The kept Canvas lineage recovered after restart, the discarded
  lineage stayed removed, zero browser/HTTP errors appeared, and the page had no
  overflow at 1440x1000.
- Phase 4 batch 4 is complete: Board-native Frames persist names, positions,
  members, collapse state, and bookmarks through a closed, CAS-protected,
  idempotent organization API. The workspace projection preserves parent and
  bookmark metadata, while React Flow renders parent-child Frames without
  removing collapsed artifact content from durable context. Search indexes
  Frame names, surfaces, UI pages and objects, and Diagram nodes and edges;
  jump-to-result activates the exact page/object, sets semantic Selection scope,
  and expands a collapsed containing Frame before navigation. The organizer
  supports Frame creation, rename, move, collapse/expand, bookmark, member
  movement, deletion, and bookmark navigation. Operations tests pass 64/64,
  Product Runtime tests 55/55, Product tests 174/174, the complete 132-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. Production-build browser acceptance proved exact
  object search, collapsed-content search and auto-expand, both bookmark kinds,
  Frame rename and drag, member move in/out, deletion, refresh and forced
  runtime-restart recovery, zero browser/HTTP errors, and no page overflow at
  1440x1000.
- Phase 4 is complete. Phase 5 research ingestion and finished deliverables is
  next.
- Phase 5 batch 1 is complete: a dedicated `ResearchSource` domain now owns
  Project-scoped, hash-addressed Note ingestion instead of borrowing Candidate
  or CodeProject persistence. PostgreSQL v16 persists immutable source
  revisions, an exact durable head, semantic ingest idempotency, full-text
  search, and a source-blob reference in one rollback-safe transaction. The
  runtime exposes collection POST/list/search and exact source-plus-text GET;
  server-owned identity, canonical excerpt/hash/byte metadata, 1 MB UTF-8
  bounds, cross-Project isolation, concurrent retry convergence, changed-key
  conflict, and restart recovery all fail closed. ResearchSource tests pass
  2/2, BlobStore contract tests 7/7, Persistence unit tests 91/91, Product
  Runtime tests 58/58, Product tests 178/178, the complete 136-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. File, URL/Web Page, YouTube, Folder, synthesis, and UI
  blocks remain later Phase 5 batches; this batch does not claim those
  capabilities.
- Phase 5 batch 2 is complete: File ingestion now preserves exact raw bytes for
  UTF-8 plain-text, Markdown, CSV, and JSON files up to 5 MiB, with canonical
  base64 transport, server-owned hash/size/search metadata, immutable original
  file name and logical media type, and exact base64 content reads. PostgreSQL
  v17 extends the ResearchSource revision contract without rewriting v16;
  canonical UTF-8 blob storage deduplicates equal bytes across logical file
  types while retaining one permission scope per revision. A bounded 200,000
  character full-text projection avoids PostgreSQL `tsvector` size failure
  without truncating stored bytes. File replay drift, malformed base64,
  non-UTF-8 content, path-like file names, unsupported media, cross-Project
  reads, and late transaction failure fail closed. ResearchSource tests pass
  3/3, Persistence unit tests 93/93, Product Runtime tests 60/60, Product tests
  179/179, the complete 139-case real PostgreSQL suite and runtime PostgreSQL
  E2E pass, and repository-wide verification succeeds. PDF, DOCX, XLSX, PPTX,
  image OCR, and other binary extraction remain explicit later gaps rather than
  being accepted as searchable Files.
- Phase 5 batch 3 is complete: Web Page ingestion now performs server-side,
  redirect-aware HTTP(S) retrieval and persists the canonical requested URL,
  final resolved URL, retrieval time, title, exact UTF-8 HTML bytes, content
  hash, and extracted search projection as one immutable ResearchSource
  revision. PostgreSQL v18 adds closed Web Page provenance without rewriting
  v17. The production importer resolves DNS before every hop, requires every
  answer to be public, pins the connection to the validated address, blocks
  private/reserved IPv4 and IPv6 plus mapped/NAT64/6to4 bypasses, allows only
  standard ports, forbids credentials and HTTPS downgrade, and enforces 15
  seconds, 5 redirects, 5 MiB, UTF-8, and HTML-only bounds. Script/style/template
  content is excluded from the searchable text projection, while exact raw HTML
  remains hash-verifiable and restart-readable. ResearchSource tests pass 4/4,
  Persistence unit tests 94/94, Product Runtime tests 66/66, Product tests
  179/179, the complete 141-case real PostgreSQL suite and runtime PostgreSQL
  E2E pass. JavaScript-rendered pages, authenticated pages, robots/policy
  governance, controlled browser sessions, and UI blocks remain explicit later
  gaps.
- Phase 5 batch 4 is complete: YouTube transcript ingestion normalizes watch,
  short, embed, and live URLs to one video identity, discovers caption tracks
  from the server-fetched watch page, requires a trusted YouTube timedtext URL,
  selects an explicitly requested language or a deterministic manual/English
  fallback, parses JSON3 captions, and stores a timestamped UTF-8 transcript as
  the immutable hash-addressed source. PostgreSQL v19 persists video ID, canonical
  URL, selected language, manual/automatic provenance, retrieval time, exact
  bytes, and searchable transcript text. Missing captions, malformed metadata,
  untrusted track URLs, invalid video IDs/languages, and oversized transcripts
  fail closed. ResearchSource tests pass 5/5, Persistence unit tests 95/95,
  Product Runtime tests 69/69, Product tests 179/179, the complete 142-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass.
- Phase 5 batch 5 is complete: Folder ingestion accepts up to 10 bounded UTF-8
  files, runs every member through the independent File ingestion/idempotency
  path first, and only then commits one immutable Folder revision with ordered
  exact source IDs, revision IDs, file names, and content hashes. A later member
  failure leaves earlier sources reusable and performs no Folder aggregation;
  a Folder transaction failure likewise cannot erase independently committed
  sources. PostgreSQL v20 adds deferred Folder heads, exact member foreign keys,
  semantic idempotency, Project isolation, ordered list/read recovery, and
  restart durability. ResearchSource/Folder tests pass 7/7, Persistence unit
  tests 96/96, Product Runtime tests 71/71, Product tests 183/183, the complete
  146-case real PostgreSQL suite and runtime PostgreSQL E2E pass. Folder
  Synthesis remains the next batch and will consume these pinned member
  revisions rather than re-reading mutable uploads.
- Phase 5 batch 6 is complete: Folder Synthesis requires an explicit Folder
  revision precondition, reads every member through its exact pinned File
  revision and content hash, processes member files independently with bounded
  concurrency, and only aggregates after all member summaries close. Provider-
  declared input limits make truncation evidence truthful: the deterministic
  provider reads 3,600 characters per File while Aerial reads up to 120,000;
  every persisted member records input size, processed size, truncation,
  summary, source revision, and hash. Exact semantic replay returns the durable
  result before provider work, even if the Folder head later advances.
  PostgreSQL v21 stores searchable hash-addressed Markdown output plus exact
  per-member processing evidence in one transaction, rejects omitted or false
  member pins, and preserves independently committed Folder/File state when
  synthesis fails. ResearchSource/Folder tests pass 10/10, Persistence unit
  tests 97/97, Product Runtime tests 79/79, Product tests 187/187, the complete
  151-case real PostgreSQL suite and runtime PostgreSQL E2E pass. The durable
  synthesis API is complete; its dedicated visual Workflow/UI block remains in
  the later Phase 5 research-block surface batch.
- Phase 5 batch 7 is complete: List is now a typed durable Workflow block with
  manual items or deterministic/Aerial generation, a strict 1-50 item bound,
  stable item IDs, provider provenance, and grouped outputs persisted through
  the existing Workflow event log. Downstream Prompt, Research, Prototype, and
  Diagram blocks execute once per item; chained fan-out preserves ordering and
  identity, every artifact generation receives an item-scoped idempotency key,
  incompatible or malformed batches fail closed, and all concurrent fan-out
  work shares the Run-level `maxParallelism` limit. The Workflow inspector can
  materialize one successful List output into editable Input-to-Prompt or
  Input-to-Research flows, saves the expanded graph before acknowledging the
  action, clears the stale Run view, and automatically fits the new nodes into
  the viewport. Workflow Graph tests pass 20/20, Product Runtime tests 86/86,
  Product tests 188/188, the complete 151-case real PostgreSQL suite and runtime
  PostgreSQL E2E pass, browser interaction and visual layout were verified on a
  live PostgreSQL-backed server, and repository-wide verification succeeds.
- Phase 5 batch 8 is complete: Table is a typed durable Workflow block with
  bounded prompt, one-to-twelve-column schema, up to fifty rows, manual cells,
  deterministic generation, and closed-schema Aerial generation. Table consumes
  an entire List batch as one aggregate instead of inheriting item fan-out, while
  Prompt, Prototype, and Diagram accept its structured `table-data` context.
  Optional Web enrichment requires the provider to run `web_search`; persisted
  row citations can reference only exact HTTP(S) URLs returned by that tool, and
  enrichment preserves every non-empty manual cell plus the exact manual row
  count. The inspector provides column and tab-separated row editing, a durable
  scrollable preview, safe external source links, and UTF-8 RFC 4180 CSV download
  with spreadsheet-formula neutralization. Workflow Graph tests pass 21/21,
  Product Runtime tests 93/93, Product tests 189/189, the complete 151-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. Production-build Playwright acceptance restored the
  persisted Table after runtime restart, rendered correct singular row/column
  labels, and downloaded byte-verified BOM/CRLF CSV.
- Phase 5 batch 9 is complete: Deep Research is a typed durable Workflow block
  with required topic, multi-context and connected Source inputs, explicit
  planner/writer model routes, one-to-six investigation steps, Project document
  selection or relevance search, optional live Web search, allow/block domain
  policy, category focus, and bounded date preferences. Document resolution
  reads exact current hash-addressed revisions, closes UTF-8 and Web Page text,
  uses four-way bounded reads, and limits total provider text to 240,000
  characters. Aerial executes a strict-schema plan, evidence loop, and final
  report; Web search must actually run when requested, every URL/document
  citation must come from exact tool or Project evidence, and domain policy is
  re-enforced server-side. Deterministic mode is explicitly simulated and never
  claims live browsing. The durable report records search scope, models, steps,
  findings, source provenance, limitations, and renders in the inspector with a
  cited Markdown download. Workflow Graph tests pass 22/22, Product Runtime
  tests 98/98, Product tests 196/196, the complete 151-case real PostgreSQL suite
  and runtime PostgreSQL E2E pass, and repository-wide verification succeeds.
  Production-build Playwright acceptance completed a two-block Run with six
  durable events, rendered one exact Project document, downloaded a 775-byte
  Markdown report, and restored the same Run/report after server restart with
  zero browser errors or warnings.
- Phase 5 batch 10 is complete: Controlled Browser is a typed durable Workflow
  block with required task input, optional context, HTTPS start URL, explicit
  domain/action allowlists, read-only mode, model routing, step/time limits, and
  screenshot/total-image budgets. Deterministic mode remains an explicit
  simulation. Live Aerial mode uses the official custom visual-harness pattern:
  strict `browser_action` function calls, full-conversation tool outputs, and
  screenshot `input_image` feedback. The separately deployable Playwright Runner
  inherits no host environment, disables extensions, files, service workers,
  popups, downloads, and dialogs, pins DNS through a controlled CONNECT proxy,
  rejects private/loopback/metadata/reserved egress, enforces read-only requests,
  and stops risky actions for confirmation. Product Runtime revalidates every URL,
  byte budget, screenshot digest, audit event, provider, model, and policy field
  before persistence. The inspector provides policy controls, durable summaries,
  visited pages, execution audit, provenance, and confirmation warnings. Browser
  Protocol tests pass 3/3, Browser Runner tests 2/2, Workflow Graph tests 23/23,
  Product Runtime tests 105/105, Product tests 197/197, the complete 151-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. Real Runner acceptance covered public navigation,
  action/screenshot loops, byte hashes, private/metadata/out-of-domain rejection,
  read-only POST blocking, confirmation stops, cancellation/cleanup, and a
  non-root read-only container with bounded `/tmp` and Chromium sandbox enabled.
  Production-build Playwright acceptance completed a two-block Run with six
  durable events and restored the exact Browser result after refresh and runtime
  restart with zero browser errors or warnings.
- Phase 5 batch 11 is complete: Image is a typed durable Workflow block with
  generate/edit modes, provider size/quality/format controls, PNG/JPEG/WebP
  uploads up to 20 MB, crop, brightness/contrast/saturation/blur, transparent or
  edge expansion, generative fill, and same-size PNG masks for live inpainting.
  Capability schema v2 truthfully gates generation with `IMAGE_MODEL_ID`; the
  deterministic provider produces explicit simulated SVGs, while live Aerial
  mode calls `/images/generations` and multipart `/images/edits` without exposing
  provider keys to the browser. PostgreSQL v23 persists Image artifacts,
  immutable revisions, exact recipe/provenance, source lineage, content hashes,
  protected no-store binary responses, and cross-pool idempotent writes; edits
  can extend only the current revision and late Run-event failure reuses already
  persisted output. Workflow Graph tests pass 24/24, Persistence unit tests
  99/99, Product Runtime tests 111/111, Product tests 208/208, the complete
  153-case real PostgreSQL suite and runtime PostgreSQL E2E pass, and
  repository-wide verification succeeds. Production-build Playwright acceptance
  completed a two-block Image Run with six durable events, loaded and downloaded
  the protected 1024 x 1024 result, restored the same revision after a runtime
  restart, and verified the 1034 px layout without MiniMap overlap or browser
  errors.
- Phase 5 batch 12 is complete: native UI revisions now produce a deterministic,
  self-contained interactive HTML preview and a reproducible React/Vite
  TypeScript project ZIP. The builder pins React 19.2.7, React DOM 19.2.7, and
  Vite 7.2.4; fixes ZIP entry order, storage mode, and timestamps; and records
  builder version, source hash, output hash, file name, media type, and exact
  byte size. A generated ZIP was independently extracted, installed with its
  frozen lockfile through the public Azure npm mirror, and built successfully.
  Protected HTML/ZIP routes are Project-authorized and use `private, no-store`,
  `nosniff`, same-origin resource policy, no-referrer policy, and a sandboxed CSP
  that allows scripts but forbids same-origin access and network connections.
  Export blocks now default to HTML, persist preview/download URLs and complete
  provenance, and render a responsive sandboxed iframe plus Preview and Download
  controls in the Workflow inspector. Workflow Graph tests pass 25/25, Product
  Runtime tests 116/116, Product tests 214/214, the complete 153-case real
  PostgreSQL suite and runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. Production-build Playwright acceptance on a clean
  PostgreSQL database completed `Input -> Prototype -> ZIP Export`, switched all
  three preview pages, downloaded the exact 49,928-byte durable ZIP, matched its
  SHA-256 after runtime restart, verified response security headers, found no
  browser errors or warnings, and visually cleared the 1034 x 780 layout without
  overlap or preview scrollbars. PPTX, DOCX, XLSX, broader artifact history, and
  their rendered visual verification remain later Phase 5 batches.
- Phase 5 batch 13 is complete: native UI revisions now also export a rendered
  all-pages PNG contact sheet and a multi-page PDF through the authenticated
  isolated Browser Runner. The Runner accepts only bounded hash-bound HTML,
  blocks all page network access, renders every declared page, enforces page and
  byte budgets, and returns exact output hashes; an unavailable Runner fails
  explicitly with `ui_renderer_unavailable`. PDF pages embed the same rendered
  PNG bytes with fixed metadata and timestamps, so identical inputs rebuild
  byte-for-byte. Browser Protocol tests pass 4/4, Browser Runner tests 5/5,
  Workflow Graph tests 25/25, Product Runtime tests 121/121, Product tests
  216/216, all affected typechecks pass, frozen offline install succeeds, the
  complete 153-case real PostgreSQL suite and runtime PostgreSQL E2E pass, and
  repository-wide verification succeeds. Production-build Playwright acceptance
  on a clean PostgreSQL database completed `Input -> Prototype -> Export` for
  both formats: the 3-page PDF is exactly 282,840 bytes with SHA-256
  `2d6758769f666ec2eaca4083c23e9a3deb0c0ee95db3f9ce8104eaae0ab02385`, and the
  1504 x 3270 contact sheet is exactly 502,880 bytes with SHA-256
  `889a50d5c2558e44c04a5fb0232db4775677bf467c0154b7c89fb1e2b7586746`.
  `pdfinfo`, `pypdf`, and 144-DPI Poppler rendering confirmed three 1080 x 768
  pages with fixed metadata and no clipping, overlap, or unreadable text; visual
  inspection confirmed all three contact-sheet panels. After restarting both
  Runner and Product, the saved graph and durable Runs recovered and both files
  regenerated with the exact same bytes. Protected downloads returned correct
  media/disposition headers plus `private, no-store`, `nosniff`, same-origin
  resource policy, and no-referrer policy. The 1034 x 780 Workflow layout passed
  visual review after Fit View with zero browser errors or warnings. PPTX, DOCX,
  XLSX, broader artifact history, and their rendered verification remain later
  Phase 5 batches.
- Phase 5 batch 14 is complete: native UI revisions now export deterministic,
  editable OOXML PowerPoint presentations without desktop Office or private
  runtime dependencies. Each UI page becomes one centered slide; containers,
  text, buttons, inputs, image placeholder layers, and internal page navigation
  remain native PowerPoint objects, while fixed ZIP timestamps, relationships,
  core properties, object ordering, and provenance make identical revisions
  rebuild byte-for-byte. Workflow Graph exposes `pptx`; the protected Product
  route and Workflow result validate the exact media type, filename, byte size,
  source/output hashes, slide count, dimensions, and builder version; the UI
  offers PowerPoint as an editable Export option with the existing hosted HTML
  preview and protected download. Workflow Graph tests pass 25/25, Product
  Runtime tests 124/124, Product tests 218/218, repository-wide verification
  succeeds, the complete 153-case real PostgreSQL suite passes, and Product
  Runtime PostgreSQL E2E passes. A production-build Workflow completed
  `Input -> Prototype -> PPTX Export` with eight durable events and produced a
  3-slide, 51,006-byte, 1440 x 1024 presentation with SHA-256
  `6b40556f81a494c2f0011a954bca8b399f5af4a3480cc246072fab32addf5605`.
  PowerPoint opened it without repair, found 16 editable native objects per
  slide and internal links on slides 1 and 2; Artifact Tool rendered every
  slide with no overflow, and LibreOffice independently converted it to a
  3-page PDF. The same immutable revision downloaded byte-identically after a
  Product restart. Protected response headers and 1034 x 780 Preview/Download
  browser interaction passed with zero console errors or warnings. DOCX, XLSX,
  broader artifact history, and rendered verification across those formats
  remain later Phase 5 batches.
- Phase 5 batch 15 is complete: native UI revisions now also export
  deterministic, editable OOXML Word specifications without desktop Office or
  private runtime dependencies. The document preserves real headings, decimal
  navigation, bookmarks and internal links, source-page sections, component
  inventory tables with explicit DXA geometry, page-relative reconstructable
  component IDs, and immutable artifact, revision, source-hash, canvas, and
  source-page provenance; it deliberately keeps source-page count distinct from
  the physical Word page count and never substitutes flattened screenshots.
  Workflow Graph tests pass 25/25, Product Runtime tests 127/127, Product tests
  220/220, repository-wide verification succeeds, the complete 153-case real
  PostgreSQL suite passes, and Product Runtime PostgreSQL E2E passes. A
  production-build Workflow completed `Input -> Prototype -> DOCX Export` with
  eight durable events and produced an exact 66,224-byte, three-source-page,
  1440 x 1024 document with
  SHA-256 `8ae354ef42a06d21b57c41ad1c15d94368abe3833bdafe3d3bab1c1f9eef431e`.
  Word opened it without repair as four physical pages and found three native
  tables, four bookmarks, and eight internal hyperlinks; LibreOffice rendered
  the same four clean pages with no clipped text, split rows, overlap, or sparse
  overflow pages. OOXML inspection confirmed 42 non-splitting table rows and no
  drawing or VML fallback objects, while accessibility and style audits found
  zero issues and zero direct-formatting drift. The protected download metadata,
  byte hash, hosted preview, 1034 x 780 Workflow interaction, and browser console
  all passed after a Product rebuild and restart. XLSX was deferred to the next
  batch; broader artifact history remains a subsequent Phase 5 batch.
- Phase 5 batch 16 is complete: native UI revisions now export deterministic,
  formula-bearing OOXML Excel workbooks without desktop Office or private
  runtime dependencies. The workbook preserves three native worksheets
  (`Overview`, `Pages`, and `Components`), two filterable Excel tables, frozen
  inventory headers, typed dimensions and counts, source-page and component
  provenance, internal navigation, and 127 auditable formulas for page totals,
  navigation counts, component area, and right/bottom geometry; it contains no
  screenshots, drawings, or media fallback. Workflow Graph exposes `xlsx`; the
  protected Product route and Workflow result validate the exact media type,
  filename, byte size, source/output hashes, source-page and worksheet counts,
  canvas dimensions, and builder version without conflating source pages with a
  generic rendered page count. Workflow Graph tests pass 25/25, Product Runtime
  tests 130/130, Product tests 222/222, repository-wide verification succeeds,
  the complete 153-case real PostgreSQL suite passes, and Product Runtime
  PostgreSQL E2E passes. Production Workflow Run
  `workflow-run:2023523f12c3d0e607c552e2` completed
  `Input -> Prototype -> XLSX Export` with eight durable events and produced an
  exact 62,770-byte, three-source-page, three-worksheet, 1440 x 1024 workbook
  with SHA-256
  `d06441362980585ec1978eef302cc6debd71bb8ca3350889307872c8269449a9`.
  The protected download matched that hash and all response metadata. Artifact
  Tool imported and rendered every worksheet, identified all 127 formulas, and
  found zero formula errors; Excel opened the file without repair and proved
  live dependent recalculation after in-memory source edits; LibreOffice
  independently rendered three clean PDF pages without clipping, overlap, or
  unreadable text. The 1034 x 780 Workflow layout, hosted preview, protected
  download, and result metadata passed visual review with zero browser errors or
  warnings. Broader artifact history remains a later Phase 5 batch.
- Phase 5 batch 17 is complete: every durable UI or Diagram surface now exposes
  read-only, append-only Version history from the Canvas rail. The drawer shows
  the exact immutable lineage newest-first with current-head, author, timestamp,
  status, source hash, content metrics, and current-version comparison; selecting
  an older revision drives an isolated historical preview and revision-pinned
  JSON, HTML, React ZIP, PPTX, DOCX, XLSX, PDF, PNG, or Diagram SVG/PNG links
  without mutating the Board. The client rejects cross-Project/artifact data,
  mixed document kinds, unknown fields, malformed timestamps or hashes,
  non-contiguous parentage, and a current head that is not the chain tip, while
  remaining compatible with both legacy bare SHA-256 values and canonical
  `sha256:` digests already present in PostgreSQL. Product Runtime tests pass
  131/131, Product tests pass 224/224, repository-wide verification succeeds,
  the complete 153-case real PostgreSQL suite passes, and Product Runtime
  PostgreSQL E2E passes. Production-build Playwright acceptance at 1034 x 780
  loaded a real two-revision artifact, selected and previewed v1 while v2 stayed
  visibly current, proved only one preview modal can render, and downloaded the
  exact historical 62,586-byte XLSX with SHA-256
  `4e3df98261872772ea3226caa614e789a606d2abcacdcc691d764621a6f40632`;
  its protected source hash matched v1. After a Product restart, the same two
  revisions, current head, and session recovered with zero browser errors or
  warnings.
- Phase 5 batch 18 is complete: Artifact Restore is now an explicit append-only
  command rather than a history overwrite. The protected route requires an exact
  expected head, copies the selected immutable document and hash into a new kept
  child, records durable `restoredFromRevisionId` provenance in PostgreSQL v24,
  and atomically repins every placement through the existing artifact-plus-Board
  transaction. Deterministic identity makes acknowledged retries write-free;
  malformed input, current-source requests, stale heads, deleted or unplaced
  artifacts, cross-Project/artifact sources, and Board conflicts fail closed
  without losing collaborator revisions. The Version history drawer disables
  Restore for the current head, previews the exact scope and effect in a
  confirmation panel, explains that later versions remain, reports progress or
  failure, refreshes the authoritative history, selects the new head, and
  reconciles the Canvas immediately. Product Runtime tests pass 133/133, Product
  tests pass 227/227, Persistence unit tests pass 100/100, the complete 154-case
  real PostgreSQL suite and Product Runtime PostgreSQL E2E pass, and the
  repository build succeeds. Production-build Playwright acceptance at
  1034 x 780 restored v1 over v2 as v3, kept v2 visible, showed the exact source
  content and provenance on the Canvas, retained one preview modal, and reported
  zero browser warnings or errors. A Product restart recovered v3 as current
  with v2 and v1 still intact. Phase 5 is complete; Phase 6 collaboration,
  sharing, and automation surfaces are next.
- The cross-cutting Google Auth implementation is complete locally: Google OIDC
  Authorization Code + PKCE uses one-time state and nonce, locally verifies the
  RS256 ID token and verified email, applies optional email/domain access policy,
  persists stable actor identity and revocable SHA-256-hashed sessions in
  PostgreSQL v22, and exposes only HttpOnly same-site cookies to the browser.
  Every Project, Workflow, Board, and Agent API is authenticated before runtime
  dispatch, and the Google actor reaches server-owned audit fields. Product tests
  pass 195/195, Product Runtime tests 93/93, the complete 151-case real PostgreSQL
  suite and runtime PostgreSQL E2E pass, repository-wide verification succeeds,
  and production-build browser acceptance proves an unconfigured environment
  exposes no Google redirect link. Real Google account acceptance remains an
  external release-owner action until an existing Google Cloud OAuth Web client,
  secret, and exact production callback URI are supplied; a placeholder client
  correctly fails at Google with `Error 401: invalid_client`.
- Phase 6 batch 19 is complete: authenticated Project membership is durable in
  PostgreSQL v25 with closed `owner`, `editor`, `commenter`, and `viewer` roles.
  Production requires explicit `WORKSPACE_OWNER_EMAILS`; matching Google
  identities bootstrap as owners, while non-production can atomically assign the
  first authenticated human without a concurrent double claim. A single runtime
  authorization boundary now resolves every current Workspace, Workflow, Agent,
  and Candidate request: all members can read, only owner/editor can mutate,
  commenter retains the future comment capability, unknown actors remain hidden,
  and only the configured Agent service principal receives scoped editor
  authority. `GET /api/projects/:projectId/membership` exposes current role and
  capabilities without cache; the Canvas and Workflow UI display role truth and
  disable authoring, Agent mutation, Run mutation, autosave, and Restore controls
  until edit authority is proven. Product Runtime tests pass 136/136, Product
  tests 232/232, Persistence unit tests 101/101, the complete 157-case real
  PostgreSQL suite and Product Runtime PostgreSQL E2E pass, and repository-wide
  verification succeeds. Browser acceptance at 1034 x 780 showed the owner badge
  beside a completed editable Canvas with zero console errors or warnings.
  Owner-driven membership administration, links, comments, presence, and access
  requests remain the next collaboration batches; Phase 6 is not complete.
- Phase 6 batch 20 is complete: PostgreSQL v26 now persists a closed Project
  access-request lifecycle plus create, resolve, role-change, and removal
  idempotency records. One pending request per actor is enforced under a
  Project-scoped advisory lock; Owner approval atomically creates the selected
  `owner`, `editor`, `commenter`, or `viewer` membership, denial creates none,
  concurrent resolutions have one winner, stale role expectations conflict, and
  the last Owner cannot be removed or demoted. Authenticated nonmembers can only
  discover the configured Project through `GET /api/workspace-access`, inspect
  their own request history, and submit a new request; every ordinary Workspace,
  Workflow, Board, Candidate, and Agent route remains hidden. Owner-only routes
  list requests/members, resolve requests, change roles, and remove access. The
  login flow now stops nonmembers at a responsive access-request screen with
  polling and explicit role choice, while Owners receive a Members & access
  drawer with pending decisions, role controls, removal confirmation, recent
  decisions, progress, and error states. Membership is rechecked after focus and
  on a bounded interval so remote revocation returns the user to the request
  gate. Repository verification passes; Product tests pass 253/253, Product
  Runtime tests 140/140, Persistence unit tests 102/102, the complete 164-case
  real PostgreSQL suite and Product Runtime PostgreSQL E2E pass. Production-build
  browser acceptance at 1034 x 780 proved the real Google-session lifecycle from
  nonmember request through Owner approval, Viewer read-only access, Owner
  removal, and return to the request gate with no horizontal overflow and zero
  browser warnings or errors. Links, comments, presence, the external API/SDK
  surface, automation, and real Google OAuth-client acceptance remain; Phase 6
  is not complete.
- Phase 6 batch 21 is complete: PostgreSQL v27 now persists durable Canvas
  comment threads, ordered messages, exact write-idempotency results, and a
  separate append-only comment activity stream. Threads anchor to either a
  durable Board element ID with an optional local point or a finite Canvas
  coordinate. Create, reply, resolve, and reopen requests are closed and
  Project-scoped; replies require an open-thread expectation, status changes use
  optimistic current-status checks, and reused idempotency keys return the exact
  original result or reject semantic drift. The Runtime resolves comments through
  the dedicated `comment` capability so Owner, Editor, and Commenter may write
  while Viewer remains read-only and nonmembers remain hidden. Reads reconcile
  element anchors against the authoritative Board snapshot: a deleted element
  permanently preserves its thread as resolved/orphaned history and records an
  audit event instead of deleting discussion. The Canvas now renders numbered
  element/coordinate markers, click-to-place mode and `C` shortcut, a responsive
  Comments drawer, thread/reply/status controls, durable reload recovery, and a
  truthful `commenter · comments` role badge. Comment nodes are memoized apart
  from Prototype/Frame nodes so discussion changes do not rebuild the scene;
  at widths up to 1200 px, opening Comments temporarily hides Canvas Chat to
  preserve working-canvas space. Repository verification passes; Product tests
  pass 266/266, Product Runtime tests 145/145, Persistence unit tests 103/103,
  the complete 168-case real PostgreSQL suite and Product Runtime PostgreSQL E2E
  pass. Production-build browser acceptance proved element and coordinate
  anchors, post, reply, resolve/reopen, keyboard placement, two durable threads
  and markers after reload, a 970 px working Canvas at 1034 x 780 with no
  horizontal overflow, and zero browser console warnings, errors, failed
  requests, or visible alerts. Sharing links, live presence, the external
  API/SDK surface, automation, and real Google OAuth-client acceptance remain;
  Phase 6 is not complete.
- Phase 6 batch 22 is complete: PostgreSQL v28 now persists authenticated
  Project-member share links pinned to either one immutable Artifact revision or
  one exact Board snapshot, with explicit `project_members` audience, view-only
  capability, bounded expiry, concurrent-safe create/revoke idempotency, active
  status CAS, and source-preserving revocation. Owner and Editor roles can create
  or revoke links; every Project member can list and open active links; unknown
  actors remain hidden. The Product exposes a Share drawer that shows target,
  audience, capability, expiry, status, copy/open actions, and a two-step revoke
  explanation, plus a dedicated `/share/:linkId` shell with no editor or Agent
  controls. Artifact previews now fit fixed-size revisions into the available
  viewport without clipping, and the share route is code-split away from the
  entry bundle. Product tests pass 281/281, Product Runtime tests pass 151/151,
  Persistence unit tests pass 104/104, the complete 171-case real PostgreSQL
  suite and Product Runtime PostgreSQL E2E pass, repository-wide verification
  succeeds, and production-build browser acceptance proves Artifact v1 remains
  pinned after the source advances to v2, Board snapshot sharing is read only,
  revocation removes preview access without deleting the source, 1440 x 900 and
  1034 x 780 layouts do not overflow, and browser warnings, errors, and failed
  requests remain zero. Live presence, the external API/SDK and automation
  surfaces, real Google OAuth-client acceptance, and the final Azure deployment
  audit remain; Phase 6 is not complete.
- Phase 6 batch 23 is complete: every authenticated Project member, including
  Viewer, now participates in ephemeral Board-scoped Presence with server-owned
  display name and role, active/idle state, cursor, selection, viewport, and
  multi-tab session count. Updates are sequence-fenced, Project and Board
  isolated, bounded to 100 selected nodes and members, and expire after 30
  seconds without exposing email, prompt, candidate, model, or cost detail.
  A 120 ms client batch, eight-second heartbeat, bounded 20-second long poll,
  immediate revision wake-up, explicit leave, and stable no-change projections
  keep interaction responsive without turning Agent polling or React renders
  into Presence writes. The Canvas shows connection state, collaborator avatars,
  remote cursors and selection badges, click-to-follow viewport, and coarse
  queued/running Agent work. Agent lifecycle persistence now appends each coarse
  Presence transition in the same PostgreSQL transaction as queued, running,
  done, failed, retry, or cancel state; an injected Presence append failure
  rolls back lifecycle rows, events, and outbox sequence together. Presence
  Transport incrementally folds only new outbox events and coalesces concurrent
  refreshes. Product tests pass 291/291, Product Runtime tests 156/156,
  Presence Transport tests 16/16, Persistence unit tests 104/104, the complete
  172-case real PostgreSQL suite and Product Runtime PostgreSQL E2E pass, and
  repository-wide verification succeeds. Production-build dual-account browser
  acceptance proved two online members, remote cursor and selection rendering,
  exact viewport follow, one designed heartbeat per stable session over 12
  seconds, 1034 x 780 without horizontal overflow, and zero console errors,
  warnings, or failed requests; Agent running state appears and clears on
  completion. The external API/SDK and automation surfaces, real Google
  OAuth-client acceptance, and the final Azure deployment audit remain; Phase 6
  is not complete.
- Phase 6 batch 24 is complete: PostgreSQL v29 now persists Project API tokens
  as unique SHA-256 digests with explicit `read` or `write` scope, a maximum
  365-day lifetime, a 50-active-token Project quota, durable revocation, bounded
  recent listing, and a 15-minute `lastUsedAt` write throttle. The plaintext
  `canvas_pat_` secret is returned exactly once and never appears in list or
  persistence projections; deleting the creator's membership cascades the
  token, so every request inherits the creator's current role as well as the
  narrower token scope. Browser cookies are never accepted on the new
  `/api/v1` surface. Versioned Graph, Run, Agent Task, candidate-set, Artifact
  revision, and export routes require Bearer authentication, return explicit
  version/no-store headers, preserve existing durable handlers, and fail closed
  for missing, malformed, invalid, expired, or revoked credentials. Owners now
  manage tokens inside Members & access with name, scope, lifetime, one-time
  copy/dismiss, last-use status, and two-step revocation. Product tests pass
  307/307, Product Runtime tests pass 160/160, Persistence unit tests pass
  105/105, the complete 174-case real PostgreSQL suite and Product Runtime
  PostgreSQL E2E pass, and repository-wide verification succeeds.
  Production-build browser acceptance proved create/copy/dismiss/use/revoke,
  `200` for a valid read, `403` for a read-token write, `401` for cookie-only,
  invalid, and revoked access, no horizontal overflow at 1440 x 900,
  1034 x 780, or 600 x 780, and zero console warnings, errors, or failed UI
  requests. TypeScript/Python SDKs, authenticated MCP, Webhooks and scheduled
  automation, real Google OAuth-client acceptance, and the final Azure
  deployment audit remain; Phase 6 is not complete.
- Phase 6 batch 28 completes scheduled Workflow automation at the documented
  Spine daily, weekly, and custom cadence boundary. PostgreSQL v31 persists
  Project-owned schedules, create idempotency, active/retained quotas, expiring
  worker leases, planned and actual trigger time, pinned Graph version, Run ID,
  and visible closed failure history. Wall-clock recurrence is IANA-time-zone and
  DST safe; runtime downtime produces one overdue Run and advances from recovery
  instead of flooding historical intervals. Every occurrence creates a new
  deterministic immutable Workflow Run pinned to the current Graph revision,
  making a crash between Run creation and trigger acknowledgement replay-safe.
  Owners and editors create, pause, and resume while every Project member may
  inspect. Cookie routes, `/api/v1`, TypeScript/Python SDKs, and a compact
  Workflow Studio panel expose creation, status, next/last occurrence, and
  trigger history. The panel expresses the complete custom interval contract in
  minutes, hours, or days and remains usable at 600 px. Product tests pass
  327/327, Product Runtime tests pass 176/176, Persistence unit tests pass
  107/107, TypeScript/Python SDK tests pass 5/5 and 4/4, the complete 177-case
  real PostgreSQL contract suite and Product Runtime PostgreSQL E2E pass, and
  repository-wide verification succeeds. The PostgreSQL suite explicitly proves
  delayed create replay, live/expired lease handling, and concurrent create and
  resume serialization at the 50-active quota. Fresh isolated PostgreSQL and
  production-build browser acceptance created a real Graph and a 90-minute
  schedule, rendered the exact `Every 90 minutes` result, kept the panel fully
  visible without horizontal overflow at 1440 x 900 and 600 x 780, and produced
  zero console warnings or errors. Azure guidance keeps one Product replica and
  documents the bounded poll setting. Real Google OAuth-client acceptance and
  the final Azure deployment audit remain; Phase 6 is not complete.
- Phase 6 batch 25 is complete: `@societas/canvas-sdk` provides a dependency-free
  TypeScript client for Node.js 18+ and modern browsers, and
  `societas-canvas-sdk` provides a Python 3.11+ standard-library client. Both
  call the real `/api/v1` Graph, Run, Run event/cancel/retry, Agent Task,
  candidate-set, Artifact revision, and export routes; include complete Run
  examples; and distinguish inline Diagram exports from protected binary
  deliverables. Both validate canonical Project tokens and path segments,
  refuse redirects, require `x-canvas-api-version: 1`, bound JSON and download
  bytes, preserve server error codes without exposing credentials, and poll
  Runs to terminal state. The TypeScript client additionally composes caller
  cancellation with a bounded request timeout without depending on newer
  `AbortSignal` static helpers. TypeScript tests pass 5/5, Python tests pass
  4/4, both packages participate in repository lint/typecheck/test/build gates,
  Product tests remain 307/307, Product Runtime tests remain 160/160, and
  repository-wide `pnpm verify` succeeds. A fresh isolated PostgreSQL and
  production-build server acceptance created a Graph through TypeScript,
  completed independent Runs through the TypeScript and Python examples, then
  proved a revoked token returns `401` through both clients; the temporary
  service and database were removed afterward. Authenticated MCP, Webhooks and
  scheduled automation, real Google OAuth-client acceptance, and the final
  Azure deployment audit remain; Phase 6 is not complete.
- Phase 6 batch 26 is complete: the independent `apps/mcp` service exposes a
  stateless Streamable HTTP endpoint at `/mcp/projects/{projectId}` and
  revalidates the supplied Project Bearer token against Product `/api/v1` on
  every request. It never accepts browser cookies, persists tokens, or copies
  authorization rules; read/write scope, current membership, Project hiding,
  revocation, and structured failures remain owned by Product. Eighteen closed
  tools cover Graph create/read/save, Run start/status/events/cancel/retry,
  Agent Task create/status/events/candidate preview/apply, and Artifact
  revision/export.
  Mutations require explicit idempotency or expected-version inputs, binary
  exports are base64 with a configurable hard byte limit, and MCP errors never
  expose upstream credentials or stacks. The service supports the current
  `2025-11-25` protocol plus four compatible versions, JSON-RPC batches bounded
  to 64 entries, Host and Origin allowlists, HTTPS-only production Product
  access, request/body/export/concurrency limits, health/readiness, graceful
  shutdown, and a dedicated non-root `Dockerfile.mcp`. MCP lint/typecheck/build
  pass, contract tests pass 14/14, Product tests pass 309/309, and repository-wide
  `pnpm verify` succeeds. A fresh isolated PostgreSQL, Product, and MCP acceptance
  negotiated `2025-11-25`, discovered the complete tool surface, created a Graph,
  completed a Run, proved a read token can list but receives structured
  `403` on write, and proved revocation blocks the next MCP request with `401`;
  all temporary services were removed. The additional clean Docker image build
  reached Corepack but could not download pinned pnpm because this machine's npm
  TLS handshake failed, so image construction must be rerun when registry access
  is healthy. Webhooks and scheduled automation, real Google OAuth-client
  acceptance, and the final Azure deployment audit remain; Phase 6 is not
  complete.
- Phase 6 batch 27 is complete: PostgreSQL v30 now persists Project webhook
  subscriptions with create idempotency, 25-active/100-retained quotas, an
  independent Outbox cursor, unique event fan-out, expiring delivery leases,
  bounded next-attempt scheduling, terminal delivery state, and append-only
  attempt audit. Workflow Run creation plus Run/block lifecycle changes now
  append closed versioned Outbox events atomically with their source state;
  existing Agent and Board events join the advertised 13-event subscription
  surface. Project Owners manage subscriptions and bounded delivery history
  through cookie-authenticated routes or `/api/v1` Project tokens; read tokens
  cannot mutate, creation returns the per-subscription `whsec_` secret only in
  its idempotent mutation response, and disable preserves history while stopping
  pending claims. Every request body is canonical JSON signed as
  `HMAC-SHA256(secret, timestamp + "." + body)` with stable delivery/event IDs.
  The production transport requires HTTPS on the standard port, resolves all
  addresses as public, pins one resolved address, follows no redirects, bounds
  response bytes and timeout, and records only credential-free error codes.
  Non-2xx and transport failures retry durably up to eight attempts. TypeScript
  and Python SDKs expose create/list/disable/history methods, and the Azure
  checklist now requires a Key Vault-backed signing key file. Product Runtime
  tests pass 167/167, Product tests pass 314/314, Persistence unit tests pass
  106/106, the complete 175-case real PostgreSQL contract suite and Product
  Runtime PostgreSQL E2E pass. The E2E created a real subscription, completed a
  Workflow Run, delivered `workflow.run.succeeded.v1` to a real loopback HTTP
  receiver, verified the exact HMAC bytes, observed the durable delivered audit,
  proved read-token mutation denial, and disabled the subscription. Scheduled
  automation, real Google OAuth-client acceptance, and the final Azure
  deployment audit remain; Phase 6 is not complete.
- Phase 8 deployment batch 29 is code-complete: subscription- and
  resource-group-scoped Bicep now create the parameterized foundation and
  digest-only Product, Browser Runner, MCP, and private PostgreSQL workload in
  two stages. The `main`-only GitHub Environment workflow uses Azure OIDC,
  SHA-pinned actions, required-secret checks, three immutable image builds,
  SBOM artifacts, a Critical-vulnerability gate, what-if/create deployments,
  Product/MCP/Google configuration smoke checks, and exact prior revision
  traffic restoration on failure. User-assigned identity Key Vault references,
  file-mounted Google/Runner/webhook/provider secrets, platform-reachable
  sidecar probes, declared custom-domain certificate binding, and optional
  Aerial image routing match the runtime contracts. Both Bicep entry points
  compile with zero diagnostics; Actionlint, the four Azure verifier tests,
  `git diff --check`, and repository-wide `pnpm verify` pass. A local clean
  Docker build reached the pinned Node base but this machine's TLS handshake to
  `registry.npmjs.org` failed while Corepack fetched pnpm, so the hosted workflow
  must still prove all three image builds. An owner-supplied staging deployment,
  real Google OAuth client/login, Browser/MCP acceptance, traffic rollback, and
  PostgreSQL restore drill remain external release evidence; Phases 6–8 are not
  yet complete.
- Phase 7 batch 30 is complete: the public Product HTTP boundary now authenticates
  cookie and Project PAT routes in `onRequest`, before Fastify parses even the
  enlarged upload bodies. Bounded fixed-window admission uses separate auth,
  read, and mutation buckets per trusted client IP, caps key cardinality, returns
  constant-time `503` at capacity, and resets the complete map on the next window.
  Production cookie mutations require the exact configured Product Origin while
  `/api/v1` PAT clients remain Origin-independent. Every response receives
  no-sniff, no-referrer, frame-denial, and restrictive Permissions headers; APIs
  are `no-store`, production adds HSTS, and proxy hops, header receipt, request-body
  receipt, keep-alive, header-count, and requests-per-socket bounds are explicit.
  The Product and Azure configuration fail closed for unsafe or mismatched public
  origins and invalid bounds. Product tests pass 338/338, Product Runtime tests
  pass 177/177, Product and Runtime typecheck plus Product lint pass, both Bicep
  entry points compile with zero diagnostics, and the repository-wide gate passes.
  The 330-second Node request timeout is correctly documented as an ingress-body
  receipt bound; a separate handler execution deadline remains a later Phase 7
  runtime reliability control.
- Phase 7 batch 31 is complete: the Product shell now follows the verified Spine
  interaction hierarchy without copying its brand or inventing unavailable
  features. The entry surface uses a focused outcome composer, truthful mobile,
  web, architecture, and flowchart starters, recent-work continuity, and the
  existing durable Workflow entry. The workspace keeps Agent activity beside the
  large Canvas, moves all creation, connection, undo/redo, preview, Diagram export,
  Keep/Discard, and delete actions into one accessible bottom tool group, and
  retains one clear Share entry. At 1080 px and below the Canvas becomes primary
  while Chat opens as a bounded overlay; the 44 px horizontally scrollable tool
  targets, elevated React Flow controls, hidden compact minimap, safe-area padding,
  and responsive header prevent overlap from desktop through mobile. Tool presence
  and conditional Diagram exports have static coverage. Product tests pass 339/339,
  the repository-wide gate and `git diff --check` pass, and Playwright visual
  acceptance at 1440 x 1000, 1100 x 800, 1024 x 800, 800 x 900, 600 x 780, and
  390 x 844 confirms the entry, Canvas, Dock, and controls remain usable without
  overlap. Independent UI review found no remaining P0, P1, or P2 in this batch.
- Phase 7 batch 32 implementation is complete for the Canvas 10/500 performance
  slice: the old single wall-clock `<2s` checks and unconditional Long Task pass
  were replaced
  by two independent cohorts with five warmups and 25 equal-weight samples per
  select, zoom, drag, and pan interaction. Every response must now produce a
  verified selection, viewport, or object-position change; frame intervals are
  measured only during active animation. The gate records actual pointermove
  cadence p50/p95, a lightweight User Timing trace across all 100 measured
  samples per cohort, and separate two-sample-per-interaction main-thread/Paint
  replays that are explicitly excluded from metric calculation; raw samples and
  gzip traces are hash-bound for recalculation. The acceptance build is isolated in
  `dist/renderer-acceptance`, is usable only from loopback, and cannot replace
  the normal authenticated production bundle. External target overrides are
  rejected and evidence identifies the freshly built local acceptance bundle as
  its target source. Each of the eight diagnostic replay traces is independently
  required to carry its unique interaction/iteration input and feedback markers,
  RunTask, and Paint evidence. Internal HTML object previews are
  rAF coalesced onto the dragged element's compositor transform; Diagram previews
  update only the affected Prototype node, untouched UI node render props remain
  stable, and React Flow culls known offscreen Prototypes while protecting focused
  content-editable state. The pre-commit validation run
  `2026-08-06T13-57-58-046Z` passed all 27 numeric and artifact checks in both
  cohorts: response p95
  remained between 30.3 and 62.6 ms, drag/pan frame p95 was 16.7-16.8 ms,
  dropped-frame ratios were 0-0.23%, all 16 move dispatches produced recorded
  pointermove events, both measured traces covered 100/100 samples, and no
  measured Long Task exceeded 50 ms. That run records `dirty: true` and
  `runnerId: local`, so it is explicitly non-authoritative and cannot satisfy the
  release hard gate. Local and GitHub-hosted runs now default to
  `hosted-report`; `dedicated-hard-gate` requires an explicit request, a clean
  worktree, and the verified `canvas-performance-win-epyc7763-16c` profile
  (`win32`/`x64`, AMD EPYC 7763, 16 logical cores). Targeted
  App/InfiniteCanvas tests pass 28/28, Product typecheck and lint pass, and all
  ten metric/authority/trace contract tests pass; complete repository
  `pnpm verify`, a clean dedicated-profile run, and required branch protection
  remain final release-owner gates. This slice does not complete the rest of
  Phase 7.
- Phase 7 batch 32 release evidence is complete: object-move state updates now
  preserve every untouched Prototype identity, so the existing exact memo
  boundary prevents unrelated Object renders during the final drag commit. The
  clean dedicated-profile run `2026-08-06T14-51-18-121Z` is bound to commit
  `5236c1d37fa4f751709f395c4a24f051ab4ae82a`, records `dirty: false`, and passes
  all 27 blocking checks. Both cohorts report 16.7 ms drag frame p95, 0% drag
  drops, 16.8 ms pan frame p95, 1.14-2.28% pan drops, and no measured Long Task.
  Repository verification passes with Product tests 348/348 and Product Runtime
  tests 177/177; commits `699298a` and `5236c1d` are published on `main`.
- Phase 7 batch 33 completes the core Canvas navigation-safety and keyboard-focus
  slice. Workspace state now installs a browser leave warning whenever its
  server-facing sync truth is local, saving, offline, or failed, while entry and
  fully saved work remain interruption free. The session search control exposes
  a stable form name and disables unrelated credential autocomplete, and Canvas
  Chat plus comment composers use `:focus-visible` without removing the global
  high-contrast outline. Unit coverage closes every warning state and the entry
  markup contract; the refreshed Web Interface Guidelines review finds no
  remaining issue in these changed paths. Product tests pass 349/349, Product
  Runtime tests pass 177/177, and repository-wide lint, typecheck, tests, and
  production builds pass. This slice does not complete the rest of Phase 7.
- Phase 7 batch 34 closes the separate Product API Handler execution-deadline
  control left open by batch 30. All nine Handler families now receive one
  request-scoped cooperative `AbortSignal` and share a bounded, independently
  configurable deadline; expiry deterministically returns no-store
  `504 handler_execution_timeout` with an operation-status-before-retry action.
  The response deliberately does not claim that an in-flight idempotent
  transaction rolled back. `HTTP_REQUEST_TIMEOUT_MS` remains the Node request-body
  receipt bound, while `HTTP_HANDLER_EXECUTION_TIMEOUT_MS` defaults to 300 seconds
  and is declared in the Azure workload. Tests prove the signal is aborted, the
  closed response body and status, configuration bounds, normal Cookie/PAT routing,
  and unchanged unknown-error handling. Product tests pass 350/350, Product Runtime
  tests pass 177/177, Azure verification passes 4/4, both Bicep entry points compile,
  and repository-wide lint, typecheck, tests, and production builds pass. This
  slice does not complete the remaining restart, restore, journey, or external
  release evidence in Phase 7.
- Product experience batch 35 aligns the entry and editing shells with the
  supplied Spine references without exposing unavailable actions. Entry now
  presents the current workspace, search plus create controls, truthful Canvas
  navigation, five compact agent starters, and richer Recent ownership metadata.
  The editor removes the 58 px vertical rail and moves every route into a compact
  four-action top bar plus a responsive overflow menu; the Canvas dock keeps its
  complete action surface behind a stable 302 px set of core controls and grouped
  menus. Idle collaboration no longer covers the Canvas with a redundant
  `Connecting` chip, while retry, collaborator, and Agent job states remain
  visible. Real Chromium checks at 1440x1000, 900x900, and 390x844 prove no
  horizontal overflow, no browser errors, no remaining rail, and no idle
  connection overlay. Browser interaction checks prove Insert adds an editable
  object and closes its menu, More exposes the valid Draft actions, and the mobile
  overflow opens Project Memory then closes. Focused App/InfiniteCanvas tests pass
  30/30; complete repository verification passes with Product tests 351/351,
  Product Runtime tests 177/177, Azure verification 4/4, performance contracts
  10/10, repository-wide lint and typecheck, and all production builds. This
  slice does not complete the remaining Phase 7 or external release evidence.
- Phase 7 batch 36 closes the reproducible local PostgreSQL/runtime restart and
  recovery gate. The root `pnpm test:postgres` command now runs both the store
  contracts and the Product Runtime lifecycle instead of silently stopping after
  the persistence package. The real Docker-backed PostgreSQL store suite passes
  177/177, including pool reconstruction, candidate/board atomicity, Restore
  provenance, worker lease recovery, Agent and Workflow restart reads, share
  links, comments, access control, schedules, webhooks, migration replay, and
  rollback at every injected write boundary. The Product Runtime PostgreSQL
  lifecycle passes 1/1: it exercises the same Project through Google identity,
  membership, presence, comments, sharing, workflows, schedules, webhooks,
  generation, candidate preview/apply, image and UI/Diagram export, context,
  variants, append-only Restore, Frames, and Research; stops and reconstructs the
  runtime twice; proves the durable projections byte-for-byte; and successfully
  applies new work after restart. This closes the local database/runtime portion
  of Phase 7 restart, Restore, and complete-journey evidence. Azure-managed
  backup restore, deployed realtime/worker chaos, staged rollback, and external
  Google OAuth acceptance remain release-owner evidence.
- Product experience batch 37 completes the remaining Spine-style Agent activity
  hierarchy. Canvas Chat now derives one truthful timeline from the durable UI
  state: day, authenticated creator, user request, completed Canvas response,
  generation progress, and full Agent/Candidate review each keep their existing
  semantics while rendering under collapsible `Working`, `Reviewed`, or
  `Needs attention` summaries. Step counts come only from recorded generation or
  orchestration data; failed and cancelled tasks never receive a success label.
  Chromium acceptance at 1440x1000 and 390x844 proves the creator and Reviewed
  metadata, open/collapse behavior, mobile assistant overlay, zero horizontal
  overflow, and zero console or page errors. Focused App tests pass 17/17 and the
  complete repository gate passes with Product tests 352/352, Product Runtime
  tests 177/177, Azure verification 4/4, performance contracts 10/10,
  repository-wide lint and typecheck, and all production builds. This slice does
  not complete the external Azure and Google OAuth release evidence.
- Phase 8 deployment batch 38 replaces the untested inline GitHub Bash preflight
  with one executable Node contract shared by local operators, tests, and the
  Azure workflow. It validates the environment, region, resource prefix, owner
  tag, monthly budget, notification recipients, provider mode, Aerial endpoint,
  image model, and paired custom-domain certificate ARM ID before any Azure
  `what-if`; leading or trailing whitespace is rejected because later deployment
  steps consume the original workflow values. A workflow-wiring test prevents the
  shared validator or its environment bindings from silently drifting back to an
  inline copy, and the Azure runbook includes the same local PowerShell preflight.
  The real command-line path accepts the documented safe staging values, Azure
  tests pass 8/8, both Bicep entry points compile without diagnostics, and the
  complete repository gate passes with Product tests 352/352, Product Runtime
  tests 177/177, performance contracts 10/10, repository-wide lint and typecheck,
  and all production builds. This batch creates no Azure resource or persistent
  credential and does not complete the external Azure or Google OAuth acceptance.
- Phase 8 deployment batch 39 makes the manual release workflow fail closed before
  dependency installation, repository verification, Azure tooling, or Azure login.
  The shared preflight now has a closed `--require-oidc` mode that validates the
  configured Azure client, tenant, and subscription IDs as exact UUIDs without
  printing their values; absent, malformed, padded, or unknown CLI configuration
  fails with the responsible setting name. Static workflow coverage proves every
  deployment input and all three GitHub OIDC secret bindings remain in that early
  step and that it precedes both dependency installation and login. The real CLI
  success path and empty-client failure path pass, with the failure output naming
  only `AZURE_CLIENT_ID`; Azure tests pass 10/10, both Bicep entry points compile
  without diagnostics, and the complete repository gate passes with Product tests
  352/352, Product Runtime tests 177/177, performance contracts 10/10,
  repository-wide lint and typecheck, and all production builds. No cloud resource,
  GitHub configuration, or credential is created by this batch; external staging,
  Google OAuth, rollback, and managed backup-restore evidence remain outstanding.
