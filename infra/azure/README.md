# Azure deployment

For historical console and system logs on an already deployed Container Apps
environment, use the scoped [diagnostics setup](DIAGNOSTICS.md). It adds log
retention without redeploying the foundation or workloads.

This directory provisions the Canvas Demo on Azure without discovering or
assuming any existing Azure resources. The subscription, tenant, region,
resource prefix, environment, domain, budget, identities, and GitHub federation
values are owner-supplied parameters.

## Deployment shape

Deployment is intentionally split into two stages:

1. `main.bicep` creates the resource group and foundation resources.
2. The owner writes the runtime secrets to the new Key Vault.
3. `workload.bicep` creates PostgreSQL and deploys the Product and MCP workloads.

The split prevents application credentials from entering Bicep parameter files,
deployment history, container images, or source control.

| Workload | Azure shape | Ingress | Scale |
| --- | --- | --- | --- |
| Product | Container App with `product` and `browser-runner` sidecar containers | External HTTPS to Product port `3000` only | Exactly one replica |
| Browser Runner | Sidecar listening on replica-internal port `3200`; Product calls it over loopback | None | Same revision and lifecycle as Product |
| MCP | Separate Container App on port `3100` | External HTTPS | Zero to one replica |
| PostgreSQL | Flexible Server 16 in a delegated subnet | Private network only | Burstable, no HA by default |

The Product Container App uses single-revision mode (matching the generation
drain and template-patch release scripts), while MCP supports multiple
revisions. Release automation must deploy immutable ACR references containing
`@sha256:` and defaults to manual recovery on post-deploy failure so forward
database migrations are not paired with an older application revision.

## What the foundation creates

`main.bicep` is subscription-scoped. It creates one parameterized resource group
and deploys:

- an ACR Basic registry with the admin account disabled;
- a capped Log Analytics workspace;
- a VNet with dedicated Container Apps and PostgreSQL subnets;
- a PostgreSQL private DNS zone and VNet link;
- a Standard storage account and private blob containers;
- an RBAC-enabled Key Vault;
- a workload-profile Container Apps environment;
- one user-assigned runtime identity; and
- a resource-group monthly budget with alert notifications.

The runtime identity receives only the roles declared by Bicep: `AcrPull`,
`Key Vault Secrets User`, and `Storage Blob Data Contributor` at their respective
resource scopes. It is attached to both Container Apps and is used for ACR pulls
and Product Key Vault secret references. Container App identities are app-scoped,
not per-container; the Browser Runner therefore shares the Product app's identity
boundary even though it receives no database, Google, webhook, or provider
environment variable. Move the Runner to a separate internal Container App if
per-container identity isolation becomes a hard requirement.

## Required owner inputs

Choose these values; do not derive them by scanning the subscription:

| Input | Constraint |
| --- | --- |
| Azure subscription and tenant IDs | Subscription and tenant authorized for this deployment |
| `location` | One region supporting all declared resource types |
| `resourcePrefix` | 3–12 lowercase letters/numbers; globally scoped names must be available |
| `environmentName` | `demo`, `staging`, or `production` |
| `ownerTag` | Value for the Azure resource owner tag |
| Budget and notification emails | Owner-approved monthly USD limit and recipients |
| Domain | Optional Product custom hostname owned by the owner |
| Google OAuth Web client | Client ID and secret for the exact deployed redirect URI |
| Access lists | Exact comma-separated owner and allowed Google email addresses |
| Provider mode | `fake` initially, or `aerial` with an approved HTTPS endpoint and secret |
| Image model | Required non-empty provider model ID when Aerial image generation is enabled |

Resource names are deterministic from `<resourcePrefix>` and
`<environmentName>`; Bicep outputs the names required by the next stage.

## Prerequisites

- Azure CLI authenticated to the owner-selected tenant and subscription.
- Bicep CLI available through `az bicep`.
- Permission to deploy at subscription and resource-group scopes and create the
  role assignments declared by the foundation.
- The Key Vault template-deployment secret-read contract: the foundation enables
  template deployment and the OIDC deployment principal must have
  `Microsoft.KeyVault/vaults/deploy/action` for the workload's secure
  `getSecret` operation.
- Key Vault secret `get` data access for the workflow's pre-build check that all
  required secret versions exist and are enabled.
- `AcrPush` on the foundation registry for the OIDC deployment principal. The
  first bootstrap normally deploys the foundation, grants this role on the new
  registry, and only then runs the complete image/deployment workflow.
- Three locally verified container images, or the GitHub OIDC workflow that
  builds and pushes them.
- A Google OAuth 2.0 Client ID of type **Web application**.

Never commit parameter files containing secrets. GitHub Actions must authenticate
to Azure through OIDC; do not create a long-lived Azure client secret for CI.

## 1. Validate and deploy the foundation

Run the same input preflight used by GitHub Actions from the repository root
before creating parameter files or starting an Azure `what-if`:

```powershell
$env:ENVIRONMENT_NAME = 'staging'
$env:AZURE_LOCATION = 'eastasia'
$env:RESOURCE_PREFIX = 'canvas'
$env:OWNER_TAG = 'example-owner'
$env:MONTHLY_BUDGET_USD = '75'
$env:BUDGET_ALERT_EMAILS_JSON = '["owner@example.com"]'
$env:PROVIDER_MODE = 'fake'
node scripts/validate_azure_inputs.mjs
```

For Aerial or a custom domain, also set the optional inputs documented below.

Compile both entry points before an Azure deployment:

```powershell
az bicep build --file infra/azure/main.bicep --stdout | Out-Null
az bicep build --file infra/azure/workload.bicep --stdout | Out-Null
```

Set owner-selected values and deploy the subscription-scoped entry point:

```powershell
$subscriptionId = '<subscription-id>'
$location = '<azure-region>'
$resourcePrefix = '<lowercase-prefix>'
$environmentName = 'demo'
$ownerTag = '<owner>'

az account set --subscription $subscriptionId

az deployment sub what-if `
  --name "canvas-foundation-$environmentName" `
  --location $location `
  --template-file infra/azure/main.bicep `
  --parameters location=$location `
               resourcePrefix=$resourcePrefix `
               environmentName=$environmentName `
               ownerTag=$ownerTag `
               monthlyBudgetUsd=75 `
               budgetAlertEmails='["<owner-email>"]'

az deployment sub create `
  --name "canvas-foundation-$environmentName" `
  --location $location `
  --template-file infra/azure/main.bicep `
  --parameters location=$location `
               resourcePrefix=$resourcePrefix `
               environmentName=$environmentName `
               ownerTag=$ownerTag `
               monthlyBudgetUsd=75 `
               budgetAlertEmails='["<owner-email>"]'
```

Review the `what-if` output before `create`. Capture the deployment outputs rather
than searching the subscription:

```powershell
$foundation = az deployment sub show `
  --name "canvas-foundation-$environmentName" `
  --query properties.outputs -o json | ConvertFrom-Json

$resourceGroupName = $foundation.resourceGroupName.value
$keyVaultName = $foundation.keyVaultName.value
$registryName = $foundation.containerRegistryName.value
```

## 2. Bootstrap Key Vault secrets

Create every required secret before deploying `workload.bicep`. Secret values
must be generated and supplied by the owner; the examples below deliberately do
not contain defaults.

| Default secret name | Consumer | Required value |
| --- | --- | --- |
| `postgres-admin-password` | Workload deployment | Owner-generated, Azure PostgreSQL-compatible high-entropy password; URL-encode it in `DATABASE_URL` |
| `postgres-connection-string` | Product | Complete TLS `DATABASE_URL` for database `canvas` |
| `google-client-id` | Product | Non-empty Google OAuth Web client ID ending in `.apps.googleusercontent.com` |
| `google-client-secret` | Product | Non-empty secret issued for that same Web client |
| `workspace-owner-emails` | Product | 1–50 exact valid legacy workspace owner emails; retain in public mode; owners must pass any configured allowlist |
| `auth-allowed-emails` | Product, only when `googleAccessRestricted=true` | 1–500 exact valid Google emails; omitted entirely in public mode; no wildcard/domain shorthand |
| `webhook-signing-root` | Product file mount | Exactly 32 random bytes encoded as canonical unpadded base64url (43 characters) |
| `model-connection-encryption-key` | Product file mount | Exactly 32 random bytes encoded as canonical unpadded base64url (43 characters); encrypts per-user provider API keys |
| `browser-runner-token` | Product and Runner file mounts | Generate at least 24 unpredictable characters; 32 random bytes as base64url is recommended |
| `aerial-api-key` | Product file mount | Non-empty provider credential; required only when `providerMode=aerial` |

The server name is deterministic: `<prefix>-pg-<environment>`. Construct the
connection string with the selected administrator login, URL-encoded password,
database `canvas`, port `5432`, and `sslmode=require`. Store the complete string
as `postgres-connection-string` before the workload deployment.

Write secrets through a secure owner-controlled process. For one-time manual
bootstrap, `az keyvault secret set --vault-name <vault> --name <name> --value
<value>` is sufficient, but avoid shell history and process logging. Prefer
temporary protected files or an approved secret-management workflow, then remove
the local plaintext.

The Product Container App resolves these secrets through Key Vault references
using the user-assigned runtime identity. The Google client secret, webhook root,
Browser Runner token, and optional Aerial key are mounted as files; the database
URL, Google client ID, and access lists are injected as Container Apps secret
references. The MCP app receives no database or Google secret.

Google login is public by default (`googleAccessRestricted=false`): any verified
Google account can sign in, and no `auth-allowed-emails` secret is required or
injected. To limit sign-in, choose `true` and supply a non-empty email allowlist.
Keep `workspace-owner-emails` in both modes. It initializes the legacy workspace;
it does not grant access to users' personal workspaces. Each other Google actor
receives a separate home project and board, while existing explicit shares keep
their permissions. GitHub Copilot credentials belong to each Canvas account,
independent of workspace membership. The backend decrypts the account's token to
run Copilot as that user; sharing a project does not share a token.

## 3. Build and push immutable images

Build the three repository Dockerfiles and push them to the foundation ACR. The
deployed references must use registry digests, never `latest` or another mutable
tag:

```text
<registry>.azurecr.io/canvas-product@sha256:<digest>
<registry>.azurecr.io/canvas-browser-runner@sha256:<digest>
<registry>.azurecr.io/canvas-mcp@sha256:<digest>
```

All Product, Browser Runner, and MCP Docker build/runtime bases are pinned by OCI
digest. Product runs as the non-root Node user. Browser Runner runs as `pwuser` and
uses an ephemeral `EmptyDir` for `/tmp`. MCP also runs as the non-root Node user.
Release automation must produce an SBOM and reject critical image findings before
deployment.

## 4. Validate and deploy the workload

Use a lowercase alphanumeric/hyphen revision suffix supported by Container Apps.
Supply all three digest-qualified image references:

```powershell
$revisionSuffix = '<release-suffix>'
$productImage = '<registry>/canvas-product@sha256:<digest>'
$browserRunnerImage = '<registry>/canvas-browser-runner@sha256:<digest>'
$mcpImage = '<registry>/canvas-mcp@sha256:<digest>'

az deployment group what-if `
  --name "canvas-workload-$revisionSuffix" `
  --resource-group $resourceGroupName `
  --template-file infra/azure/workload.bicep `
  --parameters resourcePrefix=$resourcePrefix `
               environmentName=$environmentName `
               productImage=$productImage `
               browserRunnerImage=$browserRunnerImage `
               mcpImage=$mcpImage `
               revisionSuffix=$revisionSuffix `
               googleAccessRestricted=false `
               providerMode=fake

az deployment group create `
  --name "canvas-workload-$revisionSuffix" `
  --resource-group $resourceGroupName `
  --template-file infra/azure/workload.bicep `
  --parameters resourcePrefix=$resourcePrefix `
               environmentName=$environmentName `
               productImage=$productImage `
               browserRunnerImage=$browserRunnerImage `
               mcpImage=$mcpImage `
               revisionSuffix=$revisionSuffix `
               googleAccessRestricted=false `
               providerMode=fake
```

For `providerMode=aerial`, supply an explicit HTTPS `aerialBaseUrl`; placeholder,
HTTP, credential-bearing, query, and fragment URLs are invalid deployment inputs.
To enable Aerial-backed image generation, also supply a non-empty `imageModelId`.
Without it, Aerial text/agent operations can run but image generation stays
disabled. The `aerial-api-key` Key Vault secret must exist before either
`what-if` or `create` in Aerial mode.

`workload.bicep` creates PostgreSQL Flexible Server 16 with private access, the
`canvas` database, the two-container Product app, and the separate MCP app. Product
startup opens PostgreSQL, runs checksum-verified migrations under a PostgreSQL
advisory lock, performs recovery, and only then reports ready.

### Product HTTP boundary

The public Product process trusts exactly one Azure ingress proxy hop and derives
the client IP used by its fixed-window admission policy from that boundary. Bicep
sets a 60-second window with separate per-IP limits of 30 authentication, 600 read,
and 120 mutation requests. The counter map is capped at 10,000 keys; when no expired
entry can be reclaimed it fails closed instead of growing memory without bound.
`/health`, `/ready`, and static assets do not consume these API buckets. A rejected
request returns `429` plus `Retry-After` before route work starts.

Cookie-authenticated API mutations require an `Origin` exactly equal to
`PRODUCT_PUBLIC_ORIGIN` in production. Project PAT requests under `/api/v1` remain
usable by non-browser SDK and MCP clients without an Origin header. Cookie and PAT
authentication run in Fastify `onRequest`, before JSON parsing, so an unauthenticated
request cannot force Product to parse the 8 MiB, 28 MiB, or 72 MiB upload routes.

Every Product response sends `nosniff`, `Referrer-Policy: no-referrer`, frame denial,
and a restrictive Permissions Policy; every API response is `no-store`, and
production adds one-year HSTS. Azure also sets a 15-second header timeout, a
330-second request-body receipt timeout, a 5-second keep-alive timeout, at most 64
headers, at most 100 requests per socket, and an independent 300-second Product API
Handler execution deadline for ordinary operations. Generation routes wait for
completion, failure or cancellation without that elapsed-time deadline and send
NDJSON keepalive blank lines every 15 seconds. Ordinary-operation expiry aborts
the cooperative Handler signal and returns
`504 handler_execution_timeout`; it does not claim that an in-flight idempotent
transaction rolled back, so operators and clients inspect operation status before
retrying. The Browser Runner keeps its separate 300-second downstream deadline.
If another proxy is added or removed, change `HTTP_TRUST_PROXY_HOPS` to the exact
bounded hop count and redeploy; an incorrect value changes the security identity
used for rate limiting.

### Custom domain and Google redirect

The Bicep parameters `customDomain` plus `customDomainCertificateId` configure the
Product ingress binding, Google redirect URI, and MCP allowlisted Product origin.
Bicep does not create DNS or a certificate. On the first deployment, leave both
empty and use the default Container Apps host. The owner then completes DNS
validation, creates a Container Apps certificate or managed certificate, captures
its full ARM resource ID, and registers the custom callback at Google. Redeploy
with both values; Bicep adds the SNI binding and switches Product URLs. Both values
must remain present on future deployments, because empty values declaratively
remove the binding.

Canvas talks directly to Google OIDC; Microsoft Entra External ID is not in the
login path. In Google Cloud Console, register exactly one of:

```text
https://<product-container-app-fqdn>/api/auth/google/callback
https://<custom-domain>/api/auth/google/callback
```

The URI must exactly match the value derived by the workload deployment. A
placeholder or deleted client ID produces Google's `401 invalid_client` and cannot
be repaired in Canvas code.

In **Google Auth Platform > Audience**, select **External** and use **Publish
app** for the production release. Canvas requests only `openid email profile`;
Google exempts those basic scopes from Testing mode's test-user list and
seven-day authorization expiry. Additional scopes may remove that exception
and require verification. Branding verification is separate. Check the actual
console state and complete sign-in with an unrelated external Google account;
HTTP health checks cannot establish Google account eligibility. See
[Google's Audience documentation](https://support.google.com/cloud/answer/15549945?hl=en)
and [Canvas Google Auth setup](../../docs/GOOGLE_AUTH.md).

## 5. Probes and post-deploy verification

The deployed probe contract is:

| Service | Startup | Liveness | Readiness |
| --- | --- | --- | --- |
| Product | `GET /health` | `GET /health` | `GET /ready` |
| Browser Runner | `GET /health` on internal port `3200` | `GET /health` on internal port `3200` | Product readiness is the public release gate |
| MCP | `GET /health` | `GET /health` | `GET /ready` |

Expected public responses are Product/MCP health `200` with `{"status":"ok"}`
and readiness `200` with `{"status":"ready"}`. Product readiness returns `503`
until its runtime is usable. MCP probes send its exact default FQDN as the `Host`
header because MCP rejects non-allowlisted hosts. Also verify
`GET /api/auth/config` is `200`, reports Google login enabled, development auth
disabled, and `accessRestricted` equal to the selected `googleAccessRestricted`
parameter, and exposes no client secret. The verifier takes
`--google-access-restricted false` (default) or `true` and rejects policy drift
in either direction. A real Browser
Runner session must be exercised from Product during staging; Product uses
`http://127.0.0.1:3200`, while no public Runner ingress exists.

For MCP, `/health` and `/ready` are public through the configured host. Actual
MCP calls use `POST /mcp/projects/{projectId}` with a revocable Canvas Project PAT;
MCP never accepts the browser session cookie or stores the PAT.

## Rollback

Multiple revisions remain enabled for Product and MCP. Before deployment, record
every revision currently receiving traffic and its weight. If Bicep deployment or
smoke checks fail, reactivate those Product and MCP revisions and restore the exact
prior weight maps; do not redeploy an older mutable tag. Product and Browser Runner
always roll back together because they share one Product revision.

Rollback changes application traffic only. It does not automatically reverse a
PostgreSQL migration or delete foundation resources. Migrations must therefore
remain backward compatible with the previous application revision.

## GitHub OIDC workflow

`.github/workflows/deploy-azure.yml` is a manually dispatched release workflow
and accepts releases from `main` only. Configure these GitHub environment or
repository variables (`vars.*`):

- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`

Bind the federated credential to this repository and GitHub environment. Configure
that environment's deployment-branch rule for `main` and require owner approval;
the workflow's own `main` guard is defense in depth rather than the only branch
restriction.
The workflow runs repository verification, Bicep compilation, foundation and
workload `what-if`, OIDC deployment, the required-secret gate, three local image
builds with pre-push packaged smoke checks and critical-vulnerability blocking,
push + SBOM generation, digest-only deployment, Product/MCP/auth smoke checks,
and a forward-schema-safe manual recovery default (with explicit
`allow_automatic_rollback` opt-in).

Workflow inputs remain owner-supplied:

| Input | Contract |
| --- | --- |
| `environment_name` | `demo`, `staging`, or `production` |
| `azure_location` | Explicit owner-selected region |
| `resource_prefix` | 3–12 lowercase letters/numbers |
| `owner_tag` | Required resource tag |
| `monthly_budget_usd` | Required positive monthly budget |
| `budget_alert_emails_json` | Non-empty JSON string array |
| `provider_mode` | `fake` or `aerial` |
| `google_access_restricted` | Boolean, defaults to `false`; `true` requires and injects the Google email allowlist |
| `aerial_base_url` | Required usable HTTPS URL only in Aerial mode |
| `image_model_id` | Optional, at most 160 characters; empty disables Aerial image generation |
| `custom_domain` | Optional DNS-validated lowercase Product hostname |
| `custom_domain_certificate_id` | Full `/subscriptions/.../resourceGroups/.../providers/Microsoft.App/managedEnvironments/.../(certificates\|managedCertificates)/...` ARM ID; must pair with the domain |

The workflow does not look up or select values from the owner's unrelated Azure
resources.

The existing production app uses the separate **Deploy Canvas** workflow, which
patches its current template. Set repository variable `GOOGLE_ACCESS_RESTRICTED`
to the lowercase string `false` (also the default when absent) for public login.
That release removes both `AUTH_ALLOWED_EMAILS` and `AUTH_ALLOWED_DOMAINS` while
retaining `WORKSPACE_OWNER_EMAILS`, secret mounts, and the original rollback
template. `true` preserves an existing non-empty allowlist and checks for
restricted access after deployment. See [Google Auth setup](../../docs/GOOGLE_AUTH.md).

Before dependency installation, repository verification, or Azure login, the
workflow runs the shared deployment-input preflight with `--require-oidc`. The
three OIDC identifiers must be canonical UUIDs; missing or malformed GitHub
secrets fail by configuration name without printing their values.

## Owner completion checklist

- Confirm the selected subscription, tenant, region, prefix, environment, domain,
  budget, and alert recipients.
- Approve the GitHub OIDC federated credential and least-privilege deployment
  roles; do not issue a CI client secret.
- Review foundation and workload `what-if` output.
- Supply all Key Vault secrets and retain a rotation/recovery path.
- Create the Google OAuth Web client with the exact callback URI and consent
  screen configuration.
- When using a custom domain, verify DNS and create the Container Apps certificate,
  register its Google callback, then redeploy with the domain and certificate ID.
- Approve the three SBOMs and critical-vulnerability scan results.
- Verify Product/MCP health and readiness, auth configuration, a real Google login,
  a real Browser Runner session, a PAT-authenticated MCP request, and rollback.
- Run a PostgreSQL backup/restore drill and confirm budget notifications.
- Keep `providerMode=fake` until the Aerial endpoint, credentials, quota, data
  handling, and failure behavior are explicitly approved.
