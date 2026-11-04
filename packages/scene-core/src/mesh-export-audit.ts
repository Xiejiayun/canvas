import { validateBooleanMesh, type BooleanMeshMetrics } from './boolean-validation.js';
import { cross3, dot3, point3, subtract3 } from './mesh-validation.js';
import type { MeshExportBudget } from './mesh-export-budget.js';
import { SceneError, type Vec3 } from './types.js';

type Metrics = Pick<BooleanMeshMetrics, 'volume' | 'bounds'>;
export interface MeshExportAudit { source: Metrics; encoded: Metrics; displacement: number; volumeDelta: number }
const precision = (message: string): never => { throw new SceneError('export_precision', message); };

function compare(source: number[], encoded: number[], indices: number[], unit: 'mm' | 'm', budget: MeshExportBudget, original: Metrics, final: Metrics): MeshExportAudit {
  let displacement = 0;
  for (let i = 0; i < source.length; i += 3) { budget.work(8, 'vertex error'); displacement = Math.max(displacement, Math.hypot(source[i]! - encoded[i]!, source[i + 1]! - encoded[i + 1]!, source[i + 2]! - encoded[i + 2]!)); }
  for (let i = 0; i < indices.length; i += 3) {
    budget.work(96, 'face orientation'); budget.allocate(64);
    const normal = (positions: number[]): Vec3 => cross3(subtract3(point3(positions, indices[i + 1]!), point3(positions, indices[i]!)), subtract3(point3(positions, indices[i + 2]!), point3(positions, indices[i]!)));
    const direction = (positions: number[]): Vec3 => { const vector = normal(positions), length = Math.hypot(...vector); return vector.map(value => value / length) as Vec3; };
    // Raw normal products can overflow to NaN or underflow to zero even when
    // each face is finite and nondegenerate. Compare finite unit directions.
    const alignment = dot3(direction(source), direction(encoded));
    if (!Number.isFinite(alignment) || alignment <= 0) precision('Float32 conversion reverses a surface face');
  }
  const extent = Math.max(...original.bounds.max.map((value, i) => value - original.bounds.min[i]!)), volumeDelta = Math.abs(final.volume - original.volume);
  const tolerance = Math.max(unit === 'mm' ? 1e-7 : 1e-10, extent * 1e-6);
  if (!Number.isFinite(displacement) || !Number.isFinite(volumeDelta) || displacement > tolerance || volumeDelta > original.volume * 1e-5) precision(`Float32 error exceeds ${tolerance} ${unit} displacement or 0.001% volume`);
  return { source: original, encoded: final, displacement, volumeDelta };
}

/** Strictly validate both actual vertex representations, including their topology. */
export function auditExportMesh(source: number[], encoded: number[], indices: number[], unit: 'mm' | 'm', budget: MeshExportBudget): MeshExportAudit {
  if (source.length !== encoded.length) precision('Export source and encoded vertex counts differ');
  // The validator retains O(vertices + indices) coordinate/topology/adjacency
  // storage, not a triangle-pair matrix. Reserve 64 units per input number per
  // pass for its arrays, maps and bounded numeric keys, plus predicate scratch.
  // Exact predicates have at most 2098-bit IEEE-754 operands; their temporary
  // arithmetic and all pair comparisons are separately limited by work.
  // These conservative units are not measured JavaScript heap bytes.
  budget.allocate((source.length + indices.length) * 128 + 32_768);
  const original = validateBooleanMesh(source, indices, budget.work), final = validateBooleanMesh(encoded, indices, budget.work);
  return compare(source, encoded, indices, unit, budget, original, final);
}

/** A reliable positive determinant preserves the certified local boundary under TRS. */
export function validateGlbPlacement(world: ArrayLike<number>, budget: MeshExportBudget): void {
  budget.work(256, 'GLB affine placement'); budget.allocate(64);
  if (Array.from(world).some(value => !Number.isFinite(value))) precision('GLB placement is not finite');
  // Normalize columns before the sign test so scale alone cannot overflow the
  // determinant. Shear from nested nonuniform TRS is valid; near singularity is not.
  const columns = [0, 4, 8].map(offset => {
    const column: Vec3 = [world[offset]!, world[offset + 1]!, world[offset + 2]!], length = Math.hypot(...column);
    if (!Number.isFinite(length) || length === 0) precision('GLB placement has a singular scale');
    return column.map(value => value / length) as Vec3;
  });
  const [a, b, c] = columns as [Vec3, Vec3, Vec3], determinant = dot3(a, cross3(b, c));
  const permanent = Math.abs(a[0]) * (Math.abs(b[1] * c[2]) + Math.abs(b[2] * c[1]))
    + Math.abs(a[1]) * (Math.abs(b[0] * c[2]) + Math.abs(b[2] * c[0]))
    + Math.abs(a[2]) * (Math.abs(b[0] * c[1]) + Math.abs(b[1] * c[0]));
  if (determinant <= Number.EPSILON * 32 * permanent) precision('GLB placement is mirrored or numerically singular');
}

function compensatedSum(): { value: number; add: (value: number) => void } {
  let correction = 0;
  return { value: 0, add(value) { const adjusted = value - correction, next = this.value + adjusted; correction = (next - this.value) - adjusted; this.value = next; } };
}

/** World metrics only: topology belongs to the strictly checked local GLB mesh. */
function placementMetrics(positions: number[], indices: number[], budget: MeshExportBudget): Metrics {
  budget.allocate(32);
  const bounds = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 };
  let maximumCoordinate = 0;
  for (const index of indices) {
    budget.work(8, 'GLB world bounds');
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[index * 3 + axis]!;
      if (!Number.isFinite(value)) precision('GLB world vertex is not finite');
      bounds.min[axis] = Math.min(bounds.min[axis]!, value); bounds.max[axis] = Math.max(bounds.max[axis]!, value);
      maximumCoordinate = Math.max(maximumCoordinate, Math.abs(value));
    }
  }
  const extent = Math.hypot(...subtract3(bounds.max, bounds.min)), tolerance = Math.max(extent * 1e-10, maximumCoordinate * Number.EPSILON * 64);
  if (!Number.isFinite(extent) || extent <= 0 || !Number.isFinite(tolerance) || tolerance <= 0) precision('GLB world mesh scale cannot be represented reliably');
  const volume = compensatedSum(), area = compensatedSum(), origin = point3(positions, indices[0]!);
  for (let i = 0; i < indices.length; i += 3) {
    budget.work(128, 'GLB world face metrics'); budget.allocate(48);
    const a = point3(positions, indices[i]!), b = point3(positions, indices[i + 1]!), c = point3(positions, indices[i + 2]!);
    const ab = subtract3(b, a), ac = subtract3(c, a), twiceArea = Math.hypot(...cross3(ab, ac));
    const longest = Math.max(Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...subtract3(c, b)));
    if (!Number.isFinite(twiceArea) || twiceArea <= tolerance * longest) precision('GLB world mesh contains a degenerate or numerically thin triangle');
    area.add(twiceArea / 2);
    volume.add(dot3(subtract3(a, origin), cross3(subtract3(b, origin), subtract3(c, origin))) / 6);
  }
  if (!Number.isFinite(area.value) || !Number.isFinite(volume.value) || volume.value <= area.value * tolerance) precision('GLB world volume cannot be represented reliably');
  return { volume: volume.value, bounds };
}

export function auditGlbPlacement(source: number[], encoded: number[], indices: number[], budget: MeshExportBudget): MeshExportAudit {
  return compare(source, encoded, indices, 'm', budget, placementMetrics(source, indices, budget), placementMetrics(encoded, indices, budget));
}
