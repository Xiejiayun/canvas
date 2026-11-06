import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { resourceFixture } from '../resource-fixture.js';
import { applyOperations, createAssetImport, createEmptyDocument, decodeSnapshot, encodeSnapshot, inspectGlb, parseGlb, verifyAssetBytes } from '@societas/scene-core';
import { compileQualityAsset, QUALITY_ASSET_LIMITS, QUALITY_OBJECT_SCHEMA, type QualityGeometry, type QualityObjectRecipe } from '../../src/quality-assets.js';
import { validateSchema } from '../../src/schema.js';

interface Accessor { bufferView: number; count: number; componentType: number; type: string; min?: number[]; max?: number[] }
interface BufferView { byteOffset: number; byteLength: number }
interface MeshData { positions: number[][]; normals: number[][]; uvs: number[][]; indices: number[] }
function readMesh(bytes: Uint8Array, index = 0): MeshData {
  const { json, binary } = parseGlb(bytes), accessors = json.accessors as Accessor[], views = json.bufferViews as BufferView[];
  const meshes = json.meshes as { primitives: { attributes: { POSITION: number; NORMAL: number; TEXCOORD_0: number }; indices: number }[] }[];
  const primitive = meshes[index]!.primitives[0]!;
  const read = (index: number): number[][] => {
    const accessor = accessors[index]!, buffer = views[accessor.bufferView]!, width = accessor.type === 'SCALAR' ? 1 : Number(accessor.type.slice(3));
    const view = new DataView(binary.buffer, binary.byteOffset + buffer.byteOffset, buffer.byteLength);
    return Array.from({ length: accessor.count }, (_, row) => Array.from({ length: width }, (_, column) => accessor.componentType === 5126 ? view.getFloat32((row * width + column) * 4, true) : view.getUint32((row * width + column) * 4, true)));
  };
  return { positions: read(primitive.attributes.POSITION), normals: read(primitive.attributes.NORMAL), uvs: read(primitive.attributes.TEXCOORD_0), indices: read(primitive.indices).flat() };
}
const subtract = (a: number[], b: number[]) => a.map((value, i) => value - b[i]!);
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
function volume(data: MeshData): number {
  let value = 0;
  for (let i = 0; i < data.indices.length; i += 3) value += dot(data.positions[data.indices[i]!]!, cross(data.positions[data.indices[i + 1]!]!, data.positions[data.indices[i + 2]!]!)) / 6;
  return value;
}
const single = (geometry: QualityGeometry): QualityObjectRecipe => ({ name: 'Product', parts: [{ key: 'body', geometry, material: { preset: 'ceramic' } }] });
const rounded: QualityGeometry = { type: 'rounded-box', size: [0.2, 0.15, 0.1], radius: 0.01 };
const vessel: QualityGeometry = { type: 'lathe', profile: [[0, 0], [0.05, 0], [0.05, 0.1], [0.04, 0.1], [0.04, 0.01], [0, 0.01]] };
const handle: QualityGeometry = { type: 'tube', path: [[0, 0, 0], [0, 0.12, 0], [0.10, 0.15, 0], [0.16, 0.1, 0], [0.16, 0, 0]], radius: 0.008 };

// Decode the emitted PNG independently of the compiler's fflate encoder.
function pixels(bytes: Uint8Array): Uint8Array {
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), width = view.getUint32(16), height = view.getUint32(20), compressed: Uint8Array[] = [];
  expect([width, height, bytes[24], bytes[25]]).toEqual([256, 256, 8, 6]);
  for (let offset = 8; offset < bytes.length;) {
    const size = view.getUint32(offset), type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    // Standard CRC-32 computed bitwise, separate from the production lookup table.
    let checksum = 0xffffffff;
    for (const value of bytes.subarray(offset + 4, offset + 8 + size)) { checksum ^= value; for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0); }
    expect((checksum ^ 0xffffffff) >>> 0).toBe(view.getUint32(offset + size + 8));
    if (type === 'IDAT') compressed.push(bytes.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const rows = inflateSync(Buffer.concat(compressed)), output = new Uint8Array(width * height * 4);
  expect(rows.length).toBe(height * (width * 4 + 1));
  for (let row = 0; row < height; row++) {
    expect(rows[row * (width * 4 + 1)]).toBe(1);
    for (let column = 0; column < width * 4; column++) output[row * width * 4 + column] = (rows[row * (width * 4 + 1) + column + 1]! + (column >= 4 ? output[row * width * 4 + column - 4]! : 0)) & 255;
  }
  return output;
}

describe('declarative quality assets', () => {
  it.each([rounded, { type: 'sphere', radius: 0.05 } as QualityGeometry, vessel, handle])('writes finite, outward, closed geometry for $type', geometry => {
    const data = readMesh(compileQualityAsset(single(geometry)).bytes), edges = new Map<string, number>();
    expect(data.indices.length / 3).toBeGreaterThan(100);
    expect(data.positions.length).toBe(data.normals.length); expect(data.positions.length).toBe(data.uvs.length);
    for (const position of data.positions) expect(position.every(Number.isFinite)).toBe(true);
    for (const normal of data.normals) expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
    for (const uv of data.uvs) expect(uv.every(Number.isFinite)).toBe(true);
    const key = (index: number) => data.positions[index]!.map(value => Math.round(value * 1e7)).join(',');
    for (let i = 0; i < data.indices.length; i += 3) {
      const [a, b, c] = data.indices.slice(i, i + 3) as [number, number, number], face = cross(subtract(data.positions[b]!, data.positions[a]!), subtract(data.positions[c]!, data.positions[a]!));
      expect(Math.hypot(...face)).toBeGreaterThan(1e-12);
      expect(dot(face, data.normals[a]!.map((value, axis) => value + data.normals[b]![axis]! + data.normals[c]![axis]!))).toBeGreaterThan(0);
      for (const [u, v] of [[a, b], [b, c], [c, a]]) { const edge = [key(u!), key(v!)].sort().join('|'); edges.set(edge, (edges.get(edge) ?? 0) + 1); }
    }
    expect(new Set(edges.values())).toEqual(new Set([2]));
    expect(volume(data)).toBeGreaterThan(0);
  });

  it('models true rounded corners while preserving exact authored outer dimensions', () => {
    const data = readMesh(compileQualityAsset(single(rounded)).bytes), half = [0.1, 0.075, 0.05], radius = 0.01;
    for (let axis = 0; axis < 3; axis++) {
      expect(Math.min(...data.positions.map(p => p[axis]!))).toBeCloseTo(-half[axis]!, 7);
      expect(Math.max(...data.positions.map(p => p[axis]!))).toBeCloseTo(half[axis]!, 7);
    }
    const corners = data.positions.filter(p => p.every((value, axis) => Math.abs(value) > half[axis]! - radius + 1e-6));
    expect(corners.length).toBeGreaterThan(100);
    for (const point of corners) expect(Math.hypot(...point.map((value, axis) => Math.abs(value) - half[axis]! + radius))).toBeCloseTo(radius, 7);
    expect(volume(data)).toBeLessThan(0.2 * 0.15 * 0.1);
  });

  it('matches analytic sphere and hollow-vessel volumes without filling the cavity', () => {
    const ball = readMesh(compileQualityAsset(single({ type: 'sphere', radius: 0.05 })).bytes), cup = readMesh(compileQualityAsset(single(vessel)).bytes);
    expect(volume(ball) / (4 / 3 * Math.PI * 0.05 ** 3)).toBeCloseTo(1, 2);
    expect(volume(cup) / (Math.PI * (0.05 ** 2 * 0.1 - 0.04 ** 2 * 0.09))).toBeCloseTo(1, 2);
    expect(cup.normals.some((normal, index) => dot(normal, [cup.positions[index]![0]!, 0, cup.positions[index]![2]!]) < -0.039)).toBe(true);
    const clockwise = { ...vessel, profile: [...vessel.profile].reverse() };
    expect(volume(readMesh(compileQualityAsset(single(clockwise)).bytes))).toBeCloseTo(volume(cup), 8);
  });

  it('uses planar wood UVs on horizontal lathe faces and creates curved, capped tubes', () => {
    const recipe = single(vessel); recipe.parts[0]!.material = { preset: 'walnut' };
    const cup = readMesh(compileQualityAsset(recipe).bytes);
    const horizontal = cup.normals.map((normal, index) => Math.abs(normal[1]!) > 0.999 ? index : -1).filter(index => index >= 0);
    expect(horizontal.length).toBeGreaterThan(100);
    for (const index of horizontal) { expect(cup.uvs[index]![0]).toBeCloseTo(cup.positions[index]![0]! / 0.3, 6); expect(cup.uvs[index]![1]).toBeCloseTo(cup.positions[index]![2]! / 0.3, 6); }
    const straight: QualityGeometry = { type: 'tube', path: [[0, 0, 0], [0, 0.2, 0]], radius: 0.01 };
    const pipe = readMesh(compileQualityAsset(single(straight)).bytes);
    expect(volume(pipe) / (Math.PI * 0.01 ** 2 * 0.2)).toBeCloseTo(1, 1);
    expect(pipe.normals.some(n => n[1] === -1)).toBe(true); expect(pipe.normals.some(n => n[1] === 1)).toBe(true);
    const curve = readMesh(compileQualityAsset(single(handle)).bytes);
    expect(curve.positions.some(p => p[0]! > 0.02 && p[0]! < 0.08 && p[1]! > 0.14)).toBe(true);
  });

  it('closes repeating texture seams around spheres, tapered lathes and tubes', () => {
    const geometries: QualityGeometry[] = [{ type: 'sphere', radius: 0.05 }, { type: 'lathe', profile: [[0, 0], [0.05, 0], [0.04, 0.06], [0.03, 0.1], [0, 0.1]] }, handle];
    for (const geometry of geometries) {
      const recipe = single(geometry); recipe.parts[0]!.material = { preset: 'leather' };
      const data = readMesh(compileQualityAsset(recipe).bytes), shared = new Map<string, number[]>();
      for (let i = 0; i < data.positions.length; i++) {
        // Caps and planar lathe ends have deliberate hard edges with separate UVs.
        if (Math.abs(data.normals[i]![1]!) > 0.999) continue;
        const key = [...data.positions[i]!, ...data.normals[i]!].map(value => Math.round(value * 1e6)).join(',');
        const previous = shared.get(key);
        if (previous) {
          const delta = data.uvs[i]![0]! - previous[0]!;
          expect(delta).toBeCloseTo(Math.round(delta), 6);
          expect(data.uvs[i]![1]).toBeCloseTo(previous[1]!, 6);
        } else shared.set(key, data.uvs[i]!);
      }
    }
  });

  it('embeds deterministic PBR maps, preserves linear color and shares material/texture resources', () => {
    const recipe: QualityObjectRecipe = { name: 'Material samples', parts: [
      { key: 'wood1', geometry: rounded, material: { preset: 'walnut', baseColor: '#808080' } },
      { key: 'wood2', geometry: rounded, material: { preset: 'walnut', baseColor: '#808080' }, position: [0.3, 0, 0] },
      { key: 'oak', geometry: rounded, material: { preset: 'oak' } },
      { key: 'cloth', geometry: rounded, material: { preset: 'linen' } },
      { key: 'leather', geometry: rounded, material: { preset: 'leather' } },
    ] };
    const result = compileQualityAsset(recipe), { json, binary } = parseGlb(result.bytes);
    expect(Buffer.compare(compileQualityAsset(recipe).bytes, result.bytes)).toBe(0);
    expect(json.materials).toHaveLength(4); expect(json.images).toHaveLength(9); expect(json.textures).toHaveLength(9);
    const materials = json.materials as { pbrMetallicRoughness: { baseColorFactor: number[]; baseColorTexture: { index: number }; metallicRoughnessTexture: { index: number } }; normalTexture: { index: number } }[];
    expect(materials[0]!.pbrMetallicRoughness.baseColorFactor[0]).toBeCloseTo(0.2158605, 6);
    expect(materials[0]!.pbrMetallicRoughness.baseColorTexture.index).toBe(materials[1]!.pbrMetallicRoughness.baseColorTexture.index);
    const images = json.images as { name: string; bufferView: number; mimeType: string }[], views = json.bufferViews as BufferView[];
    for (const image of images) {
      expect(image.mimeType).toBe('image/png'); const view = views[image.bufferView]!, data = pixels(binary.subarray(view.byteOffset, view.byteOffset + view.byteLength));
      if (image.name.endsWith('normal')) {
        expect(Math.min(...data.filter((_, i) => i % 4 === 2))).toBeGreaterThan(240);
        expect(new Set(data.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(2);
      } else if (image.name.endsWith('roughness')) {
        expect(new Set(data.filter((_, i) => i % 4 === 1)).size).toBeGreaterThan(2);
        expect(new Set(data.filter((_, i) => i % 4 === 2))).toEqual(new Set([255]));
      } else {
        expect(new Set(data.filter((_, i) => i % 4 === 0)).size).toBeGreaterThan(5);
        // Wood grain and fabric gaps now deliberately modulate albedo more than
        // the nearly white leather map; no preset becomes an opaque black mask.
        expect(Math.min(...data.filter((_, i) => i % 4 === 0))).toBeGreaterThan(image.name.startsWith('weave') ? 80 : image.name.startsWith('wood') ? 180 : 220);
      }
    }
    expect(result.bytes.length).toBeLessThan(2 * 1024 * 1024);
    expect(JSON.stringify(json)).not.toMatch(/"(?:uri|extensions|extensionsUsed|extensionsRequired)":/);
  });

  it('round-trips through trusted import and snapshot while parts stay independently editable', async () => {
    const recipe: QualityObjectRecipe = { name: 'Desk lamp', parts: [
      { key: 'base', name: 'Wood base', geometry: rounded, material: { preset: 'walnut' } },
      { key: 'shade', name: 'Ceramic shade', geometry: { type: 'sphere', radius: 0.05 }, material: { preset: 'ceramic' }, position: [0.1, 0.3, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
    ] };
    expect(() => validateSchema(recipe, QUALITY_OBJECT_SCHEMA)).not.toThrow();
    const compiled = compileQualityAsset(recipe), imported = await createAssetImport(compiled.bytes, recipe.name);
    expect(compiled.partNodeIndices).toEqual({ base: 1, shade: 2 });
    imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    const document = decodeSnapshot(encodeSnapshot(applyOperations(createEmptyDocument(), [imported.operation]).document));
    await verifyAssetBytes(document.scene.assets[imported.assetId]!, compiled.bytes);
    const parts = Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'asset-node'), base = parts.find(([, node]) => node.kind === 'asset-node' && node.sourceNodeIndex === compiled.partNodeIndices.base)!, shade = parts.find(([, node]) => node.kind === 'asset-node' && node.sourceNodeIndex === compiled.partNodeIndices.shade)!;
    expect(base[1].name).toBe('Wood base'); expect(shade[1].transform.position).toEqual([0.1, 0.3, 0]); expect(shade[1].transform.rotation).toEqual([0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    const changed = applyOperations(document, [{ type: 'setMaterial', ids: [base[0]], patch: { baseColor: '#ff0000' } }, { type: 'setTransform', id: base[0], transform: { position: [1, 0, 0] } }]).document;
    expect(changed.scene.nodes[shade[0]]).toEqual(document.scene.nodes[shade[0]]);
    expect(changed.scene.nodes[base[0]]!.transform.position).toEqual([1, 0, 0]);
    expect(inspectGlb(compiled.bytes).nodes).toHaveLength(3);
  });

  it('avoids a dominant repeated stripe in generated wood grain', () => {
    const { json, binary } = parseGlb(compileQualityAsset({ name: 'Walnut sample', parts: [{ key: 'wood', geometry: rounded, material: { preset: 'walnut' } }] }).bytes);
    const image = (json.images as { name: string; bufferView: number }[]).find(image => image.name === 'wood color')!;
    const view = (json.bufferViews as BufferView[])[image.bufferView]!, data = pixels(binary.subarray(view.byteOffset, view.byteOffset + view.byteLength));
    // The failed render's grain put >95% of row variation in one frequency.
    // This guards that concrete banding defect; it does not certify aesthetics.
    for (const row of [32, 96, 160, 224]) {
      const values = Array.from({ length: 256 }, (_, x) => data[(row * 256 + x) * 4]!);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const powers = Array.from({ length: 128 }, (_, offset) => {
        const frequency = offset + 1; let real = 0, imaginary = 0;
        values.forEach((value, x) => { const phase = 2 * Math.PI * frequency * x / values.length; real += (value - mean) * Math.cos(phase); imaginary += (value - mean) * Math.sin(phase); });
        return real * real + imaginary * imaginary;
      });
      expect(Math.max(...powers) / powers.reduce((sum, power) => sum + power, 0)).toBeLessThan(0.6);
    }
  });

  it('retains woven albedo contrast when the embedded texture is minified', () => {
    const { json, binary } = parseGlb(compileQualityAsset({ name: 'Fabric sample', parts: [{ key: 'fabric', geometry: rounded, material: { preset: 'linen' } }] }).bytes);
    const image = (json.images as { name: string; bufferView: number }[]).find(image => image.name === 'weave color')!;
    const view = (json.bufferViews as BufferView[])[image.bufferView]!, data = pixels(binary.subarray(view.byteOffset, view.byteOffset + view.byteLength));
    // Approximate a 4x mip level independently. The earlier map's standard
    // deviation fell to ~1.6/255, erasing fabric contrast in the fitted view.
    const samples: number[] = [];
    for (let y = 0; y < 256; y += 4) for (let x = 0; x < 256; x += 4) {
      let sum = 0;
      for (let row = y; row < y + 4; row++) for (let column = x; column < x + 4; column++) sum += data[(row * 256 + column) * 4]!;
      samples.push(sum / 16);
    }
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const deviation = Math.sqrt(samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length);
    expect(deviation).toBeGreaterThan(8);
  });

  it.each([
    { ...single(rounded), script: 'return arbitraryGeometry()' },
    { ...single(rounded), name: ' ' },
    { name: 'x', parts: [{ ...single(rounded).parts[0], position: [Infinity, 0, 0] }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], rotation: [0, 0, 0, 2] }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], rotation: [0, 0, 0, 0] }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], material: { preset: 'ceramic', roughness: NaN } }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], material: { preset: 'ceramic', url: 'https://invalid/texture.png' } }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], geometry: { type: 'sphere', radius: NaN } }] },
    { name: 'x', parts: [{ ...single(rounded).parts[0], geometry: { ...rounded, size: [1, 0, 1] } }] },
    { name: 'x', parts: [single(rounded).parts[0], single(rounded).parts[0]] },
  ])('rejects malformed or executable recipe input %#', recipe => { expect(() => compileQualityAsset(recipe)).toThrow(); });

  it('rejects intersecting profiles, closing duplicates and folded or intersecting tubes', () => {
    const invalid: QualityGeometry[] = [
      { type: 'lathe', profile: [[0, 0], [0.1, 0.1], [0.1, 0], [0, 0.1]] },
      { type: 'lathe', profile: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0]] },
      { type: 'lathe', profile: [[0, 0], [0, 0.1], [0, 0.2]] },
      { type: 'tube', radius: 0.01, path: [[0, 0, 0], [0.2, 0.2, 0], [0, 0.2, 0], [0.2, 0, 0]] },
      { type: 'tube', radius: 0.08, path: [[0, 0, 0], [0, 0.1, 0], [0.05, 0.1, 0], [0.2, 0, 0]] },
      { type: 'tube', radius: 0.01, path: [[0, 0, 0], [0, 0, 0], [0, 0.2, 0]] },
    ];
    for (const geometry of invalid) expect(() => compileQualityAsset(single(geometry))).toThrow();
  });

  it('enforces object, material and tessellation allocation budgets', () => {
    const parts = Array.from({ length: QUALITY_ASSET_LIMITS.parts + 1 }, (_, i) => ({ ...single(rounded).parts[0]!, key: `part${i}` }));
    expect(() => compileQualityAsset({ name: 'Too many parts', parts })).toThrow('1–32');
    expect(() => compileQualityAsset({ name: 'Too many materials', parts: parts.slice(0, 9).map((part, i) => ({ ...part, material: { preset: 'ceramic', roughness: i / 10 } })) })).toThrow('distinct materials');
    expect(() => compileQualityAsset({ name: 'Too many triangles', parts: parts.slice(0, 13).map(part => ({ ...part, geometry: { type: 'sphere', radius: 0.1 } })) })).toThrow('triangle allocation budget');
    expect(() => compileQualityAsset(single({ type: 'tube', radius: 0.01, path: Array.from({ length: 17 }, (_, i) => [0, i, 0]) }))).toThrow('2–16');
    expect(() => compileQualityAsset(single({ type: 'lathe', profile: Array.from({ length: 33 }, (_, i) => [i, i]) }))).toThrow('3–32');
  });
});
