/*!
 * @license
 * The MIT License (MIT)
 *
 * Copyright (c) 2017-2024 JSCAD Organization
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import budgetApi from '@jscad/modeling/src/utils/sceneBudget.js';
import union from '@jscad/modeling/src/operations/booleans/unionGeom3Sub.js';
import subtract from '@jscad/modeling/src/operations/booleans/subtractGeom3Sub.js';
import intersect from '@jscad/modeling/src/operations/booleans/intersectGeom3Sub.js';
import { SceneError, type Vec3 } from './types.js';
import { triangulateBooleanPolygons, type BooleanPolygons, type BooleanCharge } from './boolean-mesh.js';
import { validateBooleanMesh } from './boolean-validation.js';

export type { BooleanPolygons } from './boolean-mesh.js';
type Counter = Parameters<BooleanCharge>[0];
type Counters = Record<Counter, number>;
export interface BooleanBudget { limits: Counters; used: Counters }
/** Cumulative allocations and work across one entire graph evaluation. */
export const BOOLEAN_BUDGET_LIMITS = Object.freeze({ work: 2_000_000, nodes: 100_000, fragments: 50_000, vertices: 200_000, slots: 2_000_000 });
export interface BooleanMeshResult {
  positions: number[]; indices: number[]; bounds: { min: Vec3; max: Vec3 }; volume: number; area: number;
  /** Metres / cubic metres; these are measured differences, not analytic values. */
  quantizationDisplacement: number; quantizationVolumeDelta: number; edgeDeviation: number; planeDeviation: number;
}
export const createBooleanBudget = (limits: Partial<Counters> = {}): BooleanBudget => budgetApi.createBudget({ ...BOOLEAN_BUDGET_LIMITS, ...limits });
export const chargeBoolean: BooleanCharge = (kind, amount) => { budgetApi.charge(kind, amount); };
export function withBooleanBudget<T>(budget: BooleanBudget, callback: () => T): T {
  try { return budgetApi.withBudget(budget, callback); }
  catch (error) {
    if (error instanceof SceneError) throw error;
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') throw new SceneError(error.code, error instanceof Error ? error.message : 'Boolean operation failed');
    throw error;
  }
}
const consumeValidation = (work: number): void => {
  // The validator prepays every data growth as work. Charging the same count
  // to slots conservatively bounds its storage as well as comparison effort.
  chargeBoolean('work', work); chargeBoolean('slots', work);
};
const precision = (message: string): never => { throw new SceneError('boolean_precision', message); };

/** Source triangles are Scene metres. This conversion does not round to Float32. */
export function booleanPolygonsFromMesh(positions: number[], indices: number[]): BooleanPolygons {
  validateBooleanMesh(positions, indices, consumeValidation);
  chargeBoolean('work', indices.length); chargeBoolean('fragments', indices.length / 3);
  chargeBoolean('vertices', indices.length); chargeBoolean('slots', indices.length * 4 + indices.length / 3);
  const polygons: BooleanPolygons = [];
  for (let i = 0; i < indices.length; i += 3) {
    const polygon: Vec3[] = [];
    for (let j = 0; j < 3; j++) {
      const index = indices[i + j]! * 3;
      polygon.push([positions[index]! * 1000, positions[index + 1]! * 1000, positions[index + 2]! * 1000]);
    }
    polygons.push(polygon);
  }
  return polygons;
}

/** Native fragments stay in mm; only the separately validated display mesh uses m. */
export function validateBooleanPolygons(polygons: BooleanPolygons): BooleanMeshResult {
  const result = triangulateBooleanPolygons(polygons, chargeBoolean);
  chargeBoolean('work', result.positions.length); chargeBoolean('slots', result.positions.length * 2);
  const positions = result.positions.map(value => value / 1000), rounded = positions.map(Math.fround);
  const exact = validateBooleanMesh(positions, result.indices, consumeValidation), display = validateBooleanMesh(rounded, result.indices, consumeValidation);
  let displacement = 0;
  for (let i = 0; i < positions.length; i += 3) {
    chargeBoolean('work', 1);
    displacement = Math.max(displacement, Math.hypot(positions[i]! - rounded[i]!, positions[i + 1]! - rounded[i + 1]!, positions[i + 2]! - rounded[i + 2]!));
  }
  for (let i = 0; i < result.indices.length; i += 3) {
    chargeBoolean('work', 1); chargeBoolean('slots', 12);
    const [ia, ib, ic] = [result.indices[i]! * 3, result.indices[i + 1]! * 3, result.indices[i + 2]! * 3];
    const normal = (values: number[]): Vec3 => {
      const ax = values[ib]! - values[ia]!, ay = values[ib + 1]! - values[ia + 1]!, az = values[ib + 2]! - values[ia + 2]!;
      const bx = values[ic]! - values[ia]!, by = values[ic + 1]! - values[ia + 1]!, bz = values[ic + 2]! - values[ia + 2]!;
      return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    };
    const a = normal(positions), b = normal(rounded);
    if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] <= 0) precision('Float32 conversion reverses a Boolean surface face');
  }
  const extent = Math.max(exact.bounds.max[0] - exact.bounds.min[0], exact.bounds.max[1] - exact.bounds.min[1], exact.bounds.max[2] - exact.bounds.min[2]);
  const quantizationVolumeDelta = Math.abs(exact.volume - display.volume);
  if (displacement > Math.max(1e-10, extent * 1e-6) || quantizationVolumeDelta > exact.volume * 1e-5) precision('Boolean Float32 display error exceeds the supported bound');
  return { positions, indices: result.indices, bounds: exact.bounds, volume: exact.volume, area: exact.area,
    quantizationDisplacement: displacement, quantizationVolumeDelta, edgeDeviation: result.edgeDeviation / 1000, planeDeviation: result.planeDeviation / 1000 };
}

export function computeBoolean(operation: 'union' | 'subtract' | 'intersect', left: BooleanPolygons, right: BooleanPolygons): { polygons: BooleanPolygons; mesh: BooleanMeshResult } {
  validateBooleanPolygons(left); validateBooleanPolygons(right);
  const wrap = (polygons: BooleanPolygons) => {
    chargeBoolean('work', polygons.length); chargeBoolean('fragments', polygons.length); chargeBoolean('slots', polygons.length + 16);
    return { polygons: polygons.map(vertices => ({ vertices })), transforms: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  };
  const result = { union, subtract, intersect }[operation](wrap(left), wrap(right));
  chargeBoolean('work', result.polygons.length); chargeBoolean('slots', result.polygons.length);
  const polygons = result.polygons.map(polygon => polygon.vertices);
  return { polygons, mesh: validateBooleanPolygons(polygons) };
}
