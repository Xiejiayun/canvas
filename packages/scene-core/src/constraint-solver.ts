import { SCENE_CONSTRAINT_LIMITS, SceneError } from './types.js';

export interface LinearConstraintEquation { constraintId: string; coefficients: number[]; value: number }
export interface ConstraintResidual { constraintId: string; residual: number; tolerance: number }
export interface ConstraintDiagnostics {
  variables: number; equations: number; rank: number; degreesOfFreedom: number;
  maxResidual: number; singularValues: number[]; sweeps: number; work: number; residuals: ConstraintResidual[];
  /** Compiler-only: singular values belong to the weighted quotient system. */
  equalityRank?: number; svdVariables?: number;
}
export class SceneConstraintError extends SceneError {
  readonly residuals: ConstraintResidual[];
  constructor(code: string, message: string, public readonly constraintIds: string[], public readonly diagnostics?: ConstraintDiagnostics) {
    super(code, message); this.name = 'SceneConstraintError'; this.residuals = diagnostics?.residuals ?? [];
  }
}
export interface ConstraintWorkBudget { work: number }
const EPS = Number.EPSILON;
function limit(name: keyof typeof SCENE_CONSTRAINT_LIMITS, value: number): void {
  if (value > SCENE_CONSTRAINT_LIMITS[name]) throw new SceneError('budget_exceeded', `Constraint ${name}: ${value} exceeds ${SCENE_CONSTRAINT_LIMITS[name]}`);
}
const dot = (a: number[], b: number[]): number => a.reduce((sum, value, index) => sum + value * b[index]!, 0);
export function linearConstraintResiduals(rows: readonly LinearConstraintEquation[], values: number[]): ConstraintResidual[] {
  return rows.map((row): ConstraintResidual => {
    const residual = dot(row.coefficients, values) - row.value;
    const magnitude = Math.abs(row.value) + row.coefficients.reduce((sum, coefficient, variable) => sum + Math.abs(coefficient * values[variable]!), 0);
    const tolerance = (Math.hypot(...row.coefficients) || 1) * 1e-10 + 64 * EPS * magnitude;
    if (!Number.isFinite(residual) || !Number.isFinite(tolerance)) throw new SceneError('invalid_constraint', 'Constraint residual cannot be represented');
    return { constraintId: row.constraintId, residual, tolerance };
  });
}

/** Direct one-sided Jacobi SVD. No normal equations, column weighting or inverse.
 * Solve A delta = b - A source, then add the minimum Euclidean-norm correction.
 * Rows are normalized, so a change of equation units cannot change the solution.
 */
export function solveLinearConstraints(equations: readonly LinearConstraintEquation[], source: readonly number[], budget: ConstraintWorkBudget = { work: 0 }): { values: number[]; diagnostics: ConstraintDiagnostics } {
  const n = source.length, m = equations.length;
  limit('variablesPerSketch', n); limit('equationsPerSketch', m); limit('matrixEntries', m * n);
  if (!Number.isSafeInteger(budget.work) || budget.work < 0 || Array.from(source).some(value => !Number.isFinite(value))) throw new SceneError('invalid_constraint', 'Solver source and work budget must be finite');
  limit('svdWork', budget.work);
  const rows = Array.from(equations), rhs: number[] = [];
  if (rows.some(row => !row || typeof row.constraintId !== 'string' || !Array.isArray(row.coefficients) || row.coefficients.length !== n || !Number.isFinite(row.value) || Array.from(row.coefficients).some(value => !Number.isFinite(value)))) throw new SceneError('invalid_constraint', 'Invalid linear constraint matrix');
  rows.sort((a, b) => a.constraintId.localeCompare(b.constraintId));
  const matrix = rows.map(row => {
    const norm = Math.hypot(...row.coefficients), scale = norm || 1;
    if (!Number.isFinite(scale)) throw new SceneError('invalid_constraint', 'Linear constraint row cannot be normalized');
    const normalized = row.coefficients.map(value => value / scale);
    rhs.push(row.value / scale - dot(normalized, [...source])); return normalized;
  });
  if (rhs.some(value => !Number.isFinite(value))) throw new SceneError('invalid_constraint', 'Linear constraint correction is not finite');
  // Use the taller of A and A^T: at most min(m,n) Jacobi columns, including
  // underdetermined systems with many exact zero singular values.
  const transposed = m < n, count = Math.min(m, n), height = Math.max(m, n);
  const columns = Array.from({ length: count }, (_, column) => Array.from({ length: height }, (_, row) => transposed ? matrix[column]![row]! : matrix[row]![column]!));
  const basis = Array.from({ length: count }, (_, column) => Array.from({ length: count }, (_, row) => Number(row === column)));
  const initialWork = budget.work;
  const consume = (amount: number): void => { budget.work += amount; limit('svdWork', budget.work); };
  let sweeps = 0, converged = count < 2;
  for (; !converged && sweeps < SCENE_CONSTRAINT_LIMITS.svdSweeps; sweeps++) {
    let rotations = 0;
    const largestNorm = Math.max(0, ...columns.map(column => Math.hypot(...column)));
    const zero = largestNorm * Math.max(m, n) * EPS * 64;
    for (let p = 0; p < count; p++) for (let q = p + 1; q < count; q++) {
      const a = columns[p]!, b = columns[q]!;
      consume(3 * height); const alpha = dot(a, a), beta = dot(b, b), gamma = dot(a, b);
      if (Math.sqrt(alpha) <= zero || Math.sqrt(beta) <= zero || Math.abs(gamma) <= EPS * 32 * Math.sqrt(alpha) * Math.sqrt(beta)) continue;
      const zeta = (beta - alpha) / (2 * gamma), t = (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.hypot(1, zeta)), c = 1 / Math.hypot(1, t), s = c * t;
      if (!Number.isFinite(t) || t === 0) throw new SceneConstraintError('constraint_nonconvergence', 'SVD rotation cannot be represented', [...new Set(rows.map(row => row.constraintId))]);
      consume(2 * height + 2 * count);
      for (const [left, right] of [[a, b], [basis[p]!, basis[q]!]]) for (let index = 0; index < left!.length; index++) {
        const x = left![index]!, y = right![index]!; left![index] = c * x - s * y; right![index] = s * x + c * y;
      }
      rotations++;
    }
    converged = rotations === 0;
  }
  if (!converged) throw new SceneConstraintError('constraint_nonconvergence', 'SVD did not converge within its sweep budget', [...new Set(rows.map(row => row.constraintId))]);
  const norms = columns.map(column => Math.hypot(...column)), threshold = Math.max(0, ...norms) * Math.max(m, n) * EPS * 64;
  const values = [...source]; let rank = 0;
  for (let index = 0; index < count; index++) {
    const norm = norms[index]!; if (norm <= threshold) continue;
    rank++; const column = columns[index]!, direction = basis[index]!;
    const factor = dot(transposed ? direction : column, rhs) / norm / norm;
    const vector = transposed ? column : direction;
    for (let variable = 0; variable < n; variable++) values[variable] = values[variable]! + vector[variable]! * factor;
  }
  if (values.some(value => !Number.isFinite(value))) throw new SceneError('invalid_constraint', 'Constraint solution is not finite');
  // Check original equations, including zero rows; never report feasibility
  // using only orthogonality or the normalized least-squares objective.
  const residuals = linearConstraintResiduals(rows, values);
  const diagnostics: ConstraintDiagnostics = { variables: n, equations: m, rank, degreesOfFreedom: n - rank, maxResidual: Math.max(0, ...residuals.map(row => Math.abs(row.residual))), singularValues: norms.sort((a, b) => b - a), sweeps, work: budget.work - initialWork, residuals };
  const conflicts = [...new Set(residuals.filter(row => Math.abs(row.residual) > row.tolerance).map(row => row.constraintId))];
  if (conflicts.length) throw new SceneConstraintError('constraint_conflict', `Inconsistent constraints: ${conflicts.join(', ')}`, conflicts, diagnostics);
  return { values, diagnostics };
}
