import type { ID, ISODateTime } from "@societas/board-schema";

export type BlobHash = string;

/** Durable document metadata, never a capability or a downloadable URL.
 * The host must authorize the project and revision manifest before resolving it.
 */
export interface ArtifactResourceRef {
  kind: "canvas-resource";
  hash: BlobHash;
  mediaType: string;
  sizeBytes: number;
}
export type BlobClass = "source" | "derived" | "evidence";
export type BlobCapability = "read" | "write" | "retain" | "gc";

export interface TrustedBlobAccessContext {
  actorId: ID;
  projectId: ID;
  capabilities: BlobCapability[];
}

export interface SourceBlobScope {
  class: "source";
  ownerKind: "candidate_revision" | "code_project_revision" | "research_source_revision" | "image_revision" | "artifact_upload" | "artifact_revision" | "artifact_draft";
  ownerRevisionId: ID;
}

export interface DerivedBlobScope {
  class: "derived";
  revisionId: ID;
  attemptId?: ID;
  outputKind: "bundle" | "source_index" | "selection_handle" | "diagnostic" | "capture" | "zip" | "prototype_document" | "native_document" | "agent_node_output";
}

export interface EvidenceBlobScope {
  class: "evidence";
  subjectRevisionId: ID;
  attemptId?: ID;
  policyDigest: BlobHash;
  evidenceKind: "build" | "test" | "runtime" | "responsive" | "accessibility" | "security" | "visual" | "acceptance";
}

export type BlobScope = SourceBlobScope | DerivedBlobScope | EvidenceBlobScope;

export interface StagedBlobRetention {
  kind: "staged";
  gcEligibleAfter: ISODateTime;
}

export interface ReferencedBlobRetention {
  kind: "referenced";
}

export interface PreviewCacheBlobRetention {
  kind: "preview_cache";
  expiresAt: ISODateTime;
}

export interface AuditBlobRetention {
  kind: "audit";
  retainUntil: ISODateTime;
  legalHold: boolean;
}

export type BlobRetention =
  | StagedBlobRetention
  | ReferencedBlobRetention
  | PreviewCacheBlobRetention
  | AuditBlobRetention;

export interface BlobDescriptor {
  hash: BlobHash;
  class: BlobClass;
  projectId: ID;
  scope: BlobScope;
  mediaType: string;
  sizeBytes: number;
  retention: BlobRetention;
  createdAt: ISODateTime;
}

export interface BlobPutRequest {
  access: TrustedBlobAccessContext;
  expectedHash: BlobHash;
  class: BlobClass;
  scope: BlobScope;
  mediaType: string;
  retention: BlobRetention;
  bytes: Uint8Array;
}

export interface BlobReadRequest {
  access: TrustedBlobAccessContext;
  hash: BlobHash;
  expectedClass: BlobClass;
  expectedScope: BlobScope;
  expectedMediaType?: string;
  maxSizeBytes: number;
  readAt: ISODateTime;
}

export interface BlobReadResult {
  descriptor: BlobDescriptor;
  bytes: Uint8Array;
  verifiedHash: BlobHash;
}

export interface BlobRetentionUpdateRequest {
  access: TrustedBlobAccessContext;
  hash: BlobHash;
  expectedClass: BlobClass;
  expectedScope: BlobScope;
  retention: BlobRetention;
}

export interface BlobGcRequest {
  access: TrustedBlobAccessContext;
  hash: BlobHash;
  expectedClass: BlobClass;
  expectedScope: BlobScope;
  observedAt: ISODateTime;
}

export interface BlobStorePort {
  put(request: BlobPutRequest): Promise<BlobDescriptor>;
  read(request: BlobReadRequest): Promise<BlobReadResult | undefined>;
  updateRetention(request: BlobRetentionUpdateRequest): Promise<BlobDescriptor>;
  deleteIfUnreferenced(request: BlobGcRequest): Promise<boolean>;
}

export type { ID, ISODateTime } from "@societas/board-schema";
