import type { NativeContentInspection, NativeRenderRequest } from '@societas/browser-protocol';
import { canonicalNativeExportJson } from '@societas/editable-artifact-contracts/native-exports';
import type { NativeArtifactDocument } from '@societas/editable-artifact-contracts';
import type { ArtifactResourceRef } from '@societas/blob-store-contracts';
import { BUILTIN_FONTS } from '@societas/poster-core';
import textRuntime from '@societas/poster-core/assets/text-runtime/manifest.json' with { type: 'json' };
import { exportPosterContent, PosterExportReviewRequiredError, PosterTextExportError, type PosterExportOptions } from '@societas/poster-editor';
import { exportSceneContent, SceneExportError } from '@societas/scene-editor';
import { inspectNativeContent } from './native-content-inspection.js';

export type NativeBrowserResult = { ok: true; base64: string; mediaType: string; fontSetHash?: string; pageCount?: number; widthPx?: number; heightPx?: number; contentInspection?: NativeContentInspection; report?: import('@societas/editable-artifact-contracts').MeshExportReport }
  | { ok: false; code: string; message: string; details?: unknown };
const base64 = (bytes: Uint8Array) => {
  const maybeNative = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof maybeNative === 'function') return maybeNative.call(bytes);
  let value = '';
  for (let at = 0; at < bytes.length; at += 32768) value += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(value);
};
const decodeBase64 = (b64: string): Uint8Array => {
  const maybeFrom = (Uint8Array as Uint8ArrayConstructor & { fromBase64?: (input: string) => Uint8Array }).fromBase64;
  if (typeof maybeFrom === 'function') return maybeFrom(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
async function digest(value: unknown): Promise<string> {
  return 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalNativeExportJson(value))))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function render(input: NativeRenderRequest): Promise<NativeBrowserResult> {
  try {
    const saved = input.document as unknown as NativeArtifactDocument;
    const resources = new Map(input.resources.map(item => [item.reference.hash, { reference: item.reference, bytes: decodeBase64(item.base64) }]));
    const read = async (reference: ArtifactResourceRef) => {
      const resource = resources.get(reference.hash);
      if (!resource || canonicalNativeExportJson(resource.reference) !== canonicalNativeExportJson(reference)) throw new Error('Renderer resource is outside the fixed manifest.');
      return resource.bytes.slice();
    };
    if (input.kind === 'poster' && saved.kind === 'poster' && input.format !== 'poster') {
      const options: PosterExportOptions = input.format === 'pdf'
        ? { format: 'pdf', pageIds: input.options.pageIds, quality: input.options.quality, ...('confirmIssues' in input.options && input.options.confirmIssues ? { confirmIssues: true } : {}) } as PosterExportOptions
        : input.format === 'svg'
          ? { format: 'svg', pageId: input.options.pageId, ...('transparent' in input.options && input.options.transparent ? { transparent: true } : {}) }
          : {
              format: input.format,
              pageId: input.options.pageId,
              multiplier: input.options.scale as 1 | 2,
              ...(input.format === 'jpeg' ? { quality: input.options.quality } : {}),
              ...(input.format === 'png' && 'transparent' in input.options && input.options.transparent ? { transparent: true } : {}),
            };
      const result = await exportPosterContent(saved.content, read, options);
      if (result.bytes.length > input.maxOutputBytes) throw new Error('Native export exceeded maxOutputBytes.');
      const { bytes, ...metadata } = result;
      let contentInspection: NativeContentInspection | undefined;
      if (input.inspectContent) {
        const empty = structuredClone(saved.content);
        empty.scene.elements = {};
        for (const page of Object.values(empty.scene.pages)) page.childIds = [];
        contentInspection = await inspectNativeContent(bytes, (await exportPosterContent(empty, read, options)).bytes);
      }
      return { ok: true, base64: base64(bytes), ...metadata, ...(contentInspection === undefined ? {} : { contentInspection }), fontSetHash: await digest({ builtinFonts: BUILTIN_FONTS, textRuntime: textRuntime.identity, fontSources: saved.content.scene.schemaVersion === 4 ? saved.content.scene.fontSources : {} }) };
    }
    if (input.kind === 'scene' && saved.kind === 'scene' && input.format !== 'scene') {
      const result = await exportSceneContent(saved.content, read, input.format === 'png' ? { format: 'png', ...input.options } : { format: input.format });
      if (result.bytes.length > input.maxOutputBytes) throw new Error('Native export exceeded maxOutputBytes.');
      const { bytes, ...metadata } = result;
      let contentInspection: NativeContentInspection | undefined;
      if (input.inspectContent && input.format === 'png') {
        const empty = structuredClone(saved.content); empty.scene.nodes = {};
        // Clearing rendered objects must also clear references that become invalid.
        if ('components' in empty.scene) empty.scene.components = {};
        if ('componentFrames' in empty.scene) { empty.scene.componentFrames = {}; empty.scene.joints = {}; empty.scene.fixedInstances = []; }
        if ('clearanceZones' in empty.scene) empty.scene.clearanceZones = [];
        contentInspection = await inspectNativeContent(bytes, (await exportSceneContent(empty, read, { format: 'png', ...input.options })).bytes);
      }
      return { ok: true, base64: base64(bytes), ...metadata, ...(contentInspection === undefined ? {} : { contentInspection }) };
    }
    throw new Error('Native browser export kind or format is unsupported.');
  } catch (error) {
    const structured = error instanceof PosterExportReviewRequiredError || error instanceof PosterTextExportError;
    return { ok: false, code: structured ? error.code : 'native_render_failed',
      message: error instanceof Error ? error.message : String(error), ...(structured || error instanceof SceneExportError ? { details: error.details } : {}) };
  }
}
(window as unknown as { canvasNativeRender: typeof render }).canvasNativeRender = render;
