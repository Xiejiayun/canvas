import { exactPlaneSign, validateBooleanMesh } from './boolean-validation.js';
import { cross3, dot3, subtract3 } from './mesh-validation.js';
import { SceneError, type Vec3 } from './types.js';
import type { InterferenceBudget } from './interference-budget.js';
import type { InterferenceStatus } from './interference-types.js';

export interface Bounds { min: Vec3; max: Vec3 }
export interface AnalysisMesh { positions: number[]; indices: number[]; triangles: Triangle[]; bounds: Bounds; tolerance: number; proximityReliable: boolean }
export type Triangle = [Vec3, Vec3, Vec3];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const norm2 = (a: Vec3): number => dot3(a, a);
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export function bounds(points: Vec3[]): Bounds {
  let min0 = Infinity, min1 = Infinity, min2 = Infinity;
  let max0 = -Infinity, max1 = -Infinity, max2 = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p[0] < min0) min0 = p[0]; if (p[0] > max0) max0 = p[0];
    if (p[1] < min1) min1 = p[1]; if (p[1] > max1) max1 = p[1];
    if (p[2] < min2) min2 = p[2]; if (p[2] > max2) max2 = p[2];
  }
  return { min: [min0, min1, min2], max: [max0, max1, max2] };
}
export function boundsDistance(a: Bounds, b: Bounds): number {
  const dx = Math.max(0, b.min[0] - a.max[0], a.min[0] - b.max[0]);
  const dy = Math.max(0, b.min[1] - a.max[1], a.min[1] - b.max[1]);
  const dz = Math.max(0, b.min[2] - a.max[2], a.min[2] - b.max[2]);
  return Math.hypot(dx, dy, dz);
}
function boundsDistanceSq(a: Bounds, b: Bounds): number {
  const dx = b.min[0] > a.max[0] ? b.min[0] - a.max[0] : a.min[0] > b.max[0] ? a.min[0] - b.max[0] : 0;
  const dy = b.min[1] > a.max[1] ? b.min[1] - a.max[1] : a.min[1] > b.max[1] ? a.min[1] - b.max[1] : 0;
  const dz = b.min[2] > a.max[2] ? b.min[2] - a.max[2] : a.min[2] > b.max[2] ? a.min[2] - b.max[2] : 0;
  return dx * dx + dy * dy + dz * dz;
}
function pointBoundsDistanceSq(p: Vec3, b: Bounds): number {
  const dx = p[0] < b.min[0] ? b.min[0] - p[0] : p[0] > b.max[0] ? p[0] - b.max[0] : 0;
  const dy = p[1] < b.min[1] ? b.min[1] - p[1] : p[1] > b.max[1] ? p[1] - b.max[1] : 0;
  const dz = p[2] < b.min[2] ? b.min[2] - p[2] : p[2] > b.max[2] ? p[2] - b.max[2] : 0;
  return dx * dx + dy * dy + dz * dz;
}
export function pointTransform(p: Vec3, matrix: ArrayLike<number>): Vec3 {
  const x = p[0], y = p[1], z = p[2];
  return [
    matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!,
    matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!,
    matrix[2]! * x + matrix[6]! * y + matrix[10]! * z + matrix[14]!,
  ];
}
export function createMesh(positions: number[], indices: number[], matrix: ArrayLike<number>, budget: InterferenceBudget): AnalysisMesh {
  budget.allocate(positions.length * 5 + indices.length * 7);
  const transformed: number[] = [];
  for (let i = 0; i < positions.length; i += 3) { budget.work(16, 'world mesh transformation'); transformed.push(...pointTransform([positions[i]!, positions[i + 1]!, positions[i + 2]!], matrix)); }
  const metrics = validateBooleanMesh(transformed, indices, (amount, phase) => { budget.work(amount, phase); budget.allocate(amount); });
  const triangles: Triangle[] = [];
  for (let i = 0; i < indices.length; i += 3) { budget.work(1); triangles.push(indices.slice(i, i + 3).map(index => transformed.slice(3 * index, 3 * index + 3) as Vec3) as Triangle); }
  const extent = distance(metrics.bounds.min, metrics.bounds.max), coordinate = Math.max(...metrics.bounds.min.map(Math.abs), ...metrics.bounds.max.map(Math.abs)), tolerance = Math.max(extent * 1e-10, coordinate * Number.EPSILON * 64);
  const proximityReliable = triangles.every(([a, b, c]) => {
    budget.work(64, 'face conditioning'); budget.allocate(16);
    const ab = subtract3(b, a), ac = subtract3(c, a), bc = subtract3(c, b), area = Math.hypot(...cross3(ab, ac)), longestSquared = Math.max(norm2(ab), norm2(ac), norm2(bc));
    // Thin faces amplify arithmetic error; do not certify proximity outside this precision domain.
    return longestSquared * Number.EPSILON * 64 * extent / area <= tolerance / 8;
  });
  return { positions: transformed, indices, triangles, bounds: metrics.bounds, tolerance, proximityReliable };
}
export function boxMesh(box: Bounds): { positions: number[]; indices: number[] } {
  return { positions: Array.from({ length: 8 }, (_, i) => [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]]).flat(), indices: [0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6] };
}

function closestSegment(point: Vec3, a: Vec3, b: Vec3): Vec3 {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const denom = dx * dx + dy * dy + dz * dz;
  let parameter = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy + (point[2] - a[2]) * dz) / denom;
  if (parameter < 0) parameter = 0; else if (parameter > 1) parameter = 1;
  return [a[0] + dx * parameter, a[1] + dy * parameter, a[2] + dz * parameter];
}
/** Plane projection plus edge regions avoids cancellation in Gram/Voronoi determinants. */
export function closestTriangle(p: Vec3, [a, b, c]: Triangle): Vec3 {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
  const n2 = nx * nx + ny * ny + nz * nz;
  const factor = -(nx * (p[0] - a[0]) + ny * (p[1] - a[1]) + nz * (p[2] - a[2])) / n2;
  const px = p[0] + nx * factor, py = p[1] + ny * factor, pz = p[2] + nz * factor;
  const an0 = Math.abs(nx), an1 = Math.abs(ny), an2 = Math.abs(nz);
  const drop = an0 >= an1 && an0 >= an2 ? 0 : an1 >= an2 ? 1 : 2;
  const i = (drop + 1) % 3, j = (drop + 2) % 3;
  const proj: Vec3 = [px, py, pz];
  const s0 = (b[i]! - a[i]!) * (proj[j]! - a[j]!) - (b[j]! - a[j]!) * (proj[i]! - a[i]!);
  const s1 = (c[i]! - b[i]!) * (proj[j]! - b[j]!) - (c[j]! - b[j]!) * (proj[i]! - b[i]!);
  const s2 = (a[i]! - c[i]!) * (proj[j]! - c[j]!) - (a[j]! - c[j]!) * (proj[i]! - c[i]!);
  if ((s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0)) return proj;
  const p0 = closestSegment(p, a, b), d0 = distance(p, p0);
  const p1 = closestSegment(p, b, c), d1 = distance(p, p1);
  const p2 = closestSegment(p, c, a), d2 = distance(p, p2);
  if (d0 <= d1 && d0 <= d2) return p0;
  return d1 <= d2 ? p1 : p2;
}
function closestEdges(p: Vec3, q: Vec3, r: Vec3, s: Vec3, tolerance: number): [Vec3, Vec3] | null {
  const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
  const vx = s[0] - r[0], vy = s[1] - r[1], vz = s[2] - r[2];
  const wx = p[0] - r[0], wy = p[1] - r[1], wz = p[2] - r[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  const u2 = ux * ux + uy * uy + uz * uz, v2 = vx * vx + vy * vy + vz * vz;
  const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz));
  const crossError = Math.hypot(Math.abs(uy * vz) + Math.abs(uz * vy), Math.abs(uz * vx) + Math.abs(ux * vz), Math.abs(ux * vy) + Math.abs(uy * vx)) * Number.EPSILON * 64;
  const parallelWithinResolution = (length + crossError) / longest <= tolerance / 16;
  // Only ignore near-parallel convergence when its maximum endpoint displacement
  // fits the resolution. Otherwise an ill-conditioned minimum remains unknown.
  if (!parallelWithinResolution && (length <= crossError || Number.EPSILON * 64 * longest * u2 * v2 / (length * length) > tolerance / 8)) return null;
  let bestA: Vec3 = p, bestB: Vec3 = r, gap = Infinity;
  const candidate = (a: Vec3, b: Vec3) => { const value = distance(a, b); if (value < gap) { bestA = a; bestB = b; gap = value; } };
  candidate(p, closestSegment(p, r, s)); candidate(q, closestSegment(q, r, s)); candidate(closestSegment(r, p, q), r); candidate(closestSegment(s, p, q), s);
  if (!parallelWithinResolution) {
    const denominator = nx * nx + ny * ny + nz * nz;
    const t = ((vy * wz - vz * wy) * nx + (vz * wx - vx * wz) * ny + (vx * wy - vy * wx) * nz) / denominator;
    const z = ((uy * wz - uz * wy) * nx + (uz * wx - ux * wz) * ny + (ux * wy - uy * wx) * nz) / denominator;
    if (!Number.isFinite(t) || !Number.isFinite(z)) return null;
    if (t >= 0 && t <= 1 && z >= 0 && z <= 1) candidate([p[0] + ux * t, p[1] + uy * t, p[2] + uz * t], [r[0] + vx * z, r[1] + vy * z, r[2] + vz * z]);
  }
  return [bestA, bestB];
}
function planeSign(p: Vec3, t: Triangle, budget: InterferenceBudget): number {
  budget.work(32, 'plane side');
  budget.allocate(24);
  const t0 = t[0], t1 = t[1], t2 = t[2];
  const ux = t1[0] - t0[0], uy = t1[1] - t0[1], uz = t1[2] - t0[2];
  const vx = t2[0] - t0[0], vy = t2[1] - t0[1], vz = t2[2] - t0[2];
  const wx = p[0] - t0[0], wy = p[1] - t0[1], wz = p[2] - t0[2];
  const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  const value = cx * wx + cy * wy + cz * wz;
  const bound = (Math.abs(uy * vz) + Math.abs(uz * vy)) * Math.abs(wx) + (Math.abs(uz * vx) + Math.abs(ux * vz)) * Math.abs(wy) + (Math.abs(ux * vy) + Math.abs(uy * vx)) * Math.abs(wz);
  return Math.abs(value) > bound * Number.EPSILON * 32 ? Math.sign(value) : exactPlaneSign(t0, t1, t2, p, (amount, phase) => { budget.work(amount, phase); budget.allocate(amount); });
}
function segmentHit(p: Vec3, q: Vec3, t: Triangle, budget: InterferenceBudget): { point: Vec3; proper: boolean; ambiguous: boolean } | null {
  budget.allocate(48);
  const a = planeSign(p, t, budget), b = planeSign(q, t, budget);
  if (a === b) return null;
  const signs = t.map((vertex, i) => planeSign(t[(i + 1) % 3]!, [p, q, vertex], budget));
  if (signs.some(v => v > 0) && signs.some(v => v < 0)) return null;
  const normal = cross3(subtract3(t[1], t[0]), subtract3(t[2], t[0])), da = dot3(normal, subtract3(p, t[0])), db = dot3(normal, subtract3(q, t[0]));
  const parameter = a === 0 ? 0 : b === 0 ? 1 : da / (da - db);
  if (!Number.isFinite(parameter) || parameter < 0 || parameter > 1) throw new SceneError('geometry_precision', 'Triangle intersection cannot be represented');
  const proper = a * b < 0 && signs.every(v => v !== 0);
  return { point: add(p, scale(subtract3(q, p), parameter)), proper, ambiguous: !proper };
}
/** Positive coplanar overlap with equal outward normals proves shared material. */
function coplanarArea(a: Triangle, b: Triangle, budget: InterferenceBudget): number {
  budget.allocate(64);
  const normal = cross3(subtract3(a[1], a[0]), subtract3(a[2], a[0])), drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs))), axes = [0, 1, 2].filter(v => v !== drop);
  const project = (v: Vec3): [number, number] => [v[axes[0]!]!, v[axes[1]!]!];
  const cross = (p: number[], q: number[], r: number[]) => (q[0]! - p[0]!) * (r[1]! - p[1]!) - (q[1]! - p[1]!) * (r[0]! - p[0]!);
  const clip = b.map(project), orientation = Math.sign(cross(clip[0]!, clip[1]!, clip[2]!)); let polygon = a.map(project);
  for (let edge = 0; edge < 3; edge++) {
    const result: [number, number][] = [], p = clip[edge]!, q = clip[(edge + 1) % 3]!;
    for (let i = 0; i < polygon.length; i++) {
      budget.work(32, 'coplanar overlap'); budget.allocate(4);
      const start = polygon[i]!, end = polygon[(i + 1) % polygon.length]!, ds = cross(p, q, start) * orientation, de = cross(p, q, end) * orientation;
      if (ds >= 0) result.push(start);
      if ((ds < 0 && de > 0) || (ds > 0 && de < 0)) { const t = ds / (ds - de); result.push([start[0] + t * (end[0] - start[0]), start[1] + t * (end[1] - start[1])]); }
    }
    polygon = result;
  }
  let area = 0; for (let i = 1; i + 1 < polygon.length; i++) area += cross(polygon[0]!, polygon[i]!, polygon[i + 1]!);
  return Math.abs(area) / 2;
}
interface MeshBvhNode {
  bounds: Bounds;
  left?: MeshBvhNode;
  right?: MeshBvhNode;
  indices?: number[];
}

function unionBounds(list: Bounds[], indices: number[], start: number, end: number): Bounds {
  let min0 = Infinity, min1 = Infinity, min2 = Infinity;
  let max0 = -Infinity, max1 = -Infinity, max2 = -Infinity;
  for (let i = start; i < end; i++) {
    const b = list[indices[i]!]!;
    if (b.min[0] < min0) min0 = b.min[0]; if (b.max[0] > max0) max0 = b.max[0];
    if (b.min[1] < min1) min1 = b.min[1]; if (b.max[1] > max1) max1 = b.max[1];
    if (b.min[2] < min2) min2 = b.min[2]; if (b.max[2] > max2) max2 = b.max[2];
  }
  return { min: [min0, min1, min2], max: [max0, max1, max2] };
}

function buildBvh(triBounds: Bounds[], indices: number[], start: number, end: number): MeshBvhNode {
  const box = unionBounds(triBounds, indices, start, end);
  const count = end - start;
  if (count <= 4) {
    return { bounds: box, indices: indices.slice(start, end) };
  }
  const ex = box.max[0] - box.min[0], ey = box.max[1] - box.min[1], ez = box.max[2] - box.min[2];
  const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
  const sub = indices.slice(start, end).sort((ia, ib) => {
    const a = triBounds[ia]!, b = triBounds[ib]!;
    return (a.min[axis]! + a.max[axis]!) - (b.min[axis]! + b.max[axis]!);
  });
  for (let i = 0; i < count; i++) indices[start + i] = sub[i]!;
  const mid = start + (count >> 1);
  return {
    bounds: box,
    left: buildBvh(triBounds, indices, start, mid),
    right: buildBvh(triBounds, indices, mid, end),
  };
}

export function pointInMesh(point: Vec3, mesh: AnalysisMesh, budget: InterferenceBudget): 'inside' | 'outside' | 'boundary' | 'unknown' {
  if (!mesh.proximityReliable) return 'unknown';
  if (pointBoundsDistanceSq(point, mesh.bounds) > mesh.tolerance * mesh.tolerance) return 'outside';
  let angle = 0, compensation = 0;
  const px = point[0], py = point[1], pz = point[2];
  const tolSq = mesh.tolerance * mesh.tolerance;
  for (let ti = 0; ti < mesh.triangles.length; ti++) {
    const triangle = mesh.triangles[ti]!;
    budget.work(128, 'solid containment'); budget.allocate(128);
    const v0 = triangle[0], v1 = triangle[1], v2 = triangle[2];
    const minX = Math.min(v0[0], v1[0], v2[0]), maxX = Math.max(v0[0], v1[0], v2[0]);
    const minY = Math.min(v0[1], v1[1], v2[1]), maxY = Math.max(v0[1], v1[1], v2[1]);
    const minZ = Math.min(v0[2], v1[2], v2[2]), maxZ = Math.max(v0[2], v1[2], v2[2]);
    const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
    const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
    const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
    if (dx * dx + dy * dy + dz * dz <= tolSq && distance(point, closestTriangle(point, triangle)) <= mesh.tolerance) return 'boundary';
    let ax = v0[0] - px, ay = v0[1] - py, az = v0[2] - pz;
    const al = 1 / Math.hypot(ax, ay, az); ax *= al; ay *= al; az *= al;
    let bx = v1[0] - px, by = v1[1] - py, bz = v1[2] - pz;
    const bl = 1 / Math.hypot(bx, by, bz); bx *= bl; by *= bl; bz *= bl;
    let cx = v2[0] - px, cy = v2[1] - py, cz = v2[2] - pz;
    const cl = 1 / Math.hypot(cx, cy, cz); cx *= cl; cy *= cl; cz *= cl;
    const num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const den = 1 + (ax * bx + ay * by + az * bz) + (bx * cx + by * cy + bz * cz) + (cx * ax + cy * ay + cz * az);
    const value = 2 * Math.atan2(num, den);
    const adjusted = value - compensation, next = angle + adjusted; compensation = (next - angle) - adjusted; angle = next;
  }
  const winding = angle / (4 * Math.PI);
  return Math.abs(winding - 1) <= 1e-7 ? 'inside' : Math.abs(winding) <= 1e-7 ? 'outside' : 'unknown';
}
export interface MeshPairResult { status: InterferenceStatus; distance: number | null; witness: { a: Vec3; b: Vec3 } | null; reason?: string }
export function meshPair(a: AnalysisMesh, b: AnalysisMesh, budget: InterferenceBudget): MeshPairResult {
  if (!a.proximityReliable || !b.proximityReliable) return { status: 'unknown', distance: null, witness: null, reason: 'Slender mesh faces exceed the supported proximity precision domain' };
  let best = Infinity, witness: MeshPairResult['witness'] = null, touching = false, penetrating = false, ambiguous = false, uncertainDistance = false;
  const tolerance = Math.max(a.tolerance, b.tolerance);
  const candidate = (p: Vec3, q: Vec3) => { const gap = distance(p, q); if (gap < best) { best = gap; witness = { a: p, b: q }; } };
  budget.allocate((a.triangles.length + b.triangles.length) * 40);
  const ab = a.triangles.map(triangle => bounds(triangle)), bb = b.triangles.map(triangle => bounds(triangle));

  const testTrianglePair = (ai: number, bi: number): void => {
    budget.work(1, 'triangle pairs'); budget.allocate(16);
    const bDistSq = boundsDistanceSq(ab[ai]!, bb[bi]!);
    if (Number.isFinite(best)) {
      const threshold = best + tolerance;
      if (bDistSq > threshold * threshold) return;
    }
    budget.allocate(2048); // Prepay the bounded closest-point/edge temporaries; predicates charge separately.
    const ta = a.triangles[ai]!, tb = b.triangles[bi]!;
    if (bDistSq <= tolerance * tolerance) {
      const s0 = planeSign(tb[0], ta, budget), s1 = planeSign(tb[1], ta, budget), s2 = planeSign(tb[2], ta, budget);
      if (s0 === 0 && s1 === 0 && s2 === 0) {
        const area = coplanarArea(ta, tb, budget), na = cross3(subtract3(ta[1], ta[0]), subtract3(ta[2], ta[0])), nb = cross3(subtract3(tb[1], tb[0]), subtract3(tb[2], tb[0]));
        if (area > tolerance * Math.max(distance(ta[0], ta[1]), distance(tb[0], tb[1]))) { touching = true; if (dot3(na, nb) > 0) { penetrating = true; return; } }
      } else {
        for (let edge = 0; edge < 3; edge++) {
          const next = (edge + 1) % 3;
          const hitA = segmentHit(ta[edge]!, ta[next]!, tb, budget);
          if (hitA) { touching = true; ambiguous ||= hitA.ambiguous; candidate(hitA.point, hitA.point); if (hitA.proper) { penetrating = true; return; } }
          const hitB = segmentHit(tb[edge]!, tb[next]!, ta, budget);
          if (hitB) { touching = true; ambiguous ||= hitB.ambiguous; candidate(hitB.point, hitB.point); if (hitB.proper) { penetrating = true; return; } }
        }
      }
    }
    budget.work(512, 'triangle proximity');
    for (let k = 0; k < 3; k++) candidate(ta[k]!, closestTriangle(ta[k]!, tb));
    for (let k = 0; k < 3; k++) candidate(closestTriangle(tb[k]!, ta), tb[k]!);
    for (let i = 0; i < 3; i++) {
      const ai0 = ta[i]!, ai1 = ta[(i + 1) % 3]!;
      for (let j = 0; j < 3; j++) {
        const closest = closestEdges(ai0, ai1, tb[j]!, tb[(j + 1) % 3]!, tolerance);
        if (closest) candidate(closest[0], closest[1]); else uncertainDistance = true;
      }
    }
  };

  // Use BVH dual-tree best-first traversal when triangle pair count warrants it.
  if (a.triangles.length * b.triangles.length <= 256) {
    outer: for (let ai = 0; ai < a.triangles.length; ai++) {
      for (let bi = 0; bi < b.triangles.length; bi++) {
        testTrianglePair(ai, bi);
        if (penetrating) break outer;
      }
    }
  } else {
    const idxA = Array.from({ length: a.triangles.length }, (_, i) => i);
    const idxB = Array.from({ length: b.triangles.length }, (_, i) => i);
    const rootA = buildBvh(ab, idxA, 0, idxA.length);
    const rootB = buildBvh(bb, idxB, 0, idxB.length);
    const traverse = (na: MeshBvhNode, nb: MeshBvhNode): void => {
      if (penetrating) return;
      if (Number.isFinite(best)) {
        const dSq = boundsDistanceSq(na.bounds, nb.bounds);
        const limit = best + tolerance;
        if (dSq > limit * limit) return;
      }
      if (na.indices !== undefined && nb.indices !== undefined) {
        for (let i = 0; i < na.indices.length; i++) {
          for (let j = 0; j < nb.indices.length; j++) {
            testTrianglePair(na.indices[i]!, nb.indices[j]!);
            if (penetrating) return;
          }
        }
        return;
      }
      const splitA = nb.indices !== undefined || (na.indices === undefined && (
        (na.bounds.max[0] - na.bounds.min[0]) + (na.bounds.max[1] - na.bounds.min[1]) + (na.bounds.max[2] - na.bounds.min[2])
        >= (nb.bounds.max[0] - nb.bounds.min[0]) + (nb.bounds.max[1] - nb.bounds.min[1]) + (nb.bounds.max[2] - nb.bounds.min[2])
      ));
      if (splitA) {
        const dLeft = boundsDistanceSq(na.left!.bounds, nb.bounds);
        const dRight = boundsDistanceSq(na.right!.bounds, nb.bounds);
        if (dLeft <= dRight) { traverse(na.left!, nb); traverse(na.right!, nb); }
        else { traverse(na.right!, nb); traverse(na.left!, nb); }
      } else {
        const dLeft = boundsDistanceSq(na.bounds, nb.left!.bounds);
        const dRight = boundsDistanceSq(na.bounds, nb.right!.bounds);
        if (dLeft <= dRight) { traverse(na, nb.left!); traverse(na, nb.right!); }
        else { traverse(na, nb.right!); traverse(na, nb.left!); }
      }
    };
    traverse(rootA, rootB);
  }
  if (!penetrating && boundsDistance(a.bounds, b.bounds) === 0) {
    containment: for (const [source, target] of [[a, b], [b, a]]) {
      const seen = new Set<string>();
      for (const triangle of source!.triangles) {
        budget.allocate(24);
        const centroid = scale(add(add(triangle[0], triangle[1]), triangle[2]), 1 / 3);
        // A face interior can witness containment even when every vertex lies on
        // the other boundary. These finite samples never establish mere contact.
        for (const point of [...triangle, centroid]) {
          budget.work(1); budget.allocate(72); const key = point.join(','); if (seen.has(key)) continue; seen.add(key);
          const state = pointInMesh(point, target!, budget);
          if (state === 'inside') { penetrating = true; break containment; }
          if (state === 'unknown') return { status: 'unknown', distance: null, witness: null, reason: 'Solid containment is numerically indeterminate' };
        }
      }
    }
  }
  if (penetrating) return { status: 'penetrating', distance: 0, witness: best === 0 ? witness : null };
  if (ambiguous) return { status: 'unknown', distance: null, witness: null, reason: 'A noncoplanar intersection lies on mesh boundaries and cannot be classified as mere contact' };
  if (uncertainDistance) return { status: 'unknown', distance: null, witness: null, reason: 'Near-parallel edge proximity exceeds the supported precision domain' };
  // A rounded projection can coincide with an off-plane point. Only exact
  // intersection predicates above establish contact; a zero minimum cannot.
  if (touching) return { status: 'touching', distance: 0, witness };
  if (!Number.isFinite(best) || best <= tolerance) return { status: 'unknown', distance: null, witness: null, reason: 'Surfaces are numerically inseparable' };
  return { status: 'separated', distance: best, witness };
}
