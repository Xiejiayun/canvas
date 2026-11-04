import { createEmptyMechanismDocument, identityTransform, type ComponentInstanceNode, type MechanismDocument, type ParameterExpression, type RevoluteJoint } from '@societas/scene-core';

export const mid = (value: number): string => `ab000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const mechanismIds = { width: mid(1), material: mid(2), baseSource: mid(10), lidSource: mid(11), baseDefinition: mid(20), lidDefinition: mid(21), base: mid(30), lid: mid(31), extra: mid(32), baseFrame: mid(40), lidFrame: mid(41), joint: mid(50) };
export const radians = (degrees: number): number => degrees * Math.PI / 180;
export const mechanismMm = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'mm' }];
export function mechanismInstance(definitionId: string, name = '机构实例'): ComponentInstanceNode {
  return { kind: 'component-instance', definitionId, name, parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
}
export function revoluteJoint(q = 0): RevoluteJoint {
  const ids = mechanismIds;
  return { type: 'revolute', name: '盖板铰链', parent: { instanceId: ids.base, frameId: ids.baseFrame }, child: { instanceId: ids.lid, frameId: ids.lidFrame }, q, min: 0, max: radians(110) };
}
/** A 40×2×100 mm editable lid extends along -Z from its +X hinge axis. */
export function mechanismFixture(options: { bound?: boolean; q?: number } = {}): MechanismDocument {
  const document = createEmptyMechanismDocument(), ids = mechanismIds;
  document.scene.materials[ids.material] = { name: '铝', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0.2 };
  document.scene.parameters[ids.width] = { name: 'lidWidth', expression: mechanismMm(40) };
  document.scene.nodes[ids.baseSource] = { kind: 'primitive', name: '铰链底座源', geometry: { type: 'box', width: 0.04, height: 0.01, depth: 0.01 }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: { ...identityTransform(), position: [0, -0.005, 0] } };
  document.scene.nodes[ids.lidSource] = { kind: 'parametric-box', name: '盖板源', dimensions: { width: [{ type: 'parameter', id: ids.width }], height: mechanismMm(2), depth: mechanismMm(100) }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: { ...identityTransform(), position: [0, 0, -0.05] } };
  document.scene.components[ids.baseDefinition] = { name: '底座', nodeIds: [ids.baseSource] };
  document.scene.components[ids.lidDefinition] = { name: '盖板', nodeIds: [ids.lidSource] };
  document.scene.nodes[ids.base] = mechanismInstance(ids.baseDefinition, '底座实例');
  document.scene.nodes[ids.lid] = mechanismInstance(ids.lidDefinition, '盖板实例');
  document.scene.componentFrames[ids.baseFrame] = { name: '底座铰链轴', definitionId: ids.baseDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  document.scene.componentFrames[ids.lidFrame] = { name: '盖板铰链轴', definitionId: ids.lidDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  if (options.bound !== false) { document.scene.fixedInstances.push(ids.base); document.scene.joints[ids.joint] = revoluteJoint(options.q); }
  return document;
}
