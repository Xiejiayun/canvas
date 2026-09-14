# Personal Google Workspaces Implementation Plan

> **For agentic workers:** Use the available collaboration tools to implement the independent tasks and review the integrated result.

**Goal:** Allow verified Google users to open independent private canvases using only their own bound GitHub Copilot credentials.

**Architecture:** Persist an actor-to-home directory, route authenticated requests to existing project-scoped handlers, and supervise project workers using the shared pool. Keep account credentials independently actor-scoped.

**Tech Stack:** TypeScript, Fastify, React, PostgreSQL, pnpm, Azure Bicep.

**Spec:** `docs/superpowers/specs/2026-09-14-personal-google-workspaces-design.md`

## Global Constraints

- Preserve existing default workspace data and desktop/development behavior.
- Never infer access from a client-supplied actor, project, or board identifier.
- Keep one database pool and the existing account token isolation.
- Do not put secrets into source, test output, or documentation.

## Task 1: Durable personal workspaces

Files: `packages/product-runtime/src/personal-workspace.ts`, its tests, and a new migration in `packages/persistence-postgres/src/migrate.ts`.

Interface: `PersonalWorkspaceDirectory.home(identity)`, `findByProject(projectId)`, `findByBoard(boardId)`, and `list()` return `{ projectId, boardId }` scopes. Provision with the existing transactional baseline initializer and project membership store.

- [x] Test two Google actors, concurrent first access, restart, and forbidden service/API-token provisioning.
- [x] Persist unique actor/home bindings and atomically initialize empty user workspaces; preserve the first configured legacy owner's data.
- [x] Run the new PostgreSQL contracts and migration tests.

## Task 2: Project-scoped runtime dispatch

Files: `packages/product-runtime/src/postgres-runtime.ts`, a focused project worker supervisor, and runtime PostgreSQL contracts.

- [x] Instantiate the existing handlers against a resolved scope and ensure private projects do not inherit configured global owners.
- [x] Dispatch project/board requests only to known scopes, keeping normal membership checks and deliberate shares.
- [x] Supervise existing/new project workers and stop them on shutdown, sharing account services, the agent worker, and the relay.
- [x] Test A/B read/write/export/candidate/presence boundaries and persistence across restarts.

## Task 3: Browser and credential regression

Files: `apps/product/src/client/App.tsx`, authentication entry components/adapters and their tests; `packages/product-runtime/test/github-copilot-connection.test.ts`.

- [x] Derive the HTTP project from the authenticated membership and key account/project state so changing accounts cannot reuse a workspace.
- [x] Test separate A/B project request paths and compatible desktop/development behavior.
- [x] Connect two mock GitHub identities, refresh/generate concurrently, disconnect one, and verify the other token remains unchanged.

## Task 4: Public Google deployment policy

Files: Azure Bicep workload modules, `.github/workflows/deploy-azure.yml`, deployment verification scripts/tests, and Google/Azure setup documentation.

- [x] Introduce an explicit public/restricted deployment choice with public Google access selected by default.
- [x] Omit allowlist secret requirements in public mode while preserving authentication and owner configuration.
- [x] Verify both policy modes and document external Google audience plus the remaining live authorization boundary.

## Task 5: Integrated verification

- [x] Review the combined diff and scan for leaked credentials.
- [x] Run meaningful targeted tests, real PostgreSQL contracts, and `pnpm verify`.
- [x] Record exact local results and any remaining live Google/GitHub or production deployment step.

## Integration findings handled within the isolation scope

- Partition `packages/outbox-relay-pump` projections per board while preserving the shared receipt cursor, duplicate validation, and undo lineage. Verify interleaved boards and restart recovery.
- Decode personal board/task identifiers in Agent and Presence transports, rejecting malformed escapes and encoded separators. Verify actual encoded routes in the PostgreSQL runtime contract.
- Enroll legacy ownership through the stable actor directory instead of repeating an email-based role grant; guard reassigned emails before and after adoption.
- Keep the original personal home owner stable with a domain-level membership rejection, while retaining explicit collaborators and access-request approval.
- Reject unsupported service-only AI workflow/synthesis operations for account callers; keep account-backed Diagram/Prototype generation and manual blocks available.
