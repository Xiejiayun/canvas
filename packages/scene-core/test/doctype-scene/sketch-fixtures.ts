import { createEmptySketchDocument, identityTransform, type ExtrusionNode, type ParameterExpression, type Sketch, type SketchDocument, type SketchPoint, type SketchPrimitive } from '@societas/scene-core';

export const sid = (value: number): string => `70000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const length = (value: number, unit: 'mm' | 'm' = 'mm'): ParameterExpression => [{ type: 'literal', value, unit }];
export const point = (x: number, y: number): SketchPoint => [length(x), length(y)];
export const line = (x: number, y: number, endX: number, endY: number): SketchPrimitive => ({ type: 'line', start: point(x, y), end: point(endX, endY) });
export function rectangle(withHole = true): Sketch {
  return { name: '80 × 40 mm', plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
    primitives: { [sid(1)]: line(0, 0, 80, 0), [sid(2)]: line(80, 0, 80, 40), [sid(3)]: line(80, 40, 0, 40), [sid(4)]: line(0, 40, 0, 0), ...(withHole ? { [sid(5)]: { type: 'circle' as const, center: point(40, 20), radius: length(5) } } : {}) },
    outer: [sid(1), sid(2), sid(3), sid(4)], holes: withHole ? [[sid(5)]] : [], retiredPrimitiveIds: [] };
}
export function semicircle(): Sketch {
  return { ...rectangle(false), name: 'Semicircle', primitives: { [sid(1)]: { type: 'arc', center: point(0, 0), radius: length(20), startAngle: 0, sweepAngle: Math.PI }, [sid(2)]: line(-20, 0, 20, 0) }, outer: [sid(1), sid(2)] };
}
export function extrusion(sketchId = sid(100)): ExtrusionNode {
  return { kind: 'extrusion', name: 'Plate', sketchId, height: length(5), materialId: sid(900), parentId: null, order: 0, locked: false, visible: true, transform: identityTransform() };
}
export function sketchFixture(sketch = rectangle()): SketchDocument {
  const document = createEmptySketchDocument();
  document.scene.sketches[sid(100)] = sketch;
  document.scene.materials[sid(900)] = { name: 'Grey', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  document.scene.nodes[sid(200)] = extrusion();
  return document;
}
