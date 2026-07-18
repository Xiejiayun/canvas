import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BlobStoreValidationError, type BlobRetentionUpdateRequest } from "@societas/blob-store-contracts";
import type { ApplySealedChangeSetInput, ChangeSetDelta, SolutionBranchHead, TrustedChangeSetAccessContext } from "@societas/change-set-contracts";
import {
  A26ChangeSetStoreError,
  PostgresA26BlobStore,
  PostgresA26ChangeSetApply,
  PostgresA26DraftChangeSetStore,
  createPgSqlClient,
  type A26KeepBoundary,
} from "../src/index.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

const HASH_A = `sha256:${"a".repeat(64)}`;
const HASH_B = `sha256:${"b".repeat(64)}`;
const CLOCK = "2026-07-18T00:00:00.000Z";
const FUTURE = "2030-07-18T00:00:00.000Z";

function access(projectId = "project-a", actorId = "actor-a"): TrustedChangeSetAccessContext {
  return {
    actorId,
    projectId,
    capabilities: ["read", "write", "retain", "gc"],
    changeSetCapabilities: ["draft:create", "draft:read", "draft:edit", "draft:seal", "changeset:apply"],
  };
}

function head(branchId: string, projectId = "project-a", suffix = "0"): SolutionBranchHead {
  return {
    headId: `head-${branchId}-${suffix}`,
    branchId,
    projectId,
    sequence: 1,
    specRevisionId: `spec-${branchId}-${suffix}`,
    codeRevisionId: `code-${branchId}-${suffix}`,
    designSystemRevisionId: `design-${branchId}-${suffix}`,
    requirementSetRevisionId: `requirements-${branchId}-${suffix}`,
    advancedBy: "actor-a",
    advancedAt: CLOCK,
  };
}

function durableArtifactId(kind: ChangeSetDelta["readSet"][number]["kind"], revisionId: string): string {
  return `${kind}-artifact-${revisionId}`;
}

async function seedHead(database: TestDatabase, initial: SolutionBranchHead): Promise<void> {
  for (const [revisionId, kind] of [
    [initial.specRevisionId, "prototype"],
    [initial.codeRevisionId, "code_project"],
    [initial.designSystemRevisionId, "design_system"],
    [initial.requirementSetRevisionId, "requirement_set"],
  ] as const) {
    await database.pool.query(
      `INSERT INTO a26_artifact_revision
       (project_id, revision_id, artifact_id, kind, parent_revision_id, content_hash, payload, created_by, created_at)
       VALUES ($1,$2,$3,$4,NULL,$5,$6,'actor-a',$7)`,
      [initial.projectId, revisionId, durableArtifactId(kind, revisionId), kind, HASH_A, kind === "code_project" ? { seeded: true, tree: [] } : { seeded: true }, CLOCK],
    );
  }
  await database.pool.query(
    `INSERT INTO solution_branch_head
     (head_id, project_id, branch_id, sequence, parent_head_id, spec_revision_id, code_revision_id,
      design_system_revision_id, requirement_set_revision_id, advanced_by, advanced_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [initial.headId, initial.projectId, initial.branchId, initial.sequence, initial.parentHeadId ?? null, initial.specRevisionId,
      initial.codeRevisionId, initial.designSystemRevisionId, initial.requirementSetRevisionId, initial.advancedBy, initial.advancedAt],
  );
}

function sourceScope(candidateRevisionId: string) {
  return { class: "source" as const, ownerKind: "candidate_revision" as const, ownerRevisionId: candidateRevisionId };
}

async function stagedBlob(database: TestDatabase, candidateRevisionId: string, text = "source") {
  const bytes = new TextEncoder().encode(text);
  const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  await new PostgresA26BlobStore(database.client).put({
    access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
    expectedHash: hash,
    class: "source",
    scope: sourceScope(candidateRevisionId),
    mediaType: "text/plain",
    retention: { kind: "staged", gcEligibleAfter: FUTURE },
    bytes,
  });
  return { hash, bytes };
}

function baseReadSet(initial: SolutionBranchHead): ChangeSetDelta["readSet"] {
  return [
    { kind: "prototype", artifactId: durableArtifactId("prototype", initial.specRevisionId), revisionId: initial.specRevisionId },
    { kind: "code_project", artifactId: durableArtifactId("code_project", initial.codeRevisionId), revisionId: initial.codeRevisionId },
    { kind: "design_system", artifactId: durableArtifactId("design_system", initial.designSystemRevisionId), revisionId: initial.designSystemRevisionId },
    { kind: "requirement_set", artifactId: durableArtifactId("requirement_set", initial.requirementSetRevisionId), revisionId: initial.requirementSetRevisionId },
  ];
}

async function seedGatePolicy(database: TestDatabase, projectId = "project-a"): Promise<void> {
  await database.pool.query(
    `INSERT INTO a26_evidence_gate_policy (project_id, policy_hash, required_hard_domains, created_at)
     VALUES ($1,$2,'["visual"]'::jsonb,$3) ON CONFLICT DO NOTHING`,
    [projectId, HASH_A, CLOCK],
  );
}

function delta(candidateRevisionId: string, blobHash: string, blobSize: number, specRevisionId: string, initial: SolutionBranchHead, outboxEventId: string): ChangeSetDelta {
  return {
    schemaVersion: 1,
    readSet: baseReadSet(initial),
    writeSet: [{ kind: "prototype", artifactId: `artifact-${specRevisionId}`, revisionId: specRevisionId }],
    selectedEntities: [{ entityType: "prototype", entityId: `artifact-${specRevisionId}` }],
    requirementRefs: [],
    artifactRevisions: [{
      kind: "prototype",
      revisionId: specRevisionId,
      artifactId: `artifact-${specRevisionId}`,
      contentHash: HASH_A,
      document: { type: "spec", title: specRevisionId },
    }],
    sourceBlobs: [{ hash: blobHash, scope: sourceScope(candidateRevisionId), mediaType: "text/plain", sizeBytes: blobSize }],
    fileOperations: [],
    declaredWrites: [{ kind: "artifact", targetId: specRevisionId }, { kind: "blob", targetId: blobHash }, { kind: "placement", targetId: `placement-${candidateRevisionId}` }],
    actualWrites: [{ kind: "artifact", targetId: specRevisionId }, { kind: "blob", targetId: blobHash }, { kind: "placement", targetId: `placement-${candidateRevisionId}` }, { kind: "outbox", targetId: outboxEventId }],
    allowedSideEffects: [{ kind: "outbox", targetId: outboxEventId }],
    evidenceGates: [{ domain: "visual", hard: true, status: "passed", receiptId: `evidence-${candidateRevisionId}` }],
    placementTransaction: {
      transactionId: `placement-${candidateRevisionId}`,
      boardId: "board-a",
      operationsHash: HASH_B,
      payload: { operations: [] },
    },
    approvalRefs: [{ approvalId: `approval-${candidateRevisionId}`, requiredRole: "reviewer", scope: "candidate", conditionsHash: HASH_A }],
    evidenceReceiptRefs: [{ receiptId: `evidence-${candidateRevisionId}`, domain: "visual", hard: true }],
    risk: "low",
    knownLimitations: [],
    explanation: "verified test candidate",
    recoveryPath: "restore the previous immutable head",
  };
}

async function preparedDraft(database: TestDatabase, suffix: string, transformDelta?: (value: ChangeSetDelta) => ChangeSetDelta | Promise<ChangeSetDelta>) {
  const branchId = `branch-${suffix}`;
  const draftId = `draft-${suffix}`;
  const candidateId = `candidate-${suffix}`;
  const specRevisionId = `spec-${suffix}`;
  const initial = head(branchId);
  await seedHead(database, initial);
  await seedGatePolicy(database);
  const blob = await stagedBlob(database, candidateId, `source-${suffix}`);
  const outboxEventId = `outbox-${suffix}`;
  const store = new PostgresA26DraftChangeSetStore(database.client, { now: () => CLOCK });
  await store.create({ access: access(), draftChangeSetId: draftId, branchId, intentRevisionId: `intent-${suffix}` });
  const candidateDelta = delta(candidateId, blob.hash, blob.bytes.byteLength, specRevisionId, initial, outboxEventId);
  await store.appendRevision({
    access: access(),
    draftChangeSetId: draftId,
    candidateRevisionId: candidateId,
    delta: transformDelta === undefined ? candidateDelta : await transformDelta(candidateDelta),
    policyHash: HASH_A,
    evidenceDigest: HASH_B,
  });
  await store.sealRevision({ access: access(), draftChangeSetId: draftId, candidateRevisionId: candidateId });
  const sealed = await database.pool.query(
    "SELECT sealed_digest, policy_hash, evidence_digest FROM draft_candidate_revision WHERE candidate_revision_id = $1",
    [candidateId],
  );
  const authority = sealed.rows[0]!;
  const evidenceBytes = new TextEncoder().encode(`evidence-${suffix}`);
  const evidenceHash = `sha256:${createHash("sha256").update(evidenceBytes).digest("hex")}`;
  const evidenceScope = { class: "evidence" as const, subjectRevisionId: candidateId, policyDigest: HASH_A, evidenceKind: "visual" as const };
  await new PostgresA26BlobStore(database.client).put({
    access: { actorId: "evaluator-a", projectId: "project-a", capabilities: ["write"] },
    expectedHash: evidenceHash,
    class: "evidence",
    scope: evidenceScope,
    mediaType: "application/json",
    retention: { kind: "audit", retainUntil: FUTURE, legalHold: false },
    bytes: evidenceBytes,
  });
  await database.pool.query(
    `INSERT INTO a26_change_set_approval
     (project_id, approval_id, candidate_revision_id, sealed_digest, policy_hash, reviewer_actor_id,
      reviewer_role, approval_scope, conditions_hash, status, expires_at, created_at)
     VALUES ('project-a',$1,$2,$3,$4,'reviewer-a','reviewer','candidate',$7,'approved',$5,$6)`,
    [`approval-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, FUTURE, CLOCK, HASH_A],
  );
  await database.pool.query(
    `INSERT INTO a26_evidence_receipt
     (project_id, receipt_id, candidate_revision_id, sealed_digest, policy_hash, evidence_digest, domain,
      status, evidence_blob_hash, evidence_blob_scope, issued_by, issued_at, expires_at)
     VALUES ('project-a',$1,$2,$3,$4,$5,'visual','passed',$6,$7,'evaluator-a',$8,$9)`,
    [`evidence-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, authority.evidence_digest,
      evidenceHash, evidenceScope, CLOCK, FUTURE],
  );
  const nextHead: ApplySealedChangeSetInput["nextHead"] = {
    headId: `head-${branchId}-1`,
    specRevisionId,
    codeRevisionId: initial.codeRevisionId,
    designSystemRevisionId: initial.designSystemRevisionId,
    requirementSetRevisionId: initial.requirementSetRevisionId,
  };
  const input: ApplySealedChangeSetInput = {
    access: access(),
    idempotencyKey: `idem-${suffix}`,
    requestHash: HASH_A,
    draftChangeSetId: draftId,
    candidateRevisionId: candidateId,
    nextHead,
    outboxEventId,
  };
  return { branchId, draftId, candidateId, input, blob };
}

async function preparedDraftOnExistingBranch(database: TestDatabase, suffix: string, branchId: string, initial: SolutionBranchHead) {
  const draftId = `draft-${suffix}`;
  const candidateId = `candidate-${suffix}`;
  const specRevisionId = `spec-${suffix}`;
  await seedGatePolicy(database);
  const blob = await stagedBlob(database, candidateId, `source-${suffix}`);
  const outboxEventId = `outbox-${suffix}`;
  const store = new PostgresA26DraftChangeSetStore(database.client, { now: () => CLOCK });
  await store.create({ access: access(), draftChangeSetId: draftId, branchId, intentRevisionId: `intent-${suffix}` });
  await store.appendRevision({ access: access(), draftChangeSetId: draftId, candidateRevisionId: candidateId, delta: delta(candidateId, blob.hash, blob.bytes.byteLength, specRevisionId, initial, outboxEventId), policyHash: HASH_A, evidenceDigest: HASH_B });
  await store.sealRevision({ access: access(), draftChangeSetId: draftId, candidateRevisionId: candidateId });
  const sealed = await database.pool.query("SELECT sealed_digest, policy_hash, evidence_digest FROM draft_candidate_revision WHERE candidate_revision_id = $1", [candidateId]);
  const authority = sealed.rows[0]!;
  const evidenceBytes = new TextEncoder().encode(`evidence-${suffix}`);
  const evidenceHash = `sha256:${createHash("sha256").update(evidenceBytes).digest("hex")}`;
  const evidenceScope = { class: "evidence" as const, subjectRevisionId: candidateId, policyDigest: HASH_A, evidenceKind: "visual" as const };
  await new PostgresA26BlobStore(database.client).put({ access: { actorId: "evaluator-a", projectId: "project-a", capabilities: ["write"] }, expectedHash: evidenceHash, class: "evidence", scope: evidenceScope, mediaType: "application/json", retention: { kind: "audit", retainUntil: FUTURE, legalHold: false }, bytes: evidenceBytes });
  await database.pool.query(
    `INSERT INTO a26_change_set_approval
     (project_id, approval_id, candidate_revision_id, sealed_digest, policy_hash, reviewer_actor_id, reviewer_role, approval_scope, conditions_hash, status, expires_at, created_at)
     VALUES ('project-a',$1,$2,$3,$4,'reviewer-a','reviewer','candidate',$7,'approved',$5,$6)`,
    [`approval-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, FUTURE, CLOCK, HASH_A],
  );
  await database.pool.query(
    `INSERT INTO a26_evidence_receipt
     (project_id, receipt_id, candidate_revision_id, sealed_digest, policy_hash, evidence_digest, domain, status, evidence_blob_hash, evidence_blob_scope, issued_by, issued_at, expires_at)
     VALUES ('project-a',$1,$2,$3,$4,$5,'visual','passed',$6,$7,'evaluator-a',$8,$9)`,
    [`evidence-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, authority.evidence_digest, evidenceHash, evidenceScope, CLOCK, FUTURE],
  );
  const nextHead: ApplySealedChangeSetInput["nextHead"] = { headId: `head-${branchId}-${suffix}`, specRevisionId, codeRevisionId: initial.codeRevisionId, designSystemRevisionId: initial.designSystemRevisionId, requirementSetRevisionId: initial.requirementSetRevisionId };
  return {
    branchId, draftId, candidateId, blob,
    input: { access: access(), idempotencyKey: `idem-${suffix}`, requestHash: HASH_A, draftChangeSetId: draftId, candidateRevisionId: candidateId, nextHead, outboxEventId } satisfies ApplySealedChangeSetInput,
  };
}

type CodeBlobVariant = "valid" | "missing" | "extra" | "wrong_scope" | "wrong_media" | "wrong_size" | "cross_project" | "asset_missing" | "asset_wrong_scope" | "asset_wrong_media" | "asset_wrong_size";

async function preparedCodeDraft(database: TestDatabase, suffix: string, variant: CodeBlobVariant) {
  const branchId = `branch-code-${suffix}`;
  const draftId = `draft-code-${suffix}`;
  const candidateId = `candidate-code-${suffix}`;
  const codeRevisionId = `code-revision-${suffix}`;
  const initial = head(branchId);
  await seedHead(database, initial);
  await seedGatePolicy(database);
  const outboxEventId = `outbox-code-${suffix}`;
  const files = [
    { path: "package.json", bytes: new TextEncoder().encode("{}"), mediaType: "application/json" },
    { path: "pnpm-lock.yaml", bytes: new TextEncoder().encode("lockfileVersion: '9.0'\n"), mediaType: "text/yaml" },
    { path: "src/main.ts", bytes: new TextEncoder().encode("export {}\n"), mediaType: "text/typescript" },
    { path: "standalone-logo.svg", bytes: new TextEncoder().encode("<svg/>"), mediaType: "image/svg+xml" },
  ].map((file) => ({ ...file, hash: `sha256:${createHash("sha256").update(file.bytes).digest("hex")}` }));
  const scope = { class: "source" as const, ownerKind: "code_project_revision" as const, ownerRevisionId: codeRevisionId };
  for (const [index, file] of files.entries()) {
    const projectId = variant === "cross_project" && index === 0 ? "project-b" : "project-a";
    await new PostgresA26BlobStore(database.client).put({
      access: { actorId: "actor-a", projectId, capabilities: ["write"] }, expectedHash: file.hash, class: "source", scope,
      mediaType: file.mediaType, retention: { kind: "staged", gcEligibleAfter: FUTURE }, bytes: file.bytes,
    });
  }
  let sourceBlobs: ChangeSetDelta["sourceBlobs"] = files.map((file) => ({ hash: file.hash, scope, mediaType: file.mediaType, sizeBytes: file.bytes.byteLength }));
  if (variant === "missing") sourceBlobs = sourceBlobs.slice(1);
  if (variant === "wrong_scope") sourceBlobs[0] = { ...sourceBlobs[0]!, scope: sourceScope(candidateId) };
  if (variant === "wrong_media") sourceBlobs[0] = { ...sourceBlobs[0]!, mediaType: "application/octet-stream" };
  if (variant === "wrong_size") sourceBlobs[0] = { ...sourceBlobs[0]!, sizeBytes: sourceBlobs[0]!.sizeBytes + 1 };
  if (variant === "asset_missing") sourceBlobs = sourceBlobs.slice(0, 3);
  if (variant === "asset_wrong_scope") sourceBlobs[3] = { ...sourceBlobs[3]!, scope: sourceScope(candidateId) };
  if (variant === "asset_wrong_media") sourceBlobs[3] = { ...sourceBlobs[3]!, mediaType: "application/octet-stream" };
  if (variant === "asset_wrong_size") sourceBlobs[3] = { ...sourceBlobs[3]!, sizeBytes: sourceBlobs[3]!.sizeBytes + 1 };
  if (variant === "extra") {
    const bytes = new TextEncoder().encode("extra");
    const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    await new PostgresA26BlobStore(database.client).put({ access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] }, expectedHash: hash, class: "source", scope, mediaType: "text/plain", retention: { kind: "staged", gcEligibleAfter: FUTURE }, bytes });
    sourceBlobs.push({ hash, scope, mediaType: "text/plain", sizeBytes: bytes.byteLength });
  }
  const revision = {
    revisionId: codeRevisionId, artifactId: `code-artifact-${suffix}`, projectId: "project-a", revisionNumber: 1,
    tree: files.slice(0, 3).map((file) => ({ path: file.path, mode: "text" as const, blobHash: file.hash, mediaType: file.mediaType, sizeBytes: file.bytes.byteLength })),
    treeHash: HASH_A, manifestHash: HASH_B,
    manifest: { schemaVersion: 1 as const, framework: "react" as const, buildTool: "vite" as const, language: "typescript" as const, packageManager: "pnpm" as const, packageManagerVersion: "10.33.0", runtime: "node" as const, runtimeVersion: "24", executorImageDigest: HASH_A, dependencyManifestPath: "package.json", lockfilePath: "pnpm-lock.yaml", entrypoints: [{ name: "app", path: "src/main.ts", kind: "application" as const }], environment: [], runtimeCapability: "client-react-vite-typescript" as const },
    assetBlobHashes: [files[3]!.hash], provenance: { source: "agent" as const, inputRevisionIds: [], toolDigests: { generator: HASH_A } }, createdBy: "actor-a", createdAt: CLOCK,
  };
  const actualWrites: ChangeSetDelta["actualWrites"] = [
    { kind: "artifact", targetId: codeRevisionId },
    ...sourceBlobs.map((source) => ({ kind: "blob" as const, targetId: source.hash })),
    { kind: "outbox", targetId: outboxEventId },
  ];
  const value: ChangeSetDelta = {
    schemaVersion: 1, readSet: baseReadSet(initial), writeSet: [{ kind: "code_project", artifactId: revision.artifactId, revisionId: codeRevisionId }], selectedEntities: [{ entityType: "code_project", entityId: revision.artifactId }], requirementRefs: [],
    artifactRevisions: [{ kind: "code_project", revision }], sourceBlobs, fileOperations: revision.tree.map((entry) => ({ path: entry.path, operation: "create", resultHash: entry.blobHash })),
    declaredWrites: actualWrites.filter((effect) => effect.kind !== "outbox"), actualWrites, allowedSideEffects: [{ kind: "outbox", targetId: outboxEventId }],
    evidenceGates: [{ domain: "visual", hard: true, status: "passed", receiptId: `evidence-${candidateId}` }],
    approvalRefs: [{ approvalId: `approval-${candidateId}`, requiredRole: "reviewer", scope: "candidate", conditionsHash: HASH_A }], evidenceReceiptRefs: [{ receiptId: `evidence-${candidateId}`, domain: "visual", hard: true }],
    risk: "low", knownLimitations: [], explanation: "code blob coverage candidate", recoveryPath: "restore previous code pin",
  };
  const store = new PostgresA26DraftChangeSetStore(database.client, { now: () => CLOCK });
  await store.create({ access: access(), draftChangeSetId: draftId, branchId, intentRevisionId: `intent-code-${suffix}` });
  await store.appendRevision({ access: access(), draftChangeSetId: draftId, candidateRevisionId: candidateId, delta: value, policyHash: HASH_A, evidenceDigest: HASH_B });
  await store.sealRevision({ access: access(), draftChangeSetId: draftId, candidateRevisionId: candidateId });
  const sealed = await database.pool.query("SELECT sealed_digest, policy_hash, evidence_digest FROM draft_candidate_revision WHERE candidate_revision_id = $1", [candidateId]);
  const authority = sealed.rows[0]!;
  const evidenceBytes = new TextEncoder().encode(`evidence-code-${suffix}`);
  const evidenceHash = `sha256:${createHash("sha256").update(evidenceBytes).digest("hex")}`;
  const evidenceScope = { class: "evidence" as const, subjectRevisionId: candidateId, policyDigest: HASH_A, evidenceKind: "visual" as const };
  await new PostgresA26BlobStore(database.client).put({ access: { actorId: "evaluator-a", projectId: "project-a", capabilities: ["write"] }, expectedHash: evidenceHash, class: "evidence", scope: evidenceScope, mediaType: "application/json", retention: { kind: "audit", retainUntil: FUTURE, legalHold: false }, bytes: evidenceBytes });
  await database.pool.query(`INSERT INTO a26_change_set_approval (project_id, approval_id, candidate_revision_id, sealed_digest, policy_hash, reviewer_actor_id, reviewer_role, approval_scope, conditions_hash, status, expires_at, created_at) VALUES ('project-a',$1,$2,$3,$4,'reviewer-a','reviewer','candidate',$7,'approved',$5,$6)`, [`approval-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, FUTURE, CLOCK, HASH_A]);
  await database.pool.query(`INSERT INTO a26_evidence_receipt (project_id, receipt_id, candidate_revision_id, sealed_digest, policy_hash, evidence_digest, domain, status, evidence_blob_hash, evidence_blob_scope, issued_by, issued_at, expires_at) VALUES ('project-a',$1,$2,$3,$4,$5,'visual','passed',$6,$7,'evaluator-a',$8,$9)`, [`evidence-${candidateId}`, candidateId, authority.sealed_digest, authority.policy_hash, authority.evidence_digest, evidenceHash, evidenceScope, CLOCK, FUTURE]);
  const nextHead: ApplySealedChangeSetInput["nextHead"] = { headId: `head-code-${suffix}-1`, specRevisionId: initial.specRevisionId, codeRevisionId, designSystemRevisionId: initial.designSystemRevisionId, requirementSetRevisionId: initial.requirementSetRevisionId };
  return { branchId, draftId, candidateId, input: { access: access(), idempotencyKey: `idem-code-${suffix}`, requestHash: HASH_A, draftChangeSetId: draftId, candidateRevisionId: candidateId, nextHead, outboxEventId } satisfies ApplySealedChangeSetInput };
}

async function counts(database: TestDatabase, draftId: string, branchId: string) {
  const result = await database.pool.query(
    `SELECT
       (SELECT COUNT(*)::int FROM solution_branch_head WHERE project_id = 'project-a' AND branch_id = $1) AS heads,
       (SELECT COUNT(*)::int FROM a26_artifact_revision WHERE project_id = 'project-a' AND payload->>'type' = 'spec') AS artifacts,
       (SELECT COUNT(*)::int FROM a26_placement_transaction WHERE project_id = 'project-a') AS placements,
       (SELECT COUNT(*)::int FROM a26_change_set_approval_ref WHERE draft_change_set_id = $2) AS approvals,
       (SELECT COUNT(*)::int FROM a26_change_set_evidence_ref WHERE draft_change_set_id = $2) AS evidence,
       (SELECT COUNT(*)::int FROM change_set_apply_idempotency WHERE project_id = 'project-a') AS idempotency,
       (SELECT COUNT(*)::int FROM outbox_event WHERE project_id = 'project-a') AS outbox,
       (SELECT status FROM draft_change_set WHERE draft_change_set_id = $2) AS status,
       (SELECT retention->>'kind' FROM content_blob_descriptor WHERE project_id = 'project-a' AND scope->>'ownerRevisionId' =
         (SELECT latest_revision_id FROM draft_change_set WHERE draft_change_set_id = $2)) AS retention`,
    [branchId, draftId],
  );
  return result.rows[0]!;
}

export function registerA26PersistenceContracts(harness: PostgresContractHarness): void {
  test("[A2601] BlobStore enforces Project scope and exact read metadata", async () => {
    await harness.withDatabase(async (database) => {
      const blob = await stagedBlob(database, "candidate-blob");
      const store = new PostgresA26BlobStore(database.client);
      const exact = await store.read({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["read"] },
        hash: blob.hash,
        expectedClass: "source",
        expectedScope: sourceScope("candidate-blob"),
        expectedMediaType: "text/plain",
        maxSizeBytes: blob.bytes.byteLength,
        readAt: CLOCK,
      });
      assert.deepEqual(Array.from(exact!.bytes), Array.from(blob.bytes));
      assert.equal(exact!.verifiedHash, blob.hash);
      assert.equal(await store.read({
        access: { actorId: "actor-a", projectId: "project-b", capabilities: ["read"] },
        hash: blob.hash,
        expectedClass: "source",
        expectedScope: sourceScope("candidate-blob"),
        maxSizeBytes: 100,
        readAt: CLOCK,
      }), undefined);
      await assert.rejects(
        store.read({
          access: { actorId: "actor-a", projectId: "project-a", capabilities: ["read"] },
          hash: blob.hash,
          expectedClass: "source",
          expectedScope: sourceScope("candidate-blob"),
          expectedMediaType: "application/json",
          maxSizeBytes: 100,
          readAt: CLOCK,
        }),
        (error) => error instanceof BlobStoreValidationError && error.code === "invariant_violation",
      );
    });
  });

  test("[A2602] retention cannot downgrade and referenced or held blobs survive GC", async () => {
    await harness.withDatabase(async (database) => {
      const blob = await stagedBlob(database, "candidate-retention");
      const store = new PostgresA26BlobStore(database.client);
      const retryPool = database.createPool(2);
      try {
        const replay = await new PostgresA26BlobStore(createPgSqlClient(retryPool)).put({
          access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
          expectedHash: blob.hash,
          class: "source",
          scope: sourceScope("candidate-retention"),
          mediaType: "text/plain",
          retention: { kind: "staged", gcEligibleAfter: FUTURE },
          bytes: blob.bytes,
        });
        assert.equal(replay.hash, blob.hash);
        await assert.rejects(new PostgresA26BlobStore(createPgSqlClient(retryPool)).put({
          access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
          expectedHash: blob.hash,
          class: "source",
          scope: sourceScope("candidate-retention"),
          mediaType: "application/json",
          retention: { kind: "staged", gcEligibleAfter: FUTURE },
          bytes: blob.bytes,
        }));
      } finally {
        await retryPool.end();
      }
      const base: Omit<BlobRetentionUpdateRequest, "retention"> = {
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["retain"] },
        hash: blob.hash,
        expectedClass: "source" as const,
        expectedScope: sourceScope("candidate-retention"),
      };
      await store.updateRetention({ ...base, retention: { kind: "referenced" } });
      await assert.rejects(
        store.updateRetention({ ...base, retention: { kind: "staged", gcEligibleAfter: FUTURE } }),
        (error) => error instanceof BlobStoreValidationError && error.code === "invariant_violation",
      );
      assert.equal(await store.deleteIfUnreferenced({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["gc"] },
        hash: blob.hash,
        expectedClass: "source",
        expectedScope: sourceScope("candidate-retention"),
        observedAt: "2031-07-18T00:00:00.000Z",
      }), false);

      const expiringBytes = new TextEncoder().encode("expiring-audit");
      const expiringHash = `sha256:${createHash("sha256").update(expiringBytes).digest("hex")}`;
      const expiringScope = { class: "evidence" as const, subjectRevisionId: "candidate-expiring", policyDigest: HASH_A, evidenceKind: "test" as const };
      await store.put({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
        expectedHash: expiringHash,
        class: "evidence",
        scope: expiringScope,
        mediaType: "application/octet-stream",
        retention: { kind: "audit", retainUntil: CLOCK, legalHold: false },
        bytes: expiringBytes,
      });
      assert.equal(await store.deleteIfUnreferenced({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["gc"] },
        hash: expiringHash,
        expectedClass: "evidence",
        expectedScope: expiringScope,
        observedAt: "2031-07-18T00:00:00.000Z",
      }), true);

      const bytes = new TextEncoder().encode("audit");
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      await store.put({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
        expectedHash: hash,
        class: "evidence",
        scope: { class: "evidence", subjectRevisionId: "candidate-retention", policyDigest: HASH_A, evidenceKind: "visual" },
        mediaType: "application/octet-stream",
        retention: { kind: "audit", retainUntil: CLOCK, legalHold: true },
        bytes,
      });
      assert.equal(await store.deleteIfUnreferenced({
        access: { actorId: "actor-a", projectId: "project-a", capabilities: ["gc"] },
        hash,
        expectedClass: "evidence",
        expectedScope: { class: "evidence", subjectRevisionId: "candidate-retention", policyDigest: HASH_A, evidenceKind: "visual" },
        observedAt: "2031-07-18T00:00:00.000Z",
      }), false);
    });
  });

  test("[A2603] Draft lifecycle derives durable ownership, lineage, timestamps, and seal", async () => {
    await harness.withDatabase(async (database) => {
      const prepared = await preparedDraft(database, "lifecycle");
      const store = new PostgresA26DraftChangeSetStore(database.client, { now: () => CLOCK });
      const durable = await store.get(access(), prepared.draftId);
      assert.equal(durable?.createdBy, "actor-a");
      assert.equal(durable?.status, "ready_for_review");
      assert.equal(durable?.latestRevisionId, prepared.candidateId);
      assert.equal(durable?.nextRevisionNumber, 2);
      await assert.rejects(
        store.appendRevision({
          access: access("project-a", "actor-b"),
          draftChangeSetId: prepared.draftId,
          candidateRevisionId: "forged",
          delta: delta("forged", prepared.blob.hash, prepared.blob.bytes.byteLength, "spec-forged", head(prepared.branchId), "outbox-forged"),
          policyHash: HASH_A,
          evidenceDigest: HASH_B,
        }),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "not_owner",
      );
    });
  });

  test("[A2604] composite FKs reject cross-Project heads and cross-Draft revision pointers", async () => {
    await harness.withDatabase(async (database) => {
      const first = await preparedDraft(database, "fk-a");
      const second = await preparedDraft(database, "fk-b");
      await assert.rejects(
        database.pool.query(
          "UPDATE draft_change_set SET latest_revision_id = $2 WHERE draft_change_set_id = $1",
          [first.draftId, second.candidateId],
        ),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      await assert.rejects(
        database.pool.query(
          `INSERT INTO solution_branch_head
           (head_id, project_id, branch_id, sequence, parent_head_id, spec_revision_id, code_revision_id,
            design_system_revision_id, requirement_set_revision_id, advanced_by, advanced_at)
           VALUES ('cross-project-head','project-b',$1,2,$2,'s','c','d','r','actor-a',$3)`,
          [first.branchId, `head-${first.branchId}-0`, CLOCK],
        ),
        (error: unknown) => (error as { code?: string }).code === "23514",
      );
    });
  });

  test("[A2605] cross-pool same-key Apply replays and changed request conflicts", async () => {
    await harness.withDatabase(async (database) => {
      const prepared = await preparedDraft(database, "replay");
      const poolA = database.createPool(2);
      const poolB = database.createPool(2);
      try {
        const applyA = new PostgresA26ChangeSetApply(createPgSqlClient(poolA), { now: () => "2026-07-18T00:00:02.000Z" });
        const applyB = new PostgresA26ChangeSetApply(createPgSqlClient(poolB), { now: () => "2026-07-18T00:00:02.000Z" });
        const [first, second] = await Promise.all([applyA.apply(prepared.input), applyB.apply(prepared.input)]);
        assert.deepEqual(first, second);
        assert.equal(first.status, "applied");
        await assert.rejects(
          applyB.apply({ ...prepared.input, requestHash: HASH_B }),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        const durable = await counts(database, prepared.draftId, prepared.branchId);
        assert.equal(durable.heads, 2);
        assert.equal(durable.artifacts, 1);
        assert.equal(durable.outbox, 1);
        assert.equal(durable.idempotency, 1);
        assert.equal(durable.status, "applied");
        assert.equal(durable.retention, "referenced");
      } finally {
        await poolA.end();
        await poolB.end();
      }
    });
  });

  test("[A2606] failure after every Keep boundary rolls back the complete unit of work", async () => {
    await harness.withDatabase(async (database) => {
      const boundaries: A26KeepBoundary[] = [
        "idempotency_locked",
        "draft_locked",
        "head_locked",
        "source_blobs_verified",
        "artifact_revisions_inserted",
        "references_inserted",
        "source_blobs_referenced",
        "head_inserted",
        "draft_applied",
        "outbox_appended",
        "idempotency_recorded",
      ];
      for (const [index, boundary] of boundaries.entries()) {
        const prepared = await preparedDraft(database, `rollback-${index}`);
        const apply = new PostgresA26ChangeSetApply(database.client, {
          now: () => "2026-07-18T00:00:02.000Z",
          afterBoundary(current) {
            if (current === boundary) throw new Error(`injected:${boundary}`);
          },
        });
        await assert.rejects(apply.apply(prepared.input), new RegExp(`injected:${boundary}`));
        const durable = await counts(database, prepared.draftId, prepared.branchId);
        assert.equal(durable.heads, 1, boundary);
        assert.equal(durable.placements, 0, boundary);
        assert.equal(durable.approvals, 0, boundary);
        assert.equal(durable.evidence, 0, boundary);
        assert.equal(durable.idempotency, 0, boundary);
        assert.equal(durable.outbox, 0, boundary);
        assert.equal(durable.status, "ready_for_review", boundary);
        assert.equal(durable.retention, "staged", boundary);
      }
      const artifacts = await database.pool.query("SELECT COUNT(*)::int AS count FROM a26_artifact_revision WHERE payload->>'type' = 'spec'");
      assert.equal(artifacts.rows[0]?.count, 0);
    });
  });

  test("[A2607] branch heads reject wrong parents, regression shape, and duplicate sequences", async () => {
    await harness.withDatabase(async (database) => {
      const initial = head("branch-head-constraints");
      await seedHead(database, initial);
      const insert = `INSERT INTO solution_branch_head
        (head_id, project_id, branch_id, sequence, parent_head_id, spec_revision_id, code_revision_id,
         design_system_revision_id, requirement_set_revision_id, advanced_by, advanced_at)
        VALUES ($1,'project-a','branch-head-constraints',$2,$3,'s','c','d','r','actor-a',$4)`;
      await assert.rejects(
        database.pool.query(insert, ["wrong-parent", 2, "missing-head", CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23514",
      );
      await assert.rejects(
        database.pool.query(insert, ["regressed-shape", 1, initial.headId, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23514",
      );
      await assert.rejects(
        database.pool.query(insert, ["duplicate-sequence", 1, null, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23505",
      );
      await assert.rejects(
        database.pool.query(insert, ["skipped-parent", 3, initial.headId, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23514",
      );
    });
  });

  test("[A2608] invalid approval or evidence authority rejects with zero Keep delta", async () => {
    await harness.withDatabase(async (database) => {
      const mutations: Array<[string, (candidateId: string) => Promise<unknown>]> = [
        ["missing-approval", (candidateId) => database.pool.query("DELETE FROM a26_change_set_approval WHERE approval_id = $1", [`approval-${candidateId}`])],
        ["cross-project-approval", (candidateId) => database.pool.query("UPDATE a26_change_set_approval SET project_id = 'project-b' WHERE approval_id = $1", [`approval-${candidateId}`])],
        ["wrong-approval-digest", (candidateId) => database.pool.query("UPDATE a26_change_set_approval SET sealed_digest = $2 WHERE approval_id = $1", [`approval-${candidateId}`, HASH_B])],
        ["failed-gate", (candidateId) => database.pool.query("UPDATE a26_evidence_receipt SET status = 'failed' WHERE receipt_id = $1", [`evidence-${candidateId}`])],
        ["wrong-evidence-digest", (candidateId) => database.pool.query("UPDATE a26_evidence_receipt SET evidence_digest = $2 WHERE receipt_id = $1", [`evidence-${candidateId}`, HASH_A])],
        ["expired-evidence", (candidateId) => database.pool.query("UPDATE a26_evidence_receipt SET expires_at = $2 WHERE receipt_id = $1", [`evidence-${candidateId}`, CLOCK])],
      ];
      for (const [suffix, mutate] of mutations) {
        const prepared = await preparedDraft(database, `authority-${suffix}`);
        await mutate(prepared.candidateId);
        await assert.rejects(
          new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        const durable = await counts(database, prepared.draftId, prepared.branchId);
        assert.equal(durable.heads, 1, suffix);
        assert.equal(durable.artifacts, 0, suffix);
        assert.equal(durable.placements, 0, suffix);
        assert.equal(durable.idempotency, 0, suffix);
        assert.equal(durable.outbox, 0, suffix);
        assert.equal(durable.status, "ready_for_review", suffix);
        assert.equal(durable.retention, "staged", suffix);
      }
    });
  });

  test("[A2609] artifact parents and final head pins are same-Project and exact-kind", async () => {
    await harness.withDatabase(async (database) => {
      const initial = head("branch-artifact-fk");
      await seedHead(database, initial);
      const artifactInsert = `INSERT INTO a26_artifact_revision
        (project_id, revision_id, artifact_id, kind, parent_revision_id, content_hash, payload, created_by, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,'{}','actor-a',$7)`;
      await assert.rejects(
        database.pool.query(artifactInsert, ["project-a", "missing-parent-child", "artifact-missing", "prototype", "absent", HASH_A, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      await assert.rejects(
        database.pool.query(artifactInsert, ["project-a", "cross-kind-child", durableArtifactId("prototype", initial.specRevisionId), "design_system", initial.specRevisionId, HASH_A, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      await database.pool.query(artifactInsert, ["project-b", "foreign-parent", "artifact-foreign", "prototype", null, HASH_A, CLOCK]);
      await assert.rejects(
        database.pool.query(artifactInsert, ["project-a", "cross-project-child", "artifact-foreign", "prototype", "foreign-parent", HASH_A, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      await assert.rejects(
        database.pool.query(artifactInsert, ["project-a", "cross-artifact-child", "different-artifact", "prototype", initial.specRevisionId, HASH_A, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      const headInsert = `INSERT INTO solution_branch_head
        (head_id, project_id, branch_id, sequence, parent_head_id, spec_revision_id, code_revision_id,
         design_system_revision_id, requirement_set_revision_id, advanced_by, advanced_at)
        VALUES ($1,'project-a',$2,2,$3,$4,$5,$6,$7,'actor-a',$8)`;
      await assert.rejects(
        database.pool.query(headInsert, ["head-wrong-kind", initial.branchId, initial.headId, initial.codeRevisionId, initial.codeRevisionId, initial.designSystemRevisionId, initial.requirementSetRevisionId, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
      await assert.rejects(
        database.pool.query(headInsert, ["head-missing-pin", initial.branchId, initial.headId, "missing-spec", initial.codeRevisionId, initial.designSystemRevisionId, initial.requirementSetRevisionId, CLOCK]),
        (error: unknown) => (error as { code?: string }).code === "23503",
      );
    });
  });

  test("[A2610] two cross-pool Drafts from one base yield one Apply and one durable conflict", async () => {
    await harness.withDatabase(async (database) => {
      const branchId = "branch-concurrent-successor";
      const initial = head(branchId);
      await seedHead(database, initial);
      const first = await preparedDraftOnExistingBranch(database, "successor-a", branchId, initial);
      const second = await preparedDraftOnExistingBranch(database, "successor-b", branchId, initial);
      const poolA = database.createPool(2);
      const poolB = database.createPool(2);
      try {
        const results = await Promise.all([
          new PostgresA26ChangeSetApply(createPgSqlClient(poolA), { now: () => "2026-07-18T00:00:02.000Z" }).apply(first.input),
          new PostgresA26ChangeSetApply(createPgSqlClient(poolB), { now: () => "2026-07-18T00:00:02.000Z" }).apply(second.input),
        ]);
        assert.deepEqual(results.map((result) => result.status).sort(), ["applied", "conflict"]);
        const heads = await database.pool.query("SELECT COUNT(*)::int AS count FROM solution_branch_head WHERE project_id = 'project-a' AND branch_id = $1", [branchId]);
        const idempotency = await database.pool.query("SELECT result->>'status' AS status FROM change_set_apply_idempotency WHERE project_id = 'project-a' ORDER BY idempotency_key");
        const outbox = await database.pool.query("SELECT COUNT(*)::int AS count FROM outbox_event WHERE project_id = 'project-a'");
        assert.equal(heads.rows[0]?.count, 2);
        assert.deepEqual(idempotency.rows.map((row) => row.status).sort(), ["applied", "conflict"]);
        assert.equal(outbox.rows[0]?.count, 1);
      } finally {
        await poolA.end();
        await poolB.end();
      }
    });
  });

  test("[A2611] CodeProject Keep requires exact staged tree blob coverage and metadata", async () => {
    await harness.withDatabase(async (database) => {
      const valid = await preparedCodeDraft(database, "valid", "valid");
      const applied = await new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(valid.input);
      assert.equal(applied.status, "applied");
      for (const variant of ["missing", "extra", "wrong_scope", "wrong_media", "wrong_size", "cross_project", "asset_missing", "asset_wrong_scope", "asset_wrong_media", "asset_wrong_size"] as const) {
        const prepared = await preparedCodeDraft(database, variant, variant);
        await assert.rejects(
          new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        const durable = await counts(database, prepared.draftId, prepared.branchId);
        assert.equal(durable.heads, 1, variant);
        assert.equal(durable.idempotency, 1, variant);
        assert.equal(durable.outbox, 1, variant);
        assert.equal(durable.status, "ready_for_review", variant);
      }
    });
  });

  test("[A2612] Draft reads and Apply preserve trusted Project and blob capabilities", async () => {
    await harness.withDatabase(async (database) => {
      const prepared = await preparedDraft(database, "trusted-access");
      const store = new PostgresA26DraftChangeSetStore(database.client);
      assert.equal(await store.get(access("project-b"), prepared.draftId), undefined);
      await assert.rejects(
        store.get(access("project-a", "actor-b"), prepared.draftId),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "not_owner",
      );
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client).apply({ ...prepared.input, access: { ...prepared.input.access, capabilities: ["read"] } }),
        /requires retain/,
      );
      const durable = await counts(database, prepared.draftId, prepared.branchId);
      assert.equal(durable.heads, 1);
      assert.equal(durable.idempotency, 0);
      assert.equal(durable.outbox, 0);
      assert.equal(durable.status, "ready_for_review");
      assert.equal(durable.retention, "staged");
    });
  });

  test("[A2613] server-derived effect sets reject caller tampering with zero Keep delta", async () => {
    await harness.withDatabase(async (database) => {
      const variants: [string, (value: ChangeSetDelta) => ChangeSetDelta][] = [
        ["empty-read", (value) => ({ ...value, readSet: [] })],
        ["wrong-artifact-identity", (value) => ({ ...value, readSet: value.readSet.map((reference, index) => index === 0 ? { ...reference, artifactId: "forged-artifact" } : reference) })],
        ["extra-read", (value) => ({ ...value, readSet: [...value.readSet, { kind: "prototype", artifactId: "extra", revisionId: "extra" }] })],
        ["empty-write", (value) => ({ ...value, writeSet: [] })],
        ["extra-file-op", (value) => ({ ...value, fileOperations: [{ path: "forged.ts", operation: "create", resultHash: HASH_B }] })],
        ["empty-actual", (value) => ({ ...value, actualWrites: [] })],
        ["empty-entities", (value) => ({ ...value, selectedEntities: [] })],
      ];
      for (const [suffix, transform] of variants) {
        const prepared = await preparedDraft(database, `effects-${suffix}`, transform);
        const before = await counts(database, prepared.draftId, prepared.branchId);
        await assert.rejects(
          new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        assert.deepEqual(await counts(database, prepared.draftId, prepared.branchId), before, suffix);
      }
    });
  });

  test("[A2614] durable gate policy binds exact hard domains and receipt semantics", async () => {
    await harness.withDatabase(async (database) => {
      const variants: [string, (value: ChangeSetDelta) => ChangeSetDelta][] = [
        ["empty-gates", (value) => ({ ...value, evidenceGates: [], evidenceReceiptRefs: [] })],
        ["hard-soft", (value) => ({ ...value, evidenceReceiptRefs: value.evidenceReceiptRefs.map((ref) => ({ ...ref, hard: false })) })],
        ["cross-domain", (value) => ({ ...value, evidenceReceiptRefs: value.evidenceReceiptRefs.map((ref) => ({ ...ref, domain: "security" })) })],
      ];
      for (const [suffix, transform] of variants) {
        const prepared = await preparedDraft(database, `gates-${suffix}`, transform);
        const before = await counts(database, prepared.draftId, prepared.branchId);
        await assert.rejects(
          new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        assert.deepEqual(await counts(database, prepared.draftId, prepared.branchId), before, suffix);
      }
      const extraHard = await preparedDraft(database, "gates-extra-hard", (value) => ({
        ...value,
        evidenceGates: [...value.evidenceGates, { domain: "security", hard: true, status: "passed", receiptId: "evidence-extra-security" }],
        evidenceReceiptRefs: [...value.evidenceReceiptRefs, { receiptId: "evidence-extra-security", domain: "security", hard: true }],
      }));
      const extraBefore = await counts(database, extraHard.draftId, extraHard.branchId);
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(extraHard.input),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
      );
      assert.deepEqual(await counts(database, extraHard.draftId, extraHard.branchId), extraBefore);
      const missingRequired = await preparedDraft(database, "gates-missing-required");
      await database.pool.query(
        `UPDATE a26_evidence_gate_policy SET required_hard_domains = '["visual","security"]'::jsonb
         WHERE project_id = 'project-a' AND policy_hash = $1`,
        [HASH_A],
      );
      const missingBefore = await counts(database, missingRequired.draftId, missingRequired.branchId);
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(missingRequired.input),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
      );
      assert.deepEqual(await counts(database, missingRequired.draftId, missingRequired.branchId), missingBefore);
      const softStatus = await preparedDraft(database, "gates-soft-status", (value) => ({
        ...value,
        evidenceGates: value.evidenceGates.map((gate) => ({ ...gate, hard: false })),
        evidenceReceiptRefs: value.evidenceReceiptRefs.map((ref) => ({ ...ref, hard: false })),
      }));
      await database.pool.query("UPDATE a26_evidence_receipt SET status = 'failed' WHERE receipt_id = $1", [`evidence-${softStatus.candidateId}`]);
      await database.pool.query(
        `UPDATE a26_evidence_gate_policy SET required_hard_domains = '[]'::jsonb
         WHERE project_id = 'project-a' AND policy_hash = $1`,
        [HASH_A],
      );
      const softVariants: [string, (value: ChangeSetDelta) => ChangeSetDelta][] = [
        ["soft-cross-domain", (value) => ({ ...value, evidenceGates: value.evidenceGates.map((gate) => ({ ...gate, hard: false })), evidenceReceiptRefs: value.evidenceReceiptRefs.map((ref) => ({ ...ref, domain: "security", hard: false })) })],
        ["soft-hard-mismatch", (value) => ({ ...value, evidenceGates: value.evidenceGates.map((gate) => ({ ...gate, hard: false })) })],
        ["not-run-receipt", (value) => ({ ...value, evidenceGates: value.evidenceGates.map((gate) => ({ ...gate, hard: false, status: "not_run" })), evidenceReceiptRefs: value.evidenceReceiptRefs.map((ref) => ({ ...ref, hard: false })) })],
        ["unused-ref", (value) => ({ ...value, evidenceGates: value.evidenceGates.map((gate) => ({ ...gate, hard: false })), evidenceReceiptRefs: [...value.evidenceReceiptRefs.map((ref) => ({ ...ref, hard: false })), { receiptId: "unused-receipt", domain: "security", hard: false }] })],
      ];
      for (const [suffix, transform] of softVariants) {
        const prepared = await preparedDraft(database, `gates-${suffix}`, transform);
        const before = await counts(database, prepared.draftId, prepared.branchId);
        await assert.rejects(
          new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input),
          (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
        );
        assert.deepEqual(await counts(database, prepared.draftId, prepared.branchId), before, suffix);
      }
      const softStatusBefore = await counts(database, softStatus.draftId, softStatus.branchId);
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(softStatus.input),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
      );
      assert.deepEqual(await counts(database, softStatus.draftId, softStatus.branchId), softStatusBefore);
      await database.pool.query(
        `UPDATE a26_evidence_gate_policy SET required_hard_domains = '["visual","security"]'::jsonb
         WHERE project_id = 'project-a' AND policy_hash = $1`,
        [HASH_A],
      );
      const reused = await preparedDraft(database, "gates-reused", (value) => ({
        ...value,
        evidenceGates: [...value.evidenceGates, { domain: "security", hard: true, status: "passed", receiptId: value.evidenceGates[0]!.receiptId! }],
      }));
      const before = await counts(database, reused.draftId, reused.branchId);
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(reused.input),
        (error) => error instanceof A26ChangeSetStoreError && error.code === "conflict",
      );
      assert.deepEqual(await counts(database, reused.draftId, reused.branchId), before);
    });
  });

  test("[A2615] Apply derives immutable head provenance and rejects caller provenance fields", async () => {
    await harness.withDatabase(async (database) => {
      const prepared = await preparedDraft(database, "head-provenance");
      await assert.rejects(
        new PostgresA26ChangeSetApply(database.client).apply({ ...prepared.input, nextHead: { ...prepared.input.nextHead, advancedAt: FUTURE } }),
        /is not allowed/,
      );
      const result = await new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input);
      assert.equal(result.status, "applied");
      const durable = await database.pool.query(
        "SELECT project_id, branch_id, sequence, parent_head_id, advanced_by, advanced_at FROM solution_branch_head WHERE head_id = $1",
        [prepared.input.nextHead.headId],
      );
      assert.deepEqual({
        projectId: durable.rows[0]?.project_id,
        branchId: durable.rows[0]?.branch_id,
        sequence: Number(durable.rows[0]?.sequence),
        parentHeadId: durable.rows[0]?.parent_head_id,
        advancedBy: durable.rows[0]?.advanced_by,
        advancedAt: new Date(durable.rows[0]?.advanced_at).toISOString(),
      }, {
        projectId: "project-a",
        branchId: prepared.branchId,
        sequence: 2,
        parentHeadId: `head-${prepared.branchId}-0`,
        advancedBy: "actor-a",
        advancedAt: "2026-07-18T00:00:02.000Z",
      });
    });
  });

  test("[A2616] all four artifact kinds preserve canonical artifact identity through Keep", async () => {
    await harness.withDatabase(async (database) => {
      const suffix = "all-kinds";
      const codeRevisionId = `code-${suffix}`;
      const designRevisionId = `design-${suffix}`;
      const requirementRevisionId = `requirements-${suffix}`;
      const prepared = await preparedDraft(database, suffix, async (value) => {
        const prototype = value.artifactRevisions[0]!;
        const codeFiles = [
          { path: "package.json", bytes: new TextEncoder().encode("{}"), mediaType: "application/json" },
          { path: "pnpm-lock.yaml", bytes: new TextEncoder().encode("lockfileVersion: '9.0'\n"), mediaType: "text/yaml" },
          { path: "src/main.ts", bytes: new TextEncoder().encode("export {};\n"), mediaType: "text/typescript" },
        ].map((file) => ({ ...file, hash: `sha256:${createHash("sha256").update(file.bytes).digest("hex")}` }));
        const codeScope = { class: "source" as const, ownerKind: "code_project_revision" as const, ownerRevisionId: codeRevisionId };
        for (const file of codeFiles) {
          await new PostgresA26BlobStore(database.client).put({
            access: { actorId: "actor-a", projectId: "project-a", capabilities: ["write"] },
            expectedHash: file.hash,
            class: "source",
            scope: codeScope,
            mediaType: file.mediaType,
            retention: { kind: "staged", gcEligibleAfter: FUTURE },
            bytes: file.bytes,
          });
        }
        const codeRevision = {
          revisionId: codeRevisionId, artifactId: `code-artifact-${suffix}`, projectId: "project-a", revisionNumber: 1,
          tree: codeFiles.map((file) => ({ path: file.path, mode: "text" as const, blobHash: file.hash, mediaType: file.mediaType, sizeBytes: file.bytes.byteLength })), treeHash: HASH_A, manifestHash: HASH_B,
          manifest: { schemaVersion: 1 as const, framework: "react" as const, buildTool: "vite" as const, language: "typescript" as const, packageManager: "pnpm" as const, packageManagerVersion: "10.33.0", runtime: "node" as const, runtimeVersion: "24", executorImageDigest: HASH_A, dependencyManifestPath: "package.json", lockfilePath: "pnpm-lock.yaml", entrypoints: [{ name: "app", path: "src/main.ts", kind: "application" as const }], environment: [], runtimeCapability: "client-react-vite-typescript" as const },
          assetBlobHashes: [], provenance: { source: "agent" as const, inputRevisionIds: [], toolDigests: { generator: HASH_A } }, createdBy: "actor-a", createdAt: CLOCK,
        };
        const writes: ChangeSetDelta["artifactRevisions"] = [
          prototype,
          { kind: "code_project", revision: codeRevision },
          { kind: "design_system", revisionId: designRevisionId, artifactId: `design-artifact-${suffix}`, contentHash: HASH_A, tokens: { color: "blue" } },
          { kind: "requirement_set", revisionId: requirementRevisionId, artifactId: `requirements-artifact-${suffix}`, contentHash: HASH_A, requirements: [{ id: "REQ-1", text: "Keep identity" }] },
        ];
        const refs = writes.map((write) => write.kind === "code_project"
          ? { kind: write.kind, artifactId: write.revision.artifactId, revisionId: write.revision.revisionId }
          : { kind: write.kind, artifactId: write.artifactId, revisionId: write.revisionId });
        const nonArtifactEffects = value.actualWrites.filter((effect) => effect.kind !== "artifact");
        const actualWrites = [...refs.map((ref) => ({ kind: "artifact" as const, targetId: ref.revisionId })), ...nonArtifactEffects, ...codeFiles.map((file) => ({ kind: "blob" as const, targetId: file.hash }))];
        return {
          ...value,
          writeSet: refs,
          selectedEntities: refs.map((ref) => ({ entityType: ref.kind, entityId: ref.artifactId })),
          requirementRefs: [{ requirementId: "REQ-1", revisionId: requirementRevisionId }],
          artifactRevisions: writes,
          sourceBlobs: [...value.sourceBlobs, ...codeFiles.map((file) => ({ hash: file.hash, scope: codeScope, mediaType: file.mediaType, sizeBytes: file.bytes.byteLength }))],
          fileOperations: codeFiles.map((file) => ({ path: file.path, operation: "create" as const, resultHash: file.hash })),
          declaredWrites: actualWrites.filter((effect) => effect.kind !== "outbox"),
          actualWrites,
        };
      });
      prepared.input.nextHead = { ...prepared.input.nextHead, codeRevisionId, designSystemRevisionId: designRevisionId, requirementSetRevisionId: requirementRevisionId };
      const result = await new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input);
      assert.equal(result.status, "applied");
      const rows = await database.pool.query(
        "SELECT revision_id, artifact_id FROM a26_artifact_revision WHERE project_id = 'project-a' AND revision_id = ANY($1::text[]) ORDER BY revision_id",
        [[`spec-${suffix}`, codeRevisionId, designRevisionId, requirementRevisionId]],
      );
      assert.deepEqual(rows.rows.map((row) => [row.revision_id, row.artifact_id]), [
        [codeRevisionId, `code-artifact-${suffix}`],
        [designRevisionId, `design-artifact-${suffix}`],
        [requirementRevisionId, `requirements-artifact-${suffix}`],
        [`spec-${suffix}`, `artifact-spec-${suffix}`],
      ].sort((a, b) => a[0]!.localeCompare(b[0]!)));
    });
  });

  test("[A2617] Code file-operation derivation is isolated by Project", async () => {
    await harness.withDatabase(async (database) => {
      const prepared = await preparedCodeDraft(database, "tenant-tree", "valid");
      const currentCodeRevisionId = `code-${prepared.branchId}-0`;
      await database.pool.query(
        `INSERT INTO a26_artifact_revision
         (project_id, revision_id, artifact_id, kind, parent_revision_id, content_hash, payload, created_by, created_at)
         VALUES ('project-b',$1,$2,'code_project',NULL,$3,$4,'actor-b',$5)`,
        [currentCodeRevisionId, "project-b-code-artifact", HASH_A, { tree: [{ path: "foreign.ts", blobHash: HASH_B }] }, CLOCK],
      );
      const result = await new PostgresA26ChangeSetApply(database.client, { now: () => "2026-07-18T00:00:02.000Z" }).apply(prepared.input);
      assert.equal(result.status, "applied");
    });
  });
}
