import { describe, expect, it } from 'vitest';
import { applyOperations, encodeSnapshot, evaluateSceneGeometry, evaluateSketch, SceneError, validateDocument, type RevolveNode, type Sketch, type SketchPrimitive, type Vec3 } from '@societas/scene-core';
import { length, sid } from './sketch-fixtures.js';
import { revolveFixture, ringProfile } from './revolve-fixtures.js';

function slenderProfile(origin: Vec3, excess: number): Sketch {
  const points = [[0.01, 0], [0.02, 0.01], [0.03, 0.02 + excess]], ids = [sid(1), sid(2), sid(3)];
  return { ...ringProfile(), plane: { origin, xAxis: [1, 0, 0], yAxis: [0, 1, 0] }, outer: ids,
    primitives: Object.fromEntries(ids.map((id, i): [string, SketchPrimitive] => [id, { type: 'line', start: [length(points[i]![0]!, 'm'), length(points[i]![1]!, 'm')], end: [length(points[(i + 1) % 3]![0]!, 'm'), length(points[(i + 1) % 3]![1]!, 'm')] }])) };
}
function precisionFailure(action: () => unknown): void {
  let error: unknown; try { action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe('geometry_precision');
}

describe('Revolve Float32 corner topology', () => {
  it('rejects the independently reproduced crossing while retaining a valid unquantized source', () => {
    // Prior code accepted this mesh: after Math.fround, edge [3,7] of triangle 6
    // pierced nonincident triangle 11, despite positive faces and aggregate volume.
    const sketch = slenderProfile([0.4, 0, 0.2924], 0.0000000285);
    expect(evaluateSketch(sketch).area).toBeGreaterThan(0);
    precisionFailure(() => evaluateSceneGeometry(revolveFixture(sketch)));
    precisionFailure(() => validateDocument(revolveFixture(sketch)));
    const document = revolveFixture(slenderProfile([0.4, 0, 0.2924], 0.0001)), before = encodeSnapshot(document);
    precisionFailure(() => applyOperations(document, [{ type: 'setSketch', id: sid(100), sketch }]));
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([
    [[0.4, 0, 0.2924], 2 * Math.PI], [[0.4, 0, 0.2924], -2 * Math.PI],
    [[1.2, 0, 0.2924], Math.PI], [[0.4, 0.7, -0.2924], -Math.PI],
  ] as [Vec3, number][])('protects slender corners at offset %s and sweep %s', (origin, angle) => {
    const document = revolveFixture(slenderProfile(origin, 0.0000000285)); (document.scene.nodes[sid(200)] as RevolveNode).angle = angle;
    precisionFailure(() => validateDocument(document));
    const thick = revolveFixture(slenderProfile(origin, 0.0001)); (thick.scene.nodes[sid(200)] as RevolveNode).angle = angle;
    const mesh = evaluateSceneGeometry(thick).geometries[sid(200)]!;
    expect(mesh.type).toBe('mesh'); if (mesh.type === 'mesh') expect(Math.abs(mesh.volume - mesh.analyticVolume)).toBeLessThanOrEqual(mesh.volumeErrorBound);
  });
});
