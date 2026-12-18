import { readFileSync } from 'node:fs';
import { encode, Tagged } from 'cborg';
import { describe, expect, it } from 'vitest';
import {
  applyOperations, cloneDocument, createAssetImport, createDeskDocument, createEmptyDocument,
  decodeDraft, decodeSceneValue, decodeSnapshot, encodeDraft, encodeSceneValue, encodeSnapshot,
  exportNative, importNative, nodeBounds, SCENE_LIMITS, sha256, validateDocument, verifyDocumentAssets,
} from '../src/index.js';
import upstream from './fixtures/upstream-manifest.json' with { type: 'json' };
import { resourceFixture } from './resource-fixture.js';
import { triangleFixture } from './glb-fixtures.js';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe('Canvas codec and resource boundary', () => {
  it('is canonical independent of JSON key order and preserves Unicode/control characters', () => {
    expect(encodeSceneValue({ z: '标题\u0000😀', a: [0.2, -0, true, null] }))
      .toEqual(encodeSceneValue({ a: [0.2, -0, true, null], z: '标题\u0000😀' }));
    const doc = createDeskDocument();
    Object.values(doc.scene.nodes)[0]!.name = '标题\u0000😀';
    expect(decodeSnapshot(encodeSnapshot(doc))).toEqual(doc);
  });

  it.each(['\ud800', '\udfff'])('rejects malformed Unicode %j without silently replacing it', invalid => {
    expect(() => encodeSceneValue({ name: invalid })).toThrow('Unicode');
    expect(() => encodeSceneValue({ [invalid]: 1 })).toThrow('Unicode');
  });

  it('rejects hidden state, getters, cycles and non-JSON values', () => {
    const hidden = Object.defineProperty({}, 'hidden', { value: 1 });
    let getterCalls = 0;
    const accessor = { get secret() { getterCalls++; return 'secret'; } };
    const cycle: Record<string, unknown> = {}; cycle.self = cycle;
    for (const value of [hidden, accessor, cycle, new Date(), new Uint8Array(2), undefined, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeSceneValue(value)).toThrow();
    }
    expect(getterCalls).toBe(0);
  });

  it('rejects array accessors without executing them and never drops array state', () => {
    let getterCalls = 0;
    const accessor = Object.defineProperty([1], '0', { get() { getterCalls++; return 1; }, enumerable: true });
    const hiddenIndex = Object.defineProperty([1], '0', { value: 1, enumerable: false });
    const hiddenExtra = Object.defineProperty([1], 'secret', { value: 1 });
    const namedExtra = Object.assign([1], { secret: 1 });
    const symbolExtra = Object.assign([1], { [Symbol('secret')]: 1 });
    const sparse = new Array(1);
    const customPrototype = Object.setPrototypeOf([1], { 0: 1 });
    for (const value of [accessor, hiddenIndex, hiddenExtra, namedExtra, symbolExtra, sparse, customPrototype]) {
      expect(() => encodeSceneValue(value)).toThrow();
    }
    expect(getterCalls).toBe(0);
    expect(decodeSceneValue(encodeSceneValue([1, null, ['ok']]), 1024)).toEqual([1, null, ['ok']]);
  });

  it('bounds decoding before allocating declared containers and rejects duplicate keys/tags', () => {
    let nested: unknown = 0;
    for (let depth = 0; depth < 105; depth++) nested = [nested];
    expect(() => decodeSceneValue(encode(nested), 1024)).toThrow('depth');
    expect(() => decodeSceneValue(Uint8Array.from([0x9a, 0, 1, 0x86, 0xa1]), 1024)).toThrow('container');
    expect(() => decodeSceneValue(Uint8Array.from([0xa2, 0x61, 0x61, 1, 0x61, 0x61, 2]), 1024)).toThrow();
    expect(() => decodeSceneValue(encode(new Tagged(65_536, new Uint8Array(32))), 1024)).toThrow('UniDocs tags');
    expect(() => decodeSceneValue(Uint8Array.from([0x18, 1]), 1024)).toThrow();
    expect(() => decodeSceneValue(Uint8Array.from([0]), 0)).toThrow('byte limit');
    // Reject non-canonical map key ordering: { "b": 1, "a": 2 }
    expect(() => decodeSceneValue(Uint8Array.from([0xa2, 0x61, 0x62, 1, 0x61, 0x61, 2]), 1024)).toThrow('canonical CBOR');
    // Reject non-canonical float64 encoding of 0.5 (should be float16 0xf9 0x38 0x00)
    expect(() => decodeSceneValue(Uint8Array.from([0xfb, 0x3f, 0xe0, 0, 0, 0, 0, 0, 0]), 1024)).toThrow('canonical CBOR');
    // Reject float16 encoding of integer 1.0 (should be uint 0x01)
    expect(() => decodeSceneValue(Uint8Array.from([0xf9, 0x3c, 0x00]), 1024)).toThrow('canonical CBOR');
  });

  it('rejects an old unwrapped snapshot instead of silently adopting its resource semantics', () => {
    expect(() => decodeSnapshot(encodeSceneValue(createDeskDocument()))).toThrow();
  });

  it('rejects malformed or mismatched resource metadata before making a host read', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const reference = resourceFixture(imported.operation.asset.sha256, imported.bytes.length);
    const badReferences: unknown[] = [
      { hash: 'ab'.repeat(32) },
      { ...reference, hash: 'ab'.repeat(32) },
      { ...reference, hash: `sha256:${'ab'.repeat(32)}` },
      { ...reference, url: 'https://example.invalid/model.glb' },
      { ...reference, sizeBytes: imported.bytes.length + 1 },
      { ...reference, mediaType: 'image/png' },
    ];
    for (const reference of badReferences) {
      const bad = cloneDocument(doc);
      bad.scene.assets[imported.assetId]!.blob = reference as typeof bad.scene.assets[string]['blob'];
      expect(() => validateDocument(bad)).toThrow();
      expect(() => encodeSnapshot(bad)).toThrow();
      let reads = 0;
      await expect(verifyDocumentAssets(bad, async () => { reads++; return imported.bytes; })).rejects.toThrow();
      expect(reads).toBe(0);
    }
  });

  it('passes the complete reference to the host and propagates denied reads', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    const reference = resourceFixture(imported.operation.asset.sha256, imported.bytes.length);
    doc.scene.assets[imported.assetId]!.blob = reference;
    await expect(verifyDocumentAssets(doc, async received => {
      expect(received).toEqual(reference);
      throw new Error('Host denied this project/revision');
    })).rejects.toThrow('Host denied');
  });

  it('preserves persisted Canvas resources through local drafts without relabeling them', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const doc = applyOperations(createEmptyDocument(), [imported.operation]).document;
    doc.scene.assets[imported.assetId]!.blob = resourceFixture(imported.operation.asset.sha256, imported.bytes.length);
    const restored = await decodeDraft(encodeDraft(doc, new Map()));
    expect(restored.document).toEqual(doc);
    expect(restored.assets.size).toBe(0);
    expect(restored.missingAssets).toEqual([]);
  });
});

describe('Files produced by the fixed upstream Scene implementation', () => {
  it('matches recorded upstream fixture bytes', async () => {
    for (const file of upstream.files) {
      const bytes = fixture(file.file);
      expect(bytes.length).toBe(file.byteLength);
      expect(await sha256(bytes)).toBe(file.sha256);
    }
  });

  it('imports the original ZIP without losing identities, PBR overrides, light or view semantics', async () => {
    const imported = await importNative(fixture('upstream.scene.zip'));
    const doc = imported.document;
    expect(Object.keys(doc.scene.nodes)).toHaveLength(12);
    expect(doc.scene.nodes[upstream.selectedNodeId]).toMatchObject({
      kind: 'asset-node', instanceId: upstream.instanceId,
      materialOverride: { baseColor: '#2684ff', roughness: 0.3 },
    });
    expect(doc.scene.views).toEqual(createDeskDocument().scene.views);
    expect(doc.scene.environment).toEqual(createDeskDocument().scene.environment);
    expect(Object.values(doc.scene.nodes).filter(node => node.kind === 'light')).toHaveLength(1);
    const bounds = nodeBounds(doc, upstream.instanceId)!;
    expect(bounds.min[0]).toBeCloseTo(0.35, 5);
    expect(bounds.max[0]).toBeCloseTo(0.65, 5);
    const asset = doc.scene.assets[upstream.assetId]!;
    expect(asset.blob).toBeNull();
    expect(imported.assets.get(asset.sha256)).toEqual(fixture(upstream.sourceGlb));
    expect(() => encodeSnapshot(doc)).toThrow('pending');
    const exported = await exportNative(doc, async hash => imported.assets.get(hash)!);
    expect((await importNative(exported)).document).toEqual(doc);
    asset.blob = resourceFixture(asset.sha256, asset.byteLength);
    expect(decodeSnapshot(encodeSnapshot(doc))).toEqual(doc);
    expect(encodeSnapshot(doc).byteLength).toBeLessThan(SCENE_LIMITS.snapshotBytes);
  });

  it('explicitly rejects upstream private snapshot and draft formats', async () => {
    expect(() => decodeSnapshot(fixture('upstream.scene.cbor'))).toThrow('UniDocs tags');
    await expect(decodeDraft(fixture('upstream.draft.zip'))).rejects.toThrow('UniDocs');
  });
});
