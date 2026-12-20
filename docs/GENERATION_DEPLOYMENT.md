# Preserve interactive generation during Canvas releases

The existing production app uses Azure Container Apps Single revision mode with
one replica. Promoting a release stops the previous Product and Browser Runner
containers. An interactive generation belongs to those processes and cannot
survive their termination.

The release procedure waits before changing either container or its secret
references. Product stops admitting new interactive generation requests while
existing requests, question replies, and draft persistence finish. New generation
requests receive HTTP 503 with `generation_deployment_in_progress` and
`Retry-After: 30`; other product routes stay available. This covers the project,
account, and anonymous HTTP generation routes. It does not drain background agent
jobs or protect against an unrelated container crash or manual Azure deployment.

## Release protocol

Product exposes its generation count and a deployment lease only on
`127.0.0.1:3001` in production. This is a separate server, not a public Product
route. The release tooling reaches it through Azure's authenticated Container App exec
API, scoped to the exact ready revision, its only replica, and the Product
container. No application credentials, provider prompts, or model output are
read by this protocol.

1. Validate Single revision mode and exactly one configured/running replica.
2. Acquire a lease and wait for active HTTP generations to reach zero, renewing
   only the same still-active lease. Waiting is limited to ten minutes; exceeding
   it fails the release and resumes admission without cancelling generation.
3. Immediately before rollout, recheck the serving revision, replica, lease owner,
   and zero active requests. Missing or malformed evidence fails the release.
4. Apply the release and verify it within the fifteen-minute lease. Rollback also
   drains the currently serving revision before replacing it.
5. On release exit, release a surviving instance's lease only after Azure
   confirms a successful, stable app with no pending revision transition. A
   timed-out management command does not cancel its cloud operation, so uncertain
   cleanup fails visibly and keeps admission paused. If the runner disappears,
   the lease expires automatically. A released or expired lease cannot be
   reacquired by a delayed renewal.

The lease protects the bounded release window. An Azure transition still pending
after its fifteen-minute expiry requires operator attention; this protocol does
not make process-bound generation durable across arbitrary platform failures.

The CLI requires one matching operation marker from the remote process. Azure
CLI exit code zero alone is insufficient. On Linux the exec wrapper supplies a
PTY for stdin, as required by Azure CLI, while preserving parseable output.

## Local release validation

The [hosted release](../README.md#release-flow) can deploy after a merge to
`main`. Check its status before starting a separate local rollout. For
[local publication](LOCAL_RELEASE.md), [local CI](LOCAL_CI.md) is the source validation gate;
its receipt must match the clean publication commit. Container image builds,
smoke checks, vulnerability scans, and Azure deployment have separate evidence.
Only digest-pinned images built from the validated source may be deployed.

Before rollout, compare the live version, revision, and images with the intended
source. Resolve an unknown newer production version before selecting a release;
increasing the version number alone does not preserve missing production code.
Retain the original app template, image digests, and version for rollback.

## First rollout to a legacy instance

An older image does not have the local control server. Automatic deployment fails
closed in that case. The local release path does not offer a bypass. A first
installation requires a separately reviewed maintenance procedure: a maintainer
must pause generation traffic and establish that existing requests have finished.
The legacy process cannot enforce this pause. Only the manual
[Deploy Canvas](../.github/workflows/deploy-canvas.yml) dispatch exposes
`bootstrap_generation_drain` for this reviewed first rollout. It defaults to
false and release preparation does not opt in.

`ECONNREFUSED` at `127.0.0.1:3001` means the local drain listener is unavailable;
it does not mean Azure exec failed. Check the serving revision to establish
whether it predates the listener before using the first-rollout exception.

The exception applies only when the local control port refuses the connection and
the Product health endpoint succeeds. With the control server available, the
flag cannot bypass active-generation, protocol, replica, or lease checks. On a
legacy instance, the maintainer must establish that generation has stopped;
the health check cannot prove this. After installation, use the enforced
protocol for every release.

## Incident evidence: 2026-09-15

The investigation window was 09:07:18–09:37:18 Beijing time
(01:07:18–01:37:18 UTC). Retained Azure application logs contained one generation
and one cancellation in this window, with no recorded provider failure.

| UTC | Observed event |
| --- | --- |
| 01:19:18.306 | Request `req-fd` started on `canvas--release-34914073551-1`. |
| 01:19:40.165 | The first of four planned tasks became active. |
| 01:32:20.788 | The same Product revision logged `Shutting down product runtime after SIGTERM`. |
| 01:32:20.792 | Generation ended with business HTTP 499, `generation_cancelled`, after 782,486 ms. |
| 01:32:20.794 | The HTTP 200 stream was closed prematurely. |
| 01:32:20.826 | Azure recorded Product termination with reason `ManuallyStopped`. |

Diagnostic ID: `d47e3d2d-a759-4436-904c-e8ecf29fe698`.

[Release 34916739742](https://github.com/Xiejiayun/canvas/actions/runs/34916739742)
promoted `df42639862d5d24fbe9d81ba015c2c16f1614df4`, replacing the running
`dfe5a0a4be2e4db91db044d5115eb549cdf5ca77` revision. The shutdown path immediately
aborted its generation controllers, accounting for the observed cancellation.
The existing logs do not establish why its first task had not completed before
the rollout; this fix addresses the confirmed interruption.

The incident was queried read-only. This PR does not itself deploy the change or
replay the user's production generation. Regression tests exercise real local
HTTP streams and the deployment protocol with controlled generation handlers.
See [the log query guide](../infra/azure/DIAGNOSTICS.md) for independent queries.

## Production entry and 404 diagnosis

Run the read-only entry diagnostic against the production Product origin to
distinguish unrouted HTTP `404` responses, `5xx`/timeout revision failures,
version or auth policy drift, and partial route failures before touching
Azure configuration:

```sh
node scripts/diagnose_production_entry.mjs \
  --product-url https://<product-origin> \
  --expected-version <semver> \
  --google-access-restricted <true|false> \
  --output output/diagnostics/production-entry.json
```

The command sends only read-only `GET` requests with `redirect: "manual"`
(`productionWrites: false`), verifies `/`, `/health`, `/ready`,
`/api/auth/config`, `/api/account/github-copilot`, and
`/api/auth/github-copilot/callback`, and writes optional JSON output only outside
the repository or inside a Git-ignored directory such as
`output/diagnostics/production-entry.json`. It exits non-zero whenever
`classification` is not `"healthy"`. `scripts/verify_azure_deployment.mjs` also
appends a routing hint when both Product `/health` and `/ready` fail with HTTP
`404`.

When `/`, `/health`, and `/ready` all return HTTP `404`
(`classification: "ingress_or_domain_unrouted_404"`), investigate read-only in
this order:

1. **DNS resolution and CNAME (`dns-resolution-and-cname`)**: verify the custom
   hostname resolves and points to the expected Azure Container Apps ingress
   endpoint rather than a stale or unattached target.
2. **Container App custom domain and certificate (`containerapp-custom-domain-and-certificate`)**:
   inspect custom domain bindings and certificate attachment on the target
   Container App (`az containerapp hostname list` or read-only ARM inspection).
3. **Container App ingress and traffic weights (`containerapp-ingress-and-traffic-weights`)**:
   confirm external ingress is enabled on the expected target port and revision
   traffic weights sum to `100` on the intended active revision.
4. **Active revision and replica logs (`active-revision-and-replica-logs`)**:
   inspect the ready revision state, replica count, and console/system logs
   using [the log query guide](../infra/azure/DIAGNOSTICS.md) to verify the
   Product container is listening and healthy.
