# Copilot tools E2E implementation plan

**Goal:** Complete native Copilot tool workflows through interactive execution, validated editable artifacts, persistence, preview and usable exports.

**Architecture:** Preserve the existing Copilot provider and Canvas revision contracts. Add owned tool workspaces, an isolated terminal executor, a shared interaction protocol and authentic execution evidence.

**Tech stack:** TypeScript, Copilot SDK 1.0.13/runtime 1.0.83, Fastify, React, Electron, PostgreSQL, Docker and SVG rasterization.

**Spec:** `docs/superpowers/specs/2026-09-13-copilot-tools-e2e-design.md`

## Constraints

- Preserve credential ownership, official SDK usage, current provider selection and existing artifact validators.
- No shell fallback outside the verified container boundary; no arbitrary external MCP/plugin discovery.
- Generation interaction responses are actor-owned, expiring and cancellation-aware.
- Source evidence comes from successful tools; produced files must remain useful after workspace cleanup.
- Do not confuse mock/fixture checks with live model, database or OAuth verification.

## 1. Interactive transport and UI

Owner: interaction agent. Files: new `generation-interaction.ts` shared contract and server broker; provider input type and runtime handler pass-through; product NDJSON parser, adapters, state, assistant UI; Desktop main/preload IPC and account client.

Interface: `PrototypeGenerationInput.onInteraction?: GenerationInteractionHandler`, request union question/permission; response union answer/permission/cancel. Server adds ID and expiry and resolves through an authenticated POST.

- [x] Implement validated shared types and bounded app-scoped pending broker.
- [x] Thread handler through both generation routes and NDJSON with ownership/Origin checks.
- [x] Connect Web and Desktop UI responses, pending/error/cancel state and parallel variants.
- [x] Verify real HTTP question-response-result sequencing and cross-user/duplicate/expired/disconnected behavior plus Desktop isolation.

## 2. Tool workspace and native policy

Owner: parent. Files: `copilot-prototype-generation-provider.ts`, new workspace/tool policy modules and tests, packaged Canvas skill.

- [x] Separate credentials/configuration from readable working files; seed request, artifact schema, context and references.
- [x] Register web fetch, GitHub reads, bounded native file tools, questions, skills and subagent tools.
- [x] Validate path/URL/tool permissions and inherited subagent limits; preserve explicit credential cleanup.
- [x] Support validated file-based artifact submission and retained source deliverables.
- [x] Publish bounded actual tool progress and attribute research evidence to its originating task.
- [x] Verify positive tool workflows and meaningful boundary failures.

## 3. Isolated terminal execution

Owner: runtime agent. Files: new `copilot-shell-tools.ts`, tests, `Dockerfile.copilot-tools`, verification script.

- [x] Implement isolated terminal interfaces with bounded container execution, exit-code handling and read/write/list/stop operations.
- [x] Synchronize only bounded regular workspace files; never expose runtime configuration or credentials.
- [x] Enforce resource/network/capability restrictions, cancellation and complete cleanup.
- [x] Build the executor image and prove real command output, persisted changes, failed-exit handling and sentinel/network isolation.

## 4. Semantically correct exports and browser roundtrip

Owner: export/E2E agent. Files: shared diagram SVG renderer, server raster exporter and tests, actual-byte download helper, live browser verification scripts. Coordinate shared UI edits with interaction owner.

- [x] Preserve diagram geometry, shapes, labels, arrows and bounds in SVG and PNG; package necessary fonts.
- [x] Deliver actual image/vector files through existing JSON transport contracts.
- [x] Extend browser acceptance through edit, save, reload, history and export; inspect output visually.

## 5. Integration and completion audit

Owner: parent, with independent review after implementation.

- [x] Run live SDK tool workflow against the connected account with exact tool/exit evidence.
- [x] Verify questions in the rendered application and Desktop transport.
- [x] Exercise durable PostgreSQL save/reopen contracts and UI preview/export paths.
- [x] Run `pnpm verify`, appropriate database and container packaging checks.
- [x] Review final changes and resolve findings. Map each spec acceptance item to authoritative evidence before closing the goal.

## 6. Scoped Copilot editing and hosted terminal integration

The implementation audit exposed two additional gaps required by the original complete-E2E objective: queued editing used a global fake/Aerial path, and Azure Container Apps cannot host the local Docker daemon.

- [x] Preserve the trusted requester on queued tasks and resolve that requester's selected account model.
- [x] Reuse the same Copilot loop with canonical-document edit schema, seeded files and strict selection/page boundaries; preserve candidate Preview/Apply/history.
- [x] Bridge queued questions and permission responses through actor-owned task polling, with cancellation/expiry/restart semantics.
- [x] Implement and locally verify a custom Dynamic Sessions supervisor and adapter; prepare disabled-by-default pool/RBAC deployment.
- [x] Verify real scoped Copilot edit and add-node flows, actual candidate review/application and durable readback.
- [x] Finish final repository/container checks and prepare remaining cloud activation as a concrete reviewable action; do not label a locally simulated Azure gateway as live Azure evidence.

## 7. Latest-main optimization and release

The user subsequently authorized fetching latest main, continued optimization, a PR targeting main, merge after validation, production deployment and real production verification, followed by an HTML report. New session-pool activation and a separate activation/rollback exercise are deferred. The optional pool implementation remains disabled; this release must operate correctly using the capabilities available in the existing environment.

- [x] Preserve previous work in a local checkpoint and rebase onto current main `75fbc17`, retaining responsive Web/Mobile flows and all tool/edit behavior.
- [x] Detect usable terminal capability before model/session setup; omit unavailable terminal tools and instructions, and avoid cleanup masking a valid artifact after a failed startup.
- [x] Extend canonical edit schemas for responsive experience, actions, state and presentation; preserve unselected data and apply text-fit checks to actual rendering semantics.
- [ ] Run focused regressions, full `pnpm verify`, real PostgreSQL contracts and independent review on the final tree.
- [ ] Push the reviewed branch, create a PR targeting main, inspect exact-head CI, resolve findings, and merge when clean.
- [ ] Follow the existing main-triggered deployment to a ready production revision and verify the real public and authenticated product paths without local auth fixtures.
- [ ] Deliver a standalone HTML report with optimization rationale, concrete test/release results, evidence links and explicit limits.

Final local evidence and its limits: `docs/copilot-tools-e2e-verification.md`.
