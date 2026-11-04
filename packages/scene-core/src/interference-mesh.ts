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
export const distance = (a: Vec3, b: Vec3): number => Math.hypot(...subtract3(a, b));
export function bounds(points: Vec3[]): Bounds {
  return { min: [0, 1, 2].map(axis => Math.min(...points.map(p => p[axis]!))) as Vec3, max: [0, 1, 2].map(axis => Math.max(...points.map(p => p[axis]!))) as Vec3 };
}
export function boundsDistance(a: Bounds, b: Bounds): number { return Math.hypot(...[0, 1, 2].map(i => Math.max(0, b.min[i]! - a.max[i]!, a.min[i]! - b.max[i]!))); }
export function pointTransform(p: Vec3, matrix: ArrayLike<number>): Vec3 {
  return [0, 1, 2].map(row => matrix[row]! * p[0] + matrix[4 + row]! * p[1] + matrix[8 + row]! * p[2] + matrix[12 + row]!) as Vec3;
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
  const direction = subtract3(b, a), parameter = Math.min(1, Math.max(0, dot3(subtract3(point, a), direction) / norm2(direction)));
  return add(a, scale(direction, parameter));
}
/** Plane projection plus edge regions avoids cancellation in Gram/Voronoi determinants. */
export function closestTriangle(p: Vec3, [a, b, c]: Triangle): Vec3 {
  const normal = cross3(subtract3(b, a), subtract3(c, a)), projected = add(p, scale(normal, -dot3(normal, subtract3(p, a)) / norm2(normal)));
  const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs))), i = (drop + 1) % 3, j = (drop + 2) % 3;
  const side = (u: Vec3, v: Vec3) => (v[i]! - u[i]!) * (projected[j]! - u[j]!) - (v[j]! - u[j]!) * (projected[i]! - u[i]!);
  const signs = [side(a, b), side(b, c), side(c, a)];
  if (signs.every(value => value >= 0) || signs.every(value => value <= 0)) return projected;
  let best = a, gap = Infinity;
  for (const [u, v] of [[a, b], [b, c], [c, a]]) { const point = closestSegment(p, u!, v!), candidate = distance(p, point); if (candidate < gap) { best = point; gap = candidate; } }
  return best;
}
function closestEdges(p: Vec3, q: Vec3, r: Vec3, s: Vec3, tolerance: number): [Vec3, Vec3] | null {
  const u = subtract3(q, p), v = subtract3(s, r), w = subtract3(p, r), normal = cross3(u, v), length = Math.hypot(...normal), longest = Math.max(Math.hypot(...u), Math.hypot(...v));
  const crossError = Math.hypot(Math.abs(u[1] * v[2]) + Math.abs(u[2] * v[1]), Math.abs(u[2] * v[0]) + Math.abs(u[0] * v[2]), Math.abs(u[0] * v[1]) + Math.abs(u[1] * v[0])) * Number.EPSILON * 64;
  const parallelWithinResolution = (length + crossError) / longest <= tolerance / 16;
  // Only ignore near-parallel convergence when its maximum endpoint displacement
  // fits the resolution. Otherwise an ill-conditioned minimum remains unknown.
  if (!parallelWithinResolution && (length <= crossError || Number.EPSILON * 64 * longest * norm2(u) * norm2(v) / (length * length) > tolerance / 8)) return null;
  let best: [Vec3, Vec3] = [p, r], gap = Infinity;
  const candidate = (a: Vec3, b: Vec3) => { const value = distance(a, b); if (value < gap) { best = [a, b]; gap = value; } };
  candidate(p, closestSegment(p, r, s)); candidate(q, closestSegment(q, r, s)); candidate(closestSegment(r, p, q), r); candidate(closestSegment(s, p, q), s);
  if (!parallelWithinResolution) {
    const denominator = norm2(normal), t = dot3(cross3(v, w), normal) / denominator, z = dot3(cross3(u, w), normal) / denominator;
    if (!Number.isFinite(t) || !Number.isFinite(z)) return null;
    if (t >= 0 && t <= 1 && z >= 0 && z <= 1) candidate(add(p, scale(u, t)), add(r, scale(v, z)));
  }
  return best;
}
function planeSign(p: Vec3, t: Triangle, budget: InterferenceBudget): number {
  budget.work(32, 'plane side');
  budget.allocate(24);
  const u = subtract3(t[1], t[0]), v = subtract3(t[2], t[0]), w = subtract3(p, t[0]), value = dot3(cross3(u, v), w);
  const bound = (Math.abs(u[1] * v[2]) + Math.abs(u[2] * v[1])) * Math.abs(w[0]) + (Math.abs(u[2] * v[0]) + Math.abs(u[0] * v[2])) * Math.abs(w[1]) + (Math.abs(u[0] * v[1]) + Math.abs(u[1] * v[0])) * Math.abs(w[2]);
  return Math.abs(value) > bound * Number.EPSILON * 32 ? Math.sign(value) : exactPlaneSign(...t, p, (amount, phase) => { budget.work(amount, phase); budget.allocate(amount); });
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
export function pointInMesh(point: Vec3, mesh: AnalysisMesh, budget: InterferenceBudget): 'inside' | 'outside' | 'boundary' | 'unknown' {
  if (!mesh.proximityReliable) return 'unknown';
  let angle = 0, compensation = 0;
  for (const triangle of mesh.triangles) {
    budget.work(128, 'solid containment'); budget.allocate(128);
    if (distance(point, closestTriangle(point, triangle)) <= mesh.tolerance) return 'boundary';
    const directions = triangle.map(vertex => { const vector = subtract3(vertex, point); return scale(vector, 1 / Math.hypot(...vector)); }) as Triangle;
    const [a, b, c] = directions, value = 2 * Math.atan2(dot3(a, cross3(b, c)), 1 + dot3(a, b) + dot3(b, c) + dot3(c, a));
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
  outer: for (let ai = 0; ai < a.triangles.length; ai++) for (let bi = 0; bi < b.triangles.length; bi++) {
    budget.work(1, 'triangle pairs'); budget.allocate(16);
    if (boundsDistance(ab[ai]!, bb[bi]!) > best + tolerance) continue;
    budget.allocate(2048); // Prepay the bounded closest-point/edge temporaries; predicates charge separately.
    const ta = a.triangles[ai]!, tb = b.triangles[bi]!;
    if (boundsDistance(ab[ai]!, bb[bi]!) <= tolerance) {
      const signs = tb.map(p => planeSign(p, ta, budget));
      if (signs.every(sign => sign === 0)) {
        const area = coplanarArea(ta, tb, budget), na = cross3(subtract3(ta[1], ta[0]), subtract3(ta[2], ta[0])), nb = cross3(subtract3(tb[1], tb[0]), subtract3(tb[2], tb[0]));
        if (area > tolerance * Math.max(distance(ta[0], ta[1]), distance(tb[0], tb[1]))) { touching = true; if (dot3(na, nb) > 0) { penetrating = true; break outer; } }
      } else {
        for (let edge = 0; edge < 3; edge++) {
          const hitA = segmentHit(ta[edge]!, ta[(edge + 1) % 3]!, tb, budget), hitB = segmentHit(tb[edge]!, tb[(edge + 1) % 3]!, ta, budget);
          for (const hit of [hitA, hitB]) if (hit) { touching = true; ambiguous ||= hit.ambiguous; candidate(hit.point, hit.point); if (hit.proper) { penetrating = true; break outer; } }
        }
      }
    }
    budget.work(512, 'triangle proximity');
    for (const point of ta) candidate(point, closestTriangle(point, tb));
    for (const point of tb) candidate(closestTriangle(point, ta), point);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const closest = closestEdges(ta[i]!, ta[(i + 1) % 3]!, tb[j]!, tb[(j + 1) % 3]!, tolerance);
      if (closest) candidate(...closest); else uncertainDistance = true;
    }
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
