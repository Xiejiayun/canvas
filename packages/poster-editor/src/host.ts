import type { LocalAssetBytes, PosterContent, PosterDraftScene, ReadPosterResource, StorePosterResource } from '@societas/poster-core';

export interface PosterDownload { bytes: ArrayBuffer; filename: string; contentType: string }
/** Canvas-specific recovery envelope; it is deliberately not a UniDocs draft. */
export interface PosterEditorDraft {
  format: 'canvas-poster-editor-draft/1';
  placementId: string;
  baseRevisionId: string;
  editSequence: number;
  encoding: string;
  /** Bounded ZIP retaining current/saved scenes, undo, redo and original resources. */
  bytesBase64: string;
}
export interface PosterChangeContext {
  placementId: string;
  baseRevisionId: string;
  editSequence: number;
}
export interface PosterDraftContext extends PosterChangeContext {
  /** Persist this envelope and pass it back as initialDraft when reopening. */
  draft: PosterEditorDraft;
  dirty: boolean;
  /** local-only means new bytes exist in draft but lack staged Canvas references. */
  resourceState: 'complete' | 'local-only';
  cleared?: boolean;
}
export interface StoredDraft {
  baseRevisionId: string;
  format: string;
  bytes: ArrayBuffer;
  state: { dirty?: boolean; cleared?: boolean };
  editSequence?: number;
  /** Optional direct projection inputs supplied by flushDraft() to avoid an immediate ZIP decode round-trip. */
  scene?: PosterDraftScene;
  resources?: LocalAssetBytes;
}
/** Internal session port. Authorization and atomic revision commits stay in Canvas. */
export interface PosterEditorHost {
  resolveResource: ReadPosterResource;
  stageResource: StorePosterResource;
  saveContent(content: PosterContent, context: Omit<PosterChangeContext, 'placementId'>): Promise<{ revisionId: string }>;
  saveDraft(draft: StoredDraft): Promise<void>;
  loadDraft(request: Record<string, never>): Promise<StoredDraft | null>;
  download(file: PosterDownload): Promise<void>;
  eventRoot(): HTMLElement | null;
  ownsKeyboard(event: Event): boolean;
}
