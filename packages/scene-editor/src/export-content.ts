import { exportSceneStl, validateDocument, verifyAssetBytes, type MeshExportReport, type SceneDocument } from '@societas/scene-core';
import { SceneViewport } from './viewport.js';
import type { ReadSceneResource } from './host.js';

export interface SceneExportOptions { format: 'png' | 'glb' | 'stl'; width?: number; height?: number; viewId?: string; signal?: AbortSignal }
export interface SceneExportResult { bytes: Uint8Array; mediaType: 'image/png' | 'model/gltf-binary' | 'model/stl'; widthPx?: number; heightPx?: number; report?: MeshExportReport }

export interface SceneExportDiagnostics {
  kind: 'scene-export';
  stage: 'initialize' | 'load' | 'ready' | 'camera' | 'encode';
  format: 'png' | 'glb' | 'stl';
  widthPx: number;
  heightPx: number;
  viewport: ReturnType<SceneViewport['exportState']> | null;
}
/** Only bounded render state is transported; the original error stays local as cause. */
export class SceneExportError extends Error {
  constructor(cause: unknown, readonly details: SceneExportDiagnostics) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'SceneExportError';
  }
}

/** Renders one immutable saved revision without opening a draft or an interactive editor. */
export async function exportSceneContent(content: SceneDocument, resolveResource: ReadSceneResource, requested: SceneExportOptions): Promise<SceneExportResult> {
  const options = { ...requested };
  const { signal } = options; signal?.throwIfAborted();
  const saved = structuredClone(validateDocument(content));
  const width = options.width ?? 640, height = options.height ?? 480;
  if (!['png', 'glb', 'stl'].includes(options.format)) throw new Error('不支持的场景导出格式');
  if (options.format === 'stl') {
    try {
      const result = exportSceneStl(saved); signal?.throwIfAborted();
      return {...result, mediaType: 'model/stl'};
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new SceneExportError(error, {kind: 'scene-export', stage: 'encode', format: 'stl', widthPx: width, heightPx: height, viewport: null});
    }
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048 || width * height > 2048 * 2048) throw new Error('场景渲染尺寸超过 2048×2048 像素预算');
  const viewId = options.viewId ?? 'default';
  if (!Object.hasOwn(saved.scene.views, viewId)) throw new Error('指定的已保存视角不存在');
  const element = document.createElement('div');
  element.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
  element.setAttribute('aria-hidden', 'true'); document.body.append(element);
  let viewport: SceneViewport | undefined, renderError: unknown;
  let stage: SceneExportDiagnostics['stage'] = 'initialize';
  const cancel = () => viewport?.dispose();
  try {
    const headlessGlb = options.format === 'glb';
    viewport = new SceneViewport(element, async hash => {
      signal?.throwIfAborted();
      const asset = Object.values(saved.scene.assets).find(candidate => candidate.sha256 === hash);
      if (!asset?.blob) throw new Error('已保存场景的模型资源缺少引用');
      const bytes = await resolveResource(asset.blob); await verifyAssetBytes(asset, bytes); signal?.throwIfAborted(); return bytes;
    }, { select() {}, transform() {}, error(error) { renderError = error; } }, true, headlessGlb ? { headlessGlb: true } : undefined);
    signal?.addEventListener('abort', cancel, { once: true });
    if (!headlessGlb) { viewport.renderer.setPixelRatio(1); viewport.renderer.setSize(width, height); }
    stage = 'load'; await viewport.setDocument(saved);
    stage = 'ready'; await viewport.ready(); signal?.throwIfAborted();
    if (renderError) throw renderError;
    stage = 'camera'; if (!headlessGlb) viewport.setCamera(saved.scene.views[viewId]!);
    stage = 'encode';
    const result = options.format === 'png' ? {bytes: await viewport.png()} : await viewport.glbWithReport();
    signal?.throwIfAborted();
    return { ...result, mediaType: options.format === 'png' ? 'image/png' : 'model/gltf-binary', ...(options.format === 'png' ? { widthPx: width, heightPx: height } : {}) };
  } catch (error) {
    // Cancellation retains its original identity and is classified by the caller.
    if (signal?.aborted) throw error;
    throw new SceneExportError(error, { kind: 'scene-export', stage, format: options.format, widthPx: width, heightPx: height,
      viewport: viewport?.exportState() ?? null });
  } finally { signal?.removeEventListener('abort', cancel); viewport?.dispose(); element.remove(); }
}
