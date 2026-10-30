import {SCENE_LIMITS} from '@societas/scene-core';
import type {SceneEditorDraft} from './host.js';
export function bytesBase64(bytes: Uint8Array): string {
  let value = ''; for (let offset = 0; offset < bytes.length; offset += 32768) value += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(value);
}
export function readEnvelope(draft: SceneEditorDraft, placementId: string): Uint8Array {
  if (draft.format !== 'canvas-scene-editor-draft/1' || draft.placementId !== placementId || typeof draft.baseRevisionId !== 'string' || !draft.baseRevisionId
    || !Number.isSafeInteger(draft.editSequence) || draft.editSequence < 0 || typeof draft.bytesBase64 !== 'string'
    || draft.bytesBase64.length > Math.ceil(SCENE_LIMITS.draftBytes / 3) * 4 || draft.bytesBase64.length % 4 !== 0
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(draft.bytesBase64)) throw new Error('Scene 草稿封装无效，原始数据仍由宿主保留。');
  const bytes = Uint8Array.from(atob(draft.bytesBase64), char => char.charCodeAt(0));
  if (bytes.length > SCENE_LIMITS.draftBytes) throw new Error('Scene 草稿超过 8 MiB 上限');
  return bytes;
}
