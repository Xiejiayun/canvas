import { describe, expect, it } from 'vitest';
import { analyzeInterference, createEmptyDocument, identityTransform, type Vec3 } from '@societas/scene-core';
import { aid, assemblyFixture, assemblyIds } from './assembly-fixtures.js';

describe('certified material proximity', () => {
  it('checks all 120 pairs of 16 simple boxes within the shared default budget', async () => {
    const document = createEmptyDocument(), material = aid(100), nodeIds: string[] = [];
    document.scene.materials[material] = { name: 'Material', type: 'standard', baseColor: '#777777', roughness: 0.5, metalness: 0 };
    for (let index = 0; index < 16; index++) {
      const id = aid(index + 1); nodeIds.push(id);
      document.scene.nodes[id] = {
        kind: 'primitive', name: `Box ${index}`, parentId: null, order: index, visible: true, locked: false, materialId: material,
        geometry: { type: 'box', width: .01, height: .01, depth: .01 },
        transform: { ...identityTransform(), position: [index % 4 * .015, 0, Math.floor(index / 4) * .015] },
      };
    }
    const before = structuredClone(document), result = await analyzeInterference(document, { nodeIds });
    expect(result.pairs).toHaveLength(120);
    for (const pair of result.pairs) {
      const i = nodeIds.indexOf(pair.aId), j = nodeIds.indexOf(pair.bId);
      const gapX = Math.max(0, Math.abs(i % 4 - j % 4) * 15 - 10);
      const gapZ = Math.max(0, Math.abs(Math.floor(i / 4) - Math.floor(j / 4)) * 15 - 10);
      expect(pair).toMatchObject({ status: 'separated', method: 'certified-boxes', overlapVolume: 0, clearanceSatisfied: true });
      expect(pair.distance! * 1000).toBeCloseTo(Math.hypot(gapX, gapZ), 10);
      expect(pair.witness).not.toBeNull();
      expect(Math.hypot(...pair.witness!.a.map((value, axis) => value - pair.witness!.b[axis]!))).toBeCloseTo(pair.distance!, 12);
      for (const [id, point] of [[pair.aId, pair.witness!.a], [pair.bId, pair.witness!.b]] as [string, Vec3][]) {
        const center = document.scene.nodes[id]!.transform.position;
        expect(point.every((value, axis) => Math.abs(value - center[axis]!) <= .005 + 1e-14)).toBe(true);
        expect(point.some((value, axis) => Math.abs(Math.abs(value - center[axis]!) - .005) < 1e-14)).toBe(true);
      }
    }
    expect(result.limitations.some(value => value.includes('budget_exceeded'))).toBe(false);
    expect(document).toEqual(before);
  });

  it('places Case C nearest witnesses on the actual rail and sleeve hole surfaces', async () => {
    const result = await analyzeInterference(assemblyFixture(), { nodeIds: [assemblyIds.rail, assemblyIds.sleeve], clearance: .0003 });
    const pair = result.pairs[0]!;
    expect(pair).toMatchObject({ status: 'separated', method: 'certified-boxes', overlapVolume: 0, clearanceSatisfied: false });
    expect(pair.distance! * 1000).toBeCloseTo(.2, 10);
    const rail = pair.witness!.a.map(value => value * 1000), sleeve = pair.witness!.b.map(value => value * 1000);
    // Independent case dimensions in millimetres, not the analyzer's decomposition.
    expect(rail[0]).toBeGreaterThanOrEqual(-60); expect(rail[0]).toBeLessThanOrEqual(60);
    expect(rail[1]).toBeGreaterThanOrEqual(-1e-10); expect(rail[1]).toBeLessThanOrEqual(10 + 1e-10);
    expect(Math.abs(rail[2]!)).toBeLessThanOrEqual(5 + 1e-10);
    expect(Math.abs(sleeve[0]!)).toBeLessThanOrEqual(10 + 1e-10);
    const onHole = Math.abs(sleeve[1]! + .2) < 1e-10 || Math.abs(sleeve[1]! - 10.2) < 1e-10 || Math.abs(Math.abs(sleeve[2]!) - 5.2) < 1e-10;
    expect(onHole).toBe(true);
    expect(Math.hypot(...rail.map((value, axis) => value - sleeve[axis]!))).toBeCloseTo(.2, 10);
  });
});
