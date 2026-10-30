import type { SceneDocument } from '@societas/scene-core';
import { exportSceneContent } from './export-content.js';
import type { ReadSceneResource } from './host.js';

/** One disposable viewport renders immutable saved content; it never opens a draft. */
export async function renderSceneSnapshot(content: SceneDocument, resolveResource: ReadSceneResource, options: { width?: number; height?: number; viewId?: string; signal?: AbortSignal } = {}): Promise<Uint8Array> {
  return (await exportSceneContent(content, resolveResource, { ...options, format: 'png' })).bytes;
}
