import type {SceneAsset, SceneDocument} from '@societas/scene-core';
export type SceneResourceRef = NonNullable<SceneAsset['blob']>;
export type ReadSceneResource = (reference: SceneResourceRef) => Promise<Uint8Array>;
export type StageSceneResource = (request: {asset: SceneAsset; bytes: Uint8Array; sha256: string}) => Promise<SceneResourceRef>;
export interface SceneDownload {filename: string; contentType: string; bytes: ArrayBuffer}
export interface SceneEditorDraft {
  format: 'canvas-scene-editor-draft/1'; placementId: string; baseRevisionId: string; editSequence: number;
  /** Bounded Scene draft ZIP with original retained GLB bytes. */
  bytesBase64: string;
}
export interface SceneChangeContext {placementId: string; baseRevisionId: string; editSequence: number}
export interface SceneDraftContext extends SceneChangeContext {draft: SceneEditorDraft; dirty: boolean; resourceState: 'complete' | 'local-only'}
export interface SceneContext {placementId: string; revisionId: string; readOnly: boolean; title: string}
export interface SceneMarker {id: string; nodeId: string; revisionId: string; role?: 'selected' | 'related'}
export interface SceneEditorHost {
  resolveResource: ReadSceneResource;
  stageResource: StageSceneResource;
  saveContent(content: SceneDocument, context: SceneChangeContext): Promise<{revisionId: string}>;
  saveDraft(content: SceneDocument | null, context: SceneDraftContext): Promise<void>;
  download(file: SceneDownload): Promise<void>;
  selectMarker(id: string): Promise<void>;
  eventRoot(): HTMLElement | null;
  ownsKeyboard(event: Event): boolean;
}
