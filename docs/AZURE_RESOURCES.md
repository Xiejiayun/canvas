# Azure Demo Resource List

> Status: Owner provisioning checklist
> Date: 2026-07-16
> Budget: no more than USD 75/month of new Azure spend
> Scope: private Demo; Google authentication first; no VM

This list translates `DESIGN.md` into the Azure resources and external identity
configuration that the owner needs to create or approve. Do not create optional or
deferred resources until their trigger is met.

## 1. Inputs required from the owner

Provide these values before Bicep or Portal provisioning:

| Input | Example/constraint |
| --- | --- |
| Azure subscription ID | Subscription that owns all Demo resources |
| Azure tenant ID | Tenant used for deployment identities |
| Primary region | One region where Container Apps, PostgreSQL, Storage, ACR, and Key Vault are available |
| Resource prefix | Lowercase short prefix, for example `canvasdemo` |
| Environment name | `demo` |
| Custom domain | For example `canvas.example.com` |
| Alert recipients | Owner email(s) for cost and service alerts |
| Budget amount | `75 USD/month` hard owner gate |
| Initial allowlist | Exact normalized Google email addresses only |
| Google OAuth client ID/secret | Created in Google Cloud Console for Entra External ID federation |
| Webhook signing root key | 32 random bytes encoded as base64url and stored only in Key Vault |
| Copilot proxy URL | Server-to-server endpoint; never exposed to browsers |
| Copilot proxy credentials | Stored only in Key Vault |

Recommended resource name pattern:

```text
<prefix>-<resource>-demo
```

Examples: `canvasdemo-rg-demo`, `canvasdemo-aca-demo`, `canvasdemopg`,
`canvasdemost`, `canvasdemo-kv-demo`, `canvasdemoacr`.

## 2. Required Azure resources

### 2.1 Resource group

| Setting | Decision |
| --- | --- |
| Resource | Azure Resource Group |
| Name | `<prefix>-rg-demo` |
| Region metadata | Primary region |
| Tags | `project=canvas`, `environment=demo`, `owner=<owner>`, `costCenter=personal`, `managedBy=bicep` |

All Demo resources belong to this resource group unless an identity resource is
tenant-scoped and cannot live in a resource group.

### 2.2 Cost Management budget

| Setting | Decision |
| --- | --- |
| Scope | Prefer Demo resource group; subscription scope if RG budgets are unavailable |
| Monthly limit | USD 75 |
| Alerts | 50%, 70%, 90%, and 100% actual/forecast thresholds |
| Owner action | 90% disables premium/nonessential Agent tasks; 100% blocks new Agent tasks |

Cost alerts are delayed signals. Application-level quotas and Container Apps replica
limits remain required even after this budget is configured.

### 2.3 Azure Container Registry

| Setting | Decision |
| --- | --- |
| Resource | Azure Container Registry |
| SKU | Basic |
| Name | `<prefix>acr` (globally unique, alphanumeric) |
| Public access | Enabled for GitHub Actions push unless a later private-network design replaces it |
| Admin user | Disabled |
| Pull identity | Container App managed identity with `AcrPull` |
| Images | Deploy by digest, not mutable `latest` tags |

CI generates an SBOM and blocks critical image vulnerabilities before promotion.

### 2.4 Log Analytics workspace

| Setting | Decision |
| --- | --- |
| Resource | Log Analytics workspace |
| Name | `<prefix>-law-demo` |
| Retention | Lowest supported operational retention that satisfies Portal diagnostics |
| Daily cap | Set a conservative cap after one load-test day |
| Data policy | No raw prompts, emails, OAuth parameters, tokens, or asset bytes |

This is the only queryable operational log store for the Demo. Do not add paid
Application Insights features in the first release. If the target Container Apps
logging mode can route structured logs without a dedicated workspace, compare the
regional price and keep the cheaper diagnosable option.

### 2.5 Container Apps environment

| Setting | Decision |
| --- | --- |
| Resource | Azure Container Apps managed environment |
| Name | `<prefix>-cae-demo` |
| Environment type | Workload profiles v2 |
| Workload profile | Consumption |
| Region | Primary region |
| Logging | Connect to the capped Log Analytics workspace |
| VNet | Inject into the dedicated Container Apps infrastructure subnet |

Use Workload profiles v2 even though the app runs on the Consumption profile. Current
Azure guidance recommends v2 for new environments, and it provides the networking
model needed for private PostgreSQL connectivity. Avoid NAT Gateway, dedicated
compute profiles, and zone redundancy in the Demo because private database traffic
does not require predictable public egress.

### 2.5.1 Virtual network and private DNS

Create these network resources before the Container Apps environment or PostgreSQL:

| Resource | Decision |
| --- | --- |
| Virtual Network | `<prefix>-vnet-demo`; one private address space sized for both subnets and growth |
| Container Apps subnet | Dedicated infrastructure subnet; size at or above the current documented minimum for workload-profile environments; no unrelated resources |
| PostgreSQL subnet | Dedicated subnet delegated to `Microsoft.DBforPostgreSQL/flexibleServers` |
| Private DNS zone | PostgreSQL private DNS zone ending in `.postgres.database.azure.com` |
| VNet link | Link the PostgreSQL private DNS zone to the Demo VNet |

Suggested starting address plan (confirm against current regional requirements before
creation): VNet `/24`, Container Apps `/26`, PostgreSQL `/28`, leaving unused address
space for later services. VNet and subnet choices are creation-time architecture;
do not plan to retrofit them after a public environment/server has been deployed.

### 2.6 Container App

| Setting | Decision |
| --- | --- |
| Resource | Azure Container App with Product and isolated Browser Runner containers |
| Name | `<prefix>-app-demo` |
| Image | Digest from ACR Basic |
| Ingress | External HTTPS; WebSocket enabled |
| Minimum replicas | `1` |
| Maximum replicas | `1` initially |
| Revision mode | Multiple revisions for zero/low-risk rollback |
| Identity | System-assigned managed identity |
| Health | Liveness, readiness, and startup probes |
| Secret source | Key Vault references where supported; never image/environment plaintext in source |

The Product image initially hosts the React application, API, Hocuspocus
collaboration service, operation service, and a bounded background worker. The worker must use
PostgreSQL leases, heartbeat, graceful shutdown, idempotent retry, and a connection
pool isolated from interactive API/collaboration traffic. Do not set
`minReplicas=0` while PostgreSQL is the only job queue because no external event
source would reliably wake a scaled-to-zero consumer.

Mount the Key Vault-backed webhook signing root key into the Product container
only as a read-only file and set `WEBHOOK_SIGNING_KEY_FILE` to that path. Keep the
default bounded poll/timeout values unless load tests justify a change; the Browser
Runner must never receive this key.

Keep `WORKFLOW_SCHEDULE_POLL_MS=1000` unless measured database load justifies a
slower bounded poll. Scheduled Runs share the Product worker's PostgreSQL lease
and graceful-shutdown boundary, so keep `minReplicas=1`; deploys and rollbacks may
delay an occurrence, but recovery coalesces downtime without a catch-up flood.

The same Container App revision also runs `Dockerfile.browser-runner` as a sidecar:

- public ingress targets only the Product container on port `3000`;
- the Browser Runner listens only on `127.0.0.1:3200`, has no ingress, and the
  Product calls it through `BROWSER_RUNNER_URL=http://127.0.0.1:3200`;
- mount one generated high-entropy token as a read-only secret file into both
  containers and set `BROWSER_RUNNER_TOKEN_FILE` to that path; never put the token
  in an environment variable or image layer;
- run the sidecar as the image's non-root `pwuser`, make its root filesystem
  read-only, and mount a size-bounded ephemeral `/tmp` volume for Chromium profiles
  and caches; no durable volume, managed identity, database credential, provider
  key, or application session secret is available to this container;
- keep `BROWSER_RUNNER_ALLOW_PRIVATE_NETWORK=false` in every deployed revision.
  The runner independently enforces HTTPS port `443`, per-Workflow domain policy,
  DNS-to-public-address pinning, and rejects loopback, private, metadata, reserved,
  popup, download, service-worker, and extension paths;
- require a Container Apps runtime profile where Playwright can start Chromium with
  `chromiumSandbox=true`; make a real session launch part of the startup/staging
  smoke gate. Do not deploy with `--no-sandbox`. If the selected Container Apps
  profile cannot provide the required user-namespace/seccomp behavior, place the
  Runner on an internal AKS/other isolated workload that can, rather than weakening
  the browser boundary;
- use the same immutable revision/digest and one-replica lifecycle for Product and
  Runner so rollback cannot pair incompatible protocol versions.

Container Apps networking is shared by containers in a replica, so the runner's
application-layer proxy remains the final per-request egress boundary. Restrict the
environment's outbound path to approved public HTTPS/DNS infrastructure; if a later
release needs a stricter per-container firewall, move the Runner to a separate
internal-only Container App instead of weakening its policy.

Grant the managed identity only:

- `AcrPull` on the registry.
- `Key Vault Secrets User` on the Demo vault.
- `Storage Blob Data Contributor` on the required storage containers/account.

Do not grant subscription Contributor to the runtime identity.

### 2.7 Azure Database for PostgreSQL Flexible Server

| Setting | Decision |
| --- | --- |
| Resource | Azure Database for PostgreSQL Flexible Server |
| Name | `<prefix>-pg-demo` |
| Compute | Target Burstable `Standard_B1ms`; confirm regional availability and current price |
| HA | Disabled |
| Read replicas | None |
| Storage | Smallest supported allocation that leaves safe headroom; no unnecessary provisioned IOPS |
| Backup retention | 7 days initially |
| Geo-redundant backup | Off unless the price still leaves the agreed buffer |
| TLS | Required |
| Database | `canvas` |
| Runtime credential | Stored in Key Vault; rotate after provisioning |
| Networking | Private access in the delegated PostgreSQL subnet; public access disabled |

Stopping compute is a manual maintenance action, not a permanent savings strategy:
storage continues to be billed and Flexible Server automatically restarts after the
service's maximum stop period. Keep the server running for normal Demo use.

Container Apps public outbound IP addresses can change over time and are not a safe
PostgreSQL firewall contract. The Demo therefore uses VNet-integrated Container Apps
plus PostgreSQL private access/private DNS from the start. NAT Gateway is not required
for this private service-to-service path; add predictable internet egress only if a
future provider explicitly requires source-IP allowlisting and the owner approves
the added resource cost.

The database hosts canonical board state, transactions, outbox, snapshots metadata,
identity/allowlist data, comments, Agent tasks/attempts, candidate metadata, and the
initial durable job queue.

### 2.8 Storage account

| Setting | Decision |
| --- | --- |
| Resource | General-purpose v2 Storage Account |
| Name | `<prefix>st` (globally unique, lowercase alphanumeric) |
| Performance | Standard |
| Redundancy | LRS |
| Secure transfer | Required |
| Public blob access | Disabled |
| Authentication | Managed identity; disable shared-key use where the toolchain permits |
| Lifecycle | Hot active data; transition eligible backups/exports to Cool; delete expired temporary uploads |

Required private containers:

- `assets`: validated user images and generated previews.
- `quarantine`: unvalidated uploads with short TTL.
- `snapshots`: board snapshots/checkpoints.
- `exports`: PNG/JSON outputs with retention policy.
- `backups`: logical database backups and restore-drill artifacts.
- `agent-private`: restricted raw prompt/trace data with short retention, if enabled.

Enable soft delete/versioning only after checking the retention cost against the
budget. Use short-lived, path-scoped user-delegation SAS URLs for browser upload and
download; never issue account-wide or list-capable SAS URLs.

### 2.9 Azure Key Vault

| Setting | Decision |
| --- | --- |
| Resource | Azure Key Vault |
| Name | `<prefix>-kv-demo` |
| SKU | Standard |
| Authorization | Azure RBAC |
| Soft delete | Enabled (service default) |
| Purge protection | Enable if its operational implications are accepted |
| Runtime access | Container App managed identity, secrets get/list only as required |

Initial secret inventory:

- PostgreSQL connection secret/password.
- Entra application/OIDC confidential-client secret, if required by the chosen flow.
- Copilot reverse-proxy base URL and credential/signing material.
- Session/cookie signing and encryption material.
- Product-to-Browser-Runner bearer token, mounted as a shared secret file.
- Canvas webhook signing root key, mounted read-only and exposed only through
  `WEBHOOK_SIGNING_KEY_FILE`.
- Any upload/export signing secrets not replaced by managed identity.

Do not store Google or Copilot credentials in GitHub repository secrets if they are
runtime secrets. GitHub Actions should use Azure OIDC federation for deployments.
If Key Vault is temporarily unavailable, secret-dependent login and Agent operations
fail closed/degrade, while already authenticated canonical board operations should
not be coupled to a fresh provider/OIDC secret read on every request.

### 2.10 Custom domain and managed certificate

This is configuration on Container Apps plus DNS, not a separate always-on Azure
compute resource.

| Setting | Decision |
| --- | --- |
| Host | `canvas.<owner-domain>` |
| DNS | CNAME/A record required by Container Apps plus TXT verification record |
| TLS | Container Apps managed certificate |
| Routes | Web/API/WebSocket on the same host |
| Preview host | Do not create executable preview origin until UIArtifact milestone |

## 3. Required identity and deployment configuration

These actions are required but are not ordinary resource-group resources.

### 3.1 Microsoft Entra External ID — Google first

Owner actions:

1. Create or select an External ID external tenant.
2. Register the Canvas web application and exact redirect/logout URIs.
3. Configure Google as the only first-release social identity provider.
4. Add the Google client ID and secret from Google Cloud Console.
5. Create the sign-up/sign-in user flow and return verified email plus stable
   issuer/subject claims.
6. Do not enable self-service product access: the application checks its exact
   normalized email allowlist before issuing the application session.
7. Leave Microsoft personal account/MSA disabled until a later milestone.

Initial allowlist rules are exact `(issuer, normalized verified email)` entries.
Do not add wildcard/domain rules in the first release.

### 3.2 GitHub Actions OIDC deployment identity

Owner actions:

1. Create an Entra application/service principal or user-assigned deployment identity.
2. Add a federated credential restricted to `Xiejiayun/canvas`, the intended branch,
   and the GitHub Actions environment.
3. Grant only the resource-group deployment role needed by the Bicep workflow and
   `AcrPush` on the registry.
4. Require owner approval for production-like GitHub environment deployments.

Do not create a long-lived Azure client secret for CI.

### 3.3 Copilot reverse-proxy provider

Owner actions:

1. Provide the HTTPS proxy endpoint and its authentication mechanism privately.
2. Confirm request quotas, concurrency, timeout, and any IP/network allowlist.
3. Store credentials in Key Vault.
4. Allow only the Container App/worker to call it.
5. Keep the provider feature flag disabled until fake-provider integration, candidate
   validation, quota, circuit-breaker, and audit tests pass.

The proxy receives capability-scoped projections and returns schema-validated
candidates. It never receives Azure control-plane credentials, browser sessions, or
canonical board write authority.

## 4. Resources explicitly deferred

Do not create these for the private Demo:

| Resource | Trigger to add later |
| --- | --- |
| Azure Cache for Redis | More than one collaboration replica or measured pub/sub need |
| Azure Service Bus | PostgreSQL queue wait/fairness becomes a measured bottleneck |
| Container Apps Jobs / separate worker app | Agent tasks need stronger isolation or starve interactive traffic |
| Azure Front Door / WAF | Public beta, guest sharing, global routing, or explicit security requirement |
| PostgreSQL HA/read replica | Availability target or load requires it and owner approves cost |
| NAT Gateway / static public egress | An external provider requires source-IP allowlisting after price review |
| Blob/Key Vault private endpoints | Threat model or public-network policy requires them after price review |
| Application Insights paid features | Free/capped logging is insufficient for diagnosis |
| Defender for Storage | Broader file formats or public upload risk justifies cost |
| Azure AI media resources | Image/video/3D generation is approved and separately budgeted |
| Multi-region resources | RTO/RPO and user demand justify more than a single-region Demo |
| Executable preview subdomain | UIArtifact/HTML sandbox milestone begins |

## 5. Provisioning order

1. Confirm subscription, tenant, region, prefix, domain, and USD 75 budget.
2. Create the resource group, tags, and budget alerts.
3. Create ACR Basic, Key Vault, Storage, and Log Analytics.
4. Generate the PostgreSQL administrator/runtime credential and store its initial
   version in Key Vault; do not create the server yet.
5. Create the VNet, dedicated Container Apps subnet, delegated PostgreSQL subnet,
   PostgreSQL private DNS zone, and VNet link.
6. Create PostgreSQL with private access in its delegated subnet and public access disabled.
7. Create the Workload profiles v2 Container Apps environment with a Consumption
   profile injected into its dedicated infrastructure subnet.
8. Create the two-container Container App with managed identity,
   `minReplicas=1`, `maxReplicas=1`, Product-only ingress, Product and Browser
   Runner ACR digests, probes, read-only secret mounts, a bounded ephemeral `/tmp`
   mount for the non-root Runner, and Blob/Key Vault/ACR roles only on Product.
9. Configure the custom domain, TXT verification, and managed TLS certificate.
10. Configure Entra External ID with Google and exact redirect URLs.
11. Configure GitHub Actions OIDC and deploy a non-secret health-check image.
12. Run backup/restore, rollback, WebSocket, auth allowlist, Blob SAS, private DNS,
    and budget tests.
13. Enable the real Copilot proxy only after fake-provider gates pass.

## 6. Owner approval gates

Do not proceed without explicit owner approval when:

- Pricing Calculator forecast exceeds USD 50/month before usage, leaving less than
  USD 25 for load, storage, logs, and price variation.
- Any resource change raises the forecast above USD 75/month.
- Container App `maxReplicas` would exceed `1` before Redis/collaboration scaling is designed.
- PostgreSQL changes from B1ms, adds HA, or materially increases storage/IOPS.
- A resource with fixed hourly cost is added.
- Data or Agent requests are routed to a new provider or region.
- Public/guest access, executable HTML, or broader upload formats are enabled.

## 7. Bicep parameter checklist

The future `infra/azure` Bicep entrypoint should accept at least:

```text
subscriptionId
tenantId
location
resourcePrefix
environmentName
ownerTag
monthlyBudgetUsd
budgetAlertEmails[]
customDomain
containerImageDigest
containerCpu
containerMemory
containerMinReplicas
containerMaxReplicas
vnetAddressPrefix
containerAppsSubnetPrefix
postgresSubnetPrefix
postgresPrivateDnsZoneName
postgresSkuName
postgresStorageGb
postgresBackupRetentionDays
storageSkuName
logDailyCapGb
logRetentionDays
googleAuthEnabled
entraExternalTenantId
entraClientId
copilotProxyEnabled
```

Secrets are referenced from Key Vault or configured after provisioning; they are not
plain Bicep parameters or committed parameter-file values.

## 8. Official references

- Azure Container Apps overview: <https://learn.microsoft.com/azure/container-apps/overview>
- Container Apps scaling: <https://learn.microsoft.com/azure/container-apps/scale-app>
- Container Apps custom domains and certificates: <https://learn.microsoft.com/azure/container-apps/custom-domains-managed-certificates>
- Container Apps logging: <https://learn.microsoft.com/azure/container-apps/log-options>
- Container Apps networking: <https://learn.microsoft.com/azure/container-apps/networking>
- Container Apps custom virtual networks: <https://learn.microsoft.com/azure/container-apps/custom-virtual-networks>
- PostgreSQL Flexible Server compute: <https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-compute>
- PostgreSQL Flexible Server private networking: <https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-networking-private>
- PostgreSQL stop/start: <https://learn.microsoft.com/azure/postgresql/flexible-server/how-to-stop-start-server-portal>
- Azure Container Registry tiers: <https://learn.microsoft.com/azure/container-registry/container-registry-skus>
- Azure Storage redundancy: <https://learn.microsoft.com/azure/storage/common/storage-redundancy>
- Blob lifecycle management: <https://learn.microsoft.com/azure/storage/blobs/lifecycle-management-overview>
- Azure Key Vault overview: <https://learn.microsoft.com/azure/key-vault/general/overview>
- Entra External ID Google federation: <https://learn.microsoft.com/entra/external-id/customers/how-to-google-federation-customers>
- GitHub Actions Azure OIDC: <https://learn.microsoft.com/azure/developer/github/connect-from-azure-openid-connect>
- Azure budgets: <https://learn.microsoft.com/azure/cost-management-billing/costs/tutorial-acm-create-budgets>
- Azure Pricing Calculator: <https://azure.microsoft.com/pricing/calculator/>
