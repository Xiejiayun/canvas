import { createEmptyBooleanDocument, identityTransform, type BooleanDocument, type BooleanNode, type BooleanOperation, type ParametricBoxNode, type ParameterExpression, type Vec3 } from '@societas/scene-core';

export const bid = (value: number): string => `a8000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const booleanIds = { width: bid(1), outer: bid(10), inner: bid(11), hole: bid(12), hollow: bid(20), result: bid(21), material: bid(100) };
export const mm = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'mm' }];
export function booleanBox(name: string, dimensions: [ParameterExpression, ParameterExpression, ParameterExpression], position: Vec3 = [0, 0, 0]): ParametricBoxNode {
  return { kind: 'parametric-box', name, dimensions: { width: dimensions[0], height: dimensions[1], depth: dimensions[2] }, parentId: null, order: 0, visible: false, locked: false, transform: { ...identityTransform(), position }, materialId: booleanIds.material };
}
export function booleanNode(operands: [string, string], operation: BooleanOperation = 'subtract'): BooleanNode {
  return { kind: 'boolean', name: 'Result', operands, operation, parentId: null, order: 1, visible: true, locked: false, transform: identityTransform(), materialId: booleanIds.material };
}
export function booleanFixture(): BooleanDocument {
  const document = createEmptyBooleanDocument(), ids = booleanIds;
  document.scene.materials[ids.material] = { name: 'Prototype', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  document.scene.nodes[ids.outer] = booleanBox('A', [mm(10), mm(10), mm(10)]);
  document.scene.nodes[ids.inner] = booleanBox('B', [mm(10), mm(10), mm(10)], [0.005, 0, 0]);
  document.scene.nodes[ids.result] = booleanNode([ids.outer, ids.inner]);
  return document;
}
/** Case B from actual SI parameter expressions, not pre-rounded millimetre inputs. */
export function enclosureFixture(width = 120): BooleanDocument {
  const document = booleanFixture(), ids = booleanIds;
  document.scene.parameters[ids.width] = { name: 'width', expression: mm(width) };
  document.scene.nodes[ids.outer] = booleanBox('Outer', [[{ type: 'parameter', id: ids.width }], mm(32), mm(80)], [0, 0.016, 0]);
  document.scene.nodes[ids.inner] = booleanBox('Inner', [[{ type: 'parameter', id: ids.width }, ...mm(5), { type: 'subtract', left: 0, right: 1 }], mm(30), mm(75)], [0, 0.018, 0]);
  document.scene.nodes[ids.hole] = booleanBox('Hole', [mm(20), mm(8), mm(6)], [0, 0.014, -0.04]);
  document.scene.nodes[ids.hollow] = { ...booleanNode([ids.outer, ids.inner]), name: 'Hollow', visible: false };
  document.scene.nodes[ids.result] = { ...booleanNode([ids.hollow, ids.hole]), name: 'Enclosure' };
  return document;
}
