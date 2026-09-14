# Web Canvas History Implementation Plan

> **For agentic workers:** Execute the following tasks with the available collaboration tools, with independent review before merge.

**Goal:** Persist and reopen multiple Web canvases from both home lists.

**Architecture:** A canvas is an independently persisted board in the existing project. Its catalog records metadata; existing operations receive an explicitly validated board scope.

**Tech Stack:** TypeScript, React, Fastify, PostgreSQL, Vitest, Node test runner, Chromium.

**Spec:** `docs/superpowers/specs/2026-09-14-web-canvas-history.md`

## Global constraints

- Node >=24 and pnpm >=10; no new production dependency.
- Preserve existing project authorization, immutable revisions and migration checksums.
- Preserve legacy default-board access and Desktop local sessions.
- Work in `user/jiaxie/web-session-history`; merge only after review and checks.

### Task 1: Durable canvas catalog and scoped comments

Files: `packages/persistence-postgres/src/canvas-store.ts`, `migrate.ts`, `index.ts`, `canvas-comment-store.ts`, corresponding PostgreSQL contracts.

Interface: `PostgresCanvasStore.get(tenantId,projectId,canvasId)`, `list(tenantId,projectId)`, and `create(record)` returning `{canvas,replayed}`. Records contain tenantId, projectId, canvasId, title, intent, createdBy, createdAt; summaries add updatedAt and prototypeCount. Comment store methods accept optional boardId, with undefined representing legacy null.

- [x] Prove repeated creation and conflicting IDs, scope filtering and independent counts in isolated PostgreSQL.
- [x] Append the catalog/comment migration and implement store methods with parameterized SQL.
- [x] Run persistence unit tests and PostgreSQL contracts.

### Task 2: Complete runtime board scope

Files: `packages/product-runtime/src/postgres-runtime.ts`, workspace/comment/presence/workflow handlers, `packages/persistence-postgres/src/project-context-save-facade.ts`, `apps/product/src/server/app.ts`, runtime tests.

- [x] Register GET/POST canvases and initialize metadata plus board atomically.
- [x] Resolve requested board before routing; retain legacy fallback only when scope is absent.
- [x] Bind all writes, task permissions, comments/presence, workflows and project context pins to the correct board.
- [x] Verify create/reopen/restart, legacy retention, foreign-board rejection and cross-board isolation using the actual runtime.

### Task 3: Web catalog and navigation

Files: `apps/product/src/client/canvas-sessions.ts`, `App.tsx`, `product-adapter.ts`, `WorkspaceShell.tsx`, comments/presence clients, workspace state and corresponding tests.

- [x] Add strict catalog decoding and URL board-scoping helpers.
- [x] Feed both home lists from the server catalog, with visible loading/errors and retry.
- [x] Create a board before generation, and open selected boards with request cancellation/stale-result guards.
- [x] Preserve selected canvas in URL, refresh the catalog on returning home, and scope downstream clients.
- [x] Test multiple cards, scoped requests, stale navigation and independent undo state.

### Task 4: Browser acceptance, review and merge

- [x] Run browser/HTTP/PostgreSQL create-three, list, reopen, edit, refresh and restart acceptance, recording evidence under output.
- [ ] Run `pnpm verify` and `pnpm test:postgres`.
- [x] Review the complete diff independently and resolve all actionable findings.
- [ ] Fetch and integrate origin/main, push the feature branch, open PR, wait for CI and merge after it passes.
- [ ] Confirm remote main includes the fix and inspect its deployment result.
