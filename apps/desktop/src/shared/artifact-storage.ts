import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type {
  ArtifactResourceBinding, ArtifactPlacementMutation, ArtifactPlacementMutationResult,
  ArtifactLibraryPage, ArtifactLibraryPageRequest, ArtifactLibraryRevisionPage, ArtifactLibraryRevisionRead,
  NativeArtifactDocument, NewPlacement, PlacementMutationTarget,
  SavedUserReview, SavedUserReviewRequest, SavedUserReviewResult, SavedUserReviewState,
} from "@societas/editable-artifact-contracts";

export type LocalUserReviewKind = "poster" | "scene" | "html" | "ui" | "diagram";
export type LocalUserReview = Omit<SavedUserReview, "kind"> & { kind: LocalUserReviewKind };
export type LocalUserReviewState = Omit<SavedUserReviewState, "latest"> & { latest: LocalUserReview | null };
export type LocalUserReviewResult = Omit<SavedUserReviewResult, "review"> & { review: LocalUserReview };

/** Issued by native generation in the main process; SQLite rechecks every receipt on save. */
export interface LocalGeneratedArtifactResources {
  resourceSessionId?: string;
  generatedResources?: { resource: ArtifactResourceRef; binding: ArtifactResourceBinding }[];
}

/** Local IPC carries bytes, never renderer-selected filesystem paths. */
export type LocalResourceContext =
  | { kind: "upload"; uploadId: string }
  | { kind: "revision"; artifactId: string; revisionId: string };

export interface LocalResourceBinding {
  resource: ArtifactResourceRef;
  source: LocalResourceContext;
}

export interface LocalDraftTarget {
  sessionId: string;
  placementId: string;
  artifactId: string;
}

export interface LocalDraftRecord {
  baseRevisionId: string;
  kind: "poster" | "scene";
  encoding: string;
  bytes: Uint8Array;
  editSequence: number;
  updatedAt: string;
}

export interface LocalDraftWrite extends LocalDraftTarget {
  generationId: string;
  /** Host checkpoint order; saving can advance the base without an editor operation. */
  checkpointSequence: number;
  baseRevisionId: string;
  kind: "poster" | "scene";
  encoding: string;
  bytes: Uint8Array;
  editSequence: number;
}

export interface LocalNativeEditCommit {
  mutationId: string;
  clientTimestamp?: string;
  target: PlacementMutationTarget;
  keepPreviousPlacement?: NewPlacement;
}

export interface LocalNativeEditInput {
  sessionId: string;
  artifactId: string;
  revisionId: string;
  intent?: string;
  goal?: string;
  scope?: "document" | "page" | "selection";
  pageId?: string;
  objectIds?: string[];
  commit?: LocalNativeEditCommit;
}

export interface LocalNativeEditResult extends LocalGeneratedArtifactResources {
  summary: string;
  providerId: string;
  document: NativeArtifactDocument;
  resources: ArtifactResourceBinding[];
  mutationResult?: ArtifactPlacementMutationResult;
}

export interface LocalArtifactStorageApi {
  getUserReview(input: { sessionId: string; artifactId: string; revisionId: string }): Promise<LocalUserReviewState>;
  submitUserReview(input: { sessionId: string; request: SavedUserReviewRequest }): Promise<LocalUserReviewResult>;
  mutate(input: { sessionId: string; mutation: ArtifactPlacementMutation }): Promise<ArtifactPlacementMutationResult>;
  list(input: ArtifactLibraryPageRequest & { sessionId: string }): Promise<ArtifactLibraryPage>;
  listRevisions(input: ArtifactLibraryPageRequest & { sessionId: string; artifactId: string }): Promise<ArtifactLibraryRevisionPage>;
  getRevision(input: { sessionId: string; artifactId: string; revisionId: string }): Promise<ArtifactLibraryRevisionRead>;
  stageResource(input: { sessionId: string; uploadId: string; resource: ArtifactResourceRef; bytes: Uint8Array }): Promise<{ uploadId: string; resource: ArtifactResourceRef; replayed: boolean }>;
  readResource(input: { sessionId: string; resource: ArtifactResourceRef; source: LocalResourceContext }): Promise<Uint8Array>;
  /** Opening fences all previous writers for this placement, including another window. */
  openDraft(input: LocalDraftTarget): Promise<{ generationId: string; draft?: LocalDraftRecord }>;
  writeDraft(input: LocalDraftWrite): Promise<{ replayed: boolean }>;
  clearDraft(input: LocalDraftTarget & { generationId: string; checkpointSequence: number }): Promise<void>;
}
