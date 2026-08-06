# Google Auth setup

Canvas uses Google OpenID Connect with Authorization Code + PKCE. Authentication
is enforced by the Fastify server before any Project, Workflow, Board, or Agent
API handler runs. Successful accounts receive a stable Canvas `actorId`; the
browser receives only an opaque HttpOnly session cookie, while PostgreSQL stores
only its SHA-256 hash.

## Google Cloud configuration

1. Configure the OAuth consent screen in Google Cloud.
2. Create an OAuth 2.0 Client ID with application type **Web application**.
3. Add the exact production redirect URI:

   ```text
   https://<your-domain>/api/auth/google/callback
   ```

4. Keep the client secret out of git. The Azure deployment mounts its Key Vault
   reference as a Container Apps secret file.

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

`WORKSPACE_OWNER_EMAILS` is mandatory in production. A matching authenticated
Google identity is atomically persisted as a Project `owner`; other signed-in
accounts remain unable to discover the Project without a persisted membership.
Owners manage membership and access requests through the persisted collaboration
surface. In non-production environments with no configured owner, the first
authenticated human becomes the initial owner. Current access is available at
`GET /api/projects/:projectId/membership` with server-derived `owner`, `editor`,
`commenter`, or `viewer` role and capability flags.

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
