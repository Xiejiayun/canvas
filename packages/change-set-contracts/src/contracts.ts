import type { SourceBlobScope, TrustedBlobAccessContext } from "@societas/blob-store-contracts";
import type { CodeProjectRevision } from "@societas/code-project-contracts";
import type { SolutionBranchHead } from "@societas/solution-branch-contracts";

export type ChangeSetCapability = "draft:create" | "draft:read" | "draft:edit" | "draft:seal" | "changeset:apply";

export interface TrustedChangeSetAccessContext extends TrustedBlobAccessContext {
  changeSetCapabilities: ChangeSetCapability[];
}

export type CandidateStatus = "draft" | "evaluating" | "ready_for_review" | "blocked" | "applied" | "rejected" | "expired";
export type ArtifactKind = "prototype" | "code_project" | "design_system" | "requirement_set";
export type EvidenceDomain = "build" | "test" | "runtime" | "responsive" | "accessibility" | "security" | "visual" | "acceptance";
export type ReviewerRole = "owner" | "reviewer" | "admin";

export interface PrototypeRevisionWrite {
  kind: "prototype";
  revisionId: string;
  artifactId: string;
  parentRevisionId?: string;
  contentHash: string;
  document: Record<string, unknown>;
}

export interface CodeProjectRevisionWrite {
  kind: "code_project";
  revision: CodeProjectRevision;
}

export interface DesignSystemRevisionWrite {
  kind: "design_system";
  revisionId: string;
  artifactId: string;
  parentRevisionId?: string;
  contentHash: string;
  tokens: Record<string, unknown>;
}

export interface RequirementSetRevisionWrite {
  kind: "requirement_set";
  revisionId: string;
  artifactId: string;
  parentRevisionId?: string;
  contentHash: string;
  requirements: { id: string; text: string }[];
}

export type ArtifactRevisionWrite =
  | PrototypeRevisionWrite
  | CodeProjectRevisionWrite
  | DesignSystemRevisionWrite
  | RequirementSetRevisionWrite;

export interface SourceBlobReference {
  hash: string;
  scope: SourceBlobScope;
  mediaType: string;
  sizeBytes: number;
}

export interface ArtifactSetReference { kind: ArtifactKind; artifactId: string; revisionId: string; }
export interface SelectedEntityReference { entityType: string; entityId: string; }
export interface RequirementReference { requirementId: string; revisionId: string; }
export interface DeterministicFileOperation {
  path: string;
  operation: "create" | "update" | "delete";
  expectedHash?: string;
  resultHash?: string;
}
export interface WriteEffect { kind: "artifact" | "placement" | "blob" | "outbox"; targetId: string; }
export interface EvidenceGateSummary { domain: EvidenceDomain; hard: boolean; status: "passed" | "failed" | "not_run"; receiptId?: string; }
export interface ApprovalReference { approvalId: string; requiredRole: ReviewerRole; scope: "candidate" | "project"; conditionsHash: string; }
export interface EvidenceReceiptReference { receiptId: string; domain: EvidenceDomain; hard: boolean; }

export interface ChangeSetDelta {
  schemaVersion: 1;
  readSet: ArtifactSetReference[];
  writeSet: ArtifactSetReference[];
  selectedEntities: SelectedEntityReference[];
  requirementRefs: RequirementReference[];
  artifactRevisions: ArtifactRevisionWrite[];
  sourceBlobs: SourceBlobReference[];
  fileOperations: DeterministicFileOperation[];
  declaredWrites: WriteEffect[];
  actualWrites: WriteEffect[];
  allowedSideEffects: WriteEffect[];
  evidenceGates: EvidenceGateSummary[];
  placementTransaction?: {
    transactionId: string;
    boardId: string;
    operationsHash: string;
    payload: Record<string, unknown>;
  };
  approvalRefs: ApprovalReference[];
  evidenceReceiptRefs: EvidenceReceiptReference[];
  risk: "low" | "medium" | "high";
  knownLimitations: string[];
  explanation: string;
  recoveryPath: string;
}

export interface DraftChangeSet {
  id: string;
  projectId: string;
  branchId: string;
  baseHead: SolutionBranchHead;
  intentRevisionId: string;
  status: CandidateStatus;
  latestRevisionId?: string;
  nextRevisionNumber: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateRevision {
  id: string;
  draftChangeSetId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  delta: ChangeSetDelta;
  payloadHash: string;
  policyHash: string;
  evidenceDigest: string;
  sealedDigest?: string;
  sealedAt?: string;
  createdBy: string;
  createdAt: string;
}

export interface CreateDraftChangeSetInput {
  access: TrustedChangeSetAccessContext;
  draftChangeSetId: string;
  branchId: string;
  intentRevisionId: string;
}

export interface AppendCandidateRevisionInput {
  access: TrustedChangeSetAccessContext;
  draftChangeSetId: string;
  candidateRevisionId: string;
  delta: ChangeSetDelta;
  policyHash: string;
  evidenceDigest: string;
}

export interface SealCandidateRevisionInput {
  access: TrustedChangeSetAccessContext;
  draftChangeSetId: string;
  candidateRevisionId: string;
}

export interface ApplySealedChangeSetInput {
  access: TrustedChangeSetAccessContext;
  idempotencyKey: string;
  requestHash: string;
  draftChangeSetId: string;
  candidateRevisionId: string;
  nextHead: NextHeadIntent;
  outboxEventId: string;
}

export interface NextHeadIntent {
  headId: string;
  specRevisionId: string;
  codeRevisionId: string;
  designSystemRevisionId: string;
  requirementSetRevisionId: string;
}

export type ApplySealedChangeSetResult =
  | { status: "applied"; headId: string; branchId: string; sequence: number }
  | { status: "conflict"; currentHeadId: string; currentSequence: number };

export interface DraftChangeSetStorePort {
  create(input: unknown): Promise<DraftChangeSet>;
  appendRevision(input: unknown): Promise<CandidateRevision>;
  sealRevision(input: unknown): Promise<CandidateRevision>;
  get(access: unknown, draftChangeSetId: string): Promise<DraftChangeSet | undefined>;
}

export interface ChangeSetApplyPort {
  apply(input: unknown): Promise<ApplySealedChangeSetResult>;
}

export type { SolutionBranchHead } from "@societas/solution-branch-contracts";
