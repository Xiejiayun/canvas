import { mat4 } from 'gl-matrix';
import type { AssemblyEvaluation } from './assembly.js';
import type { InterferenceBudget } from './interference-budget.js';
import type { Bounds } from './interference-mesh.js';
import { SceneError, identityTransform, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type Transform, type Vec3 } from './types.js';

const matrix = (value: Transform): mat4 => mat4.fromRotationTranslationScale(new Float64Array(16) as unknown as mat4, value.rotation, value.position, value.scale);
const multiply = (a: mat4, b: mat4): mat4 => mat4.multiply(new Float64Array(16) as unknown as mat4, a, b);
const zero = (): Vec3 => [0, 0, 0];
function unsupported(message: string): never { throw new SceneError('unsupported_analysis', `Continuous assembly precision: ${message}`); }
function affine(value: mat4): void {
  if (value[3] !== 0 || value[7] !== 0 || value[11] !== 0 || value[15] !== 1) unsupported('a matrix is not exactly affine in homogeneous coordinates');
}
// Nonnegative bounds round upward. The extra minimum subnormal also covers
// underflow in IEEE-754 round-to-nearest arithmetic.
const view = new DataView(new ArrayBuffer(8));
function up(value: number): number {
  if (!Number.isFinite(value)) unsupported('an error bound is not finite');
  if (value === 0) return Number.MIN_VALUE;
  view.setFloat64(0, value); view.setBigUint64(0, view.getBigUint64(0) + 1n); return view.getFloat64(0);
}
const sum = (a: number, b: number): number => up(a + b);
const product = (a: number, b: number): number => up(a * b);
const rounding = (magnitude: number): number => sum(product(Number.EPSILON, magnitude), Number.MIN_VALUE);
export interface MotionState { matrix: mat4; velocity: Vec3; error: Vec3 }

/**
 * One varying prismatic coordinate enters the actual evaluator as axis*q.
 * Every subsequent affine right-multiply adds a q-independent, already-rounded
 * constant to each translation coordinate. Bound those operations in their real
 * order, relative to the captured pose plus velocity*(q-current), for all q.
 * Constant rotations/inverses need no ideal-matrix assumption: their represented
 * coefficients are identical at every pose. Non-affine inverses are rejected.
 */
export class PrismaticMotion {
  private readonly cache = new Map<string, MotionState>();
  private readonly incoming: Map<string, AssemblyDocument['scene']['joints'][string] | MechanismDocument['scene']['joints'][string]>;
  private readonly excursion: number;
  constructor(private readonly document: AssemblyDocument | MechanismDocument | SpaceDocument, private readonly assembly: AssemblyEvaluation, private readonly jointId: string, private readonly min: number, private readonly max: number, private readonly budget: InterferenceBudget) {
    const joints = Object.values(document.scene.joints);
    budget.work(joints.length + 64, 'continuous assembly graph'); budget.allocate(joints.length * 8 + 32);
    this.incoming = new Map(joints.map(joint => [joint.child.instanceId, joint]));
    this.excursion = sum(Math.max(Math.abs(min), Math.abs(max)), Math.abs(document.scene.joints[jointId]!.q));
  }
  private frame(id: string): mat4 {
    const value = this.document.scene.componentFrames[id]!;
    this.budget.work(128, 'continuous assembly frame'); this.budget.allocate(32);
    return matrix({ position: value.origin, rotation: value.rotation, scale: [1, 1, 1] });
  }
  private inverseFrame(id: string): mat4 {
    this.budget.work(256, 'continuous assembly inverse'); this.budget.allocate(32);
    const value = mat4.invert(new Float64Array(16) as unknown as mat4, this.frame(id));
    if (!value) unsupported('a frame inverse is singular'); affine(value); return value;
  }
  private additionError(state: MotionState, axis: number, constantMagnitude: number): number {
    if (state.velocity[axis] === 0 || constantMagnitude === 0) return state.error[axis]!;
    const currentMagnitude = Math.abs(state.matrix[12 + axis]!);
    const inputMagnitude = sum(sum(currentMagnitude, product(Math.abs(state.velocity[axis]!), this.excursion)), state.error[axis]!);
    // Error at q and error at the captured pose both enter the displacement.
    return sum(state.error[axis]!, sum(rounding(sum(inputMagnitude, constantMagnitude)), rounding(sum(currentMagnitude, constantMagnitude))));
  }
  private right(state: MotionState, value: mat4): MotionState {
    this.budget.work(2048, 'continuous assembly composition'); this.budget.allocate(512);
    affine(state.matrix); affine(value);
    const error = state.error.map((_, row) => {
      // Same association as gl-matrix's affine translation dot product.
      const constant = value[12]! * state.matrix[row]! + value[13]! * state.matrix[4 + row]! + value[14]! * state.matrix[8 + row]!;
      return this.additionError(state, row, Math.abs(constant));
    }) as Vec3;
    return { matrix: multiply(state.matrix, value), velocity: state.velocity, error };
  }
  private moving(parentFrame: mat4): MotionState {
    affine(parentFrame);
    this.budget.work(2048, 'continuous prismatic coordinate'); this.budget.allocate(512);
    const joint = this.document.scene.joints[this.jointId]!, velocity: Vec3 = [parentFrame[0]!, parentFrame[1]!, parentFrame[2]!];
    const error = velocity.map((axis, row) => {
      if (axis === 0) return 0;
      const maximumProduct = product(Math.abs(axis), Math.max(Math.abs(this.min), Math.abs(this.max)));
      const currentProduct = product(Math.abs(axis), Math.abs(joint.q)), offset = Math.abs(parentFrame[12 + row]!);
      const multiplicationError = Math.abs(axis) === 1 ? 0 : sum(rounding(maximumProduct), rounding(currentProduct));
      return offset === 0 ? multiplicationError : sum(multiplicationError, sum(rounding(sum(maximumProduct, offset)), rounding(sum(currentProduct, offset))));
    }) as Vec3;
    return { matrix: multiply(parentFrame, matrix({ ...identityTransform(), position: [joint.q, 0, 0] })), velocity, error };
  }
  world(id: string): MotionState {
    const cached = this.cache.get(id); if (cached) return cached;
    this.budget.work(256, 'continuous assembly path'); this.budget.allocate(64);
    const incoming = this.incoming.get(id), node = this.document.scene.nodes[id]!;
    let result: MotionState;
    if (incoming) {
      const parent = this.world(incoming.parent.instanceId);
      if (incoming === this.document.scene.joints[this.jointId]) {
        if (parent.velocity.some(value => value !== 0)) unsupported('the selected joint depends on its own motion');
        result = this.right(this.moving(this.right(parent, this.frame(incoming.parent.frameId)).matrix), this.inverseFrame(incoming.child.frameId));
      } else if (parent.velocity.some(value => value !== 0)) {
        const shift = incoming.type === 'prismatic' ? { ...identityTransform(), position: [incoming.q, 0, 0] as Vec3 } : { ...identityTransform(), rotation: [Math.sin(incoming.q / 2), 0, 0, Math.cos(incoming.q / 2)] as Transform['rotation'] };
        result = this.right(this.right(this.right(parent, this.frame(incoming.parent.frameId)), matrix(shift)), this.inverseFrame(incoming.child.frameId));
      } else result = { matrix: this.assembly.worldMatrices[id]!, velocity: zero(), error: zero() };
    } else if (node.parentId !== null) result = this.right(this.world(node.parentId), matrix(node.transform));
    else result = { matrix: this.assembly.worldMatrices[id]!, velocity: zero(), error: zero() };
    if (Array.from(result.matrix).some((value, index) => value !== this.assembly.worldMatrices[id]![index])) unsupported('the motion chain differs from the evaluated pose');
    this.cache.set(id, result); return result;
  }
  place(state: MotionState, transform: Transform): MotionState { return this.right(state, matrix(transform)); }
  meshError(state: MotionState, local: Bounds): Vec3 {
    this.budget.work(2048, 'continuous mesh placement'); this.budget.allocate(512);
    affine(state.matrix);
    return state.error.map((_, row) => {
      // Upper bound the q-independent three-term point dot product, including
      // its rounded products/sums, before the final addition of translation.
      let magnitude = 0;
      for (let axis = 0; axis < 3; axis++) magnitude = sum(magnitude, product(Math.abs(state.matrix[4 * axis + row]!), Math.max(Math.abs(local.min[axis]!), Math.abs(local.max[axis]!))));
      return this.additionError(state, row, magnitude);
    }) as Vec3;
  }
}
