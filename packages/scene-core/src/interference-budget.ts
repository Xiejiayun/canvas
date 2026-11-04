import { SceneError } from './types.js';
import type { InterferenceControl, InterferenceLimits } from './interference-types.js';

export const INTERFERENCE_LIMITS: Readonly<InterferenceLimits> = Object.freeze({ work: 40_000_000, allocations: 4_000_000, poses: 34, cells: 4096 });
export class InterferenceBudget {
  readonly used: InterferenceLimits = { work: 0, allocations: 0, poses: 0, cells: 0 };
  readonly limits: InterferenceLimits;
  constructor(private readonly control: InterferenceControl = {}) {
    this.limits = { ...INTERFERENCE_LIMITS, ...control.limits };
    for (const key of Object.keys(this.limits) as (keyof InterferenceLimits)[]) if (!Number.isSafeInteger(this.limits[key]) || this.limits[key] < 0 || this.limits[key] > INTERFERENCE_LIMITS[key]) throw new SceneError('invalid_analysis_limit', `Invalid interference ${key} limit`);
  }
  charge(kind: keyof InterferenceLimits, amount: number, phase: string = kind): void {
    if (this.control.shouldStop?.()) throw new SceneError('analysis_cancelled', 'Interference analysis was cancelled');
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > this.limits[kind] - this.used[kind]) throw new SceneError('budget_exceeded', `Interference ${phase} exceeds the shared ${kind} limit`);
    this.used[kind] += amount;
  }
  work = (amount: number, phase?: string): void => this.charge('work', amount, phase);
  allocate(amount: number): void { this.charge('allocations', amount); }
}
