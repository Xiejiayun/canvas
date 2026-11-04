import type { CandidateArtifactMaterializationInput } from "@societas/candidate-apply";
import { reject } from "@societas/candidate-apply";
import { parseNativeArtifactCandidatePayload, validateScopedNativeArtifactEdit } from "@societas/editable-artifact-contracts";
import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { PostgresArtifactResourceStore, type ArtifactResourceStoreOptions } from "./artifact-resource-store.js";
import { placementContentHash } from "./placement-mutation-facade.js";
import type { SqlClient } from "./sql-client.js";

export interface NativeCandidateMaterializationOptions { tenantId: string; projectId: string; resources: ArtifactResourceStoreOptions }
export async function materializeNativeCandidate(
  client: SqlClient, options: NativeCandidateMaterializationOptions,
  input: CandidateArtifactMaterializationInput, candidate: CandidateArtifactMaterializationInput["revisions"][number],
): Promise<string> {
  function fail(message: string): never { return reject("invalid_candidate", `Native candidate rejected: ${message}`); }
  if (candidate.proposedArtifactRevisions.length !== 1 || candidate.proposedOperations.length !== 1) fail("one native document must have exactly one placement pin operation");
  const proposal = candidate.proposedArtifactRevisions[0]!, operation = candidate.proposedOperations[0]!;
  const attemptId = candidate.provenance.attemptId;
  if (attemptId === undefined || proposal.baseArtifactRevisionId === undefined || operation.type !== "replaceArtifactRevision"
    || operation.artifactId !== proposal.artifactId || operation.artifactRevisionId !== proposal.proposedRevisionId) fail("proposal lineage and pin must match");
  const store = new PostgresEditableArtifactStore(client), blobs = new PostgresA26BlobStore(client);
  const artifact = await store.getArtifact(proposal.artifactId);
  const base = await store.getRevision(proposal.baseArtifactRevisionId);
  if (artifact === undefined || base === undefined || artifact.deletedAt !== undefined || artifact.projectId !== options.projectId
    || base.projectId !== options.projectId || base.artifactId !== artifact.artifactId || artifact.currentRevisionId !== base.revisionId
    || (base.document.kind !== "poster" && base.document.kind !== "scene")) fail("the fixed base must be the current native artifact head");
  const blobScope = { class: "derived" as const, revisionId: proposal.proposedRevisionId, attemptId, outputKind: "native_document" as const };
  const blob = await blobs.read({ access: { actorId: input.actorId, projectId: options.projectId, capabilities: ["read"] }, hash: proposal.contentHash,
    expectedClass: "derived", expectedScope: blobScope, expectedMediaType: "application/json", maxSizeBytes: 16 * 1024 * 1024, readAt: input.createdAt });
  if (blob === undefined) fail("staged native payload is unavailable");
  const payload = parseNativeArtifactCandidatePayload(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes)));
  const artifactPrecondition = candidate.preconditions.find(item => item.entityType === "artifact" && item.entityId === artifact.artifactId);
  const placementPrecondition = candidate.preconditions.find(item => item.entityType === "element" && item.entityId === payload.target.placementId);
  if (payload.target.artifactId !== artifact.artifactId || payload.target.revisionId !== base.revisionId || operation.elementId !== payload.target.placementId
    || artifactPrecondition?.expectedRevisionId !== base.revisionId || artifactPrecondition.expectedContentHash !== base.contentHash
    || placementPrecondition?.expectedRevision !== payload.target.elementRevision) fail("payload must match the exact placement and base preconditions");
  const resourceStore = new PostgresArtifactResourceStore(client, options.resources);
  const actor = { tenantId: options.tenantId, projectId: options.projectId, actorId: input.actorId };
  await options.resources.authorize(client, actor, "write");
  // Only actual bytes reached through this actor's explicit resource contexts
  // can extend the scope validator's resource allowlist.
  const admitted = await resourceStore.admit(client, payload.document, payload.resources, actor, input.createdAt);
  const document = validateScopedNativeArtifactEdit(base.document, payload.document, payload.editScope, { admittedResources: admitted.map(item => item.resource) });
  const numbering = await client.query("SELECT coalesce(max(revision_number),0)::int AS maximum FROM prototype_artifact_revision WHERE artifact_id=$1", [artifact.artifactId]);
  await store.saveArtifactRevision({ ...artifact, currentRevisionId: proposal.proposedRevisionId }, {
    revisionId: proposal.proposedRevisionId, artifactId: artifact.artifactId, projectId: options.projectId,
    revisionNumber: Number(numbering.rows[0]?.["maximum"]) + 1, parentRevisionId: base.revisionId, status: "kept",
    document, contentHash: placementContentHash(document), createdBy: input.actorId, createdAt: input.createdAt,
  }, base.revisionId);
  await new PostgresArtifactResourceStore(client, options.resources).attachRevisionManifest({ artifactId: artifact.artifactId, revisionId: proposal.proposedRevisionId, document, resources: payload.resources }, {
    tenantId: options.tenantId, projectId: options.projectId, actorId: input.actorId,
  });
  await blobs.updateRetention({ access: { actorId: input.actorId, projectId: options.projectId, capabilities: ["retain"] }, hash: proposal.contentHash,
    expectedClass: "derived", expectedScope: blobScope, retention: { kind: "referenced" } });
  return proposal.proposedRevisionId;
}
