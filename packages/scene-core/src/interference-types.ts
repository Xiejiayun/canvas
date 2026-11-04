import type { Vec3 } from './types.js';

export type InterferenceStatus = 'separated' | 'touching' | 'penetrating' | 'unknown';
export interface InterferenceRequest {
  /** Explicit solid nodes or component instances; hidden selected nodes are included. */
  nodeIds: string[];
  /** Required minimum Euclidean separation, in metres. Defaults to zero. */
  clearance?: number;
  /** One independent joint coordinate; omitted limits use the saved joint limits. */
  sweep?: { jointId: string; min?: number; max?: number; samples?: number };
}
export interface InterferenceLimits {
  work: number;
  /** Cumulative conservative scalar/reference/64-bit-limb slots, not live heap bytes. */
  allocations: number;
  /** Includes the current pose and every requested sample pose. */
  poses: number;
  cells: number;
}
export interface InterferenceControl {
  /** Limits may only reduce the built-in limits. */
  limits?: Partial<InterferenceLimits>;
  /** Checked inside bounded loops; cancellation leaves unproved results unknown. */
  shouldStop?: () => boolean;
}
export interface InterferencePair {
  aId: string;
  bId: string;
  status: InterferenceStatus;
  /** Solid separation; zero for touching/penetrating, null when unproved. */
  distance: number | null;
  witness: { a: Vec3; b: Vec3 } | null;
  /** Available only from a certified disjoint box decomposition. Cubic metres. */
  overlapVolume: number | null;
  clearanceSatisfied: boolean | null;
  method: 'certified-boxes' | 'closed-mesh' | 'unsupported';
  reason?: string;
}
export interface InterferenceInterval { min: number; max: number; includeMin: boolean; includeMax: boolean }
export interface InterferenceSweepPair {
  aId: string;
  bId: string;
  penetration: InterferenceInterval[];
  /** Nominal equality boundaries of the captured affine model, not certified static contact. */
  touching: InterferenceInterval[];
  unresolved: InterferenceInterval[];
  /** Conservative joint-coordinate resolution used around nominal boundaries. */
  boundaryResolution: number;
}
export interface InterferenceSweep {
  jointId: string;
  min: number;
  max: number;
  method: 'analytic-boxes' | 'sampled';
  /** clear requires a complete analytic proof; collision samples do not prove the remaining range. */
  status: 'clear' | 'interference' | 'unknown';
  pairs: InterferenceSweepPair[];
  samples: { q: number; pairs: InterferencePair[] }[];
  unresolved: InterferenceInterval[];
  reason?: string;
}
export interface InterferenceReport {
  algorithmVersion: 1;
  /** SHA-256 of captured input and request; not an authorization token. */
  inputFingerprint: string;
  clearance: number;
  pairs: InterferencePair[];
  sweep?: InterferenceSweep;
  budget: InterferenceLimits;
  limitations: string[];
}
