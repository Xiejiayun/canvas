import { SceneError, type Vec3 } from './types.js';

type Consume = (work: number, phase?: string) => void;
type Bounds = { min: Vec3; max: Vec3 };
type Triangle = { ids: [number, number, number]; normal: Vec3; planeTolerance: number; bounds: Bounds; twiceArea: number };
type Component = { faces: number[]; volume: number; depth: number };
type Point2 = [number, number];

export interface BooleanMeshMetrics {
  /** Metrics use the input coordinate unit, squared for area and cubed for volume. */
  volume: number;
  area: number;
  bounds: Bounds;
  components: { volume: number; depth: number; triangleCount: number }[];
}

function invalid(message: string): never { throw new SceneError('invalid_boolean_mesh', message); }
function imprecise(message: string): never { throw new SceneError('geometry_precision', message); }
function emptyBounds(): Bounds { return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; }
function extend(bounds: Bounds, point: Vec3): void {
  const x = point[0]!, y = point[1]!, z = point[2]!;
  if (x < bounds.min[0]!) bounds.min[0] = x;
  if (x > bounds.max[0]!) bounds.max[0] = x;
  if (y < bounds.min[1]!) bounds.min[1] = y;
  if (y > bounds.max[1]!) bounds.max[1] = y;
  if (z < bounds.min[2]!) bounds.min[2] = z;
  if (z > bounds.max[2]!) bounds.max[2] = z;
}
function sum(): { value: number; add: (value: number) => void } {
  let correction = 0;
  return { value: 0, add(value) { const adjusted = value - correction, next = this.value + adjusted; correction = (next - this.value) - adjusted; this.value = next; } };
}
function project(point: Vec3, drop: number): Point2 {
  return drop === 0 ? [point[1], point[2]] : drop === 1 ? [point[0], point[2]] : [point[0], point[1]];
}
function orient2(a: Point2, b: Point2, c: Point2): number { return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); }
function edgeTolerance(a: Point2, b: Point2, tolerance: number): number { return tolerance * Math.hypot(b[0] - a[0], b[1] - a[1]); }

const exactDecodeBuffer = new DataView(new ArrayBuffer(8));
const decodedMantissas = new BigInt64Array(12);
const decodedExponents = new Int32Array(12);
const shiftedIntegers = new Array<bigint>(12);

// Used only for uncertain plane-side signs at a shared vertex. Finite doubles are
// exact integers in units of 2^-1074, so the determinant's sign needs no snapping.
// The largest operand is bounded by the IEEE-754 format (2098 bits).
export function exactPlaneSign(a: Vec3, b: Vec3, c: Vec3, p: Vec3, consume: Consume): number {
  consume(128, 'exact plane predicate decoding');
  let minimum = 2147483647;
  let maximum = -2147483648;
  const decodeSlot = (slot: number, value: number): void => {
    exactDecodeBuffer.setFloat64(0, value);
    const bits = exactDecodeBuffer.getBigUint64(0);
    const exponent = Number((bits >> 52n) & 2047n);
    const rawMantissa = (bits & 0xfffffffffffffn) | (exponent !== 0 ? 0x10000000000000n : 0n);
    if (rawMantissa === 0n) {
      decodedMantissas[slot] = 0n;
      decodedExponents[slot] = 0;
      return;
    }
    const exp = exponent !== 0 ? exponent - 1075 : -1074;
    decodedMantissas[slot] = (bits >> 63n) !== 0n ? -rawMantissa : rawMantissa;
    decodedExponents[slot] = exp;
    if (exp < minimum) minimum = exp;
    if (exp > maximum) maximum = exp;
  };
  decodeSlot(0, a[0]); decodeSlot(1, a[1]); decodeSlot(2, a[2]);
  decodeSlot(3, b[0]); decodeSlot(4, b[1]); decodeSlot(5, b[2]);
  decodeSlot(6, c[0]); decodeSlot(7, c[1]); decodeSlot(8, c[2]);
  decodeSlot(9, p[0]); decodeSlot(10, p[1]); decodeSlot(11, p[2]);

  if (minimum > maximum) {
    // All 12 coordinates are exact zero
    consume(128, 'exact plane predicate');
    return 0;
  }
  const words = Math.ceil((maximum - minimum + 54) / 64);
  // Charge before shifting/multiplying; this bounds both limb storage and the
  // quadratic cost of exact products, including extreme exponent differences.
  consume(128 * words * words, 'exact plane predicate');
  for (let i = 0; i < 12; i++) {
    const m = decodedMantissas[i]!;
    shiftedIntegers[i] = m === 0n ? 0n : m << BigInt(decodedExponents[i]! - minimum);
  }
  const p0 = shiftedIntegers[9]!, p1 = shiftedIntegers[10]!, p2 = shiftedIntegers[11]!;
  const x0 = shiftedIntegers[0]! - p0, x1 = shiftedIntegers[1]! - p1, x2 = shiftedIntegers[2]! - p2;
  const y0 = shiftedIntegers[3]! - p0, y1 = shiftedIntegers[4]! - p1, y2 = shiftedIntegers[5]! - p2;
  const z0 = shiftedIntegers[6]! - p0, z1 = shiftedIntegers[7]! - p1, z2 = shiftedIntegers[8]! - p2;
  const determinant = x0 * (y1 * z2 - y2 * z1) - x1 * (y0 * z2 - y2 * z0) + x2 * (y0 * z1 - y1 * z0);
  // det(a-p,b-p,c-p) has the opposite sign of (p-a) dot ((b-a) cross (c-a)).
  return determinant > 0n ? -1 : determinant < 0n ? 1 : 0;
}

function planeSign(point: Vec3, triangle: Triangle, vertices: Vec3[], consume: Consume): number {
  consume(32, 'plane predicate');
  const ids = triangle.ids;
  const a = vertices[ids[0]]!, b = vertices[ids[1]]!, c = vertices[ids[2]]!;
  const x0 = b[0] - a[0], x1 = b[1] - a[1], x2 = b[2] - a[2];
  const y0 = c[0] - a[0], y1 = c[1] - a[1], y2 = c[2] - a[2];
  const z0 = point[0] - a[0], z1 = point[1] - a[1], z2 = point[2] - a[2];
  const determinant = (x1 * y2 - x2 * y1) * z0 + (x2 * y0 - x0 * y2) * z1 + (x0 * y1 - x1 * y0) * z2;
  const permanent = (Math.abs(x1 * y2) + Math.abs(x2 * y1)) * Math.abs(z0)
    + (Math.abs(x2 * y0) + Math.abs(x0 * y2)) * Math.abs(z1)
    + (Math.abs(x0 * y1) + Math.abs(x1 * y0)) * Math.abs(z2);
  if (permanent === 0) return 0;
  if (Math.abs(determinant) > permanent * Number.EPSILON * 32) return Math.sign(determinant);
  return exactPlaneSign(a, b, c, point, consume);
}

function coplanarContact(a: Triangle, b: Triangle, vertices: Vec3[], tolerance: number, consume: Consume): void {
  consume(32, 'coplanar projection');
  const nx = Math.abs(a.normal[0]), ny = Math.abs(a.normal[1]), nz = Math.abs(a.normal[2]);
  const drop = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
  const ap: [Point2, Point2, Point2] = [project(vertices[a.ids[0]]!, drop), project(vertices[a.ids[1]]!, drop), project(vertices[a.ids[2]]!, drop)];
  const bp: [Point2, Point2, Point2] = [project(vertices[b.ids[0]]!, drop), project(vertices[b.ids[1]]!, drop), project(vertices[b.ids[2]]!, drop)];
  const inside = (p: Point2, triangle: [Point2, Point2, Point2]): boolean => {
    let positive = false, negative = false;
    for (let edge = 0; edge < 3; edge++) {
      consume(1, 'coplanar containment');
      const start = triangle[edge]!, end = triangle[(edge + 1) % 3]!, value = orient2(start, end, p), epsilon = edgeTolerance(start, end, tolerance);
      if (value > epsilon) positive = true; if (value < -epsilon) negative = true;
    }
    return !(positive && negative);
  };
  for (let vertex = 0; vertex < 3; vertex++) {
    consume(1, 'coplanar vertex comparison');
    const aid = a.ids[vertex]!, bid = b.ids[vertex]!;
    const aInB = b.ids[0] === aid || b.ids[1] === aid || b.ids[2] === aid;
    const bInA = a.ids[0] === bid || a.ids[1] === bid || a.ids[2] === bid;
    if ((!aInB && inside(ap[vertex]!, bp)) || (!bInA && inside(bp[vertex]!, ap))) invalid('Coplanar faces overlap or touch beyond their common vertices');
  }
  for (let ai = 0; ai < 3; ai++) for (let bi = 0; bi < 3; bi++) {
    consume(8, 'coplanar edge comparison');
    const aj = (ai + 1) % 3, bj = (bi + 1) % 3;
    const a0 = a.ids[ai]!, a1 = a.ids[aj]!, b0 = b.ids[bi]!, b1 = b.ids[bj]!;
    let sharedCount = 0;
    if (a0 === b0 || a0 === b1) sharedCount++;
    if (a1 === b0 || a1 === b1) sharedCount++;
    if (sharedCount === 2) continue;
    const p = ap[ai]!, q = ap[aj]!, r = bp[bi]!, s = bp[bj]!;
    const u = orient2(p, q, r), v = orient2(p, q, s), w = orient2(r, s, p), x = orient2(r, s, q);
    const ae = edgeTolerance(p, q, tolerance), be = edgeTolerance(r, s, tolerance);
    if (sharedCount === 1) {
      if (Math.abs(u) > ae || Math.abs(v) > ae) continue; // Straight segments sharing one end can only meet again if collinear.
      const axis = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]) ? 0 : 1;
      const overlap = Math.min(Math.max(p[axis], q[axis]), Math.max(r[axis], s[axis])) - Math.max(Math.min(p[axis], q[axis]), Math.min(r[axis], s[axis]));
      if (overlap > 0) invalid('Coplanar edges overlap beyond their shared endpoint');
      continue;
    }
    if ((u > ae && v > ae) || (u < -ae && v < -ae) || (w > be && x > be) || (w < -be && x < -be)) continue;
    if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) - tolerance || Math.max(r[0], s[0]) < Math.min(p[0], q[0]) - tolerance
      || Math.max(p[1], q[1]) < Math.min(r[1], s[1]) - tolerance || Math.max(r[1], s[1]) < Math.min(p[1], q[1]) - tolerance) continue;
    invalid('Coplanar edges cross, touch, or are numerically inseparable');
  }
}

function dotDiff3(normal: Vec3, point: Vec3, ref: Vec3): number {
  return normal[0] * (point[0] - ref[0]) + normal[1] * (point[1] - ref[1]) + normal[2] * (point[2] - ref[2]);
}

function lengthToleranceVal(a: number, b: number, c: number): number {
  const m = a > b ? a : b;
  return m > c ? m : c;
}

function validatePairAfterConsume(a: Triangle, b: Triangle, vertices: Vec3[], lengthTolerance: number, consume: Consume): void {
  const tolerance = lengthToleranceVal(lengthTolerance, a.planeTolerance, b.planeTolerance);
  const a0 = a.ids[0], a1 = a.ids[1], a2 = a.ids[2];
  const b0 = b.ids[0], b1 = b.ids[1], b2 = b.ids[2];
  let sharedCount = 0;
  let sharedFirst = -1;
  if (a0 === b0 || a0 === b1 || a0 === b2) { sharedFirst = a0; sharedCount++; }
  if (a1 === b0 || a1 === b1 || a1 === b2) { if (sharedCount === 0) sharedFirst = a1; sharedCount++; }
  if (a2 === b0 || a2 === b1 || a2 === b2) { if (sharedCount === 0) sharedFirst = a2; sharedCount++; }

  const pa0 = vertices[a0]!, pa1 = vertices[a1]!, pa2 = vertices[a2]!;
  const pb0 = vertices[b0]!, pb1 = vertices[b1]!, pb2 = vertices[b2]!;

  const da0 = dotDiff3(b.normal, pa0, pb0);
  const da1 = dotDiff3(b.normal, pa1, pb0);
  const da2 = dotDiff3(b.normal, pa2, pb0);
  if ((da0 > tolerance && da1 > tolerance && da2 > tolerance) || (da0 < -tolerance && da1 < -tolerance && da2 < -tolerance)) return;

  const db0 = dotDiff3(a.normal, pb0, pa0);
  const db1 = dotDiff3(a.normal, pb1, pa0);
  const db2 = dotDiff3(a.normal, pb2, pa0);
  if ((db0 > tolerance && db1 > tolerance && db2 > tolerance) || (db0 < -tolerance && db1 < -tolerance && db2 < -tolerance)) return;

  if (
    Math.abs(da0) <= tolerance && Math.abs(da1) <= tolerance && Math.abs(da2) <= tolerance &&
    Math.abs(db0) <= tolerance && Math.abs(db1) <= tolerance && Math.abs(db2) <= tolerance
  ) {
    coplanarContact(a, b, vertices, tolerance * 2, consume);
    return;
  }
  // Two noncoplanar triangles containing the same complete edge can intersect only on that edge.
  if (sharedCount === 2) return;
  const cx = a.normal[1] * b.normal[2] - a.normal[2] * b.normal[1];
  const cy = a.normal[2] * b.normal[0] - a.normal[0] * b.normal[2];
  const cz = a.normal[0] * b.normal[1] - a.normal[1] * b.normal[0];
  const sine = Math.hypot(cx, cy, cz);
  if (sine <= 1e-12) imprecise('Nearly parallel faces cannot be separated reliably');
  const direction: Vec3 = [cx / sine, cy / sine, cz / sine];
  const origin = sharedCount > 0 ? vertices[sharedFirst]! : pa0;
  const lineTolerance = 4 * tolerance / sine;
  const da: [number, number, number] = [da0, da1, da2];
  const db: [number, number, number] = [db0, db1, db2];

  if (sharedCount === 1) {
    // Both plane sections start at the common vertex. Exact side signs first
    // prove a section is only that vertex; otherwise their rays must be opposite.
    const ray = (triangle: Triangle, other: Triangle, distances: [number, number, number]): number => {
      let idxP = -1, idxQ = -1;
      for (let k = 0; k < 3; k++) {
        if (triangle.ids[k] !== sharedFirst) {
          if (idxP === -1) idxP = k;
          else idxQ = k;
        }
      }
      const p = vertices[triangle.ids[idxP]!]!, q = vertices[triangle.ids[idxQ]!]!;
      const sp = planeSign(p, other, vertices, consume), sq = planeSign(q, other, vertices, consume);
      if (sp !== 0 && sp === sq) return 0;
      let projection: number;
      if (!sp) projection = dotDiff3(direction, p, origin);
      else if (!sq) projection = dotDiff3(direction, q, origin);
      else {
        const dp = distances[idxP]!, dq = distances[idxQ]!;
        const pp = dotDiff3(direction, p, origin), qp = dotDiff3(direction, q, origin);
        // The exact signs prove opposite sides. Bound the intersection's
        // barycentric weight even when one computed distance is nearly zero.
        const pLow = Math.max(0, Math.abs(dp) - tolerance), pHigh = Math.abs(dp) + tolerance;
        const qLow = Math.max(0, Math.abs(dq) - tolerance), qHigh = Math.abs(dq) + tolerance;
        const tLow = pLow / (pLow + qHigh), tHigh = pHigh / (pHigh + qLow);
        const low = pp + (qp - pp) * tLow, high = pp + (qp - pp) * tHigh;
        if (Math.min(low, high) > lineTolerance) return 1;
        if (Math.max(low, high) < -lineTolerance) return -1;
        imprecise('A shared-vertex intersection is numerically ambiguous');
      }
      if (Math.abs(projection) <= lineTolerance) imprecise('A shared-vertex intersection is too small to classify');
      return Math.sign(projection);
    };
    const ar = ray(a, b, da); if (!ar) return;
    const br = ray(b, a, db); if (!br || ar !== br) return;
    invalid('Faces intersect beyond their common vertex');
  }
  const pointsA: [Vec3, Vec3, Vec3] = [pa0, pa1, pa2];
  const pointsB: [Vec3, Vec3, Vec3] = [pb0, pb1, pb2];
  const section = (points: [Vec3, Vec3, Vec3], distances: [number, number, number]): [number, number] => {
    let min = Infinity, max = -Infinity;
    const add = (projection: number) => { if (projection < min) min = projection; if (projection > max) max = projection; };
    for (let index = 0; index < 3; index++) {
      consume(1, 'triangle plane section');
      const next = (index + 1) % 3, d = distances[index]!, e = distances[next]!;
      const p = dotDiff3(direction, points[index]!, origin), q = dotDiff3(direction, points[next]!, origin);
      if (Math.abs(d) <= tolerance) add(p);
      // Bound the whole uncertainty band. Replacing a near-plane vertex by a
      // zero distance could shrink a section and miss a shallow intersection.
      consume(2, 'triangle plane band');
      const negTol = -tolerance;
      if ((d < negTol && e > negTol) || (d > negTol && e < negTol)) add(p + (q - p) * (negTol - d) / (e - d));
      if ((d < tolerance && e > tolerance) || (d > tolerance && e < tolerance)) add(p + (q - p) * (tolerance - d) / (e - d));
    }
    return [min, max];
  };
  const aa = section(pointsA, da), bb = section(pointsB, db);
  if (Math.min(aa[1], bb[1]) >= Math.max(aa[0], bb[0]) - lineTolerance) invalid('Faces intersect, touch, or are numerically inseparable');
}

/** Validate a closed, oriented boundary without changing or repairing its vertices.
 * Exact coordinate equality identifies topology. Close distinct points remain
 * distinct; uncertain contacts are rejected. The caller owns the shared budget.
 */
export function validateBooleanMesh(positions: number[], indices: number[], consume: Consume): BooleanMeshMetrics {
  if (positions.length < 12 || positions.length % 3 || indices.length < 12 || indices.length % 3) invalid('A Boolean mesh needs complete vertices and triangles');
  consume(positions.length + indices.length, 'mesh validation allocation');
  for (let i = 0; i < positions.length; i++) {
    consume(1, 'finite coordinates');
    if (!Number.isFinite(positions[i]!)) invalid('Mesh coordinates must be finite');
  }
  const vertices: Vec3[] = [];
  const canonicalX = new Map<number, Map<number, Map<number, number>>>();
  const mapped = new Int32Array(indices.length);
  const bounds = emptyBounds();
  let maximumCoordinate = 0;
  const maxVertexIndex = positions.length / 3;

  for (let i = 0; i < indices.length; i++) {
    const index = indices[i]!;
    consume(8, 'geometric vertex mapping');
    if (!Number.isSafeInteger(index) || index < 0 || index >= maxVertexIndex) invalid('Mesh index is out of range');
    const base = 3 * index;
    const px = positions[base]!, py = positions[base + 1]!, pz = positions[base + 2]!;
    const kx = px === 0 ? 0 : px;
    const ky = py === 0 ? 0 : py;
    const kz = pz === 0 ? 0 : pz;
    let byY = canonicalX.get(kx);
    if (byY === undefined) {
      byY = new Map<number, Map<number, number>>();
      canonicalX.set(kx, byY);
    }
    let byZ = byY.get(ky);
    if (byZ === undefined) {
      byZ = new Map<number, number>();
      byY.set(ky, byZ);
    }
    let id = byZ.get(kz);
    if (id === undefined) {
      consume(4, 'geometric vertex allocation');
      id = vertices.length;
      byZ.set(kz, id);
      const point: Vec3 = [px, py, pz];
      vertices.push(point);
      extend(bounds, point);
      const ax = Math.abs(px), ay = Math.abs(py), az = Math.abs(pz);
      if (ax > maximumCoordinate) maximumCoordinate = ax;
      if (ay > maximumCoordinate) maximumCoordinate = ay;
      if (az > maximumCoordinate) maximumCoordinate = az;
    }
    mapped[i] = id;
  }

  const extent = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  );
  const tolerance = Math.max(extent * 1e-10, maximumCoordinate * Number.EPSILON * 64);
  if (!Number.isFinite(extent) || extent <= 0 || !Number.isFinite(tolerance) || tolerance <= 0) imprecise('Mesh scale cannot be represented reliably');

  const vertexCount = vertices.length;
  const triCount = mapped.length / 3;
  consume(vertexCount + indices.length, 'topology allocation');
  const triangles = new Array<Triangle>(triCount);
  const faceKeyMap = new Map<number, Map<number, Set<number>>>();
  const incident: number[][] = new Array<number[]>(vertexCount);
  for (let i = 0; i < vertexCount; i++) incident[i] = [];
  // Numeric edge key: u * vertexCount + v (fits safely in IEEE 754 integer up to 94,906,265 vertices)
  const edges = new Map<number, { f0: number; f1: number; count: number; direction: number }>();
  const area = sum();

  for (let tIdx = 0; tIdx < triCount; tIdx++) {
    consume(64, 'triangle validation');
    const base = tIdx * 3;
    const i0 = mapped[base]!, i1 = mapped[base + 1]!, i2 = mapped[base + 2]!;
    const ids: [number, number, number] = [i0, i1, i2];
    const a = vertices[i0]!, b = vertices[i1]!, c = vertices[i2]!;
    const ab0 = b[0] - a[0], ab1 = b[1] - a[1], ab2 = b[2] - a[2];
    const ac0 = c[0] - a[0], ac1 = c[1] - a[1], ac2 = c[2] - a[2];
    const n0 = ab1 * ac2 - ab2 * ac1;
    const n1 = ab2 * ac0 - ab0 * ac2;
    const n2 = ab0 * ac1 - ab1 * ac0;
    const twiceArea = Math.hypot(n0, n1, n2);
    const longest = Math.max(
      Math.hypot(ab0, ab1, ab2),
      Math.hypot(ac0, ac1, ac2),
      Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]),
    );
    if (!Number.isFinite(twiceArea) || twiceArea <= tolerance * longest) imprecise('Mesh contains a degenerate or numerically thin triangle');

    // Sort 3 ints without array allocation
    let s0 = i0, s1 = i1, s2 = i2;
    if (s0 > s1) { const tmp = s0; s0 = s1; s1 = tmp; }
    if (s1 > s2) { const tmp = s1; s1 = s2; s2 = tmp; }
    if (s0 > s1) { const tmp = s0; s0 = s1; s1 = tmp; }
    let fk1 = faceKeyMap.get(s0);
    if (fk1 === undefined) {
      fk1 = new Map<number, Set<number>>();
      faceKeyMap.set(s0, fk1);
    }
    let fk2 = fk1.get(s1);
    if (fk2 === undefined) {
      fk2 = new Set<number>();
      fk1.set(s1, fk2);
    }
    if (fk2.has(s2)) invalid('Mesh contains a duplicate geometric face');
    consume(8, 'triangle topology allocation');
    fk2.add(s2);

    const minX = Math.min(a[0], b[0], c[0]), maxX = Math.max(a[0], b[0], c[0]);
    const minY = Math.min(a[1], b[1], c[1]), maxY = Math.max(a[1], b[1], c[1]);
    const minZ = Math.min(a[2], b[2], c[2]), maxZ = Math.max(a[2], b[2], c[2]);
    const triangleBounds: Bounds = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };

    const normalError = 16 * Number.EPSILON * Math.hypot(
      Math.abs(ab1 * ac2) + Math.abs(ab2 * ac1),
      Math.abs(ab2 * ac0) + Math.abs(ab0 * ac2),
      Math.abs(ab0 * ac1) + Math.abs(ab1 * ac0),
    ) / twiceArea;
    triangles[tIdx] = {
      ids,
      normal: [n0 / twiceArea, n1 / twiceArea, n2 / twiceArea],
      planeTolerance: tolerance + extent * normalError,
      bounds: triangleBounds,
      twiceArea,
    };
    area.add(twiceArea / 2);

    for (let side = 0; side < 3; side++) {
      consume(8, 'edge incidence');
      const from = ids[side]!, to = ids[(side + 1) % 3]!;
      const lo = from < to ? from : to;
      const hi = from < to ? to : from;
      const edgeKey = lo * vertexCount + hi;
      let edge = edges.get(edgeKey);
      if (edge === undefined) {
        edge = { f0: tIdx, f1: -1, count: 1, direction: from < to ? 1 : -1 };
        edges.set(edgeKey, edge);
      } else {
        edge.count += 1;
        if (edge.count > 2) invalid('A geometric edge has more than two incident faces');
        edge.f1 = tIdx;
        edge.direction += from < to ? 1 : -1;
      }
      incident[from]!.push(tIdx);
    }
  }

  consume(triCount * 6, 'face adjacency allocation');
  const adjacency = new Int32Array(triCount * 3);
  const adjCount = new Uint8Array(triCount);
  for (const edge of edges.values()) {
    consume(1, 'closed edge validation');
    if (edge.count !== 2 || edge.direction !== 0) invalid('Every geometric edge must have two oppositely directed faces');
    const a = edge.f0, b = edge.f1;
    adjacency[a * 3 + adjCount[a]!] = b;
    adjCount[a]! += 1;
    adjacency[b * 3 + adjCount[b]!] = a;
    adjCount[b]! += 1;
  }

  const seenFaceStamp = new Int32Array(triCount);
  let currentStamp = 0;
  const linkQueue = new Int32Array(triCount);

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const inc = incident[vertex]!;
    consume(inc.length * 4, 'vertex link allocation');
    currentStamp += 1;
    let qHead = 0, qTail = 0, seenSize = 0;
    linkQueue[qTail++] = inc[0]!;
    while (qHead < qTail) {
      consume(1, 'vertex link traversal');
      const face = linkQueue[qHead++]!;
      if (seenFaceStamp[face] === currentStamp) continue;
      seenFaceStamp[face] = currentStamp;
      seenSize += 1;
      let degree = 0;
      const adjBase = face * 3;
      const cnt = adjCount[face]!;
      for (let k = 0; k < cnt; k++) {
        consume(1, 'vertex link adjacency');
        const neighbor = adjacency[adjBase + k]!;
        const nIds = triangles[neighbor]!.ids;
        if (nIds[0] === vertex || nIds[1] === vertex || nIds[2] === vertex) {
          degree++;
          if (seenFaceStamp[neighbor] !== currentStamp) linkQueue[qTail++] = neighbor;
        }
      }
      if (degree !== 2) invalid('A vertex link is not a cycle');
    }
    if (seenSize !== inc.length) invalid('A vertex link contains disconnected fans');
  }

  // Choose sweep axis with maximum distinct AABB spread to avoid degenerate single-column sweeps
  const spanX = bounds.max[0] - bounds.min[0];
  const spanY = bounds.max[1] - bounds.min[1];
  const spanZ = bounds.max[2] - bounds.min[2];
  const sweepAxis = spanY > spanX && spanY >= spanZ ? 1 : spanZ > spanX ? 2 : 0;

  consume(triCount, 'broad phase allocation');
  const sorted = new Array<number>(triCount);
  for (let i = 0; i < triCount; i++) sorted[i] = i;
  sorted.sort((a, b) => {
    consume(1, 'broad phase sorting');
    return triangles[a]!.bounds.min[sweepAxis]! - triangles[b]!.bounds.min[sweepAxis]!;
  });

  // Hoist triangle AABB bounds (permuted so primary = sweepAxis) + vertex IDs + plane data into flat typed arrays
  const alt1 = sweepAxis === 0 ? 1 : 0;
  const alt2 = sweepAxis === 2 ? 1 : 2;
  const minPArr = new Float64Array(triCount);
  const maxPArr = new Float64Array(triCount);
  const min1Arr = new Float64Array(triCount);
  const max1Arr = new Float64Array(triCount);
  const min2Arr = new Float64Array(triCount);
  const max2Arr = new Float64Array(triCount);
  const id0Arr = new Int32Array(triCount);
  const id1Arr = new Int32Array(triCount);
  const id2Arr = new Int32Array(triCount);
  const nxArr = new Float64Array(triCount);
  const nyArr = new Float64Array(triCount);
  const nzArr = new Float64Array(triCount);
  const pTolArr = new Float64Array(triCount);
  const v0xArr = new Float64Array(triCount);
  const v0yArr = new Float64Array(triCount);
  const v0zArr = new Float64Array(triCount);
  for (let i = 0; i < triCount; i++) {
    const t = triangles[sorted[i]!]!;
    minPArr[i] = t.bounds.min[sweepAxis]!;
    maxPArr[i] = t.bounds.max[sweepAxis]!;
    min1Arr[i] = t.bounds.min[alt1]!;
    max1Arr[i] = t.bounds.max[alt1]!;
    min2Arr[i] = t.bounds.min[alt2]!;
    max2Arr[i] = t.bounds.max[alt2]!;
    id0Arr[i] = t.ids[0];
    id1Arr[i] = t.ids[1];
    id2Arr[i] = t.ids[2];
    nxArr[i] = t.normal[0];
    nyArr[i] = t.normal[1];
    nzArr[i] = t.normal[2];
    pTolArr[i] = t.planeTolerance;
    const v0 = vertices[t.ids[0]]!;
    v0xArr[i] = v0[0];
    v0yArr[i] = v0[1];
    v0zArr[i] = v0[2];
  }

  const vxFlat = new Float64Array(vertexCount);
  const vyFlat = new Float64Array(vertexCount);
  const vzFlat = new Float64Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const v = vertices[i]!;
    vxFlat[i] = v[0];
    vyFlat[i] = v[1];
    vzFlat[i] = v[2];
  }

  for (let i = 0; i < triCount; i++) {
    consume(1, 'broad phase traversal');
    const aIdx = sorted[i]!;
    const aMaxP = maxPArr[i]! + tolerance;
    const aMin1 = min1Arr[i]!, aMax1 = max1Arr[i]! + tolerance;
    const aMin2 = min2Arr[i]!, aMax2 = max2Arr[i]! + tolerance;
    const a0 = id0Arr[i]!, a1 = id1Arr[i]!, a2 = id2Arr[i]!;
    const anx = nxArr[i]!, any = nyArr[i]!, anz = nzArr[i]!, apTol = pTolArr[i]!;
    const av0x = v0xArr[i]!, av0y = v0yArr[i]!, av0z = v0zArr[i]!;
    const av1x = vxFlat[a1]!, av1y = vyFlat[a1]!, av1z = vzFlat[a1]!;
    const av2x = vxFlat[a2]!, av2y = vyFlat[a2]!, av2z = vzFlat[a2]!;

    for (let j = i + 1; j < triCount; j++) {
      consume(1, 'broad phase comparison');
      if (minPArr[j]! > aMaxP) break;
      if (aMin1 > max1Arr[j]! + tolerance || min1Arr[j]! > aMax1 || aMin2 > max2Arr[j]! + tolerance || min2Arr[j]! > aMax2) continue;

      // Fast inline check before calling full `validatePair`:
      consume(128, 'triangle intersection');
      const pairTol = lengthToleranceVal(tolerance, apTol, pTolArr[j]!);
      const b0 = id0Arr[j]!, b1 = id1Arr[j]!, b2 = id2Arr[j]!;
      const bnx = nxArr[j]!, bny = nyArr[j]!, bnz = nzArr[j]!;
      const bv0x = v0xArr[j]!, bv0y = v0yArr[j]!, bv0z = v0zArr[j]!;

      const da0 = bnx * (av0x - bv0x) + bny * (av0y - bv0y) + bnz * (av0z - bv0z);
      const da1 = bnx * (av1x - bv0x) + bny * (av1y - bv0y) + bnz * (av1z - bv0z);
      const da2 = bnx * (av2x - bv0x) + bny * (av2y - bv0y) + bnz * (av2z - bv0z);
      if ((da0 > pairTol && da1 > pairTol && da2 > pairTol) || (da0 < -pairTol && da1 < -pairTol && da2 < -pairTol)) continue;

      const bv1x = vxFlat[b1]!, bv1y = vyFlat[b1]!, bv1z = vzFlat[b1]!;
      const bv2x = vxFlat[b2]!, bv2y = vyFlat[b2]!, bv2z = vzFlat[b2]!;
      const db0 = anx * (bv0x - av0x) + any * (bv0y - av0y) + anz * (bv0z - av0z);
      const db1 = anx * (bv1x - av0x) + any * (bv1y - av0y) + anz * (bv1z - av0z);
      const db2 = anx * (bv2x - av0x) + any * (bv2y - av0y) + anz * (bv2z - av0z);
      if ((db0 > pairTol && db1 > pairTol && db2 > pairTol) || (db0 < -pairTol && db1 < -pairTol && db2 < -pairTol)) continue;

      // Check shared edge fast exit when not coplanar
      let sharedCount = 0;
      if (a0 === b0 || a0 === b1 || a0 === b2) sharedCount++;
      if (a1 === b0 || a1 === b1 || a1 === b2) sharedCount++;
      if (a2 === b0 || a2 === b1 || a2 === b2) sharedCount++;
      if (sharedCount === 2) {
        const allCoplanar =
          Math.abs(da0) <= pairTol && Math.abs(da1) <= pairTol && Math.abs(da2) <= pairTol &&
          Math.abs(db0) <= pairTol && Math.abs(db1) <= pairTol && Math.abs(db2) <= pairTol;
        if (!allCoplanar) continue;
      }

      validatePairAfterConsume(triangles[aIdx]!, triangles[sorted[j]!]!, vertices, tolerance, consume);
    }
  }

  consume(triCount * 6, 'shell allocation');
  const visited = new Uint8Array(triCount);
  const components: Component[] = [];
  const bfsQueue = new Int32Array(triCount * 3);

  for (let first = 0; first < triCount; first++) {
    consume(1, 'shell traversal');
    if (visited[first]) continue;
    const faces: number[] = [];
    let qTail = 0;
    bfsQueue[qTail++] = first;
    const signedVolume = sum(), shellArea = sum();
    const origin = vertices[triangles[first]!.ids[0]]!;
    const ox = origin[0], oy = origin[1], oz = origin[2];
    while (qTail > 0) {
      consume(32, 'shell integration');
      const face = bfsQueue[--qTail]!;
      if (visited[face]) continue;
      visited[face] = 1;
      faces.push(face);
      const triangle = triangles[face]!;
      const v0 = vertices[triangle.ids[0]]!, v1 = vertices[triangle.ids[1]]!, v2 = vertices[triangle.ids[2]]!;
      const ax = v0[0] - ox, ay = v0[1] - oy, az = v0[2] - oz;
      const bx = v1[0] - ox, by = v1[1] - oy, bz = v1[2] - oz;
      const cx = v2[0] - ox, cy = v2[1] - oy, cz = v2[2] - oz;
      signedVolume.add((ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6);
      shellArea.add(triangle.twiceArea / 2);
      const adjBase = face * 3;
      const cnt = adjCount[face]!;
      for (let k = 0; k < cnt; k++) {
        consume(1, 'shell adjacency');
        const neighbor = adjacency[adjBase + k]!;
        if (!visited[neighbor]) bfsQueue[qTail++] = neighbor;
      }
    }
    if (!Number.isFinite(signedVolume.value) || Math.abs(signedVolume.value) <= shellArea.value * tolerance) imprecise('A shell has zero or numerically indeterminate signed volume');
    components.push({ faces, volume: signedVolume.value, depth: 0 });
  }

  const volume = sum();
  for (let ci = 0; ci < components.length; ci++) {
    const component = components[ci]!;
    const point = vertices[triangles[component.faces[0]!]!.ids[0]]!;
    const px = point[0], py = point[1], pz = point[2];
    for (let oi = 0; oi < components.length; oi++) {
      const other = components[oi]!;
      consume(1, 'shell containment pair');
      if (component === other) continue;
      const angle = sum();
      for (let fi = 0; fi < other.faces.length; fi++) {
        consume(64, 'shell solid angle');
        const ids = triangles[other.faces[fi]!]!.ids;
        const v0 = vertices[ids[0]]!, v1 = vertices[ids[1]]!, v2 = vertices[ids[2]]!;
        let ax = v0[0] - px, ay = v0[1] - py, az = v0[2] - pz;
        const al = 1 / Math.hypot(ax, ay, az); ax *= al; ay *= al; az *= al;
        let bx = v1[0] - px, by = v1[1] - py, bz = v1[2] - pz;
        const bl = 1 / Math.hypot(bx, by, bz); bx *= bl; by *= bl; bz *= bl;
        let cx = v2[0] - px, cy = v2[1] - py, cz = v2[2] - pz;
        const cl = 1 / Math.hypot(cx, cy, cz); cx *= cl; cy *= cl; cz *= cl;
        const num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        const den = 1 + (ax * bx + ay * by + az * bz) + (bx * cx + by * cy + bz * cz) + (cx * ax + cy * ay + cz * az);
        angle.add(2 * Math.atan2(num, den));
      }
      const winding = Math.abs(angle.value) / (4 * Math.PI);
      if (Math.abs(winding - 1) <= 1e-7) component.depth++;
      else if (!Number.isFinite(winding) || winding > 1e-7) imprecise('Shell containment cannot be classified reliably');
    }
    if ((component.volume > 0) !== (component.depth % 2 === 0)) invalid('Shell orientation does not match its nesting depth');
    volume.add(component.volume);
  }
  if (!Number.isFinite(area.value) || !Number.isFinite(volume.value) || volume.value <= area.value * tolerance) imprecise('Solid volume cannot be represented reliably');
  consume(components.length * 4, 'metric allocation');
  return { volume: volume.value, area: area.value, bounds, components: components.map(component => ({ volume: component.volume, depth: component.depth, triangleCount: component.faces.length })) };
}
