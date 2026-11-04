import { SceneError, type Vec3 } from './types.js';

export type QualityGeometry =
  | { type: 'rounded-box'; size: Vec3; radius: number }
  | { type: 'sphere'; radius: number }
  | { type: 'lathe'; profile: [number, number][] }
  | { type: 'tube'; path: Vec3[]; radius: number };
export interface QualityMesh { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }
const CORNER_STEPS = 6, RADIAL_STEPS = 64, SPHERE_ROWS = 32, TUBE_RADIAL_STEPS = 24, PATH_STEPS = 8;
const MAX_LENGTH = 1000, MIN_LENGTH = 0.0001;
const fail = (message: string): never => { throw new SceneError('invalid_quality_geometry', message); };
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const multiply = (a: Vec3, scale: number): Vec3 => [a[0] * scale, a[1] * scale, a[2] * scale];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(...a);
const unit = (a: Vec3): Vec3 => { const size = length(a); if (size < 1e-14) fail('Geometry has an undefined surface direction'); return multiply(a, 1 / size); };

function object(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Geometry must be a structured object');
  const source = raw as Record<string, unknown>;
  if (Object.keys(source).some(key => !keys.includes(key))) fail('Geometry contains an unsupported field');
  return source;
}
function finite(raw: unknown, min: number, max: number, label: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) fail(`${label} must be from ${min} to ${max} metres`);
  return raw as number;
}
function vector(raw: unknown, min: number, max: number, label: string): Vec3 {
  if (!Array.isArray(raw) || raw.length !== 3) fail(`${label} must contain three coordinates`);
  return (raw as unknown[]).map(value => finite(value, min, max, label)) as Vec3;
}

/** Closed contours use the same radial/Y plane as a physical turned profile. */
function latheProfile(raw: unknown): [number, number][] {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 32) fail('Lathe profile requires 3–32 points; its closing edge is implicit');
  const points = (raw as unknown[]).map(value => {
    if (!Array.isArray(value) || value.length !== 2) fail('Lathe points are [radius, height] pairs');
    const point = value as unknown[];
    return [finite(point[0], 0, MAX_LENGTH / 2, 'Lathe radius'), finite(point[1], -MAX_LENGTH / 2, MAX_LENGTH / 2, 'Lathe height')] as [number, number];
  });
  const extent = Math.max(...points.map(p => p[0]), Math.max(...points.map(p => p[1])) - Math.min(...points.map(p => p[1])));
  if (extent < MIN_LENGTH) fail('Lathe profile is too small');
  const epsilon = Math.max(1e-12, extent * 1e-9);
  const orientation = (a: number[], b: number[], c: number[]) => (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!);
  const onSegment = (a: number[], b: number[], p: number[]) => Math.abs(orientation(a, b, p)) <= epsilon * extent && p[0]! >= Math.min(a[0]!, b[0]!) - epsilon && p[0]! <= Math.max(a[0]!, b[0]!) + epsilon && p[1]! >= Math.min(a[1]!, b[1]!) - epsilon && p[1]! <= Math.max(a[1]!, b[1]!) + epsilon;
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < epsilon) fail('Lathe has repeated or indistinguishable adjacent points; omit the duplicate closing point');
    area += a[0] * b[1] - a[1] * b[0];
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || i === 0 && j === points.length - 1) continue;
      const c = points[j]!, d = points[(j + 1) % points.length]!;
      const abC = orientation(a, b, c), abD = orientation(a, b, d), cdA = orientation(c, d, a), cdB = orientation(c, d, b);
      if (abC * abD < 0 && cdA * cdB < 0 || onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) fail('Lathe profile must be a simple closed contour without crossings or touching edges');
    }
  }
  if (Math.abs(area) < extent * extent * 1e-9 || Math.max(...points.map(p => p[0])) < MIN_LENGTH) fail('Lathe profile encloses no usable material');
  // Winding is an input convention, not a different solid; both orders compile identically oriented surfaces.
  return area < 0 ? points.reverse() : points;
}

export function validateQualityGeometry(raw: unknown): QualityGeometry {
  const initial = object(raw, ['type', 'size', 'radius', 'profile', 'path']);
  switch (initial.type) {
    case 'rounded-box': {
      const source = object(raw, ['type', 'size', 'radius']), size = vector(source.size, MIN_LENGTH, MAX_LENGTH, 'Box size');
      const radius = finite(source.radius, Math.max(0.000001, Math.max(...size) * 0.00001), Math.min(...size) / 2, 'Corner radius');
      return { type: 'rounded-box', size, radius };
    }
    case 'sphere': return { type: 'sphere', radius: finite(object(raw, ['type', 'radius']).radius, MIN_LENGTH / 2, MAX_LENGTH / 2, 'Sphere radius') };
    case 'lathe': return { type: 'lathe', profile: latheProfile(object(raw, ['type', 'profile']).profile) };
    case 'tube': {
      const source = object(raw, ['type', 'path', 'radius']), radius = finite(source.radius, MIN_LENGTH / 2, MAX_LENGTH / 2, 'Tube radius');
      if (!Array.isArray(source.path) || source.path.length < 2 || source.path.length > 16) fail('Tube path requires 2–16 control points');
      const path = (source.path as unknown[]).map(point => vector(point, -MAX_LENGTH / 2, MAX_LENGTH / 2, 'Tube path'));
      for (let i = 1; i < path.length; i++) if (length(subtract(path[i]!, path[i - 1]!)) < Math.max(MIN_LENGTH / 10, radius / 4)) fail('Tube control points must be distinct and separated relative to its radius');
      if (length(subtract(path[0]!, path[path.length - 1]!)) < 2 * radius) fail('Tube ends must not overlap; this tool creates an open path with capped ends');
      return { type: 'tube', path, radius };
    }
    default: return fail('Supported quality shapes are rounded-box, sphere, lathe and tube');
  }
}

/** Upper bounds are checked before any vertex, image or compression allocations. */
export function qualityTriangleBudget(geometry: QualityGeometry): number {
  switch (geometry.type) {
    case 'rounded-box': return 12 * (2 * CORNER_STEPS + 1) ** 2;
    case 'sphere': return 2 * RADIAL_STEPS * (SPHERE_ROWS - 1);
    case 'lathe': return geometry.profile.reduce((sum, point, index) => sum + (Number(point[0] > 0) + Number(geometry.profile[(index + 1) % geometry.profile.length]![0] > 0)) * RADIAL_STEPS, 0);
    case 'tube': return (geometry.path.length - 1) * PATH_STEPS * TUBE_RADIAL_STEPS * 2 + TUBE_RADIAL_STEPS * 2;
  }
}

const mesh = (): QualityMesh => ({ positions: [], normals: [], uvs: [], indices: [] });
function vertex(output: QualityMesh, point: Vec3, normal: Vec3, u: number, v: number): number {
  const index = output.positions.length / 3; output.positions.push(...point); output.normals.push(...normal); output.uvs.push(u, v); return index;
}
function roundedBox(geometry: Extract<QualityGeometry, { type: 'rounded-box' }>, repeat: number): QualityMesh {
  const output = mesh(), half = geometry.size.map(value => value / 2) as Vec3, radius = geometry.radius;
  const coordinates = half.map(h => {
    const inner = h - radius, values: number[] = [];
    for (let i = CORNER_STEPS; i >= 0; i--) values.push(-inner - radius * Math.tan(i / CORNER_STEPS * Math.PI / 4));
    for (let i = 0; i <= CORNER_STEPS; i++) values.push(inner + radius * Math.tan(i / CORNER_STEPS * Math.PI / 4));
    return values.filter((value, index) => index === 0 || value - values[index - 1]! > radius * 1e-10);
  });
  const faces = [[0, 1, 1, 2], [0, -1, 2, 1], [1, 1, 2, 0], [1, -1, 0, 2], [2, 1, 0, 1], [2, -1, 1, 0]] as const;
  for (const [axis, sign, uAxis, vAxis] of faces) {
    const uValues = coordinates[uAxis]!, vValues = coordinates[vAxis]!, start = output.positions.length / 3;
    for (const v of vValues) for (const u of uValues) {
      const point: Vec3 = [0, 0, 0]; point[axis] = sign * half[axis]; point[uAxis] = u; point[vAxis] = v;
      const centre = point.map((value, i) => Math.max(-half[i]! + radius, Math.min(half[i]! - radius, value))) as Vec3;
      const normal = unit(subtract(point, centre)), surface = add(centre, multiply(normal, radius));
      vertex(output, surface, normal, surface[uAxis] / repeat, surface[vAxis] / repeat);
    }
    for (let row = 0; row < vValues.length - 1; row++) for (let column = 0; column < uValues.length - 1; column++) {
      const a = start + row * uValues.length + column, b = a + 1, d = a + uValues.length, c = d + 1;
      output.indices.push(a, b, d, b, c, d);
    }
  }
  return output;
}
function sphere(radius: number, repeat: number): QualityMesh {
  const output = mesh(), turns = Math.max(1, Math.round(Math.PI * 2 * radius / repeat));
  for (let row = 0; row <= SPHERE_ROWS; row++) for (let column = 0; column <= RADIAL_STEPS; column++) {
    const theta = row / SPHERE_ROWS * Math.PI, phi = column / RADIAL_STEPS * Math.PI * 2;
    const normal: Vec3 = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
    vertex(output, multiply(normal, radius), normal, column / RADIAL_STEPS * turns, theta * radius / repeat);
  }
  for (let row = 0; row < SPHERE_ROWS; row++) for (let column = 0; column < RADIAL_STEPS; column++) {
    const a = row * (RADIAL_STEPS + 1) + column, b = a + 1, d = a + RADIAL_STEPS + 1, c = d + 1;
    if (row > 0) output.indices.push(a, b, d);
    if (row < SPHERE_ROWS - 1) output.indices.push(b, c, d);
  }
  return output;
}
function lathe(points: [number, number][], repeat: number): QualityMesh {
  // Whole repeats close the seam; one shared U range also keeps adjacent profile
  // segments aligned when their radii differ. Planar end faces remain separate.
  const turns = Math.max(1, Math.round(Math.PI * 2 * Math.max(...points.map(point => point[0])) / repeat));
  const output = mesh(), edgeNormals = points.map((point, i) => {
    const next = points[(i + 1) % points.length]!, dr = next[0] - point[0], dy = next[1] - point[1], distance = Math.hypot(dr, dy);
    return [dy / distance, -dr / distance] as [number, number];
  });
  const cornerNormal = (edge: number, corner: number) => {
    const current = edgeNormals[edge]!, otherEdge = corner === edge ? (edge + points.length - 1) % points.length : (edge + 1) % points.length;
    const other = edgeNormals[otherEdge]!, a = points[otherEdge]!, b = points[(otherEdge + 1) % points.length]!;
    if (a[0] === 0 && b[0] === 0 || current[0] * other[0] + current[1] * other[1] < 0.5) return current;
    const size = Math.hypot(current[0] + other[0], current[1] + other[1]); return [(current[0] + other[0]) / size, (current[1] + other[1]) / size];
  };
  let distance = 0;
  for (let edge = 0; edge < points.length; edge++) {
    const p = points[edge]!, q = points[(edge + 1) % points.length]!, segment = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (p[0] === 0 && q[0] === 0) { distance += segment; continue; }
    const flat = Math.abs(q[1] - p[1]) < 1e-12, start = output.positions.length / 3;
    for (let row = 0; row < 2; row++) {
      const point = row === 0 ? p : q, normal = cornerNormal(edge, row === 0 ? edge : (edge + 1) % points.length);
      for (let column = 0; column <= RADIAL_STEPS; column++) {
        const angle = column / RADIAL_STEPS * Math.PI * 2, cos = Math.cos(angle), sin = Math.sin(angle), surface: Vec3 = [point[0] * cos, point[1], point[0] * sin];
        // Horizontal surfaces use planar UVs, so wood never converges into a radial fan.
        vertex(output, surface, [normal[0]! * cos, normal[1]!, normal[0]! * sin], flat ? surface[0] / repeat : column / RADIAL_STEPS * turns, flat ? surface[2] / repeat : (distance + row * segment) / repeat);
      }
    }
    for (let column = 0; column < RADIAL_STEPS; column++) {
      const a = start + column, b = a + 1, d = a + RADIAL_STEPS + 1, c = d + 1;
      if (p[0] > 0) output.indices.push(a, d, b);
      if (q[0] > 0) output.indices.push(b, d, c);
    }
    distance += segment;
  }
  return output;
}

function catmullRom(path: Vec3[], segment: number, fraction: number): Vec3 {
  const p1 = path[segment]!, p2 = path[segment + 1]!;
  const p0 = path[segment - 1] ?? subtract(multiply(p1, 2), p2), p3 = path[segment + 2] ?? subtract(multiply(p2, 2), p1);
  const t0 = 0, t1 = Math.sqrt(length(subtract(p1, p0))), t2 = t1 + Math.sqrt(length(subtract(p2, p1))), t3 = t2 + Math.sqrt(length(subtract(p3, p2))), t = t1 + fraction * (t2 - t1);
  const interpolate = (a: Vec3, b: Vec3, ta: number, tb: number) => add(multiply(a, (tb - t) / (tb - ta)), multiply(b, (t - ta) / (tb - ta)));
  const a1 = interpolate(p0, p1, t0, t1), a2 = interpolate(p1, p2, t1, t2), a3 = interpolate(p2, p3, t2, t3);
  const b1 = interpolate(a1, a2, t0, t2), b2 = interpolate(a2, a3, t1, t3);
  return interpolate(b1, b2, t1, t2);
}
function segmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const d1 = subtract(q1, p1), d2 = subtract(q2, p2), r = subtract(p1, p2), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), b = dot(d1, d2), c = dot(d1, r), denominator = a * e - b * b;
  let s = denominator > a * e * 1e-12 ? Math.max(0, Math.min(1, (b * f - c * e) / denominator)) : 0;
  let t = (b * s + f) / e;
  if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
  else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
  return length(subtract(add(p1, multiply(d1, s)), add(p2, multiply(d2, t))));
}
function tube(geometry: Extract<QualityGeometry, { type: 'tube' }>, repeat: number): QualityMesh {
  const { path, radius } = geometry, centres: Vec3[] = [path[0]!], distances = [0];
  const turns = Math.max(1, Math.round(Math.PI * 2 * radius / repeat));
  for (let segment = 0; segment < path.length - 1; segment++) for (let step = 1; step <= PATH_STEPS; step++) {
    const centre = catmullRom(path, segment, step / PATH_STEPS), interval = length(subtract(centre, centres[centres.length - 1]!));
    if (interval < MIN_LENGTH * 1e-5) fail('Tube path reverses or collapses after smoothing');
    centres.push(centre); distances.push(distances[distances.length - 1]! + interval);
  }
  for (let i = 0; i < centres.length - 1; i++) for (let j = i + 2; j < centres.length - 1; j++) {
    if (distances[j]! - distances[i + 1]! < radius * 4) continue;
    if (segmentDistance(centres[i]!, centres[i + 1]!, centres[j]!, centres[j + 1]!) < radius * 2 * (1 - 1e-6)) fail('Tube path intersects itself at this radius');
  }
  const output = mesh(), tangents = centres.map((_, i) => unit(subtract(centres[Math.min(centres.length - 1, i + 1)]!, centres[Math.max(0, i - 1)]!)));
  let normal = unit(cross(tangents[0]!, Math.abs(tangents[0]![1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const rings: { normal: Vec3; binormal: Vec3 }[] = [];
  for (let row = 0; row < centres.length; row++) {
    const tangent = tangents[row]!;
    const projected = subtract(normal, multiply(tangent, dot(normal, tangent)));
    if (length(projected) < 0.1) fail('Tube bend is too abrupt; add a wider bend or reduce the radius');
    normal = unit(projected); const binormal = unit(cross(tangent, normal)); rings.push({ normal, binormal });
    for (let column = 0; column <= TUBE_RADIAL_STEPS; column++) {
      const angle = column / TUBE_RADIAL_STEPS * Math.PI * 2, radial = add(multiply(normal, Math.cos(angle)), multiply(binormal, Math.sin(angle)));
      vertex(output, add(centres[row]!, multiply(radial, radius)), radial, column / TUBE_RADIAL_STEPS * turns, distances[row]! / repeat);
    }
  }
  for (let row = 0; row < centres.length - 1; row++) for (let column = 0; column < TUBE_RADIAL_STEPS; column++) {
    const a = row * (TUBE_RADIAL_STEPS + 1) + column, b = a + 1, d = a + TUBE_RADIAL_STEPS + 1, c = d + 1;
    output.indices.push(a, b, d, b, c, d);
  }
  for (const row of [0, centres.length - 1]) {
    const outward = multiply(tangents[row]!, row === 0 ? -1 : 1), { normal: n, binormal: b } = rings[row]!, centre = vertex(output, centres[row]!, outward, 0, 0);
    for (let column = 0; column <= TUBE_RADIAL_STEPS; column++) {
      const angle = column / TUBE_RADIAL_STEPS * Math.PI * 2, u = Math.cos(angle) * radius, v = Math.sin(angle) * radius;
      vertex(output, add(centres[row]!, add(multiply(n, u), multiply(b, v))), outward, u / repeat, v / repeat);
    }
    for (let column = 0; column < TUBE_RADIAL_STEPS; column++) { const a = centre + 1 + column, b = a + 1; output.indices.push(centre, row === 0 ? b : a, row === 0 ? a : b); }
  }
  return output;
}

/** Fixed algorithms only: input never selects executable code or arbitrary meshes. */
export function qualityGeometry(geometry: QualityGeometry, textureScale: number): QualityMesh {
  const output = geometry.type === 'rounded-box' ? roundedBox(geometry, textureScale) : geometry.type === 'sphere' ? sphere(geometry.radius, textureScale) : geometry.type === 'lathe' ? lathe(geometry.profile, textureScale) : tube(geometry, textureScale);
  // Validate the actual Float32 mesh that will be saved, including tube foldovers.
  output.positions = Array.from(new Float32Array(output.positions));
  output.normals = Array.from(new Float32Array(output.normals));
  output.uvs = Array.from(new Float32Array(output.uvs));
  for (let i = 0; i < output.indices.length; i += 3) {
    const ids = output.indices.slice(i, i + 3), points = ids.map(id => output.positions.slice(id * 3, id * 3 + 3) as Vec3), normals = ids.map(id => output.normals.slice(id * 3, id * 3 + 3) as Vec3);
    const ab = subtract(points[1]!, points[0]!), ac = subtract(points[2]!, points[0]!), face = cross(ab, ac), area = length(face);
    if (!Number.isFinite(area) || area <= length(ab) * length(ac) * 1e-8 || dot(face, add(add(normals[0]!, normals[1]!), normals[2]!)) <= 0) fail('Shape produces collapsed or inverted triangles; use a wider bend, larger radius or less extreme proportions');
  }
  return output;
}
