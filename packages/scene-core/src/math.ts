import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { SceneError, type SceneDocument, type Transform, type Vec3 } from './types.js';
import { evaluateAssembly, resolveNodeTransform, type AssemblyEvaluation } from './assembly.js';

export function transformMatrix(t: Transform): mat4 { return mat4.fromRotationTranslationScale(mat4.create(), t.rotation, t.position, t.scale); }
export function worldMatrix(doc: SceneDocument, id: string, assembly?: AssemblyEvaluation): mat4 {
  const node = doc.scene.nodes[id];
  if (!node) throw new SceneError('missing_node', `Node ${id} does not exist`);
  if (doc.version === 8 || doc.version === 9 || doc.version === 10) return (assembly ?? evaluateAssembly(doc)).worldMatrices[id]!;
  const local = transformMatrix(node.transform);
  return node.parentId === null ? local : mat4.multiply(mat4.create(), worldMatrix(doc, node.parentId), local);
}
export function matrixTransform(matrix: ArrayLike<number>): Transform {
  const m = mat4.clone(matrix as mat4);
  const position = mat4.getTranslation(vec3.create(), m), scale = mat4.getScaling(vec3.create(), m);
  if ([...scale].some(v => v <= 1e-10) || mat4.determinant(m) <= 0) throw new SceneError('unsupported_transform', 'Mirrored or singular transforms are unsupported');
  // Orthogonality catches shear before extracting the quaternion. gl-matrix uses Float32 by default.
  const axes = [[m[0]!, m[1]!, m[2]!], [m[4]!, m[5]!, m[6]!], [m[8]!, m[9]!, m[10]!]];
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const dot = axes[i]!.reduce((s, v, k) => s + v * axes[j]![k]!, 0) / (scale[i]! * scale[j]!);
    if (Math.abs(dot) > 1e-5) throw new SceneError('unsupported_shear', 'World transform cannot be represented by local TRS without shear');
  }
  const rotation = quat.normalize(quat.create(), mat4.getRotation(quat.create(), m));
  const out: Transform = { position: [...position] as Vec3, rotation: [...rotation] as Transform['rotation'], scale: [...scale] as Vec3 };
  const matches = (): boolean => {
    const reconstructed = transformMatrix(out);
    return ![...m].some((v, i) => Math.abs(v - reconstructed[i]!) > 1e-4 * Math.max(1, Math.abs(v)));
  };
  // Existing GLB metadata is verified exactly. Preserve the previous result for
  // every matrix it accepted, including its Float32 rounding.
  if (matches()) return out;
  // gl-matrix 3.x getRotation cannot reliably remove nonuniform scale. Divide
  // each basis column by its own length before extracting the rotation.
  const rotationMatrix = mat4.clone(m);
  for (let axis = 0; axis < 3; axis++) for (let row = 0; row < 3; row++) rotationMatrix[axis * 4 + row] = m[axis * 4 + row]! / scale[axis]!;
  out.rotation = [...quat.normalize(quat.create(), mat4.getRotation(quat.create(), rotationMatrix))] as Transform['rotation'];
  if (!matches()) throw new SceneError('unsupported_transform', 'Matrix contains a non-TRS component');
  return out;
}
/** v8 editing keeps double precision without changing legacy GLB decomposition. */
export function preciseMatrixTransform(matrix: ArrayLike<number>, authoredScale?: Vec3): Transform {
  const m = new Float64Array(Array.from(matrix)) as unknown as mat4;
  // Migrated free nodes retain the existing TRS acceptance tolerance. Only a
  // proven rigid operation may restore authored scale with tighter checking.
  const shearTolerance = authoredScale ? 1e-12 : 1e-5, reconstructionTolerance = authoredScale ? 1e-12 : 1e-4;
  const scale: Vec3 = [Math.hypot(m[0]!, m[1]!, m[2]!), Math.hypot(m[4]!, m[5]!, m[6]!), Math.hypot(m[8]!, m[9]!, m[10]!)];
  if ([...m].some(value => !Number.isFinite(value)) || scale.some(value => value <= 1e-10) || mat4.determinant(m) <= 0) throw new SceneError('unsupported_transform', 'Mirrored, singular or non-finite transforms are unsupported');
  const rotationMatrix = new Float64Array(m) as unknown as mat4;
  for (let axis = 0; axis < 3; axis++) for (let row = 0; row < 3; row++) rotationMatrix[axis * 4 + row] = m[axis * 4 + row]! / scale[axis]!;
  for (let first = 0; first < 3; first++) for (let second = first + 1; second < 3; second++) {
    let dot = 0;
    for (let row = 0; row < 3; row++) dot += rotationMatrix[first * 4 + row]! * rotationMatrix[second * 4 + row]!;
    if (Math.abs(dot) > shearTolerance) throw new SceneError('unsupported_shear', 'World transform cannot be represented by local TRS without shear');
  }
  const rotation = quat.fromMat3(new Float64Array(4) as unknown as quat, mat3.fromMat4(new Float64Array(9) as unknown as mat3, rotationMatrix));
  quat.normalize(rotation, rotation);
  const result: Transform = { position: [m[12]!, m[13]!, m[14]!], rotation: [...rotation] as Transform['rotation'], scale: [...(authoredScale ?? scale)] as Vec3 };
  const reconstructed = mat4.fromRotationTranslationScale(new Float64Array(16) as unknown as mat4, result.rotation, result.position, result.scale);
  if ([...m].some((value, index) => Math.abs(value - reconstructed[index]!) > reconstructionTolerance * Math.max(1, Math.abs(value)))) throw new SceneError('unsupported_transform', 'Matrix contains a non-TRS component');
  return result;
}

function rigidParentChain(doc: SceneDocument, id: string | null): boolean {
  const seen = new Set<string>();
  while (id !== null) {
    if (seen.has(id)) return false;
    seen.add(id); const node = doc.scene.nodes[id];
    if (!node || !node.transform.scale.every(value => value === 1) || Math.abs(Math.hypot(...node.transform.rotation) - 1) > 64 * Number.EPSILON) return false;
    id = node.parentId;
  }
  return true;
}

/** scaleSourceId is supplied only for reparenting or a verified rigid world delta. */
export function localForParent(doc: SceneDocument, world: mat4, parentId: string | null, scaleSourceId?: string, assembly?: AssemblyEvaluation): Transform {
  if (doc.version === 8 || doc.version === 9 || doc.version === 10) {
    const inverse = parentId === null ? null : mat4.invert(new Float64Array(16) as unknown as mat4, worldMatrix(doc, parentId, assembly));
    if (parentId !== null && !inverse) throw new SceneError('unsupported_transform', 'Parent matrix is singular');
    const local = inverse ? mat4.multiply(new Float64Array(16) as unknown as mat4, inverse, world) : world;
    const source = scaleSourceId === undefined ? undefined : doc.scene.nodes[scaleSourceId];
    // Rigid changes of basis preserve the authored scale exactly, including
    // genuine nonunit scale. Never round a decomposed near-unit scale to one.
    const preserveScale = source && Math.abs(Math.hypot(...source.transform.rotation) - 1) <= 64 * Number.EPSILON && rigidParentChain(doc, source.parentId) && rigidParentChain(doc, parentId);
    return preciseMatrixTransform(local, preserveScale ? source.transform.scale : undefined);
  }
  if (parentId === null) return matrixTransform(world);
  const inverse = mat4.invert(mat4.create(), worldMatrix(doc, parentId));
  if (!inverse) throw new SceneError('unsupported_transform', 'Parent matrix is singular');
  return matrixTransform(mat4.multiply(mat4.create(), inverse, world));
}
export function translatedTransform(doc: SceneDocument, id: string, delta: Vec3, space: 'world' | 'local', assembly?: AssemblyEvaluation): Transform {
  const node = doc.scene.nodes[id]!;
  const current = resolveNodeTransform(doc, id, assembly);
  if (delta.every(value => value === 0)) return current;
  let localDelta = delta;
  if (space === 'world' && node.parentId !== null) {
    const inverse = mat4.invert((doc.version === 8 || doc.version === 9 || doc.version === 10) ? new Float64Array(16) as unknown as mat4 : mat4.create(), worldMatrix(doc, node.parentId, assembly));
    if (!inverse) throw new SceneError('unsupported_transform', 'Parent matrix is singular');
    // A displacement uses only the inverse linear part. Translation does not
    // change local rotation or scale, and need not round-trip either through Float32.
    localDelta = [0, 1, 2].map(row => inverse[row]! * delta[0] + inverse[4 + row]! * delta[1] + inverse[8 + row]! * delta[2]) as Vec3;
  }
  return { ...current, position: current.position.map((value, axis) => value + localDelta[axis]!) as Vec3 };
}
