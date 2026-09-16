# Generation Continuation Implementation Plan

**Goal:** Keep a valid generation deliverable when auxiliary planning, research, or review cannot complete, and report the limitation honestly.

**Architecture:** Preserve the existing provider, durable run, and client flow. Add a skipped step and bounded diagnostic warnings; carry them through checkpoints, model prompts, streaming, saved results, and both clients. Source validity, edit scope, persistence, cancellation, authentication, and credential/process isolation remain required.

**Tech Stack:** TypeScript, Copilot SDK, OpenAI-compatible HTTP, PostgreSQL, React, Node test runner, Vitest.

**Spec:** User's authorized change on 2026-09-16: unsuccessful searches must not stop the whole generation; inspect and fix equivalent recoverable blockers, verify, and open a PR targeting main.

## Execution

- [x] Add regression coverage for unsuccessful search, missing preparatory tools, missing plans, unavailable/rejected reviews, and skipped-checkpoint recovery.
- [x] Copilot: retain bounded repair attempts, skip exhausted non-artifact work with warnings, use the original request after malformed planning, and accept valid source without requiring separate preview or inspection calls. Keep actual search evidence checks and supply limitations to later turns.
- [x] OpenAI-compatible generation: fall back from malformed design/page plans, preserve valid source when review is unavailable or remains unapproved after refinement, and report skipped review honestly.
- [x] Keep active shell/file operations consistent before snapshots, protect durable save/lease and cleanup boundaries, and prevent an optional progress observer from failing persistence.
- [x] Extend frontend and desktop parsing, progress labels, saved-state restoration, and result acceptance for skipped steps and warnings. Do not label skipped work as reviewed or complete.
- [x] Run targeted provider/client/durable tests, repository verification, and render-backed interaction checks. Record tested versus unavailable live-provider boundaries.
- [x] Review the combined diff and integrate current origin/main.

**Delivery:** After verification, push the isolated branch and create an unmerged PR with base main and explicit validation results.

## Verification contracts

An unsuccessful search returns a valid artifact with zero invented sources, a skipped search step, and a warning. Later model turns receive that warning. Saved/replayed progress preserves it. Invalid artifacts, cancelled requests, write conflicts and failed durable saves cannot be reported as completed. Missing visual inspection produces a usable draft marked as unreviewed, never a claim of visual acceptance.

**Validated:** `VITEST_MAX_WORKERS=1 pnpm verify` passed, including 713 Product and 85 Desktop tests and the built server entrypoint check. Real PostgreSQL recovery contracts passed (2/2); shell recovery passed with the opt-in Docker test enabled (10/10). Browser acceptance confirmed creation, durable reload, and warning readability at 1280x720 and 390x844 using real provider/runtime/PostgreSQL/HTTP/App with controlled SDK responses. No live model or production generation was run. Initial unconstrained Windows browser tests timed out; the full suite passed with one Vitest worker.
