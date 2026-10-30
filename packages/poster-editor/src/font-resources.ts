import { readBuiltinFont, bytesBase64 } from './builtin-assets.js';
import coverage from './builtin-font-coverage.json' with {type:'json'};
import { visiblePageElements } from '@societas/poster-core';
export { visiblePageElements };
export type { VisiblePageElement } from '@societas/poster-core';
import { BUILTIN_FONTS, fontFallbackId, type PosterDraftScene, type VisiblePageElement } from '@societas/poster-core';
import type { LegacyText as TextElement } from './legacy-types.js';
import { BUILTIN_FONT_ASSETS } from './font-assets.js';

interface FontSource { bytes: Uint8Array<ArrayBuffer>; base64: string; characters: ReadonlySet<number> }
export interface PreparedPageFonts { fontIds: ReadonlySet<string>; readyVersion: number }

// The eight immutable identities share seven byte modules. Keep byte decoding,
// verification and character coverage shared while loading each explicit weight.
const sourceLoads = new Map<string, Promise<FontSource>>();
const fontLoads = new Map<string, Promise<void>>();
const loadedFonts = new Map<string, FontSource>();
const fontSources = new Map<string, string>();
let readyVersion = 0;

export function embeddedFontSources(): ReadonlyMap<string, string> { return fontSources; }
export function fontReadyVersion(): number { return readyVersion; }
/** Shared v4 engine input: verified original source bytes, without installing a FontFace. */
export async function readBuiltinFontBytes(fontId: string): Promise<Uint8Array<ArrayBuffer>> {
  return Uint8Array.from((await loadSource(fontId)).bytes);
}

function loadSource(fontId: string): Promise<FontSource> {
  const font = BUILTIN_FONTS[fontId], asset = BUILTIN_FONT_ASSETS[fontId];
  if (!font || !asset) throw new Error(`未知内置字体：${fontId}`);
  const key = `${asset.module}:${font.digest}`;
  let load = sourceLoads.get(key);
  if (!load) {
    const pending = (async (): Promise<FontSource> => {
      const bytes = await readBuiltinFont(fontId), base64 = bytesBase64(bytes);
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
      if (digest !== font.digest) throw new Error(`内置字体校验失败：${font.family}，请重新构建 View`);
      return { bytes, base64, characters: new Set<number>((coverage as Record<string, number[]>)[font.digest]) };
    })();
    const tracked = pending.catch(error => {
      if (sourceLoads.get(key) === tracked) { sourceLoads.delete(key); }
      throw error;
    });
    sourceLoads.set(key, tracked); load = tracked;
  }
  return load;
}

function loadFont(fontId: string): Promise<void> {
  let load = fontLoads.get(fontId);
  if (!load) {
    const pending = (async () => {
      const source = await loadSource(fontId), font = BUILTIN_FONTS[fontId];
      const face = await new FontFace(font.family, source.bytes.buffer, { weight: String(font.weight), style: font.style }).load();
      document.fonts.add(face);
      loadedFonts.set(fontId, source); fontSources.set(fontId, source.base64); readyVersion++;
    })();
    const tracked = pending.catch(error => { if (fontLoads.get(fontId) === tracked) fontLoads.delete(fontId); throw error; });
    fontLoads.set(fontId, tracked); load = tracked;
  }
  return load;
}

function needsFallback(element: TextElement, covered: ReadonlySet<number>): boolean {
  return [...element.text].some(character => !/\s/u.test(character) && !covered.has(character.codePointAt(0)!));
}

/** The primary must be ready before its character coverage can select a fallback. */
export function textFontIds(element: TextElement): string[] {
  const fallbackId = fontFallbackId(element.fontId), source = loadedFonts.get(element.fontId);
  if (!source) throw new Error('请先等待内置字体加载完成');
  return fallbackId !== element.fontId && needsFallback(element, source.characters) ? [element.fontId, fallbackId] : [element.fontId];
}

export function textFontsReady(element: TextElement): boolean {
  return loadedFonts.has(element.fontId) && textFontIds(element).every(id => loadedFonts.has(id));
}

export function missingTextGlyphs(element: TextElement): string[] {
  if (!textFontsReady(element)) throw new Error('字体尚未就绪，暂时无法完成浏览器文字检查');
  const sources = textFontIds(element).map(id => loadedFonts.get(id)!);
  return [...new Set([...element.text].filter(character => !/\s/u.test(character) && !sources.some(source => source.characters.has(character.codePointAt(0)!))))];
}

function usedFontIds(elements: readonly VisiblePageElement[]): Set<string> {
  const result = new Set<string>();
  for (const { element } of elements) {
    if (element.type === 'text' && !('defaultStyle' in element)) textFontIds(element).forEach(id => result.add(id));
    if (element.type === 'image' && !element.assetId) result.add('noto-regular');
  }
  return result;
}

export function pageFontIds(scene: PosterDraftScene, pageId: string): Set<string> { return usedFontIds(visiblePageElements(scene, pageId)); }

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('字体加载已取消', 'AbortError');
}

/** Cancellation belongs to the waiter; other pages can still use the shared load. */
async function waitForFonts(fontIds: Iterable<string>, signal?: AbortSignal): Promise<void> {
  checkAborted(signal);
  const loading = Promise.all([...fontIds].map(loadFont));
  if (!signal) { await loading; return; }
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(new DOMException('字体加载已取消', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    void loading.then(() => { signal.removeEventListener('abort', abort); resolve(); }, error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
  checkAborted(signal);
}

export async function preparePageFonts(scene: PosterDraftScene, pageId?: string, options: { signal?: AbortSignal } = {}): Promise<PreparedPageFonts> {
  checkAborted(options.signal);
  if (scene.schemaVersion === 4) throw new Error('v4 字体必须通过共享文字排版资源准备');
  const elements = visiblePageElements(scene, pageId), primary = new Set<string>();
  for (const { element } of elements) {
    if (element.type === 'text' && !('defaultStyle' in element)) primary.add(element.fontId);
    if (element.type === 'image' && !element.assetId) primary.add('noto-regular');
  }
  await waitForFonts(primary, options.signal);
  const fontIds = usedFontIds(elements);
  await waitForFonts(fontIds, options.signal);
  return { fontIds, readyVersion };
}

/** Explicit all-font preparation remains available for full-catalog verification. */
export async function prepareFonts(): Promise<void> { await waitForFonts(Object.keys(BUILTIN_FONTS)); }
