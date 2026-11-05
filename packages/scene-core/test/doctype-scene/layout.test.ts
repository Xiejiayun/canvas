import { describe, expect, it, vi } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { resourceFixture } from '../resource-fixture.js';
import { encodeSceneValue } from '../../src/codec.js';
import {
  applyOperations, cloneDocument, compileAlignment, compileArray, compileDistribution, createAssetImport, createEmptyDocument,
  encodeSnapshot, identityTransform, measureScene, SceneError, SceneHistory, SCENE_LIMITS, sceneSnapshotSchema,
  previewAlignment, previewArray, previewDistribution, validateDocument, validateOperations, verifyDocumentAssets,
  type ArrayOptions, type Axis, type SceneDocument, type SceneNode, type Transform, type Vec3,
} from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';

const id = (number: number): string => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const a = id(1), b = id(2), c = id(3), material = id(9000), parent = id(4), child = id(5);
const group = (name: string, parentId: string | null = null): SceneNode => ({ kind: 'group', name, parentId, order: 0, visible: true, locked: false, transform: identityTransform() });
function box(name: string, position: Vec3, width: number, parentId: string | null = null): SceneNode {
  return { ...group(name, parentId), kind: 'primitive', transform: { ...identityTransform(), position }, materialId: material, geometry: { type: 'box', width, height: 2, depth: 3 } };
}
function fixture(): SceneDocument {
  const document = createEmptyDocument();
  document.scene.materials[material] = { name: 'Blue', type: 'standard', baseColor: '#5385c5', roughness: 0.6, metalness: 0 };
  document.scene.nodes[a] = box('A', [8, 2, 1], 2);
  document.scene.nodes[b] = box('B', [-4, -2, 3], 4);
  document.scene.nodes[c] = box('C', [2, 1, -3], 6);
  return validateDocument(document);
}
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown; try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code);
}
// Independent double-precision Three matrices/corners, rather than the layout
// compiler or core nodeBounds, predict all transformed hierarchy expectations.
function matrix(document: SceneDocument, nodeId: string): Matrix4 {
  const node = document.scene.nodes[nodeId]!, t = node.transform;
  const local = new Matrix4().compose(new Vector3(...t.position), new Quaternion(...t.rotation), new Vector3(...t.scale));
  return node.parentId === null ? local : matrix(document, node.parentId).multiply(local);
}
function worldBounds(document: SceneDocument, nodeId: string): { min: Vec3; max: Vec3 } {
  const node = document.scene.nodes[nodeId]!;
  if (node.kind !== 'primitive' || node.geometry.type !== 'box') throw new Error('Independent fixture requires a box');
  const half = [node.geometry.width / 2, node.geometry.height / 2, node.geometry.depth / 2];
  const corners: Vector3[] = [];
  for (const x of [-half[0]!, half[0]!]) for (const y of [-half[1]!, half[1]!]) for (const z of [-half[2]!, half[2]!]) corners.push(new Vector3(x, y, z).applyMatrix4(matrix(document, nodeId)));
  return { min: [0, 1, 2].map(axis => Math.min(...corners.map(point => point.getComponent(axis)))) as Vec3, max: [0, 1, 2].map(axis => Math.max(...corners.map(point => point.getComponent(axis)))) as Vec3 };
}
function transformedFixture(): SceneDocument {
  const document = fixture();
  document.scene.nodes[parent] = { ...group('Scaled parent'), transform: { position: [1, 2, -3], rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.7).toArray() as Transform['rotation'], scale: [2, 3, 0.5] } };
  document.scene.nodes[b]!.parentId = parent;
  document.scene.nodes[b]!.transform.rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4).toArray() as Transform['rotation'];
  document.scene.nodes[b]!.transform.scale = [0.7, 1.1, 1.3];
  return validateDocument(document);
}

describe('World-axis alignment and clear-gap distribution', () => {
  it.each(['min', 'center', 'max'] as const)('aligns %s to the first selected root without moving that reference or unrelated axes', anchor => {
    const document = fixture(), before = encodeSnapshot(document), history = new SceneHistory(document);
    const coordinate = (nodeId: string): number => { const bounds = worldBounds(document, nodeId); return anchor === 'center' ? (bounds.min[0] + bounds.max[0]) / 2 : bounds[anchor][0]; };
    const operations = previewAlignment(document, [c, a, b], 0, anchor);
    expect(operations).toEqual(compileAlignment(document, [c, a, b], 0, anchor));
    history.apply(operations);
    expect(history.current.scene.nodes[c]).toEqual(document.scene.nodes[c]);
    for (const nodeId of [a, b]) {
      expect(history.current.scene.nodes[nodeId]!.transform.position[0]).toBeCloseTo(document.scene.nodes[nodeId]!.transform.position[0] + coordinate(c) - coordinate(nodeId), 10);
      expect(history.current.scene.nodes[nodeId]!.transform.position.slice(1)).toEqual(document.scene.nodes[nodeId]!.transform.position.slice(1));
    }
    expect(encodeSnapshot(document)).toEqual(before); expect(encodeSnapshot(history.undo())).toEqual(before); expect(history.canUndo).toBe(false);
  });
  it('deduplicates parent/child selections before choosing the reference', () => {
    const document = fixture(); document.scene.nodes[parent] = group('Parent'); document.scene.nodes[b]!.parentId = parent;
    const operations = compileAlignment(document, [b, a, parent, b, a], 0, 'min');
    expect(operations).toEqual([{ type: 'translate', id: parent, delta: [13, 0, 0], space: 'world' }]);
    const result = applyOperations(document, operations).document;
    expect(result.scene.nodes[b]).toEqual(document.scene.nodes[b]); expect(result.scene.nodes[a]).toEqual(document.scene.nodes[a]);
    expect(worldBounds(result, b).min[0]).toBe(7);
  });
  it.each([0, 0.125, 3])('distributes unequal widths with a clear gap of %s, in world-bound order', gap => {
    const document = fixture(), before = encodeSnapshot(document);
    const operations = previewDistribution(document, [a, c, b], 0, gap);
    expect(operations).toEqual(compileDistribution(document, [a, c, b], 0, gap));
    const result = applyOperations(document, operations).document;
    expect(result.scene.nodes[b]).toEqual(document.scene.nodes[b]);
    expect(worldBounds(result, c).min[0] - worldBounds(result, b).max[0]).toBeCloseTo(gap, 10);
    expect(worldBounds(result, a).min[0] - worldBounds(result, c).max[0]).toBeCloseTo(gap, 10);
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('preserves selection order when world minima tie', () => {
    const document = fixture(); document.scene.nodes[a]!.transform.position[0] = 0; document.scene.nodes[b]!.transform.position[0] = 1;
    const result = applyOperations(document, compileDistribution(document, [b, a], 0, 1)).document;
    expect(result.scene.nodes[b]).toEqual(document.scene.nodes[b]); expect(result.scene.nodes[a]!.transform.position[0]).toBe(5);
  });
  it.each([0, 1, 2] as Axis[])('uses world AABBs and preserves local rotation/scale under a rotated nonuniform parent on axis %s', dimension => {
    const document = transformedFixture(), original = document.scene.nodes[b]!.transform;
    const aligned = applyOperations(document, compileAlignment(document, [a, b], dimension, 'max')).document;
    expect(worldBounds(aligned, b).max[dimension]).toBeCloseTo(worldBounds(document, a).max[dimension], 4);
    expect(aligned.scene.nodes[b]!.transform.rotation).toEqual(original.rotation); expect(aligned.scene.nodes[b]!.transform.scale).toEqual(original.scale);
    const ordered = [a, b, c].sort((left, right) => worldBounds(document, left).min[dimension] - worldBounds(document, right).min[dimension]);
    const distributed = applyOperations(document, compileDistribution(document, [c, a, b], dimension, 0.25)).document;
    expect(distributed.scene.nodes[ordered[0]!]).toEqual(document.scene.nodes[ordered[0]!]);
    for (let index = 1; index < ordered.length; index++) expect(worldBounds(distributed, ordered[index]!).min[dimension] - worldBounds(distributed, ordered[index - 1]!).max[dimension]).toBeCloseTo(0.25, 4);
  });
  it('does not silently exclude hidden geometry from alignment', () => {
    const document = fixture(); document.scene.nodes[b]!.visible = false;
    const result = applyOperations(document, compileAlignment(document, [a, b], 0, 'center')).document;
    expect(result.scene.nodes[b]!.transform.position[0]).toBe(8); expect(result.scene.nodes[b]!.visible).toBe(false);
  });
  it('returns no operations when already aligned/distributed, with one root, or with an empty selection', () => {
    const document = fixture(), aligned = applyOperations(document, compileAlignment(document, [a, b], 0, 'center')).document;
    const distributed = applyOperations(document, compileDistribution(document, [a, b, c], 0, 1)).document;
    expect(compileAlignment(aligned, [a, b], 0, 'center')).toEqual([]); expect(compileDistribution(distributed, [a, b, c], 0, 1)).toEqual([]);
    for (const ids of [[], [a]]) { expect(compileAlignment(document, ids, 0, 'min')).toEqual([]); expect(compileDistribution(document, ids, 0, 0)).toEqual([]); }
  });
});

describe('Atomic two-dimensional arrays', () => {
  it('copies original roots into every non-source cell, retains relative positions, and undoes as one batch', () => {
    const document = transformedFixture(), before = encodeSnapshot(document), history = new SceneHistory(document);
    const options: ArrayOptions = { axes: [0, 2], counts: [3, 2], spacing: [4, 7] }, operations = compileArray(document, [a, b, a], options);
    expect(previewArray(document, [a, b, a], options)).toEqual(operations);
    expect(operations).toHaveLength(5);
    expect(operations.map(operation => operation.type === 'duplicate' ? operation.worldOffset : null)).toEqual([[4, 0, 0], [8, 0, 0], [0, 0, 7], [4, 0, 7], [8, 0, 7]]);
    history.apply(operations);
    expect(Object.keys(history.current.scene.nodes)).toHaveLength(Object.keys(document.scene.nodes).length + 10);
    for (const nodeId of [a, b]) {
      expect(history.current.scene.nodes[nodeId]).toEqual(document.scene.nodes[nodeId]);
      const source = document.scene.nodes[nodeId]!, origin = new Vector3().setFromMatrixPosition(matrix(document, nodeId));
      const offsets = Object.entries(history.current.scene.nodes).filter(([, node]) => node.name === `${source.name} 副本`).map(([copyId, node]) => {
        expect(node.parentId).toBe(source.parentId); expect(node.transform.rotation).toEqual(source.transform.rotation); expect(node.transform.scale).toEqual(source.transform.scale);
        return new Vector3().setFromMatrixPosition(matrix(history.current, copyId)).sub(origin).toArray();
      });
      for (const expected of [[4, 0, 0], [8, 0, 0], [0, 0, 7], [4, 0, 7], [8, 0, 7]]) expect(offsets.some(offset => offset.every((value, axis) => Math.abs(value - expected[axis]!) < 1e-5))).toBe(true);
    }
    const result = encodeSnapshot(history.current);
    expect(encodeSnapshot(document)).toEqual(before); expect(encodeSnapshot(history.undo())).toEqual(before); expect(history.canUndo).toBe(false); expect(encodeSnapshot(history.redo())).toEqual(result);
    options.spacing[0] = 100; expect(operations[0]!.type === 'duplicate' && operations[0]!.worldOffset).toEqual([4, 0, 0]);
  });
  it('copies a parent with selected descendants exactly once and preserves internal local transforms', () => {
    const document = fixture(); document.scene.nodes[parent] = group('Parent'); document.scene.nodes[b]!.parentId = parent;
    const result = applyOperations(document, compileArray(document, [b, parent, parent], { axes: [1, 2], counts: [2, 1], spacing: [5, 0] })).document;
    const clones = Object.entries(result.scene.nodes).filter(([nodeId]) => !document.scene.nodes[nodeId]); expect(clones).toHaveLength(2);
    const root = clones.find(([, node]) => node.name === 'Parent 副本')!, descendant = clones.find(([, node]) => node.name === 'B')!;
    expect(root[1].transform.position).toEqual([0, 5, 0]); expect(descendant[1].parentId).toBe(root[0]); expect(descendant[1].transform).toEqual(document.scene.nodes[b]!.transform);
  });
  it('keeps the old duplicate behavior when worldOffset is absent', () => {
    const document = transformedFixture(), result = applyOperations(document, [{ type: 'duplicate', ids: [b] }]).document;
    const copy = Object.values(result.scene.nodes).find(node => node.name === 'B 副本')!;
    expect(copy.transform).toEqual(document.scene.nodes[b]!.transform); expect(copy.parentId).toBe(parent);
    expect(validateOperations([{ type: 'duplicate', ids: [b], worldOffset: [1, 2, 3] }])).toHaveLength(1);
  });
  it('duplicates complete verified GLB instances while sharing the same Canvas resource reference and asset resource budgets', async () => {
    const fixture = triangleFixture(), imported = await createAssetImport(fixture.bytes, 'Triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    const document = applyOperations(createEmptyDocument(), [imported.operation]).document, before = encodeSnapshot(document), budget = measureScene(document);
    const internal = Object.keys(document.scene.nodes).find(nodeId => document.scene.nodes[nodeId]!.kind === 'asset-node')!;
    const result = applyOperations(document, compileArray(document, [internal, imported.instanceId], { axes: [0, 1], counts: [2, 2], spacing: [4, 6] })).document;
    expect(Object.keys(result.scene.nodes)).toHaveLength(8); expect(Object.keys(result.scene.assets)).toEqual([imported.assetId]);
    expect(result.scene.assets[imported.assetId]!.blob!.hash).toBe(`sha256:${imported.operation.asset.sha256}`);
    expect(measureScene(result)).toMatchObject({ nodes: 8, triangles: 4, assetBytes: budget.assetBytes, textureBytes: budget.textureBytes });
    const instances = Object.entries(result.scene.nodes).filter(([, node]) => node.kind === 'asset-instance'); expect(instances).toHaveLength(4);
    for (const [instanceId] of instances) {
      const children = Object.values(result.scene.nodes).filter(node => node.kind === 'asset-node' && node.instanceId === instanceId);
      expect(children).toHaveLength(1); expect(children[0]!.parentId).toBe(instanceId); expect(children[0]!.transform).toEqual(document.scene.nodes[internal]!.transform);
    }
    await verifyDocumentAssets(result, async reference => { expect(reference).toEqual(imported.operation.asset.blob); return fixture.bytes; });
    expect(encodeSnapshot(document)).toEqual(before);
    expectCode(() => compileArray(document, [internal], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] }), 'unsupported_asset_edit');
  });
  it('allows the exact 500-node limit without allocating new assets or mutating the source', () => {
    const document = fixture(); delete document.scene.nodes[b]; delete document.scene.nodes[c];
    const before = encodeSnapshot(document), operations = compileArray(document, [a], { axes: [0, 2], counts: [25, 20], spacing: [3, 4] });
    expect(operations).toHaveLength(499); expect(Object.keys(applyOperations(document, operations).document.scene.nodes)).toHaveLength(500); expect(encodeSnapshot(document)).toEqual(before);
  }, 30_000);
  it('does not charge hidden subtree geometry against the visible triangle budget', () => {
    const document = fixture(); document.scene.nodes = { [parent]: { ...group('Hidden'), visible: false } };
    for (let index = 0; index < 210; index++) document.scene.nodes[id(index + 20)] = { ...box(`Sphere ${index}`, [index, 0, 0], 1, parent), kind: 'primitive', materialId: material, geometry: { type: 'sphere', radius: 1 } };
    validateDocument(document);
    const result = applyOperations(document, compileArray(document, [parent], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] })).document;
    expect(measureScene(result)).toMatchObject({ nodes: 422, triangles: 0 });
  });
  it('returns no operations for a one-cell array or empty selection', () => {
    const document = fixture(), history = new SceneHistory(document);
    expect(compileArray(document, [a], { axes: [0, 1], counts: [1, 1], spacing: [0, 0] })).toEqual([]);
    history.apply(compileArray(document, [], { axes: [0, 1], counts: [2, 2], spacing: [1, 1] })); expect(history.canUndo).toBe(false);
  });
});

describe('Layout rejection preserves the whole input', () => {
  it('prepares operations without allocating trial identities and still rejects a newly locked target at commit', () => {
    const document = fixture(), before = encodeSnapshot(document), random = vi.spyOn(crypto, 'randomUUID');
    let operations: ReturnType<typeof previewArray>;
    try {
      operations = previewArray(document, [a], { axes: [0, 1], counts: [2, 2], spacing: [1, 1] });
      expect(operations).toHaveLength(3); expect(random).not.toHaveBeenCalled();
    } finally { random.mockRestore(); }
    expect(encodeSnapshot(document)).toEqual(before);
    expectCode(() => applyOperations(document, operations, { readOnly: true }), 'read_only');
    document.scene.nodes[a]!.locked = true;
    const locked = encodeSnapshot(document);
    expectCode(() => applyOperations(document, operations), 'node_locked');
    expect(encodeSnapshot(document)).toEqual(locked);
  });
  it.each(['reference', 'target', 'ancestor', 'descendant'] as const)('rejects a locked %s, including commands that would otherwise be no-ops', locked => {
    const document = fixture(); document.scene.nodes[parent] = group('Parent'); document.scene.nodes[b]!.parentId = parent; document.scene.nodes[child] = group('Child', b);
    document.scene.nodes[{ reference: a, target: b, ancestor: parent, descendant: child }[locked]]!.locked = true;
    const before = encodeSnapshot(document);
    for (const command of [() => compileAlignment(document, [a, b], 0, 'center'), () => compileDistribution(document, [a, b], 0, 1), () => compileArray(document, [a, b], { axes: [0, 1], counts: [1, 1], spacing: [0, 0] })]) expectCode(command, 'node_locked');
    for (const command of [() => previewAlignment(document, [a, b], 0, 'center'), () => previewDistribution(document, [a, b], 0, 1), () => previewArray(document, [a, b], { axes: [0, 1], counts: [1, 1], spacing: [0, 0] })]) expectCode(command, 'node_locked');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects any missing selection or boundless selected root rather than partially laying out other members', () => {
    const document = fixture(); document.scene.nodes[parent] = group('Empty group'); const before = encodeSnapshot(document);
    for (const compile of [() => compileAlignment(document, [a, id(100)], 0, 'min'), () => compileDistribution(document, [a, id(100)], 0, 1), () => compileArray(document, [a, id(100)], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] })]) expectCode(compile, 'missing_node');
    expectCode(() => compileAlignment(document, [a, parent], 0, 'min'), 'missing_bounds'); expectCode(() => compileDistribution(document, [a, parent], 0, 0), 'missing_bounds'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([-1, NaN, Infinity])('rejects invalid distribution gap %s', gap => {
    const document = fixture(), before = encodeSnapshot(document); expectCode(() => compileDistribution(document, [a, b], 0, gap), 'invalid_layout'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([
    { axes: [0, 0], counts: [2, 2], spacing: [1, 1] }, { axes: [0, 3], counts: [2, 2], spacing: [1, 1] },
    { axes: Array(2), counts: [2, 2], spacing: [1, 1] }, { axes: [0], counts: [2, 2], spacing: [1, 1] },
    { axes: [0, 1], counts: [0, 2], spacing: [1, 1] }, { axes: [0, 1], counts: [1.5, 2], spacing: [1, 1] },
    { axes: [0, 1], counts: [Infinity, 2], spacing: [1, 1] }, { axes: [0, 1], counts: [Number.MAX_SAFE_INTEGER + 1, 2], spacing: [1, 1] },
    { axes: [0, 1], counts: Array(2), spacing: [1, 1] }, { axes: [0, 1], counts: [2, 2], spacing: [0, 1] },
    { axes: [0, 1], counts: [2, 2], spacing: [-1, 1] }, { axes: [0, 1], counts: [2, 2], spacing: [1, NaN] },
    { axes: [0, 1], counts: [2, 1], spacing: [1, Infinity] }, { axes: [0, 1], counts: [2, 2], spacing: Array(2) },
  ])('rejects malformed or non-finite array options %#', options => {
    const document = fixture(), before = encodeSnapshot(document); expectCode(() => compileArray(document, [a], options as ArrayOptions), 'invalid_layout'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects node, operation, triangle and light budgets before allocating any duplicate identities', () => {
    const document = fixture(), sphere = cloneDocument(document), light = cloneDocument(document);
    sphere.scene.nodes[a] = { ...box('Sphere', [0, 0, 0], 1), kind: 'primitive', materialId: material, geometry: { type: 'sphere', radius: 1 } };
    light.scene.nodes[a] = { ...group('Light'), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 0, castShadow: true } };
    const random = vi.spyOn(crypto, 'randomUUID');
    try {
      for (const [doc, counts] of [[document, [500, 1]], [document, [502, 1]], [document, [Number.MAX_SAFE_INTEGER, 2]], [sphere, [210, 1]], [light, [2, 1]]] as const) {
        const before = encodeSnapshot(doc);
        expectCode(() => compileArray(doc, [a], { axes: [0, 1], counts: [...counts], spacing: [1, 1] }), 'budget_exceeded'); expect(encodeSnapshot(doc)).toEqual(before);
      }
      expect(random).not.toHaveBeenCalled();
    } finally { random.mockRestore(); }
  });
  it('rejects overflowing world offsets atomically and keeps read-only enforcement on the actual commit', () => {
    const document = fixture(), before = encodeSnapshot(document);
    expect(() => compileArray(document, [a], { axes: [0, 1], counts: [3, 1], spacing: [Number.MAX_VALUE, 0] })).toThrow();
    expect(() => applyOperations(document, [{ type: 'duplicate', ids: [a], worldOffset: [NaN, 0, 0] }])).toThrow();
    const operations = compileArray(document, [a], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] });
    expectCode(() => applyOperations(document, operations, { readOnly: true }), 'read_only'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('retains the snapshot contract and rejects a copied subtree that would exceed the real snapshot budget', () => {
    const document = fixture(), fullName = '🧱'.repeat(256), size = () => encodeSceneValue(document).byteLength;
    for (let index = 0; index < 1000; index++) document.scene.materials[id(100 + index)] = { name: fullName, type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
    let excess = size() - (SCENE_LIMITS.snapshotBytes - 1); expect(excess).toBeGreaterThan(0);
    for (const entry of Object.values(document.scene.materials).filter(entry => entry.name === fullName)) {
      if (!excess) break;
      const reduction = Math.min(excess, 768), extraBytes = 768 - reduction, emoji = Math.floor(extraBytes / 3), remainder = extraBytes % 3;
      entry.name = '🧱'.repeat(emoji) + (remainder === 1 ? 'é' : remainder === 2 ? '场' : '') + 'x'.repeat(256 - emoji - Number(remainder !== 0)); excess -= reduction;
    }
    expect(size()).toBe(SCENE_LIMITS.snapshotBytes - 1); validateDocument(document); const before = encodeSnapshot(document);
    expect(() => compileArray(document, [a], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] })).toThrow('snapshotBytes'); expect(encodeSnapshot(document)).toEqual(before);
    const preview = previewArray(document, [a], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] });
    expect(preview).toHaveLength(1);
    expect(() => applyOperations(document, preview)).toThrow('snapshotBytes'); expect(encodeSnapshot(document)).toEqual(before);
    expect(JSON.stringify(sceneSnapshotSchema)).not.toContain('worldOffset');
  }, 15_000);
});
