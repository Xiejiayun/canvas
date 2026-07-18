import type {
  AppendCandidateRevisionInput,
  ApplySealedChangeSetInput,
  ApplySealedChangeSetResult,
  ArtifactSetReference,
  ArtifactRevisionWrite,
  CandidateRevision,
  ChangeSetApplyPort,
  ChangeSetDelta,
  CreateDraftChangeSetInput,
  DeterministicFileOperation,
  DraftChangeSet,
  DraftChangeSetStorePort,
  EvidenceDomain,
  SealCandidateRevisionInput,
  SolutionBranchHead,
  TrustedChangeSetAccessContext,
  WriteEffect,
} from "@societas/change-set-contracts";
import {
  computePayloadHash,
  computeSealedDigest,
  validateAppendCandidateRevisionInput,
  validateApplySealedChangeSetInput,
  validateChangeSetDelta,
  validateCreateDraftChangeSetInput,
  validateDraftReadAccess,
  validateSealCandidateRevisionInput,
} from "@societas/change-set-contracts";
import { assertSolutionBranchHeadSuccessor, validateSolutionBranchHead } from "@societas/solution-branch-contracts";
import { appendOutboxEvent } from "./outbox-operations.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor, type SqlRow } from "./sql-client.js";
import { PostgresA26BlobStore } from "./a26-blob-store.js";

export type A26ChangeSetStoreErrorCode =
  | "not_found"
  | "not_owner"
  | "invalid_state"
  | "conflict"
  | "corrupt_record";

export class A26ChangeSetStoreError extends Error {
  constructor(readonly code: A26ChangeSetStoreErrorCode, message: string) {
    super(message);
    this.name = "A26ChangeSetStoreError";
  }
}

export type A26KeepBoundary =
  | "idempotency_locked"
  | "draft_locked"
  | "head_locked"
  | "source_blobs_verified"
  | "artifact_revisions_inserted"
  | "references_inserted"
  | "source_blobs_referenced"
  | "head_inserted"
  | "draft_applied"
  | "outbox_appended"
  | "idempotency_recorded";

export interface PostgresA26ChangeSetOptions {
  now?: () => string;
  afterBoundary?: (boundary: A26KeepBoundary, tx: SqlExecutor) => void | Promise<void>;
}

const HEAD_COLUMNS =
  "head_id, project_id, branch_id, sequence, parent_head_id, spec_revision_id, " +
  "code_revision_id, design_system_revision_id, requirement_set_revision_id, advanced_by, advanced_at";

const DRAFT_COLUMNS =
  "draft_change_set_id, project_id, branch_id, base_head_id, intent_revision_id, status, " +
  "latest_revision_id, next_revision_number, created_by, created_at, updated_at";

const REVISION_COLUMNS =
  "candidate_revision_id, draft_change_set_id, revision_number, parent_revision_id, delta, " +
  "payload_hash, policy_hash, evidence_digest, sealed_digest, sealed_at, created_by, created_at";

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new A26ChangeSetStoreError("corrupt_record", `${field} is invalid`);
  return date.toISOString();
}

function safeInteger(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) throw new A26ChangeSetStoreError("corrupt_record", `${field} is invalid`);
  return parsed;
}

function rowToHead(row: SqlRow): SolutionBranchHead {
  const head: SolutionBranchHead = {
    headId: String(row.head_id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    sequence: safeInteger(row.sequence, "solution_branch_head.sequence"),
    ...(row.parent_head_id == null ? {} : { parentHeadId: String(row.parent_head_id) }),
    specRevisionId: String(row.spec_revision_id),
    codeRevisionId: String(row.code_revision_id),
    designSystemRevisionId: String(row.design_system_revision_id),
    requirementSetRevisionId: String(row.requirement_set_revision_id),
    advancedBy: String(row.advanced_by),
    advancedAt: iso(row.advanced_at, "solution_branch_head.advanced_at"),
  };
  validateSolutionBranchHead(head);
  return head;
}

function rowToRevision(row: SqlRow): CandidateRevision {
  const revision: CandidateRevision = {
    id: String(row.candidate_revision_id),
    draftChangeSetId: String(row.draft_change_set_id),
    revisionNumber: safeInteger(row.revision_number, "draft_candidate_revision.revision_number"),
    ...(row.parent_revision_id == null ? {} : { parentRevisionId: String(row.parent_revision_id) }),
    delta: row.delta as ChangeSetDelta,
    payloadHash: String(row.payload_hash),
    policyHash: String(row.policy_hash),
    evidenceDigest: String(row.evidence_digest),
    ...(row.sealed_digest == null ? {} : { sealedDigest: String(row.sealed_digest) }),
    ...(row.sealed_at == null ? {} : { sealedAt: iso(row.sealed_at, "draft_candidate_revision.sealed_at") }),
    createdBy: String(row.created_by),
    createdAt: iso(row.created_at, "draft_candidate_revision.created_at"),
  };
  validateChangeSetDelta(revision.delta);
  if (computePayloadHash(revision.delta) !== revision.payloadHash) {
    throw new A26ChangeSetStoreError("corrupt_record", "candidate payload hash diverges from its delta");
  }
  if (revision.sealedDigest !== undefined && computeSealedDigest(revision) !== revision.sealedDigest) {
    throw new A26ChangeSetStoreError("corrupt_record", "candidate sealed digest is invalid");
  }
  return revision;
}

async function loadHead(tx: SqlExecutor, projectId: string, branchId: string, headId?: string, lock = false): Promise<SolutionBranchHead | undefined> {
  const result = headId === undefined
    ? await tx.query(
      `SELECT ${HEAD_COLUMNS} FROM solution_branch_head
       WHERE project_id = $1 AND branch_id = $2
       ORDER BY sequence DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`,
      [projectId, branchId],
    )
    : await tx.query(
      `SELECT ${HEAD_COLUMNS} FROM solution_branch_head
       WHERE project_id = $1 AND branch_id = $2 AND head_id = $3${lock ? " FOR UPDATE" : ""}`,
      [projectId, branchId, headId],
    );
  return result.rows[0] === undefined ? undefined : rowToHead(result.rows[0]);
}

async function loadDraftRow(tx: SqlExecutor, projectId: string, draftId: string, lock = false): Promise<SqlRow | undefined> {
  const result = await tx.query(
    `SELECT ${DRAFT_COLUMNS} FROM draft_change_set
     WHERE project_id = $1 AND draft_change_set_id = $2${lock ? " FOR UPDATE" : ""}`,
    [projectId, draftId],
  );
  return result.rows[0];
}

async function rowToDraft(tx: SqlExecutor, row: SqlRow): Promise<DraftChangeSet> {
  const baseHead = await loadHead(tx, String(row.project_id), String(row.branch_id), String(row.base_head_id));
  if (baseHead === undefined) throw new A26ChangeSetStoreError("corrupt_record", "draft base head is missing");
  return {
    id: String(row.draft_change_set_id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    baseHead,
    intentRevisionId: String(row.intent_revision_id),
    status: String(row.status) as DraftChangeSet["status"],
    ...(row.latest_revision_id == null ? {} : { latestRevisionId: String(row.latest_revision_id) }),
    nextRevisionNumber: safeInteger(row.next_revision_number, "draft_change_set.next_revision_number"),
    createdBy: String(row.created_by),
    createdAt: iso(row.created_at, "draft_change_set.created_at"),
    updatedAt: iso(row.updated_at, "draft_change_set.updated_at"),
  };
}

async function loadRevision(tx: SqlExecutor, draftId: string, revisionId: string, lock = false): Promise<CandidateRevision | undefined> {
  const result = await tx.query(
    `SELECT ${REVISION_COLUMNS} FROM draft_candidate_revision
     WHERE draft_change_set_id = $1 AND candidate_revision_id = $2${lock ? " FOR UPDATE" : ""}`,
    [draftId, revisionId],
  );
  return result.rows[0] === undefined ? undefined : rowToRevision(result.rows[0]);
}

function blobAccess(access: TrustedChangeSetAccessContext) {
  return { actorId: access.actorId, projectId: access.projectId, capabilities: access.capabilities };
}

function codeProjectBlobRequirements(delta: ChangeSetDelta): Map<string, { mediaType: string; sizeBytes: number; revisionId: string }> {
  const required = new Map<string, { mediaType: string; sizeBytes: number; revisionId: string }>();
  const codeRevisionIds = new Set<string>();
  const provided = new Map<string, typeof delta.sourceBlobs[number]>();
  for (const source of delta.sourceBlobs) {
    if (source.scope.ownerKind !== "code_project_revision") continue;
    if (provided.has(source.hash)) throw new A26ChangeSetStoreError("conflict", "CodeProject source blob references must be unique by hash");
    provided.set(source.hash, source);
  }
  for (const write of delta.artifactRevisions) {
    if (write.kind !== "code_project") continue;
    codeRevisionIds.add(write.revision.revisionId);
    for (const entry of write.revision.tree) {
      const existing = required.get(entry.blobHash);
      if (existing !== undefined && (existing.mediaType !== entry.mediaType || existing.sizeBytes !== entry.sizeBytes || existing.revisionId !== write.revision.revisionId)) {
        throw new A26ChangeSetStoreError("conflict", "CodeProject tree reuses a blob hash with conflicting metadata or ownership");
      }
      required.set(entry.blobHash, { mediaType: entry.mediaType, sizeBytes: entry.sizeBytes, revisionId: write.revision.revisionId });
    }
    for (const assetHash of write.revision.assetBlobHashes) {
      const source = provided.get(assetHash);
      if (source === undefined || source.scope.ownerRevisionId !== write.revision.revisionId) {
        throw new A26ChangeSetStoreError("conflict", "standalone CodeProject assets require an exact staged source reference");
      }
      const existing = required.get(assetHash);
      if (existing !== undefined && (existing.mediaType !== source.mediaType || existing.sizeBytes !== source.sizeBytes || existing.revisionId !== write.revision.revisionId)) {
        throw new A26ChangeSetStoreError("conflict", "CodeProject asset blob metadata conflicts with tree or another revision");
      }
      required.set(assetHash, { mediaType: source.mediaType, sizeBytes: source.sizeBytes, revisionId: write.revision.revisionId });
    }
  }
  for (const source of delta.sourceBlobs) {
    if (source.scope.ownerKind !== "code_project_revision") continue;
    if (!codeRevisionIds.has(source.scope.ownerRevisionId)) throw new A26ChangeSetStoreError("conflict", "source blob references an unstaged CodeProject revision");
  }
  if (provided.size !== required.size) throw new A26ChangeSetStoreError("conflict", "CodeProject source blobs must exactly cover the canonical tree and standalone assets");
  for (const [hash, metadata] of required) {
    const source = provided.get(hash);
    if (source === undefined
      || source.scope.ownerRevisionId !== metadata.revisionId
      || source.mediaType !== metadata.mediaType
      || source.sizeBytes !== metadata.sizeBytes) {
      throw new A26ChangeSetStoreError("conflict", "CodeProject source blob scope/media/size must exactly match the canonical tree or standalone asset");
    }
  }
  return required;
}

function artifactReference(write: ArtifactRevisionWrite): ArtifactSetReference {
  if (write.kind === "prototype") return { kind: write.kind, artifactId: write.artifactId, revisionId: write.revisionId };
  if (write.kind === "code_project") return { kind: write.kind, artifactId: write.revision.artifactId, revisionId: write.revision.revisionId };
  return { kind: write.kind, artifactId: write.artifactId, revisionId: write.revisionId };
}

function stableIdentity(value: object): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
}

function assertExactSet<T extends object>(actual: readonly T[], expected: readonly T[], label: string): void {
  const actualSet = new Set(actual.map(stableIdentity));
  const expectedSet = new Set(expected.map(stableIdentity));
  if (actualSet.size !== actual.length || expectedSet.size !== expected.length || actualSet.size !== expectedSet.size || [...actualSet].some((item) => !expectedSet.has(item))) {
    throw new A26ChangeSetStoreError("conflict", `${label} does not match server-derived durable effects`);
  }
}

async function currentCodeTree(tx: SqlExecutor, projectId: string, revisionId: string): Promise<Map<string, string>> {
  const result = await tx.query(
    "SELECT payload FROM a26_artifact_revision WHERE project_id = $1 AND revision_id = $2 AND kind = 'code_project'",
    [projectId, revisionId],
  );
  if (result.rowCount !== 1) throw new A26ChangeSetStoreError("corrupt_record", "current CodeProject head pin is not exactly recoverable in its Project");
  const tree = (result.rows[0]!.payload as { tree?: { path: string; blobHash: string }[] }).tree ?? [];
  return new Map(tree.map((entry) => [entry.path, entry.blobHash]));
}

async function currentArtifactReferences(tx: SqlExecutor, current: SolutionBranchHead): Promise<ArtifactSetReference[]> {
  const pins = [
    ["prototype", current.specRevisionId],
    ["code_project", current.codeRevisionId],
    ["design_system", current.designSystemRevisionId],
    ["requirement_set", current.requirementSetRevisionId],
  ] as const;
  const references: ArtifactSetReference[] = [];
  for (const [kind, revisionId] of pins) {
    const result = await tx.query(
      "SELECT artifact_id FROM a26_artifact_revision WHERE project_id = $1 AND revision_id = $2 AND kind = $3",
      [current.projectId, revisionId, kind],
    );
    if (result.rowCount !== 1) throw new A26ChangeSetStoreError("corrupt_record", `current ${kind} head pin is not exactly recoverable in its Project`);
    references.push({ kind, artifactId: String(result.rows[0]!.artifact_id), revisionId });
  }
  return references;
}

async function deriveFileOperations(tx: SqlExecutor, current: SolutionBranchHead, writes: readonly ArtifactRevisionWrite[]): Promise<DeterministicFileOperation[]> {
  const code = writes.find((write) => write.kind === "code_project");
  if (code === undefined || code.kind !== "code_project") return [];
  const previous = await currentCodeTree(tx, current.projectId, current.codeRevisionId);
  const next = new Map(code.revision.tree.map((entry) => [entry.path, entry.blobHash]));
  const paths = [...new Set([...previous.keys(), ...next.keys()])].sort();
  return paths.flatMap<DeterministicFileOperation>((path) => {
    const before = previous.get(path);
    const after = next.get(path);
    if (before === after) return [];
    if (before === undefined) return [{ path, operation: "create" as const, resultHash: after! }];
    if (after === undefined) return [{ path, operation: "delete" as const, expectedHash: before }];
    return [{ path, operation: "update" as const, expectedHash: before, resultHash: after }];
  });
}

async function assertDerivedChangeSetEffects(tx: SqlExecutor, current: SolutionBranchHead, delta: ChangeSetDelta, outboxEventId: string): Promise<void> {
  const expectedReadSet = await currentArtifactReferences(tx, current);
  const expectedWriteSet = delta.artifactRevisions.map(artifactReference);
  const expectedFileOperations = await deriveFileOperations(tx, current, delta.artifactRevisions);
  const expectedActualWrites: WriteEffect[] = [
    ...delta.artifactRevisions.map((write) => ({ kind: "artifact" as const, targetId: artifactReference(write).revisionId })),
    ...delta.sourceBlobs.map((source) => ({ kind: "blob" as const, targetId: source.hash })),
    ...(delta.placementTransaction === undefined ? [] : [{ kind: "placement" as const, targetId: delta.placementTransaction.transactionId }]),
    { kind: "outbox", targetId: outboxEventId },
  ];
  const expectedEntities = expectedWriteSet.map((reference) => ({ entityType: reference.kind, entityId: reference.artifactId }));
  const expectedRequirements = delta.artifactRevisions.flatMap((write) => write.kind === "requirement_set"
    ? write.requirements.map((requirement) => ({ requirementId: requirement.id, revisionId: write.revisionId }))
    : []);
  assertExactSet(delta.readSet, expectedReadSet, "readSet");
  assertExactSet(delta.writeSet, expectedWriteSet, "writeSet");
  assertExactSet(delta.fileOperations, expectedFileOperations, "fileOperations");
  assertExactSet(delta.actualWrites, expectedActualWrites, "actualWrites");
  assertExactSet(delta.selectedEntities, expectedEntities, "selectedEntities");
  assertExactSet(delta.requirementRefs, expectedRequirements, "requirementRefs");
  const authorized = [...delta.declaredWrites, ...delta.allowedSideEffects];
  assertExactSet(authorized, expectedActualWrites, "declaredWrites/allowedSideEffects");
}

async function verifyFinalHeadPins(tx: SqlExecutor, head: SolutionBranchHead): Promise<void> {
  const pins = [
    [head.specRevisionId, "prototype"],
    [head.codeRevisionId, "code_project"],
    [head.designSystemRevisionId, "design_system"],
    [head.requirementSetRevisionId, "requirement_set"],
  ] as const;
  for (const [revisionId, kind] of pins) {
    const result = await tx.query(
      `SELECT revision_id FROM a26_artifact_revision
       WHERE project_id = $1 AND revision_id = $2 AND kind = $3 FOR SHARE`,
      [head.projectId, revisionId, kind],
    );
    if (result.rowCount !== 1) throw new A26ChangeSetStoreError("conflict", `final ${kind} head pin is missing or has the wrong Project/kind`);
  }
}

function ensureOwner(row: SqlRow, actorId: string): void {
  if (String(row.created_by) !== actorId) throw new A26ChangeSetStoreError("not_owner", "only the Draft owner may mutate or Apply it");
}

function artifactRow(write: ArtifactRevisionWrite): {
  revisionId: string;
  artifactId: string;
  kind: string;
  parentRevisionId?: string;
  contentHash: string;
  payload: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
} {
  if (write.kind === "code_project") {
    return {
      revisionId: write.revision.revisionId,
      artifactId: write.revision.artifactId,
      kind: write.kind,
      ...(write.revision.parentRevisionId === undefined ? {} : { parentRevisionId: write.revision.parentRevisionId }),
      contentHash: write.revision.treeHash,
      payload: write.revision as unknown as Record<string, unknown>,
      createdBy: write.revision.createdBy,
      createdAt: write.revision.createdAt,
    };
  }
  const payload = write.kind === "prototype" ? write.document : write.kind === "design_system" ? write.tokens : { requirements: write.requirements };
  return {
    revisionId: write.revisionId,
    artifactId: write.artifactId,
    kind: write.kind,
    ...(write.parentRevisionId === undefined ? {} : { parentRevisionId: write.parentRevisionId }),
    contentHash: write.contentHash,
    payload,
    createdBy: "",
    createdAt: "",
  };
}

function assertHeadPinsMatchDelta(
  current: SolutionBranchHead,
  next: SolutionBranchHead,
  writes: readonly ArtifactRevisionWrite[],
): void {
  const byKind = new Map<ArtifactRevisionWrite["kind"], ArtifactRevisionWrite>();
  for (const write of writes) {
    if (byKind.has(write.kind)) {
      throw new A26ChangeSetStoreError("conflict", `ChangeSet contains multiple ${write.kind} revisions`);
    }
    byKind.set(write.kind, write);
  }
  const revisionId = (kind: ArtifactRevisionWrite["kind"]): string | undefined => {
    const write = byKind.get(kind);
    return write === undefined ? undefined : write.kind === "code_project" ? write.revision.revisionId : write.revisionId;
  };
  const expectedSpec = revisionId("prototype") ?? current.specRevisionId;
  const expectedCode = revisionId("code_project") ?? current.codeRevisionId;
  const expectedDesign = revisionId("design_system") ?? current.designSystemRevisionId;
  const expectedRequirements = revisionId("requirement_set") ?? current.requirementSetRevisionId;
  if (
    next.specRevisionId !== expectedSpec
    || next.codeRevisionId !== expectedCode
    || next.designSystemRevisionId !== expectedDesign
    || next.requirementSetRevisionId !== expectedRequirements
  ) {
    throw new A26ChangeSetStoreError("conflict", "next head revision pins do not match the typed ChangeSet delta");
  }
}

export class PostgresA26DraftChangeSetStore implements DraftChangeSetStorePort {
  readonly #client: SqlClient;
  readonly #now: () => string;

  constructor(client: SqlClient, options: PostgresA26ChangeSetOptions = {}) {
    this.#client = client;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async create(rawInput: unknown): Promise<DraftChangeSet> {
    validateCreateDraftChangeSetInput(rawInput);
    const input: CreateDraftChangeSetInput = rawInput;
    return this.#client.transaction(async (tx) => {
      const baseHead = await loadHead(tx, input.access.projectId, input.branchId, undefined, true);
      if (baseHead === undefined) throw new A26ChangeSetStoreError("not_found", "SolutionBranch has no durable head");
      const now = this.#now();
      const inserted = await tx.query(
        `INSERT INTO draft_change_set
         (${DRAFT_COLUMNS}) VALUES ($1,$2,$3,$4,$5,'draft',NULL,1,$6,$7,$7)
         ON CONFLICT DO NOTHING RETURNING ${DRAFT_COLUMNS}`,
        [input.draftChangeSetId, input.access.projectId, input.branchId, baseHead.headId, input.intentRevisionId, input.access.actorId, now],
      );
      if (inserted.rows[0] === undefined) throw new A26ChangeSetStoreError("conflict", "DraftChangeSet id already exists");
      return rowToDraft(tx, inserted.rows[0]);
    });
  }

  async appendRevision(rawInput: unknown): Promise<CandidateRevision> {
    validateAppendCandidateRevisionInput(rawInput);
    const input: AppendCandidateRevisionInput = rawInput;
    return this.#client.transaction(async (tx) => {
      const draft = await loadDraftRow(tx, input.access.projectId, input.draftChangeSetId, true);
      if (draft === undefined) throw new A26ChangeSetStoreError("not_found", "DraftChangeSet does not exist");
      ensureOwner(draft, input.access.actorId);
      if (draft.status !== "draft" && draft.status !== "ready_for_review") {
        throw new A26ChangeSetStoreError("invalid_state", "DraftChangeSet is terminal");
      }
      const createdAt = this.#now();
      const revisionNumber = safeInteger(draft.next_revision_number, "draft_change_set.next_revision_number");
      const parentRevisionId = draft.latest_revision_id == null ? undefined : String(draft.latest_revision_id);
      const payloadHash = computePayloadHash(input.delta);
      const inserted = await tx.query(
        `INSERT INTO draft_candidate_revision
         (${REVISION_COLUMNS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,NULL,$9,$10)
         ON CONFLICT DO NOTHING RETURNING ${REVISION_COLUMNS}`,
        [input.candidateRevisionId, input.draftChangeSetId, revisionNumber, parentRevisionId ?? null, input.delta, payloadHash, input.policyHash, input.evidenceDigest, input.access.actorId, createdAt],
      );
      if (inserted.rows[0] === undefined) throw new A26ChangeSetStoreError("conflict", "CandidateRevision id already exists");
      await tx.query(
        `UPDATE draft_change_set SET latest_revision_id = $2, next_revision_number = $3, status = 'draft', updated_at = $4
         WHERE draft_change_set_id = $1`,
        [input.draftChangeSetId, input.candidateRevisionId, revisionNumber + 1, createdAt],
      );
      return rowToRevision(inserted.rows[0]);
    });
  }

  async sealRevision(rawInput: unknown): Promise<CandidateRevision> {
    validateSealCandidateRevisionInput(rawInput);
    const input: SealCandidateRevisionInput = rawInput;
    return this.#client.transaction(async (tx) => {
      const draft = await loadDraftRow(tx, input.access.projectId, input.draftChangeSetId, true);
      if (draft === undefined) throw new A26ChangeSetStoreError("not_found", "DraftChangeSet does not exist");
      ensureOwner(draft, input.access.actorId);
      if (draft.status !== "draft" && draft.status !== "ready_for_review") {
        throw new A26ChangeSetStoreError("invalid_state", "DraftChangeSet is terminal");
      }
      if (draft.latest_revision_id !== input.candidateRevisionId) {
        throw new A26ChangeSetStoreError("invalid_state", "only the latest CandidateRevision may be sealed");
      }
      const revision = await loadRevision(tx, input.draftChangeSetId, input.candidateRevisionId, true);
      if (revision === undefined) throw new A26ChangeSetStoreError("not_found", "CandidateRevision does not exist");
      if (revision.sealedDigest !== undefined) return revision;
      const sealedAt = this.#now();
      const sealedDigest = computeSealedDigest(revision);
      const updated = await tx.query(
        `UPDATE draft_candidate_revision SET sealed_digest = $3, sealed_at = $4
         WHERE draft_change_set_id = $1 AND candidate_revision_id = $2
         RETURNING ${REVISION_COLUMNS}`,
        [input.draftChangeSetId, input.candidateRevisionId, sealedDigest, sealedAt],
      );
      await tx.query(
        `UPDATE draft_change_set SET status = 'ready_for_review', updated_at = $2 WHERE draft_change_set_id = $1`,
        [input.draftChangeSetId, sealedAt],
      );
      return rowToRevision(updated.rows[0]!);
    });
  }

  async get(rawAccess: unknown, draftChangeSetId: string): Promise<DraftChangeSet | undefined> {
    const access = validateDraftReadAccess(rawAccess);
    const row = await loadDraftRow(this.#client, access.projectId, draftChangeSetId);
    if (row === undefined) return undefined;
    ensureOwner(row, access.actorId);
    return rowToDraft(this.#client, row);
  }
}

export class PostgresA26ChangeSetApply implements ChangeSetApplyPort {
  readonly #client: SqlClient;
  readonly #now: () => string;
  readonly #afterBoundary: PostgresA26ChangeSetOptions["afterBoundary"];

  constructor(client: SqlClient, options: PostgresA26ChangeSetOptions = {}) {
    this.#client = client;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#afterBoundary = options.afterBoundary;
  }

  async #boundary(boundary: A26KeepBoundary, tx: SqlExecutor): Promise<void> {
    await this.#afterBoundary?.(boundary, tx);
  }

  async apply(rawInput: unknown): Promise<ApplySealedChangeSetResult> {
    validateApplySealedChangeSetInput(rawInput);
    const input: ApplySealedChangeSetInput = rawInput;
    return this.#client.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`a26-apply:${input.access.projectId}:${input.access.actorId}:${input.idempotencyKey}`],
      );
      await this.#boundary("idempotency_locked", tx);
      const replay = await tx.query(
        `SELECT request_hash, result FROM change_set_apply_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
        [input.access.projectId, input.access.actorId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== input.requestHash) {
          throw new A26ChangeSetStoreError("conflict", "idempotency key was reused with a different request hash");
        }
        return replay.rows[0].result as ApplySealedChangeSetResult;
      }

      const draft = await loadDraftRow(tx, input.access.projectId, input.draftChangeSetId, true);
      if (draft === undefined) throw new A26ChangeSetStoreError("not_found", "DraftChangeSet does not exist");
      ensureOwner(draft, input.access.actorId);
      if (draft.status !== "ready_for_review" || draft.latest_revision_id !== input.candidateRevisionId) {
        throw new A26ChangeSetStoreError("invalid_state", "only the latest sealed revision may Apply");
      }
      await this.#boundary("draft_locked", tx);
      const revision = await loadRevision(tx, input.draftChangeSetId, input.candidateRevisionId, true);
      if (revision?.sealedDigest === undefined || revision.sealedAt === undefined) {
        throw new A26ChangeSetStoreError("invalid_state", "CandidateRevision is not sealed");
      }
      if (computeSealedDigest(revision) !== revision.sealedDigest) {
        throw new A26ChangeSetStoreError("corrupt_record", "CandidateRevision sealed digest is invalid");
      }

      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`a26-branch:${input.access.projectId}:${String(draft.branch_id)}`],
      );
      const currentHead = await loadHead(tx, input.access.projectId, String(draft.branch_id), undefined, true);
      if (currentHead === undefined) throw new A26ChangeSetStoreError("corrupt_record", "SolutionBranch has no current head");
      await this.#boundary("head_locked", tx);
      if (currentHead.headId !== draft.base_head_id) {
        const conflict: ApplySealedChangeSetResult = { status: "conflict", currentHeadId: currentHead.headId, currentSequence: currentHead.sequence };
        await this.#recordIdempotency(tx, input, conflict);
        await this.#boundary("idempotency_recorded", tx);
        return conflict;
      }
      const verifiedAt = this.#now();
      const nextHead: SolutionBranchHead = {
        ...input.nextHead,
        projectId: input.access.projectId,
        branchId: currentHead.branchId,
        sequence: currentHead.sequence + 1,
        parentHeadId: currentHead.headId,
        advancedBy: input.access.actorId,
        advancedAt: verifiedAt,
      };
      assertSolutionBranchHeadSuccessor(currentHead, nextHead);
      assertHeadPinsMatchDelta(currentHead, nextHead, revision.delta.artifactRevisions);
      await assertDerivedChangeSetEffects(tx, currentHead, revision.delta, input.outboxEventId);

      const blobStore = new PostgresA26BlobStore(bindSqlClientToTransaction(tx));
      codeProjectBlobRequirements(revision.delta);

      for (const approvalRef of revision.delta.approvalRefs) {
        const approval = await tx.query(
          `SELECT candidate_revision_id, sealed_digest, policy_hash, reviewer_role, approval_scope, conditions_hash, status, expires_at
           FROM a26_change_set_approval WHERE project_id = $1 AND approval_id = $2 FOR SHARE`,
          [input.access.projectId, approvalRef.approvalId],
        );
        const row = approval.rows[0];
        if (row === undefined
          || row.candidate_revision_id !== input.candidateRevisionId
          || row.sealed_digest !== revision.sealedDigest
          || row.policy_hash !== revision.policyHash
          || row.reviewer_role !== approvalRef.requiredRole
          || row.approval_scope !== approvalRef.scope
          || row.conditions_hash !== approvalRef.conditionsHash
          || row.status !== "approved"
          || Date.parse(iso(row.expires_at, "a26_change_set_approval.expires_at")) <= Date.parse(verifiedAt)) {
          throw new A26ChangeSetStoreError("conflict", "required approval is missing, expired, rejected, or bound to different immutable authority");
        }
      }
      const policy = await tx.query(
        `SELECT required_hard_domains FROM a26_evidence_gate_policy
         WHERE project_id = $1 AND policy_hash = $2 FOR SHARE`,
        [input.access.projectId, revision.policyHash],
      );
      const requiredDomains = policy.rows[0]?.required_hard_domains as EvidenceDomain[] | undefined;
      if (requiredDomains === undefined) throw new A26ChangeSetStoreError("conflict", "durable required evidence-gate policy is missing");
      const hardGates = revision.delta.evidenceGates.filter((gate) => gate.hard);
      assertExactSet(hardGates.map((gate) => ({ domain: gate.domain })), requiredDomains.map((domain) => ({ domain })), "required hard evidence gates");
      const receiptById = new Map(revision.delta.evidenceReceiptRefs.map((ref) => [ref.receiptId, ref]));
      const usedReceiptIds = new Set<string>();
      const gateByReceiptId = new Map<string, typeof revision.delta.evidenceGates[number]>();
      for (const gate of revision.delta.evidenceGates) {
        if (gate.status === "not_run" && gate.receiptId !== undefined) {
          throw new A26ChangeSetStoreError("conflict", "not-run evidence gates cannot cite receipts");
        }
        const ref = gate.receiptId === undefined ? undefined : receiptById.get(gate.receiptId);
        if (gate.receiptId !== undefined && (ref === undefined || ref.domain !== gate.domain || ref.hard !== gate.hard || usedReceiptIds.has(gate.receiptId))) {
          throw new A26ChangeSetStoreError("conflict", "evidence gate receipt domain/hard binding is invalid or reused");
        }
        if (gate.hard && ref === undefined) {
          throw new A26ChangeSetStoreError("conflict", "hard evidence gate is not backed by a declared receipt");
        }
        if (gate.receiptId !== undefined) {
          usedReceiptIds.add(gate.receiptId);
          gateByReceiptId.set(gate.receiptId, gate);
        }
      }
      if (usedReceiptIds.size !== revision.delta.evidenceReceiptRefs.length) {
        throw new A26ChangeSetStoreError("conflict", "every declared evidence receipt must be consumed by exactly one gate");
      }
      for (const evidenceRef of revision.delta.evidenceReceiptRefs) {
        const gate = gateByReceiptId.get(evidenceRef.receiptId);
        if (gate === undefined) throw new A26ChangeSetStoreError("conflict", "declared evidence receipt is not consumed by a gate");
        const evidence = await tx.query(
          `SELECT candidate_revision_id, sealed_digest, policy_hash, evidence_digest, domain, status,
                  evidence_blob_hash, evidence_blob_scope, expires_at
           FROM a26_evidence_receipt WHERE project_id = $1 AND receipt_id = $2 FOR SHARE`,
          [input.access.projectId, evidenceRef.receiptId],
        );
        const row = evidence.rows[0];
        if (row === undefined
          || row.candidate_revision_id !== input.candidateRevisionId
          || row.sealed_digest !== revision.sealedDigest
          || row.policy_hash !== revision.policyHash
          || row.evidence_digest !== revision.evidenceDigest
          || row.domain !== evidenceRef.domain
          || row.status !== gate.status
          || (evidenceRef.hard && row.status !== "passed")
          || Date.parse(iso(row.expires_at, "a26_evidence_receipt.expires_at")) <= Date.parse(verifiedAt)) {
          throw new A26ChangeSetStoreError("conflict", "evidence receipt is missing, expired, failed, or bound to different immutable authority");
        }
        const evidenceBlob = await blobStore.read({
          access: blobAccess(input.access),
          hash: String(row.evidence_blob_hash),
          expectedClass: "evidence",
          expectedScope: row.evidence_blob_scope as never,
          maxSizeBytes: Number.MAX_SAFE_INTEGER,
          readAt: verifiedAt,
        });
        if (evidenceBlob === undefined
          || evidenceBlob.descriptor.retention.kind !== "audit"
          || (!evidenceBlob.descriptor.retention.legalHold
            && Date.parse(evidenceBlob.descriptor.retention.retainUntil) < Date.parse(iso(row.expires_at, "a26_evidence_receipt.expires_at")))) {
          throw new A26ChangeSetStoreError("conflict", "evidence receipt blob is missing or not audit-retained");
        }
      }
      for (const source of revision.delta.sourceBlobs) {
        let blob;
        try {
          blob = await blobStore.read({
            access: blobAccess(input.access),
            hash: source.hash,
            expectedClass: "source",
            expectedScope: source.scope,
            expectedMediaType: source.mediaType,
            maxSizeBytes: source.sizeBytes,
            readAt: verifiedAt,
          });
        } catch {
          throw new A26ChangeSetStoreError("conflict", "canonical source blob metadata does not match durable storage");
        }
        if (blob === undefined || blob.descriptor.retention.kind !== "staged" || blob.descriptor.sizeBytes !== source.sizeBytes) {
          throw new A26ChangeSetStoreError("conflict", "all canonical source blobs must exist as staged blobs in the same Project");
        }
      }
      await this.#boundary("source_blobs_verified", tx);

      const appliedAt = verifiedAt;
      for (const write of revision.delta.artifactRevisions) {
        const row = artifactRow(write);
        const createdBy = row.createdBy || input.access.actorId;
        const createdAt = row.createdAt || appliedAt;
        if (write.kind === "code_project" && write.revision.projectId !== input.access.projectId) {
          throw new A26ChangeSetStoreError("conflict", "CodeProjectRevision belongs to another Project");
        }
        await tx.query(
          `INSERT INTO a26_artifact_revision
           (project_id, revision_id, artifact_id, kind, parent_revision_id, content_hash, payload, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [input.access.projectId, row.revisionId, row.artifactId, row.kind, row.parentRevisionId ?? null, row.contentHash, row.payload, createdBy, createdAt],
        );
      }
      await this.#boundary("artifact_revisions_inserted", tx);

      const placement = revision.delta.placementTransaction;
      if (placement !== undefined) {
        await tx.query(
          `INSERT INTO a26_placement_transaction
           (project_id, transaction_id, board_id, operations_hash, payload, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [input.access.projectId, placement.transactionId, placement.boardId, placement.operationsHash, placement.payload, appliedAt],
        );
      }
      for (const approvalRef of revision.delta.approvalRefs) {
        await tx.query(
          "INSERT INTO a26_change_set_approval_ref (project_id, draft_change_set_id, approval_ref) VALUES ($1,$2,$3)",
          [input.access.projectId, input.draftChangeSetId, approvalRef.approvalId],
        );
      }
      for (const evidenceReceipt of revision.delta.evidenceReceiptRefs) {
        await tx.query(
          "INSERT INTO a26_change_set_evidence_ref (project_id, draft_change_set_id, evidence_receipt_id) VALUES ($1,$2,$3)",
          [input.access.projectId, input.draftChangeSetId, evidenceReceipt.receiptId],
        );
      }
      await this.#boundary("references_inserted", tx);

      for (const source of revision.delta.sourceBlobs) {
        await blobStore.updateRetention({
          access: blobAccess(input.access),
          hash: source.hash,
          expectedClass: "source",
          expectedScope: source.scope,
          retention: { kind: "referenced" },
        });
      }
      await this.#boundary("source_blobs_referenced", tx);

      await verifyFinalHeadPins(tx, nextHead);

      await tx.query(
        `INSERT INTO solution_branch_head (${HEAD_COLUMNS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [nextHead.headId, nextHead.projectId, nextHead.branchId, nextHead.sequence, nextHead.parentHeadId ?? null, nextHead.specRevisionId, nextHead.codeRevisionId, nextHead.designSystemRevisionId, nextHead.requirementSetRevisionId, nextHead.advancedBy, nextHead.advancedAt],
      );
      await this.#boundary("head_inserted", tx);
      await tx.query(
        "UPDATE draft_change_set SET status = 'applied', updated_at = $2 WHERE draft_change_set_id = $1",
        [input.draftChangeSetId, appliedAt],
      );
      await this.#boundary("draft_applied", tx);
      await appendOutboxEvent(tx, {
        eventId: input.outboxEventId,
        eventType: "a26.changeset.applied",
        tenantId: input.access.projectId,
        projectId: input.access.projectId,
        actorId: input.access.actorId,
        correlationId: input.draftChangeSetId,
        causationId: input.candidateRevisionId,
        payload: {
          draftChangeSetId: input.draftChangeSetId,
          candidateRevisionId: input.candidateRevisionId,
          sealedDigest: revision.sealedDigest,
          headId: nextHead.headId,
          branchId: nextHead.branchId,
          sequence: nextHead.sequence,
        },
        createdAt: appliedAt,
      });
      await this.#boundary("outbox_appended", tx);
      const applied: ApplySealedChangeSetResult = {
        status: "applied",
        headId: nextHead.headId,
        branchId: nextHead.branchId,
        sequence: nextHead.sequence,
      };
      await this.#recordIdempotency(tx, input, applied);
      await this.#boundary("idempotency_recorded", tx);
      return applied;
    });
  }

  async #recordIdempotency(tx: SqlExecutor, input: ApplySealedChangeSetInput, result: ApplySealedChangeSetResult): Promise<void> {
    await tx.query(
      `INSERT INTO change_set_apply_idempotency
       (project_id, actor_id, idempotency_key, request_hash, result, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [input.access.projectId, input.access.actorId, input.idempotencyKey, input.requestHash, result, this.#now()],
    );
  }
}
