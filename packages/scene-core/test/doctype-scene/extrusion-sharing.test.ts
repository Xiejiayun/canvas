import { describe, expect, it } from 'vitest';
import { applyOperations, encodeSnapshot, evaluateSceneGeometry, measureScene, type ExtrusionNode, type MeshGeometry } from '@societas/scene-core';
import { constrainedPlateFixture, constraintIds } from './constraint-fixtures.js';
import { extrusion, length, rectangle, sid, sketchFixture } from './sketch-fixtures.js';

describe('Extrusion mesh reuse within a single evaluation', () => {
  it('shares equal evaluated heights while keeping node transforms and document data independent', () => {
    const document = sketchFixture(rectangle(false));
    document.scene.nodes[sid(201)] = { ...extrusion(), height: length(0.005, 'm'), transform: { ...extrusion().transform, position: [1, 2, 3] } };
    const before = encodeSnapshot(document), result = evaluateSceneGeometry(document);
    expect(result.geometries[sid(201)]).toBe(result.geometries[sid(200)]);
    expect(result.volumes[sid(201)]).toBeCloseTo(0.08 * 0.04 * 0.005, 12);
    expect(measureScene(document).triangles).toBe(24);
    expect(encodeSnapshot(document)).toEqual(before);
  });

  it('separates heights and source planes and recalculates after mutable source edits', () => {
    const document = sketchFixture(rectangle(false));
    document.scene.nodes[sid(201)] = { ...extrusion(), height: length(10) };
    document.scene.sketches[sid(101)] = { ...rectangle(false), plane: { ...rectangle(false).plane, origin: [0, 0, 1] } };
    document.scene.nodes[sid(202)] = extrusion(sid(101));
    const first = evaluateSceneGeometry(document);
    expect(first.geometries[sid(201)]).not.toBe(first.geometries[sid(200)]);
    expect(first.volumes[sid(201)]).toBeCloseTo(first.volumes[sid(200)]! * 2, 12);
    expect((first.geometries[sid(202)] as MeshGeometry).bounds.min[2]).toBe(1);
    (document.scene.nodes[sid(200)] as ExtrusionNode).height = length(15);
    const second = evaluateSceneGeometry(document);
    expect(second.geometries[sid(200)]).not.toBe(first.geometries[sid(200)]);
    expect(second.volumes[sid(200)]).toBeCloseTo(first.volumes[sid(200)]! * 3, 12);
  });

  it('uses the newly solved constrained source on each parameter edit', () => {
    const document = constrainedPlateFixture(80);
    document.scene.nodes[sid(201)] = extrusion();
    const first = evaluateSceneGeometry(document);
    expect(first.geometries[sid(201)]).toBe(first.geometries[sid(200)]);
    document.scene.parameters[constraintIds.width]!.expression = length(100);
    const second = evaluateSceneGeometry(document);
    const mesh = second.geometries[sid(200)] as MeshGeometry;
    expect(second.geometries[sid(201)]).toBe(mesh);
    expect(mesh).not.toBe(first.geometries[sid(200)]);
    expect(mesh.bounds.max[0] - mesh.bounds.min[0]).toBeCloseTo(0.1, 10);
    expect(mesh.analyticVolume).toBeCloseTo((0.1 * 0.04 - Math.PI * 0.005 ** 2) * 0.005, 12);
  });

  it('charges hidden shared consumers to the cumulative mesh budget and rejects atomically', () => {
    const document = sketchFixture();
    for (let index = 1; index < 63; index++) document.scene.nodes[sid(200 + index)] = { ...extrusion(), visible: false };
    const before = encodeSnapshot(document);
    expect(Object.keys(evaluateSceneGeometry(document).geometries)).toHaveLength(63);
    expect(() => applyOperations(document, [{ type: 'createNode', id: sid(263), node: { ...extrusion(), visible: false } }])).toThrow(/meshTriangles/);
    expect(encodeSnapshot(document)).toEqual(before);
  });
});
