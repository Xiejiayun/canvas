import { boxPolygons, transformPolygons } from './booleans.js';
import { withBooleanBudget, type BooleanBudget } from './boolean-kernel.js';
import type { SceneGeometryEvaluation } from './sketches.js';
import { SceneError, type SceneDocument, type Transform, type Vec3 } from './types.js';
import type { InterferenceBudget } from './interference-budget.js';
import { bounds, pointTransform, type AnalysisMesh, type Bounds, type Triangle } from './interference-mesh.js';
import type { InterferenceInterval, InterferenceSweepPair } from './interference-types.js';

type Expression = { box: Bounds } | { operation: 'union' | 'subtract' | 'intersect'; a: Expression; b: Expression };
const contains = (box: Bounds, point: Vec3): boolean => point.every((v, axis) => v > box.min[axis]! && v < box.max[axis]!);
function occupied(expression: Expression, point: Vec3, budget: InterferenceBudget): boolean {
  budget.work(1, 'source expression occupancy');
  if ('box' in expression) return contains(expression.box, point);
  const a = occupied(expression.a, point, budget), b = occupied(expression.b, point, budget);
  return expression.operation === 'union' ? a || b : expression.operation === 'subtract' ? a && !b : a && b;
}
function leaves(expression: Expression, budget: InterferenceBudget, result: Bounds[] = []): Bounds[] {
  budget.work(1, 'source leaves'); budget.allocate(1);
  if ('box' in expression) result.push(expression.box); else { leaves(expression.a, budget, result); leaves(expression.b, budget, result); }
  return result;
}
function unsupported(message: string): never { throw new SceneError('unsupported_analysis', message); }
export function transformedBox(box: Bounds, matrix: ArrayLike<number>, budget: InterferenceBudget): Bounds {
  budget.work(128, 'certified box transform'); budget.allocate(256);
  const axes = [0, 1, 2];
  if (axes.some(row => axes.filter(column => matrix[4 * column + row] !== 0).length !== 1) || axes.some(column => axes.filter(row => matrix[4 * column + row] !== 0).length !== 1)) unsupported('A certified box transform must have an exactly axis-aligned linear part');
  const points = Array.from({ length: 8 }, (_, i) => pointTransform([i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]], matrix));
  if (points.some(point => !point.every(Number.isFinite)) || axes.some(axis => new Set(points.map(point => point[axis])).size !== 2)) unsupported('The transformed source is not a finite noncollapsed axis-aligned box');
  return bounds(points);
}
function coordinates(boxes: Bounds[], budget: InterferenceBudget, extra: number[][] = [[], [], []]): number[][] {
  budget.allocate(boxes.length * 24 + extra.reduce((n, axis) => n + axis.length, 0) * 4);
  const result = [0, 1, 2].map(axis => [...new Set([...boxes.flatMap(box => [box.min[axis]!, box.max[axis]!]), ...extra[axis]!])].sort((a, b) => { budget.work(1); return a - b; }));
  if (result.some(axis => axis.length > 32)) unsupported('Orthogonal decomposition exceeds 32 coordinates per axis');
  const count = result.reduce((n, axis) => n * (axis.length - 1), 1); budget.charge('cells', count, 'orthogonal cells');
  return result;
}
function cells(axes: number[][], budget: InterferenceBudget, accept: (point: Vec3) => boolean): Bounds[] {
  const result: Bounds[] = [];
  for (let x = 0; x + 1 < axes[0]!.length; x++) for (let y = 0; y + 1 < axes[1]!.length; y++) for (let z = 0; z + 1 < axes[2]!.length; z++) {
    budget.work(1, 'cell traversal'); budget.allocate(16); const indexes = [x, y, z], min = indexes.map((index, axis) => axes[axis]![index]!) as Vec3, max = indexes.map((index, axis) => axes[axis]![index + 1]!) as Vec3;
    const midpoint = min.map((v, axis) => v + (max[axis]! - v) / 2) as Vec3;
    if (!midpoint.every((v, axis) => v > min[axis]! && v < max[axis]!)) unsupported('A decomposition cell has no representable interior point');
    if (accept(midpoint)) { budget.allocate(8); result.push({ min, max }); }
  }
  return result;
}

/** An exact dyadic orientation predicate for projected ray ties. */
function orient(a: [number, number], b: [number, number], p: [number, number], budget: InterferenceBudget): number {
  budget.work(16, 'orthogonal ray predicate');
  const x = (b[0] - a[0]) * (p[1] - a[1]), y = (b[1] - a[1]) * (p[0] - a[0]), value = x - y;
  if (Math.abs(value) > (Math.abs(x) + Math.abs(y)) * Number.EPSILON * 16) return Math.sign(value);
  budget.allocate(128); const view = new DataView(new ArrayBuffer(8));
  const decoded = [...a, ...b, ...p].map(number => { view.setFloat64(0, number); const bits = view.getBigUint64(0), exponent = Number(bits >> 52n & 2047n), mantissa = (bits & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n); return { value: bits >> 63n ? -mantissa : mantissa, exponent: exponent ? exponent - 1075 : -1074 }; });
  const nonzero = decoded.filter(v => v.value !== 0n), low = Math.min(...nonzero.map(v => v.exponent)), high = Math.max(...nonzero.map(v => v.exponent));
  const words = nonzero.length ? Math.ceil((high - low + 54) / 64) : 1; budget.work(64 * words * words, 'exact projected ray'); budget.allocate(32 * words);
  const n = decoded.map(v => v.value ? v.value << BigInt(v.exponent - low) : 0n), determinant = (n[2]! - n[0]!) * (n[5]! - n[1]!) - (n[3]! - n[1]!) * (n[4]! - n[0]!);
  return determinant > 0n ? 1 : determinant < 0n ? -1 : 0;
}
function rayInside(point: Vec3, triangles: Triangle[], budget: InterferenceBudget): boolean {
  let winding = 0;
  for (const triangle of triangles) {
    budget.work(1, 'orthogonal ray');
    if (triangle.some(vertex => vertex[0] !== triangle[0][0]) || triangle[0][0] <= point[0]) continue;
    budget.allocate(16); const projected = triangle.map(vertex => [vertex[1], vertex[2]] as [number, number]), p: [number, number] = [point[1], point[2]];
    const orientation = orient(projected[0]!, projected[1]!, projected[2]!, budget);
    if (!orientation) unsupported('Orthogonal mesh contains a degenerate projected face');
    const polygon = orientation > 0 ? projected : [projected[0]!, projected[2]!, projected[1]!];
    let hit = true;
    for (let edge = 0; edge < 3; edge++) {
      const a = polygon[edge]!, b = polygon[(edge + 1) % 3]!, side = orient(a, b, p, budget);
      // Consistent half-open ownership counts a triangulation diagonal once.
      if (side < 0 || (side === 0 && !(b[1] > a[1] || (b[1] === a[1] && b[0] < a[0])))) { hit = false; break; }
    }
    if (hit) winding += orientation;
  }
  if (winding !== 0 && winding !== 1) unsupported('Actual mesh has inconsistent orthogonal ray winding');
  return winding === 1;
}
function orthogonalPlanes(actual: AnalysisMesh, budget: InterferenceBudget): number[][] {
  budget.allocate(actual.triangles.length * 3);
  const planes: number[][] = [[], [], []];
  for (const triangle of actual.triangles) {
    budget.work(1);
    const axis = [0, 1, 2].find(axis => triangle.every(point => point[axis] === triangle[0][axis]));
    if (axis === undefined) unsupported('Actual mesh contains a nonorthogonal boundary face');
    planes[axis]!.push(triangle[0][axis]!);
  }
  return planes;
}
/** Internal certificate: callers cannot provide their own decomposition. */
export function certifyExpression(expression: Expression, actual: AnalysisMesh, budget: InterferenceBudget): Bounds[] {
  const planes = orthogonalPlanes(actual, budget), axes = coordinates(leaves(expression, budget), budget, planes), result = cells(axes, budget, point => {
    const expected = occupied(expression, point, budget), measured = rayInside(point, actual.triangles, budget);
    if (expected !== measured) unsupported('Box source decomposition disagrees with the actual mesh boundary');
    return expected;
  });
  if (!result.length) unsupported('A certified source must have positive material volume');
  return result;
}
/** The validated closed boundary lies entirely on these axis planes, so no face
 * crosses any open cell. Exact half-open ray winding proves its material state,
 * including holes. No source AABB or near-axis rounding is used as a solid. */
export function certifyOrthogonalMesh(actual: AnalysisMesh, budget: InterferenceBudget): Bounds[] {
  const axes = coordinates([], budget, orthogonalPlanes(actual, budget));
  const result = cells(axes, budget, point => rayInside(point, actual.triangles, budget));
  if (!result.length) unsupported('An orthogonal mesh must have positive material volume');
  return result;
}
export function sourceBoxes(document: SceneDocument, sourceId: string, evaluation: SceneGeometryEvaluation | undefined, actual: AnalysisMesh, budget: InterferenceBudget, booleanBudget: BooleanBudget): Bounds[] {
  const source = document.scene.nodes[sourceId]!, geometry = source.kind === 'primitive' ? source.geometry : evaluation?.geometries[sourceId];
  if (geometry?.type === 'box') return [{ min: [-geometry.width / 2, -geometry.height / 2, -geometry.depth / 2], max: [geometry.width / 2, geometry.height / 2, geometry.depth / 2] }];
  if (document.version === 10 && (source.kind === 'extrusion' || source.kind === 'boolean')) return certifyOrthogonalMesh(actual, budget);
  if (source.kind !== 'boolean') unsupported('Only box Boolean sources have an analytic decomposition');
  const visit = (id: string, outer: Transform[]): Expression => {
    budget.work(1, 'box source graph'); budget.allocate(32 + outer.length); const node = document.scene.nodes[id]!;
    if (node.kind === 'boolean') return { operation: node.operation, a: visit(node.operands[0], [node.transform, ...outer]), b: visit(node.operands[1], [node.transform, ...outer]) };
    const shape = node.kind === 'primitive' ? node.geometry : evaluation?.geometries[id];
    if (shape?.type !== 'box') unsupported('Boolean source contains a non-box operand');
    let polygons = boxPolygons(shape);
    for (const transform of [node.transform, ...outer]) polygons = transformPolygons(polygons, transform);
    budget.allocate(polygons.reduce((n, polygon) => n + polygon.length, 0) * 20);
    const points = polygons.flat().map(point => point.map(value => value / 1000) as Vec3);
    if ([0, 1, 2].some(axis => new Set(points.map(point => point[axis])).size !== 2)) unsupported('A Boolean operand is not an exactly axis-aligned box');
    return { box: bounds(points) };
  };
  const expression = withBooleanBudget(booleanBudget, () => ({ operation: source.operation, a: visit(source.operands[0], []), b: visit(source.operands[1], []) }));
  return certifyExpression(expression, actual, budget);
}
/** A component is the union of its material sources, not their summed volumes. */
export function disjointBoxes(boxes: Bounds[], budget: InterferenceBudget): Bounds[] {
  if (boxes.length <= 1) return boxes;
  return cells(coordinates(boxes, budget), budget, point => boxes.some(box => { budget.work(1); return contains(box, point); }));
}
export function mergeIntervals(intervals: InterferenceInterval[], budget: InterferenceBudget): InterferenceInterval[] {
  budget.allocate(intervals.length * 6);
  const sorted = intervals.sort((a, b) => { budget.work(1, 'interval sorting'); return a.min - b.min || Number(b.includeMin) - Number(a.includeMin); }), result: InterferenceInterval[] = [];
  for (const interval of sorted) {
    budget.work(1, 'interval union');
    const previous = result.at(-1);
    if (!previous || interval.min > previous.max || (interval.min === previous.max && !previous.includeMax && !interval.includeMin)) { result.push({ ...interval }); continue; }
    if (interval.max > previous.max) { previous.max = interval.max; previous.includeMax = interval.includeMax; } else if (interval.max === previous.max) previous.includeMax ||= interval.includeMax;
  }
  return result;
}
export function boxSweep(a: Bounds[], b: Bounds[], velocity: Vec3, min: number, max: number, q: number, budget: InterferenceBudget, resolution = 0, motionError: Vec3 = [0, 0, 0]): Omit<InterferenceSweepPair, 'aId' | 'bId'> {
  const penetration: InterferenceInterval[] = [], contact: InterferenceInterval[] = [], uncertain: InterferenceInterval[] = [];
  let boundaryResolution = 0;
  const unresolved = (start: number, end: number) => {
    if (start > max || end < min) return;
    budget.allocate(6); uncertain.push({ min: Math.max(min, start), max: Math.min(max, end), includeMin: true, includeMax: true });
  };
  for (const aa of a) for (const bb of b) {
    budget.work(1, 'analytic box sweep'); budget.allocate(40);
    let low = -Infinity, high = Infinity, possibleLow = -Infinity, provedLow = -Infinity, possibleHigh = Infinity, provedHigh = Infinity, staticTouch = false, impossible = false, fixedUncertainty = false;
    for (let axis = 0; axis < 3; axis++) {
      const v = velocity[axis]!, left = bb.min[axis]! - aa.max[axis]!, right = bb.max[axis]! - aa.min[axis]!;
      const axisResolution = motionError[axis] === 0 ? resolution : (resolution + motionError[axis]!) * (1 + Number.EPSILON);
      if (v === 0) {
        const gap = Math.max(left, -right), depth = Math.min(-left, right);
        if (gap > axisResolution) { impossible = true; break; }
        if ((gap > 0 && gap <= axisResolution) || (depth > 0 && depth <= axisResolution) || (motionError[axis]! > 0 && (left === 0 || right === 0))) fixedUncertainty = true;
        if (left === 0 || right === 0) staticTouch = true;
      } else {
        const p = q + left / v, r = q + right / v, lower = Math.min(p, r), upper = Math.max(p, r);
        // Include q-sensitive matrix-chain roundoff as well as root arithmetic.
        const error = axisResolution === 0 ? 0 : axisResolution / Math.abs(v) + (Math.abs(q) + Math.max(Math.abs(p), Math.abs(r))) * Number.EPSILON * 16;
        if (!Number.isFinite(lower) || !Number.isFinite(upper) || !Number.isFinite(error)) { fixedUncertainty = true; continue; }
        low = Math.max(low, lower); high = Math.min(high, upper);
        possibleLow = Math.max(possibleLow, lower - error); provedLow = Math.max(provedLow, lower + error);
        possibleHigh = Math.min(possibleHigh, upper + error); provedHigh = Math.min(provedHigh, upper - error);
        boundaryResolution = Math.max(boundaryResolution, Math.min(max - min, error));
      }
    }
    if (impossible || possibleHigh < min || possibleLow > max || possibleLow > possibleHigh) continue;
    if (fixedUncertainty || ((resolution > 0 || motionError.some(value => value > 0)) && provedHigh <= provedLow)) { unresolved(min, max); continue; }
    if (possibleLow < provedLow) unresolved(possibleLow, provedLow);
    if (provedHigh < possibleHigh) unresolved(provedHigh, possibleHigh);
    if (low > high) continue;
    const start = Math.max(min, low), end = Math.min(max, high);
    const provedStart = Math.max(min, provedLow), provedEnd = Math.min(max, provedHigh);
    if (!staticTouch && provedStart < provedEnd) penetration.push({ min: provedStart, max: provedEnd, includeMin: provedStart > provedLow, includeMax: provedEnd < provedHigh });
    if ((staticTouch || low === high) && start <= end) contact.push({ min: start, max: end, includeMin: true, includeMax: true });
    else for (const boundary of [low, high]) if (boundary >= min && boundary <= max) contact.push({ min: boundary, max: boundary, includeMin: true, includeMax: true });
  }
  const merged = mergeIntervals(penetration, budget);
  // A proved material intersection resolves any other cell's uncertainty at the same coordinate.
  return { penetration: merged, touching: subtractIntervals(mergeIntervals(contact, budget), merged, budget), unresolved: subtractIntervals(mergeIntervals(uncertain, budget), merged, budget), boundaryResolution };
}
function subtractIntervals(sources: InterferenceInterval[], cuts: InterferenceInterval[], budget: InterferenceBudget): InterferenceInterval[] {
  const result: InterferenceInterval[] = [];
  for (const source of sources) {
    let remaining = [source];
    for (const cut of cuts) {
      const next: InterferenceInterval[] = [];
      for (const item of remaining) {
        budget.work(1, 'interval difference'); budget.allocate(12);
        if (cut.max < item.min || cut.min > item.max || (cut.max === item.min && (!cut.includeMax || !item.includeMin)) || (cut.min === item.max && (!cut.includeMin || !item.includeMax))) { next.push(item); continue; }
        const append = (value: InterferenceInterval) => { if (value.min < value.max || (value.min === value.max && value.includeMin && value.includeMax)) next.push(value); };
        if (item.min < cut.min || (item.min === cut.min && !cut.includeMin)) append({ ...item, max: Math.min(item.max, cut.min), includeMax: !cut.includeMin && (cut.min < item.max || item.includeMax) });
        if (item.max > cut.max || (item.max === cut.max && !cut.includeMax)) append({ ...item, min: Math.max(item.min, cut.max), includeMin: !cut.includeMax && (cut.max > item.min || item.includeMin) });
      }
      remaining = next;
    }
    result.push(...remaining);
  }
  return mergeIntervals(result, budget);
}
