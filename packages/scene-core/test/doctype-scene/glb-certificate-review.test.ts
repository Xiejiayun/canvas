import { afterEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { createEmptyDocument, encodeSnapshot, exportSceneStl, identityTransform, prepareSceneGlb, SceneError, type Geometry, type SceneDocument, type SceneNode, type Transform, type Vec3 } from '@societas/scene-core';
import * as documents from '../../src/document.js';
import { auditGlbPlacement } from '../../src/mesh-export-audit.js';
import { MeshExportBudget } from '../../src/mesh-export-budget.js';
import { extrusion, length, rectangle, sid, sketchFixture } from './sketch-fixtures.js';

const id = (n: number): string => `ae140000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const material = id(999);
const realValidateDocument = documents.validateDocumentGeometry;
type Primitive = Extract<SceneNode, { kind: 'primitive' }>;
const shape: Geometry = { type: 'box', width: .03, height: .02, depth: .01 };
function box(geometry: Geometry = shape, parentId: string | null = null, transform = identityTransform()): Primitive {
  return { kind: 'primitive', name: 'Box', parentId, order: 0, visible: true, locked: false, materialId: material, geometry: structuredClone(geometry), transform };
}
function scene(...nodes: [string, SceneNode][]): SceneDocument {
  const document = createEmptyDocument();
  document.scene.materials[material] = { name: 'Blue', type: 'standard', baseColor: '#2563eb', roughness: .35, metalness: .2 };
  document.scene.nodes = Object.fromEntries(nodes);
  return document;
}
function group(parentId: string | null, transform: Transform): SceneNode {
  return { kind: 'group', name: 'Parent', parentId, order: 0, visible: true, locked: false, transform };
}
const rotation = (axis: Vec3, radians: number): Transform['rotation'] => new Quaternion().setFromAxisAngle(new Vector3(...axis).normalize(), radians).toArray();
const matrix = (t: Transform): Matrix4 => new Matrix4().compose(new Vector3(...t.position), new Quaternion(...t.rotation), new Vector3(...t.scale));
function world(document: SceneDocument, nodeId: string): Matrix4 {
  const node = document.scene.nodes[nodeId]!;
  return node.parentId === null ? matrix(node.transform) : world(document, node.parentId).multiply(matrix(node.transform));
}
function signedVolume(positions: number[], indices: number[]): number {
  let volume = 0;
  for (let cursor = 0; cursor < indices.length; cursor += 3) {
    const [a, b, c] = [0, 1, 2].map(offset => new Vector3().fromArray(positions, indices[cursor + offset]! * 3));
    volume += a!.dot(b!.cross(c!)) / 6;
  }
  return volume;
}
function boundary(min: Vec3, max: Vec3): { positions: number[]; indices: number[] } {
  return {
    positions: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].flatMap(point => point.map((value, axis) => value ? max[axis]! : min[axis]!)),
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
  };
}
afterEach(() => vi.restoreAllMocks());

describe('GLB local certificate and independent instance placement review', () => {
  it('does not confuse equal-bounds/equal-count plates with different holes', () => {
    const document = sketchFixture(), second = rectangle();
    second.primitives[sid(5)] = { type: 'circle', center: [length(40), length(20)], radius: length(6) };
    document.scene.sketches[sid(101)] = second;
    document.scene.nodes[sid(201)] = { ...extrusion(sid(101)), name: 'Larger hole', order: 1 };
    const before = encodeSnapshot(document), output = prepareSceneGlb(document);
    const [small, large] = output.meshes;
    expect(small!.positions.length).toBe(large!.positions.length);
    expect(small!.indices.length).toBe(large!.indices.length);
    expect(small!.positions).not.toEqual(large!.positions);
    for (const [mesh, radius] of [[small!, 5], [large!, 6]] as const) {
      const polygonHoleArea = 128 * radius ** 2 * Math.sin(Math.PI / 128);
      expect(signedVolume(mesh.positions, mesh.indices) * 1e9).toBeCloseTo((80 * 40 - polygonHoleArea) * 5, 2);
    }
    expect(output.report.certifiedMeshes).toBe(2);
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('keeps distinct double sources distinct when their Float32 vertices coincide', () => {
    const document = scene([id(1), box({ type: 'box', width: 1 + 1e-8, height: 1, depth: 1 })], [id(2), box({ type: 'box', width: 1 + 2e-8, height: 1, depth: 1 })]);
    const output = prepareSceneGlb(document);
    expect(output.meshes[0]!.positions).toEqual(output.meshes[1]!.positions);
    expect(output.report.volumeDelta).toBeCloseTo(3e-8, 14);
    expect(output.report.maxVertexDisplacement).toBeCloseTo(1e-8, 14);
  });

  it('does not reuse a Float32-equivalent certificate for source vertices with an open edge', () => {
    const document = sketchFixture(rectangle(false)), cube = boundary([-.5, -.5, -.5], [.5, .5, .5]);
    const positions = cube.indices.flatMap(index => cube.positions.slice(index * 3, index * 3 + 3));
    const indices = Array.from({ length: cube.indices.length }, (_, index) => index), corrupt = [...positions];
    corrupt[0] = corrupt[0]! + 1e-8;
    expect(corrupt).not.toEqual(positions);
    expect(corrupt.map(Math.fround)).toEqual(positions.map(Math.fround));
    // Inject two evaluator outputs: the first has intentionally split but
    // coincident face vertices; only the second has an actual source-space gap.
    vi.spyOn(documents, 'validateDocumentGeometry').mockImplementation((value, budget) => {
      const result = realValidateDocument(value, budget);
      for (const nodeId of [sid(200), sid(201)]) {
        const geometry = result.evaluation!.geometries[nodeId];
        if (!geometry) continue;
        if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
        result.evaluation!.geometries[nodeId] = { ...geometry, positions: nodeId === sid(200) ? positions : corrupt, indices };
      }
      return result;
    });
    expect(prepareSceneGlb(document).report.certifiedMeshes).toBe(1);
    document.scene.nodes[sid(201)] = { ...extrusion(), name: 'Injected source gap', order: 1 };
    expect(() => prepareSceneGlb(document)).toThrow(/two oppositely|incident|boundary|orientation/);
  });

  it('measures each shared mesh under its own nested nonuniform TRS using an independent world oracle', () => {
    const document = scene(
      [id(10), group(null, { position: [1, 2, -3], rotation: rotation([0, 0, 1], .3), scale: [2, 1.5, .75] })],
      [id(11), group(id(10), { position: [.01, .02, .03], rotation: rotation([0, 1, 0], .6), scale: [.6, 2, 1.1] })],
      [id(20), group(null, { position: [-4, 3, 2], rotation: rotation([1, 1, 1], .8), scale: [.5, 3, 2] })],
      [id(1), box(shape, id(11), { position: [.005, 0, .002], rotation: rotation([1, 0, 0], .2), scale: [1.2, .9, 1.3] })],
      [id(2), box(shape, id(20), { ...identityTransform(), position: [0, .01, 0], scale: [2, .7, 1] })],
    );
    const before = encodeSnapshot(document), output = prepareSceneGlb(document);
    const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
    let displacement = 0, volumeDelta = 0;
    const dimensions = [.03, .02, .01], originalVolume = dimensions.reduce((a, b) => a * b, 1);
    const encodedVolume = dimensions.reduce((product, value) => product * (2 * Math.fround(value / 2)), 1);
    for (const nodeId of [id(1), id(2)]) {
      const placement = world(document, nodeId);
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
        const point = [x * .015, y * .01, z * .005];
        const source = new Vector3(...point).applyMatrix4(placement), encoded = new Vector3(...point.map(Math.fround)).applyMatrix4(placement);
        displacement = Math.max(displacement, source.distanceTo(encoded));
        encoded.toArray().forEach((value, axis) => { minimum[axis] = Math.min(minimum[axis]!, value); maximum[axis] = Math.max(maximum[axis]!, value); });
      }
      volumeDelta += Math.abs(originalVolume - encodedVolume) * Math.abs(placement.determinant());
    }
    output.report.bounds!.min.forEach((value, axis) => expect(value).toBeCloseTo(minimum[axis]!, 12));
    output.report.bounds!.max.forEach((value, axis) => expect(value).toBeCloseTo(maximum[axis]!, 12));
    expect(output.report.maxVertexDisplacement).toBeCloseTo(displacement, 13);
    expect(output.report.volumeDelta).toBeCloseTo(volumeDelta, 14);
    expect(output.report.certifiedMeshes).toBe(2);
    expect(output.meshes[0]!.positions).toEqual(output.meshes[1]!.positions);
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('isolates returned arrays and invalidates source changes across calls', () => {
    const document = scene([id(1), box()], [id(2), box()]), before = encodeSnapshot(document);
    const first = prepareSceneGlb(document), unaffected = structuredClone(first.meshes[1]);
    first.meshes[0]!.positions.fill(99); first.meshes[0]!.indices.fill(0); first.report.bounds!.min.fill(99);
    expect(first.meshes[1]).toEqual(unaffected);
    expect(encodeSnapshot(document)).toEqual(before);
    (document.scene.nodes[id(1)] as Primitive).geometry = { type: 'box', width: .04, height: .02, depth: .01 };
    const second = prepareSceneGlb(document);
    expect(Math.max(...second.meshes[0]!.positions.filter((_, index) => index % 3 === 0))).toBe(Math.fround(.02));
    expect(second.meshes[1]).toEqual(unaffected);
  });

  it('includes the entire index sequence in certificate reuse, rejecting a flipped face with identical positions', () => {
    const document = sketchFixture(rectangle(false));
    document.scene.nodes[sid(201)] = { ...extrusion(), name: 'Injected index corruption', order: 1 };
    // Deliberately inject corrupt generated data at the evaluator boundary. This
    // isolates exporter certification from the earlier source-contract checks.
    vi.spyOn(documents, 'validateDocumentGeometry').mockImplementation((value, budget) => {
      const result = realValidateDocument(value, budget), geometry = result.evaluation!.geometries[sid(201)]!;
      if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
      const indices = [...geometry.indices]; [indices[0], indices[1]] = [indices[1]!, indices[0]!];
      result.evaluation!.geometries[sid(201)] = { ...geometry, indices };
      return result;
    });
    expect(() => prepareSceneGlb(document)).toThrow(/two oppositely|incident|orientation/);
  });

  it('still rejects a generated local manifold that intersects beyond a common vertex', () => {
    const document = sketchFixture(rectangle(false));
    vi.spyOn(documents, 'validateDocumentGeometry').mockImplementation((value, budget) => {
      const result = realValidateDocument(value, budget), geometry = result.evaluation!.geometries[sid(200)]!;
      if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
      result.evaluation!.geometries[sid(200)] = { ...geometry,
        positions: [1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0, 0, 0, 1, 2, 0, .5],
        indices: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 1, 0, 5, 2, 1, 5, 3, 2, 5, 0, 3, 5],
      };
      return result;
    });
    expect(() => prepareSceneGlb(document)).toThrow(/common vertex|intersect|cross/);
  });

  it('checks encoded local contacts separately when Float32 closes a gap without collapsing individual faces', () => {
    const document = sketchFixture(rectangle(false)), a = boundary([100, 0, 0], [101, 1, 1]), b = boundary([101 + 1e-6, .25, .25], [102, .75, .75]);
    vi.spyOn(documents, 'validateDocumentGeometry').mockImplementation((value, budget) => {
      const result = realValidateDocument(value, budget), geometry = result.evaluation!.geometries[sid(200)]!;
      if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
      result.evaluation!.geometries[sid(200)] = { ...geometry, positions: [...a.positions, ...b.positions], indices: [...a.indices, ...b.indices.map(index => index + a.positions.length / 3)] };
      return result;
    });
    expect(() => prepareSceneGlb(document)).toThrow(/overlap|touch|intersect/);
  });

  it('rejects generated local coordinates that collapse in Float32 encoding', () => {
    const document = sketchFixture(rectangle(false)), before = encodeSnapshot(document);
    // The source evaluator already rejects such sketches; inject this boundary
    // explicitly to exercise the exporter's independent Float32 certificate.
    vi.spyOn(documents, 'validateDocumentGeometry').mockImplementation((value, budget) => {
      const result = realValidateDocument(value, budget), geometry = result.evaluation!.geometries[sid(200)]!;
      if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
      result.evaluation!.geometries[sid(200)] = { ...geometry, ...boundary([1e9, 0, 0], [1e9 + 1, 1, 1]) };
      return result;
    });
    expect(() => prepareSceneGlb(document)).toThrow(SceneError);
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it.each(['translation-collapse', 'matrix-overflow', 'underflow'] as const)('rejects unrepresentable world placement: %s', kind => {
    const parent = identityTransform(), child = identityTransform();
    if (kind === 'translation-collapse') parent.position = [1e15, 1e15, 1e15];
    if (kind === 'underflow') child.scale = [1e-200, 1e-200, 1e-200];
    const document = scene([id(10), group(null, parent)], [id(1), box(shape, id(10), child)]);
    if (kind === 'matrix-overflow') {
      let parentId: string | null = null;
      for (let index = 0; index < 22; index++) {
        const nodeId = id(100 + index);
        document.scene.nodes[nodeId] = group(parentId, { ...identityTransform(), scale: [1e15, 1e15, 1e15] });
        parentId = nodeId;
      }
      document.scene.nodes[id(1)]!.parentId = parentId;
    }
    const before = encodeSnapshot(document);
    expect(() => realValidateDocument(document)).not.toThrow();
    expect(() => prepareSceneGlb(document)).toThrow(SceneError);
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('rejects injected opposing face directions when raw normal products overflow to NaN', () => {
    // Helper-boundary corruption: this is not claimed to be producible by a
    // Float32 GLB. Equal volume and permitted displacement isolate orientation.
    const size = 1e100, thin = 1e-7;
    const source = [0, 0, 0, size, 0, 0, .5 * size, thin * size, thin * size, 0, 0, size];
    const encoded = [...source]; encoded[8] = -2 * thin * size;
    const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    expect(() => auditGlbPlacement(source, encoded, indices, new MeshExportBudget())).toThrow(/reverses/);
  });

  it('accepts equal tiny face directions when raw normal products would underflow to zero', () => {
    const size = 1e-100, thin = 1e-7;
    const source = [0, 0, 0, size, 0, 0, .5 * size, thin * size, thin * size, 0, 0, size];
    const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    const result = auditGlbPlacement(source, [...source], indices, new MeshExportBudget());
    expect(result.displacement).toBe(0);
    expect(result.volumeDelta).toBe(0);
    expect(result.source.volume).toBeGreaterThan(0);
  });

  it('keeps STL global contact rejection for repeated local meshes', () => {
    const document = scene([id(1), box()], [id(2), box()]);
    expect(prepareSceneGlb(document).report.certifiedMeshes).toBe(2);
    expect(() => exportSceneStl(document)).toThrow(/duplicate|intersect|touch/);
  });
});
