# Azure resources and owner responsibilities

> Status: repository deployment contract
>
> Scope: single-region private Canvas deployment, Google login, no VM

This document describes the resources currently declared by
`infra/azure/main.bicep` and `infra/azure/workload.bicep`. It is not an inventory
of the owner's subscription. No deployment step should search for, reuse, or
guess an existing subscription, region, resource, domain, or naming prefix; the
owner supplies those values explicitly.

The executable commands and secret bootstrap procedure are in
`infra/azure/README.md`.

## Architecture

```mermaid
flowchart LR
  User["Browser user"] -->|"HTTPS + Google session"| Product
  Client["MCP client + Project PAT"] -->|"HTTPS"| MCP
  Google["Google OIDC"] <--> Product

  subgraph ACA["Azure Container Apps environment"]
    subgraph ProductApp["Product Container App · multiple revisions · 1 replica"]
      Product["Product :3000"] -->|"loopback + bearer token"| Runner["Browser Runner :3200"]
    end
    MCP["MCP Container App :3100 · multiple revisions"] -->|"Product API + forwarded PAT"| Product
  end

  Product -->|"private TLS"| PostgreSQL["PostgreSQL Flexible Server 16"]
  Product -.->|"user-assigned identity secret refs"| KeyVault["Key Vault"]
  ProductApp -.->|"user-assigned identity ACR pull"| ACR["ACR"]
  MCP -.->|"user-assigned identity ACR pull"| ACR
```

Google authentication is direct OpenID Connect using Authorization Code + PKCE.
Microsoft Entra External ID is not an intermediary in the current implementation.
Entra is used only for Azure control-plane identities such as GitHub Actions OIDC
and the user-assigned runtime identity.

## Parameterized owner inputs

The owner must choose and approve:

| Value | Deployment use |
| --- | --- |
| Azure subscription and tenant IDs | GitHub OIDC trust and Azure CLI target |
| Region | Resource group and all regional resources |
| Resource prefix | Deterministic resource names; 3–12 lowercase letters/numbers |
| Environment | `demo`, `staging`, or `production` |
| Owner tag | Azure resource metadata |
| Monthly USD budget and recipient emails | Resource-group Cost Management budget |
| VNet/subnet prefixes | Private Container Apps/PostgreSQL network |
| Optional Product domain | Google callback and MCP origin configuration |
| Google OAuth Web client | Direct Google login |
| Exact owner/allowlist emails | Product authorization bootstrap |
| Provider mode and endpoint | `fake` by default; approved `aerial` endpoint only |
| Image model ID | Required non-empty ID only when Aerial image generation is enabled |

Default resource names are derived from the prefix and environment. Globally
unique names still need owner confirmation during deployment; Bicep does not
discover or borrow existing resources.

## Stage 1 — foundation resources

`infra/azure/main.bicep` is deployed at subscription scope. It creates the
resource group and the following foundation.

### Resource group and budget

| Resource | Current contract |
| --- | --- |
| Resource group | `<prefix>-rg-<environment>` in the supplied region |
| Tags | `project=canvas`, environment, owner, `costCenter=personal`, `managedBy=bicep` |
| Monthly budget | Owner-supplied, default USD 75 |
| Notifications | 50%, 70%, and 90% actual; 100% forecast |

Azure budget alerts do not stop spend. Owner review and the workload replica
limits remain the cost-control gates.

### Registry, logs, network, and environment

| Resource | Current contract |
| --- | --- |
| Azure Container Registry | Basic; public push endpoint enabled; admin disabled; runtime pulls through managed identity |
| Log Analytics | Default 30-day retention and 1 GB/day cap, both parameterized |
| VNet | Default `/24`, parameterized |
| Container Apps subnet | Dedicated infrastructure subnet, default `/26` |
| PostgreSQL subnet | Dedicated delegated subnet, default `/28` |
| PostgreSQL private DNS | Parameterized zone, linked to the VNet |
| Container Apps environment | Workload-profile environment, Consumption profile, external environment, VNet injected, no zone redundancy |

The Container Apps and PostgreSQL subnets are separate. PostgreSQL has no public
endpoint; Product reaches it through the VNet and private DNS zone. NAT Gateway,
Front Door, Redis, Service Bus, private endpoints, HA, read replicas, and
multi-region resources are not declared.

### Storage

The Standard StorageV2 account requires HTTPS/TLS 1.2, disables public blob access
and shared-key access, and defaults to OAuth authentication. Bicep creates these
private blob containers:

- `assets`
- `quarantine`
- `snapshots`
- `exports`
- `backups`
- `agent-private`

The current foundation leaves the Storage public network endpoint enabled and
does not enable versioning or blob soft delete. Any move to private endpoints or
longer retention is a separate owner-approved cost/security change.

### Key Vault and runtime identity

The Standard Key Vault uses Azure RBAC, seven-day soft delete, and no purge
protection. Its public network endpoint is enabled in the current foundation.

One user-assigned runtime identity receives:

- `AcrPull` on the registry;
- `Key Vault Secrets User` on the vault; and
- `Storage Blob Data Contributor` on the storage account.

The identity is attached to both Container Apps. ACR image pulls and Product
Key Vault secret references name this identity explicitly. No subscription-level
Contributor role is granted to the runtime identity.

Container Apps identities are app-scoped. Because Product and Browser Runner are
containers in the same app, they share that identity boundary. The Runner receives
only its bearer-token file through the Container App template, but the current
topology cannot truthfully promise per-container managed-identity isolation. If
that isolation is required, the Runner must move to a separate internal app.

## Secret bootstrap boundary

Foundation deployment must complete before the owner writes runtime secrets. The
workload stage must not run until every required secret exists.

| Key Vault secret | Used by | Delivery |
| --- | --- | --- |
| `postgres-admin-password` | PostgreSQL resource deployment | Azure-compatible high-entropy password; URL-encode it in `DATABASE_URL` |
| `postgres-connection-string` | Product | Container Apps secret reference as `DATABASE_URL` |
| `google-client-id` | Product | Non-empty Web client ID ending in `.apps.googleusercontent.com` |
| `google-client-secret` | Product | Secret volume file; issued for that same Web client |
| `workspace-owner-emails` | Product | 1–50 exact valid legacy owner emails; retained in public mode; owners must pass any configured allowlist |
| `auth-allowed-emails` | Product, only when `googleAccessRestricted=true` | 1–500 exact valid Google emails; omitted in public mode; no wildcard/domain shorthand |
| `webhook-signing-root` | Product | Exactly 32 random bytes as canonical unpadded base64url (43 characters) |
| `browser-runner-token` | Product and Runner | At least 24 unpredictable characters; 32 random bytes as base64url is recommended |
| `aerial-api-key` | Product | Non-empty file mount only when `providerMode=aerial` |

Secret names can be overridden by workload parameters. Values must never enter
git, image layers, Bicep parameter files committed to the repository, or GitHub
logs. The MCP app has no database, Google, or provider secret; clients present a
revocable Canvas Project PAT on every MCP request.

The foundation enables Key Vault template deployment because the workload reads
`postgres-admin-password` through Bicep `getSecret`. The OIDC deployment principal
must therefore have `Microsoft.KeyVault/vaults/deploy/action`. This deployment-time
permission is separate from the runtime identity's `Key Vault Secrets User` role.

## Stage 2 — workload resources

`infra/azure/workload.bicep` is deployed to the foundation resource group and
creates PostgreSQL, Product, and MCP.

### PostgreSQL Flexible Server

| Setting | Current default |
| --- | --- |
| Version/database | PostgreSQL 16, database `canvas` |
| Compute | Burstable `Standard_B1ms`, parameterized |
| Storage | 32 GB with auto-grow, parameterized |
| Backup | Seven days, geo-redundant backup off |
| Availability | HA disabled |
| Authentication | Password enabled; Entra database auth disabled |
| Network | Delegated subnet and private DNS; public access disabled |
| TLS | Connection string must include `sslmode=require` |

Product startup runs the repository's checksum-verified schema migrations under
a PostgreSQL advisory lock before it reports ready. A failed or drifted migration
keeps Product out of readiness. Rollback changes app traffic only and does not
reverse a database migration, so migrations must remain backward compatible with
the previous app revision.

### Product and Browser Runner

The Product Container App uses multiple active revisions and is intentionally
fixed at `minReplicas=1` and `maxReplicas=1` while PostgreSQL is the durable work
queue and multi-replica collaboration has not been introduced.

The revision contains:

- Product on port `3000`, the only external ingress target;
- Browser Runner listening on replica-internal `0.0.0.0:3200` for platform
  probes, with no ingress; Product calls it through `127.0.0.1:3200`;
- `BROWSER_RUNNER_ALLOW_PRIVATE_NETWORK=false`;
- an `EmptyDir` `/tmp` for Browser Runner profiles/caches;
- a shared high-entropy bearer token delivered as secret files;
- Product startup/liveness probes on `/health` and readiness on `/ready`; and
- Browser Runner startup/liveness probes on internal port `3200` at `/health`.

All three Docker build/runtime bases are pinned by OCI digest. Product runs as the
non-root Node user; Browser Runner runs as Playwright's non-root `pwuser`; MCP runs
as the non-root Node user. The Bicep template does not currently declare a
read-only root filesystem, so operations must not claim that control exists.

Product production configuration includes direct Google OIDC, secure auth cookies,
exact owner/allowlist data, PostgreSQL, webhook signing, the loopback Runner, and
the selected Agent provider. Production refuses development auth and fails startup
when mandatory auth, owner, webhook, database, or paired Runner configuration is
missing.

The Product public HTTP boundary is fail-closed. Azure configures the exact public
origin and one trusted ingress proxy hop; API admission uses bounded fixed-window
per-client-IP buckets for authentication, reads, and mutations while health,
readiness, and static assets remain probe/load-safe. Cookie mutations require the
exact production Origin, whereas Project PAT `/api/v1` calls remain available to
non-browser clients without Origin. Cookie and PAT identity is resolved in
`onRequest`, before Fastify parses even the explicitly enlarged upload bodies.
All responses carry no-sniff, no-referrer, frame-denial, and restrictive permissions
headers; APIs are `no-store` and production adds HSTS. Header, request-body receipt,
keep-alive, header-count, and requests-per-socket bounds are explicit. Product API
Handlers have a separate 300-second execution deadline that aborts their cooperative
signal and returns a closed `504 handler_execution_timeout`. This response does not
assert transactional rollback; inspect idempotent operation status before retrying.
The isolated Runner keeps its independent 300-second downstream deadline.

`providerMode=aerial` also requires a non-placeholder HTTPS `aerialBaseUrl` and the
`aerial-api-key` secret. Aerial image generation is enabled only when the workload
receives a non-empty `imageModelId` (maximum 160 characters), which becomes
`IMAGE_MODEL_ID`. Leaving it empty preserves Aerial text/agent behavior while
keeping image generation disabled.

### MCP Container App

MCP is a separate, externally reachable Container App with multiple revisions,
port `3100`, and default scale `0..1`. It has its own startup, liveness, and
readiness probes.

MCP forwards each Project PAT to Product and revalidates access for every request.
It does not accept browser cookies, persist tokens, duplicate Product permissions,
or connect directly to PostgreSQL. Production allowlists the exact MCP hostname and
Product origin. Startup, liveness, and readiness probes send the default MCP FQDN
as their `Host` header so the same host allowlist is enforced. The protocol
endpoint is:

```text
POST /mcp/projects/{projectId}
Authorization: Bearer canvas_pat_...
```

## Immutable images and revisions

Every workload deployment supplies three ACR image references:

- Product;
- Browser Runner; and
- MCP.

The release contract requires all three to contain `@sha256:`. Mutable tags such
as `latest` are not deployment identities. Build automation must create an SBOM,
fail on critical vulnerabilities, push images, resolve their registry digests,
and pass only digest-qualified references to Bicep.

Product and Browser Runner share one revision suffix and always roll back together.
MCP is a separate revision. Before deployment, automation records the Product and
MCP revisions receiving traffic and their exact weights; failed deployment or
smoke verification reactivates those revisions and restores the complete prior
traffic maps.

## Health and release gates

| Gate | Expected evidence |
| --- | --- |
| Product liveness | `GET /health` → `200 {"status":"ok"}` |
| Product readiness | `GET /ready` → `200 {"status":"ready"}`; `503` while runtime is not usable |
| MCP liveness | `GET /health` → `200 {"status":"ok"}` |
| MCP readiness | `GET /ready` → `200 {"status":"ready"}` |
| Auth configuration | `GET /api/auth/config` → `200`, Google enabled, development auth off, `accessRestricted` matches `googleAccessRestricted` (default `false`), no secret exposed |
| Browser Runner | Product-mediated real Chromium session; no public Runner URL exists |
| MCP authorization | Project PAT can call its allowed tools and revoked/invalid PAT fails |
| Rollback | Product and MCP restore every recorded revision and exact prior traffic weight |

A green `/health` does not prove database readiness, Google login, Browser Runner,
or MCP authorization. Release approval requires all relevant gates, including one
real Google sign-in after the owner supplies a valid OAuth client.

## Direct Google OIDC owner actions

1. Configure the OAuth consent screen in Google Cloud.
2. Create an OAuth 2.0 Client ID with application type **Web application**.
3. Register the exact callback URI used by Product:

   ```text
   https://<product-host>/api/auth/google/callback
   ```

4. Store the client ID and secret in the foundation Key Vault.
5. Ensure every workspace owner email also passes the exact email allowlist.
6. Complete a real login and verify the server-issued HttpOnly secure session.

The callback uses the custom domain only when the workload receives both a
non-empty `customDomain` and full `customDomainCertificateId`; otherwise it uses
the Container Apps default Product host. Bicep does not create DNS or the
certificate. First deploy on the default host, complete DNS validation, create a
Container Apps certificate or managed certificate, record its ARM resource ID,
and add the exact custom callback at Google. A second deployment with both values
adds the SNI ingress binding and switches Product URLs. Continue passing both on
every later deployment; empty values declaratively remove the binding.

The certificate ID must be a complete resource ID under the selected managed
environment:

```text
/subscriptions/<subscription>/resourceGroups/<resource-group>/providers/Microsoft.App/managedEnvironments/<environment>/(certificates|managedCertificates)/<certificate>
```

Google's `401 invalid_client` means the configured client ID does not identify a
current OAuth client. It is an external credential/configuration failure, not a
Canvas UI or callback implementation fallback. Placeholder IDs are invalid.

## GitHub Actions OIDC owner actions

The owner must create or approve an Entra application/service principal or
user-assigned deployment identity with a federated credential restricted to the
repository and selected GitHub environment. Configure that environment's
deployment-branch rule for `main` and require owner approval; the manually
dispatched workflow also rejects non-`main` releases as defense in depth.
Configure the environment with `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and
`AZURE_SUBSCRIPTION_ID`.

Grant only the control-plane permissions needed for subscription/resource-group
deployments and declared role assignments, `AcrPush` on the foundation registry,
and `Microsoft.KeyVault/vaults/deploy/action` for the workload's deployment-time
secret read. The workflow also needs Key Vault secret `get` data access to verify
that required secret versions are enabled before any image build. The first
bootstrap normally deploys the foundation, grants ACR push and the two Key Vault
read contracts, then runs the complete workflow. Require owner approval for the
production-like GitHub environment. Do not store a long-lived Azure client secret
in GitHub.

## Owner deployment checklist

1. Choose the subscription, tenant, region, prefix, environment, domain, budget,
   alerts, and network ranges.
2. Review Bicep compilation and the subscription-scoped foundation `what-if`.
3. Deploy foundation and capture its outputs directly from the deployment.
4. Bootstrap all required Key Vault secrets through a secure process.
5. Build, scan, push, and resolve the three immutable image digests.
6. Review the resource-group workload `what-if` and deploy the workload.
7. If using a custom domain, validate DNS, create the Container Apps certificate,
   capture its full ARM ID, and register the exact Google callback; then redeploy
   with both the domain and certificate ID.
8. Complete a real Google login against the active host.
9. Verify Product/MCP health and readiness, auth config, real Runner execution,
   PAT-authenticated MCP, private PostgreSQL connectivity, and rollback.
10. Run a PostgreSQL backup/restore drill and confirm budget alerts reach the
    owner.
11. Keep `providerMode=fake` until the Aerial endpoint, credentials, data handling,
    quotas, and failure behavior are separately approved.

## Explicitly not provisioned

The current templates do not provision Azure Front Door/WAF, Redis, Service Bus,
Container Apps Jobs, separate worker compute, NAT Gateway, PostgreSQL HA/read
replicas, Application Insights, Defender for Storage, Azure AI resources, private
endpoints, or multi-region failover. Additions require an explicit owner decision,
updated budget review, Bicep changes, and their own verification evidence.
