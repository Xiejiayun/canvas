import { effectivePageSize, hydratePosterContent, type PosterContent, type ReadPosterResource } from '@societas/poster-core';
import { exportRaster } from './render.js';
import { exportPdf, exportSvg } from './vector-export.js';
import { createPdfExportJob, PdfBatchesRequiredError, PdfConfirmationRequiredError } from './pdf-export-job.js';
import { normalizePdfSettings } from './print-settings.js';
import { validateFontSources } from './v4-text-resources.js';
import { validateAssets } from './page-resources.js';

export type PosterExportOptions = ({ format: 'png' | 'jpeg' | 'svg'; pageId: string; multiplier?: 1 | 2; transparent?: boolean; quality?: number }
  | { format: 'pdf'; pageIds: string[]; quality?: number; confirmIssues?: boolean }) & { signal?: AbortSignal };
export interface PosterExportResult { bytes: Uint8Array; mediaType: 'image/png' | 'image/jpeg' | 'image/svg+xml' | 'application/pdf'; pageCount: number; widthPx?: number; heightPx?: number }
export class PosterExportReviewRequiredError extends Error {
  constructor(readonly code: 'needs_confirmation' | 'needs_batches', message: string, readonly details: unknown) { super(message); this.name = 'PosterExportReviewRequiredError'; }
}

/** Fixed saved content and authorized bytes only; no editor, draft, DOM input or download side effect. */
export async function exportPosterContent(content: PosterContent, resolveResource: ReadPosterResource, requested: PosterExportOptions): Promise<PosterExportResult> {
  const { signal, ...selection } = requested;
  const options = structuredClone(selection);
  signal?.throwIfAborted();
  const loaded = await hydratePosterContent(structuredClone(content), resolveResource, { validateFontSources, validateImages: validateAssets });
  signal?.throwIfAborted();
  const quality = options.quality ?? .9;
  if (!Number.isFinite(quality) || quality < .1 || quality > 1) throw new Error('导出质量需要介于 10% 和 100%');
  if (options.format === 'pdf') {
    if (!Array.isArray(options.pageIds) || options.pageIds.length === 0 || new Set(options.pageIds).size !== options.pageIds.length || options.pageIds.some(id => !Object.hasOwn(loaded.scene.pages, id))) throw new Error('PDF 页面选择无效');
    try {
      const bytes = options.confirmIssues
        ? await (async () => {
          const job = createPdfExportJob({ scene: loaded.scene, bytes: loaded.assets, pageIds: [...options.pageIds], title: 'Poster', settings: normalizePdfSettings({ photoQuality: quality }) }, { signal });
          try {
            const plan = await job.ready;
            if (plan.batches.length !== 1) throw new PdfBatchesRequiredError(plan.batches.length);
            const file = await plan.acquireBatch(0, signal);
            try { return file.bytes; } finally { file.release(); }
          } finally { job.release(); }
        })()
        : await exportPdf(loaded.scene, loaded.assets, [...options.pageIds], { quality, ...(signal ? { signal } : {}) });
      signal?.throwIfAborted(); return { bytes, mediaType: 'application/pdf', pageCount: options.pageIds.length };
    } catch (error) {
      if (error instanceof PdfBatchesRequiredError) throw new PosterExportReviewRequiredError('needs_batches', error.message, { batchCount: error.batchCount });
      if (error instanceof PdfConfirmationRequiredError) throw new PosterExportReviewRequiredError('needs_confirmation', error.message, { issues: error.issues });
      throw error;
    }
  }
  if (!['png', 'jpeg', 'svg'].includes(options.format) || !Object.hasOwn(loaded.scene.pages, options.pageId)) throw new Error('导出格式或页面无效');
  const multiplier = options.multiplier ?? 1;
  if (multiplier !== 1 && multiplier !== 2 || options.format === 'svg' && multiplier !== 1) throw new Error('SVG 只支持原始尺寸，位图倍率应为 1× 或 2×');
  if (options.transparent && options.format === 'jpeg') throw new Error('JPEG 不支持透明背景');
  if (options.transparent) loaded.scene.pages[options.pageId]!.background = 'transparent';
  const size = effectivePageSize(loaded.scene, options.pageId);
  const bytes = options.format === 'svg'
    ? await exportSvg(loaded.scene, loaded.assets, options.pageId, { ...(signal ? { signal } : {}) })
    : await exportRaster(loaded.scene, loaded.assets, options.format, multiplier, options.pageId, { quality });
  signal?.throwIfAborted();
  return { bytes, mediaType: options.format === 'svg' ? 'image/svg+xml' : `image/${options.format}`, pageCount: 1, widthPx: size.width * multiplier, heightPx: size.height * multiplier };
}
