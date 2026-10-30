import Konva from 'konva';
import {effectivePageSize, hydratePosterContent, type PosterContent, type ReadPosterResource} from '@societas/poster-core';
import {renderScene} from './render.js';
import {acquirePageResources, reserveScratchPixels, throwIfAborted} from './page-resources.js';
import {validateFontSources} from './v4-text-resources.js';
import {validateAssets} from './page-resources.js';

/** A bounded bitmap of saved content, with no editor, draft, or mutation callbacks. */
export async function renderPosterSnapshot(content: PosterContent, resolveResource: ReadPosterResource, options: {width?: number; height?: number; signal?: AbortSignal} = {}): Promise<Uint8Array> {
  const {signal} = options; throwIfAborted(signal);
  const loaded = await hydratePosterContent(structuredClone(content), resolveResource, {validateFontSources, validateImages: validateAssets});
  throwIfAborted(signal);
  const pageId = loaded.scene.pageOrder[0];
  if (!pageId) throw new Error('海报没有可预览的页面');
  const size = effectivePageSize(loaded.scene, pageId);
  const scale = Math.min(Math.max(1, Math.min(640, options.width ?? 640)) / size.width, Math.max(1, Math.min(480, options.height ?? 480)) / size.height);
  const width = Math.max(1, Math.ceil(size.width * scale)), height = Math.max(1, Math.ceil(size.height * scale));
  const resources = await acquirePageResources(loaded.scene, loaded.assets, pageId, {signal, priority: 'preview'});
  let stage: Konva.Stage | undefined, canvas: HTMLCanvasElement | undefined, releaseScratch: (() => void) | undefined;
  try {
    throwIfAborted(signal); releaseScratch = reserveScratchPixels(width * height);
    stage = new Konva.Stage({container: document.createElement('div'), width, height, scale: {x: scale, y: scale}, listening: false});
    renderScene(stage, loaded.scene, resources, pageId); canvas = stage.toCanvas({pixelRatio: 1});
    const blob = await new Promise<Blob>((resolve, reject) => canvas!.toBlob(value => value ? resolve(value) : reject(new Error('海报预览 PNG 编码失败')), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer()); throwIfAborted(signal); return bytes;
  } finally { if (canvas) {canvas.width = 0; canvas.height = 0;} stage?.destroy(); releaseScratch?.(); resources.release(); }
}
