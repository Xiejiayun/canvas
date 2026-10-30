import { validateDocument, verifyAssetBytes, type SceneDocument } from '@societas/scene-core';
import { SceneViewport } from './viewport.js';
import type { ReadSceneResource } from './host.js';

export interface SceneExportOptions { format: 'png' | 'glb'; width?: number; height?: number; viewId?: string; signal?: AbortSignal }
export interface SceneExportResult { bytes: Uint8Array; mediaType: 'image/png' | 'model/gltf-binary'; widthPx?: number; heightPx?: number }

/** Renders one immutable saved revision without opening a draft or an interactive editor. */
export async function exportSceneContent(content: SceneDocument, resolveResource: ReadSceneResource, requested: SceneExportOptions): Promise<SceneExportResult> {
  const options = { ...requested };
  const { signal } = options; signal?.throwIfAborted();
  const saved = structuredClone(validateDocument(content));
  const width = options.width ?? 640, height = options.height ?? 480;
  if (!['png', 'glb'].includes(options.format)) throw new Error('不支持的场景导出格式');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048 || width * height > 2048 * 2048) throw new Error('场景渲染尺寸超过 2048×2048 像素预算');
  const viewId = options.viewId ?? 'default';
  if (!Object.hasOwn(saved.scene.views, viewId)) throw new Error('指定的已保存视角不存在');
  const element = document.createElement('div');
  element.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
  element.setAttribute('aria-hidden', 'true'); document.body.append(element);
  let viewport: SceneViewport | undefined, renderError: unknown;
  const cancel = () => viewport?.dispose();
  try {
    viewport = new SceneViewport(element, async hash => {
      signal?.throwIfAborted();
      const asset = Object.values(saved.scene.assets).find(candidate => candidate.sha256 === hash);
      if (!asset?.blob) throw new Error('已保存场景的模型资源缺少引用');
      const bytes = await resolveResource(asset.blob); await verifyAssetBytes(asset, bytes); signal?.throwIfAborted(); return bytes;
    }, { select() {}, transform() {}, error(error) { renderError = error; } }, true);
    signal?.addEventListener('abort', cancel, { once: true }); viewport.renderer.setPixelRatio(1); viewport.renderer.setSize(width, height);
    await viewport.setDocument(saved); await viewport.ready(); signal?.throwIfAborted();
    if (renderError) throw renderError;
    viewport.setCamera(saved.scene.views[viewId]!);
    const bytes = options.format === 'png' ? await viewport.png() : await viewport.glb();
    signal?.throwIfAborted();
    return { bytes, mediaType: options.format === 'png' ? 'image/png' : 'model/gltf-binary', ...(options.format === 'png' ? { widthPx: width, heightPx: height } : {}) };
  } finally { signal?.removeEventListener('abort', cancel); viewport?.dispose(); element.remove(); }
}
