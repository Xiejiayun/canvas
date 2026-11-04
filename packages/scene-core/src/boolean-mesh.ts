import { SceneError, type Vec3 } from './types.js';

/** Native convex BSP fragments in millimetres. Derived only, never persisted. */
export type BooleanPolygons = Vec3[][];
export type BooleanCharge = (kind: 'work' | 'nodes' | 'fragments' | 'vertices' | 'slots', amount: number) => void;
export interface BooleanTriangulation {
  positions: number[]; indices: number[];
  /** Existing vertices are never moved; these bound the added edge/face points. */
  edgeDeviation: number; planeDeviation: number;
}
const fail = (message: string): never => { throw new SceneError('boolean_precision', message); };
const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/**
 * Conform T-junctions by reusing existing exact coordinates, then triangulate
 * each subdivided face about its unsnapped interior mean. Intact triangles stay
 * triangles. No weld, retessellation,
 * projection, grid snapping or display triangle is fed back to the BSP.
 */
export function triangulateBooleanPolygons(polygons: BooleanPolygons, charge: BooleanCharge): BooleanTriangulation {
  if (!polygons.length) throw new SceneError('boolean_empty', 'Boolean result is empty');
  charge('work', polygons.length); charge('slots', polygons.length);
  const vertices: Vec3[] = [], faces: number[][] = [], lookup = new Map<string, number>();
  let coordinate = 1, edgeDeviation = 0, planeDeviation = 0;
  for (const polygon of polygons) {
    if (polygon.length < 3 || polygon.length > 512) fail('Boolean face vertex count is unsupported');
    charge('work', polygon.length); charge('slots', polygon.length);
    const face: number[] = [];
    for (const point of polygon) {
      charge('work', 1);
      for (let axis = 0; axis < 3; axis++) {
        const value = point[axis]!;
        if (!Number.isFinite(value) || Math.abs(value) > 1e6) fail('Boolean coordinates must be finite and within ±1,000,000 mm');
        coordinate = Math.max(coordinate, Math.abs(value));
      }
      const key = `${point[0]},${point[1]},${point[2]}`;
      let index = lookup.get(key);
      if (index === undefined) {
        charge('vertices', 1); charge('slots', 5);
        index = vertices.length; vertices.push(point); lookup.set(key, index);
      }
      face.push(index);
    }
    faces.push(face);
  }
  const tolerance = 128 * Number.EPSILON * coordinate;
  charge('slots', vertices.length * 3);
  const positions: number[] = [], indices: number[] = [];
  for (const point of vertices) { charge('work', 1); positions.push(point[0], point[1], point[2]); }
  for (const face of faces) {
    charge('work', 1); charge('slots', 12);
    const anchor = vertices[face[0]!]!, sum: Vec3 = [0, 0, 0], mean: Vec3 = [...anchor];
    // Area normal about a local anchor remains stable for translated operands.
    for (let i = 0; i < face.length; i++) {
      charge('work', 1); charge('slots', 9);
      const a = difference(vertices[face[i]!]!, anchor), b = difference(vertices[face[(i + 1) % face.length]!]!, anchor), normal = cross(a, b);
      for (let axis = 0; axis < 3; axis++) { sum[axis]! += normal[axis]!; mean[axis]! += a[axis]! / face.length; }
    }
    const magnitude = length(sum);
    if (!Number.isFinite(magnitude) || magnitude <= tolerance * tolerance) fail('Boolean contains a degenerate face');
    charge('slots', 3);
    const normal: Vec3 = [sum[0] / magnitude, sum[1] / magnitude, sum[2] / magnitude];
    for (let i = 0; i < face.length; i++) {
      charge('work', 1); charge('slots', 6);
      const a = vertices[face[i]!]!, edge = difference(vertices[face[(i + 1) % face.length]!]!, a), edgeLength = length(edge);
      if (edgeLength <= 1e-5) fail('Boolean contains a short or duplicate face edge');
      for (const index of face) {
        charge('work', 1); charge('slots', 9);
        const offset = difference(vertices[index]!, a), residual = Math.abs(dot(normal, difference(vertices[index]!, anchor)));
        if (residual > tolerance || dot(cross(edge, offset), normal) < -tolerance * edgeLength) fail('Boolean raw face is nonplanar or nonconvex');
        planeDeviation = Math.max(planeDeviation, residual);
      }
    }
    charge('slots', 3);
    const meanResidual = Math.abs(dot(normal, difference(mean, anchor)));
    if (meanResidual > tolerance) fail('Boolean interior fan point leaves the source face plane');
    planeDeviation = Math.max(planeDeviation, meanResidual);
    const boundary: number[] = [];
    for (let i = 0; i < face.length; i++) {
      charge('work', 1); charge('slots', 6);
      const first = face[i]!, last = face[(i + 1) % face.length]!, a = vertices[first]!, edge = difference(vertices[last]!, a), squaredLength = dot(edge, edge);
      charge('slots', 4);
      const candidates: Array<{ index: number; t: number }> = [{ index: first, t: 0 }, { index: last, t: 1 }];
      for (let index = 0; index < vertices.length; index++) {
        charge('work', 1);
        if (index === first || index === last) continue;
        charge('slots', 6);
        const offset = difference(vertices[index]!, a), t = dot(offset, edge) / squaredLength;
        if (t <= 0 || t >= 1) continue;
        const residual = length(cross(edge, offset)) / Math.sqrt(squaredLength);
        if (residual > tolerance) continue;
        charge('slots', 3);
        const planeResidual = Math.abs(dot(normal, difference(vertices[index]!, anchor)));
        if (planeResidual > tolerance) fail('A Boolean shared edge subdivision is off its face plane');
        edgeDeviation = Math.max(edgeDeviation, residual); planeDeviation = Math.max(planeDeviation, planeResidual);
        charge('slots', 3); candidates.push({ index, t });
      }
      // Bounded insertion sort; comparisons and array growth are explicitly paid.
      for (let at = 1; at < candidates.length; at++) {
        charge('work', 1);
        const value = candidates[at]!; let previous = at - 1;
        while (previous >= 0) {
          charge('work', 1);
          const item = candidates[previous]!;
          if (item.t < value.t || (item.t === value.t && item.index < value.index)) break;
          candidates[previous + 1] = item; previous--;
        }
        candidates[previous + 1] = value;
      }
      for (let part = 0; part < candidates.length - 1; part++) {
        charge('work', 1); charge('slots', 9);
        const p = candidates[part]!, q = candidates[part + 1]!, pa = vertices[p.index]!, pb = vertices[q.index]!;
        if (q.t <= p.t || length(difference(pa, pb)) <= tolerance) fail('Boolean edge subdivision contains ambiguous coincident vertices');
        if (dot(cross(difference(pa, mean), difference(pb, mean)), normal) <= tolerance * tolerance) fail('Boolean fan contains a degenerate or reversed triangle');
        charge('slots', 1); boundary.push(p.index);
      }
    }
    // Existing triangles need no new point or threefold subdivision. Retain the
    // complete shared-edge scan above so a triangle with a T-junction still fans.
    if (boundary.length === 3) {
      charge('slots', 3); indices.push(boundary[0]!, boundary[1]!, boundary[2]!);
    } else {
      charge('vertices', 1); charge('slots', 3);
      const centerIndex = positions.length / 3; positions.push(mean[0], mean[1], mean[2]);
      for (let i = 0; i < boundary.length; i++) {
        charge('work', 1); charge('slots', 3);
        indices.push(centerIndex, boundary[i]!, boundary[(i + 1) % boundary.length]!);
      }
    }
  }
  return { positions, indices, edgeDeviation, planeDeviation };
}
