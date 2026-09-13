# Hosted Copilot terminals

Azure Container Apps uses the Dynamic Sessions adapter when `CANVAS_COPILOT_SESSION_POOL_ENDPOINT` is set. Without it, local installations use Docker. The hosted route needs no Docker daemon in Product. This repository contains the implementation and a deployable, disabled-by-default template; no session pool is created by ordinary Product deployment.

## Build and verify without Azure resources

```sh
docker build -f Dockerfile.copilot-session -t canvas-copilot-session:1 .
pnpm exec tsx scripts/verify_copilot_session_pool_live.ts
az bicep build --file infra/azure/copilot-sessions.bicep --stdout
```

The live script runs the actual HTTP supervisor and command processes in local containers, with a small emulator for Azure's routing and lifecycle endpoints. It verifies file synchronization, command I/O, privilege separation and cleanup. It does not claim that an Azure pool has been provisioned or validated. Azure's managed Hyper-V isolation, image allocation, Entra authorization and live stop behavior still need verification after activation.

## Deployment artifact

`infra/azure/copilot-sessions.bicep` is independent of the legacy full-infrastructure template; it cannot recreate the database or modify existing Product containers. `enableCopilotSessions` defaults to `false`. Opting in requires these explicit inputs:

| Parameter | Value |
| --- | --- |
| `location` | Explicit region of the existing environment; `japaneast` for the current Canvas deployment |
| `containerAppsEnvironmentName` | Existing Canvas Container Apps environment |
| `containerRegistryName` | Existing ACR in the same resource group |
| `productIdentityName` | Existing Product user-assigned identity |
| `sessionImage` | Published `Dockerfile.copilot-session` image pinned with `@sha256:` |
| `sessionPoolName` | Lowercase letters and digits; default `canvascopilotsessions` |
| `maxConcurrentSessions` | Default 2; bounded to 10 |
| `readySessionInstances` | Default 0; raise only when deliberate warm capacity is needed |

The template creates a custom-container session pool, a separate image-pull identity with ACR-read permission, and a pool-scoped `Azure ContainerApps Session Executor` assignment for Product. Session egress is disabled. The pull identity has `managedIdentitySettings.lifecycle: None`, so executing code cannot request its tokens. The Product identity is never assigned to the pool. Idle sessions expire after 300 seconds, and the adapter explicitly stops each generation's session and confirms its disappearance.

The pool location must be supplied explicitly from the existing environment, not defaulted from the resource group's metadata location. Bicep requires a resource location before runtime resource references are evaluated, so it cannot read an existing environment's location inside this template. Custom container sessions require a workload-profiles-enabled environment; verify its workload profiles and regional session-pool support before enabling the template. The existing `canvas-env` has a Consumption workload profile in Japan East, which is listed by both current Microsoft documentation and the target subscription's `Microsoft.App/sessionPools` provider metadata.

After the pool and its role assignments are ready, configure Product using the two template outputs:

```text
CANVAS_COPILOT_SESSION_POOL_ENDPOINT=<sessionPoolEndpoint>
CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID=<productManagedIdentityClientId>
```

These are trusted server settings. Neither the browser nor model tool arguments can select an endpoint, identity, session identifier, container image, or host path. Provisioning this pool creates billable Azure resources and is a separate activation step requiring the workspace owner's approval. Disabling the adapter means removing the endpoint setting; it does not delete the pool. Existing allocated sessions should be stopped before deleting the pool.

## Credentials and tenant boundaries

Product uses Azure's local managed-identity REST endpoint to obtain a token for `https://dynamicsessions.io`, then sends it to the configured pool's HTTPS management endpoint. GitHub Copilot tokens, application secrets and host environment variables are not uploaded to the executable session. An Entra authorization header may reach the trusted HTTP supervisor; it is never logged, placed in files, or inherited by commands.

Each generation receives an unpredictable UUID, used only by Product and the pool router. The supervisor binds the first request to that session key and rejects a different key. It runs commands and file-transfer helpers as UID/GID 1000 with no capabilities and `no-new-privileges`; those processes cannot read or signal the root supervisor or inspect its request headers. All operations on model-controlled files run in the unprivileged helper, preventing symlink races from turning root file I/O into credential access. Files travel as bounded JSON/base64, with the same ordinary-file validation, conflict handling and access barrier as local Docker execution.

The local test intentionally sends fake secrets to the root supervisor and fake bearer headers, then checks they are absent from the command environment and that root process access is denied. The executable session contains no configured secrets, and its pool image-pull identity cannot be used by its code. A session expiry or failed cleanup is reported as a failure rather than silently starting a replacement session and losing files.

## API and official references

The ARM resource is pinned to `Microsoft.App/sessionPools@2026-01-01`. Custom-session lifecycle calls use the independently documented data-plane API `2025-02-02-preview`:

```text
POST /v1/session?identifier=<generation UUID>&api-version=2025-02-02-preview
PUT/GET /v1/workspace?identifier=<generation UUID>&api-version=2025-02-02-preview
POST /v1/tools/<fixed tool name>?identifier=<generation UUID>&api-version=2025-02-02-preview
POST /.management/stopSession?identifier=<generation UUID>&api-version=2025-02-02-preview
POST /.management/getSession?identifier=<generation UUID>&api-version=2025-02-02-preview
```

The `/v1` paths are the supplied custom image's API; Azure forwards them to container port 8080. The two `/.management` endpoints are Azure's lifecycle API. The access token audience is `https://dynamicsessions.io`; the Product token request uses `IDENTITY_ENDPOINT`, `X-IDENTITY-HEADER` and API version `2019-08-01`.

- [Dynamic Sessions isolation and regions](https://learn.microsoft.com/en-us/azure/container-apps/sessions)
- [Pool authentication, routing and managed-identity restrictions](https://learn.microsoft.com/en-us/azure/container-apps/sessions-usage)
- [Custom-container stop/get lifecycle API](https://learn.microsoft.com/en-us/azure/container-apps/sessions-custom-container)
- [Custom-container management endpoint format](https://learn.microsoft.com/en-us/azure/container-apps/session-pool#custom-container-management-endpoint)
- [Session pool ARM schema](https://learn.microsoft.com/en-us/azure/templates/microsoft.app/2026-01-01/sessionpools)
- [Container Apps managed-identity REST endpoint](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity)

Current Azure documentation lists Japan East as supported. Regional availability and quotas must still be checked for the actual subscription before activation. Every Azure CLI command for this repository must explicitly select its intended subscription; the CLI's ambient default can belong to an unrelated subscription. Azure Container Apps does not support privileged host-level containers, so running Docker-in-Docker alongside Product is not an alternative to this pool.
