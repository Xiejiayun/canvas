# Google Auth setup

Canvas uses Google OpenID Connect with Authorization Code + PKCE. Authentication
is enforced by the Fastify server before any Project, Workflow, Board, or Agent
API handler runs. Successful accounts receive a stable Canvas `actorId`; the
browser receives only an opaque HttpOnly session cookie, while PostgreSQL stores
only its SHA-256 hash.

## Google Cloud configuration

1. In **Google Auth Platform > Audience**, choose **External** so Google accounts
   outside the project's organization can sign in. Use **Publish app** for the
   intended production release and verify that the status is **In production**.
2. Create an OAuth 2.0 Client ID with application type **Web application**.
3. Add the exact production redirect URI:

   ```text
   https://<your-domain>/api/auth/google/callback
   ```

4. Keep the client secret out of git. The Azure deployment mounts its Key Vault
   reference as a Container Apps secret file.

Canvas requests only `openid email profile`. Google's
[Audience documentation](https://support.google.com/cloud/answer/15549945?hl=en)
explicitly exempts these basic sign-in scopes from the Testing mode test-user
list, warning, and seven-day authorization expiry rules. Do not diagnose every
external login failure as a missing test user. Adding other Google scopes can
remove that exception and require scope verification. Branding verification for
an app name or logo is separate; follow the Google console's actual requirements.
Google Workspace account policies can still restrict authorization.

The consent-screen audience and publishing status must be checked in the Google
console. A healthy Canvas endpoint or a redirect reaching Google does not prove
that an unrelated external account can complete sign-in.

## Runtime settings

Production requires all of the following and fails startup when they are absent
or unsafe:

```text
NODE_ENV=production
DEV_AUTH_ENABLED=false
GOOGLE_CLIENT_ID=<oauth-client-id>
GOOGLE_CLIENT_SECRET=<key-vault-backed-secret>
GOOGLE_REDIRECT_URI=https://<your-domain>/api/auth/google/callback
AUTH_COOKIE_SECURE=true
WORKSPACE_OWNER_EMAILS=owner@example.com
```

Instead of `GOOGLE_CLIENT_SECRET`, set `GOOGLE_CLIENT_SECRET_FILE` to the path of
a mounted secret. Configure exactly one secret source.

Optional access policy and lifetime settings:

```text
AUTH_ALLOWED_EMAILS=owner@example.com,reviewer@example.com
AUTH_ALLOWED_DOMAINS=example.com
AUTH_SESSION_TTL_HOURS=168
```

When both allowlists are empty, any Google account with a verified email may
sign in. When either list is configured, an exact email or exact email domain
must match. Session lifetime is bounded to 1–720 hours.

The deployment default is public Google login. `infra/azure/workload.bicep`
accepts `googleAccessRestricted=false`; the manual **Deploy Azure** workflow uses
the matching `google_access_restricted` input. Public mode omits the Google email
allowlist environment variable and its Key Vault reference. Restricted mode
requires the `auth-allowed-emails` secret and verifies that access is restricted.

The existing production **Deploy Canvas** workflow uses repository variable
`GOOGLE_ACCESS_RESTRICTED`, which defaults to the lowercase string `false`.
Its release patch removes both `AUTH_ALLOWED_EMAILS` and `AUTH_ALLOWED_DOMAINS`
from Product in public mode. Set it to `true` only after configuring an existing
non-empty allowlist; this mode preserves that policy. The deployment verifies
the selected `accessRestricted` value and retains the previous policy in its
rollback template. This deployment setting is not an application runtime flag.

`WORKSPACE_OWNER_EMAILS` remains mandatory in production and must be retained
when opening Google login. It bootstraps the legacy workspace; it does not grant
administrators automatic membership in another user's personal workspace. The
first configured legacy owner keeps the existing default workspace as their
home. Other Google identities receive a separate home project and board, owned
by their stable Canvas actor. They cannot discover another person's project
without persisted membership. Existing explicit shares retain their permissions.
Owners manage membership and access requests through the collaboration surface.
Current access is available at
`GET /api/projects/:projectId/membership` with server-derived `owner`, `editor`,
`commenter`, or `viewer` role and capability flags.

## Personal GitHub Copilot connections

Google login identifies the Canvas account. Each signed-in user then connects
their own GitHub account under account settings and authorizes GitHub Copilot.
Google and GitHub email addresses do not need to match: the connection is bound
to the authenticated Canvas actor and the GitHub identity returned by GitHub.
Model access and usage follow that GitHub account's Copilot entitlement.

Provider credentials are account-scoped, separate from workspace membership.
Sharing a workspace does not share its owner's GitHub token. The server resolves
credentials using the authenticated actor, encrypts them with actor/tenant-bound
associated data, and supplies that actor's token to an isolated Copilot SDK
session. Another account must connect its own provider before using it.

Interactive canvas generation and editing, workflow Diagram/Prototype generation,
and AI List/Table from supplied context use the requester's account connection.
List/Table support both personal OpenAI protocols and selected GitHub Copilot.
Connect an account model, supply context, and leave Table Web search disabled;
personal Table search is currently rejected as `table_web_search_unavailable`.
No search is performed and generated rows cannot claim source citations.
Research, Deep Research, Browser, AI Image operations, and folder synthesis do not yet have personal
provider adapters. Signed-in users receive `account_model_not_supported` for
those AI operations instead of using the server's service credentials. Manual
List/Table content, existing research data, and normal canvas exports remain
available. Service automation and local development keep their explicitly
configured service providers.

Personal Image workflows can edit an uploaded source without a model connection.
Choose **Edit**, leave the prompt blank, then use crop, adjustments or expansion
with **Extend edge** / **Transparent**. A connected instruction, non-empty prompt,
Generate mode or generative fill requires an Image provider and remains unavailable
to personal accounts. Local results retain the original source revision and store
an SVG recipe result that can be previewed, downloaded and reopened. Each image
write checks the active run lease, cancellation and current project editing
membership inside the transaction that commits the revision and its bytes.
Crop is applied before adjustments and expansion. **Extend edge** repeats the
edited crop's boundary pixels, including corners; **Transparent** leaves the
added area transparent. Neither fill reveals pixels discarded by the crop.
Existing saved SVG results retain their original bytes.

Each AI List/Table block resolves the current account connection. Explicit branch
model choices must still match that connection at execution time; replacing or
disconnecting a connection rejects its in-flight result. Workflow model choices
show only the selected personal model. A disconnected account can still read
history and cancel runs. Model-discovery failures appear as an explicit error
without preventing the graph or prior runs from opening. Before a successful block output is committed, the
runtime locks and rechecks its creator's project editing permission in the same
transaction as the output, projection and outbox event. Revocation rejects the
output while allowing the run to record failure or cancellation.

The Canvas backend receives and can use these credentials to act as the user.
Encryption protects stored credentials and account isolation prevents accidental
cross-user use; it does not make the backend unable to decrypt credentials.
See [GitHub Copilot setup](GITHUB_COPILOT.md) for OAuth configuration, reconnect,
disconnect, and the verification boundary for real inference.

## Public and protected endpoints

- `GET /api/auth/config` — non-secret login availability and policy state.
- `GET /api/auth/me` — current account, or `401`.
- `GET /api/auth/google/start` — starts state/nonce/PKCE login.
- `GET /api/auth/google/callback` — consumes the one-time attempt and creates a
  revocable session.
- `POST /api/auth/logout` — revokes the server-side session and expires the
  cookie.
- `/health` and `/ready` remain public for Azure probes.
- All other `/api/projects/*` and `/api/boards/*` routes require a valid session.

For local-only development, `DEV_AUTH_ENABLED=true` supplies the explicit
`DEV_CALLER_ACTOR_ID` identity. Development auth is rejected when
`NODE_ENV=production` and is not a production fallback.

## Troubleshooting

Google's `Error 401: invalid_client` with “The OAuth client was not found” means
the value sent as `GOOGLE_CLIENT_ID` does not identify an existing OAuth client.
Copy the complete Client ID from **Google Cloud Console > APIs & Services >
Credentials**, confirm that its application type is **Web application**, and
register the exact `GOOGLE_REDIRECT_URI` shown above. Placeholder values such as
`canvas-qa.apps.googleusercontent.com` cannot be used for a real sign-in.
