// First-import adaptation, applied once after extract-upstream.mjs. The final
// manifest records both original and adapted hashes for subsequent review.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const edit = (name, fn) => { const path = resolve(root, 'src', name); writeFileSync(path, fn(readFileSync(path, 'utf8'))); };
for (const name of readdirSync(resolve(root, 'src')).filter(name => /\.tsx?$/.test(name))) edit(name, text => text.replaceAll('HostImplementation', 'PosterEditorHost'));
edit('session.ts', text => {
  text = text.replace(/^import type \{ SValue[^\n]*\n/m, '').replace(/^import type \{ ViewContext[^\n]*\n/m, '').replace(/^import \{ createSBlob[^\n]*\n/m, '')
    .replace(/^import type \{ PosterMergeController[^\n]*\n/m, '').replace(/^import type \{ RecoveryHandoff[^\n]*\n/m, '')
    .replace('assertPosterScene, assertPosterSnapshot,', 'assertPosterScene,')
    .replace('hydratePosterSnapshot as hydrateSnapshot, importNativePoster, materializePosterSnapshot,', 'hydratePosterContent, importNativePoster, materializePosterContent,')
    .replace('sha256Hex, toDraftScene,', 'sha256Hex,').replace('type PosterSnapshot,', 'type PosterContent,');
  const start = text.indexOf('export async function hydratePosterSnapshot');
  const end = text.indexOf('/** One editable scene', start);
  text = text.slice(0, start) + text.slice(end);
  text = text.replaceAll('baseRevisionId: number', 'baseRevisionId: string').replace('#baseRevisionId = 0', "#baseRevisionId = ''")
    .replace('get baseRevisionId(): number', 'get baseRevisionId(): string').replace('set baseRevisionId(value: number)', 'set baseRevisionId(value: string)')
    .replaceAll('versionIdx', 'revisionId').replaceAll('revisionId: number', 'revisionId: string')
    .replace('Number.isSafeInteger(options.baseRevisionId) || options.baseRevisionId < 0', "(typeof options.baseRevisionId === 'string' && options.baseRevisionId.length > 0)")
    .replace("!Number.isSafeInteger(draft.baseRevisionId) || draft.baseRevisionId < 0", "typeof draft.baseRevisionId !== 'string' || !draft.baseRevisionId")
    .replace('let committedVersion: number | null', 'let committedVersion: string | null');
  text = text.replace(/ {2}#recovery: PosterMergeController[^\n]*\n/, '').replace(/ {2}#completedRecoveries:[^\n]*\n/, '').replace(/ {2}#recoveryEpoch[^\n]*\n/, '')
    .replace('  #pending: { snapshot: PosterSnapshot; context: ViewContext } | null = null;', '  #pending: { content: PosterContent; revisionId: string } | null = null;')
    .replace(/ {2}get recoveryController\(\)[^\n]*\n/, '').replace(/ {2}get completedRecoveries\(\)[^\n]*\n/, '')
    .replaceAll('this.#pending.context.viewVersion?.revisionId', 'this.#pending.revisionId')
    .replaceAll('this.#pending?.context.viewVersion?.revisionId', 'this.#pending?.revisionId');
  const saveStart = text.indexOf('        const snapshot = await materializePosterSnapshot');
  const saveEnd = text.indexOf('        this.#savedScene = scene;', saveStart);
  text = text.slice(0, saveStart) + `        const content = await materializePosterContent(scene, bytes, this.host.stageResource, this.#fontAdmission());
        this.#live();
        const committed = await this.host.saveContent(content, { baseRevisionId, editSequence: this.#revision });
        this.#live();
        if (typeof committed.revisionId !== 'string' || !committed.revisionId) throw new Error('宿主返回了无效版本标识。');
        this.baseRevisionId = committed.revisionId;
        committedVersion = committed.revisionId;
` + text.slice(saveEnd);
  const acceptStart = text.indexOf('  async acceptSnapshot(');
  const acceptEnd = text.indexOf('  async exportNative()', acceptStart);
  text = text.slice(0, acceptStart) + `  /** New immutable revisions never replace a dirty local draft. */
  async acceptContent(content: PosterContent, revisionId: string, readOnly = false): Promise<boolean> {
    this.#live();
    this.readOnly = readOnly;
    if (revisionId === this.baseRevisionId) return true;
    this.#invalidatePreview();
    if (this.dirty || this.pendingInput || this.#saving || this.#restoring || this.#draftUnread) {
      this.#pending = { content: clonePoster(content), revisionId };
      this.conflict = true;
      this.status = '正式版本已更新，当前草稿已保留'; this.#notify();
      return false;
    }
    this.#loading = true; this.#notify();
    const revision = this.#revision;
    try {
      const loaded = await hydratePosterContent(content, this.host.resolveResource, this.#fontAdmission());
      this.#live();
      if (revision !== this.#revision || this.dirty || this.pendingInput) throw new Error('加载版本期间草稿发生变化');
      this.#cache = new RetainedDraftCache();
      this.scene = loaded.scene; this.bytes = loaded.assets; this.#savedScene = this.#cache.own(loaded.scene);
      this.baseRevisionId = revisionId;
      this.#formal = { scene: this.#savedScene, bytes: copyBytes(this.bytes), baseRevisionId: revisionId };
      this.#undo = []; this.#redo = []; this.#migrationSource = []; this.#originalDraft = null;
      this.#pending = null; this.conflict = false; this.error = null; this.#revision++;
      this.#budget = this.#formalBudget();
      this.status = readOnly ? '只读' : '已保存';
      return true;
    } catch (error) { this.#fail(error, '版本加载失败，原稿已保留'); throw error; }
    finally { this.#loading = false; this.#notify(); }
  }

` + text.slice(acceptEnd);
  const mergeStart = text.indexOf('  #mergeFrame():');
  const mergeEnd = text.indexOf('  /** Explicit recovery action', mergeStart);
  text = text.slice(0, mergeStart) + text.slice(mergeEnd);
  text = text.replace('this.#recovery?.dispose(); for (const recovery of this.#completedRecoveries) recovery.dispose(); this.#completedRecoveries = []; ', '')
    .replace('state: { dirty }', 'state: { dirty }, editSequence: revision')
    .replace("state: { cleared: true }", "state: { cleared: true }, editSequence: this.#revision")
    .replaceAll('unidocs.poster', 'canvas.poster').replaceAll('unidocs\\.poster', 'canvas\\.poster');
  return text;
});
edit('draft-codec.ts', text => text.replaceAll('baseRevisionId: number', 'baseRevisionId: string')
  .replace('!Number.isSafeInteger(source.baseRevisionId) || (source.baseRevisionId as number) < 0', "typeof source.baseRevisionId !== 'string' || !source.baseRevisionId || source.baseRevisionId.length > 512")
  .replaceAll('unidocs', 'canvas'));
edit('preview-transaction.ts', text => text.replace('baseRevisionId: number', 'baseRevisionId: string'));
edit('capacity-panel.tsx', text => text.replaceAll('application/vnd.unidocs.poster-recovery+zip', 'application/vnd.canvas.poster-recovery+zip'));
edit('editor.tsx', text => {
  text = text.replace("const MergePanel = React.lazy(() => import('./merge-panel.js'));", '')
    .replace('base: number;', 'base: string;')
    .replace('onComment(ids: string[], pageId?: string): Promise<void>', 'onComment?(ids: string[], pageId?: string): Promise<void>; onSelectionChange?(selection: {pageId: string; layerIds: string[]}): void; active?: boolean')
    .replace("s.readOnly || s.loading", "s.readOnly || props.active === false || s.loading")
    .replace(/ {4}\{\(s\.recoveryBlocked \|\| s\.recoveryController[^\n]+\n/, '')
    .replace('    <div className="agent-handoff-bar"', '    {props.onComment && <div className="agent-handoff-bar"')
    .replace('props.onComment([], pageId)', 'props.onComment?.([], pageId)')
    .replace("'批注当前页'}</button></div>", "'批注当前页'}</button></div>}");
  text = text.replace('  const locked = e ?', '  useEffect(() => props.onSelectionChange?.({pageId, layerIds: selected}), [pageId, selected, props.onSelectionChange]);\n  const locked = e ?');
  text = text.replace("window.addEventListener('copy', copy); window.addEventListener('cut', copy); window.addEventListener('paste', onPaste);", "const root = props.host.eventRoot(); if (!root || props.active === false) return; root.addEventListener('copy', copy); root.addEventListener('cut', copy); root.addEventListener('paste', onPaste);")
    .replaceAll("window.removeEventListener('copy', copy)", "root.removeEventListener('copy', copy)").replaceAll("window.removeEventListener('cut', copy)", "root.removeEventListener('cut', copy)").replaceAll("window.removeEventListener('paste', onPaste)", "root.removeEventListener('paste', onPaste)")
    .replace("window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);", "const root = props.host.eventRoot(); if (!root || props.active === false) return; root.addEventListener('keydown', key); return () => root.removeEventListener('keydown', key);")
    .replace('const key = (event: KeyboardEvent) => {', 'const key = (event: KeyboardEvent) => {\n      if (!props.host.ownsKeyboard(event)) return;')
    .replace('const copy = (event: ClipboardEvent) => {', 'const copy = (event: ClipboardEvent) => {\n      if (!props.host.ownsKeyboard(event)) return;')
    .replace('const onPaste = (event: ClipboardEvent) => {', 'const onPaste = (event: ClipboardEvent) => {\n      if (!props.host.ownsKeyboard(event)) return;');
  return text.replace('const dismissResources = () => { if (window.innerWidth <= 980)', 'const dismissResources = () => { if ((props.host.eventRoot()?.clientWidth ?? 1200) <= 980)');
});
edit('use-viewport-camera.ts', text => text.replace("if (blocked || event.isComposing", "if (!viewport.current?.closest('.canvas-poster-editor')?.contains(event.target as Node) || blocked || event.isComposing"));
edit('photo-library.ts', text => {
  text = text.replace("import manifest from '../assets/photos/manifest.json'", "import manifest from '@societas/poster-core/assets/photos/manifest.json'");
  text = "import { readBuiltinPhoto } from './builtin-assets.js';\n" + text;
  const a = text.indexOf('      // Failed module evaluations');
  const b = text.indexOf('      return verifyBuiltinPhoto', a);
  return text.slice(0, a) + '      const bytes = await readBuiltinPhoto(resource.id);\n' + text.slice(b);
});
edit('v4-text-resources.ts', text => {
  text = "import { readBuiltinRuntime } from './builtin-assets.js';\n" + text;
  text = text.replace("from '../../doctype-poster/assets/text-runtime/manifest.json'", "from '@societas/poster-core/assets/text-runtime/manifest.json'")
    .replace(',retry=0,readyVersion=0', ',readyVersion=0')
    .replace(/ {4}const path=`[^\n]+\n/, '')
    .replace(/ {6}const transported=await import[^\n]+\n/, '')
    .replace(/ {6}if\(!transported.modules[^\n]+\n/, '')
    .replace(/ {8}const base64=transported.modules[^\n]+\n/, '')
    .replace(/ {8}if\(typeof base64[^\n]+\n/, '')
    .replace(/ {8}const bytes=Uint8Array.from\(atob\(base64\)[^\n]+\n/, '        const bytes = await readBuiltinRuntime(record.id);\n')
    .replace('engineLoad=undefined;retry++;', 'engineLoad=undefined;');
  return text;
});
edit('font-resources.ts', text => {
  text = text.replace("import { Inflate } from 'fflate';\n", '').replace("import decompress from 'brotli/decompress.js';\n", '').replace(/^import builtinTransport[^\n]+\n/m, '')
    .replace(/^interface FontModule[^\n]+\n/m, '').replace(/^const MAX_FONT_BYTES[^\n]+\n/m, '').replace(/^class FontIntegrityError[^\n]+\n/m, '')
    .replace(/^const sourceRetries[^\n]+\n/m, '');
  text = "import { readBuiltinFont, bytesBase64 } from './builtin-assets.js';\nimport coverage from './builtin-font-coverage.json' with {type:'json'};\n" + text;
  const a = text.indexOf('async function decodeFontModule'); const b = text.indexOf('function loadSource', a);
  text = text.slice(0, a) + text.slice(b);
  const c = text.indexOf('    const retry ='); const d = text.indexOf('      const digest =', c);
  text = text.slice(0, c) + `    const pending = (async (): Promise<FontSource> => {
      const bytes = await readBuiltinFont(fontId), base64 = bytesBase64(bytes);
` + text.slice(d);
  text = text.replace('new Set<number>(module.characters)', "new Set<number>((coverage as Record<string, number[]>)[font.digest])")
    .replace('sourceLoads.delete(key); sourceRetries.set(key, retry + 1);', 'sourceLoads.delete(key);');
  return text;
});
edit('template-cover.tsx', () => `import React, { useMemo } from 'react';
import { instantiateTemplate, type POSTER_TEMPLATES } from '@societas/poster-core';
import { PagePreview } from './page-preview.js';
/** Covers use the same scene, photographs and deterministic text renderer as export. */
export function TemplateCover({template, width, retryKey}: {template: typeof POSTER_TEMPLATES[number]; width: number; retryKey?: boolean}) {
  const scene = useMemo(() => instantiateTemplate(template.id, 4), [template.id]);
  return <PagePreview scene={scene} templateId={template.id} width={width} retryKey={retryKey}/>;
}
`);
for (const file of ['scripts/extract-upstream.mjs', 'provenance/source-manifest.json']) {
  const path = resolve(root, file); writeFileSync(path, readFileSync(path, 'utf8').replace('https://github.com/jiaxie-code/poster', 'https://github.com/Xiejiayun/poster.git'));
}
console.log('Adapted Canvas host, revision identity, scoped interaction/CSS and static asset loading');
