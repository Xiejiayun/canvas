import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {unzipSync} from 'fflate';
import {applyOperations, cloneDocument, createAssetImport, createDeskDocument, createEmptyDocument, decodeDraft, exportNative, importNative, ownBuffer, SCENE_LIMITS, type SceneDocument} from '@societas/scene-core';
import {SceneSession} from '../src/session.js';
import {bytesBase64, readEnvelope} from '../src/draft-envelope.js';
import type {SceneContext, SceneEditorDraft, SceneEditorHost, SceneResourceRef} from '../src/host.js';
import {makeGlb, triangleFixture} from './glb-fixtures.js';

const bytes = new Uint8Array(readFileSync(new URL('./fixtures/hierarchy-box.glb', import.meta.url)));
const context: SceneContext = {placementId: 'placement-a', revisionId: 'revision-a', readOnly: false, title: 'Scene'};
const sessions: SceneSession[] = [];
function deferred<T>() {let resolve!: (value: T) => void; const promise = new Promise<T>(done => {resolve = done;}); return {promise, resolve};}
function fixture(document: SceneDocument = createEmptyDocument(), options: {context?: SceneContext; draft?: SceneEditorDraft} = {}) {
  const resources = new Map<string, Uint8Array>();
  const host: SceneEditorHost = {
    resolveResource: vi.fn(async reference => {const result = resources.get(reference.hash); if (!result) throw new Error('test resource offline'); return result.slice();}),
    stageResource: vi.fn(async request => {const ref: SceneResourceRef = {kind: 'canvas-resource', hash: `sha256:${request.sha256}`, sizeBytes: request.bytes.length, mediaType: request.asset.contentType}; resources.set(ref.hash, request.bytes.slice()); return ref;}),
    saveContent: vi.fn(async () => ({revisionId: 'revision-b'})), saveDraft: vi.fn(async () => {}), download: vi.fn(async () => {}),
    selectMarker: vi.fn(async () => {}), eventRoot: () => null, ownsKeyboard: () => false,
  };
  const session = new SceneSession(host, options.context ?? context, document, {initialDraft: options.draft}); sessions.push(session);
  return {session, host, resources};
}
function file(data: Uint8Array = bytes, name = 'hierarchy.glb') {return new File([ownBuffer(data)], name);}
function firstId(document: SceneDocument) {return Object.keys(document.scene.nodes)[0]!;}
function rename(session: SceneSession, name: string) {session.apply([{type: 'updateNode', id: firstId(session.state.document), patch: {name}}]);}
afterEach(() => {for (const session of sessions.splice(0)) session.dispose(); vi.useRealTimers(); vi.restoreAllMocks();});

describe('Canvas native Scene session', () => {
  it('retains immutable undo and redo snapshots when saving has no asset references to promote', async () => {
    const {session, host} = fixture(createDeskDocument()), original = session.state.document;
    rename(session, 'First edit'); rename(session, 'Future edit'); const future = session.state.document;
    session.undo(); await session.save(); expect(host.stageResource).not.toHaveBeenCalled();
    session.undo(); expect(session.state.document).toBe(original);
    session.redo(); expect(session.state.dirty).toBe(false);
    session.redo(); expect(session.state.document).toBe(future); expect(session.state.dirty).toBe(true);
  });
  it('promotes only affected history snapshots and preserves asset references through undo and redo', async () => {
    const {session, host} = fixture(createDeskDocument()), original = session.state.document;
    await session.importFile(file()); const imported = session.state.document;
    rename(session, 'First edit'); rename(session, 'Future edit'); const future = session.state.document;
    session.undo(); await session.save(); expect(host.stageResource).toHaveBeenCalledOnce();
    const asset = Object.values(imported.scene.assets)[0]!;
    expect(asset.blob).toBeNull(); expect(Object.values(future.scene.assets)[0]!.blob).toBeNull();
    session.undo(); expect(session.state.document).not.toBe(imported);
    expect(Object.values(session.state.document.scene.assets)[0]!.blob?.hash).toBe(`sha256:${asset.sha256}`);
    session.undo(); expect(session.state.document).toBe(original);
    session.redo(); session.redo(); expect(session.state.dirty).toBe(false); session.redo();
    expect(session.state.document.scene.nodes).toEqual(future.scene.nodes);
    expect(Object.values(session.state.document.scene.assets)[0]!.blob?.hash).toBe(`sha256:${asset.sha256}`);
    expect(await session.readAsset(asset.sha256)).toEqual(bytes);
  });
  it.each(['archive', 'palette'] as const)('loads an asset template from %s with fresh identities and retains undo and reload', async kind => {
    const imported = await createAssetImport(bytes, 'furniture.glb');
    const source = applyOperations(createDeskDocument(), [imported.operation]).document;
    const archive = await exportNative(source, async () => bytes);
    const read = async () => kind === 'archive' ? archive : {archive, sceneJson: unzipSync(archive)['scene.json']!};
    const {session} = fixture(); await session.templateFromArchive(read);
    const first = session.state.document, ids = Object.keys(first.scene.nodes);
    expect(ids.some(id => source.scene.nodes[id])).toBe(false);
    expect(Object.keys(first.scene.materials).some(id => source.scene.materials[id])).toBe(false);
    expect(Object.keys(first.scene.assets).some(id => source.scene.assets[id])).toBe(false);
    for (const node of Object.values(first.scene.nodes)) {
      if (node.parentId) expect(first.scene.nodes[node.parentId]).toBeDefined();
      if (node.kind === 'asset-node') expect(first.scene.nodes[node.instanceId]?.kind).toBe('asset-instance');
    }
    expect(await session.readAsset(imported.operation.asset.sha256)).toEqual(bytes);
    session.undo(); expect(Object.keys(session.state.document.scene.nodes)).toHaveLength(0);
    session.redo(); expect(session.state.document).toBe(first);
    session.apply([{type: 'delete', ids: ids.filter(id => !first.scene.nodes[id]!.parentId)}]);
    await session.templateFromArchive(read);
    expect(Object.keys(session.state.document.scene.nodes).some(id => ids.includes(id))).toBe(false);
    expect(session.state.document.scene.retiredNodeIds).toEqual(expect.arrayContaining(ids));
  });
  it('upgrades to complete modeling as an undoable draft and preserves the formal legacy base', async () => {
    const legacy = createDeskDocument(), {session, host} = fixture(legacy);
    session.upgradeToLatest(); expect(session.state.document.version).toBe(10); expect(session.profile).toBe('space');
    expect(session.state.document.scene.nodes).toEqual(legacy.scene.nodes); expect(host.saveContent).not.toHaveBeenCalled();
    session.undo(); expect(session.state.document).toEqual(legacy); session.redo();
    const draft = session.captureDraft(), reopened = fixture(legacy, {draft}); await reopened.session.restoreDraft();
    expect(reopened.session.state.document).toEqual(session.state.document); expect(reopened.session.profile).toBe('space');
    await reopened.session.save(); expect(reopened.session.state.baseRevisionId).toBe('revision-b');
    expect(vi.mocked(reopened.host.saveContent).mock.calls[0]![0].version).toBe(10);
    reopened.session.undo(); expect(reopened.session.state.document).toEqual(legacy);
  });
  it('keeps unapplied forms pending after a field blur and refuses object switching', async () => {
    const {session, host} = fixture(createDeskDocument()), owner = {}, ids = Object.keys(session.state.document.scene.nodes);
    session.select([ids[0]!]); session.setPendingForm(owner, true); session.pendingInput = true; session.pendingInput = false;
    expect(session.pendingInput).toBe(true); session.select([ids[1]!]); expect(session.state.selected).toEqual([ids[0]]);
    await expect(session.save()).rejects.toThrow('完成输入'); expect(() => session.captureDraft()).toThrow('完成输入');
    expect(host.saveContent).not.toHaveBeenCalled(); session.setPendingForm(owner, false); expect(session.pendingInput).toBe(false);
    session.select([ids[1]!]); expect(session.state.selected).toEqual([ids[1]]);
  });
  it('keeps gesturePending active across field blur until the 3D transform gesture ends', async () => {
    vi.useFakeTimers();
    const {session, host} = fixture(createDeskDocument());
    rename(session, '拖动前重命名');
    session.pendingInput = true;
    session.setGesturePending(true);
    // Blurring an active text/number input when clicking <canvas> clears fieldPending,
    // but must never clear pendingInput while a TransformControls gesture is active.
    session.pendingInput = false;
    expect(session.pendingInput).toBe(true);
    await expect(session.save()).rejects.toThrow('完成输入');
    expect(() => session.captureDraft()).toThrow('完成输入');
    expect(session.acceptExternal(createEmptyDocument(), {...context, revisionId: 'remote-during-drag'})).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.saveDraft).not.toHaveBeenCalled();
    session.setGesturePending(false);
    expect(session.pendingInput).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(host.saveDraft).toHaveBeenCalledTimes(1);
  });
  it('suspends writes after an unsupported external contract and resumes only on a valid context', () => {
    const {session} = fixture(createDeskDocument()), original = session.state.document;
    expect(() => session.acceptExternal({...original, version: 99} as unknown as SceneDocument, context)).toThrow();
    expect(session.state.readOnly).toBe(true); expect(session.state.document).toBe(original);
    expect(() => session.upgradeToLatest()).toThrow();
    session.acceptExternal(original, context); expect(session.state.readOnly).toBe(false); session.upgradeToLatest();
    expect(session.state.document.version).toBe(10);
  });
  it('expires asynchronous recovery when only trusted host context changes', async () => {
    const {session} = fixture(), gate = deferred<ArrayBuffer>();
    const loading = session.importFile({name: 'model.glb', size: bytes.length, arrayBuffer: () => gate.promise} as File);
    session.acceptExternal(session.state.document, {...context, title: 'Updated host'}); gate.resolve(ownBuffer(bytes));
    await expect(loading).rejects.toThrow('读取期间'); expect(Object.keys(session.state.document.scene.assets)).toHaveLength(0);
  });
  it('journals an offline GLB without upload and restores original bytes before online CAS', async () => {
    const first = fixture(); await first.session.importFile(file()); await first.session.backup();
    const [projection, meta] = vi.mocked(first.host.saveDraft).mock.calls.at(-1)!;
    expect(projection).toBeNull(); expect(meta.resourceState).toBe('local-only'); expect(meta.dirty).toBe(true);
    expect(first.host.stageResource).not.toHaveBeenCalled(); expect(first.host.resolveResource).not.toHaveBeenCalled();
    const draft = first.session.captureDraft(), original = cloneDocument(first.session.state.document); first.session.dispose();
    const second = fixture(createEmptyDocument(), {draft}); await second.session.restoreDraft();
    expect(second.session.state.document).toEqual(original); expect(second.session.state.dirty).toBe(true);
    const hash = Object.values(original.scene.assets)[0]!.sha256;
    expect(await second.session.readAsset(hash)).toEqual(bytes); expect(second.host.resolveResource).not.toHaveBeenCalled();
    await second.session.save();
    expect(second.host.stageResource).toHaveBeenCalledTimes(1); expect(second.host.saveContent).toHaveBeenCalledWith(second.session.state.document, {placementId: 'placement-a', baseRevisionId: 'revision-a', editSequence: 1});
    expect(second.session.state.dirty).toBe(false); expect(second.session.state.baseRevisionId).toBe('revision-b');
    const portable = await exportNative(second.session.state.document, hash => second.session.readAsset(hash)), reimport = await importNative(portable);
    expect(reimport.assets.get(hash)).toEqual(bytes); expect(Object.keys(reimport.document.scene.nodes)).toEqual(Object.keys(original.scene.nodes));
    expect(Object.values(reimport.document.scene.assets)[0]!.blob).toBeNull();
    second.session.undo(); expect(Object.keys(second.session.state.document.scene.nodes)).toHaveLength(0);
    second.session.redo(); await second.session.save(); expect(second.host.stageResource).toHaveBeenCalledTimes(1);
  });
  it.each(['upload', 'CAS', 'reference'])('retains the original draft and pending model after %s failure', async failure => {
    vi.useFakeTimers({toFake: ['Date']}); vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0));
    const {session, host} = fixture(); await session.importFile(file()); const draft = session.captureDraft();
    vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 4));
    if (failure === 'upload') vi.mocked(host.stageResource).mockRejectedValueOnce(new Error('offline upload'));
    if (failure === 'CAS') vi.mocked(host.saveContent).mockRejectedValueOnce(new Error('base revision conflict'));
    if (failure === 'reference') vi.mocked(host.stageResource).mockResolvedValueOnce({kind: 'canvas-resource', hash: 'sha256:incorrect', sizeBytes: bytes.length, mediaType: 'model/gltf-binary'});
    await expect(session.save()).rejects.toThrow();
    expect(session.state.dirty).toBe(true); expect(session.state.saving).toBe(false); expect(session.captureDraft()).toEqual(draft);
    expect(Object.values(session.state.document.scene.assets)[0]!.blob).toBeNull();
    expect(session.canRecoverAsset).toBe(false);
    expect(await session.readAsset(Object.values(session.state.document.scene.assets)[0]!.sha256)).toEqual(bytes);
    await session.save(); expect(session.state.dirty).toBe(false);
  });
  it('serializes draft callbacks and retries after a quota failure', async () => {
    const {session, host} = fixture(createDeskDocument()), gate = deferred<void>(); rename(session, '第一版');
    vi.mocked(host.saveDraft).mockImplementationOnce(() => gate.promise); const one = session.backup();
    rename(session, '第二版'); const two = session.backup(); await Promise.resolve();
    expect(host.saveDraft).toHaveBeenCalledTimes(1); gate.resolve(); await Promise.all([one, two]);
    expect(vi.mocked(host.saveDraft).mock.calls.map(call => call[1].editSequence)).toEqual([1, 2]);
    vi.mocked(host.saveDraft).mockRejectedValueOnce(new Error('quota exceeded')); await expect(session.backup()).rejects.toThrow('quota');
    expect(session.state.draftMessage).toContain('quota'); await session.backup(); expect(session.state.draftMessage).toContain('已备份');
  });
  it('postpones automatic backup until field or transform input finishes', async () => {
    vi.useFakeTimers(); const {session, host} = fixture(createDeskDocument()); rename(session, '新的对象'); session.pendingInput = true;
    await vi.advanceTimersByTimeAsync(1000); expect(host.saveDraft).not.toHaveBeenCalled(); expect(session.state.error).toBeNull();
    session.pendingInput = false; await vi.advanceTimersByTimeAsync(500); expect(host.saveDraft).toHaveBeenCalledTimes(1);
  });
  it('preflights the recoverable draft budget before applying a GLB import', async () => {
    const fixtureData = triangleFixture(), data = new Uint8Array(SCENE_LIMITS.glbBytes - 640); data.set(fixtureData.binary);
    fixtureData.json['buffers'] = [{byteLength: data.length}]; const large = makeGlb(fixtureData.json, data);
    expect(large.length).toBeLessThanOrEqual(SCENE_LIMITS.glbBytes);
    const {session, host} = fixture(); await expect(session.importFile(file(large))).rejects.toThrow('草稿上限');
    expect(session.state.document).toEqual(createEmptyDocument()); expect(session.state.undoCount).toBe(0); expect(host.stageResource).not.toHaveBeenCalled();
  });
  it('does not replace edits made while an import file is being read', async () => {
    const {session} = fixture(), gate = deferred<ArrayBuffer>(); const slow = {name: 'model.glb', size: bytes.length, arrayBuffer: () => gate.promise} as File;
    const loading = session.importFile(slow); session.template(); const previous = session.state.document; gate.resolve(ownBuffer(bytes));
    await expect(loading).rejects.toThrow('读取期间'); expect(session.state.document).toBe(previous);
  });
  it('never applies an import after the session is disposed', async () => {
    const {session} = fixture(), gate = deferred<ArrayBuffer>(); const loading = session.importFile({name: 'model.glb', size: bytes.length, arrayBuffer: () => gate.promise} as File);
    session.dispose(); gate.resolve(ownBuffer(bytes)); await expect(loading).rejects.toThrow('已关闭');
  });
  it('requires an empty scene for native import and preserves all stable object identities', async () => {
    const desk = createDeskDocument(), zip = await exportNative(desk, async () => new Uint8Array()), {session} = fixture();
    await session.importFile(file(zip, 'desk.scene.zip')); expect(session.state.document).toEqual(desk);
    await expect(session.importFile(file(zip, 'desk.scene.zip'))).rejects.toThrow('空白');
    session.undo(); expect(Object.keys(session.state.document.scene.nodes)).toHaveLength(0); session.redo(); expect(session.state.document).toEqual(desk);
  });
  it('offers file recovery only for an editable scene missing model bytes', async () => {
    const imported = await createAssetImport(bytes, 'hierarchy'), document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    expect(fixture().session.canRecoverAsset).toBe(false);
    expect(fixture(document, {context: {...context, readOnly: true}}).session.canRecoverAsset).toBe(false);
    const {session} = fixture(document);
    expect(session.canRecoverAsset).toBe(true);
    await session.recoverAsset(file());
    expect(session.canRecoverAsset).toBe(false);
    expect(await session.readAsset(Object.values(document.scene.assets)[0]!.sha256)).toEqual(bytes);
  });
  it('rejects unknown asset reads and verifies the exact authorized committed resource', async () => {
    const imported = await createAssetImport(bytes, 'hierarchy'), document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const asset = Object.values(document.scene.assets)[0]!, reference: SceneResourceRef = {kind: 'canvas-resource', hash: `sha256:${asset.sha256}`, sizeBytes: bytes.length, mediaType: asset.contentType}; asset.blob = reference;
    const {session, host, resources} = fixture(document); await expect(session.readAsset('0'.repeat(64))).rejects.toThrow('没有引用'); expect(host.resolveResource).not.toHaveBeenCalled();
    expect(session.canRecoverAsset).toBe(false);
    await expect(session.readAsset(asset.sha256)).rejects.toThrow('offline');
    expect(session.canRecoverAsset).toBe(true);
    resources.set(reference.hash, new Uint8Array(bytes.length)); await expect(session.readAsset(asset.sha256)).rejects.toThrow('哈希');
    resources.set(reference.hash, bytes); const result = await session.readAsset(asset.sha256); result.fill(0);
    expect(session.canRecoverAsset).toBe(false);
    expect(await session.readAsset(asset.sha256)).toEqual(bytes); expect(host.resolveResource).toHaveBeenCalledWith(reference);
  });
  it('retains a dirty read-only draft without writing or mutating it', async () => {
    const formal = createDeskDocument(), first = fixture(formal); rename(first.session, '未保存草稿'); const draft = first.session.captureDraft();
    const second = fixture(formal, {draft, context: {...context, readOnly: true}}); await second.session.restoreDraft();
    expect(second.session.state.dirty).toBe(true); expect((await decodeDraft(readEnvelope(second.session.captureDraft(), context.placementId))).document).toEqual(first.session.state.document);
    await second.session.backup(); expect(second.host.saveDraft).not.toHaveBeenCalled(); expect(() => rename(second.session, '意外修改')).toThrow('只读');
  });
  it.each(['wrong-placement', 'wrong-base', 'invalid-base64', 'corrupt-zip'])('retains the original %s draft without overwriting it', async kind => {
    const first = fixture(createDeskDocument()); rename(first.session, '草稿'); const draft = first.session.captureDraft();
    if (kind === 'wrong-placement') draft.placementId = 'different'; if (kind === 'wrong-base') draft.baseRevisionId = 'different';
    if (kind === 'invalid-base64') draft.bytesBase64 = '?'; if (kind === 'corrupt-zip') draft.bytesBase64 = bytesBase64(new Uint8Array([0, 0, 0]));
    const {session, host} = fixture(createDeskDocument(), {draft}); await expect(session.restoreDraft()).rejects.toThrow();
    expect(session.state.draft).toEqual(draft); expect(() => session.captureDraft()).toThrow('原始草稿'); await expect(session.backup()).rejects.toThrow('原始草稿'); expect(host.saveDraft).not.toHaveBeenCalled();
  });
  it('preserves local fields when a remote revision arrives and rebases replayable operations', () => {
    const formal = createDeskDocument(), {session} = fixture(formal); rename(session, '本地命名');
    const remote = applyOperations(formal, [{type: 'setEnvironment', patch: {exposure: 1.5}}]).document;
    expect(session.acceptExternal(remote, {...context, revisionId: 'remote-b'})).toBe(false); expect(session.state.document.scene.nodes[firstId(formal)]!.name).toBe('本地命名');
    session.rebase(); expect(session.state.baseRevisionId).toBe('remote-b'); expect(session.state.document.scene.environment.exposure).toBe(1.5); expect(session.state.document.scene.nodes[firstId(formal)]!.name).toBe('本地命名');
    session.undo(); expect(session.state.document).toEqual(remote);
  });
  it('rejects incomplete replay after a draft restore without discarding the local scene', async () => {
    const formal = createDeskDocument(), first = fixture(formal); rename(first.session, '本地命名');
    const {session} = fixture(formal, {draft: first.session.captureDraft()}); await session.restoreDraft(); const preserved = session.state.document;
    session.acceptExternal(formal, {...context, revisionId: 'remote-b'}); expect(() => session.rebase()).toThrow('无法完整重放'); expect(session.state.document).toBe(preserved);
  });
  it('guards pending IME input, isolates placement identity and accepts an acknowledgement once', async () => {
    const {session, host} = fixture(createDeskDocument()); session.pendingInput = true;
    expect(session.acceptExternal(createEmptyDocument(), {...context, revisionId: 'remote-b'})).toBe(false);
    expect(() => session.captureDraft()).toThrow('完成输入'); expect(() => session.acceptExternal(createEmptyDocument(), {...context, placementId: 'other'})).toThrow('Placement');
    session.pendingInput = false; session.adoptLatest(); session.template();
    vi.mocked(host.saveContent).mockImplementation(async document => {session.acceptExternal(document, {...context, revisionId: 'revision-b'}); return {revisionId: 'revision-b'};});
    await session.save(); expect(session.state.remote).toBeNull(); const revision = session.state.revision;
    session.acceptExternal(session.state.document, {...context, revisionId: 'revision-b'}); expect(session.state.revision).toBe(revision);
  });
  it('refuses edits during a pending save and keeps later external revisions visible', async () => {
    const {session, host} = fixture(createDeskDocument()); rename(session, '保存 A'); const gate = deferred<{revisionId: string}>();
    vi.mocked(host.saveContent).mockImplementation(() => gate.promise); const saving = session.save(); await vi.waitFor(() => expect(host.saveContent).toHaveBeenCalled());
    expect(() => rename(session, '编辑 B')).toThrow('正在保存'); session.acceptExternal(createEmptyDocument(), {...context, revisionId: 'revision-c'}); gate.resolve({revisionId: 'revision-b'}); await saving;
    expect(session.state.remote?.context.revisionId).toBe('revision-c'); expect(session.state.dirty).toBe(false);
  });
  it('caps native undo history at 100 and keeps selection outside dirty state', () => {
    const {session} = fixture(createDeskDocument()); session.select([firstId(session.state.document)]); expect(session.state.dirty).toBe(false);
    for (let i = 0; i < 105; i++) rename(session, `change-${i}`); expect(session.state.undoCount).toBe(100);
    for (let i = 0; i < 100; i++) session.undo(); expect(session.state.document.scene.nodes[firstId(session.state.document)]!.name).toBe('change-4');
  });
  it('decodes an 8 MiB draft envelope without recursive-regex stack overflow', () => {
    const large = new Uint8Array(SCENE_LIMITS.draftBytes).fill(17), draft: SceneEditorDraft = {format: 'canvas-scene-editor-draft/1', placementId: context.placementId, baseRevisionId: context.revisionId, editSequence: 3, bytesBase64: bytesBase64(large)};
    const restored = readEnvelope(draft, context.placementId); expect(restored.length).toBe(large.length); expect(restored.every(value => value === 17)).toBe(true);
  });
});
