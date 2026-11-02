# Product quality milestones

This backlog follows the 2026-11-02 product assessment. A feature existing in
source does not establish that it is deployed or that users accept its results.
Each milestone must pass the local CI gate and be reviewed before its PR is
merged to `main`. Production publication is a separate operation.

## M1 — Discover and continue unfinished Web tasks (implemented)

Source implementation and focused acceptance are complete. The PR's local CI
receipt establishes the exact verified commit; this document is not a CI receipt.

- Catalog state comes from durable, tenant/project/board-scoped generation runs.
  Running, interrupted and failed tasks remain visible with zero final artifacts.
- Expired worker leases become interrupted; completed runs stop requesting
  attention. Task activity affects recent ordering and exposes only counts,
  without loading checkpoints, provider configuration or another project's runs.
- Poster and Scene count as artifacts and have working library categories.
- Recovery explains whether the request, checkpoint and page previews are saved.
  Existing ownership and edit authorization still control resume.
- Acceptance: real PostgreSQL, server crash/restart, homepage discovery, reopening,
  checkpoint resume, unchanged saved page bytes, one final artifact, clean reload,
  account/project isolation, browser layout and required local CI.
- Desktop SQLite recovery and cloud continuity need separate acceptance. Native
  library covers currently identify the artifact and open it; rendered native
  covers are a follow-up, not a claim of this milestone.

## M2 — Accept rendered and meaningful results (next)

Extend native Poster/Scene generation beyond schema and minimal visibility checks.
Reuse the existing renderer and model review mechanisms. Define explicit,
bounded checks for the selected deliverable, surface review limitations, and
retain rejected work for repair. Test blank/occluded scenes, unreadable/overflowing
posters and recovery from rejection. Live model result quality needs a separate
representative task set; controlled-provider tests establish protocol behavior.

## M3 — Complete one valuable creation journey

Initial product hypothesis: product managers and small teams turn requirements
and references into editable interaction proposals. Validate requirements and
reference input → alternatives → selection → local revision → review → final
handoff. Make capabilities, account requirements, language and errors consistent.
Do not present every experimental output as equally mature.

## M4 — Broaden executable tasks and professional handoff

Inventory account/provider support before adding workflow adapters. Expose useful
task templates and explicit prerequisites. Research/browser/image operations
need execution, provenance, permission and recovery tests. Office exports need
real document workflows and compatible editing, not just format support.

## M5 — Preserve long-term work

Validate desktop persistence, cross-device continuity, project memory retrieval,
external references, collaboration and permission-aware context. Keep source
documents and decisions connected to subsequent edits. Avoid silently treating
local work as cloud-synced.

## M6 — Measure accepted value

Record task acceptance, time/cost to an accepted result, revision rounds, handoff
usage and repeat editing with appropriate privacy boundaries. Run representative
tasks repeatedly and pilot real projects with target users. Activation, retention
and willingness to pay cannot be verified solely by repository tests.

The backlog covers observed gaps; it is not evidence that every competitor
feature should be implemented. Reorder based on failed acceptance criteria and
real user outcomes. Keep unresolved validation and external dependencies explicit.
