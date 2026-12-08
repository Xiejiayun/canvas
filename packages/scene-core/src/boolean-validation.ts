import { cross3, dot3, subtract3 } from './mesh-validation.js';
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
  for (let axis = 0; axis < 3; axis++) {
    bounds.min[axis] = Math.min(bounds.min[axis]!, point[axis]!);
    bounds.max[axis] = Math.max(bounds.max[axis]!, point[axis]!);
  }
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

// Used only for uncertain plane-side signs at a shared vertex. Finite doubles are
// exact integers in units of 2^-1074, so the determinant's sign needs no snapping.
// The largest operand is bounded by the IEEE-754 format (2098 bits).
export function exactPlaneSign(a: Vec3, b: Vec3, c: Vec3, p: Vec3, consume: Consume): number {
  consume(128, 'exact plane predicate decoding');
  const buffer = new DataView(new ArrayBuffer(8));
  const decode = (value: number): { mantissa: bigint; exponent: number } => {
    buffer.setFloat64(0, value); const bits = buffer.getBigUint64(0), exponent = Number((bits >> 52n) & 2047n);
    const mantissa = (bits & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n);
    return { mantissa: bits >> 63n ? -mantissa : mantissa, exponent: exponent ? exponent - 1075 : -1074 };
  };
  const decoded = [...a, ...b, ...c, ...p].map(decode), exponents = decoded.filter(value => value.mantissa !== 0n).map(value => value.exponent);
  const minimum = Math.min(...exponents), words = Math.ceil((Math.max(...exponents) - minimum + 54) / 64);
  // Charge before shifting/multiplying; this bounds both limb storage and the
  // quadratic cost of exact products, including extreme exponent differences.
  consume(128 * words * words, 'exact plane predicate');
  const integers = decoded.map(value => value.mantissa === 0n ? 0n : value.mantissa << BigInt(value.exponent - minimum));
  const x = [0, 1, 2].map(axis => integers[axis]! - integers[9 + axis]!);
  const y = [0, 1, 2].map(axis => integers[3 + axis]! - integers[9 + axis]!);
  const z = [0, 1, 2].map(axis => integers[6 + axis]! - integers[9 + axis]!);
  const determinant = x[0]! * (y[1]! * z[2]! - y[2]! * z[1]!) - x[1]! * (y[0]! * z[2]! - y[2]! * z[0]!) + x[2]! * (y[0]! * z[1]! - y[1]! * z[0]!);
  // det(a-p,b-p,c-p) has the opposite sign of (p-a) dot ((b-a) cross (c-a)).
  return determinant > 0n ? -1 : determinant < 0n ? 1 : 0;
}

function planeSign(point: Vec3, triangle: Triangle, vertices: Vec3[], consume: Consume): number {
  consume(32, 'plane predicate');
  const [a, b, c] = triangle.ids.map(id => vertices[id]!) as [Vec3, Vec3, Vec3];
  const x = subtract3(b, a), y = subtract3(c, a), z = subtract3(point, a);
  const determinant = dot3(cross3(x, y), z);
  const permanent = (Math.abs(x[1] * y[2]) + Math.abs(x[2] * y[1])) * Math.abs(z[0])
    + (Math.abs(x[2] * y[0]) + Math.abs(x[0] * y[2])) * Math.abs(z[1])
    + (Math.abs(x[0] * y[1]) + Math.abs(x[1] * y[0])) * Math.abs(z[2]);
  if (permanent === 0) return 0;
  if (Math.abs(determinant) > permanent * Number.EPSILON * 32) return Math.sign(determinant);
  return exactPlaneSign(a, b, c, point, consume);
}

function coplanarContact(a: Triangle, b: Triangle, vertices: Vec3[], tolerance: number, consume: Consume): void {
  consume(32, 'coplanar projection');
  const normal = a.normal.map(Math.abs), drop = normal.indexOf(Math.max(...normal));
  const ap = a.ids.map(id => project(vertices[id]!, drop)), bp = b.ids.map(id => project(vertices[id]!, drop));
  const inside = (p: Point2, triangle: Point2[]): boolean => {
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
    if ((!b.ids.includes(a.ids[vertex]!) && inside(ap[vertex]!, bp)) || (!a.ids.includes(b.ids[vertex]!) && inside(bp[vertex]!, ap))) invalid('Coplanar faces overlap or touch beyond their common vertices');
  }
  for (let ai = 0; ai < 3; ai++) for (let bi = 0; bi < 3; bi++) {
    consume(8, 'coplanar edge comparison');
    const aj = (ai + 1) % 3, bj = (bi + 1) % 3;
    const aIds = [a.ids[ai]!, a.ids[aj]!], bIds = [b.ids[bi]!, b.ids[bj]!], shared = aIds.filter(id => bIds.includes(id));
    if (shared.length === 2) continue;
    const p = ap[ai]!, q = ap[aj]!, r = bp[bi]!, s = bp[bj]!;
    const u = orient2(p, q, r), v = orient2(p, q, s), w = orient2(r, s, p), x = orient2(r, s, q);
    const ae = edgeTolerance(p, q, tolerance), be = edgeTolerance(r, s, tolerance);
    if (shared.length === 1) {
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

function validatePair(a: Triangle, b: Triangle, vertices: Vec3[], lengthTolerance: number, consume: Consume): void {
  consume(128, 'triangle intersection');
  const tolerance = Math.max(lengthTolerance, a.planeTolerance, b.planeTolerance);
  const shared = a.ids.filter(id => b.ids.includes(id));
  const pointsA = a.ids.map(id => vertices[id]!), pointsB = b.ids.map(id => vertices[id]!);
  const da = pointsA.map(point => dot3(b.normal, subtract3(point, pointsB[0]!)));
  const db = pointsB.map(point => dot3(a.normal, subtract3(point, pointsA[0]!)));
  const separated = (distances: number[]) => distances.every(value => value > tolerance) || distances.every(value => value < -tolerance);
  if (separated(da) || separated(db)) return;
  if (da.every(value => Math.abs(value) <= tolerance) && db.every(value => Math.abs(value) <= tolerance)) {
    coplanarContact(a, b, vertices, tolerance * 2, consume); return;
  }
  // Two noncoplanar triangles containing the same complete edge can intersect only on that edge.
  if (shared.length === 2) return;
  const cross = cross3(a.normal, b.normal), sine = Math.hypot(...cross);
  if (sine <= 1e-12) imprecise('Nearly parallel faces cannot be separated reliably');
  const direction = cross.map(value => value / sine) as Vec3;
  const origin = shared.length ? vertices[shared[0]!]! : pointsA[0]!;
  const lineTolerance = 4 * tolerance / sine;
  if (shared.length === 1) {
    // Both plane sections start at the common vertex. Exact side signs first
    // prove a section is only that vertex; otherwise their rays must be opposite.
    const ray = (triangle: Triangle, other: Triangle, distances: number[]): number => {
      const ids = triangle.ids.filter(id => id !== shared[0]), p = vertices[ids[0]!]!, q = vertices[ids[1]!]!;
      const sp = planeSign(p, other, vertices, consume), sq = planeSign(q, other, vertices, consume);
      if (sp !== 0 && sp === sq) return 0;
      let projection: number;
      if (!sp) projection = dot3(subtract3(p, origin), direction);
      else if (!sq) projection = dot3(subtract3(q, origin), direction);
      else {
        const dp = distances[triangle.ids.indexOf(ids[0]!)]!, dq = distances[triangle.ids.indexOf(ids[1]!)]!;
        const pp = dot3(subtract3(p, origin), direction), qp = dot3(subtract3(q, origin), direction);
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
  const section = (points: Vec3[], distances: number[]): [number, number] => {
    let min = Infinity, max = -Infinity;
    const add = (projection: number) => { min = Math.min(min, projection); max = Math.max(max, projection); };
    for (let index = 0; index < 3; index++) {
      consume(1, 'triangle plane section');
      const next = (index + 1) % 3, d = distances[index]!, e = distances[next]!;
      const p = dot3(subtract3(points[index]!, origin), direction), q = dot3(subtract3(points[next]!, origin), direction);
      if (Math.abs(d) <= tolerance) add(p);
      // Bound the whole uncertainty band. Replacing a near-plane vertex by a
      // zero distance could shrink a section and miss a shallow intersection.
      for (const boundary of [-tolerance, tolerance]) {
        consume(1, 'triangle plane band');
        if ((d < boundary && e > boundary) || (d > boundary && e < boundary)) add(p + (q - p) * (boundary - d) / (e - d));
      }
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
  for (const value of positions) { consume(1, 'finite coordinates'); if (!Number.isFinite(value)) invalid('Mesh coordinates must be finite'); }
  const vertices: Vec3[] = [], canonical = new Map<string, number>(), mapped: number[] = [], bounds = emptyBounds();
  let maximumCoordinate = 0;
  for (const index of indices) {
    consume(8, 'geometric vertex mapping');
    if (!Number.isSafeInteger(index) || index < 0 || index >= positions.length / 3) invalid('Mesh index is out of range');
    const point: Vec3 = [positions[3 * index]!, positions[3 * index + 1]!, positions[3 * index + 2]!], key = point.join(',');
    let id = canonical.get(key);
    if (id === undefined) {
      consume(4, 'geometric vertex allocation'); id = vertices.length; canonical.set(key, id); vertices.push(point); extend(bounds, point);
      maximumCoordinate = Math.max(maximumCoordinate, ...point.map(Math.abs));
    }
    mapped.push(id);
  }
  const extent = Math.hypot(...subtract3(bounds.max, bounds.min));
  const tolerance = Math.max(extent * 1e-10, maximumCoordinate * Number.EPSILON * 64);
  if (!Number.isFinite(extent) || extent <= 0 || !Number.isFinite(tolerance) || tolerance <= 0) imprecise('Mesh scale cannot be represented reliably');
  consume(vertices.length + indices.length, 'topology allocation');
  const triangles: Triangle[] = [], faceKeys = new Set<string>(), incident = vertices.map(() => [] as number[]);
  const edges = new Map<string, { faces: number[]; direction: number }>(), area = sum();
  for (let index = 0; index < mapped.length; index += 3) {
    consume(64, 'triangle validation');
    const ids = mapped.slice(index, index + 3) as [number, number, number], [a, b, c] = ids.map(id => vertices[id]!) as [Vec3, Vec3, Vec3];
    const ab = subtract3(b, a), ac = subtract3(c, a), normal = cross3(ab, ac), twiceArea = Math.hypot(...normal);
    const longest = Math.max(Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...subtract3(c, b)));
    if (!Number.isFinite(twiceArea) || twiceArea <= tolerance * longest) imprecise('Mesh contains a degenerate or numerically thin triangle');
    const key = [...ids].sort((a, b) => a - b).join(','); if (faceKeys.has(key)) invalid('Mesh contains a duplicate geometric face');
    consume(8, 'triangle topology allocation'); faceKeys.add(key);
    const triangleBounds = emptyBounds(); extend(triangleBounds, a); extend(triangleBounds, b); extend(triangleBounds, c);
    // Cross-product cancellation in a thin triangle amplifies normal error.
    // Convert that dimensionless error to a plane-distance bound before using it.
    const normalError = 16 * Number.EPSILON * Math.hypot(
      Math.abs(ab[1] * ac[2]) + Math.abs(ab[2] * ac[1]),
      Math.abs(ab[2] * ac[0]) + Math.abs(ab[0] * ac[2]),
      Math.abs(ab[0] * ac[1]) + Math.abs(ab[1] * ac[0]),
    ) / twiceArea;
    const face = triangles.length;
    triangles.push({ ids, normal: normal.map(value => value / twiceArea) as Vec3, planeTolerance: tolerance + extent * normalError, bounds: triangleBounds, twiceArea }); area.add(twiceArea / 2);
    for (let side = 0; side < 3; side++) {
      consume(8, 'edge incidence');
      const from = ids[side]!, to = ids[(side + 1) % 3]!, key = `${Math.min(from, to)}:${Math.max(from, to)}`;
      const edge = edges.get(key) ?? { faces: [], direction: 0 };
      edge.faces.push(face); edge.direction += from < to ? 1 : -1;
      if (edge.faces.length > 2) invalid('A geometric edge has more than two incident faces');
      edges.set(key, edge); incident[from]!.push(face);
    }
  }
  consume(triangles.length * 6, 'face adjacency allocation');
  const adjacency = triangles.map(() => [] as number[]);
  for (const edge of edges.values()) {
    consume(1, 'closed edge validation');
    if (edge.faces.length !== 2 || edge.direction !== 0) invalid('Every geometric edge must have two oppositely directed faces');
    const [a, b] = edge.faces as [number, number]; adjacency[a]!.push(b); adjacency[b]!.push(a);
  }
  for (let vertex = 0; vertex < vertices.length; vertex++) {
    consume(incident[vertex]!.length * 4, 'vertex link allocation');
    const seen = new Set<number>(), queue = [incident[vertex]![0]!];
    while (queue.length) {
      consume(1, 'vertex link traversal'); const face = queue.pop()!; if (seen.has(face)) continue; seen.add(face);
      let degree = 0;
      for (const neighbor of adjacency[face]!) {
        consume(1, 'vertex link adjacency');
        if (triangles[neighbor]!.ids.includes(vertex)) { degree++; if (!seen.has(neighbor)) queue.push(neighbor); }
      }
      if (degree !== 2) invalid('A vertex link is not a cycle');
    }
    if (seen.size !== incident[vertex]!.length) invalid('A vertex link contains disconnected fans');
  }
  consume(triangles.length, 'broad phase allocation');
  const sorted = triangles.map((_, index) => index).sort((a, b) => { consume(1, 'broad phase sorting'); return triangles[a]!.bounds.min[0] - triangles[b]!.bounds.min[0]; });
  for (let i = 0; i < sorted.length; i++) {
    consume(1, 'broad phase traversal'); const a = triangles[sorted[i]!]!;
    for (let j = i + 1; j < sorted.length; j++) {
      consume(1, 'broad phase comparison'); const b = triangles[sorted[j]!]!;
      if (b.bounds.min[0] > a.bounds.max[0] + tolerance) break;
      if (a.bounds.min[1] > b.bounds.max[1] + tolerance || b.bounds.min[1] > a.bounds.max[1] + tolerance || a.bounds.min[2] > b.bounds.max[2] + tolerance || b.bounds.min[2] > a.bounds.max[2] + tolerance) continue;
      validatePair(a, b, vertices, tolerance, consume);
    }
  }
  consume(triangles.length * 6, 'shell allocation');
  const visited = new Set<number>(), components: Component[] = [];
  for (let first = 0; first < triangles.length; first++) {
    consume(1, 'shell traversal'); if (visited.has(first)) continue;
    const faces: number[] = [], queue = [first], signedVolume = sum(), shellArea = sum(), origin = vertices[triangles[first]!.ids[0]]!;
    while (queue.length) {
      consume(32, 'shell integration'); const face = queue.pop()!; if (visited.has(face)) continue;
      visited.add(face); faces.push(face); const triangle = triangles[face]!;
      const [a, b, c] = triangle.ids.map(id => subtract3(vertices[id]!, origin)) as [Vec3, Vec3, Vec3];
      signedVolume.add(dot3(a, cross3(b, c)) / 6); shellArea.add(triangle.twiceArea / 2);
      for (const neighbor of adjacency[face]!) { consume(1, 'shell adjacency'); if (!visited.has(neighbor)) queue.push(neighbor); }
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
      consume(1, 'shell containment pair'); if (component === other) continue;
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
