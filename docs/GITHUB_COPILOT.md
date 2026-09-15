# GitHub Copilot connections

Canvas Web and Windows Desktop can use a signed-in user's GitHub Copilot subscription for editable Web, Mobile, and Diagram prototype generation. Users sign in to Canvas with Google, open **Model connection → GitHub Copilot**, authorize their GitHub account, choose a model, test the connection, and select **Use Copilot**. Account login and Copilot authorization are separate.

OpenAI-compatible settings remain saved when Copilot is selected. Saving an OpenAI connection switches generation back without removing the Copilot authorization. Disconnect removes the stored Copilot credentials and pending authorization attempts. A user can also revoke the OAuth App in their GitHub settings.

This connection covers prototype generation using the selected Copilot model. Background research, image workflows, and desktop-local SDK execution are unchanged. An explicit request for a different model is rejected rather than recording incorrect model provenance.

## Windows Desktop

Desktop 0.1.1 adds the same account connection to **Model Settings → GitHub Copilot**. **Connect GitHub** opens the configured Canvas website in the system browser. Sign into that website with the same Google account shown in the desktop app, then authorize GitHub. Return to Canvas Desktop and select **Refresh connection**, choose a model, test it, and select **Use Copilot**. An authorization belonging to a different Canvas account will not appear in the desktop account.

The desktop main process sends its Google bearer token only to the configured Canvas account origin. Neither Google nor GitHub tokens are placed in the browser URL or exposed through the renderer bridge. GitHub OAuth still uses the server's cookie-bound flow, and both the Client Secret and GitHub credentials remain on the server. Copilot generation requires internet access and uses the server SDK; local OpenAI-compatible connections remain available via **Save locally**. A saved Copilot selection survives restarting the app and does not silently fall back to a local provider during a server outage.

Build with `CANVAS_ACCOUNT_ORIGIN=https://canvas.jeremyxie.com` and the existing public Google Desktop OAuth client ID in `CANVAS_GOOGLE_CLIENT_ID`. No GitHub Client Secret is a desktop build setting. Deploy the desktop bearer account endpoints before using this package with production.

## OAuth App

Create a GitHub OAuth App under the intended owning account:

| Field | Production value for this deployment |
|---|---|
| Application name | `Canvas Copilot` |
| Homepage | `https://canvas.jeremyxie.com/` |
| Redirect URI | `https://canvas.jeremyxie.com/api/auth/github-copilot/callback` |

Copy its client ID and generate a client secret. Register the exact callback for each intended environment. A local callback uses `http://127.0.0.1:3000/api/auth/github-copilot/callback`; both it and Google login must match the local `PRODUCT_PUBLIC_ORIGIN`.

## Server configuration

| Variable | Meaning |
|---|---|
| `GITHUB_COPILOT_CLIENT_ID` | OAuth App client ID |
| `GITHUB_COPILOT_CLIENT_SECRET` | Secret supplied through the server environment |
| `GITHUB_COPILOT_CLIENT_SECRET_FILE` | Alternative secret-file path; use exactly one secret source |
| `GITHUB_COPILOT_REDIRECT_URI` | Exact registered callback on `PRODUCT_PUBLIC_ORIGIN` |
| `MODEL_CONNECTION_ENCRYPTION_KEY_FILE` | Existing 32-byte model-credential encryption key |

Omit all Copilot variables to leave the feature disabled. Partial configuration, a missing encryption key, missing Canvas Google authentication, cross-origin callbacks, and non-HTTPS production callbacks fail startup. No user GitHub token or app secret is a frontend configuration value.

For local development, `.env.copilot.local` is ignored by Git and Docker. It holds only the three OAuth App values. Other server settings (database, Google login, encryption-key path, and public origin) must also be configured. From the repository root, after building:

```powershell
node --env-file-if-exists=.env --env-file=.env.copilot.local apps/product/dist/server/index.js
```

The local file is not uploaded or automatically applied to production.

## Automatic deployment to the existing Canvas app

**CI** and **Deploy Canvas** are separate workflows with independent run statuses. `.github/workflows/ci.yml` runs quality checks/builds, workspace tests, PostgreSQL contracts, renderer performance evidence, and the two container builds in parallel for pull requests and pushes to `main`. The `verify` check succeeds only when all six jobs pass; failed, cancelled, or skipped checks block the release. These jobs retain the full `pnpm verify` coverage without running it again during deployment.

The reusable `build-image.yml` builds Product and Browser Runner once each, using separate BuildKit caches. Pull requests load local images and run the packaged runtime, server-bundle, and export checks without signing in to Azure. Main runs push images with provenance/SBOM, pull their exact digests, and run the same checks. After every check passes, CI records the verified image references in a release artifact bound to the repository, commit, CI run, and attempt. A successful CI run triggered by a push to `main` starts `deploy-canvas.yml`. Deploy validates that CI run and its matching artifact, checks out the verified commit, updates both containers in one revision, and checks readiness and the public routes. A failed rollout restores the previous template; its failure appears under **Deploy Canvas** while the completed CI remains successful.

To run checks manually, use **Actions → CI → Run workflow**. A manual CI run on `main` publishes verified images and its release artifact without automatically deploying. To deploy or retry a release, use **Actions → Deploy Canvas → Run workflow** on `main` and enter the successful CI run ID in `ci_run_id`. Deploy requires that run's commit to still be the current `main` and its release artifact to be available. A pull request or a manual run on another branch cannot publish images or deploy production. The infrastructure-bootstrap workflow remains manual and separate.

Releases and rollbacks wait for existing interactive generation requests before replacing their instance. For the first installation on a legacy image, pause generation traffic, let existing requests finish, and enable `bootstrap_generation_drain` in the manual **Deploy Canvas** run. See [generation deployment](GENERATION_DEPLOYMENT.md) for admission, cleanup, and bootstrap behavior.

Superseded validation/image jobs are cancelled per branch or PR. The `canvas-production` lock covers only the final Azure update, which is never automatically interrupted. After acquiring that lock, the deployment checks the current remote `main` SHA and skips an obsolete release before accessing Azure. API lookup failures stop the release. A newer commit arriving after the update starts waits for the current update and its readiness/rollback checks to finish.

The existing target is resource group `jiaxie_group`, Container App `canvas`, registry `jiaxie`, and Key Vault `jiaxie-canvas-kv` in the personal Azure subscription. The deployment script patches the existing application template and preserves its custom domain, identities, probes, and secret-volume files, including the manually configured Supabase CA. It applies the selected Google login policy while preserving other environment settings and the original rollback template. It does not run the separate infrastructure-bootstrap workflow or recreate resources using its naming convention.

Configure these repository variables:

| Variable | Value/source |
|---|---|
| `AZURE_CLIENT_ID` | Separate `canvas-github-actions` managed identity client ID |
| `AZURE_TENANT_ID` | Deployment subscription's tenant |
| `AZURE_SUBSCRIPTION_ID` | Subscription containing the existing Canvas app |
| `AZURE_RESOURCE_GROUP` | `jiaxie_group` |
| `AZURE_CONTAINER_APP` | `canvas` |
| `AZURE_CONTAINER_REGISTRY` | `jiaxie` |
| `COPILOT_CLIENT_ID` | GitHub OAuth App client ID |
| `GOOGLE_ACCESS_RESTRICTED` | Lowercase `false` (default) opens Google login by removing both allowlists; `true` retains an existing non-empty allowlist. `WORKSPACE_OWNER_EMAILS` remains configured. |

GitHub Actions variable names cannot start with `GITHUB_`; the application runtime still receives `GITHUB_COPILOT_CLIENT_ID`.

The deployment identity has a federated credential with issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange`, and exact subject `repo:Xiejiayun@1501768/canvas@1302555105:ref:refs/heads/main`. GitHub uses immutable account/repository IDs for this repository's OIDC subject; verify the actual subject before configuring another repository. Its roles are Container Apps Contributor on this app and the linked `canvas-env` environment, Managed Identity Operator only on the existing `canvas-runtime` identity, plus AcrPush and Reader on this registry. The environment-scoped assignment supplies the read/join permission required by Container App updates; this role does not grant environment write or delete permission. The identity-scoped assignment allows updates that retain the app's existing user-assigned identity reference. It has no reusable client secret and no Key Vault data-access role.

Store **`github-copilot-client-secret`** in the existing Key Vault. The deployment derives its vault and runtime identity from the app's existing Google secret reference and adds a reference to this new secret. Product reads `/mnt/product-secrets/github-copilot-client-secret`; the secret value never enters GitHub variables, workflow parameters, source code, or image layers. The callback uses the existing Product HTTPS origin.

After merging the reviewed pull request, verify:

1. The callback without valid state redirects to a safe Copilot error; it does not return a route-not-found response.
2. A signed-in user can connect GitHub and see their GitHub account label.
3. The model list reflects that account's entitlement; **Test connection** performs real inference.
4. A selected model generates an editable UI and a Diagram that save and reopen normally.
5. Reconnect, disconnect, and switching back to OpenAI behave correctly.

## Runtime and credential boundaries

The official `@github/copilot-sdk` is pinned to 1.0.13. Its platform packages supply the runtime, including Linux musl for the existing Alpine image. Keep optional platform dependencies when installing/deploying. Each operation creates an isolated SDK runtime/session using the actor's explicit token, `mode: "empty"`, an isolated temporary directory, and no ambient tools, plugins, skills, or credentials. Prototype generation exposes only a schema-bound artifact-submission tool and applies the existing Canvas document/quality validation with one repair attempt.

OAuth uses PKCE, a ten-minute one-use database attempt, browser-binding HttpOnly cookie, current Canvas actor, and authorization/version checks. Callback query strings and raw upstream errors are excluded from application logs/responses. User credentials are encrypted with actor/tenant-specific associated data. Refresh and reconnect use separate revisions so a stale refresh or authorization callback cannot recreate or overwrite a disconnected/replaced connection.

The Canvas backend receives and can use the user's Copilot credentials. Encryption limits exposure at rest; it does not make the backend technically unable to act as that user. Copilot usage and eligibility follow the user's GitHub plan and organization policies.

## Verification boundary

Unit and HTTP tests use synthetic credentials and injected SDK/GitHub responses. Database contracts run against an isolated PostgreSQL container. SDK process/session startup can be verified without user credentials, but actual authorization and model inference require a real user's GitHub consent and a deployed callback.

During initial implementation the npm registry was unavailable due TLS failures. Exact published SDK and runtime files were recovered into ignored `node_modules` from npm CDN metadata and the matching official CLI release, with file SHA-256 checks. The committed lock uses official npm archive URLs and source-backed SRI where available; no unavailable archive integrity was fabricated. Run a normal frozen install in the deployment environment in addition to the local tests/build.
