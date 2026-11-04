import { createEmptyComponentDocument, identityTransform, type ComponentDocument, type ComponentInstanceNode, type ParametricBoxNode, type ParameterExpression, type Vec3 } from '@societas/scene-core';

export const cid = (value: number): string => `a9000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const componentIds = { width: cid(1), base: cid(10), upright: cid(11), definition: cid(20), first: cid(30), second: cid(31), material: cid(100) };
export const componentMm = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'mm' }];
export function componentInstance(definitionId = componentIds.definition, position: Vec3 = [0, 0, 0]): ComponentInstanceNode {
  return { kind: 'component-instance', definitionId, name: '支座实例', parentId: null, order: 1, visible: true, locked: false, transform: { ...identityTransform(), position } };
}
/** Two non-overlapping solids, sharing the width expression; units are SI. */
export function componentFixture(width = 40): ComponentDocument {
  const document = createEmptyComponentDocument(), ids = componentIds;
  document.scene.parameters[ids.width] = { name: 'width', expression: componentMm(width) };
  document.scene.materials[ids.material] = { name: '铝', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  const box = (name: string, height: number, depth: number, position: Vec3): ParametricBoxNode => ({ kind: 'parametric-box', name, dimensions: { width: [{ type: 'parameter', id: ids.width }], height: componentMm(height), depth: componentMm(depth) }, parentId: null, order: 0, visible: false, locked: false, transform: { ...identityTransform(), position }, materialId: ids.material });
  document.scene.nodes[ids.base] = box('底座', 8, 30, [0, 0.004, 0]);
  document.scene.nodes[ids.upright] = box('立板', 32, 8, [0, 0.024, -0.011]);
  document.scene.components[ids.definition] = { name: '支座', nodeIds: [ids.base, ids.upright] };
  document.scene.nodes[ids.first] = componentInstance();
  document.scene.nodes[ids.second] = componentInstance(ids.definition, [0.12, 0, 0]);
  return document;
}
