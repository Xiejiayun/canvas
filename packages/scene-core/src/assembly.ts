import { validateSpaceMetadata } from './space-validation.js';
import { mat4, quat } from 'gl-matrix';
import { assemblyDocumentSchema, mechanismDocumentSchema, spaceDocumentSchema, validateSchema } from './schema.js';
import { SCENE_ASSEMBLY_LIMITS, SceneError, identityTransform, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type ComponentFrame, type JointEndpoint, type MechanismJoint, type SceneDocument, type SceneNode, type SceneOperation, type Transform } from './types.js';

type AssemblySource = AssemblyDocument | MechanismDocument | SpaceDocument;

export interface AssemblyEvaluation {
  /** Derived local poses exist only for driven instances. Other nodes retain authored TRS. */
  localTransforms: Record<string, Transform>;
  /** Only participating instances have guaranteed rigid world TRS. */
  worldTransforms: Record<string, Transform>;
  worldMatrices: Record<string, mat4>;
  /** Grounded joint forest only; unrelated free instances are not included. */
  degreesOfFreedom: number;
}
const matrix = (): mat4 => new Float64Array(16) as unknown as mat4;
const multiply = (a: mat4, b: mat4): mat4 => mat4.multiply(matrix(), a, b);
const transform = (value: Transform): mat4 => mat4.fromRotationTranslationScale(matrix(), value.rotation, value.position, value.scale);
const inverse = (value: mat4): mat4 => {
  const result = mat4.invert(matrix(), value);
  if (!result) throw new SceneError('unsupported_transform', 'Assembly frame is singular');
  return result;
};
const frameMatrix = (frame: ComponentFrame): mat4 => transform({ position: frame.origin, rotation: frame.rotation, scale: [1, 1, 1] });
function rigidTransform(value: mat4): Transform {
  const rotation = mat4.getRotation(new Float64Array(4) as unknown as quat, value);
  quat.normalize(rotation, rotation);
  return { position: [value[12]!, value[13]!, value[14]!], rotation: [...rotation] as Transform['rotation'], scale: [1, 1, 1] };
}
function fail(code: string, message: string): never { throw new SceneError(code, message); }
function finite(value: number): boolean { return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)); }
function normalized(rotation: Transform['rotation']): boolean { return rotation.every(finite) && Math.abs(Math.hypot(...rotation) - 1) <= 1e-10; }
function identity(value: Transform): boolean {
  return value.position.every(v => v === 0) && value.scale.every(v => v === 1) && value.rotation.slice(0, 3).every(v => v === 0) && Math.abs(value.rotation[3]) === 1;
}
function instance(document: AssemblySource, id: string): Extract<AssemblyDocument['scene']['nodes'][string], { kind: 'component-instance' }> {
  const node = document.scene.nodes[id];
  if (node?.kind !== 'component-instance') fail('invalid_joint_instance', `Assembly participant ${id} must be a component instance`);
  return node;
}
function endpoint(document: AssemblySource, reference: JointEndpoint): void {
  const node = instance(document, reference.instanceId), frame = document.scene.componentFrames[reference.frameId];
  if (!frame || frame.definitionId !== node.definitionId) fail('invalid_joint_frame', 'Joint frame must belong to its instance component definition');
}
function drivers(document: AssemblySource): Map<string, [string, MechanismJoint]> {
  const result = new Map<string, [string, MechanismJoint]>();
  for (const [id, joint] of Object.entries(document.scene.joints)) {
    if (result.has(joint.child.instanceId)) fail('multiple_joint_drivers', 'An instance may have only one driving joint');
    result.set(joint.child.instanceId, [id, joint]);
  }
  return result;
}

const assemblyCache = new WeakMap<object, { snapshot: unknown; evaluation: AssemblyEvaluation }>();

function structuralEqualAssembly(a: unknown, b: unknown, seen: Set<object>): boolean {
  if (Object.is(a, b) && (a === null || typeof a !== 'object')) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (seen.has(a)) return false;
  seen.add(a);
  try {
    const aArr = Array.isArray(a);
    const bArr = Array.isArray(b);
    if (aArr || bArr) {
      if (!aArr || !bArr || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!structuralEqualAssembly(a[i], b[i], seen)) return false;
      }
      return true;
    }
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    let aCount = 0;
    for (const key in aObj) {
      if (!Object.hasOwn(aObj, key)) continue;
      aCount++;
      if (!Object.hasOwn(bObj, key) || !structuralEqualAssembly(aObj[key], bObj[key], seen)) return false;
    }
    let bCount = 0;
    for (const key in bObj) {
      if (Object.hasOwn(bObj, key)) bCount++;
    }
    return aCount === bCount;
  } finally {
    seen.delete(a);
  }
}

function cloneAssemblySnapshot(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('cycle');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array<unknown>(value.length);
      for (let i = 0; i < value.length; i++) out[i] = cloneAssemblySnapshot(value[i], seen);
      return out;
    }
    const src = value as Record<string, unknown>;
    const dst: Record<string, unknown> = {};
    for (const key in src) {
      if (Object.hasOwn(src, key)) dst[key] = cloneAssemblySnapshot(src[key], seen);
    }
    return dst;
  } finally {
    seen.delete(value);
  }
}

/** Double-precision analytic evaluation, with no global gl-matrix precision changes. */
export function evaluateAssembly(document: AssemblySource, skipSchemaValidation = false): AssemblyEvaluation {
  if (!skipSchemaValidation && document && typeof document === 'object') {
    const cached = assemblyCache.get(document);
    if (cached !== undefined && structuralEqualAssembly(document, cached.snapshot, new Set())) {
      return cached.evaluation;
    }
    const evaluation = evaluateAssemblyUncached(document, false);
    try {
      assemblyCache.set(document, { snapshot: cloneAssemblySnapshot(document, new Set()), evaluation });
    } catch {
      // Ignore cyclic/non-plain test mutations
    }
    return evaluation;
  }
  return evaluateAssemblyUncached(document, skipSchemaValidation);
}

function evaluateAssemblyUncached(document: AssemblySource, skipSchemaValidation: boolean): AssemblyEvaluation {
  if (!skipSchemaValidation) {
    validateSchema(document, document.version === 10 ? spaceDocumentSchema : document.version === 9 ? mechanismDocumentSchema : assemblyDocumentSchema);
    if (document.version === 10) validateSpaceMetadata(document);
  }
  const { nodes, componentFrames, fixedInstances, joints } = document.scene;
  const frameNames = new Map<string, Set<string>>(), retiredFrames = new Set(document.scene.retiredFrameIds);
  for (const [id, frame] of Object.entries(componentFrames)) {
    if (retiredFrames.has(id)) fail('retired_identity', `Frame ${id} was retired`);
    if (!document.scene.components[frame.definitionId]) fail('missing_component', 'A named frame requires an existing component definition');
    if (!normalized(frame.rotation)) fail('invalid_rotation', 'Component frame quaternion must have unit length');
    const names = frameNames.get(frame.definitionId) ?? new Set<string>(), name = frame.name.trim();
    if (!name || names.has(name)) fail('duplicate_frame_name', 'Frame names must be nonempty and unique within their definition');
    names.add(name); frameNames.set(frame.definitionId, names);
  }
  const fixed = new Set(fixedInstances), driven = drivers(document), participants = new Set(fixedInstances), jointNames = new Set<string>(), retiredJoints = new Set(document.scene.retiredJointIds);
  for (const [id, joint] of Object.entries(joints)) {
    if (retiredJoints.has(id)) fail('retired_identity', `Joint ${id} was retired`);
    endpoint(document, joint.parent); endpoint(document, joint.child);
    if (joint.parent.instanceId === joint.child.instanceId) fail('joint_cycle', 'A joint cannot drive its own parent');
    const name = joint.name.trim();
    if (!name || jointNames.has(name)) fail('duplicate_joint_name', 'Joint names must be nonempty and unique');
    jointNames.add(name);
    if (!(joint.min < joint.max)) fail('invalid_joint_limits', `${joint.type === 'prismatic' ? 'Prismatic' : 'Revolute'} limits require min < max for one degree of freedom`);
    if (joint.q < joint.min || joint.q > joint.max) fail('joint_limit', `Joint position ${joint.q} is outside [${joint.min}, ${joint.max}]`);
    participants.add(joint.parent.instanceId); participants.add(joint.child.instanceId);
    if (fixed.has(joint.child.instanceId)) fail('multiple_joint_drivers', 'A fixed instance cannot also be driven by a joint');
    if (!identity(nodes[joint.child.instanceId]!.transform)) fail('driven_transform', 'Driven instances must retain identity authored TRS; their joint defines the pose');
  }
  const parentOf = new Map<string, string>();
  for (const joint of Object.values(joints)) parentOf.set(joint.child.instanceId, joint.parent.instanceId);
  for (const id of participants) {
    instance(document, id);
    const chain = new Set<string>(); let cursor = id, depth = 0;
    while (parentOf.has(cursor)) {
      if (chain.has(cursor)) fail('joint_cycle', 'Joint relationships must not contain a closed loop');
      if (++depth > SCENE_ASSEMBLY_LIMITS.dependencyDepth) fail('budget_exceeded', 'Assembly dependency depth exceeds its limit');
      chain.add(cursor); cursor = parentOf.get(cursor)!;
    }
    if (!fixed.has(cursor)) fail('ungrounded_assembly', 'Every joint tree requires exactly one fixed root');
    const ancestors = new Set<string>(); let ancestor: string | null = id;
    while (ancestor !== null) {
      if (ancestors.has(ancestor)) fail('hierarchy_cycle', 'Assembly scene parent hierarchy contains a cycle');
      ancestors.add(ancestor); const node: SceneNode | undefined = nodes[ancestor];
      if (!node) fail('missing_parent', 'Assembly participant has a missing parent');
      if (ancestor !== id && node.kind !== 'group') fail('invalid_assembly_parent', 'Assembly instances require ordinary group ancestors');
      if (!node.transform.scale.every(value => value === 1) || !normalized(node.transform.rotation) || !node.transform.position.every(finite)) fail('nonrigid_assembly', 'Assembly participants and ancestors require finite rigid TRS with unit scale');
      ancestor = node.parentId;
    }
    if (Object.values(nodes).some(node => node.parentId === id)) fail('invalid_assembly_parent', 'Assembly component instances must be leaf nodes');
  }
  const localTransforms: Record<string, Transform> = {}, worldTransforms: Record<string, Transform> = {}, worldMatrices: Record<string, mat4> = {};
  const visiting = new Set<string>();
  const world = (id: string): mat4 => {
    if (worldMatrices[id]) return worldMatrices[id]!;
    if (visiting.has(id)) fail('joint_cycle', 'Scene parents and joint relationships contain a cycle');
    const node = nodes[id]; if (!node) fail('missing_node', `Node ${id} does not exist`);
    visiting.add(id);
    const incoming = driven.get(id)?.[1];
    let result: mat4;
    if (incoming) {
      const shift = incoming.type === 'prismatic'
        ? transform({ ...identityTransform(), position: [incoming.q, 0, 0] })
        : transform({ ...identityTransform(), rotation: [Math.sin(incoming.q / 2), 0, 0, Math.cos(incoming.q / 2)] });
      result = multiply(multiply(multiply(world(incoming.parent.instanceId), frameMatrix(componentFrames[incoming.parent.frameId]!)), shift), inverse(frameMatrix(componentFrames[incoming.child.frameId]!)));
      const local = node.parentId === null ? result : multiply(inverse(world(node.parentId)), result);
      localTransforms[id] = rigidTransform(local);
    } else result = node.parentId === null ? transform(node.transform) : multiply(world(node.parentId), transform(node.transform));
    if ([...result].some(value => !finite(value))) fail('unsupported_transform', 'Assembly world pose exceeds finite supported precision');
    visiting.delete(id); worldMatrices[id] = result;
    if (participants.has(id)) worldTransforms[id] = rigidTransform(result);
    return result;
  };
  for (const id of Object.keys(nodes)) world(id);
  return { localTransforms, worldTransforms, worldMatrices, degreesOfFreedom: Object.keys(joints).length };
}

export function resolveNodeTransform(document: SceneDocument, id: string, evaluation?: AssemblyEvaluation): Transform {
  const node = document.scene.nodes[id]; if (!node) fail('missing_node', `Node ${id} does not exist`);
  return (document.version === 8 || document.version === 9 || document.version === 10) ? (evaluation ?? evaluateAssembly(document)).localTransforms[id] ?? node.transform : node.transform;
}
/** Joint/scene descendants whose placement depends on a touched instance or parent. */
export function assemblyDependents(document: SceneDocument, ids: readonly string[]): string[] {
  if (document.version !== 8 && document.version !== 9 && document.version !== 10) return [];
  const affected = new Set(ids), initial = new Set(ids), joints = Object.values(document.scene.joints);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, node] of Object.entries(document.scene.nodes)) if (node.parentId !== null && affected.has(node.parentId) && !affected.has(id)) { affected.add(id); grew = true; }
    for (const joint of joints) if (affected.has(joint.parent.instanceId) && !affected.has(joint.child.instanceId)) { affected.add(joint.child.instanceId); grew = true; }
  }
  return [...affected].filter(id => !initial.has(id)).sort();
}
export function assertAssemblyTransformEditable(document: SceneDocument, id: string): void {
  if (document.version !== 8 && document.version !== 9 && document.version !== 10) return;
  const protectedIds = new Set([...document.scene.fixedInstances, ...Object.values(document.scene.joints).flatMap(joint => [joint.parent.instanceId, joint.child.instanceId])]);
  for (const participant of protectedIds) {
    let cursor: string | null = participant; const seen = new Set<string>();
    while (cursor !== null) {
      if (cursor === id) fail('assembly_transform_locked', 'Remove joint relations and unfix the root before changing this instance or its ancestors; use joint position to move a driven instance');
      if (seen.has(cursor)) fail('hierarchy_cycle', 'Scene parent hierarchy contains a cycle');
      seen.add(cursor); cursor = document.scene.nodes[cursor]?.parentId ?? null;
    }
  }
}
/** Includes both endpoints, downstream bodies and both sides of a retargeted proposal. */
export function assemblyOperationImpact(document: SceneDocument, operation: SceneOperation): string[] {
  if (document.version !== 8 && document.version !== 9 && document.version !== 10) return [];
  let direct: string[] = [], moving: string[] = [];
  const references = (joint: MechanismJoint | undefined): string[] => joint ? [joint.parent.instanceId, joint.child.instanceId] : [];
  const affectedJoints = (joints: (MechanismJoint | undefined)[]): void => {
    direct = joints.flatMap(references); moving = joints.flatMap(joint => joint ? [joint.child.instanceId] : []);
  };
  switch (operation.type) {
    case 'setComponentFrame': case 'deleteComponentFrame': affectedJoints(Object.values(document.scene.joints).filter(joint => joint.parent.frameId === operation.id || joint.child.frameId === operation.id)); break;
    case 'setAssemblyFixed': direct = moving = [operation.id]; break;
    case 'setPrismaticJoint': case 'setRevoluteJoint': affectedJoints([document.scene.joints[operation.id], operation.joint]); break;
    case 'setJointPosition': case 'deleteJoint': affectedJoints([document.scene.joints[operation.id]]); break;
  }
  return [...new Set([...direct, ...assemblyDependents(document, moving)])].sort();
}
