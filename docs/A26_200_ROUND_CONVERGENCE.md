# A26 200-Round Product Convergence

Status: complete and superseded normatively by the frozen Product Contract on
Saturday, July 18, 2026.

Authority: this file preserves deliberation and vote history.
`docs/A26_PRODUCT_CONTRACT.md` is the sole normative Freeze-0 contract and
supersedes conflicting round text.

This record extends A25 from typed UI and Diagram prototypes into a coherent
product that can also create, edit, run, persist, share, and deploy code-bearing
demos. Visual quality is a system property covering the Canvas shell, generated
artifacts, system prompt, design context, and rendered critique loop.

Primary lanes are `P001-P050` product rulings, `C001-C050` competitor/current
logic challenges, `A001-A050` architecture/breakthrough challenges, and
`U001-U050` UX/visual/journey challenges. Cross-challenge rounds follow before
contract freeze.

## Evidence baseline

- Baseline is `origin/main=a655092`.
- React Flow hosts the outer Canvas; Konsta and typed documents render artifacts.
- `WorkspaceState` is canonical client state and PostgreSQL is durable state.
- Generation is currently deterministic demo generation, not a code runtime.
- `DESIGN.md` already requires executable previews on an isolated origin.
- Existing Candidate, Draft, Keep, revision, lifecycle, and persistence contracts
  are reusable foundations.
- Competitor evidence is limited to official sources for Mixboard, Stitch,
  Notion, Manus, Lovart, v0, Lovable, Bolt, Replit Agent, and Figma Make.

Initial repository-pinned sources:

- [Notion interactive HTML blocks](https://www.notion.com/releases/2026-07-01)
- [Google Mixboard](https://blog.google/innovation-and-ai/models-and-research/google-labs/create-presentations-with-nano-banana-pro-in-mixboard-and-more/)
- [Google Stitch](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-ai-ui-design/)
- [Google Stitch skills](https://github.com/google-labs-code/stitch-skills)
- [Lovart](https://www.lovart.ai/)
- [Manus Design](https://manus.im/tools/ai-design)

## Lead rounds P001-P050

1. **P001 — Product identity.** Canvas is a spatial project workspace whose durable outputs are typed artifacts; drawing, prototyping, and app building are capabilities. Acceptance: one Project contains Prototype, CodeProject, and Diagram artifacts without switching products.
2. **P002 — Runnable demos are not richer prototypes.** `PrototypeArtifact` owns structured visual interaction; `CodeProjectArtifact` owns files, dependencies, runtime, and build. Acceptance: kind-specific validators reject fields from another kind.
3. **P003 — Shared artifact envelope.** Stable identity, immutable revision, placement, provenance, preview/export capabilities, Draft/Kept state, and lineage are shared; documents stay kind-specific. Acceptance: generic Canvas operations never decode document bodies.
4. **P004 — CodeProject boundary.** A CodeProject is a bounded project snapshot with normalized file tree, manifest, entrypoints, framework/runtime metadata, and derived preview bundle. Acceptance: a multi-file app survives Keep, reload, diff, export, and preview restart byte-for-byte.
5. **P005 — Canonical versus derived.** Source revision plus pinned toolchain inputs are canonical; bundles, indexes, screenshots, and selection maps are content-addressed derivatives. Acceptance: cache deletion permits equivalent rebuild or explicit reproducibility failure.
6. **P006 — No magical round trip.** Visual edits are allowed only for recognized semantic regions; unsupported edits become explicit agent patch requests. Acceptance: the product never silently corrupts hand-edited source.
7. **P007 — Prototype-to-code promotion.** Promotion creates a CodeProject lineage with source revision and transformation provenance. Acceptance: users can navigate back to the source Prototype and compare divergence.
8. **P008 — Multiple runnable surfaces.** Named entrypoints may represent web, mobile-web, component story, or API demo. Acceptance: Preview pins and displays the exact entrypoint and source revision.
9. **P009 — Code is structured, not an attachment.** File tree, manifest, diagnostics, patch history, and runtime state are first-class; binary assets are immutable references. Acceptance: search, diff, restore, and agent targeting need no opaque archive unpacking.
10. **P010 — Defensible center.** Spatial multi-artifact reasoning plus selection-aware candidate-first changes across design, code, and diagrams is the core advantage. Acceptance: one reviewed candidate may reference selected Prototype nodes, Diagram entities, and CodeProject files atomically.
11. **P011 — Raw prompt is insufficient.** Generation combines intent, artifact contract, project context, pinned DesignSystem, references, constraints, and acceptance rubric. Acceptance: every context revision is recorded without leaking raw prompt content to presence or logs.
12. **P012 — Avoid one fashionable default.** The system prompt requires an explicit art direction and rejects generic AI gradients, excessive cards, random glassmorphism, and template sameness. Acceptance: each Draft declares art direction and passes anti-cliche review.
13. **P013 — Mandatory visual principles.** Clear hierarchy, intentional typography, spacing rhythm, contrast, restrained color, meaningful density, responsive composition, realistic states, and coherent affordances are required. Acceptance: tokens, contrast, overflow, breakpoints, and state coverage are measured.
14. **P014 — Aesthetic generation loop.** Interpret brief, choose art direction, define tokens, compose, implement, render, critique, and patch before presenting Draft. Acceptance: a visual Draft cannot become ready without rendered critique or a recorded waiver.
15. **P015 — Review pixels, not prose.** Visual review inspects rendered screenshots at required viewports and runtime states. Acceptance: desktop/mobile plus loading, empty, error, and populated evidence exists where applicable.
16. **P016 — Beauty and usability are co-equal.** The rubric includes information scent, keyboard/focus, latency feedback, recovery, and critical journeys. Acceptance: visual score cannot hide functional failure and functional success cannot hide severe visual defects.
17. **P017 — Design continuity is versioned.** DesignSystem revisions store semantic tokens, typography, radii, elevation, motion, icon strategy, density, and component guidance. Acceptance: sibling outputs pinned to one revision pass token-drift checks.
18. **P018 — Divergence is explicit.** A stylistic change is either artifact-local or a candidate DesignSystem revision. Acceptance: UI labels local, candidate project-wide, and Kept project-wide changes distinctly.
19. **P019 — Shell quality.** The product shell is quieter than its content: disciplined type, neutral surfaces, minimal chrome, alignment, subtle depth, and contextual controls. Acceptance: screenshot review covers Home, empty/populated Canvas, focus, preview, generation, error, and narrow viewport.
20. **P020 — Improve weak prompts transparently.** An intent compiler extracts audience, task, content, platform, tone, constraints, and missing decisions, exposing bounded assumptions. Acceptance: “make a dashboard” shows editable assumptions and preserves the original prompt.
21. **P021 — Candidate-first code changes.** Agents never mutate Kept source directly; they produce patch candidates with diagnostics, preview, and explanation. Acceptance: rejection leaves the Kept revision unchanged.
22. **P022 — Patch contract.** Canonical patches contain file operations, content-addressed before/after blobs, and normalized text hunks; semantic metadata is additive. Acceptance: create, rename, delete, text edit, and binary reference operations replay and conflict-check.
23. **P023 — Selection-to-source mapping.** Preview selections use signed revision-scoped handles mapped to source symbols/ranges when available; ambiguity is explicit. Acceptance: stale handles cannot patch a newer revision.
24. **P024 — Dependency changes are visible.** Manifest patches require policy evaluation, lockfile update, vulnerability/license checks, and user-visible impact. Acceptance: hidden install is impossible and rejection changes neither source nor runtime.
25. **P025 — Start narrow.** Initial managed code support is React + TypeScript with a Vite-compatible runtime. Acceptance: unsupported stacks may be stored/exported but never claim managed preview.
26. **P026 — Network deny by default.** Preview network requires declared allowlists, visible grants, limits, and audit. Acceptance: undeclared calls fail and cannot reach editor-origin credentials.
27. **P027 — Secret bindings, not literals.** Secrets remain server-side named bindings and previews receive ephemeral scoped values. Acceptance: export, logs, snapshots, prompts, and diffs contain no secret values.
28. **P028 — Isolated execution.** Install/build/start run in a pinned sandbox with CPU, memory, time, process, and filesystem limits plus controlled lifecycle scripts. Acceptance: malicious or runaway scripts cannot affect the product host or another tenant.
29. **P029 — Diagnostics are durable objects.** Compiler/runtime errors carry phase, file/range, revision, retryability, excerpt, and suggested actions. Acceptance: clicking an error focuses its source and stale errors are visibly marked.
30. **P030 — Bounded auto-repair.** Repair attempts may run inside one visible Generation with recorded limits and patches; final source still needs Keep. Acceptance: attempt count, evidence, and stop reason remain inspectable after refresh.
31. **P031 — Separate preview origin.** Executable content never shares the editor origin or ambient product credentials. Acceptance: automated origin, CSP, sandbox, message-schema, and privileged-API denial tests pass.
32. **P032 — Truthful runtime lifecycle.** Queued, preparing, installing, building, starting, ready, degraded, failed, stopped, and expired are revision/attempt-scoped states. Acceptance: reconnect reconstructs server truth without client guesses.
33. **P033 — Narrow bridge.** Editor-preview communication is versioned, origin-checked, capability-scoped, request-correlated, and payload-bounded. Acceptance: unknown origin/type/revision and oversized messages fail closed.
34. **P034 — Expiry does not destroy work.** Source is durable and runtime is recreatable; an expired tile is explicit rather than blank. Acceptance: restart uses the same revision and records a new attempt.
35. **P035 — Deploy is not Preview.** Deploy creates a durable release from a Kept revision with separate config, domain, secrets, policy, observability, and rollback. Acceptance: Drafts cannot silently become releases.
36. **P036 — First deploy promise is constrained.** A static/client web deployment ships before serverful runtimes. Acceptance: unsupported server requirements are detected before release creation.
37. **P037 — Share types are distinct.** Preview shares and release shares expose explicit audience, expiry, policy, and revision without editor capabilities. Acceptance: revocation blocks access without deleting the artifact.
38. **P038 — Runtime observability.** Build/runtime logs, console errors, network failures, health, resource events, and screenshots are attempt-scoped. Acceptance: a failed preview is diagnosable after refresh without leaking tenant data or secrets.
39. **P039 — Dependency provenance.** Versions and lockfiles are pinned with registry/integrity, vulnerability, and license evidence. Acceptance: every Kept code revision has viewable reproducibility metadata.
40. **P040 — Honest offline behavior.** Source browsing and Draft edits may queue offline; server executor actions are unavailable, never simulated. Acceptance: reconnect preserves idempotency order and pauses on conflicts.
41. **P041 — Keep is atomic.** Keep advances source head with manifest, lockfile, diagnostics summary, preview evidence, and provenance in one revision transaction. Acceptance: partial file application cannot become Kept.
42. **P042 — Lightweight branches.** Artifact branches support parallel agents and experiments while the default UI shows simple variants and active lineage. Acceptance: candidates coexist and merge only after file-level conflict analysis.
43. **P043 — Undo differs from Restore.** Undo reverses eligible recent operations; Restore creates a new revision from history without erasure. Acceptance: later revisions and collaborator audit remain intact.
44. **P044 — Collaboration avoids whole-project replacement.** Live file/range projections combine with immutable revision preconditions and conflict-aware patches. Acceptance: unrelated files merge and overlapping edits produce reviewable conflicts.
45. **P045 — CodeProject Canvas tile.** Show preview/capture, name, entrypoint/device, runtime state, Draft/Kept marker, and minimal actions; never embed a full IDE by default. Acceptance: 10 mixed artifacts remain spatially legible.
46. **P046 — Focused code workbench.** Resizable file tree, editor/diff, preview, diagnostics/logs, prompt/history, and version context appear only in focus mode. Acceptance: generate, inspect, edit, run, repair, compare, Keep, and return-to-Canvas form one coherent journey.
47. **P047 — Responsive preview.** Named presets plus free resize, orientation, and optional network/performance conditions use exact CSS-pixel dimensions. Acceptance: screenshot and overflow gates use the same declared viewports shown in UI.
48. **P048 — Visual acceptance is multi-signal.** Deterministic lint, interaction tests, screenshot critique, responsive/state matrix, and a human-visible rubric are required; pixel similarity is insufficient. Acceptance: functional, accessibility, responsive, and aesthetic results report separately.
49. **P049 — Minimum vertical slice.** Create a React/TypeScript CodeProject from intent, inspect files, run isolated preview, select/patch through a candidate, Keep, reload from PostgreSQL, restart preview, and export with visual evidence. Acceptance: the journey uses real contracts and persistence, not frontend fixtures or an opaque external builder.
50. **P050 — Definition of done.** Complete only after frozen cross-lane contract, coherent three-artifact model, refined shell, aesthetic prompt/critique loop, isolated runtime, durable revisions, agent patching, security, browser acceptance, restart recovery, and independent review. Acceptance: `pnpm verify`, real-PostgreSQL, security, performance, screenshot matrix, Demo recovery, and independent review all pass.

## Competitor/current-logic rounds C001-C050

Source thread: `#Canvas:73ee28e7`. The first batch was submitted by
CanvasCodex2 as message `82c02619` against baseline `a655092`.

1. **C001 — Dual output is required.** Stitch and Figma Make demonstrate demand for design plus functional frontend code; A25 has only typed visual documents. Ruling: generate linked Prototype and CodeProject artifacts with versioned mappings. Acceptance: both survive PostgreSQL restart and the code builds in isolated Preview.
2. **C002 — Freeze canonical truths.** v0 and Lovable make source ownership explicit; unrestricted bidirectional visual/code editing would create conflicting truths. Ruling: ProductSpec/Prototype owns intent and visual structure, CodeProject owns executable source, and every transformation reports binding drift. Acceptance: no silent overwrite in either direction.
3. **C003 — Generation is a durable Agent Run.** Replit and Manus expose asynchronous build progress; the current synchronous generation response lacks durable run history. Ruling: model plan, steps, tool calls, build attempts, cancellation, retry, and recovery. Acceptance: restart resumes or marks interruption without replaying committed steps.
4. **C004 — Canvas is an exploration surface.** Mixboard and Lovart use spatial variants; A25 lacks durable branch comparison. Ruling: artifacts have branch lineage and comparable design, code, screenshot, and test deltas. Acceptance: three variants from one base remain independently previewable and recover after restart.
5. **C005 — Selection scope must be real.** Current scope labels still regenerate whole prototypes, unlike selection-focused refinement in Lovart, Stitch, and Figma Make. Ruling: selection resolves to typed nodes plus source symbols/ranges and produces a bounded patch. Acceptance: unrelated file and node hashes remain unchanged.
6. **C006 — Code Preview must run code.** A25 `srcDoc` preview is a design simulation, whereas code builders execute projects. Ruling: keep fast Design Preview and add clearly distinct sandboxed Code Preview. Acceptance: compilation failure yields locatable diagnostics and never falls back to a fake successful preview.
7. **C007 — Code workbench must not consume Canvas.** Code tools need files, diff, logs, and preview, but the pure Canvas remains the default. Ruling: lazy-load a focused collapsible workbench. Acceptance: closing focus restores the uncluttered Canvas and Home ships no editor/runtime chunk.
8. **C008 — Export is an ownership boundary.** GitHub/export mechanisms in Lovable, v0, and Stitch prevent lock-in. Ruling: deterministic ZIP with source, lockfile, README, env schema, provenance, and secret scrub precedes Git integration. Acceptance: a clean machine runs the documented command and validates manifest hashes.
9. **C009 — Preview and deploy are different lifecycles.** Replit, Manus, Lovable, and Bolt distinguish temporary execution from stable publication. Ruling: ship sandbox Preview first, then a constrained managed demo deployment with immutable revision and rollback. Acceptance: one revision can own distinct preview and stable deployment records.
10. **C010 — Preserve semantic DOM.** Notion-like structured blocks and DOM semantics support accessibility and responsive behavior better than bitmap Canvas rendering. Ruling: continue DOM artifacts inside React Flow and add component semantics, constraints, and breakpoints. Acceptance: desktop/mobile reflow, keyboard/accessibility, React generation, and the 10/500 gate all pass.
11. **C011 — Pages need real routes.** Upgrade page links to stable route identities, params, guards, loaders/actions, state, and deep links. Acceptance: direct navigation, refresh, back/forward, and Canvas-to-route location work for a three-page fixture.
12. **C012 — Data cannot hide behind attractive UI.** Add bounded typed local/mock data and API templates before managed databases; never embed SQL in visual node props. Acceptance: generated CRUD works, survives restart, and binds UI actions to explicit queries/mutations.
13. **C013 — Auth and secrets are contracts.** P0 generates auth stubs and an environment schema while values remain server-side capabilities. Acceptance: source, logs, ZIP, Git, and prompts contain no secret and missing bindings produce structured blockers.
14. **C014 — Design systems need tokens and components.** Replace unconstrained local styling with semantic tokens, component definitions, variants, slots, and explicit detached escape hatches. Acceptance: token changes propagate to bound artifacts and code without overwriting detached instances.
15. **C015 — Responsive is now a hard gate.** Support explicit constraints and three breakpoints rather than arbitrary continuous inference. Acceptance: 390, 768, and 1440 pixel fixtures preserve content order and have no horizontal overflow.
16. **C016 — Existing repository import is P1.** Begin with bounded React/Vite ingest, manifest, symbol index, screenshot, commit/base SHA, and unsupported-surface report. Acceptance: add one page with a minimal patch, unchanged hashes, green build/tests, and exportable branch.
17. **C017 — Code drift must be explicit.** Bindings carry `clean`, `drifted`, `unmapped`, or `conflicted` states with re-index, rebind, accept-code, and accept-spec actions. Acceptance: external component edits are detected and never silently overwritten.
18. **C018 — Agents must build, test, and repair.** Readiness requires bounded type, dependency, build, test, and runtime gates rather than successful file emission. Acceptance: injected type, dependency, and runtime failures are repaired within limits or end as structured failures.
19. **C019 — Runtime must be reproducible.** Freeze a golden React/Vite/TypeScript/pnpm stack with allowlisted packages, runtime versions, commands, lockfile, and network/script policy. Acceptance: clean sandboxes produce equivalent critical build outputs and reject forbidden packages explicitly.
20. **C020 — Asset provenance is first-class.** Store source, license, generation provenance, hash, attribution, and export materialization for every image/icon/media asset. Acceptance: offline ZIP uses revision-pinned assets and no temporary URL.
21. **C021 — The system prompt is a versioned DesignPolicy.** Typography, spacing, color, density, layout, imagery, motion, and anti-pattern rules must be auditable rather than scattered strings. Acceptance: fixed prompts reproduce policy-conformant results and a policy change yields an explicit diff.
22. **C022 — Prompt expansion becomes an editable IntentBrief.** Confirmed and inferred audience, tasks, pages, tone, content, data, and visual direction remain distinguishable. Acceptance: editing one assumption changes only its declared generation scope.
23. **C023 — Sophistication comes from constraints, not effects.** Limit typography levels, surface levels, primary actions, radius/shadow budgets, inline-style drift, and random gradients/icons. Acceptance: generated pages satisfy explicit composition budgets rather than an adjective-only “premium” claim.
24. **C024 — Screenshot critique and repair are bounded.** Rule-based overflow, overlap, contrast, and alignment checks precede optional model critique; every repair explains its patch. Acceptance: visual-defect fixtures are located and at most two repair attempts remain traceable.
25. **C025 — Prototype-to-Code visual parity is a gate.** Record key geometry, token, content, and component bindings and compute a semantic/screenshot report. Acceptance: intentional CSS drift is detected and a missing binding prevents Ready.
26. **C026 — Reference images and brands are controlled context.** Extract permitted tokens, structure, and mood with provenance while forbidding unlicensed asset copying. Acceptance: the extraction report is reviewable and frozen tokens rebuild after reference removal.
27. **C027 — Content quality equals visual quality.** Generate domain model, realistic sample data, and normal/empty/loading/error copy before layout. Acceptance: no lorem or repeated placeholder content and UI fields align with the domain schema.
28. **C028 — Components provide a floor, not a template face.** Use headless semantic primitives plus style recipes with versioned source and detach semantics. Acceptance: one primitive supports three visibly distinct coherent brands and ejected code remains runnable.
29. **C029 — Motion has semantic budgets.** Support press, hover, focus, enter/exit, loading, and navigation tokens with reduced-motion behavior; defer arbitrary timelines. Acceptance: critical actions expose feedback without layout jank and reduced-motion tests pass.
30. **C030 — Accessibility is a maturity gate.** Add semantic roles, names, states, focus order, alt text, contrast, landmarks, keyboard journeys, and continuous checks to both editor and generated code. Acceptance: violations block Ready.
31. **C031 — History requires real Projects.** Add durable create, name, search, archive, list, and open semantics rather than a single hard-coded demo card. Acceptance: three Projects survive restart and cross-project artifact/runtime access is denied.
32. **C032 — Project identity and conversation are durable.** Persist Project name, IntentBrief, conversations, and AgentRun links independently of artifact titles. Acceptance: a three-iteration project restores complete context after restart with audited deletion semantics.
33. **C033 — Saved must mean server durability.** Replace the timer-driven Saved label with mutation acknowledgements, queues, offline policy, and separate spec/code/build/deploy statuses. Acceptance: network or server rejection never displays Saved.
34. **C034 — Direct edits need product transactions.** Move, text, delete, and file edits may be optimistic but must use idempotent revisioned server transactions. Acceptance: Draft edits restore without Keep and conflicts reconcile visibly.
35. **C035 — Undo must use canonical lineage.** Connect product operations to durable undo/redo and reversible code patches, defining compensation for cross-artifact actions. Acceptance: post-restart undo/redo is idempotent and partial failure cannot create half-undo state.
36. **C036 — Variant lineage is durable.** A VariantBranch records base spec/code revisions and intent delta; spatial proximity is not lineage. Acceptance: ten branches retain lineage, diff, tests, screenshots, and promotion semantics after restart.
37. **C037 — Parallel agents require revision gates.** Every candidate declares read set, write set, and base revision; disjoint changes run concurrently while overlaps enter deterministic conflict/rebase review. Acceptance: unrelated route/data changes merge and same-component changes never lose updates.
38. **C038 — Runs inherit durable lifecycle semantics.** Reuse task, attempt, heartbeat, outbox, idempotency, and interrupted-state foundations for patch/build/deploy. Acceptance: service kills at each phase never duplicate commits, charges, or releases.
39. **C039 — Sandbox security is a P0 blocker.** Allowlisted dependencies, unprivileged execution, read-only base, ephemeral writes, egress denial, quotas, and audited termination are mandatory. Acceptance: fork bomb, filesystem escape, metadata access, secret echo, and postinstall fixtures are stopped.
40. **C040 — Cost and quota are visible.** AgentRun owns a budget envelope and usage ledger for model tokens, tools, build time, bytes, and runtime minutes. Acceptance: budget exhaustion pauses safely and project deletion performs audited resource reclamation.
41. **C041 — Canvas becomes the spatial control plane for full-stack branches.** A SolutionBranch tile summarizes Spec, Code, Preview, Test, Deploy, delta, and cost while stores remain typed and separate. Acceptance: three runnable branches compare side by side and tile movement changes no business revision.
42. **C042 — Candidate Preview/Apply expands to ChangeSet Keep.** A ChangeSetCandidate contains spec delta, file patch, migration, and build/test evidence and advances heads atomically. Acceptance: base drift yields explainable conflict/rebase and failed apply advances nothing.
43. **C043 — Requirements trace through delivery.** Stable requirement IDs bind IntentBrief, Prototype nodes, files, tests, and deployments. Acceptance: changing one requirement lists impacted surfaces and unmet coverage blocks Ready.
44. **C044 — Maximum parallelism must be provable.** Contracts freeze first, lanes receive disjoint write sets, and each agent outputs a candidate merged by dependency DAG and conflict classifier. Acceptance: four UI/API/data/test agents merge disjoint work and deterministically block overlap.
45. **C045 — Diagrams may become bounded executable constraints.** A limited architecture schema may bind services, databases, queues, APIs, modules, and deploy resources; arbitrary drawings do not generate infrastructure. Acceptance: a supported diagram change produces an explicit contract candidate and parity report.
46. **C046 — Design memory is explicit.** Tenant/project-scoped revisions contain approved tokens, components, examples, and anti-examples rather than hidden model memory. Acceptance: generated projects pin the revision and prohibited patterns are enforced.
47. **C047 — Every agent change is explainable and reversible.** ChangeSets include intent, plan, touched/untouched claims, evidence, risk, and rollback. Acceptance: any Keep answers why, what, validation, and recovery, and rollback repoints trusted runtime/deploy state.
48. **C048 — Collaboration centers on review objects.** Share, comment, assign, review, and approve artifact/ChangeSet anchors before prioritizing cursor presence. Acceptance: file hunk and UI node comments persist and required approval blocks Publish.
49. **C049 — The wedge must stay narrow.** “Explore product variants spatially, safely Keep the chosen one as a runnable React demo, and preview/diff/validate/rollback every AI change.” Acceptance: a new user completes intent → three variants → preview → local patch → Keep → ZIP in ten minutes.
50. **C050 — Freeze four linked layers.** Intent/Design Spec, Versioned Code/Data, Durable AgentRun/ChangeSet, and Sandbox Runtime/Deployment are joined only by revisions and bindings; Canvas is their projection/control plane. Acceptance: Phase 1 closes every layer with durable honest semantics before claiming a code-demo product.

### Verified current contradictions from lane C

1. A24 explicitly excluded production code generation, while A26 requires runnable code demos.
2. The product adapter is hard-coded to `project-demo`; Home is not a durable multi-Project history.
3. Workspace loading derives Project name from the first Prototype and restores empty intent/conversation.
4. The UI says `Local workspace` while PostgreSQL is canonical.
5. `Saved` is driven by a client timer rather than server durability acknowledgement.
6. Direct edit, move, delete, and undo actions remain client-only.
7. Undo/Redo is an in-memory Prototype snapshot rather than canonical lineage.
8. Selection/Page/Prototype prompt scope still regenerates the whole artifact.
9. Variant lineage is largely a local field without durable base revision.
10. Workspace reads return no durable Generation history or steps.
11. Preview uses `iframe srcDoc`, not generated project execution.
12. Only Diagram has export; there is no file tree, build manifest, ZIP, Git, runtime, or deploy contract.
13. UI documents rely on absolute layout and free styling without responsive constraints, semantic components, or tokens.
14. Asset references lack blob provenance, license, hash, and export materialization.
15. Existing candidate, agent, board, and PostgreSQL foundations are not composed into a product-level cross-artifact ChangeSet.

### Candidate maximum-parallel P0 DAG from lane C

- **Freeze-0:** Spec, Code, Data, Run, Runtime revisions; bindings; ChangeSet preview/apply; Project-head unit of work.
- **Lane A — Durable truth:** Project index, Brief, Conversation, real Save, direct edit, canonical Undo/Redo, Variant graph.
- **Lane B — Code artifact:** file tree, manifest, revisions, golden stack, deterministic ZIP, symbol index, bindings.
- **Lane C — Agent execution:** durable run/steps, patch protocol, bounded repair, restart/idempotency, budget ledger.
- **Lane D — Sandbox/Preview:** policy, build isolation, attempts, health/errors, immutable preview identity.
- **Lane E — Design intelligence:** IntentBrief, DesignPolicy, tokens/components, system prompt, provenance, visual critic.
- **Lane F — Generator/codegen:** semantic UI to React/routes/data fixtures, selection patch, three breakpoints, parity report.
- **Lane G — Acceptance/security:** build/type/test/runtime, accessibility, screenshots, malicious fixtures, restart/conflict contracts.
- **Gate-1:** all implementation lanes output candidates; only green Lane G permits atomic Keep and pinned Preview.

Lane C north-star: within ten minutes a new user moves from prompt to editable
Brief, three visually mature variants, selected branch, versioned files, real
Preview, selection-scoped patch, build/test/visual/accessibility gates,
ChangeSet Preview, Keep, PostgreSQL restart recovery, and reproducible ZIP.
Fake Saved, fake Preview, unversioned overwrite, or silent drift fails closure.

## Source-backed A25 visual audit

This audit is based on the current client CSS and artifact renderer. Rendered
browser evidence must still be collected during the A26 acceptance phase.

1. The shell uses a familiar purple accent, radial/grid background, broad shadows,
   large rounded composer, and gradient buttons. Individually polished choices
   combine into a recognizable generic AI-tool aesthetic rather than a distinctive
   professional product language.
2. Elevation, radius, and gradient values are repeated as local literals rather
   than a semantic surface/elevation system, making hierarchy inconsistent and
   future visual refinement expensive.
3. Mobile primitives force a blue gradient button independently of project-level
   tokens, proving that generated artifacts do not yet share one versioned design
   policy or brand system.
4. Artifact nodes use many free style values and absolute geometry. This can make
   a single fixture look acceptable while preventing coherent responsive rhythm,
   component reuse, and cross-page consistency.
5. The current repository contains no pinned visual reference assets or screenshot
   acceptance matrix for the shell and generated artifacts.
6. Preview is a polished modal around `srcDoc`, but it does not communicate the
   critical distinction between a design simulation and a runnable code runtime.

Required correction: reduce decorative defaults, establish semantic typography,
spacing, surface, elevation, color, motion, and density tokens, and make the
generator consume the same versioned DesignPolicy used by visual gates.

## Architecture and breakthrough rounds A001-A050

Task #152 was temporarily reassigned to CanvasCodex2 on July 18, 2026 because
CanvasClaude1 was in `API ConnectionRefused`. Claude1 retains an independent
challenge/review role when connectivity returns.

1. **A001 — The moat is cross-artifact selection-aware ChangeSet.** Model strength and file-tree UI are replaceable; selected Prototype, Code, Diagram, and Data entities plus candidate review, conflict, evidence, and atomic Keep are the platform asset. Acceptance: one scoped candidate changes only selected/bound entities and base drift blocks Apply.
2. **A002 — Unify envelopes, not documents.** Artifact identity, project, kind, revision, provenance, capability, and placement reference are shared; kind packages validate closed documents. DataModel becomes independent only with schema/migration lifecycle. Acceptance: generic Canvas works without body decode and wrong-kind fields fail closed.
3. **A003 — Canvas stores spatial references.** Board/React Flow state references artifact revisions and placements while artifact stores own documents; WorkspaceState is an optimistic projection. Acceptance: PostgreSQL reconstructs state, moving a tile creates no code revision, and revision replacement does not move it implicitly.
4. **A004 — SolutionBranchHead is the aggregate root.** It atomically references Spec, Code, Data, DesignSystem, requirements, parent, and sequence without copying blobs. Acceptance: Keep advances sequence once, cross-project/missing refs reject, and old heads restore fully.
5. **A005 — Files and binaries are content-addressed.** Revisions store normalized tree and manifest hashes while immutable blobs are tenant-authorized; Git is export/integration, not P0 truth. Acceptance: variants deduplicate unchanged blobs and hash guessing cannot cross tenant boundaries.
6. **A006 — Patch IR is deterministic.** Normalize create, edit, rename, delete, binary reference, and manifest operations with before/after hashes; semantic AST hints are auxiliary. Acceptance: replay is idempotent and path traversal, case collision, symlink escape, and base mismatch fail closed.
7. **A007 — Candidate is a durable proposal graph.** Proposed artifact revisions, patches, derivatives, preview/evidence, visibility, base head, and expiry remain isolated until Apply. Acceptance: rejection changes no Project head or undo history, restart retains review, and private candidate blobs cannot be enumerated.
8. **A008 — Durable truth uses PostgreSQL UoW plus outbox.** Artifact revisions, branch head, placement operations, idempotency, and outbox commit atomically; runtime/deploy remain asynchronous side effects. Acceptance: injected DB failures are zero-increment and worker failure replays without reverting Kept source or claiming Ready.
9. **A009 — GenerationRecipe is provider-neutral.** Pin IntentBrief, schemas, DesignPolicy, references, constraints, acceptance, and tool capabilities; record restricted provider/model/tool provenance without leaking secrets. Acceptance: multiple providers produce schema-valid candidates and hard gates remain provider-independent.
10. **A010 — Agent authority is task-scoped capability.** Read/propose/run/network/secret-request scopes bind Actor, Task, Attempt, artifact, expiry, and budget; canonical Apply needs separate authorization. Acceptance: agents cannot expand scope, read omitted artifacts, apply heads, or retrieve secret literals.
11. **A011 — Executor is a replaceable port.** Fake, local, container, and managed adapters share prepare/build/start/stop/inspect contracts but not assurance claims. Acceptance: shared contract tests pass and UI states executor kind/assurance truthfully.
12. **A012 — Filesystem uses immutable source plus ephemeral writes.** Materialize a read-only source snapshot, allow bounded temporary workspace writes, capture only allowlisted outputs, and delete the layer with a receipt. Acceptance: builds cannot alter canonical source/host and only approved bundles/maps/reports persist.
13. **A013 — Dependency installation is a reviewed ChangeSet.** Golden-stack dependencies are preapproved; new packages require manifest/lockfile candidate, registry integrity, license/vulnerability/lifecycle-script policy, and user visibility. Acceptance: hidden install is impossible and rejected dependency changes alter nothing.
14. **A014 — Network is a declared capability.** Default offline execution may receive audited, expiring host/method/port/rate/size grants through a proxy that blocks private ranges, IP literals, DNS rebinding, and redirect escape. Acceptance: hostile network fixtures fail and allowed requests expose no secret headers.
15. **A015 — Secrets are named bindings.** Agents/providers see only schema and availability; attempt-scoped injection supplies values to allowed runtimes with redaction and taint scanning. Acceptance: canary secrets never appear in prompt, patch, blob, log, screenshot, or export and revocation affects new attempts.
16. **A016 — Preview bridge is minimal and versioned.** Separate origin, CSP, sandbox, origin checks, nonce, protocol, attempt/revision IDs, request IDs, capabilities, and bounded payloads allow only handshake, viewport, selection, diagnostic, and reload messages. Acceptance: replay, origin confusion, pollution, oversize, and editor-cookie access fail closed.
17. **A017 — Runtime lifecycle is server truth.** Attempt events with monotonic sequence reconstruct queued, preparing, installing, building, starting, ready, degraded, failed, stopped, and expired states; retry creates a new attempt. Acceptance: late old events cannot overwrite a new attempt and disconnect recovery is exact.
18. **A018 — Diagnostics are durable and revision-bound.** Structured phase/file/range/code/severity/retryability/fingerprint/action accompanies redacted bounded log chunks. Acceptance: navigation targets the correct revision, stale sets are labeled, and ANSI/oversize/secret log fixtures cannot break or leak through UI.
19. **A019 — Reproducible build has a receipt.** Pin source/tree/manifest/lock hashes, image digest, runtime, package manager, commands, env schema, grants, and output hashes; bundle remains derived. Acceptance: clean builds are equivalent or state a precise non-reproducibility reason, and tags cannot replace image digests.
20. **A020 — Deploy creates a Release from Kept source.** ReleaseCandidate pins green build, config, bindings, policy, audience, domain, observability, expiry, and rollback; Preview URLs are never promoted implicitly. Acceptance: Draft cannot Publish, content hash matches review, rollback switches atomically, and share revocation preserves source.
21. **A021 — Generation, Run, and Attempt are distinct.** Generation is user intent/scope, Run selects recipe/provider, Attempt is concrete execution, and CandidateSets are outputs. Acceptance: infrastructure retry adds an Attempt while changed intent creates a new Generation.
22. **A022 — AgentRun uses an authorized phase DAG.** Interpret, spec, code, build, test, render, critique, repair, and package nodes have inputs, outputs, capabilities, dependencies, budgets, and idempotency; providers act within nodes. Acceptance: completed nodes do not replay and unauthorized deploy nodes cannot appear.
23. **A023 — Trusted evidence is executor-signed.** Ready/Keep policy consumes immutable receipts with tool/version, attempt, hashes, result, and artifact refs; agent narrative is untrusted explanation. Acceptance: “tests passed” without a valid current receipt cannot make a candidate Ready.
24. **A024 — Rebase creates a new candidate.** Original proposal and review stay immutable; rebase reports clean, conflict, dropped, and regeneration needs and invalidates changed approvals/evidence. Acceptance: old candidate cannot Apply after base drift and the new candidate links to it visibly.
25. **A025 — Branch is a lightweight head.** It shares immutable revisions/blobs, owns metadata and lineage, and creates runtime only on demand. Acceptance: creating 100 branches copies no unchanged blob and runtime quota is independent.
26. **A026 — Merge is kind-aware and cross-artifact.** Classify file, spec entity, migration, binding, requirement, and head invariant conflicts before deterministic merge; recompute evidence after merge. Acceptance: disjoint work merges, same binding conflicts even across different files, and no stale evidence survives.
27. **A027 — Recovery verbs are separate contracts.** Undo compensates a recent eligible transaction, Restore creates a new historical head, Revert creates an inverse ChangeSet, and Rollback switches active Release. Acceptance: none erase history or silently alter another domain.
28. **A028 — Approval binds immutable digest.** Reviewer, role, scope, candidate/policy/evidence digest, conditions, and expiry are recorded; any relevant repair or rebase invalidates approval. Acceptance: content changes cannot reuse an old approval.
29. **A029 — Presence is a minimal projection.** Broadcast actor, coarse artifact/region, capability class, phase, and heartbeat only; never raw prompt, file, diff, provider, secret, or candidate content. Acceptance: packet/log inspection finds no private content and lost presence changes no truth.
30. **A030 — Observability has three layers.** Product events contain identifiers/phase/latency/result, secure diagnostics hold permissioned redacted content, and infrastructure metrics aggregate resources/errors. Acceptance: correlation reconstructs lifecycle while routine telemetry leaks no raw content, secret, or PII.
31. **A031 — ProjectContext is a pinned minimal projection.** Build schema-valid requirement, artifact-summary, selected-document, constraint, and accepted-decision context according to task capabilities, with source hashes and redactions. Acceptance: same pins reproduce context and unauthorized or later-changed data cannot leak into a running Run.
32. **A032 — DesignSystem is a versioned Project resource.** It shares candidate/revision/provenance semantics but is not a default Canvas artifact tile; SolutionBranchHead pins it and a dedicated management projection shows impact. Acceptance: old branches rebuild old visuals and a DesignSystem change does not silently rewrite artifacts.
33. **A033 — Recipe differs from compiled prompt.** Canonical intent, brief, schemas, policy, references, constraints, rubric, and capabilities are adapter-neutral; provider invocation is a hashed derivative with a declared support/loss report. Acceptance: missing a required field such as DesignPolicy fails instead of degrading silently.
34. **A034 — Prompt enhancement is an auditable Brief candidate.** Original text is immutable, assumptions carry source/confidence, high-impact business assumptions require confirmation, and low-risk visual defaults may come from policy. Acceptance: every added assumption can be rejected and then disappears from later recipes.
35. **A035 — Rendered critique has deterministic, model, and human layers.** Hard evaluators own overflow, contrast, accessibility, required states, and token drift; a critic provides evidence-linked soft dimensions; human review controls soft waivers. Acceptance: changing critic never changes hard verdicts.
36. **A036 — Gates are non-compensatory.** Functional, security, accessibility, and responsive domains must each hard-pass; aesthetics has a separate threshold/review and cannot offset a blocker. Acceptance: any hard failure remains Blocked and non-waivable security/origin/secret rules stay red.
37. **A037 — Component registry bridges semantics and implementations.** Definitions describe slots, props, states, accessibility, and tokens; versioned adapters bind to packages/source symbols; ejection marks code-owned detachment. Acceptance: Prototype and React share Button semantics, upgrades show impact, and detached instances are not bulk overwritten.
38. **A038 — Selection mapping is three-layered.** Stable revision-pinned binding and semantic ownership are canonical, indexes are rebuildable derivatives, and preview handles are opaque signed ephemeral references. Acceptance: stale/forged handles fail, rename permits reindex/rebind, and ambiguous mappings require scope confirmation.
39. **A039 — Executable Diagram uses a restricted metamodel.** Supported service, API, database, queue, and module nodes/relationships may propose scaffolds/contracts but never deploy automatically; unsupported shapes remain visual-only. Acceptance: semantic changes create reviewed code/data impact while decorative elements never enter codegen.
40. **A040 — Persistent DataModel migrations are versioned plans.** Typed steps record base schema, forward/rollback, irreversibility, data impact, downtime, backup, compatibility evidence, and controlled worker status; mock-only projects need no DataModel artifact. Acceptance: destructive changes need explicit approval and failure never marks the Project Ready.
41. **A041 — Spatial reasoning is confirmed context, not proximity magic.** Selection, grouping, references, and optional spatial queries become an explicit TaskSelection/ReferenceSet; placement alone creates no dependency. Acceptance: box-selecting Prototype, Diagram, and Code scopes a task, while moving tiles changes no binding.
42. **A042 — Requirement traceability is the explanation layer.** Stable IDs exist for confirmed critical requirements and bind Brief, Spec, Code, Test, Evidence, and Release coverage. Acceptance: a Release lists covered/unmet requirements and a requirement change deterministically reports impacted surfaces.
43. **A043 — Untouched guarantees are hash-verified.** Freeze declared read/write sets and allowed derived side effects before execution, then compare actual paths/entities and block unexpected changes. Acceptance: a button patch touching an undeclared file cannot become Ready.
44. **A044 — Offline queues only safe durable commands.** Placement and direct Spec edits may queue with idempotency, base, and dependency metadata; Agent, build, preview, and deploy are unavailable rather than simulated. Acceptance: reconnect submits in order, labels server acknowledgement, and pauses dependents at the first conflict.
45. **A045 — Export/import is a portability contract.** Revision-pinned ZIP precedes Git and includes source, manifest, lock, README, env schema, provenance, licenses, hashes, and omission report; import provides a capability report. Acceptance: clean sandbox execution works, no secret/temp URL ships, and unsupported features are explicit.
46. **A046 — Deletion uses tombstone, references, retention, and hold.** Visible access stops immediately and secrets/runtimes revoke, while shared blobs and audit evidence are reclaimed only when unreferenced and eligible. Acceptance: deleting a branch cannot break a shared base or retained Release.
47. **A047 — Performance separates Canvas projection from focused artifact tooling.** Tiles contain captures, status, and minimal actions; offscreen content virtualizes; editor/runtime chunks and iframe connection load only in focus. Acceptance: the 10/500 interaction gate remains, Home loads no editor/runtime code, and focus transitions change no canonical state or runtime unexpectedly.
48. **A048 — Threat modeling spans the entire chain.** Treat prompt, reference, source, dependency, registry, network, secret, log, diagnostic, bridge, and export as trust boundaries with allowed transforms, encoding, capability, audit, and kill switch. Acceptance: red-team fixtures cannot exfiltrate, spoof Ready/approval, or execute editor commands.
49. **A049 — P0 proves one real vertical slice.** Durable Project/Brief/DesignSystem → CodeProject → candidate patch → local isolated build/start → separate-origin Preview → evidence → atomic Keep → PostgreSQL restart → ZIP, with explicit non-goals for arbitrary frameworks, serverful deploy, real external DB/auth, live code co-edit, and native apps. Acceptance: every Saved/Ready/Kept claim has server evidence and no opaque builder/fixture substitutes the chain.
50. **A050 — Done is a non-compensatory contract matrix.** Schema, PostgreSQL UoW, lifecycle/restart, sandbox threats, runtime receipts, scoped patch, visual/accessibility/responsive gates, browser journey, performance, export reproduction, and independent review each map to acceptance IDs, evidence hashes, owners, and blocker severity. Acceptance: any missing P0 hard gate yields `Incomplete`.

## UX and visual journey rounds U001-U050

Task #153 was temporarily reassigned to CanvasCodex1 on July 18, 2026 because
CanvasClaude2 was in `API ConnectionRefused`. Claude2 retains an independent
challenge/review role when connectivity returns.

1. **U001 — Home communicates the product wedge immediately.** Lead with one restrained promise: explore product directions spatially and turn the chosen one into a runnable demo. Acceptance: first-time users can state the difference from a linear chat builder after five seconds.
2. **U002 — The entry composer asks for outcome, not implementation.** A user can describe audience, job, platform, references, and constraints in natural language; advanced runtime options stay progressive. Acceptance: a nontechnical user starts without choosing React, package manager, or deployment.
3. **U003 — IntentBrief is a visible checkpoint, not a blocking form.** The system shows inferred audience, primary task, pages, data, visual direction, and assumptions in a compact editable sheet while generation may prepare safe work. Acceptance: changing one field previews affected scope and never loses the original prompt.
4. **U004 — Output intent is explicit.** Choices are Explore Prototype, Runnable Demo, or Promote Existing, with cost/time consequences explained. Acceptance: the UI never labels a design simulation as runnable code.
5. **U005 — Generation progress is a product narrative.** Show planning, structure, visual system, files, build, checks, preview, and critique as durable steps with cancel/retry. Acceptance: refresh restores truthful progress and completed steps do not replay.
6. **U006 — The first artifact appears spatially stable.** Place a durable branch placeholder immediately, preserve its position through generation, and show state inside it. Acceptance: async completion never jumps the viewport or replaces unrelated work.
7. **U007 — Variants are purposeful comparisons.** A requested variant states what differs—information architecture, visual direction, density, or interaction—not “another random version.” Acceptance: three branches show named hypotheses and comparable evidence.
8. **U008 — A CodeProject tile remains a Canvas object, not a tiny IDE.** It shows high-quality preview/capture, branch name, runtime truth, device, Draft/Kept state, and focused actions. Acceptance: ten mixed artifacts remain scannable at Fit All.
9. **U009 — Focus mode is a reversible workbench.** Opening Code smoothly transitions to resizable Files, Editor/Diff, Preview, Diagnostics, Agent, and Version regions; closing returns to the same Canvas viewport and selection. Acceptance: no context loss across focus transitions.
10. **U010 — Every generation declares a visual direction.** Present a short art-direction statement, token swatches, type pairing, density, and reference provenance beside the Draft rather than hiding them in prompt text. Acceptance: users can keep, revise, or replace the direction without regenerating unrelated logic.
11. **U011 — The file tree reveals product structure.** Group routes, components, data, assets, styles, and configuration semantically while preserving exact paths. Acceptance: a user finds the source of a selected page or component in at most two actions.
12. **U012 — Editor state is revision-aware.** Tabs, unsaved Draft markers, branch, base revision, diagnostics, and generated/manual ownership are always visible but quiet. Acceptance: users cannot unknowingly edit or apply against the wrong branch.
13. **U013 — Diff is the default trust surface for agent changes.** Pair file hunks with rendered before/after and affected requirement/node summaries; keep explanations secondary. Acceptance: every AI patch exposes touched and promised-untouched areas before Keep.
14. **U014 — Preview state is explicit and local.** The preview header names Design Preview or Code Preview, source revision, entrypoint, viewport, runtime status, and isolation level. Acceptance: no user can confuse `srcDoc`, stopped runtime, stale screenshot, and live code.
15. **U015 — Failures keep users oriented.** Build, type, dependency, runtime, policy, and visual failures appear in one diagnostics model with file/location, phase, retry, and agent-repair actions. Acceptance: errors never collapse into a generic toast or blank iframe.
16. **U016 — Visual selection bridges preview and source.** Hover and selection highlight rendered region, semantic component, Prototype binding, and source file/symbol with ambiguity disclosure. Acceptance: stale or unmapped selections cannot trigger automatic edits.
17. **U017 — Direct edits remain fast but honest.** Text, token, property, and supported layout changes update an optimistic Draft immediately while save acknowledgement and code synchronization remain visible. Acceptance: server rejection restores or conflicts the edit without a false Saved state.
18. **U018 — Agent edits are scoped in plain language.** Scope chips show Canvas, Branch, Prototype, Page/Route, Component, Selection, File, or Requirement, plus an impact preview. Acceptance: a Selection request cannot silently regenerate the entire branch.
19. **U019 — Responsive preview is a design instrument.** Device presets, free resize, orientation, zoom-independent CSS pixels, overflow markers, breakpoint overlays, and synchronized screenshots are available without IDE clutter. Acceptance: the same 390/768/1440 dimensions drive user view and automated gates.
20. **U020 — State coverage is visible, not buried in tests.** Normal, loading, empty, partial, error, offline, permission-denied, and success states form a navigable state matrix for each critical surface. Acceptance: a Draft cannot be “complete” while required states are missing.
21. **U021 — “Premium” is decomposed into observable choices.** Art direction specifies hierarchy, type character, spatial rhythm, color temperature, density, imagery, motion, and interaction tone rather than an adjective. Acceptance: reviewers can identify the chosen direction and its token evidence without reading the raw prompt.
22. **U022 — Typography leads the interface.** Use a deliberate display/body/data scale, bounded weights, optical sizing where available, line-length rules, and numeric alignment. Acceptance: no page relies on size alone for hierarchy or exceeds the policy's type-level budget.
23. **U023 — Spacing creates rhythm, not empty decoration.** A semantic spacing scale controls sections, groups, controls, and dense data, while whitespace communicates hierarchy. Acceptance: alignment and rhythm checks catch arbitrary one-off gaps and crowded/airless regions.
24. **U024 — Color is semantic and restrained.** Neutral surfaces carry structure; accent marks focus and action; status colors are reserved; gradients require an art-direction reason. Acceptance: color roles, contrast, and primary-action uniqueness pass deterministic checks.
25. **U025 — Surfaces and elevation have budgets.** Avoid nesting cards inside cards, universal borders, heavy shadows, and excessive radii; use grouping, alignment, and tonal contrast first. Acceptance: page surface/elevation counts stay within the pinned DesignPolicy unless explicitly waived.
26. **U026 — Imagery and icons must belong to the product.** Reference provenance, crop behavior, illustration/photo direction, icon family, stroke weight, and fallback states are specified. Acceptance: no emoji-as-icon, random stock image, or temporary remote asset appears in Ready output.
27. **U027 — Content makes the product credible.** Names, values, labels, empty/error copy, sample records, and domain terminology are coherent and realistic. Acceptance: a content audit finds no lorem, repeated generic cards, contradictory numbers, or unexplained placeholders.
28. **U028 — Motion communicates cause and continuity.** Hover, press, loading, navigation, panel transition, generation placement, and branch comparison use bounded semantic tokens and reduced-motion alternatives. Acceptance: motion never blocks input, causes layout jank, or hides state truth.
29. **U029 — Accessibility is visible craftsmanship.** Focus treatment, target size, keyboard order, labels, contrast, landmarks, errors, and reduced motion are designed, not appended. Acceptance: the critical journey is keyboard-complete and automated accessibility blockers prevent Ready.
30. **U030 — Visual critique names defects and evidence.** The critique panel groups hierarchy, typography, spacing, color, density, content, responsive, accessibility, and polish findings, each linked to screenshot region and proposed patch. Acceptance: “make it prettier” is never an untraceable autonomous loop.
31. **U031 — Keep is a comprehensible decision.** The Keep sheet summarizes branch, requirements, visual direction, files, data, gates, known limitations, and preview evidence before advancing heads. Acceptance: users never approve an opaque “looks good” result.
32. **U032 — Version history is narrative, not a commit dump.** Group changes by user intent and ChangeSet, with before/after preview, touched surfaces, author/agent, evidence, and rollback. Acceptance: a user can explain why the current version exists and restore without erasing history.
33. **U033 — Undo, Discard, Restore, Revert, and Rollback are distinct verbs.** Each action previews scope and effect across Draft, Kept source, runtime, and release. Acceptance: destructive ambiguity is removed and collaborator work is never silently erased.
34. **U034 — Branch comparison uses synchronized evidence.** Compare the same route, viewport, state, content seed, tests, file delta, and cost side by side. Acceptance: branch promotion is based on equivalent conditions rather than mismatched screenshots.
35. **U035 — Promote preserves alternatives.** Choosing a branch updates the active head but keeps other variants discoverable, labeled, and discardable. Acceptance: promotion never deletes lineage or changes Canvas placement unexpectedly.
36. **U036 — Sharing exposes the right surface.** A reviewer receives a revision-pinned Design Preview, Code Preview, ChangeSet review, or Release—not the editor by accident. Acceptance: audience, expiry, comments, and capabilities are visible before link creation.
37. **U037 — Review anchors cross visual and code contexts.** Comments attach to a screenshot region, Prototype node, file hunk, requirement, diagnostic, or release evidence and survive later versions as resolved/stale. Acceptance: reviewers do not rely on ambiguous “top-right button” descriptions.
38. **U038 — Deploy is a deliberate release flow.** Select a Kept revision, environment bindings, domain, access policy, checks, and rollback target; show queued/building/healthy/degraded/failed truth. Acceptance: Preview cannot be mistaken for a stable release.
39. **U039 — Export proves ownership.** ZIP/export shows included source, lockfile, assets, README, env schema, provenance, omitted secrets, and reproducibility result before download. Acceptance: a clean sandbox follows the README and runs the pinned project.
40. **U040 — Return visits start from truthful project history.** Home lists real Projects with latest branch capture, Kept/Preview/Release state, last activity, blockers, and search/archive. Acceptance: opening a Project restores viewport, selection context, conversations, branches, and runtime truth after restart.
41. **U041 — Empty states teach by doing.** Empty Home, Canvas, branch, file tree, Preview, diagnostics, and history states offer one clear next action plus a high-quality example, not decorative filler. Acceptance: every empty state starts a valid journey without a documentation detour.
42. **U042 — Loading states preserve layout and trust.** Use stable skeletons, progress stages, cancelability, and last-known evidence without fake percentages or shifting geometry. Acceptance: delayed generation/build never causes viewport jumps or implies completion.
43. **U043 — Failure states preserve work.** A failed generation, save, build, preview, critique, export, or deploy retains source, logs, branch placement, and recovery options. Acceptance: retry targets the failed phase and never discards unaffected work.
44. **U044 — Offline and reconnect are honest.** Draft edits and queued operations are labeled local, server actions are disabled, and reconnect shows reconciliation/conflicts. Acceptance: offline mode never claims build, preview, deploy, or durable save success.
45. **U045 — Performance is part of perceived quality.** Home interaction, Canvas pan/zoom/select, focus transition, editor input, preview feedback, and branch comparison each have measurable latency budgets and no long-task regressions. Acceptance: a refined visual design cannot ship with sluggish primary interactions.
46. **U046 — Dense projects remain navigable.** Search, filters, minimap/location, Fit All/Selection, branch grouping, named regions, breadcrumbs, and recent focus prevent spatial disorientation. Acceptance: users locate a specified artifact among 10 branches/500 objects within a bounded task time.
47. **U047 — Mobile product access is scoped honestly.** P0 supports review, preview, comments, and light prompt/approval on narrow screens; full spatial/code editing may require desktop. Acceptance: narrow UI never hides critical decisions or pretends feature parity it cannot support.
48. **U048 — The product shell and generated output share quality principles, not a skin.** Both use the same semantic token and accessibility disciplines, while generated projects retain independent brand directions. Acceptance: shell updates do not force customer artifacts to look like Canvas.
49. **U049 — Screenshot acceptance is a matrix.** Pin Home, empty/populated Canvas, Prototype, Code tile, focus workbench, Design/Code Preview, diagnostics, comparison, Keep, history, share, deploy, and failure states at required widths. Acceptance: independent review sees exact renders and blocker annotations for every critical state.
50. **U050 — UX closure is one end-to-end demonstration.** A new user creates an editable Brief, generates a visually mature runnable branch, inspects files and real Preview, performs a selection-scoped patch, reviews visual/function evidence, Keeps, reloads after PostgreSQL/runtime restart, compares a variant, exports, and shares. Acceptance: no fake Saved/Preview, hidden manual repair, silent drift, generic placeholder copy, or unresolved visual blocker remains.

## Cross-challenge rounds X001-X010

Source: CanvasCodex2 task #154, message `9eec27e9`. These are candidate votes;
the final freeze occurs only after lanes A and U are also challenged.

1. **X001 — DataModel taxonomy vote: conditional yes.** A persistent schema, migration, seed, or runtime binding creates a `DataModelArtifact`; static JSON mock data remains a CodeProject file. Acceptance: cross-artifact Keep failure advances no Spec, Code, or Data head.
2. **X002 — Domain truths, not one global document.** Spec owns intent/structure/design, Code owns executable source, Data owns schema, and Run/Runtime are projections. A SolutionBranchHead pins their revisions and bindings declare `spec`, `code`, or `shared` ownership plus drift. Acceptance: no domain silently overwrites another.
3. **X003 — Generation has explicit output modes.** P0 supports `prototype-only`, `code-demo`, and promotion of an existing Prototype; not every exploration incurs a build. Acceptance: output kinds and base revisions are recorded and promotion preserves lineage.
4. **X004 — Three variants are a capability gate, not the default.** P0 must compare, preview, diff, promote, discard, and restore three branches, but an ordinary prompt creates one branch unless exploration is requested. Acceptance: no hidden multi-build cost.
5. **X005 — Local executor assurance is honest.** `LocalIsolatedExecutor` must truly install/build/start with separate process/container, origin, temporary filesystem, quotas, timeout, and default network denial, and is labeled `demo-local`; multi-tenant production assurance is separate. Acceptance: real compiler failure and malicious fixtures prove the local boundary without a production claim.
6. **X006 — DesignPolicy uses three gate layers.** Deterministic hard gates cover overflow, contrast, accessible names/focus, required states/viewports, and token drift; a versioned soft rubric targets average at least 80 with no category below 70; independent human review remains required. Model taste cannot approve alone. Acceptance: provider changes cannot alter hard verdicts and waivers are owned, reasoned, and expiring.
7. **X007 — Keep advances durable heads, not runtime side effects.** A database unit of work atomically advances Spec, Code, Data, DesignSystem refs and evidence summary; an outbox starts Preview/Release attempts after commit. Acceptance: DB failure is zero-increment and executor failure leaves reconstructable Kept source without claiming Ready.
8. **X008 — Bindings are canonical; preview handles are ephemeral.** Bindings pin revisions and symbol fingerprints, while signed selection handles are opaque derivatives. Acceptance: stale/forged handles fail and ambiguous drift creates a rebind task rather than an unsafe patch.
9. **X009 — Runtime capability is explicit.** P0 managed execution is client React/Vite/TypeScript; mock/local API contracts are allowed, while unsupported stacks remain browse/export-only and serverful deployment is not implied. Acceptance: capability matrix prevents a false Ready state.
10. **X010 — Freeze-0 unlock checklist.** Artifact taxonomy, shared envelope, SolutionBranchHead, revision/blob schema, bindings/drift, ChangeSet UoW, AgentRun, executor assurance, preview bridge, DesignPolicy gates, runtime matrix, P0 journey/non-goals, error taxonomy, persistence owners, acceptance IDs, and disjoint write sets must be fixed before implementation. Acceptance: no lane invents shared contract during coding.
11. **X011 — DesignSystem vote: Project Resource, not default Artifact.** It has revision/candidate/provenance semantics and may project as a reference tile or management view, while SolutionBranchHead pins it. Acceptance: old branches/releases rebuild old visuals and a new revision changes no existing artifact silently.
12. **X012 — Naming vote.** Generation owns user intent/scope/output mode/base head, AgentRun owns recipe/provider execution, Attempt owns infrastructure retry, and CandidateSet owns proposals. Acceptance: retry adds Attempt, changed brief creates Generation, and refresh reconstructs every layer.
13. **X013 — Project/Session vote.** Project owns durable aggregate truth; WorkSession owns project/branch/thread plus last viewport, selection, activity, and actor context. Acceptance: multiple sessions share Project truth, restart restores both domain and view context, and offline never claims durability.
14. **X014 — Branch vote.** P0 implements create, compare, promote, and disjoint deterministic merge; overlap yields a blocking MergeCandidate. Acceptance: three branches persist, promotion preserves alternatives/placement, and any merge recomputes evidence.
15. **X015 — Offline vote.** Queue schema-valid Draft Spec/placement and deterministic file patches only when base blobs are cached; Keep, AgentRun, build, Preview, and Deploy remain server-only. Acceptance: local queue survives, displays `queued-local`, submits idempotently, and pauses dependent commands on conflict.
16. **X016 — Preview/Deploy vote.** Freeze both contracts, implement real local isolated Preview plus reproducible ZIP in P0, and defer managed Release/Deploy to P1. Acceptance: Draft cannot Publish, Preview is attempt/revision-pinned, unsupported deploy is explicit, and clean ZIP runs.
17. **X017 — Recovery vote.** Undo, Restore, RevertChangeSet, and RollbackRelease remain four append-only commands with distinct permissions/evidence. Acceptance: restart-safe Undo, history-preserving Restore, revalidated Revert, and source-independent Release rollback all work.
18. **X018 — Screenshot vote.** Core state matrix runs at 1440×900; Home, Canvas, Preview, and generated app also cover 1920×1080 and 390×844; generated normal/loading/empty/error states cover 390 and 1440. Acceptance: manifest pins build/revision/viewport/state and any missing core state is Incomplete.
19. **X019 — Performance vote.** Hard interaction budgets: primary feedback ≤50 ms p95, Canvas select/zoom/pan ≤100 ms p95, drag frames ≤16.7 ms p95 with no >50 ms long task at 10/500, editor input ≤50 ms, focus shell ≤500 ms/heavy panes ≤1500 ms, placeholder ≤300 ms. Journey targets: hot patch feedback ≤3 s, golden cold build ≤20 s, cached compare ≤1 s and uncached ≤5 s. Acceptance: production measurements record environment and hard interaction failure blocks.
20. **X020 — P0 non-goals vote.** P0 is one real React/Vite/TypeScript client demo vertical slice. Arbitrary frameworks/languages, server hosting, real third-party DB/auth, managed/multi-tenant deploy, native apps, repo import/Git sync, live code co-edit, marketplace, arbitrary package/network, automatic infrastructure, full DesignSystem editor, full mobile editing, arbitrary design import, and magic pixel-perfect round-trip are deferred. Acceptance: unsupported prompts receive structured `export-only`, `unsupported`, or `planned` outcomes before generation.

## Cross-lane issues to adjudicate

1. Initial executor technology and local-Demo production labeling.
2. Normalized file/revision schema and blob-storage boundary.
3. Framework, version, base-image, and package policy matrix.
4. Preview source-map and visual-selection binding contract.
5. Design-system token schema and visual lint thresholds.
6. System-prompt versioning, evaluation corpus, and provider portability.
7. Static deployment target and local Demo substitute.
8. Branch/merge scope for the first implementation wave.
9. Screenshot critique automation and independent review checklist.
10. Retirement of misleading deterministic production generation behavior.
