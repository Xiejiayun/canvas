import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import {
  applyOperations, assemblyDependents, cloneDocument, compileSelectionTransform, createAssetImport, createEmptyAssemblyDocument,
  createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyConstraintDocument, createEmptyDocument, createEmptyMechanismDocument,
  createEmptyPrototypeDocument, createEmptyRevolveDocument, createEmptySketchDocument, decodeSnapshot, encodeSnapshot, evaluateAssembly,
  evaluateSceneGeometry, identityTransform, migrateToAssembly, migrateToMechanism, nodeBounds, resolveNodeTransform, SceneError,
  SceneHistory, SCENE_ASSEMBLY_LIMITS, SCENE_MECHANISM_LIMITS, validateAssemblyOperations, validateDocument, validateMechanismOperations,
  worldMatrix, type MechanismDocument, type MechanismJoint, type SceneDocument, type SceneOperation, type Transform, type Vec3,
} from '@societas/scene-core';
import { aid, assemblyFixture, assemblyIds, assemblyJoint } from './assembly-fixtures.js';
import { mid, mechanismFixture, mechanismIds as ids, mechanismInstance, mechanismMm as mm, radians, revoluteJoint } from './mechanism-fixtures.js';
import { triangleFixture } from '../glb-fixtures.js';

const edit = (source: MechanismDocument, operations: SceneOperation[]): MechanismDocument => applyOperations(source, operations).document as MechanismDocument;
function rejects(document: SceneDocument, operations: SceneOperation[], code: string): void {
  const before = encodeSnapshot(document); let error: unknown;
  try { applyOperations(document, operations); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe(code); expect(encodeSnapshot(document)).toEqual(before);
}
function closeVector(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  expect(actual.length).toBe(expected.length);
  for (let index = 0; index < actual.length; index++) expect(actual[index]).toBeCloseTo(expected[index]!, 12);
}
const world = (document: SceneDocument, id: string): Matrix4 => new Matrix4().fromArray(Array.from(worldMatrix(document, id)));
const trs = (value: Transform): Matrix4 => new Matrix4().compose(new Vector3(...value.position), new Quaternion(...value.rotation), new Vector3(...value.scale));
const rotation = (axis: Vec3, angle: number): Transform['rotation'] => new Quaternion().setFromAxisAngle(new Vector3(...axis).normalize(), angle).toArray();
function mixedChain(): MechanismDocument {
  const document = mechanismFixture({ q: radians(45) }), slideFrame = mid(80);
  document.scene.nodes[ids.extra] = mechanismInstance(ids.lidDefinition, '滑动末端');
  document.scene.componentFrames[slideFrame] = { name: '垂直滑轴', definitionId: ids.lidDefinition, origin: [0, 0, 0], rotation: rotation([0, 0, 1], Math.PI / 2) };
  document.scene.joints[mid(51)] = { type: 'prismatic', name: '垂直滑动', parent: { instanceId: ids.lid, frameId: slideFrame }, child: { instanceId: ids.extra, frameId: slideFrame }, q: 0.03, min: -0.04, max: 0.04 };
  return document;
}

describe('format 9 analytic revolute mechanisms', () => {
  it('creates an editable hinge with right-hand poses at 0, 45 and 110 degrees', () => {
    const source = mechanismFixture({ bound: false }), before = encodeSnapshot(source);
    const bound = edit(source, [{ type: 'setAssemblyFixed', id: ids.base, fixed: true }, { type: 'setRevoluteJoint', id: ids.joint, joint: revoluteJoint() }]);
    for (const [angle, expected] of [[0, [0, 0, -0.1]], [45, [0, Math.SQRT1_2 / 10, -Math.SQRT1_2 / 10]], [110, [0, 0.09396926207859084, 0.03420201433256687]]] as const) {
      const current = edit(bound, [{ type: 'setJointPosition', id: ids.joint, q: radians(angle) }]);
      closeVector(new Vector3(0, 0, -0.1).applyMatrix4(world(current, ids.lid)).toArray(), expected);
      expect(evaluateAssembly(current).degreesOfFreedom).toBe(1); expect(current.scene.nodes[ids.lid]!.transform).toEqual(identityTransform());
      closeVector(worldMatrix(current, ids.base), new Matrix4().elements);
    }
    expect(encodeSnapshot(source)).toEqual(before);
  });

  it('strictly rejects 111 degrees and endpoint overshoot without wrapping or clamping', () => {
    const source = mechanismFixture(), max = source.scene.joints[ids.joint]!.max;
    for (const q of [radians(111), max + Number.EPSILON, -Number.EPSILON]) rejects(source, [{ type: 'setJointPosition', id: ids.joint, q }], 'joint_limit');
    rejects(source, [{ type: 'setJointPosition', id: ids.joint, q: radians(45) }, { type: 'setJointPosition', id: ids.joint, q: radians(111) }], 'joint_limit');
    for (const joint of [{ ...revoluteJoint(), min: 0, max: 0 }, { ...revoluteJoint(), min: 0.1, max: 0 }]) rejects(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint }], 'invalid_joint_limits');
    const full = edit(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: { ...revoluteJoint(), min: -2 * Math.PI, max: 2 * Math.PI } }]);
    for (const q of [-2 * Math.PI, -Math.PI / 2, 2 * Math.PI]) {
      const current = edit(full, [{ type: 'setJointPosition', id: ids.joint, q }]);
      expect(decodeSnapshot(encodeSnapshot(current)).version).toBe(9); expect(current.scene.joints[ids.joint]!.q).toBe(q);
    }
    for (const field of ['q', 'min', 'max'] as const) for (const value of [-2 * Math.PI - 1e-12, 2 * Math.PI + 1e-12, NaN, Infinity]) {
      rejects(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: { ...revoluteJoint(), [field]: value } }], 'invalid_document');
    }
    rejects(full, [{ type: 'setJointPosition', id: ids.joint, q: 2 * Math.PI + 1e-12 }], 'invalid_document');
    expect(SCENE_MECHANISM_LIMITS.angle).toBe(2 * Math.PI);
  });

  it('composes arbitrary frame origins, rotations and different rigid scene parents', () => {
    const source = mechanismFixture({ q: radians(45) }), parent = mid(60), child = mid(61);
    const parentTransform: Transform = { position: [2, 3, 4], rotation: rotation([1, 2, 3], 0.7), scale: [1, 1, 1] };
    const childTransform: Transform = { position: [-2, 1, 1], rotation: rotation([3, -2, 1], -0.4), scale: [1, 1, 1] };
    for (const [id, transform] of [[parent, parentTransform], [child, childTransform]] as const) source.scene.nodes[id] = { kind: 'group', name: id, parentId: null, order: 0, visible: true, locked: false, transform };
    source.scene.nodes[ids.base]!.parentId = parent; source.scene.nodes[ids.lid]!.parentId = child;
    source.scene.componentFrames[ids.baseFrame]!.origin = [0.01, -0.02, 0.03]; source.scene.componentFrames[ids.baseFrame]!.rotation = rotation([2, 3, -1], -0.5);
    source.scene.componentFrames[ids.lidFrame]!.origin = [-0.02, 0.04, -0.03]; source.scene.componentFrames[ids.lidFrame]!.rotation = rotation([-1, 2, 3], 0.9);
    validateDocument(source);
    const parentFrame = source.scene.componentFrames[ids.baseFrame]!, childFrame = source.scene.componentFrames[ids.lidFrame]!;
    const expected = trs(parentTransform).multiply(trs({ position: parentFrame.origin, rotation: parentFrame.rotation, scale: [1, 1, 1] })).multiply(new Matrix4().makeRotationX(radians(45))).multiply(trs({ position: childFrame.origin, rotation: childFrame.rotation, scale: [1, 1, 1] }).invert());
    closeVector(worldMatrix(source, ids.lid), expected.elements);
    closeVector(trs(resolveNodeTransform(source, ids.lid)).elements, trs(childTransform).invert().multiply(expected).elements);
    const bound = nodeBounds(source, ids.lid)!;
    const vertices = [-0.02, 0.02].flatMap(x => [-0.001, 0.001].flatMap(y => [-0.1, 0].map(z => new Vector3(x, y, z).applyMatrix4(expected))));
    closeVector(bound.min, ['x', 'y', 'z'].map(axis => Math.min(...vertices.map(vertex => vertex[axis as 'x' | 'y' | 'z']))));
    closeVector(bound.max, ['x', 'y', 'z'].map(axis => Math.max(...vertices.map(vertex => vertex[axis as 'x' | 'y' | 'z']))));
  });

  it('evaluates noncommuting mixed revolute/prismatic chains in the correct order', () => {
    const rotateFirst = mixedChain(); validateDocument(rotateFirst);
    closeVector(evaluateAssembly(rotateFirst).worldTransforms[ids.extra]!.position, [0, 0.03 * Math.SQRT1_2, 0.03 * Math.SQRT1_2]);
    const translateFirst = mechanismFixture(), slide = rotation([0, 0, 1], Math.PI / 2), hinge = mid(81);
    translateFirst.scene.nodes[ids.extra] = mechanismInstance(ids.lidDefinition);
    translateFirst.scene.componentFrames[ids.baseFrame]!.rotation = slide; translateFirst.scene.componentFrames[ids.lidFrame]!.rotation = slide;
    translateFirst.scene.componentFrames[hinge] = { name: '末端转轴', definitionId: ids.lidDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
    translateFirst.scene.joints[ids.joint] = { ...revoluteJoint(), type: 'prismatic', name: '直线滑动', q: 0.03, min: -0.04, max: 0.04 };
    translateFirst.scene.joints[mid(51)] = { ...revoluteJoint(radians(45)), name: '末端铰链', parent: { instanceId: ids.lid, frameId: hinge }, child: { instanceId: ids.extra, frameId: hinge } };
    validateDocument(translateFirst); closeVector(evaluateAssembly(translateFirst).worldTransforms[ids.extra]!.position, [0, 0.03, 0]);
    expect(evaluateAssembly(rotateFirst).degreesOfFreedom).toBe(2); expect(evaluateAssembly(translateFirst).degreesOfFreedom).toBe(2);
    const updated = applyOperations(rotateFirst, [{ type: 'setJointPosition', id: ids.joint, q: radians(110) }]);
    expect(new Set(updated.changedIds)).toEqual(new Set([ids.base, ids.lid, ids.extra]));
    closeVector(evaluateAssembly(updated.document as MechanismDocument).worldTransforms[ids.extra]!.position, [0, 0.03 * Math.cos(radians(110)), 0.03 * Math.sin(radians(110))]);
    expect(assemblyDependents(rotateFirst, [ids.lid])).toEqual([ids.extra]);
  });

  it('keeps relations through source dimension changes, undo/redo and CBOR reopen', () => {
    const source = mechanismFixture({ q: radians(45) }), history = new SceneHistory(source);
    const result = history.apply([{ type: 'setParameter', id: ids.width, parameter: { name: 'lidWidth', expression: mm(60) } }]);
    expect(evaluateSceneGeometry(result.document as MechanismDocument).volumes[ids.lid]! * 1e9).toBeCloseTo(12000, 8);
    expect(new Set(result.changedIds)).toEqual(new Set([ids.lidSource, ids.lid]));
    expect((result.document as MechanismDocument).scene.joints).toEqual(source.scene.joints); closeVector(worldMatrix(result.document, ids.lid), worldMatrix(source, ids.lid));
    expect(history.undo()).toEqual(source); expect(history.redo()).toEqual(result.document); expect(decodeSnapshot(encodeSnapshot(result.document))).toEqual(result.document);
    expect(JSON.stringify(result.document)).not.toMatch(/worldMatrices|localTransforms|positions|indices/);
  });

  it('preserves old child pose on retarget, bakes a deleted leaf and retires its identity', () => {
    const source = mechanismFixture({ q: radians(45) }); source.scene.nodes[ids.extra] = mechanismInstance(ids.lidDefinition);
    const before = worldMatrix(source, ids.lid), changedJoint = { ...revoluteJoint(radians(110)), child: { instanceId: ids.extra, frameId: ids.lidFrame } };
    const retargeted = edit(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: changedJoint }]);
    closeVector(worldMatrix(retargeted, ids.lid), before); expect(retargeted.scene.nodes[ids.extra]!.transform).toEqual(identityTransform());
    const pose = worldMatrix(retargeted, ids.extra), deleted = edit(retargeted, [{ type: 'deleteJoint', id: ids.joint }]);
    closeVector(worldMatrix(deleted, ids.extra), pose); expect(deleted.scene.retiredJointIds).toEqual([ids.joint]);
    rejects(deleted, [{ type: 'setRevoluteJoint', id: ids.joint, joint: changedJoint }], 'identity_reused');
    const chain = mixedChain(); rejects(chain, [{ type: 'deleteJoint', id: ids.joint }], 'joint_in_use');
    const leavesFirst = edit(chain, [{ type: 'deleteJoint', id: mid(51) }, { type: 'deleteJoint', id: ids.joint }]);
    for (const id of [ids.lid, ids.extra]) closeVector(worldMatrix(leavesFirst, id), worldMatrix(chain, id));
  });

  it('forbids changing motion type under an existing identity in either direction', () => {
    const source = mechanismFixture();
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...revoluteJoint(), type: 'prismatic', q: 0, min: -0.04, max: 0.04 } }], 'identity_reused');
    const slide = migrateToMechanism(assemblyFixture());
    rejects(slide, [{ type: 'setRevoluteJoint', id: assemblyIds.joint, joint: { ...assemblyJoint(), type: 'revolute' } }], 'identity_reused');
  });

  it('protects fixed/driven instances and ancestors while free rigid editing remains bindable', () => {
    const source = mechanismFixture(), parent = mid(90);
    source.scene.nodes[parent] = { kind: 'group', name: '机构父组', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() }; source.scene.nodes[ids.base]!.parentId = parent;
    for (const id of [ids.base, ids.lid, parent]) {
      for (const operation of [{ type: 'setTransform', id, transform: identityTransform() }, { type: 'translate', id, delta: [0, 0, 0], space: 'world' }, { type: 'group', ids: [id], name: 'Group' }, { type: 'delete', ids: [id] }] as SceneOperation[]) rejects(source, [operation], 'assembly_transform_locked');
      expect(() => compileSelectionTransform(source, [id], new Matrix4().makeRotationX(0.2).elements, { rigidDelta: true })).toThrow(/joint position/);
    }
    let free = mechanismFixture({ bound: false }); free.scene.nodes[parent] = { ...source.scene.nodes[parent]!, transform: { ...identityTransform(), rotation: rotation([1, 2, 3], 0.7) } };
    free = edit(free, [{ type: 'reparent', ids: [ids.base, ids.lid], parentId: parent }]);
    free = edit(free, compileSelectionTransform(free, [ids.base, ids.lid], new Matrix4().makeRotationY(0.33).elements, { rigidDelta: true }));
    expect(free.scene.nodes[ids.base]!.transform.scale).toEqual([1, 1, 1]); expect(free.scene.nodes[ids.lid]!.transform.scale).toEqual([1, 1, 1]);
    expect(() => edit(free, [{ type: 'setAssemblyFixed', id: ids.base, fixed: true }, { type: 'setRevoluteJoint', id: ids.joint, joint: revoluteJoint() }])).not.toThrow();
    const scaled = mechanismFixture({ bound: false }); scaled.scene.nodes[ids.lid]!.transform.scale = [1 + 1e-12, 1, 1];
    rejects(scaled, [{ type: 'setAssemblyFixed', id: ids.base, fixed: true }, { type: 'setRevoluteJoint', id: ids.joint, joint: revoluteJoint() }], 'nonrigid_assembly');
  });

  it('checks both endpoints and hidden downstream locks without blocking an unrelated sibling', () => {
    for (const locked of [ids.base, ids.lid, ids.extra]) {
      const source = mixedChain(); source.scene.nodes[locked]!.locked = true; source.scene.nodes[locked]!.visible = false;
      rejects(source, [{ type: 'setJointPosition', id: ids.joint, q: 0 }], 'node_locked');
      rejects(source, [{ type: 'setComponentFrame', id: ids.baseFrame, frame: { ...source.scene.componentFrames[ids.baseFrame]!, origin: [0, 0.001, 0] } }], 'node_locked');
    }
    const source = mixedChain(), sibling = mid(91); source.scene.nodes[sibling] = { ...mechanismInstance(ids.lidDefinition), locked: true };
    source.scene.joints[mid(52)] = { ...revoluteJoint(), name: 'Unrelated', child: { instanceId: sibling, frameId: ids.lidFrame } };
    expect(() => edit(source, [{ type: 'setJointPosition', id: ids.joint, q: radians(110) }])).not.toThrow();
    rejects(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: { ...revoluteJoint(), child: { instanceId: sibling, frameId: ids.lidFrame } } }], 'node_locked');
  });

  it('rejects mixed loops, multiple drivers, ungrounded trees and referenced identity deletion', () => {
    const source = mixedChain();
    rejects(source, [{ type: 'setRevoluteJoint', id: mid(52), joint: { ...revoluteJoint(), name: 'Second driver' } }], 'multiple_joint_drivers');
    rejects(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: { ...revoluteJoint(), parent: { instanceId: ids.extra, frameId: ids.lidFrame } } }], 'joint_cycle');
    rejects(source, [{ type: 'setRevoluteJoint', id: ids.joint, joint: { ...revoluteJoint(), child: { instanceId: ids.base, frameId: ids.baseFrame } } }], 'joint_cycle');
    rejects(source, [{ type: 'setAssemblyFixed', id: ids.base, fixed: false }], 'joint_in_use');
    rejects(source, [{ type: 'deleteComponentFrame', id: ids.baseFrame }], 'frame_in_use');
    rejects(source, [{ type: 'setComponentInstance', id: ids.lid, definitionId: ids.baseDefinition }], 'invalid_joint_frame');
    const floating = mechanismFixture({ bound: false }); rejects(floating, [{ type: 'setRevoluteJoint', id: ids.joint, joint: revoluteJoint() }], 'ungrounded_assembly');
  });

  it('enforces combined 64-joint, 32-depth and 128-frame budgets for both motion kinds', () => {
    const forest = mechanismFixture();
    for (let index = 1; index < SCENE_ASSEMBLY_LIMITS.joints; index++) {
      const child = mid(200 + index); forest.scene.nodes[child] = mechanismInstance(ids.lidDefinition);
      forest.scene.joints[mid(400 + index)] = { ...revoluteJoint(), name: `Joint ${index}`, type: index % 2 ? 'prismatic' : 'revolute', child: { instanceId: child, frameId: ids.lidFrame } };
    }
    validateDocument(forest); expect(evaluateAssembly(forest).degreesOfFreedom).toBe(64);
    rejects(forest, [{ type: 'setRevoluteJoint', id: mid(499), joint: { ...revoluteJoint(), name: 'Overflow' } }], 'invalid_document');
    const chain = mechanismFixture(); let parent = ids.lid;
    for (let index = 1; index < SCENE_ASSEMBLY_LIMITS.dependencyDepth; index++) {
      const child = mid(500 + index); chain.scene.nodes[child] = mechanismInstance(ids.lidDefinition);
      chain.scene.joints[mid(600 + index)] = { ...revoluteJoint(), name: `Depth ${index}`, type: index % 2 ? 'prismatic' : 'revolute', parent: { instanceId: parent, frameId: ids.lidFrame }, child: { instanceId: child, frameId: ids.lidFrame } }; parent = child;
    }
    validateDocument(chain);
    chain.scene.nodes[ids.extra] = mechanismInstance(ids.lidDefinition);
    rejects(chain, [{ type: 'setRevoluteJoint', id: mid(699), joint: { ...revoluteJoint(), name: 'Depth overflow', parent: { instanceId: parent, frameId: ids.lidFrame }, child: { instanceId: ids.extra, frameId: ids.lidFrame } } }], 'budget_exceeded');
    const frames = mechanismFixture();
    for (let index = 2; index < SCENE_ASSEMBLY_LIMITS.frames; index++) frames.scene.componentFrames[mid(700 + index)] = { ...frames.scene.componentFrames[ids.baseFrame]!, name: `Frame ${index}` };
    validateDocument(frames); rejects(frames, [{ type: 'setComponentFrame', id: mid(899), frame: { ...frames.scene.componentFrames[ids.baseFrame]!, name: 'Overflow' } }], 'invalid_document');
  });

  it('duplicates a driven instance at its effective pose without cloning its relation', () => {
    const source = mechanismFixture({ q: radians(45) }), result = applyOperations(source, [{ type: 'duplicate', ids: [ids.lid], worldOffset: [0.02, 0, 0] }]);
    const duplicate = result.changedIds.find(id => id !== ids.lid)!;
    closeVector(worldMatrix(result.document, duplicate), world(source, ids.lid).premultiply(new Matrix4().makeTranslation(0.02, 0, 0)).elements);
    expect((result.document as MechanismDocument).scene.joints).toEqual(source.scene.joints);
  });

  it('copies v1-v8 and genuine Canvas resource reference assets without modifying any source field', async () => {
    for (const factory of [createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument, createEmptyConstraintDocument, createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyAssemblyDocument]) {
      const source = factory(), before = encodeSnapshot(source), migrated = migrateToMechanism(source);
      expect(migrated.version).toBe(9); expect(encodeSnapshot(source)).toEqual(before);
      for (const [key, value] of Object.entries(source.scene)) expect(migrated.scene[key as keyof MechanismDocument['scene']]).toEqual(value);
    }
    const source = assemblyFixture({ q: 0.03 }), asset = await createAssetImport(triangleFixture().bytes, 'Triangle'); asset.operation.asset.blob = resourceFixture(asset.operation.asset.sha256, asset.operation.asset.byteLength);
    const saved = applyOperations(source, [asset.operation]).document, before = encodeSnapshot(saved), migrated = migrateToMechanism(saved);
    expect(migrated.scene).toEqual(saved.scene); expect(encodeSnapshot(saved)).toEqual(before);
    closeVector(worldMatrix(migrated, assemblyIds.sleeve), worldMatrix(saved, assemblyIds.sleeve));
    expect(Object.values(decodeSnapshot(encodeSnapshot(migrated)).scene.assets).every(value => isResourceFixture(value.blob))).toBe(true);
    expect(() => migrateToMechanism(migrated)).toThrow(/already/); expect(() => migrateToAssembly(migrated)).toThrow(/already/);
  });

  it('keeps v8 prismatic-only schemas and operations while preserving its analytic result', () => {
    const source = assemblyFixture({ q: 0.03 }), before = encodeSnapshot(source), pose = worldMatrix(source, assemblyIds.sleeve);
    const joint: MechanismJoint = { ...assemblyJoint(), type: 'revolute' };
    rejects(source, [{ type: 'setRevoluteJoint', id: assemblyIds.joint, joint }], 'invalid_document');
    expect(() => validateAssemblyOperations([{ type: 'setRevoluteJoint', id: aid(900), joint }])).toThrow();
    expect(() => validateMechanismOperations([{ type: 'setRevoluteJoint', id: aid(900), joint }])).not.toThrow();
    const malformed = cloneDocument(source) as unknown as MechanismDocument; malformed.scene.joints[assemblyIds.joint] = joint;
    expect(() => validateDocument(malformed)).toThrow(); expect(() => encodeSnapshot(malformed)).toThrow();
    expect(encodeSnapshot(source)).toEqual(before); closeVector(worldMatrix(source, assemblyIds.sleeve), pose);
    expect(createEmptyMechanismDocument().scene.joints).toEqual({});
  });
});
