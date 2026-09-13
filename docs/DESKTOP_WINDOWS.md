# Canvas Desktop for Windows

## Product contract

Canvas Desktop reuses the Web editor and keeps desktop-only authority in the
Electron main process. The renderer never receives Node.js access, OAuth tokens,
or stored model credentials. A newly entered model key crosses the preload bridge
once for encryption and can never be read back by the page.

```text
React/Vite renderer
  -> narrow preload bridge
    -> Electron main process
      -> local session database
      -> encrypted credentials
      -> model provider
      -> optional Google identity
      -> future sync transport
```

Local work remains available without signing in. Google identity links the local
account to future server sync; it does not own or gate local session data.

The Windows client stores workspace sessions in `canvas.sqlite3` under Electron's
per-user application-data directory. Each save increments a local revision and
coalesces a versioned workspace mutation in `sync_outbox`. A future server adapter
can push these stable session IDs and snapshots without changing renderer state or
moving model credentials into the database.

## Model connections

The default profile targets the keyless local endpoint
`http://127.0.0.1:11434/v1`. The settings dialog supports OpenAI-compatible Chat
Completions and Responses APIs, model discovery through `/models`, manual model
IDs, bounded timeouts, and optional keys. Remote endpoints must use HTTPS.
The configured provider generates validated editable Web, Mobile, and Diagram
artifacts; unsupported or invalid model output is rejected before rendering.

API keys are encrypted with Electron `safeStorage` (Windows DPAPI) in a separate
credential file. A credential is bound to its exact Base URL; changing endpoints
never forwards an existing key. The renderer receives only `hasApiKey`.

## Google account

Desktop sign-in requires a Google OAuth client whose application type is
**Desktop app**. The client ID can be entered in Canvas or supplied as
`CANVAS_GOOGLE_CLIENT_ID` when the desktop package is built. The public client ID
is embedded in managed builds, while the Account dialog remains an explicit user
override. No client secret is used.

Canvas opens the system browser, listens on a random `127.0.0.1` callback port,
and verifies state plus PKCE before exchanging the authorization code. The Google
profile and optional refresh credential are stored together in one atomic Windows
DPAPI-encrypted session. The stable `google:<subject>` actor ID is attached
to local sessions and their sync outbox. Disconnecting Google never deletes local
sessions.

## Local capability profile

Local mode keeps creation, editing, Canvas chat, search and organization, local
sessions, exports, model settings, and Google identity available. Features whose
source of truth is still the hosted Product runtime are visibly disabled:
Workflow automation, collaboration comments, members, share links, server artifact
history, server Project Memory, presence, and server-routed model variants. They
can be enabled later by a server capability handshake without changing the local
session format.

Windows integrates native File/Edit/View menus. `Ctrl+N` starts a new Canvas only
after pending local writes are flushed, and `Ctrl+,` opens model settings. Browser
downloads use the native Save dialog instead of silently choosing a path.

## Windows milestones

1. Secure Electron shell and build entry.
2. Durable local session catalog, recovery, and sync-ready identifiers.
3. Encrypted local/custom LLM API configuration and connection testing.
4. Google desktop sign-in through the system browser with PKCE and loopback callback.
5. Desktop interaction polish, capability gating, and end-to-end acceptance.
6. Portable EXE and NSIS installer packaging with hashes and release checks.

Every milestone must pass its targeted tests, lint, typecheck, and build before it
is committed and pushed to `main`.

## Security baseline

- `contextIsolation`, renderer sandboxing, and Web security stay enabled.
- Node integration stays disabled.
- New windows and in-app navigation are denied; HTTPS and mail links open in the
  system browser.
- The preload bridge exposes named operations only.
- Model secrets are encrypted with Electron `safeStorage` and never saved in
  renderer storage or ordinary configuration files.
- Google desktop login uses Authorization Code + PKCE and never embeds a client
  secret in the application.

## Development

```powershell
pnpm install
pnpm desktop:dev
```

The Windows release command is added at the root as
`pnpm desktop:package:windows`.
Set `CANVAS_ACCOUNT_ORIGIN` to the HTTPS Product origin when building releases.
This enables signed-in users to save and use their encrypted account model
connection without returning the provider key to the desktop app.

Version 0.1.1 also exposes **Model Settings → GitHub Copilot**. Sign in to the
desktop app with Google, select **Connect GitHub**, and finish authorization in
the system browser using the same Canvas Google account. Return to the desktop
app, refresh the connection, choose and test a model, then select **Use Copilot**.
This uses the account server's Copilot SDK and encrypted GitHub connection.
The desktop package contains neither a GitHub Client Secret nor a GitHub token.
Use `https://canvas.jeremyxie.com` as `CANVAS_ACCOUNT_ORIGIN` for this deployment.
See [GitHub Copilot connections](GITHUB_COPILOT.md) for server setup and credential
ownership. Local OpenAI models remain available, including while signed out.
