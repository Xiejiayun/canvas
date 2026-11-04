import { createEmptyRevolveDocument, identityTransform, type RevolveDocument, type RevolveNode, type Sketch } from '@societas/scene-core';
import { line, point, length, sid } from './sketch-fixtures.js';

export function ringProfile(inner = 5, outer = 15, height = 10): Sketch {
  return { name: 'Ring profile', plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
    primitives: { [sid(1)]: line(inner, 0, outer, 0), [sid(2)]: line(outer, 0, outer, height), [sid(3)]: line(outer, height, inner, height), [sid(4)]: line(inner, height, inner, 0) },
    outer: [sid(1), sid(2), sid(3), sid(4)], holes: [], retiredPrimitiveIds: [] };
}
export function torusProfile(radius = 5, center = 20): Sketch {
  return { ...ringProfile(), name: 'Torus profile', primitives: { [sid(1)]: { type: 'circle', center: point(center, 0), radius: length(radius) } }, outer: [sid(1)] };
}
export function revolve(sketchId = sid(100)): RevolveNode {
  return { kind: 'revolve', name: 'Ring', sketchId, axis: { origin: [0, 0], direction: [0, 1] }, angle: 2 * Math.PI, segments: 64, materialId: sid(900), parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
}
export function revolveFixture(sketch = ringProfile()): RevolveDocument {
  const document = createEmptyRevolveDocument();
  document.scene.sketches[sid(100)] = sketch;
  document.scene.nodes[sid(200)] = revolve();
  document.scene.materials[sid(900)] = { name: 'Grey', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  return document;
}
