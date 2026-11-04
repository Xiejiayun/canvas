import { SCENE_SKETCH_LIMITS, SceneError } from './types.js';

export type Point2 = [number, number];
export type Curve = { type: 'line'; start: Point2; end: Point2 } | {
  type: 'arc' | 'circle'; start: Point2; end: Point2; center: Point2; radius: number; angle: number; sweep: number;
};
export const TAU = 2 * Math.PI;
const EPS = SCENE_SKETCH_LIMITS.tolerance;
const sub = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point2, b: Point2): number => a[0] * b[0] + a[1] * b[1];
export const distance = (a: Point2, b: Point2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mod = (angle: number): number => ((angle % TAU) + TAU) % TAU;
export const circlePoint = (center: Point2, radius: number, angle: number): Point2 => [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
function invalid(message: string): never { throw new SceneError('invalid_contour', message); }
function arcFraction(curve: Exclude<Curve, { type: 'line' }>, point: Point2): number {
  const angle = Math.atan2(point[1] - curve.center[1], point[0] - curve.center[0]);
  const delta = curve.sweep > 0 ? mod(angle - curve.angle) : mod(curve.angle - angle);
  return delta / Math.abs(curve.sweep);
}
function onArc(curve: Exclude<Curve, { type: 'line' }>, point: Point2, tolerance: number = EPS): boolean {
  return curve.type === 'circle' || distance(curve.start, point) <= tolerance || distance(curve.end, point) <= tolerance || arcFraction(curve, point) <= 1;
}
function unique(points: Point2[]): Point2[] { return points.filter((point, index) => !points.slice(0, index).some(other => distance(point, other) <= EPS)); }
type Intersection = { points: Point2[]; overlap: boolean };
function lines(a: Extract<Curve, { type: 'line' }>, b: Extract<Curve, { type: 'line' }>): Intersection {
  const da = sub(a.end, a.start), db = sub(b.end, b.start), offset = sub(b.start, a.start);
  const la = Math.hypot(...da), lb = Math.hypot(...db), denominator = cross(da, db);
  if (Math.abs(denominator) <= Number.EPSILON * la * lb * 16) {
    if (Math.abs(cross(offset, da)) / la > EPS) return { points: [], overlap: false };
    const t0 = dot(offset, da) / (la * la), t1 = t0 + dot(db, da) / (la * la);
    const low = Math.max(0, Math.min(t0, t1)), high = Math.min(1, Math.max(t0, t1));
    if (high < low - EPS / la) return { points: [], overlap: false };
    return { points: [[a.start[0] + low * da[0], a.start[1] + low * da[1]]], overlap: (high - low) * la > EPS };
  }
  const t = cross(offset, db) / denominator, u = cross(offset, da) / denominator;
  return { points: t >= -EPS / la && t <= 1 + EPS / la && u >= -EPS / lb && u <= 1 + EPS / lb ? [[a.start[0] + t * da[0], a.start[1] + t * da[1]]] : [], overlap: false };
}
function lineCircle(line: Extract<Curve, { type: 'line' }>, curve: Exclude<Curve, { type: 'line' }>): Intersection {
  const delta = sub(line.end, line.start), length = Math.hypot(...delta), direction: Point2 = [delta[0] / length, delta[1] / length], center = sub(curve.center, line.start);
  const projection = dot(center, direction), perpendicular = Math.abs(cross(center, direction));
  if (perpendicular > curve.radius + EPS) return { points: [], overlap: false };
  // Keep the two real roots even arbitrarily close to tangency. Collapsing
  // them to the projection can move both outside a finite segment/arc domain.
  const half = Math.sqrt(Math.max(0, (curve.radius - perpendicular) * (curve.radius + perpendicular)));
  const points = [projection - half, projection + half].filter(t => t >= -EPS && t <= length + EPS)
    .map((t): Point2 => [line.start[0] + t * direction[0], line.start[1] + t * direction[1]]).filter(point => onArc(curve, point));
  return { points: unique(points), overlap: false };
}
function arcIntervals(curve: Exclude<Curve, { type: 'line' }>): [number, number][] {
  if (curve.type === 'circle') return [[0, TAU]];
  const start = mod(curve.sweep > 0 ? curve.angle : curve.angle + curve.sweep), end = start + Math.abs(curve.sweep);
  return end <= TAU ? [[start, end]] : [[start, TAU], [0, end - TAU]];
}
function circles(a: Exclude<Curve, { type: 'line' }>, b: Exclude<Curve, { type: 'line' }>): Intersection {
  const d = distance(a.center, b.center);
  if (d <= EPS && Math.abs(a.radius - b.radius) <= EPS) {
    const overlap = arcIntervals(a).some(left => arcIntervals(b).some(right => Math.min(left[1], right[1]) - Math.max(left[0], right[0]) > EPS / a.radius));
    return { overlap, points: unique([a.start, a.end, b.start, b.end].filter(point => onArc(a, point) && onArc(b, point))) };
  }
  if (d <= EPS || d > a.radius + b.radius + EPS || d < Math.abs(a.radius - b.radius) - EPS) return { points: [], overlap: false };
  const along = (d * d + (a.radius - b.radius) * (a.radius + b.radius)) / (2 * d);
  const half = Math.sqrt(Math.max(0, (a.radius - along) * (a.radius + along)));
  const direction = sub(b.center, a.center).map(value => value / d) as Point2;
  const points = [-half, half].map((offset): Point2 => [a.center[0] + along * direction[0] - offset * direction[1], a.center[1] + along * direction[1] + offset * direction[0]]);
  return { overlap: false, points: unique(points.filter(point => onArc(a, point) && onArc(b, point))) };
}
function intersections(a: Curve, b: Curve): Intersection {
  const result = a.type === 'line' ? b.type === 'line' ? lines(a, b) : lineCircle(a, b) : b.type === 'line' ? lineCircle(b, a) : circles(a, b);
  // Near tangency, square-root error can move a real endpoint intersection
  // outside the finite segment/arc. Check source endpoints by distance too;
  // this never moves an endpoint or repairs an open contour.
  const tolerance = EPS + endpointRoundoff(a) + endpointRoundoff(b);
  const onCurve = (point: Point2, curve: Curve): boolean => curve.type === 'line'
    ? pointSegmentDistance(point, curve.start, curve.end) <= tolerance
    : Math.abs(distance(point, curve.center) - curve.radius) <= tolerance && onArc(curve, point, tolerance);
  if (a.type !== 'circle') for (const point of [a.start, a.end]) if (onCurve(point, b)) result.points.push(point);
  if (b.type !== 'circle') for (const point of [b.start, b.end]) if (onCurve(point, a)) result.points.push(point);
  return result;
}
function bounds(curve: Curve): [number, number, number, number] {
  return curve.type === 'line' ? [Math.min(curve.start[0], curve.end[0]), Math.min(curve.start[1], curve.end[1]), Math.max(curve.start[0], curve.end[0]), Math.max(curve.start[1], curve.end[1])] : [curve.center[0] - curve.radius, curve.center[1] - curve.radius, curve.center[0] + curve.radius, curve.center[1] + curve.radius];
}
const separated = (a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>, tolerance: number): boolean => a[0] > b[2] + tolerance || b[0] > a[2] + tolerance || a[1] > b[3] + tolerance || b[1] > a[3] + tolerance;
export function endpointRoundoff(curve: Curve): number {
  return Number.EPSILON * 64 * Math.max(1e-5, ...curve.start.map(Math.abs), ...curve.end.map(Math.abs), ...(curve.type === 'line' ? [] : [...curve.center.map(Math.abs), curve.radius]));
}
function nearbyPairs<T extends { box: ReturnType<typeof bounds> }>(entries: T[], tolerance: number, visit: (a: T, b: T) => void): void {
  const sorted = [...entries].sort((a, b) => a.box[0] - b.box[0]); let active: T[] = [];
  for (const entry of sorted) {
    active = active.filter(previous => previous.box[2] + tolerance >= entry.box[0]);
    for (const previous of active) if (!separated(previous.box, entry.box, tolerance)) visit(previous, entry);
    active.push(entry);
  }
}

/** Continuous ray crossings, including arc extrema and half-open endpoints. */
function contains(loop: Curve[], point: Point2): boolean {
  let winding = 0;
  for (const curve of loop) {
    if (curve.type === 'line') {
      const { start, end } = curve;
      if ((start[1] <= point[1] && end[1] > point[1]) || (start[1] > point[1] && end[1] <= point[1])) {
        const x = start[0] + (point[1] - start[1]) * (end[0] - start[0]) / (end[1] - start[1]);
        if (x > point[0]) winding += end[1] > start[1] ? 1 : -1;
      }
    } else {
      const y = (point[1] - curve.center[1]) / curve.radius;
      if (Math.abs(y) >= 1) continue; // An extremum touches the ray, without crossing it.
      const angle = Math.asin(y);
      for (const theta of [angle, Math.PI - angle]) {
        const hit = circlePoint(curve.center, curve.radius, theta), upward = curve.sweep * Math.cos(theta) > 0;
        const tolerance = endpointRoundoff(curve);
        if (hit[0] <= point[0] || !onArc(curve, hit, tolerance)) continue;
        if (curve.type !== 'circle') {
          if (distance(hit, curve.start) <= tolerance && !upward) continue;
          if (distance(hit, curve.end) <= tolerance && upward) continue;
        }
        winding += upward ? 1 : -1;
      }
    }
  }
  return winding !== 0;
}

/** Validates the actual curves before any chord approximation or triangulation. */
export function validateContours(loops: Curve[][]): void {
  for (const loop of loops) {
    if (!loop.length) invalid('A contour cannot be empty');
    if (loop.some(curve => curve.type === 'circle') && loop.length !== 1) invalid('A full circle must be the sole primitive of its contour');
    for (let i = 0; i < loop.length; i++) {
      const current = loop[i]!, next = loop[(i + 1) % loop.length]!;
      // Lines must share exact source endpoints. Trigonometric endpoints only
      // permit machine roundoff at their scale, never a user-sized gap repair.
      const closureTolerance = current.type === 'line' && next.type === 'line' ? 0 : endpointRoundoff(current) + endpointRoundoff(next);
      if (distance(current.end, next.start) > closureTolerance) invalid('Contour is open or primitives are out of order');
    }
  }
  const entries = loops.flatMap((loop, loopIndex) => loop.map((curve, index) => ({ curve, index, loopIndex, length: loop.length, box: bounds(curve) })));
  nearbyPairs(entries, EPS, (a, b) => {
    const result = intersections(a.curve, b.curve), allowed: Point2[] = [];
    if (a.loopIndex === b.loopIndex) {
      if ((a.index + 1) % a.length === b.index) allowed.push(a.curve.end);
      if ((b.index + 1) % b.length === a.index) allowed.push(b.curve.end);
    }
    if (result.overlap || result.points.some(point => !allowed.some(endpoint => distance(point, endpoint) <= EPS))) invalid(a.loopIndex === b.loopIndex ? 'Contour overlaps, crosses or touches itself' : 'Contours intersect or touch');
  });
  for (let i = 0; i < loops.length; i++) for (let j = i + 1; j < loops.length; j++) {
    if (i === 0) { if (!contains(loops[0]!, loops[j]![0]!.start)) invalid('A hole is outside the outer contour'); }
    else if (contains(loops[i]!, loops[j]![0]!.start) || contains(loops[j]!, loops[i]![0]!.start)) invalid('Nested holes are unsupported');
  }
}
function pointSegmentDistance(point: Point2, a: Point2, b: Point2): number {
  const delta = sub(b, a), denominator = dot(delta, delta), t = Math.max(0, Math.min(1, dot(sub(point, a), delta) / denominator));
  return distance(point, [a[0] + delta[0] * t, a[1] + delta[1] * t]);
}
/** A separation certificate prevents Float32 perturbations changing topology. */
export function validateQuantizedClearance(loops: Point2[][], displacement: number): void {
  const edges = loops.flatMap((loop, loopIndex) => loop.map((start, index) => {
    const curve: Extract<Curve, { type: 'line' }> = { type: 'line', start, end: loop[(index + 1) % loop.length]! };
    return { curve, box: bounds(curve), loopIndex, index, length: loop.length };
  }));
  const clearance = 2 * displacement + EPS;
  nearbyPairs(edges, clearance, (a, b) => {
    if (a.loopIndex === b.loopIndex && ((a.index + 1) % a.length === b.index || (b.index + 1) % b.length === a.index)) return;
    if (Math.min(pointSegmentDistance(a.curve.start, b.curve.start, b.curve.end), pointSegmentDistance(a.curve.end, b.curve.start, b.curve.end), pointSegmentDistance(b.curve.start, a.curve.start, a.curve.end), pointSegmentDistance(b.curve.end, a.curve.start, a.curve.end)) <= clearance) throw new SceneError('geometry_precision', 'Contour clearance is too small to preserve topology in Float32');
  });
}
/** Includes corner altitudes: a triangle has no pair of nonadjacent edges. */
export function validateQuantizedVertexClearance(loops: Point2[][], displacement: number): void {
  type Entry = { box: ReturnType<typeof bounds>; loopIndex: number; index: number; length: number; point?: Point2; curve?: Extract<Curve, { type: 'line' }> };
  const entries: Entry[] = loops.flatMap((loop, loopIndex) => loop.flatMap((start, index): Entry[] => {
    const curve: Extract<Curve, { type: 'line' }> = { type: 'line', start, end: loop[(index + 1) % loop.length]! };
    return [{ box: [start[0], start[1], start[0], start[1]], loopIndex, index, length: loop.length, point: start },
      { box: bounds(curve), loopIndex, index, length: loop.length, curve }];
  }));
  const clearance = 2 * displacement + EPS;
  nearbyPairs(entries, clearance, (a, b) => {
    const vertex = a.point ? a : b, edge = a.point ? b : a;
    if (!vertex.point || !edge.curve) return;
    if (vertex.loopIndex === edge.loopIndex && (vertex.index === edge.index || vertex.index === (edge.index + 1) % edge.length)) return;
    if (pointSegmentDistance(vertex.point, edge.curve.start, edge.curve.end) <= clearance) throw new SceneError('geometry_precision', 'Revolve profile corner or contour clearance is too small to preserve topology in Float32');
  });
}
export function curveSegments(curve: Curve): number {
  return curve.type === 'line' ? 1 : curve.type === 'circle' ? SCENE_SKETCH_LIMITS.circleSegments : Math.max(1, Math.ceil(Math.abs(curve.sweep) / TAU * SCENE_SKETCH_LIMITS.circleSegments));
}
export function tessellate(loop: Curve[]): Point2[] {
  return loop.flatMap(curve => Array.from({ length: curveSegments(curve) }, (_, index): Point2 => curve.type === 'line' ? [...curve.start] : circlePoint(curve.center, curve.radius, curve.angle + curve.sweep * index / curveSegments(curve))));
}
export function polygonArea(points: Point2[]): number {
  const origin = points[0]!; let twice = 0;
  for (let i = 1; i < points.length - 1; i++) twice += cross(sub(points[i]!, origin), sub(points[i + 1]!, origin));
  return twice / 2;
}
export function curveArea(loop: Curve[]): number {
  const origin = loop[0]!.start;
  return loop.reduce((sum, curve) => {
    const start = sub(curve.start, origin), end = sub(curve.end, origin);
    if (curve.type === 'line') return sum + cross(start, end) / 2;
    const center = sub(curve.center, origin);
    return sum + (center[0] * (end[1] - start[1]) - center[1] * (end[0] - start[0]) + curve.radius ** 2 * curve.sweep) / 2;
  }, 0);
}
export function polygonCurves(points: Point2[]): Curve[] { return points.map((start, index) => ({ type: 'line', start, end: points[(index + 1) % points.length]! })); }
