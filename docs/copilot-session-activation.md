# Reviewable hosted activation

The local implementation and tests do not activate Azure resources. This is the remaining production step for isolated Copilot terminal execution.

## Exact target and changes

- Subscription: `a79d7fcd-8b10-426b-82e2-6a1655a9096e` (Visual Studio Enterprise).
- Resource group: `jiaxie_group`; region: `japaneast`; existing environment: `canvas-env`.
- Existing Product: `canvas`; identity: `canvas-runtime`; registry: `jiaxie-gub0emb9hub9e4f5.azurecr.io`.
- Create `canvascopilotsessions`, one image-pull identity, its registry-scoped AcrPull assignment, and one pool-scoped Session Executor assignment for Product.
- Limit the pool to two concurrent 1-vCPU/2-GiB sessions and zero ready instances. Disable egress and expire idle sessions after 300 seconds. This adds usage-based Azure charges.
- Publish the verified session image and the newly compiled Product image to the existing registry. Update only Product's image and the two session-pool settings in a new revision; retain the Browser Runner image, one-replica scale, identity, domains, volumes and existing settings.

Read-only Azure what-if succeeded with precisely those four creates and no changes to existing resources. Its result and explicit parameters are saved under `output/copilot-tools-e2e/azure-what-if.json` and `session-pool.parameters.json`. The local session image descriptor is `sha256:7128f0ac673aaf6560afa504865ca03f07a16f8bf87ad5c46d6cd38f4752d603`; verify the same immutable digest after publication before provisioning.

## Execution and verification after authorization

1. Recheck the existing ready revision and compare its template with the captured activation snapshot. Stop if production has changed, and regenerate the reviewable patch/rollback from that current state.
2. Publish the tested images; read back their registry digests. Provision the independently scoped `infra/azure/copilot-sessions.bicep` using the saved explicit parameters and subscription.
3. Read the actual pool endpoint from deployment outputs. Set `CANVAS_COPILOT_SESSION_POOL_ENDPOINT` and `CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID` on Product. The latter must match `canvas-runtime`'s verified client ID `295d3306-eef4-4d75-9b84-5015ff1f8100`.
4. Deploy the prepared Product revision while preserving all unrelated configuration. Verify `/health`, `/ready`, account/Copilot routes, and the exact latest-ready revision.
5. From Product's real managed-identity boundary, exercise session allocation, command/file exchange, rejection boundaries and confirmed stop. Then exercise a connected-account generation using the hosted terminal path. Local routing emulation does not replace this step.

## Rollback

The last inspected ready revision is `canvas--release-34757018692-1`. Its Product image is `canvas-product@sha256:1ab51df03a6e387f8a9b2b14cafa023f05f317056df15b8f8d0e6a1f44cdf7a7`, and Browser Runner image is `canvas-browser-runner@sha256:1120d8997dad77b254c8c5b562536299802f6a69a94597ee0e795f58cfde7b4a`, both in the existing registry. Neither pool setting was present.

An exact snapshot is saved to `output/copilot-tools-e2e/canvas-before-activation.json`, restricted to the current Windows user. An unexecuted `canvas-patch-template.json` and complete `canvas-rollback.json` are prepared beside it, with `activation-review.json` recording both image digests and the pending actual pool endpoint. The verified local Product image descriptor is `sha256:149b404a0209ce229c7b498c33e4a24ab47800d2147c6471b288b4f33885ef36`. Use the existing deployment template normalization and a fresh rollback revision suffix to restore its complete template, then verify readiness. If disabling only the new terminal path, remove the pool endpoint setting. Stop allocated sessions before deleting the newly created pool and its narrowly scoped role assignments/identity. Do not delete the existing environment, registry, Product identity or database.

The rollback snapshot is local operational data and is not committed. Activation is awaiting explicit authorization because it publishes images, changes production and creates billable Azure resources.
