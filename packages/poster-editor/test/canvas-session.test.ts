import {afterEach, describe, expect, it, vi} from 'vitest';
import {applyOperations, initialPosterScene, elementBase, exportNativePoster, migratePosterElementToV4, sha256Hex, type PosterContent, type PosterResourceRef} from '@societas/poster-core';
import {PosterSession, formatPosterRevision} from '../src/session.js';
import {previewPixelRatio} from '../src/page-preview.js';
import {PREVIEW_CACHE_LIMITS} from '../src/page-preview-cache.js';
import {pageResourceKey} from '../src/page-resources.js';
import {decodeDraft} from '../src/draft-codec.js';
import type {PosterEditorHost, StoredDraft} from '../src/host.js';
import {projectDraftContent, readResourcesFromDraft, resourceKey} from '../src/draft-projection.js';

const sessions: PosterSession[] = [];
afterEach(() => {for (const session of sessions) session.dispose(); sessions.length = 0;});
function deferred<T>() {let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((accept, fail) => {resolve = accept; reject = fail;}); return {promise, resolve, reject};}
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==', 'base64'));
function fixture() {
  let draft: StoredDraft | null = null;
  const host: PosterEditorHost = {
    resolveResource: async () => {throw new Error('Unexpected resource read');},
    stageResource: async request => ({kind: 'canvas-resource', hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: request.bytes.length}),
    saveContent: vi.fn(async () => ({revisionId: 'revision-next'})),
    saveDraft: vi.fn(async value => {draft = {...value, bytes: value.bytes.slice(0)};}), loadDraft: async () => draft,
    download: vi.fn(async () => {}), eventRoot: () => null, ownsKeyboard: () => true,
  };
  const scene = applyOperations(initialPosterScene(4), [{type: 'addElement', pageId: 'page-1', elementId: 'title', element: migratePosterElementToV4({
    ...elementBase('Title', 400, 100, 20, 20), type: 'text', text: 'Original', fontId: 'noto-regular', fontSize: 24, fill: '#112233', lineHeight: 1.2, letterSpacing: 0, align: 'left', verticalAlign: 'top',
  })}]);
  const create = (baseRevisionId = 'revision-base') => {const session = new PosterSession({scene, host, baseRevisionId}); sessions.push(session); return session;};
  return {host, scene, create, getDraft: () => draft, setDraft: (value: StoredDraft) => {draft = value;}};
}
const rename = (session: PosterSession, name: string) => session.apply([{type: 'renamePage', pageId: 'page-1', name}]);

describe('Canvas placement session boundary', () => {
  it('uses the exact immutable revision in CAS, while edits B survive save A', async () => {
    const f = fixture(), session = f.create(), commit = deferred<{revisionId: string}>();
    vi.mocked(f.host.saveContent).mockImplementation(() => commit.promise);
    rename(session, 'Saved A'); const saving = session.save();
    await vi.waitFor(() => expect(f.host.saveContent).toHaveBeenCalledOnce());
    const [content, context] = vi.mocked(f.host.saveContent).mock.calls[0];
    expect(context).toEqual({baseRevisionId: 'revision-base', editSequence: 1});
    expect(content.scene.pages['page-1'].name).toBe('Saved A');
    rename(session, 'Draft B'); commit.resolve({revisionId: 'revision-authoritative-A'}); await saving;
    expect(session.baseRevisionId).toBe('revision-authoritative-A'); expect(session.dirty).toBe(true);
    const restored = decodeDraft(new Uint8Array(f.getDraft()!.bytes));
    expect(restored.state.savedScene.pages['page-1'].name).toBe('Saved A');
    expect(restored.state.scene.pages['page-1'].name).toBe('Draft B');
    expect(f.getDraft()!.baseRevisionId).toBe('revision-authoritative-A');
  });
  it('restores dirty scene and local undo without creating a formal version', async () => {
    const f = fixture(), first = f.create(); rename(first, '中文第二页'); await first.flushDraft();
    const second = f.create(); await second.restoreDraft();
    expect(second.scene.pages['page-1'].name).toBe('中文第二页'); expect(second.canUndo).toBe(true);
    second.undo(); expect(second.scene).toEqual(f.scene); second.redo(); expect(second.scene.pages['page-1'].name).toBe('中文第二页');
    expect(f.host.saveContent).not.toHaveBeenCalled();
  });
  it('never replaces dirty content or an IME transaction with a foreign revision', async () => {
    const f = fixture(), session = f.create(); rename(session, 'local');
    const incoming: PosterContent = {format: 'canvas-poster/1', scene: applyOperations(f.scene, [{type: 'renamePage', pageId: 'page-1', name: 'remote'}]), resources: {}};
    expect(await session.acceptContent(incoming, 'remote-revision')).toBe(false);
    expect(session.scene.pages['page-1'].name).toBe('local'); expect(session.conflict).toBe(true);
    await expect(session.save()).rejects.toThrow(/版本/); expect(f.host.saveContent).not.toHaveBeenCalled();
    const composing = f.create(); composing.pendingInput = true;
    expect(await composing.acceptContent(incoming, 'remote-revision')).toBe(false);
    expect(composing.scene).toEqual(f.scene);
  });
  it('isolates two placements and rejects preview capabilities from another session', () => {
    const f = fixture(), a = f.create(), b = f.create(); const preview = a.captureScenePreview();
    expect(b.isScenePreviewCurrent(preview.basis)).toBe(false);
    rename(a, 'A'); expect(b.scene).toEqual(f.scene); expect(b.canUndo).toBe(false);
    expect(a.isScenePreviewCurrent(preview.basis)).toBe(false);
  });
  it('retains recoverable original bytes when a draft is malformed', async () => {
    const f = fixture(); f.setDraft({baseRevisionId: 'revision-base', format: 'canvas.poster.draft/v4', bytes: new Uint8Array([0, 1, 2]).buffer, state: {dirty: true}});
    const session = f.create(); await expect(session.restoreDraft()).rejects.toThrow();
    await expect(session.flushDraft()).rejects.toThrow(/原草稿/);
    expect(() => session.captureDraft()).toThrow(/原草稿/);
    expect(new Uint8Array((await session.exportOriginalDraft()).bytes)).toEqual(new Uint8Array([0, 1, 2]));
    expect(f.host.saveDraft).not.toHaveBeenCalled();
  });
  it('a failed draft write rejects its caller but does not poison later journal writes', async () => {
    const f = fixture(), session = f.create(); vi.mocked(f.host.saveDraft).mockRejectedValueOnce(new Error('quota exceeded'));
    rename(session, 'first'); await expect(session.flushDraft()).rejects.toThrow('quota exceeded');
    rename(session, 'second'); await session.flushDraft();
    expect(decodeDraft(new Uint8Array(f.getDraft()!.bytes)).state.scene.pages['page-1'].name).toBe('second');
  });
  it('native import roundtrip remains editable and is one undo operation', async () => {
    const f = fixture(), session = f.create(), changed = applyOperations(f.scene, [{type: 'renamePage', pageId: 'page-1', name: 'Native 中文'}]);
    await session.importNative(await exportNativePoster(changed, {}));
    expect(session.scene.pages['page-1'].name).toBe('Native 中文'); session.undo(); expect(session.scene).toEqual(f.scene);
  });
  it('synchronous unload capture includes the most recent logical operation', () => {
    const f = fixture(), session = f.create(); rename(session, 'Just typed');
    const captured = session.captureDraft(); expect(captured.baseRevisionId).toBe('revision-base'); expect(captured.editSequence).toBe(1);
    expect(decodeDraft(captured.bytes).state.scene.pages['page-1'].name).toBe('Just typed');
  });
  it('journals a new offline image losslessly, restores it, and only stages on an online save', async () => {
    const f = fixture(), first = f.create(), references = new Map<string, PosterResourceRef>();
    let online = false, projected: PosterContent | null = null;
    f.host.stageResource = vi.fn(async request => {
      if (!online) throw new Error('offline');
      const ref: PosterResourceRef = {kind: 'canvas-resource', hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: request.bytes.length};
      references.set(resourceKey(ref), ref); return ref;
    });
    f.host.saveDraft = vi.fn(async draft => {
      const decoded = decodeDraft(new Uint8Array(draft.bytes));
      projected = await projectDraftContent(decoded.state.scene, decoded.bytes, references);
      f.setDraft({...draft, bytes: draft.bytes.slice(0)});
    });
    const preview = first.captureScenePreview();
    preview.scene.assets.offline = {byteLength: png.length, width: 1, height: 1, mediaType: 'image/png'};
    await first.applyResourceScenePreview(preview.basis, applyOperations(preview.scene, [{type: 'addElement', pageId: 'page-1', elementId: 'offline-image', element: {
      ...elementBase('offline.png', 100, 100), blendMode: 'normal', type: 'image', assetId: 'offline', fit: 'contain', crop: {x: 0, y: 0, width: 1, height: 1},
    }}]), {offline: png});
    await first.flushDraft();
    expect(projected).toBeNull(); expect(f.host.stageResource).not.toHaveBeenCalled();
    expect(decodeDraft(new Uint8Array(f.getDraft()!.bytes)).bytes.offline).toEqual(png);
    await expect(first.save()).rejects.toThrow('offline'); expect(f.host.saveContent).not.toHaveBeenCalled();
    first.dispose();
    const reopened = f.create(); await reopened.restoreDraft();
    expect(reopened.scene.elements['offline-image'].name).toBe('offline.png'); expect(reopened.bytes.offline).toEqual(png);
    expect(reopened.canUndo).toBe(true); expect(reopened.dirty).toBe(true);
    online = true; await reopened.save();
    expect(f.host.saveContent).toHaveBeenCalledOnce(); expect(reopened.dirty).toBe(false);
    expect(projected).not.toBeNull(); expect(projected!.resources.offline.hash).toMatch(/^sha256:/);
    const deniedRead = vi.fn(async () => {throw new Error('resource unavailable');});
    const reader = await readResourcesFromDraft(projected!, reopened.captureDraft().bytes, deniedRead);
    const reference = projected!.resources.offline;
    expect(await reader(reference)).toEqual(png); expect(deniedRead).not.toHaveBeenCalled();
    // Neither another digest nor metadata can borrow the draft's cached identity.
    await expect(reader({...reference, hash: `sha256:${'0'.repeat(64)}`})).rejects.toThrow('resource unavailable');
    await expect(reader({...reference, mediaType: 'image/jpeg'})).rejects.toThrow('resource unavailable');
    const unlisted = await readResourcesFromDraft({format: 'canvas-poster/1', scene: f.scene, resources: {}}, reopened.captureDraft().bytes, deniedRead);
    await expect(unlisted(reference)).rejects.toThrow('resource unavailable');
  });
  it('read-only recovery captures the supplied dirty draft without writing it', async () => {
    const f = fixture(), first = f.create(); rename(first, 'Read-only local recovery'); await first.flushDraft();
    vi.mocked(f.host.saveDraft).mockClear();
    const readonly = new PosterSession({scene: f.scene, host: f.host, baseRevisionId: 'revision-base', readOnly: true}); sessions.push(readonly);
    await readonly.restoreDraft();
    expect(decodeDraft(readonly.captureDraft().bytes).state.scene.pages['page-1'].name).toBe('Read-only local recovery');
    expect(readonly.readOnly).toBe(true); expect(readonly.dirty).toBe(true); expect(readonly.canUndo).toBe(false);
    await readonly.flushDraft(); expect(f.host.saveDraft).not.toHaveBeenCalled(); expect(f.host.saveContent).not.toHaveBeenCalled();
  });
  it.each(['old-first', 'new-first', 'new-fails'] as const)('only the newest incoming revision can publish (%s)', async order => {
    const f = fixture(), session = f.create(), older = deferred<Uint8Array>(), newer = deferred<Uint8Array>();
    const incoming = (name: string): PosterContent => {
      const scene = applyOperations(f.scene, [{type: 'renamePage', pageId: 'page-1', name}]);
      scene.assets.photo = {mediaType: 'image/png', byteLength: png.length, width: 1, height: 1};
      return {format: 'canvas-poster/1', scene, resources: {photo: reference}};
    };
    const reference: PosterResourceRef = {kind: 'canvas-resource', mediaType: 'image/png', sizeBytes: png.length, hash: `sha256:${await sha256Hex(png)}`};
    f.host.resolveResource = vi.fn().mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);
    const oldRequest = session.acceptContent(incoming('older'), 'revision-older');
    const newRequest = session.acceptContent(incoming('newer'), 'revision-newer');
    if (order === 'old-first') {
      older.resolve(png); expect(await oldRequest).toBe(false); expect(session.loading).toBe(true); expect(session.baseRevisionId).toBe('revision-base');
      newer.resolve(png); expect(await newRequest).toBe(true);
    } else if (order === 'new-first') {
      newer.resolve(png); expect(await newRequest).toBe(true); older.resolve(png); expect(await oldRequest).toBe(false);
    } else {
      newer.reject(new Error('latest read unavailable')); await expect(newRequest).rejects.toThrow('latest read unavailable');
      older.resolve(png); expect(await oldRequest).toBe(false);
      expect(session.baseRevisionId).toBe('revision-base'); expect(session.error).toBe('latest read unavailable'); expect(session.loading).toBe(false); return;
    }
    expect(session.baseRevisionId).toBe('revision-newer'); expect(session.scene.pages['page-1'].name).toBe('newer'); expect(session.loading).toBe(false);
  });
  it('defers exact ZIP encoding until flushDraft and supplies direct scene/resources for projection', async () => {
    const f = fixture(), session = f.create();
    rename(session, 'Deferred Zip');
    expect(session.budgetUsage.draftBytesExact).toBe(false);
    await session.flushDraft();
    expect(session.budgetUsage.draftBytesExact).toBe(true);
    const saved = vi.mocked(f.host.saveDraft).mock.calls.at(-1)?.[0];
    expect(saved?.scene?.pages['page-1']?.name).toBe('Deferred Zip');
    expect(saved?.resources).toBeDefined();
    expect(decodeDraft(new Uint8Array(saved!.bytes)).state.scene.pages['page-1'].name).toBe('Deferred Zip');
  });
  it('formats 36-char UUID revision IDs compactly while preserving short version strings', async () => {
    expect(formatPosterRevision('1')).toBe('v1');
    expect(formatPosterRevision('v2')).toBe('v2');
    expect(formatPosterRevision('revision-base')).toBe('vrevision-base');
    expect(formatPosterRevision('550e8400-e29b-41d4-a716-446655440000')).toBe('#550e8400');

    const f = fixture();
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const nextUuid = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
    vi.mocked(f.host.saveContent).mockResolvedValueOnce({revisionId: nextUuid});
    const session = f.create(uuid);
    rename(session, 'Edited');
    session.undo();
    expect(session.status).toBe('已保存为 #550e8400');
    session.redo();
    await session.save();
    expect(session.status).toBe('已保存为 #9b1deb4d');
  });
  it('tracks session revision and committed scene equality for lightweight local-edit staleness checks', () => {
    const f = fixture(), session = f.create();
    const initialRev = session.revision;
    const snapshot = structuredClone(session.scene);
    expect(session.sameCommittedScene(snapshot)).toBe(true);
    rename(session, 'Changed');
    expect(session.revision).toBeGreaterThan(initialRev);
    expect(session.sameCommittedScene(snapshot)).toBe(false);
    session.undo();
    expect(session.sameCommittedScene(snapshot)).toBe(true);
  });
  it('caps previewPixelRatio so output pixels never exceed the 4M preview cache limit', () => {
    expect(previewPixelRatio(280, 360)).toBe(2);
    const modalWidth = 1200, modalHeight = 2134;
    const ratio = previewPixelRatio(modalWidth, modalHeight);
    expect(ratio).toBeLessThan(2);
    expect(ratio).toBeGreaterThan(1);
    expect(Math.ceil(modalWidth * ratio) * Math.ceil(modalHeight * ratio)).toBeLessThanOrEqual(PREVIEW_CACHE_LIMITS.outputPixels);
  });
  it('keeps v4 text pageResourceKey stable across pure transform/opacity/unrelated-font changes', () => {
    const f = fixture();
    const baseKey = pageResourceKey(f.scene, {}, 'page-1');
    const moved = applyOperations(f.scene, [
      {type: 'setTransform', elementId: 'title', transform: [1, 0, 0, 1, 180, 260]},
      {type: 'updateStyle', elementId: 'title', patch: {opacity: 0.65}},
    ]);
    moved.fonts['extra-unused-font'] = {...moved.fonts['noto-regular'], family: 'DM Sans'};
    expect(pageResourceKey(moved, {}, 'page-1')).toBe(baseKey);
    const resized = applyOperations(f.scene, [{type: 'updateStyle', elementId: 'title', patch: {width: 480}}]);
    expect(pageResourceKey(resized, {}, 'page-1')).not.toBe(baseKey);
  });
});
