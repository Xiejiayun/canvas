# User Model Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let anonymous and signed-in users configure one OpenAI-compatible connection and generate editable prototypes from Web and Windows without fixed provider defaults.

**Architecture:** Keep anonymous credentials client-local, persist signed-in account credentials as AES-256-GCM envelopes keyed by actor, and construct `OpenAiPrototypeGenerationProvider` per request. Web and Windows share redacted account metadata and server-side account generation while Windows retains `safeStorage` local mode.

**Tech Stack:** TypeScript, React 19, Vite 7, Fastify 5, Electron 39, PostgreSQL, Node crypto, Vitest and Node test.

**Spec:** `docs/superpowers/specs/2026-09-04-user-model-connections-design.md`

## Global Constraints

- One active connection per `(tenantId, actorId)`.
- Never return or log plaintext keys, encrypted envelopes, or Authorization headers.
- Never silently fall back to deterministic generation for Web, Mobile, or Diagram.
- Account writes test the exact protocol endpoint before persistence.
- Anonymous Web credentials are memory-only; anonymous Windows credentials remain under `safeStorage`.
- Loopback HTTP is local-only; hosted server requests require SSRF-safe public HTTPS.

---

### Task 1: Shared validation and credential encryption

**Files:**
- Create: `packages/product-runtime/src/model-connection.ts`
- Create: `packages/product-runtime/test/model-connection.test.ts`
- Modify: `packages/product-runtime/src/index.ts`
- Modify: `packages/product-runtime/src/config.ts`

**Interfaces:**
- Produces: `normalizeModelConnectionDraft(value, requireModel)`, `ModelCredentialCipher`, `PublicModelConnection`.

- [ ] Write tests for closed fields, URL policy, timeout/model bounds, AES-256-GCM round trip, wrong actor AAD, and tamper rejection.
- [ ] Run `pnpm --filter @societas/product-runtime test` and confirm the focused tests fail.
- [ ] Implement validation and a cipher that reads a 32-byte base64url key file and emits a versioned envelope.
- [ ] Add `MODEL_CONNECTION_ENCRYPTION_KEY_FILE` parsing without putting key bytes in environment or logs.
- [ ] Run Product Runtime tests and typecheck.

### Task 2: Per-user PostgreSQL store

**Files:**
- Modify: `packages/persistence-postgres/src/migrate.ts`
- Create: `packages/persistence-postgres/src/user-model-connection-store.ts`
- Create: `packages/persistence-postgres/test-postgres/user-model-connection.contracts.ts`
- Modify: `packages/persistence-postgres/test-postgres/postgres.contract.test.ts`
- Modify: `packages/persistence-postgres/src/index.ts`

**Interfaces:**
- Produces: `PostgresUserModelConnectionStore.get`, `.save`, and `.delete` with optimistic versions.

- [ ] Add a checksum-tracked migration for typed public columns and an opaque JSONB credential envelope.
- [ ] Write contracts proving actor isolation, version conflict, key preservation, endpoint-change rules, and deletion.
- [ ] Implement transactional store operations scoped by tenant and actor.
- [ ] Run persistence unit/type checks and PostgreSQL contracts when Docker/Testcontainers is available.

### Task 3: Account settings API and request-scoped generation

**Files:**
- Create: `packages/product-runtime/src/model-connection-handler.ts`
- Create: `packages/product-runtime/test/model-connection-handler.test.ts`
- Modify: `packages/product-runtime/src/postgres-runtime.ts`
- Modify: `packages/product-runtime/src/workspace-handler.ts`
- Modify: `apps/product/src/server/app.ts`
- Modify: `apps/product/src/server/app.test.ts`

**Interfaces:**
- Consumes: store, cipher, authenticated `ProductRequestIdentity`.
- Produces: account GET/test/PUT/DELETE routes and a per-actor prototype provider resolver.

- [ ] Write handler tests for authentication, redaction, test-before-save, conflicts, and cross-actor isolation.
- [ ] Add a provider probe that sends `Reply with OK.` to the selected Responses or Chat endpoint.
- [ ] Bind a saved connection to `workspaceHandlerFor(actorId)` and remove deterministic prototype fallback.
- [ ] Add optional ephemeral connection input with safe endpoint validation.
- [ ] Run server, runtime, and workspace handler tests.

### Task 4: Shared Web settings experience

**Files:**
- Rename: `apps/product/src/client/DesktopSettingsDialog.tsx` to `apps/product/src/client/ModelConnectionDialog.tsx`
- Create: `apps/product/src/client/model-connection-client.ts`
- Create: `apps/product/src/client/model-connection-client.test.ts`
- Modify: `apps/product/src/client/App.tsx`
- Modify: `apps/product/src/client/desktop-runtime.ts`
- Modify: `apps/product/src/client/product-adapter.ts`
- Modify: `apps/product/src/client/product-adapter.test.ts`
- Modify: `apps/product/src/client/styles.css`
- Modify: `apps/product/vite.config.ts`

**Interfaces:**
- Produces: one dialog/controller for local and account sources; Product adapter receives a connection resolver.

- [ ] Write tests proving field edits invalidate verification and anonymous keys never enter storage.
- [ ] Generalize the dialog and expose it from Web home and desktop menus.
- [ ] Replace hardcoded Aerial values in Vite with request-supplied validated settings.
- [ ] Route Mobile, Web, and Diagram through `/api/dev/prototype-generation`; keep Blank model-free.
- [ ] Run Product tests, typecheck, lint, and a browser interaction smoke.

### Task 5: Windows account sync

**Files:**
- Modify: `apps/desktop/src/main/desktop-google-oauth.ts`
- Modify: `apps/desktop/src/main/desktop-account-store.ts`
- Create: `apps/desktop/src/main/account-model-client.ts`
- Create: `apps/desktop/src/main/account-model-client.test.ts`
- Modify: `apps/desktop/src/main/desktop-model-service.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/preload/index.ts`
- Modify: `apps/desktop/src/main/model-settings.ts`
- Modify: `apps/desktop/src/main/*.test.ts`

**Interfaces:**
- Produces: local/account connection source selection; account calls authenticated with a verified Google token; no API returns the provider key.

- [ ] Extend the encrypted Google session with access-token expiry and refresh support.
- [ ] Add HTTPS account client tests for redaction, auth, timeout, and offline fallback.
- [ ] Keep local generation in Electron main and route account generation to Product.
- [ ] Preserve existing local model settings on upgrade and require explicit account save.
- [ ] Run desktop tests, typecheck, build, and lifecycle smoke.

### Task 6: Reliability, deployment, and end-to-end proof

**Files:**
- Modify: `packages/product-runtime/src/prototype-generation-provider.ts`
- Modify: `packages/product-runtime/test/prototype-generation-provider.test.ts`
- Modify: `infra/azure/modules/workload.bicep`
- Modify: `infra/azure/README.md`
- Modify: `.github/workflows/deploy-azure.yml`

**Interfaces:**
- Consumes: Key Vault-mounted model-connection master key.
- Produces: deployable encrypted account persistence and validated generated artifacts.

- [ ] Keep the self-navigation normalization regression and run the complete Product Runtime suite.
- [ ] Mount `model-connection-encryption-key` as a file available only to Product.
- [ ] Update deployment validation without exposing secret values.
- [ ] Run repository typecheck, lint, unit tests, build, and Azure template tests.
- [ ] Use a real Aerial key to generate distinct Web and Mobile documents and inspect them in the browser.
- [ ] Review `git diff --check`, scope, secret scans, and the acceptance criteria before delivery.
