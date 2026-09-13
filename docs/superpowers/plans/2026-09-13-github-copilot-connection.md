# GitHub Copilot Connection Implementation Plan

> **For agentic workers:** Execute these tasks with the current parallel agents and review each owned change before integration.

**Goal:** Connect a signed-in Canvas Web user to their GitHub Copilot subscription and generate editable prototypes.

**Architecture:** Add a separate encrypted account connection and one-use OAuth attempts. Run an isolated official SDK provider behind the existing generation interface, with Web settings and OAuth routes composed into the existing server.

**Tech Stack:** TypeScript, Node 24, Fastify, React, PostgreSQL, GitHub Copilot SDK 1.0.13.

**Spec:** `docs/superpowers/specs/2026-09-13-github-copilot-connection-design.md`

## Global Constraints

- Keep existing OpenAI connection contracts and records readable.
- Keep app/user secrets in server configuration and encrypted storage; never browser payloads, logs, tests, or Git.
- Append migration 33; never change checksummed historical migrations.
- Keep unrelated Azure/Supabase working-tree changes intact.

## Task 1: Validated SDK generation

- [x] Add `CopilotPrototypeGenerationProvider` and `listCopilotModels` / `testCopilotConnection` helpers under product-runtime.
- [x] Reuse the existing schemas, prompts, and document validation; restrict tools to submitting the generated document.
- [x] Test successful documents, invalid output, repair, SDK failures, timeout, and cleanup with injected clients.
- [x] Pin SDK 1.0.13 and typecheck against its hash-verified published declarations.

## Task 2: Encrypted connection and OAuth state

- [x] Append a migration for `user_github_copilot_connection` and one-use authorization attempts.
- [x] Implement actor/tenant storage, optimistic settings updates, credential CAS, disconnect, and non-resurrecting refresh.
- [x] Implement connection status, model lookup, probe, selection, and preferred-provider resolution.
- [x] Verify encrypted credentials, wrong-actor reads, refresh races, state expiration, and replay rejection.

## Task 3: OAuth and server composition

- [x] Parse `GITHUB_COPILOT_CLIENT_ID`, one client-secret source, and the exact redirect URI; fail on partial/unsafe configuration.
- [x] Implement GitHub token exchange/refresh using fixed HTTPS endpoints, bounded responses, and sanitized errors.
- [x] Add authenticated start/status/settings routes and actor/cookie-bound callback validation.
- [x] Wire optional Copilot services into runtime startup and account generation; OpenAI selection deactivates Copilot without removing authorization.
- [x] Verify disabled behavior, required sign-in, CSRF, callback errors, and redirects using Fastify injection.

## Task 4: Web connection settings

- [x] Add a separate Copilot panel and typed API client without changing desktop-local OpenAI settings.
- [x] Handle callback statuses, model selection/probe/save/disconnect, and generation gating.
- [x] Test public response parsing, credential-free requests, selection behavior, and rendered controls.

## Task 5: Delivery checks

- [x] Run changed-package tests, typecheck, lint, and production build; inspect final diff for scope and secret leakage without printing secrets.
- [x] Document local configuration and production secret injection, callback registration, SDK runtime packaging, and user-visible scope.
- [x] Report any unavailable live login, dependency download, browser, database, or deployment verification explicitly.

## Task 6: Pull request and automatic deployment

- [x] Preserve unrelated Supabase infrastructure work outside this pull request.
- [x] Add main-only deployment with an isolated OIDC identity, exact target checks, immutable images, runtime smoke checks, and rollback.
- [x] Configure the scoped Azure identity, repository variables, and the OAuth App secret in the existing Key Vault without changing the live revision.
- [ ] Create the pull request targeting main and verify its GitHub CI, including normal npm installation and Linux container runtime startup.
- [ ] Mark the pull request ready after checks pass; production deployment occurs after merging to main.
