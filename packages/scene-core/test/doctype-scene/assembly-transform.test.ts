import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  applyOperations, compileSelectionTransform, createEmptyComponentDocument, encodeSnapshot, identityTransform, migrateToAssembly, previewSelectionTransform,
  SceneError, validateDocument, worldMatrix, type AssemblyDocument, type SceneOperation, type Transform, type Vec3,
} from '@societas/scene-core';
import { aid, assemblyFixture, assemblyIds as ids, assemblyJoint } from './assembly-fixtures.js';

const parentA = aid(700), parentB = aid(701), grouped = aid(702);
const rotation = (axis: Vec3, angle: number): Transform['rotation'] => new Quaternion().setFromAxisAngle(new Vector3(...axis).normalize(), angle).toArray();
function fixture(): AssemblyDocument {
  const document = assemblyFixture({ bound: false });
  delete document.scene.nodes[ids.sleeveSource]; delete document.scene.nodes[ids.sleeveHole];
  document.scene.components[ids.sleeveDefinition]!.nodeIds = [ids.sleeveOuter];
  document.scene.nodes[parentA] = { kind: 'group', name: 'Rigid parent A', parentId: null, order: 0, visible: true, locked: false, transform: { position: [0.2, -0.3, 0.4], rotation: rotation([1, 2, 3], 0.7), scale: [1, 1, 1] } };
  document.scene.nodes[parentB] = { ...document.scene.nodes[parentA], name: 'Rigid parent B', transform: { position: [-0.5, 0.6, -0.7], rotation: rotation([-3, 1, 2], -0.8), scale: [1, 1, 1] } };
  return document;
}
const edit = (document: AssemblyDocument, operations: SceneOperation[]): AssemblyDocument => applyOperations(document, operations).document as AssemblyDocument;
function closeMatrix(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  for (let index = 0; index < 16; index++) expect(actual[index]).toBeCloseTo(expected[index]!, 12);
}
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown;
  try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code);
}

describe('assembly editing retains rigid precision', () => {
  it('reparents repeatedly through differently rotated groups, groups and then binds the mechanism', () => {
    let document = fixture();
    document.scene.nodes[ids.rail]!.transform.rotation = rotation([2, -1, 3], 1.1);
    const world = worldMatrix(document, ids.rail);
    for (let step = 0; step < 12; step++) {
      document = edit(document, [{ type: 'reparent', ids: [ids.rail], parentId: step % 2 ? parentB : parentA }]);
      expect(document.scene.nodes[ids.rail]!.transform.scale).toEqual([1, 1, 1]);
      expect(Math.hypot(...document.scene.nodes[ids.rail]!.transform.rotation)).toBeCloseTo(1, 14);
      closeMatrix(worldMatrix(document, ids.rail), world);
    }
    document = edit(document, [{ type: 'group', ids: [ids.sleeve, ids.rail], id: grouped, name: 'Mechanism' }]);
    closeMatrix(worldMatrix(document, ids.rail), world);
    expect(document.scene.nodes[ids.rail]!.transform.scale).toEqual([1, 1, 1]);
    document = edit(document, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }, { type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint(0.02) }]);
    closeMatrix(worldMatrix(document, ids.rail), world);
    closeMatrix(worldMatrix(document, ids.sleeve), new Matrix4().fromArray(Array.from(world)).multiply(new Matrix4().makeTranslation(0.02, 0, 0)).elements);
  });

  it('keeps exact authored unit scales through repeated multi-selection pivot rotations before fixing', () => {
    let document = fixture();
    document.scene.nodes[ids.rail]!.parentId = parentA;
    document.scene.nodes[ids.sleeve]!.parentId = parentB;
    document.scene.nodes[ids.rail]!.transform.rotation = rotation([2, 1, -3], 0.4);
    document.scene.nodes[ids.sleeve]!.transform.rotation = rotation([1, -2, 3], -0.9);
    const delta = new Matrix4().makeTranslation(0.1, 0.2, -0.3).multiply(new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.37)).multiply(new Matrix4().makeTranslation(-0.1, -0.2, 0.3));
    for (let step = 0; step < 12; step++) {
      const before = document;
      const operations = compileSelectionTransform(document, [ids.rail, ids.sleeve], delta.elements, { rigidDelta: true });
      expect(previewSelectionTransform(document, [ids.rail, ids.sleeve], delta.elements, { rigidDelta: true })).toEqual(operations);
      document = edit(document, operations);
      for (const id of [ids.rail, ids.sleeve]) {
        expect(document.scene.nodes[id]!.transform.scale).toEqual([1, 1, 1]);
        expect(Math.hypot(...document.scene.nodes[id]!.transform.rotation)).toBeCloseTo(1, 14);
        closeMatrix(worldMatrix(document, id), new Matrix4().fromArray(Array.from(worldMatrix(before, id))).premultiply(delta).elements);
      }
    }
    expect(() => edit(document, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }, { type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint() }])).not.toThrow();
  });

  it.each([1 + Number.EPSILON, 1 + 1e-12, 1 + 1e-8, 2])('retains authored scale %s and rejects fixing or binding it atomically', scale => {
    let document = fixture();
    document.scene.nodes[ids.sleeve]!.transform.scale = [scale, 1, 1];
    document = edit(document, [{ type: 'reparent', ids: [ids.sleeve], parentId: parentA }]);
    document = edit(document, compileSelectionTransform(document, [ids.sleeve], new Matrix4().makeRotationY(0.33).elements, { rigidDelta: true }));
    expect(document.scene.nodes[ids.sleeve]!.transform.scale).toEqual([scale, 1, 1]);
    const before = encodeSnapshot(document);
    expectCode(() => edit(document, [{ type: 'setAssemblyFixed', id: ids.sleeve, fixed: true }]), 'nonrigid_assembly');
    expectCode(() => edit(document, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }, { type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint() }]), 'nonrigid_assembly');
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('rejects cancelling ancestor scales instead of relying on a unit world matrix', () => {
    const document = fixture();
    document.scene.nodes[parentA]!.transform = { ...identityTransform(), scale: [2, 2, 2] };
    document.scene.nodes[parentB]!.transform = { ...identityTransform(), scale: [0.5, 0.5, 0.5] };
    document.scene.nodes[parentB]!.parentId = parentA; document.scene.nodes[ids.rail]!.parentId = parentB;
    validateDocument(document); closeMatrix(worldMatrix(document, ids.rail), new Matrix4().elements);
    const before = encodeSnapshot(document);
    expectCode(() => edit(document, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }]), 'nonrigid_assembly');
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it.each([1 + 1e-12, 1 + 1e-8, 2])('does not accept an actual scale delta %s as a rotation gesture', scale => {
    const document = fixture(), delta = new Matrix4().makeScale(scale, 1, 1).elements, before = encodeSnapshot(document);
    for (const compile of [previewSelectionTransform, compileSelectionTransform]) expectCode(() => compile(document, [ids.rail], delta, { rigidDelta: true }), 'unsupported_transform');
    const scaled = edit(document, compileSelectionTransform(document, [ids.rail], delta));
    expect(scaled.scene.nodes[ids.rail]!.transform.scale[0]).toBe(scale);
    expectCode(() => edit(scaled, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }]), 'nonrigid_assembly');
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('preserves legacy Float32 poses on migration and allows free editing before explicit rigid correction', () => {
    const source = fixture(), legacy = createEmptyComponentDocument();
    legacy.scene = { ...legacy.scene, nodes: source.scene.nodes, materials: source.scene.materials, parameters: source.scene.parameters, components: source.scene.components };
    const old = applyOperations(legacy, [{ type: 'reparent', ids: [ids.rail], parentId: parentA }]).document;
    expect(old.version).toBe(7);
    const oldTransform = old.scene.nodes[ids.rail]!.transform, oldBytes = encodeSnapshot(old);
    expect(Math.abs(Math.hypot(...oldTransform.rotation) - 1)).toBeGreaterThan(1e-10);
    const migrated = migrateToAssembly(old), before = encodeSnapshot(migrated);
    expect(migrated.scene.nodes).toEqual(old.scene.nodes);
    expectCode(() => edit(migrated, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }]), 'nonrigid_assembly');

    // Free editing keeps the legacy acceptance range without declaring its
    // approximate authored pose to be an exact rigid assembly participant.
    expect(() => edit(migrated, [{ type: 'reparent', ids: [ids.rail], parentId: parentB }])).not.toThrow();
    expect(() => compileSelectionTransform(migrated, [ids.rail], new Matrix4().makeRotationY(0.33).elements, { rigidDelta: true })).not.toThrow();
    const corrected = edit(migrated, [{ type: 'setTransform', id: ids.rail, transform: { rotation: new Quaternion(...oldTransform.rotation).normalize().toArray(), scale: [1, 1, 1] } }, { type: 'setAssemblyFixed', id: ids.rail, fixed: true }]);
    expect(corrected.scene.fixedInstances).toEqual([ids.rail]);
    expect(encodeSnapshot(migrated)).toEqual(before); expect(encodeSnapshot(old)).toEqual(oldBytes);
  });
});
