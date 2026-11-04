import { describe, expect, it } from 'vitest';
import { createEmptyDocument, identityTransform, type SceneDocument } from '@societas/scene-core';
import { boundsMeasurement, measurePoints, resolveMeasurementPoint, type MeasurementPoint } from '../src/measurement.js';

function fixture(): SceneDocument {
  const document = createEmptyDocument();
  const base = { name: 'box', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
  document.scene.nodes['box'] = { ...base, kind: 'primitive', materialId: 'material', geometry: { type: 'box', width: 1, height: 2, depth: 3 } };
  return document;
}

describe('temporary measurements from document coordinates', () => {
  it('computes signed axis distances, Euclidean lengths and zero-length pairs', () => {
    expect(measurePoints([1, 2, 3], [4, -2, 3])).toEqual({ delta: [3, -4, 0], distance: 5 });
    expect(measurePoints([0, 0, 0], [0, 0, 0])).toEqual({ delta: [0, 0, 0], distance: 0 });
    expect(measurePoints([Number.MAX_VALUE, 0, 0], [-Number.MAX_VALUE, 0, 0])).toBeNull();
  });

  it.each([0, 1, 2] as const)('measures box axis %i without changing the source document', axis => {
    const document = fixture(), before = structuredClone(document);
    const [a, b] = boundsMeasurement('box', axis).map(point => resolveMeasurementPoint(document, point)!);
    expect(measurePoints(a!, b!)!.distance).toBe(axis + 1);
    expect(document).toEqual(before);
  });

  it('resolves parent rotation and scale in world axes, then follows parameter edits', () => {
    const document = fixture(), box = document.scene.nodes['box']!;
    document.scene.nodes['group'] = { name: 'group', parentId: null, order: 1, visible: true, locked: false, kind: 'group', transform: { position: [10, 0, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 2, 2] } };
    box.parentId = 'group';
    const [a, b] = boundsMeasurement('group', 0);
    const distance = () => measurePoints(resolveMeasurementPoint(document, a)!, resolveMeasurementPoint(document, b)!)!.distance;
    expect(distance()).toBeCloseTo(4, 5);
    expect(resolveMeasurementPoint(document, { kind: 'bounds', nodeId: 'group', fraction: [0.5, 0.5, 0.5] })).toEqual([10, 0, 0]);
    if (box.kind !== 'primitive' || box.geometry.type !== 'box') throw new Error('Invalid fixture');
    box.geometry.height = 3;
    expect(distance()).toBeCloseTo(6, 5);
  });

  it('keeps fixed world points and invalidates deleted or empty references', () => {
    const document = fixture(), reference: MeasurementPoint = { kind: 'bounds', nodeId: 'box', fraction: [0, 0, 0] };
    const world: MeasurementPoint = { kind: 'world', position: [1, 2, 3] };
    expect(resolveMeasurementPoint(document, reference)).toEqual([-0.5, -1, -1.5]);
    delete document.scene.nodes['box'];
    expect(resolveMeasurementPoint(document, reference)).toBeNull();
    expect(resolveMeasurementPoint(document, world)).toEqual([1, 2, 3]);
    expect(resolveMeasurementPoint(document, null)).toBeNull();
    expect(resolveMeasurementPoint(document, { kind: 'world', position: [NaN, 0, 0] })).toBeNull();
  });
});
