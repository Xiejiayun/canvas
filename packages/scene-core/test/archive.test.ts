import { describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8, unzipSync } from 'fflate';
import { createDeskDocument, createEmptyDocument, createAssetImport, applyOperations, encodeSnapshot, identityTransform, newId, SCENE_LIMITS } from '../src/index.js';
import { decodeDraft, encodeDraft, exportNative, importNative } from '../src/archive.js';

function triangleGlb(): Uint8Array {
  const binary = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = strToU8(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Triangle', mesh: 0, translation: [0.4, 0, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ byteLength: binary.length }], bufferViews: [{ buffer: 0, byteLength: binary.length }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }] }));
  const length = Math.ceil(json.length / 4) * 4, bytes = new Uint8Array(12 + 8 + length + 8 + binary.length), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, bytes.length, true); view.setUint32(12, length, true); view.setUint32(16, 0x4e4f534a, true);
  bytes.fill(32, 20, 20 + length); bytes.set(json, 20); view.setUint32(20 + length, binary.length, true); view.setUint32(24 + length, 0x004e4942, true); bytes.set(binary, 28 + length); return bytes;
}

// Different directory entries point to the same stored payload and lie about
// its uncompressed size. Trusting only originalSize copies it once per entry.
function forgedStoredArchive(): Uint8Array {
  const name = `assets/${'a'.repeat(64)}.glb`, copies = 24;
  const zip = zipSync({ [name]: new Uint8Array(1024 * 1024).fill(1) }, { level: 0 });
  const view = new DataView(zip.buffer), end = zip.length - 22;
  const offset = view.getUint32(end + 16, true), size = view.getUint32(end + 12, true);
  const directory = zip.slice(offset, offset + size), footer = zip.slice(end);
  const result = new Uint8Array(offset + size * copies + footer.length);
  result.set(zip.subarray(0, offset));
  for (let index = 0; index < copies; index++) {
    const entry = directory.slice();
    new DataView(entry.buffer).setUint32(24, 0, true);
    entry.set(strToU8(`assets/${index.toString(16).padStart(64, '0')}.glb`), 46);
    result.set(entry, offset + index * size);
  }
  const endView = new DataView(footer.buffer);
  endView.setUint16(8, copies, true); endView.setUint16(10, copies, true);
  endView.setUint32(12, size * copies, true); endView.setUint32(16, offset, true);
  result.set(footer, result.length - footer.length);
  return result;
}

describe('portable Scene packages', () => {
  it('round-trips full primitive editing state, identities, lighting and saved views', async () => {
    const original = createDeskDocument();
    const bytes = await exportNative(original, async () => { throw new Error('Primitive-only document has no assets'); });
    const result = await importNative(bytes); expect(result.document).toEqual(original); expect(result.assets.size).toBe(0);
    const files = unzipSync(bytes); expect(Object.keys(files).sort()).toEqual(['manifest.json', 'scene.json']);
  });
  it.each(['界', '\u0000'])('round-trips large valid snapshots with expanded JSON names (%j)', async character => {
    const original = createEmptyDocument(), name = character.repeat(256);
    for (let i = 0; i < SCENE_LIMITS.nodes; i++) {
      const id = newId(), materialId = newId();
      original.scene.materials[materialId] = { name, type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
      original.scene.nodes[id] = { name, kind: 'primitive', parentId: null, order: i, visible: true, locked: false, transform: identityTransform(), materialId, geometry: { type: 'box', width: 1, height: 1, depth: 1 } };
    }
    expect(encodeSnapshot(original).length).toBeLessThan(SCENE_LIMITS.snapshotBytes);
    const prettyJson = strToU8(JSON.stringify(original, null, 2));
    expect(prettyJson.length).toBeGreaterThan(SCENE_LIMITS.snapshotBytes);
    const archive = await exportNative(original, async () => { throw new Error('No assets'); });
    expect((await importNative(archive)).document).toEqual(original);
    // Previously exported packages used indented JSON and must remain readable.
    const files = unzipSync(archive); files['scene.json'] = prettyJson;
    expect((await importNative(zipSync(files))).document).toEqual(original);
  });
  it('retains the CBOR snapshot budget for both import and export', async () => {
    const document = createEmptyDocument();
    for (let i = 0; i < 1500; i++) document.scene.materials[newId()] = { name: '界'.repeat(256), type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
    const archive = zipSync({ 'scene.json': strToU8(JSON.stringify(document)), 'manifest.json': strToU8(JSON.stringify({ format: 'scene-package', version: 1, assets: [] })) });
    await expect(importNative(archive)).rejects.toThrow('snapshotBytes');
    await expect(exportNative(document, async () => { throw new Error('No assets'); })).rejects.toThrow('snapshotBytes');
  });
  it.each([
    ['scene.json', 8 * 1024 * 1024], ['manifest.json', 256 * 1024],
  ] as const)('rejects %s beyond its portable size budget before parsing', async (file, limit) => {
    const files = { 'scene.json': strToU8(JSON.stringify(createEmptyDocument())), 'manifest.json': strToU8(JSON.stringify({ format: 'scene-package', version: 1, assets: [] })) };
    files[file] = new Uint8Array(limit + 1).fill(32);
    await expect(importNative(zipSync(files))).rejects.toThrow('项目包结构超出预算');
  });
  it.each([['native', importNative], ['draft', decodeDraft]] as const)('rejects forged stored-entry sizes before extracting a %s archive', async (_kind, read) => {
    const archive = forgedStoredArchive();
    expect(archive.length).toBeLessThan(SCENE_LIMITS.draftBytes);
    await expect(read(archive)).rejects.toThrow('项目包条目大小不一致');
  });
  it('rejects an individual GLB beyond 8 MiB before checking its manifest', async () => {
    const archive = zipSync({ [`assets/${'a'.repeat(64)}.glb`]: new Uint8Array(SCENE_LIMITS.glbBytes + 1) });
    await expect(importNative(archive)).rejects.toThrow('项目包结构超出预算');
  });
  it.each([
    ['scene.json', 8 * 1024 * 1024], ['manifest.json', 256 * 1024], [`assets/${'a'.repeat(64)}.glb`, SCENE_LIMITS.glbBytes],
  ] as const)('rejects an oversized DEFLATE declaration for %s before inflation', async (file, limit) => {
    const archive = zipSync({ [file]: new Uint8Array(256) }, { level: 6 });
    const view = new DataView(archive.buffer), directory = view.getUint32(archive.length - 6, true);
    expect(view.getUint16(directory + 10, true)).toBe(8);
    view.setUint32(directory + 24, limit + 1, true);
    // Invalid block type: attempting inflation would fail before parsing JSON
    // or checking the manifest, so only a pre-allocation check can reject it here.
    archive[30 + view.getUint16(26, true) + view.getUint16(28, true)] = 7;
    await expect(importNative(archive)).rejects.toThrow('项目包结构超出预算');
    await expect(decodeDraft(archive)).rejects.toThrow('项目包结构超出预算');
  });
  it('retains the cumulative output budget for individually valid DEFLATE entries', async () => {
    const payload = new Uint8Array(7 * 1024 * 1024);
    const archive = zipSync(Object.fromEntries(['a', 'b', 'c'].map(hash => [`assets/${hash.repeat(64)}.glb`, payload])));
    await expect(importNative(archive)).rejects.toThrow('项目包解压体积超出预算');
    await expect(decodeDraft(archive)).rejects.toThrow('项目包解压体积超出预算');
  });
  it('rejects path traversal before extracting archive data', async () => {
    const bytes = zipSync({ '../outside.json': strToU8('{}') }); await expect(importNative(bytes)).rejects.toThrow('路径');
  });
  it('rejects unlisted files and invalid manifest before replacing a document', async () => {
    const bytes = zipSync({ 'scene.json': strToU8(JSON.stringify(createDeskDocument())), 'manifest.json': strToU8(JSON.stringify({ format: 'unsupported', version: 1, assets: [] })) });
    await expect(importNative(bytes)).rejects.toThrow('格式');
  });
  it('uses a versioned local draft with unchanged object identity', async () => {
    const original = createDeskDocument(), draft = encodeDraft(original, new Map());
    expect((await decodeDraft(draft)).document).toEqual(original);
  });
  it('keeps unchanged draft bytes stable across capture times while preserving models and legacy archives', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const hash = imported.operation.asset.sha256, pending = new Map([[hash, bytes]]);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 12, 0, 0));
      const first = encodeDraft(document, pending);
      vi.setSystemTime(new Date(2028, 6, 10, 23, 59, 58));
      const later = encodeDraft(document, pending);
      expect(later).toEqual(first);
      const restored = await decodeDraft(later);
      expect(restored.document).toEqual(document); expect(restored.assets.get(hash)).toEqual(bytes);
      // Older drafts have capture-time ZIP metadata; they remain readable.
      const legacy = await decodeDraft(zipSync(unzipSync(first), { level: 0 }));
      expect(legacy.document).toEqual(document); expect(legacy.assets.get(hash)).toEqual(bytes);
      const edited = applyOperations(document, [{ type: 'updateNode', id: imported.instanceId, patch: { name: 'Edited model' } }]).document;
      expect(encodeDraft(edited, pending)).not.toEqual(first);
    } finally { vi.useRealTimers(); }
  });
  it('round-trips embedded GLB bytes, source TRS and overrides as pending assets', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const nodeId = Object.keys(document.scene.nodes).find(id => document.scene.nodes[id]!.kind === 'asset-node')!;
    const edited = applyOperations(document, [{ type: 'setMaterial', ids: [nodeId], patch: { baseColor: '#0000ff' } }]).document;
    const archive = await exportNative(edited, async () => bytes), result = await importNative(archive);
    expect(result.document).toEqual(edited); expect(result.assets.get(imported.operation.asset.sha256)).toEqual(bytes);
    expect(Object.values(result.document.scene.assets)[0]!.blob).toBeNull();
    expect(result.document.scene.nodes[nodeId]!.transform.position).toEqual([0.4, 0, 0]);
  });
  it('restores draft bytes or exposes validated missing-file descriptors for recovery', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const hash = imported.operation.asset.sha256, draft = encodeDraft(document, new Map([[hash, bytes]]));
    const restored = await decodeDraft(draft); expect(restored.document).toEqual(document); expect(restored.assets.get(hash)).toEqual(bytes);
    const entries = unzipSync(draft); delete entries[`assets/${hash}.glb`];
    const incomplete = await decodeDraft(zipSync(entries));
    expect(incomplete.document).toEqual(document); expect(incomplete.assets.size).toBe(0);
    expect(incomplete.missingAssets).toEqual([imported.operation.assetId]);
  });
  it('rejects a portable model whose bytes no longer match the declared hash', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const entries = unzipSync(await exportNative(document, async () => bytes));
    const file = `assets/${imported.operation.asset.sha256}.glb`; entries[file]![entries[file]!.length - 1] = 4;
    await expect(importNative(zipSync(entries))).rejects.toThrow('哈希');
  });
  it('rejects mismatched asset metadata before exporting an unreopenable package', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    document.scene.assets[imported.assetId]!.metadata.nodes[0]!.name = 'forged source name';
    await expect(exportNative(document, async () => bytes)).rejects.toThrow('metadata');
  });
  it('exports the captured document when a host read permits concurrent local edits', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const expected = structuredClone(document);
    const archive = await exportNative(document, async hash => {
      expect(hash).toBe(imported.operation.asset.sha256);
      document.scene.assets[imported.assetId]!.sha256 = 'ab'.repeat(32);
      document.scene.assets[imported.assetId]!.metadata.nodes[0]!.name = 'concurrent edit';
      document.scene.nodes[imported.instanceId]!.name = 'renamed after export started';
      return bytes;
    });
    expect((await importNative(archive)).document).toEqual(expected);
    expect(document.scene.nodes[imported.instanceId]!.name).toBe('renamed after export started');
  });
  it('checks replacement scene JSON against the archive manifest and verified asset metadata', async () => {
    const bytes = triangleGlb(), imported = await createAssetImport(bytes, 'triangle.glb');
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const archive = await exportNative(document, async () => bytes), files = unzipSync(archive);
    const source = JSON.parse(new TextDecoder().decode(files['scene.json']!));
    source.scene.assets[imported.assetId].metadata.nodes[0].name = 'forged source name';
    await expect(importNative({ archive, sceneJson: strToU8(JSON.stringify(source)) })).rejects.toThrow('metadata');
    source.scene.assets[imported.assetId].sha256 = 'f'.repeat(64);
    await expect(importNative({ archive, sceneJson: strToU8(JSON.stringify(source)) })).rejects.toThrow('哈希');
    await expect(importNative({ archive, sceneJson: new Uint8Array(8 * 1024 * 1024 + 1) })).rejects.toThrow('结构超出预算');
    expect((await importNative(archive)).document).toEqual(document);
  });
});
