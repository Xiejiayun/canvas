import { createEmptyAssemblyDocument, identityTransform, type AssemblyDocument, type ComponentInstanceNode, type ParameterExpression, type ParametricBoxNode, type PrismaticJoint, type Vec3 } from '@societas/scene-core';

export const aid = (value: number): string => `aa000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const assemblyIds = { width: aid(1), railSource: aid(10), sleeveOuter: aid(11), sleeveHole: aid(12), sleeveSource: aid(13), railDefinition: aid(20), sleeveDefinition: aid(21), rail: aid(30), sleeve: aid(31), railFrame: aid(40), sleeveFrame: aid(41), joint: aid(50), material: aid(100) };
export const assemblyMm = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'mm' }];
export function assemblyInstance(definitionId: string, name = '组件实例', position: Vec3 = [0, 0, 0]): ComponentInstanceNode {
  return { kind: 'component-instance', definitionId, name, parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position } };
}
export function assemblyJoint(q = 0): PrismaticJoint {
  const ids = assemblyIds;
  return { type: 'prismatic', name: '导轨滑动', parent: { instanceId: ids.rail, frameId: ids.railFrame }, child: { instanceId: ids.sleeve, frameId: ids.sleeveFrame }, q, min: -0.04, max: 0.04 };
}
/** Case C: a 120×10×10 mm rail and 20×14×14 sleeve with 10.4×10.4 through hole. */
export function assemblyFixture(options: { bound?: boolean; q?: number } = {}): AssemblyDocument {
  const document = createEmptyAssemblyDocument(), ids = assemblyIds;
  document.scene.materials[ids.material] = { name: '铝', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0.2 };
  document.scene.parameters[ids.width] = { name: 'sleeveLength', expression: assemblyMm(20) };
  const box = (name: string, width: ParameterExpression, height: number, depth: number): ParametricBoxNode => ({ kind: 'parametric-box', name, dimensions: { width, height: assemblyMm(height), depth: assemblyMm(depth) }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: { ...identityTransform(), position: [0, 0.005, 0] } });
  document.scene.nodes[ids.railSource] = box('导轨源', assemblyMm(120), 10, 10);
  document.scene.nodes[ids.sleeveOuter] = box('套筒外壳源', [{ type: 'parameter', id: ids.width }], 14, 14);
  document.scene.nodes[ids.sleeveHole] = box('套筒贯穿孔源', [{ type: 'parameter', id: ids.width }, ...assemblyMm(2), { type: 'add', left: 0, right: 1 }], 10.4, 10.4);
  document.scene.nodes[ids.sleeveSource] = { kind: 'boolean', operation: 'subtract', operands: [ids.sleeveOuter, ids.sleeveHole], materialId: ids.material, name: '套筒源', parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() };
  document.scene.components[ids.railDefinition] = { name: '导轨', nodeIds: [ids.railSource] };
  document.scene.components[ids.sleeveDefinition] = { name: '套筒', nodeIds: [ids.sleeveSource] };
  document.scene.nodes[ids.rail] = assemblyInstance(ids.railDefinition, '导轨实例');
  document.scene.nodes[ids.sleeve] = assemblyInstance(ids.sleeveDefinition, '套筒实例');
  document.scene.componentFrames[ids.railFrame] = { name: '导轨轴', definitionId: ids.railDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  document.scene.componentFrames[ids.sleeveFrame] = { name: '套筒轴', definitionId: ids.sleeveDefinition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  if (options.bound !== false) { document.scene.fixedInstances.push(ids.rail); document.scene.joints[ids.joint] = assemblyJoint(options.q); }
  return document;
}
