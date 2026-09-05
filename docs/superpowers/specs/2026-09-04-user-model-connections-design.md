# User Model Connections Design

## Status

Approved by the user through delegated design authority on 2026-09-04.

## Goal

Canvas must generate editable Web, Mobile, and Diagram prototypes through a user-configured OpenAI-compatible model connection. Aerial is one compatible provider, not a product default. Anonymous users can configure and use a local connection without signing in. Signed-in users can explicitly save one global connection to their account and use that same encrypted connection from Web and Windows.

## Product contract

- One active connection per user in the first version.
- Fields are protocol (`openai-responses` or `openai-chat-completions`), base URL, model ID, timeout, and optional API key.
- Connection testing exercises the selected generation protocol and model; listing `/models` alone is not success.
- Web, Mobile, and Diagram creation and direct semantic regeneration use the configured connection. Blank Canvas remains model-free.
- A configured path never silently falls back to deterministic fixtures. Missing, rejected, or invalid configuration produces a visible actionable error.
- Anonymous Web settings live only in renderer memory. Refreshing the page clears the API key.
- Anonymous Windows settings remain local and are encrypted with Electron `safeStorage`.
- Signing in is optional. It adds explicit `Save to account`, `Use account connection`, and `Remove from account` actions.
- Saving to an account never happens automatically. An account connection is loaded automatically only when a device has no local connection; otherwise Canvas shows both sources and keeps the current local connection until the user chooses.
- Public reads return `hasApiKey`, never the API key or encrypted envelope.

## Architecture

### Shared connection model

The runtime owns one closed `ModelConnectionDraft` validator and one `OpenAiModelConnection` public shape. Desktop and Web use the same field names and protocol values. Provider-specific names do not appear in the contract.

```ts
type ModelProtocol = "openai-responses" | "openai-chat-completions";

interface ModelConnectionDraft {
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  apiKey?: string;
  clearApiKey?: boolean;
}

interface PublicModelConnection {
  version: number;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  hasApiKey: boolean;
  verifiedAt: string;
  updatedAt: string;
}
```

The base URL contains no credentials, query, or fragment. Loopback HTTP is allowed only in the local Vite server and Electron main process. The hosted Product runtime accepts HTTPS endpoints that resolve to public addresses and revalidates redirects to prevent SSRF.

### Encrypted account persistence

PostgreSQL stores one row per `(tenant_id, actor_id)` in `user_model_connection`. Public fields are stored as typed columns. The API key is stored as an AES-256-GCM envelope containing key ID, 12-byte nonce, ciphertext, and authentication tag. Additional authenticated data binds the ciphertext to tenant, actor, protocol, and normalized base URL.

The 32-byte master key is read from `MODEL_CONNECTION_ENCRYPTION_KEY_FILE`. Production startup fails if account connection persistence is enabled without a valid key. Azure mounts the file from Key Vault. Key values, plaintext credentials, Authorization headers, and encrypted payloads are excluded from logs and API responses.

Saving is optimistic and versioned. The server tests the exact candidate connection before encrypting and committing it. Updating a connection without a replacement key preserves the existing key only when the normalized base URL is unchanged. Changing the endpoint requires a replacement key or explicit keyless verification.

### HTTP API

Authenticated browser sessions use:

- `GET /api/account/model-connection` — public metadata or `404`.
- `POST /api/account/model-connection/test` — test supplied public fields with a supplied replacement key or the saved key for the same endpoint.
- `PUT /api/account/model-connection` — test and save with `expectedVersion`.
- `DELETE /api/account/model-connection` — delete with `expectedVersion`.

Anonymous Web never persists credentials. It calls the same test/generation service with an ephemeral draft carried in the request. The local Vite middleware accepts loopback URLs. The hosted runtime accepts only safe public HTTPS endpoints.

Existing Project generation requests gain an optional ephemeral connection. The resolution order is:

1. an explicitly supplied ephemeral connection for this request;
2. the authenticated actor's saved account connection;
3. `409 model_connection_required`.

There is no deterministic fallback for editable prototype kinds.

### Runtime generation

`OpenAiPrototypeGenerationProvider` remains the only OpenAI-compatible transport. A request-scoped resolver constructs it from the resolved user connection. The resolver is bound to the authenticated actor in `workspaceHandlerFor(actorId)`, so credentials cannot cross users.

Generated output remains closed by JSON Schema and `validatePrototypeArtifactDocument`. Meaningless self-navigation is safely removed; unknown references and invalid structures still fail closed. Provider errors preserve HTTP category without exposing response bodies or credentials.

### Web client

The desktop-only dialog becomes a shared `ModelConnectionDialog`. A small client-side controller owns anonymous settings in memory, account metadata, test state, and the selected source (`local` or `account`). Any field edit invalidates the prior successful test. Save-to-account is enabled only for an authenticated user and performs a server-side retest.

The Web product adapter passes ephemeral settings only when local mode is selected. Account mode sends no credential. Creation is disabled until the chosen connection has passed the exact generation probe.

### Windows client and account sync

Electron continues to keep anonymous/local credentials under `safeStorage`. When the user explicitly saves to an account, the desktop main process sends the candidate over HTTPS to the Canvas Product API. The existing Google desktop OAuth result is extended to retain an access token and expiry in `safeStorage`; the Product API verifies that token with Google's user-info endpoint before allowing account-connection operations. Refresh tokens remain local and are used only to renew the Google access token.

The Canvas server origin is deployment configuration (`CANVAS_ACCOUNT_ORIGIN`), not a provider URL. Account-mode generation runs on the Canvas server so the encrypted provider key is never returned to Electron. Local-mode generation continues in Electron main and can reach loopback providers.

### Error handling

- Missing connection: show `Configure model connection` and open the dialog.
- Failed test: retain entered fields, clear the verified state, and show the protocol endpoint/status.
- Unauthorized provider: report that the API key was rejected without echoing it.
- Account save conflict: reload public metadata and require the user to review before overwriting.
- Server unavailable on Windows: retain the local connection and offer local generation; do not copy an account key to the device.
- Invalid generated graph: perform one bounded repair attempt, then show the validation error.

## Migration and compatibility

- Add one checksum-tracked PostgreSQL migration; existing projects and global deployment provider settings remain readable during rollout.
- System-owned workflow providers continue using deployment configuration. This feature changes user-initiated prototype generation, not background research/image infrastructure.
- Existing desktop `model-settings.json` and encrypted credential remain valid as the local source.
- The old `/api/dev/diagram-generation` internal route is replaced by `/api/dev/prototype-generation`; no public compatibility alias is required.

## Verification

- Validator, encryption round-trip/tamper/AAD, and redaction unit tests.
- PostgreSQL contracts proving per-user isolation, optimistic updates, key preservation rules, and deletion.
- HTTP tests for unauthenticated denial of account persistence and authenticated public metadata without secrets.
- Runtime tests proving ephemeral-over-account resolution and no fixture fallback.
- Product adapter tests for Web, Mobile, Diagram, missing configuration, and account/local source selection.
- Desktop tests for safeStorage local use, Google-authenticated account API requests, and server fallback behavior.
- Real Aerial Responses API smoke for two distinct Web/Mobile prompts, followed by visual browser inspection.
- Packaged Windows-compatible build and desktop service smoke.

## Acceptance criteria

1. A new user can enter arbitrary compatible URL/model/key values and pass a real protocol test.
2. Two different prompts produce distinct editable LLM-generated prototypes.
3. No editable Web/Mobile/Diagram generation uses the fixture provider after connection selection.
4. Anonymous users can generate without signing in and no Web credential survives refresh.
5. Signed-in users can explicitly save one encrypted account connection and retrieve only redacted metadata.
6. Separate actors cannot read, use, update, or delete each other's connection.
7. Windows local mode uses `safeStorage`; account mode uses the server without receiving the saved key.
8. Existing Canvas data, desktop local settings, and system workflow providers continue to work.
