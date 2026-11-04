import { linearConstraintResiduals, SceneConstraintError, solveLinearConstraints, type ConstraintDiagnostics, type ConstraintWorkBudget, type LinearConstraintEquation } from './constraint-solver.js';
import { evaluateLengthExpression } from './parameters.js';
import { sketchConstraintSystemSchema, sketchSchema, validateSchema } from './schema.js';
import { SCENE_CONSTRAINT_LIMITS, SCENE_SKETCH_LIMITS, SceneError, type ParameterExpression, type Sketch, type SketchConstraint, type SketchConstraintSystem, type SketchPoint, type SketchPointRef } from './types.js';

export const constraintExpressions = (system: SketchConstraintSystem): ParameterExpression[] => [
  ...Object.values(system.constructionLines).flatMap(line => [...line.start, ...line.end]),
  ...Object.values(system.constraints).flatMap(constraint => constraint.type === 'fixed' ? constraint.position : 'value' in constraint ? [constraint.value] : []),
];
const equationCount = (constraint: SketchConstraint): number => ['coincident', 'fixed', 'midpoint'].includes(constraint.type) ? 2 : 1;
/** Count even unused graph systems before allocating any dense matrix. */
export function constraintAllocation(sketch: Sketch, system: SketchConstraintSystem): { variables: number; equations: number; matrixEntries: number } {
  const variables = Object.values(sketch.primitives).reduce((sum, primitive) => sum + (primitive.type === 'line' ? 4 : primitive.type === 'circle' ? 3 : 0), 0) + 4 * Object.keys(system.constructionLines).length;
  const equations = Object.values(system.constraints).reduce((sum, constraint) => sum + equationCount(constraint), 0);
  if (variables > SCENE_CONSTRAINT_LIMITS.variablesPerSketch || equations > SCENE_CONSTRAINT_LIMITS.equationsPerSketch) throw new SceneError('budget_exceeded', `Constraint matrix dimensions ${equations} × ${variables} exceed per-sketch limits`);
  return { variables, equations, matrixEntries: variables * equations };
}
type Point2 = [number, number];
export interface ConstrainedSketchEvaluation {
  /** Transient literal coordinates; never write this sketch back over its source. */
  sketch: Sketch; constructionLines: Record<string, { start: Point2; end: Point2 }>; diagnostics: ConstraintDiagnostics;
}

/** Exact declared equality classes share one scalar, so contour endpoints have
 * identical bits. The objective remains sum_i (x_i - source_i)^2: for a class
 * of size w, use z = sqrt(w) * x and source_z = sqrt(w) * mean(source_i).
 * This is algebraic elimination, never a proximity weld or geometry repair.
 */
function solveEquations(rows: LinearConstraintEquation[], source: number[], budget: ConstraintWorkBudget): { values: number[]; diagnostics: ConstraintDiagnostics } {
  const parents = source.map((_, index) => index);
  const root = (index: number): number => { while (parents[index] !== index) index = parents[index]!; return index; };
  for (const row of rows) {
    const terms = row.coefficients.flatMap((coefficient, index) => coefficient ? [[index, coefficient] as const] : []);
    if (row.value !== 0 || terms.length !== 2 || terms[0]![1] !== -terms[1]![1]) continue;
    const a = root(terms[0]![0]), b = root(terms[1]![0]); parents[Math.max(a, b)] = Math.min(a, b);
  }
  const members = new Map<number, number[]>();
  source.forEach((_, index) => { const key = root(index), list = members.get(key) ?? []; list.push(index); members.set(key, list); });
  const groups = [...members.values()], groupFor = new Array<number>(source.length), scales = groups.map(group => Math.sqrt(group.length));
  groups.forEach((group, index) => group.forEach(member => { groupFor[member] = index; }));
  const seeds = groups.map((group, index) => group.reduce((sum, member) => sum + source[member]!, 0) / group.length * scales[index]!);
  const reduced = rows.map(row => {
    const coefficients = new Array<number>(groups.length).fill(0);
    row.coefficients.forEach((coefficient, member) => { const index = groupFor[member]!; coefficients[index] = coefficients[index]! + coefficient / scales[index]!; });
    return { ...row, coefficients };
  });
  const equalityRank = source.length - groups.length;
  let solved: ReturnType<typeof solveLinearConstraints>;
  try { solved = solveLinearConstraints(reduced, seeds, budget); }
  catch (error) {
    if (error instanceof SceneConstraintError && error.diagnostics) {
      const diagnostics = { ...error.diagnostics, variables: source.length, rank: error.diagnostics.rank + equalityRank, equalityRank, svdVariables: groups.length };
      throw new SceneConstraintError(error.code, `Inconsistent constraints: ${error.constraintIds.join(', ')}`, error.constraintIds, diagnostics);
    }
    throw error;
  }
  const values = source.map((_, index) => solved.values[groupFor[index]!]! / scales[groupFor[index]!]!);
  const residuals = linearConstraintResiduals(rows, values);
  const diagnostics: ConstraintDiagnostics = { ...solved.diagnostics, variables: source.length, rank: solved.diagnostics.rank + equalityRank, degreesOfFreedom: groups.length - solved.diagnostics.rank, equalityRank, svdVariables: groups.length, residuals, maxResidual: Math.max(0, ...residuals.map(row => Math.abs(row.residual))) };
  const conflicts = [...new Set(residuals.filter(row => Math.abs(row.residual) > row.tolerance).map(row => row.constraintId))];
  if (conflicts.length) throw new SceneConstraintError('constraint_conflict', `Expanded constraint residuals failed: ${conflicts.join(', ')}`, conflicts, diagnostics);
  return { values, diagnostics };
}

export function solveSketchConstraints(sketch: Sketch, system: SketchConstraintSystem, parameters: Record<string, number> = {}, budget: ConstraintWorkBudget = { work: 0 }): ConstrainedSketchEvaluation {
  validateSchema(sketch, sketchSchema); validateSchema(system, sketchConstraintSystemSchema); constraintAllocation(sketch, system);
  const primitiveIds = new Set([...Object.keys(sketch.primitives), ...sketch.retiredPrimitiveIds]);
  for (const id of [...Object.keys(system.constructionLines), ...system.retiredConstructionIds]) if (primitiveIds.has(id)) throw new SceneError('identity_reused', `Construction identity ${id} overlaps a source or retired primitive`);
  if (Object.keys(system.constructionLines).some(id => system.retiredConstructionIds.includes(id)) || Object.keys(system.constraints).some(id => system.retiredConstraintIds.includes(id))) throw new SceneError('identity_reused', 'A retired construction or constraint identity cannot be reused');
  const source: number[] = [], slots = new Map<string, number>();
  const value = (expression: ParameterExpression): number => {
    const result = evaluateLengthExpression(expression, parameters);
    if (Math.abs(result) > SCENE_SKETCH_LIMITS.coordinate) throw new SceneError('invalid_dimension', 'Constraint source or dimension exceeds the coordinate range');
    return result;
  };
  const add = (key: string, expression: ParameterExpression): void => { slots.set(key, source.length); source.push(value(expression)); };
  const addPoint = (id: string, point: string, coordinates: SketchPoint): void => coordinates.forEach((expression, axis) => add(`${id}:${point}:${axis}`, expression));
  for (const id of [...Object.keys(sketch.primitives), ...Object.keys(system.constructionLines)].sort()) {
    const primitive = sketch.primitives[id];
    if (!primitive || primitive.type === 'line') {
      const line = primitive ?? system.constructionLines[id]!; addPoint(id, 'start', line.start); addPoint(id, 'end', line.end);
    } else if (primitive.type === 'circle') { addPoint(id, 'center', primitive.center); add(`${id}:radius`, primitive.radius); }
  }
  const point = (reference: SketchPointRef, axis: number): number => {
    const primitive = sketch.primitives[reference.primitiveId];
    if (primitive?.type === 'arc') throw new SceneError('unsupported_constraint', `Arc ${reference.primitiveId} cannot participate in linear constraints`);
    const slot = slots.get(`${reference.primitiveId}:${reference.point}:${axis}`);
    if (slot === undefined) throw new SceneError('invalid_constraint_reference', `Missing or incompatible point ${reference.primitiveId}.${reference.point}`);
    return slot;
  };
  const line = (id: string, axis: number): [number, number] => [point({ primitiveId: id, point: 'start' }, axis), point({ primitiveId: id, point: 'end' }, axis)];
  const rows: LinearConstraintEquation[] = [];
  const equation = (constraintId: string, terms: [number, number][], rhs = 0): void => {
    const coefficients = new Array<number>(source.length).fill(0);
    for (const [slot, coefficient] of terms) coefficients[slot] = coefficients[slot]! + coefficient;
    rows.push({ constraintId, coefficients, value: rhs });
  };
  for (const [id, constraint] of Object.entries(system.constraints).sort(([a], [b]) => a.localeCompare(b))) {
    if (constraint.type === 'coincident') for (const axis of [0, 1]) equation(id, [[point(constraint.a, axis), 1], [point(constraint.b, axis), -1]]);
    else if (constraint.type === 'fixed') for (const axis of [0, 1]) equation(id, [[point(constraint.point, axis), 1]], value(constraint.position[axis]!));
    else if (constraint.type === 'coordinate') equation(id, [[point(constraint.point, Number(constraint.axis === 'y')), 1]], value(constraint.value));
    else if (constraint.type === 'dimension') { const axis = Number(constraint.axis === 'y'); equation(id, [[point(constraint.to, axis), 1], [point(constraint.from, axis), -1]], value(constraint.value)); }
    else if (constraint.type === 'midpoint') for (const axis of [0, 1]) equation(id, [[point(constraint.point, axis), 1], [point(constraint.start, axis), -0.5], [point(constraint.end, axis), -0.5]]);
    else if (constraint.type === 'horizontal' || constraint.type === 'vertical') { const [start, end] = line(constraint.lineId, Number(constraint.type === 'horizontal')); equation(id, [[end, 1], [start, -1]]); }
    else if (constraint.type === 'equal-projection') { const axis = Number(constraint.axis === 'y'), [a, b] = line(constraint.firstLineId, axis), [c, d] = line(constraint.secondLineId, axis); equation(id, [[b, 1], [a, -1], [d, -1], [c, 1]]); }
    else if (constraint.type === 'radius') {
      if (sketch.primitives[constraint.circleId]?.type === 'arc') throw new SceneError('unsupported_constraint', 'Arc radii cannot participate in linear constraints');
      const slot = slots.get(`${constraint.circleId}:radius`); if (slot === undefined) throw new SceneError('invalid_constraint_reference', `Missing circle ${constraint.circleId}`);
      equation(id, [[slot, 1]], value(constraint.value));
    }
  }
  const solved = solveEquations(rows, source, budget);
  if (solved.values.some(coordinate => Math.abs(coordinate) > SCENE_SKETCH_LIMITS.coordinate)) throw new SceneError('invalid_dimension', 'Solved sketch exceeds the coordinate range');
  const get = (key: string): number => solved.values[slots.get(key)!]!;
  const coordinates = (id: string, point: string): Point2 => [get(`${id}:${point}:0`), get(`${id}:${point}:1`)];
  const literal = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'm' }];
  const numericPoint = (id: string, point: string): SketchPoint => coordinates(id, point).map(literal) as SketchPoint;
  const primitives = Object.fromEntries(Object.entries(sketch.primitives).map(([id, primitive]) => [id, primitive.type === 'line' ? { type: 'line' as const, start: numericPoint(id, 'start'), end: numericPoint(id, 'end') } : primitive.type === 'circle' ? { type: 'circle' as const, center: numericPoint(id, 'center'), radius: literal(get(`${id}:radius`)) } : primitive]));
  const constructionLines = Object.fromEntries(Object.keys(system.constructionLines).map(id => [id, { start: coordinates(id, 'start'), end: coordinates(id, 'end') }]));
  return { sketch: { ...sketch, primitives }, constructionLines, diagnostics: solved.diagnostics };
}
