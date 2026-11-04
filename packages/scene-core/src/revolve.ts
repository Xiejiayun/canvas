import { addEdge, cross3, meshMetrics, point3, subtract3, type Edge } from './mesh-validation.js';
import { curveArea, distance, endpointRoundoff, polygonArea, TAU, validateQuantizedVertexClearance, type Curve, type Point2 } from './sketch-curves.js';
import type { SketchEvaluation } from './sketches.js';
import { SCENE_REVOLVE_LIMITS, SCENE_SKETCH_LIMITS, SceneError, type MeshGeometry, type RevolveNode, type Sketch, type Vec3 } from './types.js';

const EPS = SCENE_SKETCH_LIMITS.tolerance;
function failure(code: string, message: string): never { throw new SceneError(code, message); }
const mod = (angle: number): number => ((angle % TAU) + TAU) % TAU;

/** Count before allocating rings or triangles; an exact full turn has no end caps. */
export function revolveAllocation(points: number, holes: number, node: RevolveNode): { vertices: number; triangles: number } {
  if (!Number.isFinite(node.angle) || node.angle === 0 || Math.abs(node.angle) > TAU) failure('invalid_angle', 'Revolve angle must be nonzero and at most one signed full turn');
  if (!Number.isSafeInteger(node.segments) || node.segments < 3 || node.segments > SCENE_REVOLVE_LIMITS.segments) failure('budget_exceeded', `Revolve segments must be an integer from 3 to ${SCENE_REVOLVE_LIMITS.segments}`);
  const full = Math.abs(node.angle) === TAU;
  return { vertices: points * (node.segments + Number(!full)), triangles: 2 * points * node.segments + (full ? 0 : 2 * (points + 2 * holes - 2)) };
}

function axisCoordinates(node: RevolveNode): { point: (point: Point2) => Point2; curve: (curve: Curve) => Curve; direction: Point2 } {
  const { origin, direction } = node.axis, norm = Math.hypot(...direction);
  if (origin.some(value => !Number.isFinite(value) || Math.abs(value) > SCENE_SKETCH_LIMITS.coordinate) || direction.some(value => !Number.isFinite(value)) || Math.abs(norm - 1) > 1e-10) failure('invalid_axis', 'Revolve axis must have a bounded origin and a unit direction in the sketch plane');
  // Normalize only the accepted unit-vector roundoff, preserving the axis line.
  const [dx, dy] = direction.map(value => value / norm) as Point2;
  const point = ([x, y]: Point2): Point2 => [(x - origin[0]) * dy - (y - origin[1]) * dx, (x - origin[0]) * dx + (y - origin[1]) * dy];
  const curve = (source: Curve): Curve => source.type === 'line' ? { type: 'line', start: point(source.start), end: point(source.end) } : {
    ...source, start: point(source.start), end: point(source.end), center: point(source.center),
    angle: Math.atan2(dx * Math.cos(source.angle) + dy * Math.sin(source.angle), dy * Math.cos(source.angle) - dx * Math.sin(source.angle)),
  };
  return { point, curve, direction: [dx, dy] };
}

/** Analytic extrema include arc interiors, even when no tessellated vertex reaches them. */
function radialRange(curves: Curve[][]): { min: number; max: number; roundoff: number } {
  let min = Infinity, max = -Infinity, roundoff = 0;
  for (const curve of curves.flat()) {
    const values = [curve.start[0], curve.end[0]];
    if (curve.type !== 'line') for (const angle of [0, Math.PI]) {
      const travelled = mod(curve.sweep > 0 ? angle - curve.angle : curve.angle - angle);
      if (curve.type === 'circle' || travelled <= Math.abs(curve.sweep) + Number.EPSILON * 128) values.push(curve.center[0] + curve.radius * Math.cos(angle));
    }
    min = Math.min(min, ...values); max = Math.max(max, ...values); roundoff = Math.max(roundoff, endpointRoundoff(curve));
  }
  return { min, max, roundoff };
}

/** Green's theorem: first radial moment = 1/2 ∮ r² dh. Shift r to avoid cancellation. */
function loopMoment(loop: Curve[]): number {
  const origin = loop[0]!.start[0]; let moment = 0;
  for (const curve of loop) {
    const r0 = curve.start[0] - origin, r1 = curve.end[0] - origin;
    if (curve.type === 'line') moment += (curve.end[1] - curve.start[1]) * (r0 * r0 + r0 * r1 + r1 * r1) / 6;
    else {
      const c = curve.center[0] - origin, radius = curve.radius;
      if (curve.type === 'circle') { moment += Math.PI * radius * radius * c; continue; }
      const a = curve.angle, b = a + curve.sweep, middle = (a + b) / 2;
      const sine = 2 * Math.cos(middle) * Math.sin(curve.sweep / 2), sine2 = 2 * Math.cos(2 * middle) * Math.sin(curve.sweep);
      const sa = Math.sin(a), sb = Math.sin(b), sine3 = sine * (sa * sa + sa * sb + sb * sb);
      moment += radius * c * c * sine / 2 + radius * radius * c * (curve.sweep + sine2 / 2) / 2 + radius ** 3 * (sine - sine3 / 3) / 2;
    }
  }
  return moment + origin * curveArea(loop);
}
function profileMoment(curves: Curve[][]): number {
  return curves.reduce((sum, loop, index) => sum + loopMoment(loop) * Math.sign(curveArea(loop)) * (index ? -1 : 1), 0);
}
function polygonMoment(loops: Point2[][]): number {
  return loops.reduce((sum, loop) => {
    const origin = loop[0]!; let moment = origin[0] * polygonArea(loop);
    for (let i = 1; i < loop.length - 1; i++) {
      const b = loop[i]!, c = loop[i + 1]!, twiceArea = (b[0] - origin[0]) * (c[1] - origin[1]) - (c[0] - origin[0]) * (b[1] - origin[1]);
      moment += twiceArea * (b[0] + c[0] - 2 * origin[0]) / 6;
    }
    return sum + moment;
  }, 0);
}

/** Version-4 support is a profile strictly on either side of the axis, without poles. */
export function revolveSketch(sketch: Sketch, evaluated: SketchEvaluation, node: RevolveNode): MeshGeometry {
  const allocation = revolveAllocation(evaluated.points.length, evaluated.loops.length - 1, node);
  if (allocation.vertices > SCENE_REVOLVE_LIMITS.meshVertices || allocation.triangles > SCENE_SKETCH_LIMITS.meshTriangles) failure('budget_exceeded', 'Revolve mesh exceeds the shared vertex or triangle budget');
  const coordinates = axisCoordinates(node), curves = evaluated.curves.map(loop => loop.map(coordinates.curve)), range = radialRange(curves);
  const tolerance = EPS + range.roundoff;
  if (range.min <= tolerance && range.max >= -tolerance) failure('axis_intersection', 'The continuous profile touches or crosses the rotation axis; axis contact is unsupported');
  const side = range.min > tolerance ? 1 : -1, minRadius = side > 0 ? range.min : -range.max, maxRadius = Math.max(Math.abs(range.min), Math.abs(range.max));
  const points = evaluated.points.map(coordinates.point), loops = evaluated.loops.map(loop => loop.map(coordinates.point));
  const analyticMoment = profileMoment(curves) * side, discreteMoment = polygonMoment(loops) * side;
  const momentError = maxRadius * evaluated.areaErrorBound + maxRadius * evaluated.analyticArea * Number.EPSILON * 256;
  if (analyticMoment <= 0 || discreteMoment <= 0 || !Number.isFinite(analyticMoment) || Math.abs(analyticMoment - discreteMoment) > momentError) failure('geometry_precision', 'Revolve first moments exceed the supported analytic precision');
  const angle = Math.abs(node.angle), full = angle === TAU, step = angle / node.segments, radialScale = Math.cos(step / 2), rings = node.segments + Number(!full), n = points.length;
  const { origin, xAxis, yAxis } = sketch.plane, [dx, dy] = coordinates.direction, normal = cross3(xAxis, yAxis);
  const axis: Vec3 = xAxis.map((value, i) => value * dx + yAxis[i]! * dy) as Vec3;
  const radial: Vec3 = xAxis.map((value, i) => value * dy - yAxis[i]! * dx) as Vec3;
  const anchor: Vec3 = origin.map((value, i) => value + xAxis[i]! * node.axis.origin[0] + yAxis[i]! * node.axis.origin[1]) as Vec3;
  const positions: number[] = [], indices: number[] = [];
  for (let ring = 0; ring < rings; ring++) {
    const theta = node.angle * ring / node.segments, cosine = Math.cos(theta), sine = Math.sin(theta);
    for (const [radius, height] of points) for (let i = 0; i < 3; i++) positions.push(anchor[i]! + axis[i]! * height + radius * (radial[i]! * cosine - normal[i]! * sine));
  }
  if (!full) for (let i = 0; i < evaluated.indices.length; i += 3) {
    const a = evaluated.indices[i]!, b = evaluated.indices[i + 1]!, c = evaluated.indices[i + 2]!, end = node.segments * n;
    indices.push(a, c, b, a + end, b + end, c + end);
  }
  for (let ring = 0; ring < node.segments; ring++) {
    const next = (ring + 1) % rings; let offset = 0;
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const a = offset + i, b = offset + (i + 1) % loop.length;
        indices.push(ring * n + a, ring * n + b, next * n + b, ring * n + a, next * n + b, next * n + a);
      }
      offset += loop.length;
    }
  }
  // The axis-positive sweep initially moves +r toward -normal. Reverse the
  // construction's extrusion winding for that known orientation, never by volume repair.
  if (side * node.angle > 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
  const edges = new Map<string, Edge>();
  for (let i = 0; i < indices.length; i += 3) { addEdge(edges, indices[i]!, indices[i + 1]!); addEdge(edges, indices[i + 1]!, indices[i + 2]!); addEdge(edges, indices[i + 2]!, indices[i]!); }
  if (indices.length !== allocation.triangles * 3 || [...edges.values()].some(edge => edge.count !== 2 || edge.direction !== 0)) failure('invalid_tessellation', 'Revolve mesh is not a closed consistently wound manifold');
  const rounded = positions.map(Math.fround), unique = new Set<string>(); let displacement = 0;
  for (let i = 0; i < allocation.vertices; i++) {
    const source = point3(positions, i), target = point3(rounded, i), key = target.join(':');
    if (target.some(value => !Number.isFinite(value)) || unique.has(key)) failure('geometry_precision', 'Revolve vertices collapse or overflow in Float32');
    unique.add(key); displacement = Math.max(displacement, Math.hypot(...subtract3(source, target)));
  }
  // Each angular cell is a positive radial scaling of the same simple profile
  // (scale >= cos(step/2)). Preserve each vertex's distance to every nonincident
  // edge, including the altitude of a thin triangle whose edges are all adjacent.
  // Separately protect angular cells, the axis void, and the open sweep's end gap.
  validateQuantizedVertexClearance(loops, 4 * displacement / radialScale);
  for (const loop of loops) for (let i = 0; i < loop.length; i++) if (distance(loop[i]!, loop[(i + 1) % loop.length]!) * radialScale <= 8 * displacement + EPS) failure('geometry_precision', 'Revolve profile edges cannot be preserved in Float32');
  const gap = full ? step : Math.min(step, TAU - angle);
  if (minRadius * radialScale * Math.min(1, 2 * Math.sin(gap / 2)) <= 8 * displacement + EPS) failure('geometry_precision', 'Revolve angular cells, axis clearance or partial-sweep end gap cannot be preserved in Float32');
  const metrics = meshMetrics(positions, indices, 0), rendered = meshMetrics(rounded, indices, 0, positions);
  const expectedVolume = node.segments * Math.sin(step) * discreteMoment, analyticVolume = angle * analyticMoment;
  if (Math.abs(metrics.volume - expectedVolume) > expectedVolume * 1e-8 || Math.abs(rendered.volume - metrics.volume) > metrics.volume * 1e-3) failure('geometry_precision', 'Revolve mesh volume exceeds the supported floating-point precision');
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const dimension = i % 3; min[dimension] = Math.min(min[dimension]!, positions[i]!); max[dimension] = Math.max(max[dimension]!, positions[i]!); }
  return { type: 'mesh', positions, indices, bounds: { min, max }, area: evaluated.area, analyticArea: evaluated.analyticArea, areaErrorBound: evaluated.areaErrorBound, volume: metrics.volume, analyticVolume,
    volumeErrorBound: angle * momentError + (angle - node.segments * Math.sin(step)) * discreteMoment + Math.abs(metrics.volume - expectedVolume) + Math.abs(rendered.volume - metrics.volume) + metrics.volume * 1e-10,
    maxChordError: evaluated.maxChordError + maxRadius * (1 - radialScale) + displacement };
}
