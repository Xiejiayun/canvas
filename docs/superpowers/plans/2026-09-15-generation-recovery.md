# Generation Recovery Implementation Plan

> **For agentic workers:** Execute the independently owned backend, provider and frontend tasks in parallel, then integrate and review their shared contract.

**Goal:** Preserve generation work across server interruption and resume it from the same canvas.

**Architecture:** Persist each generation request and checkpoint in PostgreSQL. Use a fenced lease for execution, provider checkpoint restoration for continuation, and workspace projection plus a streaming resume endpoint for the UI.

**Tech Stack:** TypeScript, PostgreSQL, Fastify, React, Node >=24 and pnpm >=10.

**Spec:** `docs/superpowers/specs/2026-09-15-generation-recovery-design.md`

## Global Constraints

- Scope every operation to project, board and initiating actor; preserve existing access checks.
- Save no credentials or raw provider exceptions.
- Retain cancellation and deployment draining without a maximum generation duration.
- Use the existing database and dependencies.

### Task 1: Durable server lifecycle

Files: `packages/product-runtime/src/workspace-handler.ts`, `packages/product-runtime/src/postgres-runtime.ts`, a focused generation-run module/store, the existing migration registry, and PostgreSQL contract tests.

Interface: workspace `generations` expose generationId, prototypeId, status, canResume, intent, kind, scope, anchor, timestamps, progress, pagePreviews and sanitized failure. `POST /generations/:id/resume` returns the same stream/result as creation.

- [x] Add an additive migration and create/claim/checkpoint/finish store methods with owner fencing.
- [x] Persist normalized input and pinned context before provider execution; retain all completed page previews.
- [x] Resume using the stored request and provider checkpoint; commit one artifact/board placement.
- [x] Verify interruption/restart, duplicate resume, stale owner, scope isolation and completed replay using PostgreSQL.

### Task 2: Provider checkpoints

Files: `packages/product-runtime/src/prototype-generation-provider.ts`, `packages/product-runtime/src/copilot-prototype-generation-provider.ts` and their tests.

Interface: `resumeCheckpoint?: PrototypeGenerationCheckpoint` and `onCheckpoint?(checkpoint): Promise<void>` on generation input.

- [x] Define versioned checkpoint data for plans, sources, valid documents and completed task summaries.
- [x] Await checkpoints before publishing completed page previews and before final return.
- [x] Restore files and plan into a fresh provider run; retain completed work and repeat required inspection.
- [x] Verify interrupted Copilot and HTTP model generation resumes without discarding saved content.

### Task 3: Browser recovery

Files: client model, product adapter, workspace reducer, App, WorkspaceShell, related focused tests.

- [x] Parse durable runs into conversation entries and generation placeholders, preserving page documents.
- [x] Add a visible resume action and use the scoped streaming endpoint.
- [x] Poll live runs so reload during execution or lease expiry converges to the server state.
- [x] Verify reload, retry failure, completion replacement and absence of duplicate artifacts.

### Task 4: Integrate and prove the user flow

Files: `apps/product/src/server/app.ts`, HTTP route tests, a focused acceptance script and recovery documentation.

- [x] Register resume as a generation route, including streaming, cancellation and deployment drain behavior.
- [x] Run a real PostgreSQL/server/browser interruption and resume flow using a controlled provider; capture screenshots and assertions.
- [x] Run `pnpm verify` and relevant PostgreSQL tests; fix regressions and review the final diff.
- [x] Record validation and limits, then commit the complete fix on the requested branch.
