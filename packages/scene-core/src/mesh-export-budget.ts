import { SceneError } from './types.js';
import type { MeshExportLimits } from './mesh-export-types.js';

/** Cumulative work and conservative allocation units, not a wall-clock guarantee. */
export const MESH_EXPORT_LIMITS: Readonly<MeshExportLimits> = Object.freeze({ work: 40_000_000, allocations: 16_000_000 });
export class MeshExportBudget {
  readonly used: MeshExportLimits = { work: 0, allocations: 0 };
  readonly limits: MeshExportLimits;
  constructor(limits: Partial<MeshExportLimits> = {}) {
    this.limits = { ...MESH_EXPORT_LIMITS, ...limits };
    for (const key of Object.keys(this.limits) as (keyof MeshExportLimits)[]) if (!Number.isSafeInteger(this.limits[key]) || this.limits[key] < 0 || this.limits[key] > MESH_EXPORT_LIMITS[key]) throw new SceneError('invalid_export_limit', `Invalid mesh export ${key} limit`);
  }
  charge(kind: keyof MeshExportLimits, amount: number, phase: string = kind): void {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > this.limits[kind] - this.used[kind]) throw new SceneError('budget_exceeded', `Mesh export ${phase} exceeds the shared ${kind} limit`);
    this.used[kind] += amount;
  }
  work = (amount: number, phase?: string): void => this.charge('work', amount, phase);
  allocate = (amount: number): void => this.charge('allocations', amount);
}
