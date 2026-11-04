import { beforeAll, describe, expect, it } from 'vitest';
import {
  analyzeInterference, applyOperations, compileClearanceZone, compileRoom, compileWorkstations, createEmptySpaceDocument,
  encodeSnapshot, evaluateSceneGeometry, identityTransform, INTERFERENCE_LIMITS, migrateToSpace,
  type SceneOperation, type SpaceCompilation, type SpaceDocument, type Vec3,
} from '@societas/scene-core';
import { InterferenceBudget } from '../../src/interference-budget.js';
import { certifyOrthogonalMesh } from '../../src/interference-boxes.js';
import { boxMesh, createMesh, type Bounds } from '../../src/interference-mesh.js';
import { rectangle, sid, sketchFixture } from './sketch-fixtures.js';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const volume = (cells: Bounds[]): number => cells.reduce((sum, cell) => sum + cell.max.reduce((value, coordinate, axis) => value * (coordinate - cell.min[axis]!), 1), 0);
const materialAt = (cells: Bounds[], point: Vec3): boolean => cells.some(cell => point.every((value, axis) => value > cell.min[axis]! && value < cell.max[axis]!));
const edit = (source: SpaceDocument, operations: SceneOperation[]): SpaceDocument => applyOperations(source, operations).document as SpaceDocument;
function parameter(source: SpaceDocument, compilation: SpaceCompilation, key: string, value: number): SceneOperation {
  const id = compilation.parameterIds[key]!; return { type: 'setParameter', id, parameter: { ...source.scene.parameters[id]!, expression: [{ type: 'literal', value, unit: 'm' }] } };
}
function actual(document: SpaceDocument, id: string, budget = new InterferenceBudget()) {
  const geometry = evaluateSceneGeometry(document).geometries[id]!;
  if (geometry.type !== 'mesh') throw new Error('Expected generated mesh');
  return createMesh(geometry.positions, geometry.indices, identity, budget);
}

describe('space orthogonal material analysis', () => {
  let document: SpaceDocument, room: SpaceCompilation, desks: SpaceCompilation, zone: SpaceCompilation;
  beforeAll(() => {
    document = createEmptySpaceDocument(); room = compileRoom(document); document = edit(document, room.operations);
    desks = compileWorkstations(document); document = edit(document, desks.operations);
    zone = compileClearanceZone(document); document = edit(document, zone.operations);
    const materialId = sid(900); document.scene.materials[materialId] = { name: 'Cabinet', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
    document.scene.nodes[sid(901)] = { kind: 'primitive', name: 'Cabinet', parentId: null, order: 0, visible: true, locked: false, geometry: { type: 'box', width: 0.4, height: 1.8, depth: 4 }, materialId, transform: { ...identityTransform(), position: [7.6, 0.9, 3] } };
  }, 15000);

  it('proves complete Case A within existing budgets before and after the documented parameter changes', async () => {
    const ids = [...room.nodeIds, ...desks.nodeIds, ...zone.nodeIds, sid(901)], before = encodeSnapshot(document);
    for (const updated of [false, true]) {
      const current = updated ? edit(document, [parameter(document, room, 'door_width', 1.2), parameter(document, desks, 'desk_width', 1.6)]) : document;
      const report = await analyzeInterference(current, { nodeIds: ids }), pairs = report.pairs.filter(pair => pair.aId === zone.nodeIds[0] || pair.bId === zone.nodeIds[0]);
      expect(report.pairs).toHaveLength(55); expect(report.pairs.every(pair => pair.status !== 'unknown')).toBe(true);
      expect(pairs).toHaveLength(10); expect(pairs.every(pair => pair.clearanceSatisfied && pair.overlapVolume === 0)).toBe(true);
      const walls = pairs.find(pair => pair.aId === room.nodeIds[0] || pair.bId === room.nodeIds[0])!;
      expect(walls.status).toBe('touching'); expect(walls.method).toBe('certified-boxes');
      const desk = pairs.find(pair => pair.aId === desks.nodeIds[0] || pair.bId === desks.nodeIds[0])!;
      expect(desk.status).toBe('separated'); expect(desk.distance).toBeCloseTo(updated ? 0.1 : 0.3, 10);
      for (const key of ['work', 'allocations', 'cells', 'poses'] as const) expect(report.budget[key]).toBeLessThanOrEqual(INTERFERENCE_LIMITS[key]);
    }
    expect(encodeSnapshot(document)).toEqual(before);
  }, 15000);

  it('reports a chair entering the protected volume including a hidden independent chair', async () => {
    const chair = desks.nodeIds[1]!, shifted = edit(document, [{ type: 'translate', id: chair, delta: [1.6, 0, 0], space: 'world' }, { type: 'updateNode', id: chair, patch: { visible: false } }]);
    const result = await analyzeInterference(shifted, { nodeIds: [zone.nodeIds[0]!, chair] });
    expect(result.pairs[0]).toMatchObject({ status: 'penetrating', distance: 0, clearanceSatisfied: false, method: 'certified-boxes' });
    expect(result.pairs[0]!.overlapVolume).toBeCloseTo(0.6 * 1 * 0.6, 10);
  });

  it('decomposes an ordinary extrusion and a wall ring by material, preserving the empty interior', () => {
    const plate = migrateToSpace(sketchFixture(rectangle(false))), plateCells = certifyOrthogonalMesh(actual(plate, sid(200)), new InterferenceBudget());
    expect(volume(plateCells)).toBeCloseTo(0.08 * 0.04 * 0.005, 14);
    expect(materialAt(plateCells, [0.04, 0.02, 0.0025])).toBe(true);
    const wallRing = Object.entries(document.scene.nodes).find(([, node]) => node.name === '墙环构造体')![0];
    const cells = certifyOrthogonalMesh(actual(document, wallRing), new InterferenceBudget());
    expect(volume(cells)).toBeCloseTo((8.24 * 6.24 - 48) * 2.8, 10);
    expect(materialAt(cells, [4, 1, 3])).toBe(false); expect(materialAt(cells, [-0.06, 1, 3])).toBe(true);
    const opened = certifyOrthogonalMesh(actual(document, room.nodeIds[0]!), new InterferenceBudget());
    expect(materialAt(opened, [3.5, 1, -0.06])).toBe(false); expect(materialAt(opened, [3.5, 2.4, -0.06])).toBe(true);
    expect(volume(opened)).toBeCloseTo(9.31728, 10);
  });

  it('preserves a real cavity and disconnected material independently of equal AABBs and volumes', () => {
    const outer = boxMesh({ min: [-2, -2, -2], max: [2, 2, 2] }), cavity = boxMesh({ min: [-1, -1, -1], max: [1, 1, 1] });
    const positions = [...outer.positions, ...cavity.positions], indices = [...outer.indices, ...cavity.indices.map((_, i) => cavity.indices[i - i % 3 + (i % 3 === 0 ? 0 : 3 - i % 3)]! + 8)];
    const cells = certifyOrthogonalMesh(createMesh(positions, indices, identity, new InterferenceBudget()), new InterferenceBudget());
    expect(volume(cells)).toBe(56); expect(materialAt(cells, [0, 0, 0])).toBe(false); expect(materialAt(cells, [1.5, 0, 0])).toBe(true);
    const remote = boxMesh({ min: [4, 4, 4], max: [5, 5, 5] });
    const disconnected = certifyOrthogonalMesh(createMesh([...positions, ...remote.positions], [...indices, ...remote.indices.map(index => index + 16)], identity, new InterferenceBudget()), new InterferenceBudget());
    expect(volume(disconnected)).toBe(57); expect(materialAt(disconnected, [3, 3, 3])).toBe(false); expect(materialAt(disconnected, [4.5, 4.5, 4.5])).toBe(true);
  });

  it('refuses any nonorthogonal boundary without near-axis snapping and keeps the mesh fallback', async () => {
    const data = boxMesh({ min: [0, 0, 0], max: [1, 1, 1] });
    for (const shear of [1e-12, 0.125]) {
      const matrix = [...identity]; matrix[4] = shear;
      const mesh = createMesh(data.positions, data.indices, matrix, new InterferenceBudget());
      expect(() => certifyOrthogonalMesh(mesh, new InterferenceBudget())).toThrow(/nonorthogonal/);
    }
    const skew = rectangle(false); skew.plane.xAxis = [0.6, 0.8, 0]; skew.plane.yAxis = [-0.8, 0.6, 0];
    const source = migrateToSpace(sketchFixture(skew)), boxId = sid(902);
    source.scene.nodes[boxId] = { kind: 'primitive', name: 'Probe', parentId: null, order: 0, visible: true, locked: false, geometry: { type: 'box', width: 0.01, height: 0.01, depth: 0.01 }, materialId: sid(900), transform: { ...identityTransform(), position: [0.2, 0, 0] } };
    expect(() => certifyOrthogonalMesh(actual(source, sid(200)), new InterferenceBudget())).toThrow(/nonorthogonal/);
    const report = await analyzeInterference(source, { nodeIds: [sid(200), boxId] });
    expect(report.pairs[0]!.method).toBe('closed-mesh'); expect(report.pairs[0]!.status).toBe('separated');
  });

  it('retains shared cell, work, allocation and cancellation limits as unknown results', async () => {
    const request = { nodeIds: [room.nodeIds[0]!, zone.nodeIds[0]!] };
    for (const limits of [{ cells: 0 }, { work: 0 }, { allocations: 0 }]) {
      const report = await analyzeInterference(document, request, { limits });
      expect(report.pairs[0]).toMatchObject({ status: 'unknown', distance: null, overlapVolume: null, clearanceSatisfied: null });
      expect(report.pairs[0]!.reason).toMatch(/budget_exceeded/);
    }
    const cancelled = await analyzeInterference(document, request, { shouldStop: () => true });
    expect(cancelled.pairs[0]!.status).toBe('unknown'); expect(cancelled.pairs[0]!.reason).toMatch(/cancelled/);
    const mesh = actual(document, room.nodeIds[0]!);
    expect(() => certifyOrthogonalMesh(mesh, new InterferenceBudget({ limits: { cells: 1 } }))).toThrow(/cells/);
  });
});
