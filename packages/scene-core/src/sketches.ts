/*!
 * @license
 * ISC License
 *
 * Copyright (c) 2024, Mapbox
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose
 * with or without fee is hereby granted, provided that the above copyright notice
 * and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
 * FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 * OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 * THIS SOFTWARE.
 */
import earcut from 'earcut';
import { addEdge, cross3, dot3, subtract3, point3, meshMetrics, type Edge } from './mesh-validation.js';
import { revolveAllocation, revolveSketch } from './revolve.js';
import { constraintAllocation, constraintExpressions, solveSketchConstraints } from './constraints.js';
import type { ConstraintDiagnostics } from './constraint-solver.js';
import { evaluateLengthExpression, evaluatePrototype } from './parameters.js';
import { sketchDocumentSchema, revolveDocumentSchema, constraintDocumentSchema, booleanDocumentSchema, componentDocumentSchema, sketchSchema, validateSchema } from './schema.js';
import { componentDependents, evaluateComponents, type ComponentPart } from './components.js';
import { booleanDependents, evaluateBooleans } from './booleans.js';
import type { BooleanBudget } from './boolean-kernel.js';
import { spaceGeometrySource } from './space-validation.js';
import type { BooleanDocument, ComponentDocument, AssemblyDocument, MechanismDocument, SpaceDocument, GeneratedGeometry } from './types.js';
import { evaluateAssembly, type AssemblyEvaluation } from './assembly.js';
import { circlePoint, curveArea, curveSegments, distance, endpointRoundoff, polygonArea, polygonCurves, TAU, tessellate, validateContours, validateQuantizedClearance, type Curve, type Point2 } from './sketch-curves.js';
import { SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, SCENE_REVOLVE_LIMITS, SCENE_CONSTRAINT_LIMITS, SceneError, type BoxGeometry, type ConstraintDocument, type DatumPlane, type MeshGeometry, type ParameterExpression, type PrototypeDocument, type RevolveDocument, type SceneDocument, type Sketch, type SketchDocument, type SketchPrimitive, type Vec3 } from './types.js';

export interface SketchEvaluation {
  points: Point2[]; loops: Point2[][]; indices: number[]; curves: Curve[][];
  area: number; analyticArea: number; areaErrorBound: number; maxChordError: number;
}
export interface SceneGeometryEvaluation<Mesh extends GeneratedGeometry = GeneratedGeometry> {
  /** Derived meshes can share storage within one evaluation; consumers must not mutate them. */
  parameters: Record<string, number>; geometries: Record<string, BoxGeometry | Mesh>;
  /** Local volume; components sum transformed parts (overlaps are counted per part), before instance TRS. */
  volumes: Record<string, number>;
  componentDefinitions?: Record<string, readonly ComponentPart[]>;
  componentParts?: Record<string, readonly ComponentPart[]>;
  assembly?: AssemblyEvaluation;
  constraintDiagnostics?: Record<string, ConstraintDiagnostics>;
}
const EPS = SCENE_SKETCH_LIMITS.tolerance;
function failure(code: string, message: string): never { throw new SceneError(code, message); }
function limit(name: keyof typeof SCENE_SKETCH_LIMITS, count: number): void { if (count > SCENE_SKETCH_LIMITS[name]) failure('budget_exceeded', `${name}: ${count} exceeds ${SCENE_SKETCH_LIMITS[name]}`); }
function primitiveExpressions(primitive: SketchPrimitive): ParameterExpression[] {
  return primitive.type === 'line' ? [...primitive.start, ...primitive.end] : [...primitive.center, primitive.radius];
}
export const sketchExpressions = (sketch: Sketch): ParameterExpression[] => Object.values(sketch.primitives).flatMap(primitiveExpressions);
function vertexEstimate(sketch: Sketch): number {
  return Object.values(sketch.primitives).reduce((sum, primitive) => sum + (primitive.type === 'line' ? 1 : primitive.type === 'circle' ? SCENE_SKETCH_LIMITS.circleSegments : Math.max(1, Math.ceil(Math.abs(primitive.sweepAngle) / TAU * SCENE_SKETCH_LIMITS.circleSegments))), 0);
}
function validatePlane(plane: DatumPlane): void {
  if (plane.origin.some(value => Math.abs(value) > SCENE_SKETCH_LIMITS.coordinate) || Math.abs(Math.hypot(...plane.xAxis) - 1) > 1e-10 || Math.abs(Math.hypot(...plane.yAxis) - 1) > 1e-10 || Math.abs(dot3(plane.xAxis, plane.yAxis)) > 1e-10) failure('invalid_datum', 'Datum origin must be bounded and its axes must be orthonormal');
}
function resolveCurve(primitive: SketchPrimitive, parameters: Record<string, number>): Curve {
  const coordinate = (expression: ParameterExpression): number => {
    const value = evaluateLengthExpression(expression, parameters);
    if (Math.abs(value) > SCENE_SKETCH_LIMITS.coordinate) failure('invalid_dimension', 'Sketch coordinate exceeds the supported range');
    return value;
  };
  if (primitive.type === 'line') {
    const start = primitive.start.map(coordinate) as Point2, end = primitive.end.map(coordinate) as Point2;
    if (distance(start, end) < SCENE_PARAMETER_LIMITS.minDimension) failure('invalid_contour', 'Line length is below the minimum feature size');
    return { type: 'line', start, end };
  }
  const center = primitive.center.map(coordinate) as Point2, radius = coordinate(primitive.radius);
  if (radius < SCENE_PARAMETER_LIMITS.minDimension) failure('invalid_dimension', 'Curve radius is below the minimum feature size');
  if (center.some(value => Math.abs(value) + radius > SCENE_SKETCH_LIMITS.coordinate)) failure('invalid_dimension', 'Curve extent exceeds the supported coordinate range');
  const angle = primitive.type === 'circle' ? 0 : primitive.startAngle, sweep = primitive.type === 'circle' ? TAU : primitive.sweepAngle;
  if (Math.abs(sweep) * radius < SCENE_PARAMETER_LIMITS.minDimension) failure('invalid_contour', 'Arc length is below the minimum feature size');
  return { type: primitive.type, center, radius, angle, sweep, start: circlePoint(center, radius, angle), end: primitive.type === 'circle' ? circlePoint(center, radius, angle) : circlePoint(center, radius, angle + sweep) };
}
function validateCaps(points: Point2[], loops: Point2[][], indices: number[], area: number): void {
  const boundary = new Map<string, Edge>(), edges = new Map<string, Edge>(), faces = new Set<string>(); let offset = 0, total = 0;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) addEdge(boundary, offset + i, offset + (i + 1) % loop.length);
    offset += loop.length;
  }
  if (indices.length !== (points.length + 2 * (loops.length - 1) - 2) * 3) failure('invalid_tessellation', 'Triangulation omitted source edges or vertices');
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    if (![a, b, c].every(index => Number.isSafeInteger(index) && index >= 0 && index < points.length)) failure('invalid_tessellation', 'Triangulation has an invalid index');
    const triangleArea = polygonArea([points[a]!, points[b]!, points[c]!]), key = [a, b, c].sort((x, y) => x - y).join(':');
    if (triangleArea <= EPS * EPS || faces.has(key)) failure('invalid_tessellation', 'Triangulation has a reversed, duplicate or degenerate face');
    faces.add(key); total += triangleArea; addEdge(edges, a, b); addEdge(edges, b, c); addEdge(edges, c, a);
  }
  // Positive triangles with exactly this oriented boundary cover a simple
  // planar domain once: interior edge cancellation fixes its winding number.
  // This also rejects earcut's internal filtering/repair if it drops a vertex.
  for (const [key, edge] of edges) {
    const expected = boundary.get(key);
    if (expected ? edge.count !== 1 || edge.direction !== expected.direction : edge.count !== 2 || edge.direction !== 0) failure('invalid_tessellation', 'Triangulation does not preserve the oriented contour boundary');
  }
  for (const key of boundary.keys()) if (!edges.has(key)) failure('invalid_tessellation', 'Triangulation omitted a contour edge');
  if (Math.abs(total - area) > area * 1e-10 + EPS * EPS * points.length) failure('invalid_tessellation', 'Triangulated area differs from contour area');
}

/** Fixed 256-segment full circles; signed arcs use ceil(256 × |sweep| / 2π). */
export function evaluateSketch(sketch: Sketch, parameters: Record<string, number> = {}): SketchEvaluation {
  validateSchema(sketch, sketchSchema); validatePlane(sketch.plane); limit('verticesPerSketch', vertexEstimate(sketch));
  const steps = sketchExpressions(sketch).reduce((sum, expression) => sum + expression.length, 0);
  if (steps > SCENE_PARAMETER_LIMITS.steps) failure('budget_exceeded', `steps: ${steps} exceeds ${SCENE_PARAMETER_LIMITS.steps}`);
  const used = new Set<string>(), retired = new Set(sketch.retiredPrimitiveIds);
  const loops = [sketch.outer, ...sketch.holes].map(ids => ids.map(id => {
    if (used.has(id)) failure('invalid_contour', 'A primitive may belong to exactly one contour');
    if (retired.has(id)) failure('retired_identity', `Primitive ${id} is retired`);
    used.add(id); const primitive = sketch.primitives[id]; if (!primitive) failure('invalid_contour', `Primitive ${id} does not exist`);
    return resolveCurve(primitive, parameters);
  }));
  if (used.size !== Object.keys(sketch.primitives).length) failure('invalid_contour', 'Every primitive must belong to a contour');
  validateContours(loops);
  const polygons = loops.map(tessellate);
  for (const polygon of polygons) if (polygon.length < 3 || polygonArea(polygon) === 0 || polygon.some((point, index) => distance(point, polygon[(index + 1) % polygon.length]!) <= EPS)) failure('invalid_tessellation', 'Fixed tessellation produces a degenerate contour');
  // A continuously valid curved domain can still be invalid after replacing
  // arcs by chords, e.g. a small hole inside an outer arc's chordal error band.
  validateContours(polygons.map(polygonCurves));
  const analyticArea = Math.abs(curveArea(loops[0]!)) - loops.slice(1).reduce((sum, loop) => sum + Math.abs(curveArea(loop)), 0);
  const area = Math.abs(polygonArea(polygons[0]!)) - polygons.slice(1).reduce((sum, polygon) => sum + Math.abs(polygonArea(polygon)), 0);
  if (analyticArea <= EPS * EPS || area <= EPS * EPS) failure('invalid_contour', 'Contour encloses no positive area');
  let areaErrorBound = 0, maxChordError = 0;
  for (const loop of loops) {
    const perimeter = loop.reduce((sum, curve) => sum + (curve.type === 'line' ? distance(curve.start, curve.end) : curve.radius * Math.abs(curve.sweep)), 0);
    const roundoff = Math.max(...loop.map(endpointRoundoff));
    areaErrorBound += roundoff * perimeter * 4;
    maxChordError = Math.max(maxChordError, roundoff * 2);
  }
  for (const loop of loops) for (const curve of loop) if (curve.type !== 'line') {
    const n = curveSegments(curve), theta = Math.abs(curve.sweep);
    areaErrorBound += curve.radius ** 2 * (theta - n * Math.sin(theta / n)) / 2;
    maxChordError = Math.max(maxChordError, curve.radius * (1 - Math.cos(theta / n / 2)));
  }
  const normalized = polygons.map((polygon, index) => (polygonArea(polygon) > 0) === (index === 0) ? polygon : [...polygon].reverse());
  const points = normalized.flat(), holes: number[] = []; let offset = normalized[0]!.length;
  for (const loop of normalized.slice(1)) { holes.push(offset); offset += loop.length; }
  // Local translation protects earcut's predicates against large coordinate
  // origins. This changes neither source coordinates nor the output vertices.
  const origin = points[0]!, flat = points.flatMap(point => [point[0] - origin[0], point[1] - origin[1]]), indices = earcut(flat, holes, 2);
  validateCaps(points, normalized, indices, area);
  if (Math.abs(area - analyticArea) > areaErrorBound + area * 1e-12) failure('geometry_precision', 'Analytic and tessellated areas exceed the declared error bound');
  return { points, loops: normalized, indices, curves: loops, area, analyticArea, areaErrorBound: areaErrorBound + area * 1e-12, maxChordError };
}
export function previewSketchExtrusion(sketch: Sketch, height: number): MeshGeometry {
  return extrudeSketch(sketch, evaluateSketch(sketch), height);
}
function extrudeSketch(sketch: Sketch, evaluated: SketchEvaluation, height: number): MeshGeometry {
  if (!Number.isFinite(height) || height < SCENE_PARAMETER_LIMITS.minDimension || height > SCENE_PARAMETER_LIMITS.maxDimension) failure('invalid_dimension', 'Extrusion height is outside the supported positive range');
  const { points, indices: cap } = evaluated, { origin, xAxis, yAxis } = sketch.plane, normal = cross3(xAxis, yAxis), n = points.length;
  const triangles = 2 * cap.length / 3 + 2 * n; limit('meshTriangles', triangles);
  const positions: number[] = [], indices: number[] = [];
  for (const depth of [0, height]) for (const [x, y] of points) for (let axis = 0; axis < 3; axis++) positions.push(origin[axis]! + xAxis[axis]! * x + yAxis[axis]! * y + normal[axis]! * depth);
  for (let i = 0; i < cap.length; i += 3) indices.push(cap[i]!, cap[i + 2]!, cap[i + 1]!);
  for (let i = 0; i < cap.length; i += 3) indices.push(cap[i]! + n, cap[i + 1]! + n, cap[i + 2]! + n);
  let offset = 0;
  for (const loop of evaluated.loops) {
    for (let i = 0; i < loop.length; i++) { const a = offset + i, b = offset + (i + 1) % loop.length; indices.push(a, b, b + n, a, b + n, a + n); }
    offset += loop.length;
  }
  const edges = new Map<string, Edge>();
  for (let i = 0; i < indices.length; i += 3) { addEdge(edges, indices[i]!, indices[i + 1]!); addEdge(edges, indices[i + 1]!, indices[i + 2]!); addEdge(edges, indices[i + 2]!, indices[i]!); }
  if ([...edges.values()].some(edge => edge.count !== 2 || edge.direction !== 0)) failure('invalid_tessellation', 'Extrusion mesh is not a closed consistently wound manifold');
  const rounded = positions.map(Math.fround), unique = new Set<string>(); let displacement = 0;
  for (let i = 0; i < positions.length / 3; i++) {
    const source = point3(positions, i), target = point3(rounded, i), key = target.join(':');
    if (unique.has(key)) failure('geometry_precision', 'Distinct mesh vertices collapse in Float32');
    unique.add(key); displacement = Math.max(displacement, Math.hypot(...subtract3(source, target)));
  }
  if (height <= 2 * displacement + EPS) failure('geometry_precision', 'Extrusion height cannot be preserved in Float32');
  validateQuantizedClearance(evaluated.loops, displacement);
  const metrics = meshMetrics(positions, indices, cap.length), rendered = meshMetrics(rounded, indices, cap.length, positions);
  if (Math.abs(metrics.volume - evaluated.area * height) > evaluated.area * height * 1e-8 || Math.abs(rendered.area - metrics.area) > metrics.area * 1e-3 || Math.abs(rendered.volume - metrics.volume) > metrics.volume * 1e-3) failure('geometry_precision', 'Derived mesh exceeds the supported floating-point precision');
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const axis = i % 3; min[axis] = Math.min(min[axis]!, positions[i]!); max[axis] = Math.max(max[axis]!, positions[i]!); }
  return { type: 'mesh', positions, indices, bounds: { min, max }, analyticArea: evaluated.analyticArea, area: metrics.area, volume: metrics.volume, analyticVolume: evaluated.analyticArea * height,
    areaErrorBound: evaluated.areaErrorBound + Math.abs(metrics.area - evaluated.area) + Math.abs(rendered.area - metrics.area) + metrics.area * 1e-10,
    volumeErrorBound: evaluated.areaErrorBound * height + Math.abs(metrics.volume - evaluated.area * height) + Math.abs(rendered.volume - metrics.volume) + metrics.volume * 1e-10, maxChordError: evaluated.maxChordError };
}

export function sketchDependents(document: SceneDocument, ids: readonly string[]): string[] {
  if (document.version === 1 || document.version === 2) return [];
  const affected = new Set(ids);
  const direct = Object.entries(document.scene.nodes).filter(([, node]) => (node.kind === 'extrusion' || node.kind === 'revolve') && affected.has(node.sketchId)).map(([id]) => id);
  return [...new Set([...direct, ...booleanDependents(document, direct), ...componentDependents(document, direct)])].sort();
}
/**
 * Per-document WeakMap memoization for `evaluateSceneGeometry`.
 *
 * Callers (especially tests) may mutate a document object in place between
 * evaluations, so each entry stores a compact structural fingerprint of the
 * geometry-relevant document fields and verifies it before returning a cached
 * evaluation. When the document is immutable (all React / SceneSession renders
 * across inspector panels + viewport), the fingerprint matches and skips full
 * schema validation, constraint solving, extrusion/revolve, CSG, component
 * expansion, and assembly solving.
 */
const sceneGeometryCache = new WeakMap<object, { snapshot: unknown; evaluation: SceneGeometryEvaluation }>();

function structuralEqualPlain(a: unknown, b: unknown, seen: Set<object>): boolean {
  if (Object.is(a, b) && (a === null || typeof a !== 'object')) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (seen.has(a)) return false;
  seen.add(a);
  try {
    const aArr = Array.isArray(a);
    const bArr = Array.isArray(b);
    if (aArr || bArr) {
      if (!aArr || !bArr || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!structuralEqualPlain(a[i], b[i], seen)) return false;
      }
      return true;
    }
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    let aCount = 0;
    for (const key in aObj) {
      if (!Object.hasOwn(aObj, key)) continue;
      aCount++;
      if (!Object.hasOwn(bObj, key) || !structuralEqualPlain(aObj[key], bObj[key], seen)) return false;
    }
    let bCount = 0;
    for (const key in bObj) {
      if (Object.hasOwn(bObj, key)) bCount++;
    }
    return aCount === bCount;
  } finally {
    seen.delete(a);
  }
}

function clonePlainForSnapshot(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('cycle');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array<unknown>(value.length);
      for (let i = 0; i < value.length; i++) out[i] = clonePlainForSnapshot(value[i], seen);
      return out;
    }
    const src = value as Record<string, unknown>;
    const dst: Record<string, unknown> = {};
    for (const key in src) {
      if (Object.hasOwn(src, key)) dst[key] = clonePlainForSnapshot(src[key], seen);
    }
    return dst;
  } finally {
    seen.delete(value);
  }
}

/** Preserves the v2/v3 evaluator and budgets while adding bounded v4 consumers. */
export function evaluateSceneGeometry(document: PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument, booleanBudget?: BooleanBudget): SceneGeometryEvaluation<MeshGeometry>;
export function evaluateSceneGeometry(document: PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, booleanBudget?: BooleanBudget): SceneGeometryEvaluation;
export function evaluateSceneGeometry(document: PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, booleanBudget?: BooleanBudget): SceneGeometryEvaluation {
  // Custom boolean budgets (e.g. mesh-export shared accounting) must run fresh so their counters are charged accurately.
  if (booleanBudget === undefined && document && typeof document === 'object') {
    const cached = sceneGeometryCache.get(document);
    if (cached !== undefined && structuralEqualPlain(document, cached.snapshot, new Set())) {
      return cached.evaluation;
    }
    const evaluation = evaluateSceneGeometryInternal(document, undefined, false);
    try {
      sceneGeometryCache.set(document, { snapshot: clonePlainForSnapshot(document, new Set()), evaluation });
    } catch {
      // Ignore non-plain / cyclic test inputs
    }
    return evaluation;
  }
  return evaluateSceneGeometryInternal(document, booleanBudget, false);
}
function evaluateSceneGeometryInternal(document: PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, booleanBudget: BooleanBudget | undefined, skipSchemaValidation: boolean): SceneGeometryEvaluation {
  if (document.version === 10) return evaluateSceneGeometryInternal(spaceGeometrySource(document), booleanBudget, true);
  if (document.version === 8 || document.version === 9) {
    const assembly = evaluateAssembly(document, skipSchemaValidation);
    const { componentFrames, retiredFrameIds, fixedInstances, joints, retiredJointIds, ...scene } = document.scene;
    void componentFrames; void retiredFrameIds; void fixedInstances; void joints; void retiredJointIds;
    const result = evaluateSceneGeometryInternal({ ...document, version: 7, scene }, booleanBudget, true); result.assembly = assembly; return result;
  }
  if (document.version === 7) {
    if (!skipSchemaValidation) validateSchema(document, componentDocumentSchema);
    const { components, retiredComponentIds, ...scene } = document.scene;
    void components; void retiredComponentIds;
    const hasComponentInstance = Object.values(scene.nodes).some(node => node.kind === 'component-instance');
    const nodesForV6 = hasComponentInstance
      ? Object.fromEntries(Object.entries(scene.nodes).filter(([, node]) => node.kind !== 'component-instance'))
      : scene.nodes;
    const source: BooleanDocument = { ...document, version: 6, scene: { ...scene, nodes: nodesForV6 as BooleanDocument['scene']['nodes'] } };
    const result = evaluateSceneGeometryInternal(source, booleanBudget, true); evaluateComponents(document, result); return result;
  }
  if (document.version === 6) {
    if (!skipSchemaValidation) validateSchema(document, booleanDocumentSchema);
    const hasBoolean = Object.values(document.scene.nodes).some(node => node.kind === 'boolean');
    const nodesForV5 = hasBoolean
      ? Object.fromEntries(Object.entries(document.scene.nodes).filter(([, node]) => node.kind !== 'boolean'))
      : document.scene.nodes;
    const source: ConstraintDocument = { ...document, version: 5, scene: { ...document.scene, nodes: nodesForV5 as ConstraintDocument['scene']['nodes'] } };
    const result = evaluateSceneGeometryInternal(source, booleanBudget, true); evaluateBooleans(document, result, booleanBudget); return result;
  }
  if (document.version === 2) return evaluatePrototype(document, skipSchemaValidation);
  if (!skipSchemaValidation) validateSchema(document, document.version === 5 ? constraintDocumentSchema : document.version === 4 ? revolveDocumentSchema : sketchDocumentSchema);
  const { sketches, retiredSketchIds, nodes } = document.scene, retired = new Set(retiredSketchIds);
  const legacyScene = { unit: document.scene.unit, upAxis: document.scene.upAxis, materials: document.scene.materials, assets: document.scene.assets, views: document.scene.views, environment: document.scene.environment, retiredNodeIds: document.scene.retiredNodeIds, parameters: document.scene.parameters, retiredParameterIds: document.scene.retiredParameterIds };
  const systems = document.version === 5 ? document.scene.sketchConstraints : {};
  const extrusions = Object.entries(nodes).filter((entry): entry is [string, Extract<typeof entry[1], { kind: 'extrusion' }>] => entry[1].kind === 'extrusion');
  const revolves = Object.entries(nodes).filter((entry): entry is [string, Extract<typeof entry[1], { kind: 'revolve' }>] => entry[1].kind === 'revolve');
  limit('extrusions', extrusions.length);
  if (revolves.length > SCENE_REVOLVE_LIMITS.revolves) failure('budget_exceeded', `revolves: ${revolves.length} exceeds ${SCENE_REVOLVE_LIMITS.revolves}`);
  let primitives = 0, sourceVertices = 0, meshTriangles = 0, meshVertices = 0;
  let steps = Object.values(legacyScene.parameters).reduce((sum, parameter) => sum + parameter.expression.length, 0);
  for (const node of Object.values(nodes)) if (node.kind === 'parametric-box') steps += Object.values(node.dimensions).reduce((sum, expression) => sum + expression.length, 0); else if (node.kind === 'extrusion') steps += node.height.length;
  for (const [id, sketch] of Object.entries(sketches)) {
    if (retired.has(id)) failure('retired_identity', `Sketch ${id} was retired`);
    primitives += Object.keys(sketch.primitives).length; sourceVertices += vertexEstimate(sketch); limit('verticesPerSketch', vertexEstimate(sketch));
    steps += sketchExpressions(sketch).reduce((sum, expression) => sum + expression.length, 0);
  }
  const allocation = { variables: 0, equations: 0, matrixEntries: 0 };
  for (const [id, system] of Object.entries(systems)) {
    const sketch = sketches[id]; if (!sketch || retired.has(id)) failure('invalid_constraint_reference', `Constraint system refers to missing or retired sketch ${id}`);
    const size = constraintAllocation(sketch, system);
    for (const key of ['variables', 'equations', 'matrixEntries'] as const) { allocation[key] += size[key]; if (allocation[key] > SCENE_CONSTRAINT_LIMITS[key]) failure('budget_exceeded', `Constraint ${key}: ${allocation[key]} exceeds ${SCENE_CONSTRAINT_LIMITS[key]}`); }
    steps += constraintExpressions(system).reduce((sum, expression) => sum + expression.length, 0);
  }
  limit('primitives', primitives); limit('sourceVertices', sourceVertices);
  if (steps > SCENE_PARAMETER_LIMITS.steps) failure('budget_exceeded', `steps: ${steps} exceeds ${SCENE_PARAMETER_LIMITS.steps}`);
  for (const [, node] of extrusions) {
    const sketch = sketches[node.sketchId]; if (!sketch) failure('missing_sketch', `Sketch ${node.sketchId} does not exist`);
    meshTriangles += 4 * vertexEstimate(sketch) + 4 * sketch.holes.length - 4; limit('meshTriangles', meshTriangles);
    meshVertices += 2 * vertexEstimate(sketch);
  }
  for (const [, node] of revolves) {
    const sketch = sketches[node.sketchId]; if (!sketch) failure('missing_sketch', `Sketch ${node.sketchId} does not exist`);
    const allocation = revolveAllocation(vertexEstimate(sketch), sketch.holes.length, node);
    meshTriangles += allocation.triangles; meshVertices += allocation.vertices; limit('meshTriangles', meshTriangles);
  }
  if ((document.version === 4 || document.version === 5) && meshVertices > SCENE_REVOLVE_LIMITS.meshVertices) failure('budget_exceeded', `meshVertices: ${meshVertices} exceeds ${SCENE_REVOLVE_LIMITS.meshVertices}`);
  const hasSketchNodes = extrusions.length > 0 || revolves.length > 0;
  const nodesForV2 = hasSketchNodes
    ? Object.fromEntries(Object.entries(nodes).filter((entry): entry is [string, PrototypeDocument['scene']['nodes'][string]] => entry[1].kind !== 'extrusion' && entry[1].kind !== 'revolve'))
    : nodes as PrototypeDocument['scene']['nodes'];
  const result: SceneGeometryEvaluation = evaluatePrototype({ format: document.format, version: 2, algorithmVersion: 1, scene: { ...legacyScene, nodes: nodesForV2 } }, true);
  const budget = { work: 0 }, solvedSketches = { ...sketches };
  if (document.version === 5) result.constraintDiagnostics = {};
  for (const [id, system] of Object.entries(systems).sort(([a], [b]) => a.localeCompare(b))) {
    const solved = solveSketchConstraints(sketches[id]!, system, result.parameters, budget);
    solvedSketches[id] = solved.sketch; result.constraintDiagnostics![id] = solved.diagnostics;
  }
  const evaluated = new Map(Object.entries(solvedSketches).sort(([a], [b]) => a.localeCompare(b)).map(([id, sketch]) => [id, evaluateSketch(sketch, result.parameters)]));
  // Source/height determine the local mesh; node TRS and materials do not.
  // Allocation budgets above still count every consumer, including hidden ones.
  // Keep this cache local: callers may mutate source objects between evaluations.
  const extruded = new Map<string, Map<number, MeshGeometry>>();
  for (const [id, node] of extrusions) {
    const height = evaluateLengthExpression(node.height, result.parameters, `$.scene.nodes.${id}.height`);
    let heights = extruded.get(node.sketchId);
    if (!heights) { heights = new Map(); extruded.set(node.sketchId, heights); }
    let mesh = heights.get(height);
    if (!mesh) { mesh = extrudeSketch(solvedSketches[node.sketchId]!, evaluated.get(node.sketchId)!, height); heights.set(height, mesh); }
    result.geometries[id] = mesh; result.volumes[id] = mesh.volume;
  }
  for (const [id, node] of revolves) {
    const mesh = revolveSketch(solvedSketches[node.sketchId]!, evaluated.get(node.sketchId)!, node);
    result.geometries[id] = mesh; result.volumes[id] = mesh.volume;
  }
  return result;
}
