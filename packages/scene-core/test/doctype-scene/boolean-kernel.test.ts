import { describe, expect, it } from 'vitest';
import { booleanPolygonsFromMesh, computeBoolean, createBooleanBudget, validateBooleanPolygons, withBooleanBudget, type BooleanPolygons } from '../../src/boolean-kernel.js';
import { triangulateBooleanPolygons } from '../../src/boolean-mesh.js';
import type { Vec3 } from '../../src/types.js';

const box = (low: Vec3, high: Vec3): BooleanPolygons => [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]].map(face => face.map(i => [i & 1 ? high[0] : low[0], i & 2 ? high[1] : low[1], i & 4 ? high[2] : low[2]]));
const run = <T>(callback: () => T): T => withBooleanBudget(createBooleanBudget(), callback);
function enclosure(width: number) {
  const outer = box([0, 0, 0], [width, 80, 32]), inner = box([2.5, 2.5, 3], [width - 2.5, 77.5, 33]);
  const hole = box([width / 2 - 10, -1, 10], [width / 2 + 10, 3.5, 18]);
  return computeBoolean('subtract', computeBoolean('subtract', outer, inner).polygons, hole);
}
describe('bounded Boolean kernel adapter', () => {
  it.each([120, 140])('preserves Case B at width %d mm through raw chained differences and Float32 validation', width => {
    const budget = createBooleanBudget(), result = withBooleanBudget(budget, () => enclosure(width));
    expect(result.mesh.volume * 1e9).toBeCloseTo(width * 80 * 32 - (width - 5) * 75 * 29 - 400, 7);
    expect(result.polygons).toHaveLength(26);
    expect(result.mesh.positions).toHaveLength(66 * 3);
    expect(result.mesh.indices).toHaveLength(132 * 3);
    expect(result.mesh.bounds).toEqual({ min: [0, 0, 0], max: [width / 1000, 0.08, 0.032] });
    expect(result.mesh.edgeDeviation).toBe(0); expect(result.mesh.planeDeviation).toBe(0);
    expect(result.mesh.quantizationVolumeDelta).toBeGreaterThan(0);
    expect(result.mesh.quantizationVolumeDelta).toBeLessThan(result.mesh.volume * 1e-5);
    expect(result.mesh.quantizationDisplacement).toBeLessThan(width / 1000 * 1e-6);
    for (const kind of Object.keys(budget.limits) as Array<keyof typeof budget.limits>) expect(budget.used[kind]).toBeLessThan(budget.limits[kind]);
  });
  it('measures the expected 7700 mm³ volume change without changing the saved raw fragments', () => {
    const before = run(() => enclosure(120)), snapshot = JSON.stringify(before.polygons), after = run(() => enclosure(140));
    expect((after.mesh.volume - before.mesh.volume) * 1e9).toBeCloseTo(7700, 7);
    expect(JSON.stringify(before.polygons)).toBe(snapshot);
    expect(run(() => enclosure(120))).toEqual(before);
  });
  it.each([['union', 1500], ['subtract', 500], ['intersect', 500]] as const)('computes %s as measured mesh geometry', (operation, expected) => {
    const result = run(() => computeBoolean(operation, box([0, 0, 0], [10, 10, 10]), box([5, 0, 0], [15, 10, 10])));
    expect(result.mesh.volume * 1e9).toBeCloseTo(expected, 8);
    expect(result.mesh).not.toHaveProperty('analyticVolume');
  });
  it('supports disjoint closed union shells', () => {
    const result = run(() => computeBoolean('union', box([0, 0, 0], [10, 10, 10]), box([15, 0, 0], [25, 10, 10])));
    expect(result.mesh.volume * 1e9).toBeCloseTo(2000, 8);
  });
  it.each([15, 30, 45])('validates %d degree source rotation and a fully contained intersection without welding', degrees => {
    const angle = degrees * Math.PI / 180;
    const rotated = box([-5, -5, -5], [5, 5, 5]).map(face => face.map(([x, y, z]): Vec3 => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z]));
    expect(run(() => validateBooleanPolygons(rotated)).volume * 1e9).toBeCloseTo(1000, 8);
    const result = run(() => computeBoolean('intersect', box([-10, -10, -10], [10, 10, 10]), rotated));
    expect(result.mesh.volume * 1e9).toBeCloseTo(1000, 8);
  });
  it('explicitly rejects an intersecting 45 degree case with numerically inconsistent fragment vertices', () => {
    const angle = Math.PI / 4, source = box([-5, -5, -5], [5, 5, 5]);
    const rotated = source.map(face => face.map(([x, y, z]): Vec3 => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z]));
    const saved = JSON.stringify(rotated);
    expect(() => run(() => computeBoolean('intersect', source, rotated))).toThrow(expect.objectContaining({ code: 'boolean_precision' }));
    expect(JSON.stringify(rotated)).toBe(saved);
  });
  it.each(['subtract', 'intersect'] as const)('rejects empty %s results explicitly', operation => {
    const right = operation === 'subtract' ? box([-1, -1, -1], [11, 11, 11]) : box([15, 0, 0], [25, 10, 10]);
    expect(() => run(() => computeBoolean(operation, box([0, 0, 0], [10, 10, 10]), right))).toThrow(expect.objectContaining({ code: 'boolean_empty' }));
  });
  it.each([1e-6, 5e-6])('rejects a near-coplanar %d mm cut that the upstream tolerance would silently remove', depth => {
    const original = box([0, 0, 0], [2, 2, 2]), saved = JSON.stringify(original);
    expect(() => run(() => computeBoolean('subtract', original, box([2 - depth, 0, 0], [4 - depth, 2, 2])))).toThrow(expect.objectContaining({ code: 'boolean_precision' }));
    expect(JSON.stringify(original)).toBe(saved);
  });
  it('accepts a cut above the kernel separation boundary', () => {
    const result = run(() => computeBoolean('subtract', box([0, 0, 0], [2, 2, 2]), box([2 - 1.1e-5, 0, 0], [4 - 1.1e-5, 2, 2])));
    expect(result.mesh.volume * 1e9).toBeCloseTo(8 - 4.4e-5, 9);
  });
  it('converts an indexed metre mesh to native millimetre triangles without reducing precision', () => {
    const source = run(() => validateBooleanPolygons(box([0, 0, 0], [120, 80, 32])));
    const polygons = run(() => booleanPolygonsFromMesh(source.positions, source.indices));
    const result = run(() => computeBoolean('intersect', polygons, box([0, 0, 0], [60, 80, 32])));
    expect(result.mesh.volume * 1e9).toBeCloseTo(60 * 80 * 32, 7);
    expect(Math.max(...polygons.flat().map(point => point[0]))).toBe(120);
  });
  it('rejects an open source before entering BSP', () => {
    expect(() => run(() => booleanPolygonsFromMesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]))).toThrow();
  });
  it('rejects an invalid coordinate range and Float32 collapse at large translations', () => {
    expect(() => run(() => validateBooleanPolygons(box([1e6, 0, 0], [1e6 + 1, 1, 1])))).toThrow(expect.objectContaining({ code: 'boolean_precision' }));
    expect(() => run(() => validateBooleanPolygons(box([1e6 - 0.001, 0, 0], [1e6, 0.001, 0.001])))).toThrow();
  });
  it.each(['work', 'nodes', 'fragments', 'vertices', 'slots'] as const)('enforces a shared nonzero %s limit and recovers after failure', kind => {
    const budget = createBooleanBudget({ [kind]: 10 });
    expect(() => withBooleanBudget(budget, () => enclosure(120))).toThrow(expect.objectContaining({ code: 'budget_exceeded' }));
    expect(budget.used[kind]).toBeLessThanOrEqual(budget.limits[kind]);
    expect(run(() => enclosure(120)).mesh.volume * 1e9).toBeCloseTo(56675, 7);
  });
  it('reserves one budget cumulatively across repeated operations', () => {
    const budget = createBooleanBudget(); withBooleanBudget(budget, () => enclosure(120));
    budget.limits.work = budget.used.work + 10;
    expect(() => withBooleanBudget(budget, () => enclosure(120))).toThrow(expect.objectContaining({ code: 'budget_exceeded' }));
  });
  it('bounds high-fragment conversion before growing an unbounded shared-edge scan', () => {
    const polygons = Array.from({ length: 256 }, (_, i) => box([i * 3, 0, 0], [i * 3 + 1, 1, 1])).flat();
    const saved = JSON.stringify(polygons), budget = createBooleanBudget({ work: 20_000 });
    expect(() => withBooleanBudget(budget, () => validateBooleanPolygons(polygons))).toThrow(expect.objectContaining({ code: 'budget_exceeded' }));
    expect(budget.used.work).toBeLessThanOrEqual(budget.limits.work); expect(JSON.stringify(polygons)).toBe(saved);
  });
});

describe('unsnapped shared-edge triangulation', () => {
  it('retains existing triangles without introducing redundant vertices or faces', () => {
    const polygons: BooleanPolygons = [[[0, 0, 0], [2, 0, 0], [0, 2, 0]], [[2, 0, 0], [2, 2, 0], [0, 2, 0]]];
    const result = triangulateBooleanPolygons(polygons, () => {});
    expect(result.positions).toEqual([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]);
    expect(result.indices).toEqual([0, 1, 2, 1, 3, 2]);
  });
  it('still subdivides a triangle when another exact vertex lies on its shared edge', () => {
    const polygons: BooleanPolygons = [[[0, 0, 0], [2, 0, 0], [0, 2, 0]], [[1, 0, 0], [0, 0, 0], [0, -1, 0]]];
    const result = triangulateBooleanPolygons(polygons, () => {});
    expect(result.positions).toHaveLength(6 * 3);
    expect(result.indices).toEqual([5, 0, 3, 5, 3, 1, 5, 1, 2, 5, 2, 0, 3, 0, 4]);
    expect(result.edgeDeviation).toBe(0); expect(result.planeDeviation).toBe(0);
  });
  it('retains every exact input coordinate and bounds edge/plane arithmetic residual', () => {
    const polygons: BooleanPolygons = [[[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], [[1, 0, 0], [1, -1, 0], [2, -1, 0], [2, 0, 0]]];
    const result = triangulateBooleanPolygons(polygons, () => {}), coordinates = new Set<string>();
    for (let i = 0; i < result.positions.length; i += 3) coordinates.add(result.positions.slice(i, i + 3).join(','));
    for (const polygon of polygons) for (const point of polygon) expect(coordinates.has(point.join(','))).toBe(true);
    expect(result.edgeDeviation).toBe(0); expect(result.planeDeviation).toBe(0);
    expect(result.indices).toHaveLength(9 * 3);
  });
  it('rejects nonconvex or nonplanar faces instead of repairing them', () => {
    expect(() => triangulateBooleanPolygons([[[0, 0, 0], [2, 0, 0], [1, 0.5, 0], [2, 2, 0], [0, 2, 0]]], () => {})).toThrow();
    expect(() => triangulateBooleanPolygons([[[0, 0, 0], [2, 0, 0], [2, 2, 1e-6], [0, 2, 0]]], () => {})).toThrow();
  });
});
