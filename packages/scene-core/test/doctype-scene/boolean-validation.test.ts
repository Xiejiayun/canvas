import { describe, expect, it } from 'vitest';
import { validateBooleanMesh } from '../../src/boolean-validation.js';
import { SceneError, type Vec3 } from '../../src/types.js';

type Mesh = { positions: number[]; indices: number[] };
const box = (min: Vec3 = [0, 0, 0], max: Vec3 = [1, 1, 1]): Mesh => ({
  positions: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].flatMap(point => point.map((value, axis) => value ? max[axis]! : min[axis]!)),
  indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7],
});
function combine(...meshes: Mesh[]): Mesh {
  const positions: number[] = [], indices: number[] = [];
  for (const mesh of meshes) { const offset = positions.length / 3; positions.push(...mesh.positions); indices.push(...mesh.indices.map(index => index + offset)); }
  return { positions, indices };
}
function invert(mesh: Mesh): Mesh { return { positions: [...mesh.positions], indices: mesh.indices.map((_, index) => mesh.indices[index - index % 3 + (index % 3 === 0 ? 0 : 3 - index % 3)]!) }; }
function validate(mesh: Mesh) { let work = 0; return validateBooleanMesh(mesh.positions, mesh.indices, count => { work += count; if (work > 5_000_000) throw new Error('test budget exhausted'); }); }
function rejects(mesh: Mesh, pattern?: RegExp): void {
  const before = structuredClone(mesh);
  expect(() => validate(mesh)).toThrow(SceneError);
  if (pattern) expect(() => validate(mesh)).toThrow(pattern);
  expect(mesh).toEqual(before);
}

describe('Boolean mesh boundary validation', () => {
  it('measures a box independently of its index layout, without changing its input', () => {
    const mesh = box([0, 0, 0], [2, 3, 4]), before = structuredClone(mesh), result = validate(mesh);
    expect(result).toEqual({ volume: 24, area: 52, bounds: { min: [0, 0, 0], max: [2, 3, 4] }, components: [{ volume: 24, depth: 0, triangleCount: 12 }] });
    expect(mesh).toEqual(before);
    const splitVertices = { positions: mesh.indices.flatMap(id => mesh.positions.slice(3 * id, 3 * id + 3)), indices: mesh.indices.map((_, index) => index) };
    expect(validate(splitVertices)).toEqual(result);
  });

  it('accepts separate solids, an enclosed cavity, and an island inside that cavity', () => {
    const mesh = combine(box([0, 0, 0], [10, 10, 10]), invert(box([1, 1, 1], [9, 9, 9])), box([3, 3, 3], [7, 7, 7]), box([20, 0, 0], [22, 2, 2]));
    const result = validate(mesh);
    expect(result.volume).toBe(1000 - 512 + 64 + 8);
    expect(result.components.map(component => [component.depth, component.volume])).toEqual([[0, 1000], [1, -512], [2, 64], [0, 8]]);
  });

  it.each([1e-6, 1, 1000])('uses the input length unit consistently at scale %s', scale => {
    const mesh = box([0, 0, 0], [2 * scale, 3 * scale, 4 * scale]), result = validate(mesh);
    expect(result.volume / scale ** 3).toBeCloseTo(24, 10); expect(result.area / scale ** 2).toBeCloseTo(52, 10);
  });

  it('integrates relative to a local reference even far from the origin', () => {
    const result = validate(box([1e9, -1e9, 1e9], [1e9 + 2, -1e9 + 3, 1e9 + 4]));
    expect(result.volume).toBe(24); expect(result.area).toBe(52);
  });

  it('accepts an oblique affine box with analytic determinant volume', () => {
    const mesh = box();
    for (let index = 0; index < mesh.positions.length; index += 3) {
      const [x, y, z] = mesh.positions.slice(index, index + 3) as Vec3;
      mesh.positions.splice(index, 3, 3 * x + y, x + 2 * y + z, y + 2 * z);
    }
    expect(validate(mesh).volume).toBeCloseTo(7, 12);
  });

  it.each([15, 30, 45, 77])('accepts a %s degree rotated box before and after Float32 quantization', degrees => {
    const mesh = box([0, 0, 0], [2, 3, 4]), angle = degrees * Math.PI / 180;
    for (let index = 0; index < mesh.positions.length; index += 3) {
      const [x, y, z] = mesh.positions.slice(index, index + 3) as Vec3;
      const a = x * Math.cos(angle) - y * Math.sin(angle), b = x * Math.sin(angle) + y * Math.cos(angle);
      mesh.positions.splice(index, 3, a + 10, b * Math.cos(0.37) - z * Math.sin(0.37) - 20, b * Math.sin(0.37) + z * Math.cos(0.37) + 30);
    }
    expect(validate(mesh).volume).toBeCloseTo(24, 10);
    expect(validate({ ...mesh, positions: Array.from(new Float32Array(mesh.positions)) }).volume).toBeCloseTo(24, 4);
  });

  it('ignores unused finite positions when computing bounds', () => {
    const mesh = box(); mesh.positions.push(1e20, 1e20, 1e20); expect(validate(mesh).bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite coordinate %s', value => { const mesh = box(); mesh.positions[0] = value; rejects(mesh, /finite/); });
  it.each([-1, 8, 0.5, NaN, Infinity])('rejects invalid index %s', value => { const mesh = box(); mesh.indices[0] = value; rejects(mesh, /index/); });

  it('rejects incomplete data, collapsed triangles, missing faces and flipped individual faces', () => {
    rejects({ positions: [0, 0, 0], indices: [] });
    const collapsed = box(); collapsed.indices[1] = collapsed.indices[0]!; rejects(collapsed, /degenerate/);
    const open = box(); open.indices.splice(0, 3); rejects(open, /two oppositely/);
    const flipped = box(); [flipped.indices[1], flipped.indices[2]] = [flipped.indices[2]!, flipped.indices[1]!]; rejects(flipped, /two oppositely/);
  });

  it('rejects duplicate faces and duplicated entire shells even under separate vertex indices', () => {
    rejects(combine(box(), box()), /duplicate/);
    const duplicate = box(); duplicate.indices.push(...duplicate.indices.slice(0, 3)); rejects(duplicate, /duplicate|more than two/);
  });

  it('rejects geometric edges with more than two faces and disconnected vertex links', () => {
    rejects(combine(box(), box([1, 1, 0], [2, 2, 1])), /more than two/);
    rejects(combine(box(), box([1, 1, 1], [2, 2, 2])), /disconnected fans/);
  });

  it('rejects intersecting closed shells, including coplanar overlap and tangential face contact', () => {
    rejects(combine(box(), box([0.5, 0.25, 0.25], [1.5, 1.25, 1.25])), /intersect|overlap|cross/);
    rejects(combine(box(), box([0.5, 0, 0], [1.5, 1, 1])), /overlap|cross|more than two/);
    rejects(combine(box(), box([1, 0.25, 0.25], [2, 0.75, 0.75])), /overlap|touch|cross/);
  });

  it('rejects self-intersecting triangles that also share a vertex in a connected manifold', () => {
    const mesh: Mesh = {
      positions: [1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0, 0, 0, 1, 2, 0, 0.5],
      indices: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 1, 0, 5, 2, 1, 5, 3, 2, 5, 0, 3, 5],
    };
    rejects(mesh, /beyond their common vertex/);
  });

  it('rejects inward outer shells and incorrectly oriented nested shells individually', () => {
    rejects(invert(box()), /orientation/);
    rejects(combine(box([0, 0, 0], [10, 10, 10]), box([2, 2, 2], [3, 3, 3])), /orientation/);
    rejects(combine(box([0, 0, 0], [10, 10, 10]), invert(box([20, 0, 0], [21, 1, 1]))), /orientation/);
    rejects(combine(box([0, 0, 0], [10, 10, 10]), invert(box([1, 1, 1], [9, 9, 9])), invert(box([3, 3, 3], [7, 7, 7]))), /orientation/);
  });

  it('rejects numerically inseparable surfaces while accepting a clear gap', () => {
    rejects(combine(box(), box([1 + 1e-11, 0.25, 0.25], [2, 0.75, 0.75])), /overlap|touch|inseparable/);
    expect(validate(combine(box(), box([1 + 1e-6, 0.25, 0.25], [2, 0.75, 0.75]))).components).toHaveLength(2);
    rejects(box([0, 0, 0], [1, 1, 1e-12]), /thin/);
  });

  it('validates Float32 coordinates separately and detects collapsed vertices or closed gaps', () => {
    const regular = box([0.1, 0.2, 0.3], [1.1, 1.2, 1.3]);
    expect(validate({ ...regular, positions: Array.from(new Float32Array(regular.positions)) }).volume).toBeCloseTo(1, 6);
    const collapsed = box([1e9, 1e9, 1e9], [1e9 + 1, 1e9 + 1, 1e9 + 1]);
    expect(validate(collapsed).volume).toBe(1); rejects({ ...collapsed, positions: Array.from(new Float32Array(collapsed.positions)) });
    const gap = combine(box([100, 0, 0], [101, 1, 1]), box([101 + 1e-6, 0.25, 0.25], [102, 0.75, 0.75]));
    expect(validate(gap).components).toHaveLength(2); rejects({ ...gap, positions: Array.from(new Float32Array(gap.positions)) });
  });

  it('charges broad phase, topology and containment to the caller budget before growth', () => {
    const mesh = combine(box(), box([2, 2, 2], [3, 3, 3])), before = structuredClone(mesh), phases = new Set<string>(); let work = 0;
    validateBooleanMesh(mesh.positions, mesh.indices, (count, phase) => { expect(Number.isSafeInteger(count) && count > 0).toBe(true); work += count; phases.add(phase!); });
    expect(work).toBeGreaterThan(mesh.indices.length);
    for (const phase of ['mesh validation allocation', 'vertex link traversal', 'broad phase comparison', 'shell integration', 'shell solid angle']) expect(phases.has(phase)).toBe(true);
    for (const threshold of [0, Math.floor(work / 2), work - 1]) {
      let spent = 0; const failure = new Error('shared graph budget exhausted');
      expect(() => validateBooleanMesh(mesh.positions, mesh.indices, count => { spent += count; if (spent > threshold) throw failure; })).toThrow(failure);
      expect(mesh).toEqual(before);
    }
  });
});
