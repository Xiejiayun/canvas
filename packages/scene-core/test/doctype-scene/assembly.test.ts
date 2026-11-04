import { describe, expect, it } from 'vitest';
import { applyOperations, assemblyDependents, cloneDocument, compileArray, createAssetImport, createEmptyAssemblyDocument, createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyConstraintDocument, createEmptyDocument, createEmptyPrototypeDocument, createEmptyRevolveDocument, createEmptySketchDocument, decodeSnapshot, encodeSnapshot, evaluateAssembly, evaluateSceneGeometry, identityTransform, migrateToAssembly, migrateToComponent, nodeBounds, previewSelectionTransform, resolveNodeTransform, SceneError, SceneHistory, SCENE_ASSEMBLY_LIMITS, validateAssemblyOperations, validateDocument, worldMatrix, type AssemblyDocument, type SceneDocument, type SceneOperation, type Vec3 } from '@societas/scene-core';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { aid, assemblyFixture, assemblyIds as ids, assemblyInstance, assemblyJoint, assemblyMm as mm } from './assembly-fixtures.js';
import { componentFixture } from './component-fixtures.js';
import { triangleFixture } from '../glb-fixtures.js';

const edit = (source: SceneDocument, operations: SceneOperation[]): AssemblyDocument => applyOperations(source, operations).document as AssemblyDocument;
/** Use boxes in most protocol tests; Case C Boolean topology is verified separately. */
function simple(q = 0): AssemblyDocument {
  const document = assemblyFixture({ q });
  delete document.scene.nodes[ids.sleeveSource]; delete document.scene.nodes[ids.sleeveHole];
  document.scene.components[ids.sleeveDefinition]!.nodeIds = [ids.sleeveOuter];
  return document;
}
function rejects(document: SceneDocument, operations: SceneOperation[], code: string): void {
  const bytes = encodeSnapshot(document); let error: unknown;
  try { applyOperations(document, operations); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe(code); expect(encodeSnapshot(document)).toEqual(bytes);
}
const position = (document: AssemblyDocument, id = ids.sleeve): Vec3 => evaluateAssembly(document).worldTransforms[id]!.position;
function extra(document: AssemblyDocument, count: number): void {
  for (let index = 0; index < count; index++) document.scene.nodes[aid(200 + index)] = assemblyInstance(ids.sleeveDefinition, `额外实例 ${index}`);
}
function chain(): AssemblyDocument {
  const document = simple(0.01); extra(document, 2);
  for (let index = 0; index < 2; index++) document.scene.joints[aid(300 + index)] = { ...assemblyJoint(0.01), name: `串联 ${index}`, parent: { instanceId: index ? aid(200) : ids.sleeve, frameId: ids.sleeveFrame }, child: { instanceId: aid(200 + index), frameId: ids.sleeveFrame } };
  return document;
}

describe('analytic prismatic assembly source', () => {
  it('creates Case C from editable sources and preserves the 1756.8 mm³ sleeve', () => {
    const source = assemblyFixture({ bound: false }), before = encodeSnapshot(source);
    const bound = edit(source, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }, { type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint() }]);
    expect(encodeSnapshot(source)).toEqual(before); expect(evaluateAssembly(bound).degreesOfFreedom).toBe(1);
    expect(evaluateSceneGeometry(bound).volumes[ids.sleeve]! * 1e9).toBeCloseTo(1756.8, 8);
    for (const q of [-0.04, 0, 0.04]) {
      const current = edit(bound, [{ type: 'setJointPosition', id: ids.joint, q }]), bounds = nodeBounds(current, ids.sleeve)!;
      expect(position(current)).toEqual([q, 0, 0]); expect(evaluateAssembly(current).degreesOfFreedom).toBe(1);
      for (const [actual, expected] of bounds.min.map((value, axis) => [value, [q - 0.01, -0.002, -0.007][axis]!])) expect(actual).toBeCloseTo(expected!, 11);
      expect(bounds.max[0]).toBeCloseTo(q + 0.01, 11); expect(bounds.max[1]).toBeCloseTo(0.012, 11);
      expect(current.scene.nodes[ids.sleeve]!.transform).toEqual(identityTransform());
    }
  });
  it('rejects 41 mm and any limit overshoot atomically instead of clamping', () => {
    const source = simple();
    for (const q of [0.041, 0.04 + Number.EPSILON, -0.04 - Number.EPSILON]) rejects(source, [{ type: 'setJointPosition', id: ids.joint, q }], 'joint_limit');
    rejects(source, [{ type: 'setJointPosition', id: ids.joint, q: 0.01 }, { type: 'setJointPosition', id: ids.joint, q: 0.041 }], 'joint_limit');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), min: 0, max: 0 } }], 'invalid_joint_limits');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), min: 0.01, max: -0.01 } }], 'invalid_joint_limits');
  });
  it('keeps the relation after a source dimension edit, undo, redo and CBOR reopen', () => {
    const original = assemblyFixture({ q: 0.04 }), history = new SceneHistory(original);
    const result = history.apply([{ type: 'setParameter', id: ids.width, parameter: { name: 'sleeveLength', expression: mm(24) } }]);
    expect(new Set(result.changedIds)).toEqual(new Set([ids.sleeveOuter, ids.sleeveHole, ids.sleeveSource, ids.sleeve]));
    expect(evaluateSceneGeometry(result.document as AssemblyDocument).volumes[ids.sleeve]! * 1e9).toBeCloseTo(2108.16, 8);
    expect(position(result.document as AssemblyDocument)).toEqual([0.04, 0, 0]); expect((result.document as AssemblyDocument).scene.joints).toEqual(original.scene.joints);
    expect(history.undo()).toEqual(original); expect(history.redo()).toEqual(result.document);
    expect(decodeSnapshot(encodeSnapshot(result.document))).toEqual(result.document);
    expect(JSON.stringify(result.document)).not.toMatch(/worldMatrices|localTransforms|positions|indices/);
  });
  it('composes parent and child named frames with arbitrary rigid scene parents', () => {
    const source = simple(0.03), parent = aid(400), child = aid(401), z90: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2], y90: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    source.scene.nodes[parent] = { kind: 'group', name: 'Parent', parentId: null, order: 0, visible: true, locked: false, transform: { position: [2, 3, 4], rotation: z90, scale: [1, 1, 1] } };
    source.scene.nodes[child] = { ...source.scene.nodes[parent], name: 'Child parent', transform: { position: [-2, 1, 1], rotation: y90, scale: [1, 1, 1] } };
    source.scene.nodes[ids.rail]!.parentId = parent; source.scene.nodes[ids.sleeve]!.parentId = child;
    source.scene.componentFrames[ids.railFrame] = { ...source.scene.componentFrames[ids.railFrame]!, origin: [0, 0.01, 0], rotation: y90 };
    source.scene.componentFrames[ids.sleeveFrame] = { ...source.scene.componentFrames[ids.sleeveFrame]!, origin: [0.002, 0, 0], rotation: z90 };
    validateDocument(source); const evaluation = evaluateAssembly(source), actual = position(source), local = resolveNodeTransform(source, ids.sleeve, evaluation);
    actual.forEach((value, axis) => expect(value).toBeCloseTo([1.988, 3, 3.97][axis]!, 12));
    local.position.forEach((value, axis) => expect(value).toBeCloseTo([-2.97, 2, 3.988][axis]!, 12));
    expect([...worldMatrix(source, ids.sleeve, evaluation)]).toEqual([...evaluation.worldMatrices[ids.sleeve]!]);
    expect(Math.hypot(...local.rotation)).toBeCloseTo(1, 14);
  });
  it('updates all instances using a shared frame while preserving unrelated joints', () => {
    const source = simple(); extra(source, 2);
    const otherFrame = aid(420); source.scene.componentFrames[otherFrame] = { ...source.scene.componentFrames[ids.railFrame]!, name: 'Other axis' };
    source.scene.joints[aid(421)] = { ...assemblyJoint(0.02), name: 'Shared axis', child: { instanceId: aid(200), frameId: ids.sleeveFrame } };
    source.scene.joints[aid(422)] = { ...assemblyJoint(0.01), name: 'Other axis', parent: { instanceId: ids.rail, frameId: otherFrame }, child: { instanceId: aid(201), frameId: ids.sleeveFrame } };
    source.scene.nodes[aid(201)]!.locked = true;
    const result = applyOperations(source, [{ type: 'setComponentFrame', id: ids.railFrame, frame: { ...source.scene.componentFrames[ids.railFrame]!, origin: [0, 0.003, 0] } }]);
    expect(new Set(result.changedIds)).toEqual(new Set([ids.rail, ids.sleeve, aid(200)]));
    expect(position(result.document as AssemblyDocument)).toEqual([0, 0.003, 0]); expect(position(result.document as AssemblyDocument, aid(200))).toEqual([0.02, 0.003, 0]); expect(position(result.document as AssemblyDocument, aid(201))).toEqual([0.01, 0, 0]);
  });
  it('propagates chained motion and reports only participating forest freedom', () => {
    const source = chain(); extra(source, 3); // Replaces the same first two identities plus one free body.
    expect(evaluateAssembly(source).degreesOfFreedom).toBe(3);
    expect(position(source, aid(201))[0]).toBeCloseTo(0.03, 14);
    expect(assemblyDependents(source, [ids.sleeve])).toEqual([aid(200), aid(201)]);
    const moved = applyOperations(source, [{ type: 'setJointPosition', id: ids.joint, q: -0.04 }]);
    expect(new Set(moved.changedIds)).toEqual(new Set([ids.rail, ids.sleeve, aid(200), aid(201)]));
    expect(position(moved.document as AssemblyDocument, aid(201))[0]).toBeCloseTo(-0.02, 14); expect(evaluateAssembly(moved.document as AssemblyDocument).worldTransforms[aid(202)]).toBeUndefined();
  });
  it('protects fixed/driven transforms and their ancestors through direct and preview paths', () => {
    const source = simple(), group = aid(430);
    source.scene.nodes[group] = { kind: 'group', name: 'Assembly parent', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() }; source.scene.nodes[ids.rail]!.parentId = group;
    for (const id of [ids.rail, ids.sleeve, group]) {
      rejects(source, [{ type: 'translate', id, delta: [0, 0, 0], space: 'world' }], 'assembly_transform_locked');
      rejects(source, [{ type: 'setTransform', id, transform: identityTransform() }], 'assembly_transform_locked');
      expect(() => previewSelectionTransform(source, [id], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.01, 0, 0, 1])).toThrow(/joint position/);
      rejects(source, [{ type: 'group', ids: [id], name: 'Moved group' }], 'assembly_transform_locked');
      rejects(source, [{ type: 'delete', ids: [id] }], 'assembly_transform_locked');
    }
    rejects(source, [{ type: 'reparent', ids: [ids.sleeve], parentId: group }], 'assembly_transform_locked');
    rejects(source, [{ type: 'makeComponentIndependent', id: ids.sleeve }], 'assembly_transform_locked');
    const material = edit(source, [{ type: 'setMaterial', ids: [ids.rail], patch: { baseColor: '#FF0000' } }]); expect(position(material)).toEqual(position(source));
  });
  it('rejects nonrigid participants without silently discarding their scale', () => {
    const source = simple(); delete source.scene.joints[ids.joint]; source.scene.nodes[ids.sleeve]!.transform.scale = [2, 1, 1];
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint() }], 'nonrigid_assembly');
    const free = simple(); delete free.scene.joints[ids.joint]; free.scene.fixedInstances = []; free.scene.nodes[ids.rail]!.transform.scale = [1, 1.01, 1];
    rejects(free, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }], 'nonrigid_assembly');
    const ancestor = aid(440); free.scene.nodes[ids.rail]!.transform.scale = [1, 1, 1]; free.scene.nodes[ids.rail]!.parentId = ancestor;
    free.scene.nodes[ancestor] = { kind: 'group', name: 'Scaled', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), scale: [2, 2, 2] } };
    rejects(free, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }], 'nonrigid_assembly');
  });
  it('allows scaled source solids while keeping their frame and rigid placement', () => {
    const source = simple();
    const changed = edit(source, [{ type: 'setTransform', id: ids.sleeveOuter, transform: { scale: [2, 3, 4] } }]);
    expect(evaluateSceneGeometry(changed).volumes[ids.sleeve]).toBeCloseTo(evaluateSceneGeometry(source).volumes[ids.sleeve]! * 24, 14); expect(position(changed)).toEqual(position(source));
  });
  it('rejects conflicting drivers, ungrounded trees and closed joint loops', () => {
    const source = simple(); extra(source, 1);
    rejects(source, [{ type: 'setPrismaticJoint', id: aid(450), joint: { ...assemblyJoint(), name: 'Duplicate driver' } }], 'multiple_joint_drivers');
    rejects(source, [{ type: 'setAssemblyFixed', id: ids.sleeve, fixed: true }], 'multiple_joint_drivers');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), parent: { instanceId: aid(200), frameId: ids.sleeveFrame } } }], 'ungrounded_assembly');
    const cyclic = simple(); cyclic.scene.fixedInstances = [];
    cyclic.scene.joints[aid(451)] = { ...assemblyJoint(), name: 'Loop', parent: { instanceId: ids.sleeve, frameId: ids.sleeveFrame }, child: { instanceId: ids.rail, frameId: ids.railFrame } };
    expect(() => validateDocument(cyclic)).toThrow(/closed loop/);
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), child: { instanceId: ids.rail, frameId: ids.railFrame } } }], 'joint_cycle');
  });
  it('rejects invalid endpoints and frame references', () => {
    const source = simple();
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), child: { instanceId: ids.sleeve, frameId: ids.railFrame } } }], 'invalid_joint_frame');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), parent: { instanceId: ids.railSource, frameId: ids.railFrame } } }], 'invalid_joint_instance');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: { ...assemblyJoint(), parent: { instanceId: ids.rail, frameId: aid(999) } } }], 'invalid_joint_frame');
    rejects(source, [{ type: 'setComponentInstance', id: ids.sleeve, definitionId: ids.railDefinition }], 'invalid_joint_frame');
  });
  it('enforces quaternion, finite-number and unique-name validation even on unused frames', () => {
    const source = simple(), frame = source.scene.componentFrames[ids.railFrame]!;
    for (const rotation of [[0, 0, 0, 0], [0, 0, 0, 2], [0, 0, 0, 1 + 1e-8]] as [number, number, number, number][]) rejects(source, [{ type: 'setComponentFrame', id: aid(460), frame: { ...frame, name: 'Unused', rotation } }], 'invalid_rotation');
    rejects(source, [{ type: 'setComponentFrame', id: aid(460), frame }], 'duplicate_frame_name');
    rejects(source, [{ type: 'setComponentFrame', id: aid(460), frame: { ...frame, name: '  ' } }], 'duplicate_frame_name');
    for (const q of [NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => validateAssemblyOperations([{ type: 'setJointPosition', id: ids.joint, q }])).toThrow();
    const malformed = cloneDocument(source) as AssemblyDocument; malformed.scene.nodes[ids.sleeve]!.transform.position = [0.01, 0, 0]; expect(() => validateDocument(malformed)).toThrow(/identity authored/);
  });
  it('checks locked ancestors, endpoints and downstream consumers including no-op q', () => {
    for (const locked of [ids.rail, ids.sleeve, aid(200), aid(201)]) {
      const source = chain(); source.scene.nodes[locked]!.visible = false; source.scene.nodes[locked]!.locked = true;
      rejects(source, [{ type: 'setJointPosition', id: ids.joint, q: 0.01 }], 'node_locked');
      rejects(source, [{ type: 'setComponentFrame', id: ids.railFrame, frame: source.scene.componentFrames[ids.railFrame]! }], 'node_locked');
    }
    const source = chain(), locked = aid(470); source.scene.nodes[locked] = { kind: 'group', name: 'Locked ancestor', parentId: null, order: 0, visible: false, locked: true, transform: identityTransform() }; source.scene.nodes[aid(201)]!.parentId = locked;
    rejects(source, [{ type: 'setJointPosition', id: ids.joint, q: 0 }], 'node_locked');
  });
  it('retargeting protects both old and new consumers, and bakes the old free child', () => {
    const source = simple(0.03); extra(source, 1);
    const joint = { ...assemblyJoint(0.02), child: { instanceId: aid(200), frameId: ids.sleeveFrame } };
    for (const id of [ids.sleeve, aid(200)]) { source.scene.nodes[id]!.locked = true; rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint }], 'node_locked'); source.scene.nodes[id]!.locked = false; }
    const changed = applyOperations(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint }]);
    expect(new Set(changed.changedIds)).toEqual(new Set([ids.rail, ids.sleeve, aid(200)])); expect(changed.document.scene.nodes[ids.sleeve]!.transform.position).toEqual([0.03, 0, 0]); expect(position(changed.document as AssemblyDocument, aid(200))).toEqual([0.02, 0, 0]);
  });
  it('removes relations from leaves, preserves the evaluated pose and retires identities', () => {
    let source = chain();
    rejects(source, [{ type: 'deleteJoint', id: ids.joint }], 'joint_in_use'); rejects(source, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: false }], 'joint_in_use');
    rejects(source, [{ type: 'deleteComponentFrame', id: ids.railFrame }], 'frame_in_use');
    const last = position(source, aid(201)); source = edit(source, [{ type: 'deleteJoint', id: aid(301) }]); expect(source.scene.nodes[aid(201)]!.transform.position).toEqual(last);
    source = edit(source, [{ type: 'deleteJoint', id: aid(300) }, { type: 'deleteJoint', id: ids.joint }, { type: 'setAssemblyFixed', id: ids.rail, fixed: false }, { type: 'deleteComponentFrame', id: ids.railFrame }]);
    expect(evaluateAssembly(source).degreesOfFreedom).toBe(0); expect(source.scene.nodes[ids.sleeve]!.transform.position).toEqual([0.01, 0, 0]);
    rejects(source, [{ type: 'setComponentFrame', id: ids.railFrame, frame: { name: 'Reused', definitionId: ids.railDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] } }], 'identity_reused');
    rejects(source, [{ type: 'setPrismaticJoint', id: ids.joint, joint: assemblyJoint() }], 'identity_reused');
    const moved = edit(source, [{ type: 'translate', id: ids.rail, delta: [0.1, 0, 0], space: 'world' }]); expect(moved.scene.nodes[ids.rail]!.transform.position[0]).toBeCloseTo(0.1, 14);
  });
  it('duplicates a driven instance as an unbound instance at its actual pose', () => {
    const source = simple(0.03), result = applyOperations(source, [{ type: 'duplicate', ids: [ids.sleeve], worldOffset: [0.01, 0, 0] }]);
    const [copyId] = result.changedIds; expect(copyId).toBeDefined(); expect(result.document.scene.nodes[copyId!]!.transform.position).toEqual([0.04, 0, 0]);
    expect((result.document as AssemblyDocument).scene.joints).toEqual(source.scene.joints); expect((result.document as AssemblyDocument).scene.fixedInstances).toEqual([ids.rail]);
    expect(evaluateAssembly(result.document as AssemblyDocument).localTransforms[copyId!]).toBeUndefined();
    expect(edit(result.document, [{ type: 'translate', id: copyId!, delta: [0.01, 0, 0], space: 'world' }]).scene.nodes[copyId!]!.transform.position[0]).toBe(0.05);
    const array = edit(source, compileArray(source, [ids.sleeve], { axes: [0, 2], counts: [2, 1], spacing: [0.05, 0.05] }));
    expect(Object.values(array.scene.nodes).some(node => node.kind === 'component-instance' && node.transform.position[0] === 0.08)).toBe(true);
  });
  it('duplicates a complete group with evaluated local child poses without cloning joint drivers', () => {
    const source = simple(0.03), group = aid(480); source.scene.nodes[group] = { kind: 'group', name: 'Assembly', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position: [0, 0.02, 0] } }; source.scene.nodes[ids.rail]!.parentId = group; source.scene.nodes[ids.sleeve]!.parentId = group;
    const result = applyOperations(source, [{ type: 'duplicate', ids: [group], worldOffset: [0.1, 0, 0] }]), added = result.changedIds.filter(id => result.document.scene.nodes[id]?.kind === 'component-instance');
    expect(added).toHaveLength(2); expect(added.map(id => [...worldMatrix(result.document, id)].slice(12, 15))).toContainEqual([0.13, 0.02, 0]);
    expect(evaluateAssembly(result.document as AssemblyDocument).degreesOfFreedom).toBe(1);
  });
  it('rejects relation budgets and dependency depth before an unbounded traversal', () => {
    const source = simple();
    for (let index = 0; index <= SCENE_ASSEMBLY_LIMITS.dependencyDepth; index++) {
      const child = aid(500 + index); source.scene.nodes[child] = assemblyInstance(ids.sleeveDefinition);
      source.scene.joints[aid(600 + index)] = { ...assemblyJoint(), name: `Depth ${index}`, parent: { instanceId: index ? aid(499 + index) : ids.sleeve, frameId: ids.sleeveFrame }, child: { instanceId: child, frameId: ids.sleeveFrame } };
    }
    expect(() => validateDocument(source)).toThrow(/dependency depth/);
    const frames = simple(); for (let index = 0; index < SCENE_ASSEMBLY_LIMITS.frames; index++) frames.scene.componentFrames[aid(700 + index)] = { ...frames.scene.componentFrames[ids.railFrame]!, name: `Frame ${index}` }; expect(() => validateDocument(frames)).toThrow(/property count/);
  });
  it('validates named frames referencing unused definitions and preserves their deletion rules', () => {
    const source = simple(); delete source.scene.joints[ids.joint]; source.scene.fixedInstances = []; delete source.scene.nodes[ids.rail];
    rejects(source, [{ type: 'deleteComponent', id: ids.railDefinition }], 'component_in_use');
    const changed = edit(source, [{ type: 'deleteComponentFrame', id: ids.railFrame }, { type: 'deleteComponent', id: ids.railDefinition }]); expect(changed.scene.components[ids.railDefinition]).toBeUndefined();
    const invalid = simple(); invalid.scene.componentFrames[aid(999)] = { ...invalid.scene.componentFrames[ids.railFrame]!, name: 'Unused missing', definitionId: aid(888) }; expect(() => validateDocument(invalid)).toThrow(/existing component/);
  });
  it('preserves all earlier formats and genuine Canvas resource reference data on explicit copy migration', async () => {
    for (const factory of [createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument, createEmptyConstraintDocument, createEmptyBooleanDocument, createEmptyComponentDocument]) {
      const source = factory(), before = encodeSnapshot(source), migrated = migrateToAssembly(source);
      expect(migrated.version).toBe(8); expect(evaluateAssembly(migrated).degreesOfFreedom).toBe(0); expect(encodeSnapshot(source)).toEqual(before); expect(decodeSnapshot(encodeSnapshot(source))).toEqual(source);
    }
    const source = componentFixture(), bytes = triangleFixture().bytes, asset = await createAssetImport(bytes, 'Triangle'); asset.operation.asset.blob = resourceFixture(asset.operation.asset.sha256, asset.operation.asset.byteLength);
    const saved = applyOperations(source, [asset.operation]).document, migrated = migrateToAssembly(saved);
    expect(Object.values(decodeSnapshot(encodeSnapshot(migrated)).scene.assets).every(asset => isResourceFixture(asset.blob))).toBe(true); expect(migrated.scene.components).toEqual(source.scene.components);
    expect(() => migrateToAssembly(migrated)).toThrow(/already/); expect(() => migrateToComponent(migrated)).toThrow(/already/);
    const old = componentFixture(); expect(() => applyOperations(old, [{ type: 'setAssemblyFixed', id: ids.rail, fixed: true }])).toThrow(); expect(resolveNodeTransform(old, Object.keys(old.scene.nodes)[0]!)).toBe(old.scene.nodes[Object.keys(old.scene.nodes)[0]!]!.transform);
    expect(createEmptyAssemblyDocument().scene.joints).toEqual({});
  });
});
