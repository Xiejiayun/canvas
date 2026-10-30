import { describe, expect, it } from 'vitest';
import { crc32, deflateSync } from 'node:zlib';
import { encodeSceneValue } from '../src/codec.js';
import {
  applyOperations, createAssetImport, createEmptyDocument, encodeSnapshot, identityTransform,
  inspectGlb, measureScene, newId, parseGlb, SCENE_LIMITS, sceneSnapshotSchema, validateDocument, validateSchema,
  type SceneNode,
} from '../src/index.js';
import { makeGlb, triangleFixture } from './glb-fixtures.js';

const group = (name = 'group'): SceneNode => ({ name, kind: 'group', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() });

/** Extra legal JSON whitespace reaches an exact file-size boundary without forged asset metadata. */
function sizedTriangle(length: number, name: string): Uint8Array {
  const f = triangleFixture(); (f.json.nodes as { name: string }[])[0]!.name = name;
  const source = makeGlb(f.json, f.binary), jsonLength = new DataView(source.buffer).getUint32(12, true);
  const padding = length - source.length;
  if (padding < 0 || padding % 4) throw new Error('Invalid fixture length');
  const bytes = new Uint8Array(length); bytes.set(source.subarray(0, 20));
  bytes.fill(0x20, 20, 20 + jsonLength + padding); bytes.set(source.subarray(20, 20 + jsonLength), 20);
  bytes.set(source.subarray(20 + jsonLength), 20 + jsonLength + padding);
  const header = new DataView(bytes.buffer); header.setUint32(8, length, true); header.setUint32(12, jsonLength + padding, true);
  return bytes;
}

/** A complete decodable RGBA PNG, not only an IHDR header used as a size stub. */
function png2048(): Uint8Array {
  const chunk = (name: string, data: Uint8Array): Buffer => {
    const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(name, 4, 'ascii'); out.set(data, 8);
    out.writeUInt32BE(crc32(out.subarray(4, out.length - 4)), out.length - 4); return out;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(2048, 0); header.writeUInt32BE(2048, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((1 + 2048 * 4) * 2048))), chunk('IEND', new Uint8Array())]);
}

function texturedTriangle(png: Uint8Array, name: string): Uint8Array {
  const f = triangleFixture(), imageStride = Math.ceil(png.length / 4) * 4;
  (f.json.nodes as { name: string }[])[0]!.name = name;
  const binary = new Uint8Array(60 + 2 * imageStride); binary.set(f.binary); binary.set(new Uint8Array(new Float32Array([0, 0, 1, 0, 0, 1]).buffer), 36);
  const views = f.json.bufferViews as Record<string, unknown>[];
  views.push({ buffer: 0, byteOffset: 36, byteLength: 24 });
  (f.json.accessors as unknown[]).push({ bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' });
  for (let i = 0; i < 2; i++) { const byteOffset = 60 + i * imageStride; binary.set(png, byteOffset); views.push({ buffer: 0, byteOffset, byteLength: png.length }); }
  f.json.buffers = [{ byteLength: binary.length }]; f.json.images = [{ bufferView: 2, mimeType: 'image/png' }, { bufferView: 3, mimeType: 'image/png' }];
  f.json.textures = [{ source: 0 }, { source: 1 }]; f.json.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, emissiveTexture: { index: 1 } }];
  (f.json.meshes as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!.material = 0;
  ((f.json.meshes as { primitives: { attributes: Record<string, unknown> }[] }[])[0]!.primitives[0]!.attributes).TEXCOORD_0 = 1;
  return makeGlb(f.json, binary);
}

describe('Independent M1 budget boundary acceptance', () => {
  it('admits 500 nodes and atomically rejects a 501st node, including hidden nodes', () => {
    const document = createEmptyDocument();
    for (let i = 0; i < 500; i++) document.scene.nodes[newId()] = { ...group(), visible: false };
    validateDocument(document); const before = encodeSnapshot(document), target = Object.keys(document.scene.nodes)[0]!;
    expect(() => applyOperations(document, [
      { type: 'updateNode', id: target, patch: { name: 'must not persist' } },
      { type: 'createNode', id: newId(), node: group() },
    ])).toThrow('property count');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects a second visible shadow light after an earlier valid operation without partial mutation', () => {
    const document = createEmptyDocument(), light = newId(), target = newId();
    document.scene.nodes[target] = group();
    document.scene.nodes[light] = { ...group('light'), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 5, castShadow: true } };
    const before = encodeSnapshot(document);
    expect(() => applyOperations(document, [{ type: 'updateNode', id: target, patch: { name: 'must not persist' } }, { type: 'duplicate', ids: [light] }])).toThrow('shadowLights');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('accepts a valid GLB at exactly 8 MiB and rejects the same structure four bytes over', () => {
    expect(inspectGlb(sizedTriangle(8 * 1024 * 1024, 'at limit')).triangleCount).toBe(1);
    expect(() => inspectGlb(sizedTriangle(8 * 1024 * 1024 + 4, 'over limit'))).toThrow('8 MiB');
  });
  it('deduplicates shared bytes but rejects a third import above the 12 MiB total', async () => {
    const first = await createAssetImport(sizedTriangle(6 * 1024 * 1024, 'first'), 'first');
    const second = await createAssetImport(sizedTriangle(6 * 1024 * 1024, 'second'), 'second');
    const small = await createAssetImport(triangleFixture().bytes, 'over budget');
    const document = applyOperations(createEmptyDocument(), [first.operation, { type: 'duplicate', ids: [first.instanceId] }, second.operation]).document;
    expect(measureScene(document).assetBytes).toBe(12 * 1024 * 1024);
    const before = encodeSceneValue(document);
    expect(() => applyOperations(document, [small.operation])).toThrow('assetBytes');
    expect(encodeSceneValue(document)).toEqual(before);
  });
  it('enforces aggregate decoded texture memory across individually valid GLBs', async () => {
    const png = png2048(), first = await createAssetImport(texturedTriangle(png, 'first'), 'first');
    const second = await createAssetImport(texturedTriangle(png, 'second'), 'second');
    expect(first.operation.asset.metadata.maxTextureDimension).toBe(2048);
    expect(first.operation.asset.metadata.textureBytes).toBeLessThan(64 * 1024 * 1024);
    const document = applyOperations(createEmptyDocument(), [first.operation, { type: 'duplicate', ids: [first.instanceId] }]).document;
    expect(measureScene(document).textureBytes).toBe(first.operation.asset.metadata.textureBytes);
    const before = encodeSceneValue(document);
    expect(() => applyOperations(document, [second.operation])).toThrow('textureBytes');
    expect(encodeSceneValue(document)).toEqual(before);
  });
  it('checks encoded snapshot bytes independently of structural schema property limits', () => {
    const document = createEmptyDocument();
    for (let i = 0; i < 1500; i++) document.scene.materials[newId()] = { name: '场'.repeat(256), type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
    validateSchema(document, sceneSnapshotSchema as Record<string, unknown>);
    expect(encodeSceneValue(document).length).toBeGreaterThan(SCENE_LIMITS.snapshotBytes);
    expect(() => validateDocument(document)).toThrow('snapshotBytes');
  });
  it('rejects four GPU texture variants of one image instead of counting only decoded source pixels', () => {
    const { json, binary } = parseGlb(texturedTriangle(png2048(), 'sampler variants'));
    json.images = [(json.images as unknown[])[0]];
    json.samplers = [{ wrapS: 10497 }, { wrapS: 33071 }, { wrapS: 33648 }, { wrapS: 10497, wrapT: 33071 }];
    json.textures = [0, 1, 2, 3].map(sampler => ({ source: 0, sampler }));
    json.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } }, emissiveTexture: { index: 1 }, normalTexture: { index: 3 } }];
    // Four 2048² RGBA textures including mipmaps need ~85.33 MiB despite a single image entry.
    expect(() => inspectGlb(makeGlb(json, binary))).toThrow('64 MiB');
  });
  it('shares identical normalized sampler/color-space variants and reserves both color-space uses', () => {
    const { json, binary } = parseGlb(texturedTriangle(png2048(), 'shared sampler'));
    json.images = [(json.images as unknown[])[0]];
    json.samplers = [{}, { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
    json.textures = [{ source: 0 }, { source: 0, sampler: 0 }, { source: 0, sampler: 1 }];
    json.materials = [0, 1, 2].map(index => ({ pbrMetallicRoughness: { baseColorTexture: { index } } }));
    expect(inspectGlb(makeGlb(json, binary)).textureBytes).toBe(22_369_622);
    (json.materials as Record<string, unknown>[])[0]!.normalTexture = { index: 0 };
    expect(inspectGlb(makeGlb(json, binary)).textureBytes).toBe(44_739_244);
  });
});
