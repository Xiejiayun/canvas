import { describe, expect, it } from 'vitest';
import {
  applyOperations, compileProfileSolid, createEmptyDocument, createEmptySketchDocument, createEmptySpaceDocument,
  exportNative, exportSceneStl, importNative, prepareSceneGlb, previewSketchExtrusion, resolveNodeGeometry,
  type SolidProfile,
} from '../src/index.js';

const cases: [SolidProfile, number, number][] = [
  [{ type: 'rectangle', width: 2, depth: 1 }, 2, 0],
  [{ type: 'rounded-rectangle', width: 2, depth: 1, cornerRadius: 0.2 }, 2 - (4 - Math.PI) * 0.04, 0],
  [{ type: 'circle', radius: 0.5 }, Math.PI / 4, 0],
  [{ type: 'ring', radius: 0.4, boreRadius: 0.25 }, Math.PI * (0.16 - 0.0625), 1],
  [{ type: 'frame', width: 2, depth: 1, wall: 0.1 }, 2 - 1.8 * 0.8, 1],
  [{ type: 'regular-polygon', radius: 1, sides: 6 }, 1.5 * Math.sqrt(3), 0],
  [{ type: 'polygon', points: [[0, 0], [0, 2], [1, 1], [2, 2], [2, 0]] }, 3, 0],
];

describe('editable profile solids', () => {
  it.each(cases)('preserves the profile, actual voids and closed export for %j', (profile, area, holes) => {
    const height = 0.2;
    const solid = compileProfileSolid({ name: profile.type, profile, height, position: [1, 2, 3] }, 0);
    const preview = previewSketchExtrusion(solid.sketch, height);
    expect(preview.analyticVolume).toBeCloseTo(area * height, 10);
    expect(preview.bounds.min[1]).toBe(0); expect(preview.bounds.max[1]).toBeCloseTo(height);
    expect(solid.sketch.holes).toHaveLength(holes);
    const { document } = applyOperations(createEmptySpaceDocument(), solid.operations);
    expect(resolveNodeGeometry(document, solid.id)).toEqual(preview);
    expect(prepareSceneGlb(document).report).toMatchObject({ certifiedMeshes: 1, uncertifiedNodes: [] });
    expect(exportSceneStl(document).report).toMatchObject({ certifiedMeshes: 1, unit: 'mm', upAxis: 'Z' });
  });

  it('round-trips an editable v3 source without assets or implicit upgrades', async () => {
    const solid = compileProfileSolid({ name: 'Frame', profile: { type: 'frame', width: 1, depth: 0.8, wall: 0.08 }, height: 0.2 }, 0);
    const { document } = applyOperations(createEmptySketchDocument(), solid.operations);
    const restored = await importNative(await exportNative(document, async () => { throw Error('Unexpected asset read'); }));
    expect(restored.document).toEqual(document); expect(restored.assets.size).toBe(0);
    const node = restored.document.scene.nodes[solid.id]!;
    if (node.kind !== 'extrusion') throw Error('Missing native extrusion');
    const changed = applyOperations(document, [{ type: 'setExtrusion', id: solid.id, sketchId: node.sketchId, height: [{ type: 'literal', unit: 'mm', value: 450 }] }]);
    expect(resolveNodeGeometry(changed.document, solid.id)).toMatchObject({ bounds: { max: [0.5, 0.45, 0.4] } });
    expect(() => applyOperations(createEmptyDocument(), solid.operations)).toThrow();
  });

  it('rejects invalid dimensions, unbounded allocation and crossed paths before publication', () => {
    const build = (profile: SolidProfile) => compileProfileSolid({ name: 'Invalid', profile, height: 0.25 }, 0);
    expect(() => build({ type: 'regular-polygon', radius: 1, sides: 9999999 })).toThrow();
    expect(() => build({ type: 'ring', radius: 0.5, boreRadius: 0.5 })).toThrow();
    expect(() => build({ type: 'frame', width: 0.1, depth: 1, wall: 0.1 })).toThrow();
    expect(() => build({ type: 'rounded-rectangle', width: 2, depth: 1, cornerRadius: 0.6 })).toThrow();
    const source = createEmptySpaceDocument(), invalid = build({ type: 'polygon', points: [[0, 0], [1, 1], [0, 1], [1, 0]] });
    expect(() => previewSketchExtrusion(invalid.sketch, 0.25)).toThrow();
    expect(() => applyOperations(source, invalid.operations)).toThrow();
    expect(source).toEqual(createEmptySpaceDocument());
  });
});
