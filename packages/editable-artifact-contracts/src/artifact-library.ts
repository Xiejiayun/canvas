/** Project resources outlive their placements. These reads never require a selected Board. */
export type ArtifactLibraryDocumentSupport = "editable" | "readonly" | "unsupported";

export interface ArtifactLibraryCapabilities {
  read: true;
  place: boolean;
  fork: boolean;
  pin: boolean;
}

export interface ArtifactLibraryPlacement {
  boardId: string;
  placementId: string;
  revisionId: string;
}

export interface ArtifactLibraryItem {
  artifactId: string;
  kind: string;
  name: string;
  headRevisionId: string;
  revisionNumber: number;
  createdAt: string;
  updatedAt: string;
  documentSupport: ArtifactLibraryDocumentSupport;
  capabilities: ArtifactLibraryCapabilities;
  placements: ArtifactLibraryPlacement[];
}

export interface ArtifactLibraryRevisionSummary {
  revisionId: string;
  revisionNumber: number;
  status: string;
  createdAt: string;
  parentRevisionId?: string;
  restoredFromRevisionId?: string;
  documentSupport: ArtifactLibraryDocumentSupport;
  capabilities: ArtifactLibraryCapabilities;
}

/** Unknown/future documents retain all JSON fields but cannot be used by legacy write APIs. */
export interface ArtifactLibraryRevisionRecord extends ArtifactLibraryRevisionSummary {
  artifactId: string;
  projectId: string;
  createdBy: string;
  contentHash: string;
  variant?: unknown;
  document: unknown;
}

export interface ArtifactLibraryPage {
  schemaVersion: 1;
  items: ArtifactLibraryItem[];
  nextCursor?: string;
}

export interface ArtifactLibraryRevisionPage {
  schemaVersion: 1;
  artifactId: string;
  items: ArtifactLibraryRevisionSummary[];
  nextCursor?: string;
}

export interface ArtifactLibraryRevisionRead {
  schemaVersion: 1;
  artifact: ArtifactLibraryItem;
  revision: ArtifactLibraryRevisionRecord;
}

export interface ArtifactLibraryPageRequest {
  limit: number;
  cursor?: string;
}

export interface ArtifactLibraryReadPort {
  list(page: ArtifactLibraryPageRequest): Promise<ArtifactLibraryPage>;
  listRevisions(artifactId: string, page: ArtifactLibraryPageRequest): Promise<ArtifactLibraryRevisionPage>;
  getRevision(artifactId: string, revisionId: string): Promise<ArtifactLibraryRevisionRead>;
}
