import { describe, expect, it } from 'vitest';
import { applyOperations, cloneDocument, createAssetImport, createEmptyDocument, decodeSnapshot, encodeSnapshot, encodeSceneValue, SCENE_SNAPSHOT_FORMAT, inspectGlb, measureScene, nodeBounds, parseGlb, sceneSnapshotSchema, sha256, snapshotFromValue, snapshotToValue, transformMatrix, validateDocument, validateSchema, verifyAssetBytes, verifyDocumentAssets, SceneHistory, SCENE_LIMITS, type SceneAsset } from '../src/index.js';
import { validateArtifactResourceRef } from '@societas/blob-store-contracts';
import { resourceFixture } from './resource-fixture.js';
import { makeGlb, triangleFixture } from './glb-fixtures.js';

describe('Self-contained static GLB import', () => {
  it('maps source TRS exactly once and verifies content-bound metadata across Canvas CBOR', async () => {
    const { bytes } = triangleFixture(), imported = await createAssetImport(bytes, 'triangle.glb');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const rawHash = await sha256(bytes); doc.scene.assets[imported.assetId]!.blob = resourceFixture(rawHash, bytes.length);
    const loaded = decodeSnapshot(encodeSnapshot(doc)), asset = loaded.scene.assets[imported.assetId]!;
    expect(() => validateArtifactResourceRef(asset.blob)).not.toThrow(); await verifyAssetBytes(asset, bytes);
    expect(asset.blob!.hash).toBe(`sha256:${rawHash}`); expect(asset.sha256).toBe(rawHash);
    expect(nodeBounds(loaded, imported.instanceId)).toEqual({ min: [2, 3, 4], max: [3, 4, 4] });
    expect(inspectGlb(bytes).triangleCount).toBe(1);
  });
  it('allows pending local imports but rejects them at every persisted snapshot boundary', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    expect(imported.operation.asset.blob).toBeNull(); expect(validateDocument(doc)).toBe(doc);
    expect(cloneDocument(doc).scene.assets[imported.assetId]!.blob).toBeNull();
    expect(() => snapshotToValue(doc)).toThrow('pending'); expect(() => encodeSnapshot(doc)).toThrow('pending');
    expect(() => validateSchema(doc, sceneSnapshotSchema)).toThrow('object');
    expect(() => snapshotFromValue(doc)).toThrow('object');
    expect(() => decodeSnapshot(encodeSceneValue({ format: SCENE_SNAPSHOT_FORMAT, version: 1, document: doc }))).toThrow('object');
    let reads = 0; await expect(verifyDocumentAssets(doc, async () => { reads++; return imported.bytes; })).rejects.toThrow('resource reference'); expect(reads).toBe(0);
  });
  it('uses the raw checksum for integrity and deduplicates reads of the same Canvas resource', async () => {
    const first = await createAssetImport(triangleFixture().bytes, 'first'), second = await createAssetImport(first.bytes, 'second');
    first.operation.asset.blob = resourceFixture(first.operation.asset.sha256, first.bytes.length); second.operation.asset.blob = resourceFixture(second.operation.asset.sha256, second.bytes.length);
    const doc = applyOperations(createEmptyDocument(), [first.operation, second.operation]).document;
    expect(measureScene(doc).assetBytes).toBe(first.bytes.length);
    const reads: string[] = []; await verifyDocumentAssets(doc, async reference => { reads.push(reference.hash); return first.bytes; });
    expect(reads).toEqual([`sha256:${first.operation.asset.sha256}`]);
    await expect(verifyAssetBytes({ ...first.operation.asset, sha256: 'ef'.repeat(32) }, first.bytes)).rejects.toThrow('content reference');
    const invalid = cloneDocument(doc); invalid.scene.assets[first.assetId]!.sha256 = 'not-a-checksum'; expect(() => validateDocument(invalid)).toThrow('format');
  });
  it('keeps independently imported instances isolated and cloned instance mappings valid', async () => {
    const { bytes } = triangleFixture(), first = await createAssetImport(bytes, 'first'), second = await createAssetImport(bytes, 'second');
    const doc = applyOperations(createEmptyDocument(), [first.operation, second.operation]).document;
    const a = Object.keys(doc.scene.nodes).find(id => doc.scene.nodes[id]!.kind === 'asset-node' && (doc.scene.nodes[id] as { instanceId: string }).instanceId === first.instanceId)!;
    const b = Object.keys(doc.scene.nodes).find(id => doc.scene.nodes[id]!.kind === 'asset-node' && (doc.scene.nodes[id] as { instanceId: string }).instanceId === second.instanceId)!;
    const changed = applyOperations(doc, [{ type: 'setMaterial', ids: [a], patch: { baseColor: '#0000ff' } }]).document;
    expect(changed.scene.nodes[b]).toEqual(doc.scene.nodes[b]);
    const duplicated = applyOperations(changed, [{ type: 'duplicate', ids: [first.instanceId] }]).document;
    expect(Object.keys(duplicated.scene.nodes)).toHaveLength(6);
    expect(Object.values(duplicated.scene.nodes).filter(n => n.kind === 'asset-node').map(n => n.kind === 'asset-node' ? n.instanceId : '')).toHaveLength(3);
  });
  it('does not allow deleting or rearranging imported internal nodes', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const inner = Object.keys(doc.scene.nodes).find(id => id !== imported.instanceId)!;
    expect(() => applyOperations(doc, [{ type: 'delete', ids: [inner] }])).toThrow('internal nodes');
    expect(() => applyOperations(doc, [{ type: 'reparent', ids: [inner], parentId: null }])).toThrow();
  });
  it('requires a scene choice when no default is specified and more than one exists', () => {
    const fixture = triangleFixture(); delete fixture.json.scene; fixture.json.scenes = [{ nodes: [0] }, { nodes: [0] }];
    const bytes = makeGlb(fixture.json, fixture.binary);
    expect(() => inspectGlb(bytes)).toThrow('Choose sceneIndex'); expect(inspectGlb(bytes, { sceneIndex: 1 }).sceneIndex).toBe(1);
    fixture.json.scene = 1; expect(inspectGlb(makeGlb(fixture.json, fixture.binary)).sceneIndex).toBe(1);
  });
  it('bounds all scenes, including empty unselected scenes allocated by the loader', () => {
    const fixture = triangleFixture();
    fixture.json.scenes = [{ nodes: [0] }, ...Array.from({ length: SCENE_LIMITS.nodes - 1 }, () => ({}))];
    expect(inspectGlb(makeGlb(fixture.json, fixture.binary)).nodes).toHaveLength(1);
    (fixture.json.scenes as unknown[]).push({});
    expect(() => inspectGlb(makeGlb(fixture.json, fixture.binary))).toThrow('GLB scene count exceeds');
  });
  it('counts reused roots and descendants across every scene before importing only the selection', () => {
    const fixture = triangleFixture(), count = SCENE_LIMITS.nodes / 2;
    fixture.json.nodes = [{ children: Array.from({ length: count - 1 }, (_, index) => index + 1) }, ...Array.from({ length: count - 1 }, () => ({ mesh: 0 }))];
    fixture.json.scenes = [{ nodes: [0] }, { nodes: [0] }];
    const accepted = makeGlb(fixture.json, fixture.binary);
    expect(inspectGlb(accepted, { sceneIndex: 0 }).nodes).toHaveLength(count);
    expect(inspectGlb(accepted, { sceneIndex: 1 }).nodes).toHaveLength(count);
    (fixture.json.scenes as unknown[]).push({ nodes: [1] });
    const excessive = makeGlb(fixture.json, fixture.binary);
    expect(() => inspectGlb(excessive, { sceneIndex: 0 })).toThrow('GLB scene node expansion exceeds');
    expect(() => inspectGlb(excessive, { sceneIndex: 2 })).toThrow('GLB scene node expansion exceeds');
  });
  it.each([
    ['missing root', [{ nodes: [0] }, { nodes: [9] }], [{ mesh: 0 }]],
    ['missing child', [{ nodes: [0] }, { nodes: [1] }], [{ mesh: 0 }, { children: [9] }]],
    ['cycle', [{ nodes: [0] }, { nodes: [1] }], [{ mesh: 0 }, { children: [1] }]],
    ['multiple parents', [{ nodes: [0] }, { nodes: [1, 2] }], [{ mesh: 0 }, { children: [3] }, { children: [3] }, {}]],
  ])('rejects an unselected scene with %s', (_, scenes, nodes) => {
    const fixture = triangleFixture(); fixture.json.scenes = scenes; fixture.json.nodes = nodes;
    expect(() => inspectGlb(makeGlb(fixture.json, fixture.binary), { sceneIndex: 0 })).toThrow();
  });
  it.each([Math.PI / 4, Math.PI * 3 / 4, Math.PI])('imports a rotated nonuniform TRS matrix at angle %s', angle => {
    const fixture = triangleFixture();
    const expected = transformMatrix({ position: [2, 3, 4], rotation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)], scale: [2, 1, 3] });
    fixture.json.nodes = [{ mesh: 0, matrix: [...expected] }];
    const actual = transformMatrix(inspectGlb(makeGlb(fixture.json, fixture.binary)).nodes[0]!.transform);
    [...expected].forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 5));
  });
  it('still verifies exact version 1 metadata saved by the previous matrix decoder', async () => {
    const fixture = triangleFixture();
    fixture.json.nodes = [{ mesh: 0, matrix: [0.5592471957206726, 0.9406983852386475, -0.11103648692369461, 0, 0.0016708581242710352, 0.1279648095369339, 1.0925301313400269, 0, 0.947227418422699, -0.555618166923523, 0.06362926214933395, 0, 0.10000000149011612, 0.20000000298023224, 0.30000001192092896, 1] }];
    const bytes = makeGlb(fixture.json, fixture.binary), imported = await createAssetImport(bytes, 'legacy matrix');
    // Captured from the version 1 decoder before nonuniform-scale support.
    const legacyTransform = { position: [0.10000000149011612, 0.20000000298023224, 0.30000001192092896], rotation: [0.5775443911552429, 0.37083700299263, 0.32905420660972595, 0.6485720872879028], scale: [1.100000023841858, 1.0999999046325684, 1.100000023841858] };
    expect(imported.operation.asset.metadata.nodes[0]!.transform).toEqual(legacyTransform);
    imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.bytes.length);
    const saved = decodeSnapshot(encodeSnapshot(applyOperations(createEmptyDocument(), [imported.operation]).document));
    await expect(verifyAssetBytes(saved.scene.assets[imported.assetId]!, bytes)).resolves.toBeUndefined();
  });
  it.each([
    ['external URI', (j: Record<string, unknown>) => { j.buffers = [{ byteLength: 36, uri: 'https://external.example/data.bin' }]; }],
    ['required extension', (j: Record<string, unknown>) => { j.extensionsRequired = ['KHR_draco_mesh_compression']; }],
    ['optional extension affecting appearance', (j: Record<string, unknown>) => { j.extensionsUsed = ['KHR_materials_transmission']; }],
    ['animation', (j: Record<string, unknown>) => { j.animations = [{}]; }],
    ['skin', (j: Record<string, unknown>) => { j.skins = [{}]; }],
    ['invalid accessor range', (j: Record<string, unknown>) => { (j.accessors as { count: number }[])[0]!.count = 4; }],
    ['invalid accessor alignment', (j: Record<string, unknown>) => { (j.accessors as Record<string, unknown>[])[0]!.byteOffset = 1; }],
    ['invalid vertex shape', (j: Record<string, unknown>) => { (j.accessors as Record<string, unknown>[])[0]!.type = 'VEC2'; (j.accessors as Record<string, unknown>[])[0]!.min = [0, 0]; (j.accessors as Record<string, unknown>[])[0]!.max = [1, 1]; }],
    ['fabricated vertex bounds', (j: Record<string, unknown>) => { (j.accessors as Record<string, unknown>[])[0]!.max = [100, 100, 100]; }],
    ['missing POSITION bounds', (j: Record<string, unknown>) => { delete (j.accessors as Record<string, unknown>[])[0]!.min; }],
    ['morph targets', (j: Record<string, unknown>) => { ((j.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!).targets = [{ POSITION: 0 }]; }],
    ['missing mesh', (j: Record<string, unknown>) => { (j.nodes as { mesh: number }[])[0]!.mesh = 8; }],
    ['negative scale', (j: Record<string, unknown>) => { (j.nodes as Record<string, unknown>[])[0]!.scale = [-1, 1, 1]; }],
    ['source hierarchy cycle', (j: Record<string, unknown>) => { (j.nodes as Record<string, unknown>[])[0]!.children = [0]; }],
  ])('rejects %s', (_, mutate) => { const f = triangleFixture(); mutate(f.json); expect(() => inspectGlb(makeGlb(f.json, f.binary))).toThrow(); });
  it('rejects truncated chunks and nonfinite binary positions', () => {
    const f = triangleFixture(); expect(() => parseGlb(f.bytes.slice(0, -1))).toThrow();
    new DataView(f.binary.buffer).setFloat32(0, NaN, true); expect(() => inspectGlb(makeGlb(f.json, f.binary))).toThrow('non-finite');
  });
  it('rejects oversized decoded textures before browser image decode', () => {
    const f = triangleFixture(), png = new Uint8Array(36), v = new DataView(png.buffer);
    v.setUint32(0, 0x89504e47); v.setUint32(4, 0x0d0a1a0a); v.setUint32(8, 13); v.setUint32(12, 0x49484452); v.setUint32(16, 4096); v.setUint32(20, 4096);
    const binary = new Uint8Array(72); binary.set(f.binary); binary.set(png, 36);
    f.json.buffers = [{ byteLength: 72 }]; (f.json.bufferViews as unknown[]).push({ buffer: 0, byteOffset: 36, byteLength: 36 }); f.json.images = [{ bufferView: 1, mimeType: 'image/png' }];
    expect(() => inspectGlb(makeGlb(f.json, binary))).toThrow('2048');
  });
  it('checks summed decoded texture memory, including mipmaps', () => {
    const f = triangleFixture(), binary = new Uint8Array(36 + 4 * 36); binary.set(f.binary);
    f.json.images = [];
    for (let i = 0; i < 4; i++) {
      const offset = 36 + i * 36, v = new DataView(binary.buffer, offset, 36);
      v.setUint32(0, 0x89504e47); v.setUint32(4, 0x0d0a1a0a); v.setUint32(8, 13); v.setUint32(12, 0x49484452); v.setUint32(16, 2048); v.setUint32(20, 2048);
      (f.json.bufferViews as unknown[]).push({ buffer: 0, byteOffset: offset, byteLength: 36 });
      (f.json.images as unknown[]).push({ bufferView: i + 1, mimeType: 'image/png' });
    }
    f.json.buffers = [{ byteLength: binary.length }];
    expect(() => inspectGlb(makeGlb(f.json, binary))).toThrow('64 MiB');
  });
  it('rejects out-of-range, normalized and strided index accessors', () => {
    for (const mode of ['range', 'normalized', 'stride']) {
      const f = triangleFixture(), binary = new Uint8Array(48); binary.set(f.binary); binary.set([0, 1, mode === 'range' ? 3 : 2], 36);
      f.json.buffers = [{ byteLength: binary.length }];
      (f.json.bufferViews as unknown[]).push({ buffer: 0, byteOffset: 36, byteLength: 12, ...(mode === 'stride' ? { byteStride: 4 } : {}) });
      (f.json.accessors as unknown[]).push({ bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR', ...(mode === 'normalized' ? { normalized: true } : {}) });
      (f.json.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!.indices = 1;
      expect(() => inspectGlb(makeGlb(f.json, binary))).toThrow('indices');
    }
  });
  it('enforces triangle budget again on duplication and unhiding', async () => {
    const f = triangleFixture(), binary = new Uint8Array(600036); binary.set(f.binary);
    f.json.buffers = [{ byteLength: binary.length }]; (f.json.bufferViews as unknown[]).push({ buffer: 0, byteOffset: 36, byteLength: 600000 });
    (f.json.accessors as unknown[]).push({ bufferView: 1, componentType: 5121, count: 600000, type: 'SCALAR' });
    (f.json.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!.indices = 1;
    const imported = await createAssetImport(makeGlb(f.json, binary), 'budget');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    expect(() => applyOperations(doc, [{ type: 'duplicate', ids: [imported.instanceId] }])).toThrow('triangles');
    const hidden = applyOperations(doc, [{ type: 'updateNode', id: imported.instanceId, patch: { visible: false } }, { type: 'duplicate', ids: [imported.instanceId] }]).document;
    const duplicateId = Object.keys(hidden.scene.nodes).find(id => hidden.scene.nodes[id]!.kind === 'asset-instance' && id !== imported.instanceId)!;
    const visible = applyOperations(hidden, [{ type: 'updateNode', id: imported.instanceId, patch: { visible: true } }]).document;
    expect(() => applyOperations(visible, [{ type: 'updateNode', id: duplicateId, patch: { visible: true } }])).toThrow('triangles');
  });
  it('deletes and restores an entire mapped asset subtree without losing identities or bytes', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document, history = new SceneHistory(doc);
    history.apply([{ type: 'delete', ids: [imported.instanceId] }]);
    expect(Object.keys(history.current.scene.assets)).toHaveLength(0);
    expect(history.current.scene.retiredNodeIds).toEqual(expect.arrayContaining(Object.keys(doc.scene.nodes)));
    const restored = history.undo(); expect(restored.scene.nodes).toEqual(doc.scene.nodes); expect(restored.scene.assets[imported.assetId]!.blob).toBeNull(); expect(restored.scene.assets[imported.assetId]!.sha256).toBe(imported.operation.asset.sha256);
    const child = Object.keys(doc.scene.nodes).find(id => id !== imported.instanceId)!;
    const locked = applyOperations(doc, [{ type: 'updateNode', id: child, patch: { locked: true } }]).document;
    expect(() => applyOperations(locked, [{ type: 'delete', ids: [imported.instanceId] }])).toThrow('locked');
  });
  it('does not trust client-supplied hashes, lengths or cached bounds', async () => {
    const f = triangleFixture(), imported = await createAssetImport(f.bytes, 'triangle'), asset = imported.operation.asset;
    const badBytes = f.bytes.slice(); badBytes[badBytes.length - 1] = badBytes[badBytes.length - 1]! ^ 1;
    await expect(verifyAssetBytes(asset, badBytes)).rejects.toThrow('content reference');
    const tampered = { ...asset, metadata: structuredClone(asset.metadata) } satisfies SceneAsset; tampered.metadata.nodes[0]!.bounds!.max[0] = 100;
    await expect(verifyAssetBytes(tampered, f.bytes)).rejects.toThrow('metadata');
    const doc = cloneDocument(applyOperations(createEmptyDocument(), [imported.operation]).document);
    doc.scene.assets[imported.assetId]!.blob = resourceFixture(imported.operation.asset.sha256, f.bytes.length);
    let reads = 0; await verifyDocumentAssets(doc, async () => { reads++; return f.bytes; }); expect(reads).toBe(1);
  });
});
