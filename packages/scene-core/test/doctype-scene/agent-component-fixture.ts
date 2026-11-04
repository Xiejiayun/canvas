import { createEmptyComponentDocument, identityTransform, validateDocument, type ComponentDocument, type ParameterExpression } from '@societas/scene-core';

export const cid = (value: number): string => `a9000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const COMPONENT_IDS = { width: cid(1), base: cid(10), upright: cid(11), first: cid(20), second: cid(21), definition: cid(30), material: cid(100) };
const mm = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'mm' }];

/** Hidden editable sources and two separately anchored consumers of one definition. */
export function componentAgentFixture(): ComponentDocument {
  const document = createEmptyComponentDocument(), ids = COMPONENT_IDS;
  document.scene.parameters[ids.width] = { name: 'width', expression: mm(40) };
  document.scene.materials[ids.material] = { name: 'Support grey', type: 'standard', baseColor: '#808080', roughness: 0.6, metalness: 0 };
  for (const [order, id] of [ids.base, ids.upright].entries()) document.scene.nodes[id] = {
    kind: 'parametric-box', name: order === 0 ? 'Base' : 'Upright', parentId: null, order, visible: false, locked: false,
    transform: { ...identityTransform(), position: order === 0 ? [0, 0.004, 0] : [0, 0.024, -0.011] }, materialId: ids.material,
    dimensions: { width: [{ type: 'parameter', id: ids.width }], height: mm(order === 0 ? 8 : 32), depth: mm(order === 0 ? 30 : 8) },
  };
  document.scene.components[ids.definition] = { name: 'Support', nodeIds: [ids.base, ids.upright] };
  for (const [order, id] of [ids.first, ids.second].entries()) document.scene.nodes[id] = {
    kind: 'component-instance', definitionId: ids.definition, name: order === 0 ? '组件实例' : '旁观组件实例', parentId: null, order: order + 2,
    visible: true, locked: false, transform: { ...identityTransform(), position: [order * 0.12, 0, 0] },
  };
  validateDocument(document);
  return document;
}
