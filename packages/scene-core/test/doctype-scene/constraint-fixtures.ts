import { createEmptyConstraintDocument, type ConstraintDocument, type SketchConstraintSystem, type SketchPointRef } from '@societas/scene-core';
import { extrusion, length, point, rectangle, sid } from './sketch-fixtures.js';

export const constraintIds = { sketch: sid(100), node: sid(200), material: sid(900), width: sid(1000), widthDimension: sid(1020), midpoint: sid(1022), radius: sid(1023), anchor: sid(1024) };
export const pointRef = (primitive: number, point: SketchPointRef['point']): SketchPointRef => ({ primitiveId: sid(primitive), point });
export function centeredPlateConstraints(): SketchConstraintSystem {
  const constraints: SketchConstraintSystem['constraints'] = {};
  for (let index = 1; index <= 4; index++) {
    constraints[sid(1000 + index)] = { type: 'coincident', a: pointRef(index, 'end'), b: pointRef(index === 4 ? 1 : index + 1, 'start') };
    constraints[sid(1010 + index)] = { type: index % 2 ? 'horizontal' : 'vertical', lineId: sid(index) };
  }
  constraints[constraintIds.anchor] = { type: 'fixed', point: pointRef(1, 'start'), position: point(0, 0) };
  constraints[constraintIds.widthDimension] = { type: 'dimension', from: pointRef(1, 'start'), to: pointRef(1, 'end'), axis: 'x', value: [{ type: 'parameter', id: constraintIds.width }] };
  constraints[sid(1021)] = { type: 'dimension', from: pointRef(2, 'start'), to: pointRef(2, 'end'), axis: 'y', value: length(40) };
  constraints[constraintIds.midpoint] = { type: 'midpoint', point: pointRef(5, 'center'), start: pointRef(1, 'start'), end: pointRef(2, 'end') };
  constraints[constraintIds.radius] = { type: 'radius', circleId: sid(5), value: length(5) };
  return { constraints, constructionLines: {}, retiredConstraintIds: [], retiredConstructionIds: [] };
}
/** Seeds remain literal 80 × 40 / center 40,20, including when width is 100. */
export function constrainedPlateFixture(width = 80): ConstraintDocument {
  const document = createEmptyConstraintDocument();
  document.scene.parameters[constraintIds.width] = { name: 'width', expression: length(width) };
  document.scene.sketches[constraintIds.sketch] = rectangle();
  document.scene.sketchConstraints[constraintIds.sketch] = centeredPlateConstraints();
  document.scene.nodes[constraintIds.node] = extrusion();
  document.scene.materials[constraintIds.material] = { name: 'Grey', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  return document;
}
