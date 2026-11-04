import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { applyOperations, migrateToSpace, type SceneDocument } from '@societas/scene-core';
import { SceneViewport, releaseSceneResources } from '../src/viewport.js';
import { collectSnapTargets } from '../src/snapping.js';
import { boundsMeasurement, measurePoints, resolveMeasurementPoint } from '../src/measurement.js';
import { assemblyTransformError } from '../src/assembly-transform.js';
import { mechanismFixture, mechanismIds as ids, mechanismMm, radians } from '../../scene-core/test/doctype-scene/mechanism-fixtures.js';

const build = Reflect.get(SceneViewport.prototype, 'build') as (document: SceneDocument) => Promise<Parameters<typeof releaseSceneResources>[0]>;
// Independent analytic corners for the fixture's 40/60 x 2 x 100 mm lid.
function expectedBounds(degrees: number, width: number): Box3 {
  const q = degrees * Math.PI / 180, points: Vector3[] = [];
  for (const x of [-width / 2, width / 2]) for (const y of [-.001, .001]) for (const z of [-.1, 0]) points.push(new Vector3(x, y * Math.cos(q) - z * Math.sin(q), y * Math.sin(q) + z * Math.cos(q)));
  return new Box3().setFromPoints(points);
}

describe.each([9, 10])('Format %i mechanism rendering, snapping and measurement', format => {
  const fixture = (degrees: number) => {
    const document = mechanismFixture({ q: radians(degrees) });
    return format === 10 ? migrateToSpace(document) : document;
  };
  it.each([0, 45, 110])('uses an independently checked Rx(%s degrees) pose for all spatial consumers', async degrees => {
    const document = fixture(degrees), original = structuredClone(document), resources = await build.call({} as SceneViewport, document);
    try {
      const child = resources.objects.get(ids.lid)!, rendered = new Box3().setFromObject(child), snapped = new Box3().setFromPoints(collectSnapTargets(document, new Set()).filter(value => value.nodeId === ids.lid).map(value => value.position)), expected = expectedBounds(degrees, .04);
      for (const bound of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) { expect(rendered[bound][axis]).toBeCloseTo(expected[bound][axis], 7); expect(snapped[bound][axis]).toBeCloseTo(expected[bound][axis], 7); }
      const tip = child.localToWorld(new Vector3(0, 0, -.1)); expect(tip.x).toBeCloseTo(0, 10); expect(tip.y).toBeCloseTo(.1 * Math.sin(radians(degrees)), 10); expect(tip.z).toBeCloseTo(-.1 * Math.cos(radians(degrees)), 10);
      for (const axis of [0, 1, 2] as const) {
        const [start, end] = boundsMeasurement(ids.lid, axis), a = resolveMeasurementPoint(document, start)!, b = resolveMeasurementPoint(document, end)!;
        expect(measurePoints(a, b)!.distance).toBeCloseTo(expected.max.toArray()[axis]! - expected.min.toArray()[axis]!, 7);
      }
      expect(assemblyTransformError(document, ids.base)).not.toBeNull(); expect(assemblyTransformError(document, ids.lid)).not.toBeNull(); expect(document).toEqual(original);
    } finally { releaseSceneResources(resources); }
  });
  it('updates source geometry at the current hinge angle while keeping the relation and authored instance transform', async () => {
    const original = fixture(45), changed = applyOperations(original, [{ type: 'setParameter', id: ids.width, parameter: { name: 'lidWidth', expression: mechanismMm(60) } }]).document;
    const resources = await build.call({} as SceneViewport, changed);
    try {
      const box = new Box3().setFromObject(resources.objects.get(ids.lid)!), expected = expectedBounds(45, .06);
      for (const bound of ['min', 'max'] as const) box[bound].toArray().forEach((value, axis) => expect(value).toBeCloseTo(expected[bound].toArray()[axis]!, 7));
      expect(changed.scene.nodes[ids.lid]).toEqual(original.scene.nodes[ids.lid]); expect('joints' in changed.scene && changed.scene.joints).toEqual(original.scene.joints);
    } finally { releaseSceneResources(resources); }
  });
});
