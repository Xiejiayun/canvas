import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  applyOperations, compileSelectionTransform, compileSelectionTranslation, createEmptyDocument, encodeSnapshot,
  identityTransform, previewSelectionTransform, previewSelectionTranslation, SceneError, SceneHistory, selectedRoots, validateDocument, worldMatrix,
  type SceneDocument, type SceneNode, type Transform, type Vec3,
} from '@societas/scene-core';

const id = (number: number): string => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const parentA = id(1), childA = id(2), grandchild = id(3), parentB = id(4), childB = id(5), missing = id(6);
const matrixCompilers = [previewSelectionTransform, compileSelectionTransform];
const group = (name: string, parentId: string | null = null, transform = identityTransform()): SceneNode => ({ kind: 'group', name, parentId, order: 0, visible: true, locked: false, transform });
const rotation = (axis: Vec3, angle: number): Transform['rotation'] => new Quaternion().setFromAxisAngle(new Vector3(...axis), angle).toArray().map(value => value === 0 ? 0 : value) as Transform['rotation'];
function fixture(): SceneDocument {
  const document = createEmptyDocument();
  document.scene.nodes = {
    [parentA]: group('Parent A', null, { position: [1, 2, 3], rotation: rotation([0, 0, 1], 0.3), scale: [2, 2, 2] }),
    [childA]: group('Child A', parentA, { position: [0.25, -0.75, 1.5], rotation: rotation([1, 0, 0], 0.4), scale: [0.5, 1.75, 2.25] }),
    [grandchild]: group('Grandchild', childA, { ...identityTransform(), position: [1, 0, 0] }),
    [parentB]: group('Parent B', null, { position: [-2, 1, 0.5], rotation: rotation([0, 1, 0], -0.6), scale: [0.75, 0.75, 0.75] }),
    [childB]: group('Child B', parentB, { position: [-0.5, 0.2, 1], rotation: rotation([0, 0, 1], 0.7), scale: [1.25, 0.8, 1.1] }),
  };
  return validateDocument(document);
}
function closeMatrix(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  expect(actual.length).toBe(16);
  for (let index = 0; index < 16; index++) expect(actual[index]).toBeCloseTo(expected[index]!, 4);
}
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown;
  try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code);
}

describe('Selection roots', () => {
  it('deduplicates selections and removes descendants regardless of input order', () => {
    const document = fixture(), before = encodeSnapshot(document), selection = [grandchild, childB, childA, parentA, childB, parentA];
    expect(selectedRoots(document, selection)).toEqual([childB, parentA]);
    expect(selection).toEqual([grandchild, childB, childA, parentA, childB, parentA]);
    expect(selectedRoots(document, [])).toEqual([]); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects a missing selected node even when other selections are valid', () => {
    expectCode(() => selectedRoots(fixture(), [parentA, missing]), 'missing_node');
  });
  it('rejects broken or cyclic ancestor chains instead of looping', () => {
    const document = fixture(); document.scene.nodes[parentA]!.parentId = missing;
    expectCode(() => selectedRoots(document, [childA]), 'missing_node');
    document.scene.nodes[parentA]!.parentId = grandchild;
    expectCode(() => selectedRoots(document, [childA, parentA]), 'hierarchy_cycle');
  });
});

describe('Compiled world selection transforms', () => {
  it('left-multiplies one world pivot delta across different parents and returns complete local TRS', () => {
    const document = fixture(), before = encodeSnapshot(document), pivot = new Vector3(1, 2, -1);
    const delta = new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new Matrix4().makeRotationY(Math.PI / 2)).multiply(new Matrix4().makeScale(1.25, 1.25, 1.25))
      .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    const operations = compileSelectionTransform(document, [childA, childB], delta.elements);
    expect(previewSelectionTransform(document, [childA, childB], delta.elements)).toEqual(operations);
    expect(operations.map(operation => operation.id)).toEqual([childA, childB]);
    for (const operation of operations) {
      expect(operation.type).toBe('setTransform');
      if (operation.type === 'setTransform') expect(Object.keys(operation.transform).sort()).toEqual(['position', 'rotation', 'scale']);
    }
    const result = applyOperations(document, operations);
    for (const selected of [childA, grandchild, childB]) {
      const expected = new Matrix4().fromArray(Array.from(worldMatrix(document, selected))).premultiply(delta);
      closeMatrix(worldMatrix(result.document, selected), expected.elements);
    }
    expect(result.document.scene.nodes[parentA]).toEqual(document.scene.nodes[parentA]);
    expect(result.document.scene.nodes[parentB]).toEqual(document.scene.nodes[parentB]);
    expect(result.document.scene.nodes[grandchild]).toEqual(document.scene.nodes[grandchild]);
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('transforms overlapping selected subtrees once and undoes the whole batch in one history step', () => {
    const document = fixture(), before = encodeSnapshot(document), history = new SceneHistory(document), delta = new Matrix4().makeRotationY(Math.PI / 3);
    const operations = compileSelectionTransform(document, [grandchild, parentA, childA, childB, parentA], delta.elements);
    expect(previewSelectionTransform(document, [grandchild, parentA, childA, childB, parentA], delta.elements)).toEqual(operations);
    expect(operations.map(operation => operation.id)).toEqual([parentA, childB]);
    history.apply(operations);
    for (const selected of [parentA, childA, grandchild, childB]) {
      const expected = new Matrix4().fromArray(Array.from(worldMatrix(document, selected))).premultiply(delta);
      closeMatrix(worldMatrix(history.current, selected), expected.elements);
    }
    const changed = encodeSnapshot(history.current);
    expect(encodeSnapshot(history.undo())).toEqual(before); expect(history.canUndo).toBe(false);
    expect(encodeSnapshot(history.redo())).toEqual(changed); expect(history.canRedo).toBe(false);
  });
  it('preserves local rotation and scale exactly for world displacement through nonuniform parents', () => {
    const document = fixture(); document.scene.nodes[parentA]!.transform.scale = [2, 3, 4]; document.scene.nodes[parentB]!.transform.scale = [0.7, 1.3, 2.1];
    // A valid persisted quaternion need not have unit length to the last bit.
    document.scene.nodes[childA]!.transform.rotation[3] += 1e-7;
    const before = encodeSnapshot(document), delta: Vec3 = [0.000123456789, -0.000987654321, 0.000314159265];
    const operations = compileSelectionTranslation(document, [childA, grandchild, childB], delta);
    expect(previewSelectionTranslation(document, [childA, grandchild, childB], delta)).toEqual(operations);
    expect(previewSelectionTransform(document, [childA, grandchild, childB], new Matrix4().makeTranslation(...delta).elements)).toEqual(operations);
    expect(operations.map(operation => operation.type)).toEqual(['translate', 'translate']);
    expect(operations.map(operation => operation.id)).toEqual([childA, childB]);
    const moved = applyOperations(document, operations).document;
    for (const selected of [childA, childB]) {
      expect(moved.scene.nodes[selected]!.transform.rotation).toEqual(document.scene.nodes[selected]!.transform.rotation);
      expect(moved.scene.nodes[selected]!.transform.scale).toEqual(document.scene.nodes[selected]!.transform.scale);
      const oldWorld = worldMatrix(document, selected), nextWorld = worldMatrix(moved, selected);
      for (let axis = 0; axis < 3; axis++) expect(nextWorld[12 + axis]! - oldWorld[12 + axis]!).toBeCloseTo(delta[axis]!, 5);
    }
    expect(moved.scene.nodes[grandchild]).toEqual(document.scene.nodes[grandchild]); expect(encodeSnapshot(document)).toEqual(before);
    delta[0] = 100;
    expect(operations[0]!.type === 'translate' && operations[0]!.delta[0]).toBe(0.000123456789);
  });
  it('uses the precision-preserving displacement path for a pure translation matrix', () => {
    const document = fixture(), delta: Vec3 = [0.000000000123456789, 0.2, -0.3];
    const operations = compileSelectionTransform(document, [parentA, childA], new Matrix4().makeTranslation(...delta).elements);
    expect(previewSelectionTransform(document, [parentA, childA], new Matrix4().makeTranslation(...delta).elements)).toEqual(operations);
    expect(operations).toEqual(compileSelectionTranslation(document, [parentA, childA], delta));
    expect(operations).toEqual([{ type: 'translate', id: parentA, delta, space: 'world' }]);
  });
  it('does not round-trip TRS or create history for identity and zero displacement', () => {
    const document = fixture();
    document.scene.nodes[childA]!.transform.position[0] = 0.123456789012345;
    const exact = encodeSnapshot(document), history = new SceneHistory(document);
    for (const operations of [...matrixCompilers.map(compile => compile(document, [childA, childB], new Matrix4().elements)), compileSelectionTranslation(document, [childA, childB], [0, -0, 0])]) {
      expect(operations).toEqual([]); expect(history.apply(operations).changed).toBe(false); expect(history.canUndo).toBe(false);
    }
    expect(encodeSnapshot(document)).toEqual(exact);
  });
  it('returns no operations for an empty selection', () => {
    const document = fixture();
    for (const compile of matrixCompilers) expect(compile(document, [], new Matrix4().makeRotationX(0.5).elements)).toEqual([]);
    expect(compileSelectionTranslation(document, [], [1, 2, 3])).toEqual([]);
  });
});

describe('Atomic selection transform rejection', () => {
  it('rebuilds subtree lock checks for each preview without retaining a mutable document cache', () => {
    const document = fixture(), delta: Vec3 = [1, 0, 0];
    expect(previewSelectionTranslation(document, [parentA], delta)).toHaveLength(1);
    document.scene.nodes[grandchild]!.locked = true;
    expectCode(() => previewSelectionTranslation(document, [parentA], delta), 'node_locked');
    document.scene.nodes[grandchild]!.locked = false;
    expect(previewSelectionTranslation(document, [parentA], delta)).toHaveLength(1);
  });
  it.each([['selected root', childA], ['ancestor', parentA], ['descendant', grandchild]] as const)('rejects a locked %s before returning any operations, including identity', (_, locked) => {
    const document = fixture(); document.scene.nodes[locked]!.locked = true; const before = encodeSnapshot(document);
    for (const compile of [
      () => compileSelectionTranslation(document, [childB, childA], [1, 0, 0]),
      () => compileSelectionTranslation(document, [childB, childA], [0, 0, 0]),
      () => previewSelectionTranslation(document, [childB, childA], [1, 0, 0]),
      () => previewSelectionTranslation(document, [childB, childA], [0, 0, 0]),
      () => compileSelectionTransform(document, [childB, childA], new Matrix4().makeRotationY(0.2).elements),
      () => compileSelectionTransform(document, [childB, childA], new Matrix4().elements),
      () => previewSelectionTransform(document, [childB, childA], new Matrix4().makeRotationY(0.2).elements),
      () => previewSelectionTransform(document, [childB, childA], new Matrix4().makeTranslation(1, 0, 0).elements),
      () => previewSelectionTransform(document, [childB, childA], new Matrix4().elements),
    ]) expectCode(compile, 'node_locked');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects any missing selection before returning the valid members', () => {
    const document = fixture(), before = encodeSnapshot(document);
    expectCode(() => compileSelectionTranslation(document, [childA, missing], [1, 0, 0]), 'missing_node');
    expectCode(() => previewSelectionTranslation(document, [childA, missing], [1, 0, 0]), 'missing_node');
    for (const compile of matrixCompilers) expectCode(() => compile(document, [childA, missing], new Matrix4().makeRotationZ(0.2).elements), 'missing_node');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects a world rotation producing local shear under one parent without changing either selected root', () => {
    const document = fixture(); document.scene.nodes[parentA]!.transform = { ...identityTransform(), scale: [2, 1, 1] };
    document.scene.nodes[childA]!.transform = identityTransform();
    const before = encodeSnapshot(document);
    for (const compile of matrixCompilers) expectCode(() => compile(document, [childB, childA], new Matrix4().makeRotationZ(Math.PI / 4).elements), 'unsupported_shear');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects nonuniform world scaling that would shear a rotated root', () => {
    const document = fixture(), before = encodeSnapshot(document);
    for (const compile of matrixCompilers) expectCode(() => compile(document, [parentA], new Matrix4().makeScale(2, 1, 1).elements), 'unsupported_shear');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([
    ['short matrix', [1, 0, 0]],
    ['sparse matrix', Array(16)],
    ['NaN', new Matrix4().elements.map((value, index) => index === 12 ? NaN : value)],
    ['Infinity', new Matrix4().elements.map((value, index) => index === 13 ? Infinity : value)],
    ['projective row', new Matrix4().elements.map((value, index) => index === 3 ? 0.001 : value)],
    ['homogeneous scale', new Matrix4().elements.map((value, index) => index === 15 ? 2 : value)],
    ['mirror', new Matrix4().makeScale(-1, 1, 1).elements],
    ['singular', new Matrix4().makeScale(0, 1, 1).elements],
    ['precision overflow', new Matrix4().makeScale(1e40, 1, 1).elements],
  ] as const)('rejects %s even with no selected objects', (_, delta) => {
    const document = fixture(), before = encodeSnapshot(document);
    for (const compile of matrixCompilers) for (const selection of [[childA, childB], []]) expectCode(() => compile(document, selection, delta), 'unsupported_transform');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects a sheared delta independently of the selected nodes', () => {
    const document = fixture(), delta = new Matrix4().elements; delta[4] = 0.25;
    for (const compile of matrixCompilers) for (const selection of [[], [parentA]]) expectCode(() => compile(document, selection, delta), 'unsupported_shear');
  });
  it('rejects unsafe integer results locally before producing a preview or compiled batch', () => {
    const document = fixture(); document.scene.nodes[parentA]!.transform.position[0] = Number.MAX_SAFE_INTEGER;
    validateDocument(document); const before = encodeSnapshot(document), delta = new Matrix4().makeTranslation(1, 0, 0).elements;
    for (const compile of matrixCompilers) expectCode(() => compile(document, [parentB, parentA], delta), 'unsupported_transform');
    expectCode(() => compileSelectionTranslation(document, [parentB, parentA], [1, 0, 0]), 'unsupported_transform');
    expectCode(() => previewSelectionTranslation(document, [parentB, parentA], [1, 0, 0]), 'unsupported_transform');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects non-finite local results from a finite but overflowing parent hierarchy', () => {
    const document = fixture();
    for (const selected of [parentA, childA, grandchild]) document.scene.nodes[selected]!.transform.scale = [1e15, 1e15, 1e15];
    validateDocument(document); const before = encodeSnapshot(document), delta = new Matrix4().makeRotationY(0.2).elements;
    for (const compile of matrixCompilers) expect(() => compile(document, [childB, grandchild], delta)).toThrow();
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([
    { name: 'NaN', delta: [NaN, 0, 0] }, { name: 'Infinity', delta: [0, Infinity, 0] },
    { name: 'short vector', delta: [0, 0] }, { name: 'sparse vector', delta: Array(3) },
  ])('rejects invalid world displacement $name', ({ delta }) => {
    const document = fixture(), before = encodeSnapshot(document);
    expectCode(() => compileSelectionTranslation(document, [parentA], delta as Vec3), 'unsupported_transform');
    expectCode(() => previewSelectionTranslation(document, [parentA], delta as Vec3), 'unsupported_transform');
    expect(encodeSnapshot(document)).toEqual(before);
  });
});
