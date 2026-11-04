import { mat4 } from 'gl-matrix';
import { cloneDocument, validateDocumentGeometry } from './document.js';
import { evaluateAssembly, type AssemblyEvaluation } from './assembly.js';
import { createBooleanBudget, type BooleanBudget } from './boolean-kernel.js';
import { sha256 } from './glb.js';
import type { SceneGeometryEvaluation } from './sketches.js';
import { SceneError, identityTransform, type SceneDocument, type Transform, type Vec3 } from './types.js';
import { InterferenceBudget } from './interference-budget.js';
import { PrismaticMotion } from './interference-motion.js';
import { boxMesh, boundsDistance, createMesh, meshPair, type AnalysisMesh, type Bounds } from './interference-mesh.js';
import { boxSweep, disjointBoxes, mergeIntervals, sourceBoxes, transformedBox } from './interference-boxes.js';
import type { InterferenceControl, InterferencePair, InterferenceReport, InterferenceRequest, InterferenceSweep } from './interference-types.js';

const matrix = (transform: Transform = identityTransform()): mat4 => mat4.fromRotationTranslationScale(new Float64Array(16) as unknown as mat4, transform.rotation, transform.position, transform.scale);
const multiply = (a: mat4, b: mat4): mat4 => mat4.multiply(new Float64Array(16) as unknown as mat4, a, b);
const reason = (error: unknown): string => error instanceof SceneError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
function unsupported(message: string): never { throw new SceneError('unsupported_analysis', message); }
interface Body { id: string; meshes: AnalysisMesh[]; boxes: Bounds[] | null; reason?: string }
function pairs<T>(values: T[]): [T, T][] { return values.flatMap((a, i) => values.slice(i + 1).map(b => [a, b] as [T, T])); }
function unknownPair(aId: string, bId: string, message: string): InterferencePair { return { aId, bId, status: 'unknown', distance: null, witness: null, overlapVolume: null, clearanceSatisfied: null, method: 'unsupported', reason: message }; }
function observedBooleanBudget(budget: InterferenceBudget): BooleanBudget {
  const result = createBooleanBudget();
  result.used = new Proxy(result.used, { set(target, property, value: number) {
    const key = property as keyof typeof target, previous = target[key];
    if (key === 'work') budget.work(value - previous, 'Boolean source generation');
    if (key === 'slots') budget.allocate(value - previous);
    return Reflect.set(target, property, value);
  } });
  return result;
}
function reserveAssembly(document: SceneDocument, inputSize: number, budget: InterferenceBudget): void {
  if (document.version !== 8 && document.version !== 9 && document.version !== 10) return;
  const nodes = Object.keys(document.scene.nodes).length, joints = Object.keys(document.scene.joints).length, frames = Object.keys(document.scene.componentFrames).length;
  // Prepay the existing schema, hierarchy, participant scans and bounded matrix operations per pose.
  budget.work(inputSize + nodes * (nodes * 2 + 2048) + joints * 4096 + frames * 64, 'assembly pose');
  budget.allocate(inputSize + nodes * 512 + joints * 1024 + frames * 32);
}
function validateRequest(document: SceneDocument, request: InterferenceRequest): void {
  if (!Array.isArray(request.nodeIds) || request.nodeIds.length < 2 || request.nodeIds.length > 16 || new Set(request.nodeIds).size !== request.nodeIds.length || request.nodeIds.some(id => typeof id !== 'string' || !document.scene.nodes[id])) throw new SceneError('invalid_analysis_selection', 'Select between 2 and 16 distinct existing solid nodes');
  if (request.clearance !== undefined && (!Number.isFinite(request.clearance) || request.clearance < 0 || request.clearance > 1e4)) throw new SceneError('invalid_clearance', 'Clearance must be a finite nonnegative distance up to 10000 m');
  if (request.sweep) {
    if (document.version !== 8 && document.version !== 9 && document.version !== 10) throw new SceneError('invalid_analysis_joint', 'A sweep requires an assembly or mechanism document');
    const joint = document.scene.joints[request.sweep.jointId];
    if (!joint) throw new SceneError('invalid_analysis_joint', 'Sweep joint does not exist');
    const min = request.sweep.min ?? joint.min, max = request.sweep.max ?? joint.max, samples = request.sweep.samples ?? 9;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || min < joint.min || max > joint.max) throw new SceneError('invalid_analysis_range', 'Sweep range must be a nonempty interval within the joint limits');
    if (!Number.isSafeInteger(samples) || samples < 2 || samples > 33) throw new SceneError('invalid_analysis_samples', 'Sweep samples must be an integer from 2 to 33');
  }
}
function pendingSweep(document: SceneDocument, request: InterferenceRequest, message: string): InterferenceSweep | undefined {
  if (!request.sweep || (document.version !== 8 && document.version !== 9 && document.version !== 10)) return;
  const joint = document.scene.joints[request.sweep.jointId]!, min = request.sweep.min ?? joint.min, max = request.sweep.max ?? joint.max;
  return { jointId: request.sweep.jointId, min, max, method: 'sampled', status: 'unknown', pairs: [], samples: [], unresolved: [{ min, max, includeMin: true, includeMax: true }], reason: message };
}

class Analysis {
  private readonly localMeshes = new Map<string, AnalysisMesh>();
  private readonly localBoxes = new Map<string, { boxes: Bounds[] | null; reason?: string }>();
  constructor(private readonly document: SceneDocument, private readonly evaluation: SceneGeometryEvaluation | undefined, private readonly budget: InterferenceBudget, private readonly booleanBudget: BooleanBudget) {}
  private local(id: string): AnalysisMesh {
    const cached = this.localMeshes.get(id); if (cached) return cached;
    const node = this.document.scene.nodes[id]!, shape = node.kind === 'primitive' ? node.geometry : this.evaluation?.geometries[id];
    if (!shape || (shape.type !== 'box' && shape.type !== 'mesh')) unsupported(`Node ${id} has no supported closed core mesh; only boxes and generated closed meshes are supported`);
    this.budget.allocate(128);
    const data = shape.type === 'box' ? boxMesh({ min: [-shape.width / 2, -shape.height / 2, -shape.depth / 2], max: [shape.width / 2, shape.height / 2, shape.depth / 2] }) : shape;
    const mesh = createMesh(data.positions, data.indices, matrix(), this.budget); this.localMeshes.set(id, mesh); return mesh;
  }
  bodies(ids: string[], assembly = this.evaluation?.assembly): Body[] {
    this.budget.charge('poses', 1);
    this.budget.allocate(ids.length * 16);
    const matrices = new Map<string, mat4>();
    const world = (id: string): mat4 => {
      if (assembly) return assembly.worldMatrices[id]!;
      const cached = matrices.get(id); if (cached) return cached;
      this.budget.work(256, 'world hierarchy'); this.budget.allocate(64); const node = this.document.scene.nodes[id]!, local = matrix(node.transform), result = node.parentId === null ? local : multiply(world(node.parentId), local);
      matrices.set(id, result); return result;
    };
    return ids.map(id => {
      const node = this.document.scene.nodes[id]!, body: Body = { id, meshes: [], boxes: [] };
      const partCount = node.kind === 'component-instance' ? this.evaluation?.componentParts?.[id]?.length ?? 0 : 1;
      this.budget.work(partCount * 256, 'component placement'); this.budget.allocate(partCount * 64);
      const parts = node.kind === 'component-instance' ? this.evaluation?.componentParts?.[id]?.map(part => ({ id: part.sourceId, matrix: multiply(world(id), matrix(part.transform)) })) : [{ id, matrix: world(id) }];
      if (!parts?.length) return { ...body, boxes: null, reason: 'Unsupported or empty component definition' };
      for (const part of parts) {
        try {
          const local = this.local(part.id);
          body.meshes.push(createMesh(local.positions, local.indices, part.matrix, this.budget));
          let certificate = this.localBoxes.get(part.id);
          if (!certificate) {
            try { certificate = { boxes: sourceBoxes(this.document, part.id, this.evaluation, local, this.budget, this.booleanBudget) }; }
            catch (error) { if (!(error instanceof SceneError) || error.code !== 'unsupported_analysis') throw error; certificate = { boxes: null, reason: reason(error) }; }
            this.localBoxes.set(part.id, certificate);
          }
          if (body.boxes && certificate.boxes) {
            try { body.boxes.push(...certificate.boxes.map(box => transformedBox(box, part.matrix, this.budget))); }
            catch (error) { if (!(error instanceof SceneError) || error.code !== 'unsupported_analysis') throw error; body.boxes = null; body.reason = reason(error); }
          } else { body.boxes = null; if (certificate.reason !== undefined) body.reason ??= certificate.reason; }
        } catch (error) {
          if (!(error instanceof SceneError) || error.code !== 'unsupported_analysis') throw error;
          body.meshes = []; body.boxes = null; body.reason = reason(error); break;
        }
      }
      if (body.boxes) body.boxes = disjointBoxes(body.boxes, this.budget);
      return body;
    });
  }
  pair(a: Body, b: Body, clearance: number): InterferencePair {
    if (!a.meshes.length || !b.meshes.length) return unknownPair(a.id, b.id, a.reason ?? b.reason ?? 'Unsupported solid');
    let status: InterferencePair['status'] = 'separated', gap = Infinity, witness: InterferencePair['witness'] = null, uncertainty: string | undefined;
    let overlapVolume: number | null = null;
    const tolerance = Math.max(...a.meshes.map(mesh => mesh.tolerance), ...b.meshes.map(mesh => mesh.tolerance));
    if (a.boxes && b.boxes) {
      // These disjoint cells have already been proved equal to the actual solids.
      // Comparing their material directly avoids repeating a triangle narrow phase.
      overlapVolume = 0;
      let depth = 0;
      for (const aa of a.boxes) for (const bb of b.boxes) {
        this.budget.work(64, 'certified solid proximity'); this.budget.allocate(32);
        const distance = boundsDistance(aa, bb);
        const overlap = [0, 1, 2].map(axis => Math.min(aa.max[axis]!, bb.max[axis]!) - Math.max(aa.min[axis]!, bb.min[axis]!));
        depth = Math.max(depth, Math.min(...overlap));
        overlapVolume += overlap.reduce((volume, length) => volume * Math.max(0, length), 1);
        if (distance < gap) {
          gap = distance;
          const pointA: Vec3 = [0, 0, 0], pointB: Vec3 = [0, 0, 0];
          for (const axis of [0, 1, 2]) {
            if (aa.max[axis]! < bb.min[axis]!) { pointA[axis] = aa.max[axis]!; pointB[axis] = bb.min[axis]!; }
            else if (bb.max[axis]! < aa.min[axis]!) { pointA[axis] = aa.min[axis]!; pointB[axis] = bb.max[axis]!; }
            else pointA[axis] = pointB[axis] = Math.max(aa.min[axis]!, bb.min[axis]!);
          }
          witness = { a: pointA, b: pointB };
        }
      }
      if ((depth > 0 && depth <= tolerance) || (gap > 0 && gap <= tolerance)) return { ...unknownPair(a.id, b.id, `Certified surfaces have a positive ${depth > 0 ? 'overlap' : 'gap'} below the ${tolerance} m numerical resolution`), method: 'certified-boxes' };
      if (depth > 0) { status = 'penetrating'; gap = 0; witness = null; }
      else if (gap === 0) status = 'touching';
    } else {
      for (const left of a.meshes) for (const right of b.meshes) {
        const result = meshPair(left, right, this.budget);
        if (result.distance !== null && result.distance < gap) { gap = result.distance; witness = result.witness; }
        if (result.status === 'penetrating') status = 'penetrating';
        else if (result.status === 'unknown') uncertainty ??= result.reason ?? 'Indeterminate mesh pair';
        else if (result.status === 'touching' && status !== 'penetrating') status = 'touching';
      }
    }
    if (uncertainty && status !== 'penetrating') return { ...unknownPair(a.id, b.id, uncertainty), method: 'closed-mesh' };
    const satisfied = status === 'penetrating' ? false : status === 'touching' ? clearance === 0 : clearance === 0 ? true : gap > clearance + tolerance ? true : gap < clearance - tolerance ? false : null;
    return { aId: a.id, bId: b.id, status, distance: gap, witness, overlapVolume, clearanceSatisfied: satisfied, method: a.boxes && b.boxes ? 'certified-boxes' : 'closed-mesh', ...(satisfied === null ? { reason: 'Distance is too close to the requested threshold to certify clearance' } : {}) };
  }
  motion(body: Body, motion: PrismaticMotion): { velocity: Vec3; error: Vec3 } {
    this.budget.work(64 + body.meshes.length, 'continuous body certificate'); this.budget.allocate(64 + body.meshes.length);
    const state = motion.world(body.id), node = this.document.scene.nodes[body.id]!, error: Vec3 = [0, 0, 0];
    const parts = node.kind === 'component-instance' ? this.evaluation!.componentParts![body.id]! : [{ sourceId: body.id, transform: identityTransform() }];
    for (const part of parts) {
      this.budget.work(16, 'continuous part certificate'); this.budget.allocate(16);
      const placed = node.kind === 'component-instance' ? motion.place(state, part.transform) : state;
      const bound = motion.meshError(placed, this.local(part.sourceId).bounds);
      for (let axis = 0; axis < 3; axis++) error[axis] = Math.max(error[axis]!, bound[axis]!);
    }
    const resolution = Math.max(...body.meshes.map(mesh => mesh.tolerance));
    if (error.some(value => value > resolution)) unsupported(`Continuous assembly precision for ${body.id}: intermediate transform roundoff exceeds the ${resolution} m mesh resolution`);
    return { velocity: state.velocity, error };
  }
}

/** Derived analysis only. Captures input before the first await and never writes a scene pose. */
export async function analyzeInterference(document: SceneDocument, request: InterferenceRequest, control: InterferenceControl = {}): Promise<InterferenceReport> {
  const serialized = JSON.stringify({ document, request });
  if (serialized.length > 4 * 1024 * 1024) throw new SceneError('budget_exceeded', 'Analysis input exceeds its capture limit');
  const captured = cloneDocument(document), options = structuredClone(request); validateRequest(captured, options);
  const inputFingerprint = await sha256(new TextEncoder().encode(serialized)), budget = new InterferenceBudget(control), clearance = options.clearance ?? 0;
  const report: InterferenceReport = { algorithmVersion: 1, inputFingerprint, clearance, pairs: pairs(options.nodeIds).map(([a, b]) => unknownPair(a, b, 'Analysis did not complete')), budget: budget.used, limitations: [
    'Distances describe the actual supported closed polygon mesh; they are not a manufacturing or collision-safety certification.',
    'Source sketch, revolve and constraint generation retain their existing independent bounded limits. Boolean work and interference, certificate and sweep loops share this analysis ledger.',
    'Analysis runs synchronously after hashing. Without a worker, shouldStop is a context-invalidated check, not an interactive main-thread cancellation guarantee.',
    'Sweep clear means no penetration in the certified range; the clearance threshold is evaluated at the current pose only.',
    'Analytic interval endpoints use floating point source coordinates. A nominal endpoint may be numerically indeterminate in the static check; intervals do not override that result.',
  ] };
  const pending = pendingSweep(captured, options, 'Range has not been proved');
  if (pending !== undefined) report.sweep = pending;
  try {
    budget.work(serialized.length, 'captured source'); budget.allocate(serialized.length * 8);
    reserveAssembly(captured, serialized.length, budget);
    const booleanBudget = observedBooleanBudget(budget), { evaluation } = validateDocumentGeometry(captured, booleanBudget), analysis = new Analysis(captured, evaluation, budget, booleanBudget), bodies = analysis.bodies(options.nodeIds);
    report.pairs = pairs(bodies).map(([a, b]) => analysis.pair(a, b, clearance));
    if (!options.sweep || !report.sweep || (captured.version !== 8 && captured.version !== 9 && captured.version !== 10)) return report;
    const sweep = report.sweep, joint = captured.scene.joints[options.sweep.jointId]!;
    if (joint.type === 'prismatic' && bodies.every(body => body.boxes !== null)) {
      sweep.method = 'analytic-boxes';
      const motion = new PrismaticMotion(captured, evaluation!.assembly!, options.sweep.jointId, sweep.min, sweep.max, budget);
      budget.work(bodies.length * 16, 'continuous motion certificates'); budget.allocate(bodies.length * 16);
      const certificates = new Map(bodies.map(body => [body.id, analysis.motion(body, motion)]));
      sweep.pairs = pairs(bodies).map(([a, b]) => {
        budget.work(64 + a.meshes.length + b.meshes.length, 'continuous pair certificate'); budget.allocate(64 + a.meshes.length + b.meshes.length);
        const am = certificates.get(a.id)!, bm = certificates.get(b.id)!;
        return { aId: a.id, bId: b.id, ...boxSweep(a.boxes!, b.boxes!, am.velocity.map((value, axis) => value - bm.velocity[axis]!) as Vec3, sweep.min, sweep.max, joint.q, budget, Math.max(...a.meshes.map(mesh => mesh.tolerance), ...b.meshes.map(mesh => mesh.tolerance)), am.error.map((value, axis) => (value + bm.error[axis]!) * (1 + Number.EPSILON)) as Vec3) };
      });
      sweep.unresolved = mergeIntervals(sweep.pairs.flatMap(pair => pair.unresolved), budget);
      sweep.status = sweep.pairs.some(pair => pair.penetration.length) ? 'interference' : sweep.unresolved.length ? 'unknown' : 'clear';
      if (sweep.unresolved.length) sweep.reason = 'Numerical boundary bands remain unresolved; listed contacts are nominal affine-model boundaries'; else delete sweep.reason;
    } else {
      sweep.reason = joint.type === 'revolute' ? 'Rotational travel is sampled; no continuous range is proved' : bodies.find(body => !body.boxes)?.reason ?? 'A source has no certified orthogonal decomposition';
      const samples = options.sweep.samples ?? 9;
      for (let i = 0; i < samples; i++) {
        reserveAssembly(captured, serialized.length, budget);
        const q = i === samples - 1 ? sweep.max : sweep.min + (sweep.max - sweep.min) * i / (samples - 1), candidate = { ...captured, scene: { ...captured.scene, joints: { ...captured.scene.joints, [options.sweep.jointId]: { ...joint, q } } } } as typeof captured;
        const assembly: AssemblyEvaluation = evaluateAssembly(candidate), sampleBodies = analysis.bodies(options.nodeIds, assembly);
        sweep.samples.push({ q, pairs: pairs(sampleBodies).map(([a, b]) => analysis.pair(a, b, clearance)) });
      }
      sweep.status = sweep.samples.some(sample => sample.pairs.some(pair => pair.status === 'penetrating')) ? 'interference' : 'unknown';
    }
  } catch (error) {
    const message = reason(error); report.limitations.push(message);
    report.pairs = report.pairs.map(pair => pair.reason === 'Analysis did not complete' ? unknownPair(pair.aId, pair.bId, message) : pair);
    if (report.sweep) { report.sweep.status = 'unknown'; report.sweep.reason = message; report.sweep.unresolved = [{ min: report.sweep.min, max: report.sweep.max, includeMin: true, includeMax: true }]; }
  }
  return report;
}
