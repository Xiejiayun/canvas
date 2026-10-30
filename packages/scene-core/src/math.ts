import { mat4, quat, vec3 } from 'gl-matrix';
import { SceneError, type SceneDocument, type Transform, type Vec3 } from './types.js';

export function transformMatrix(t: Transform): mat4 { return mat4.fromRotationTranslationScale(mat4.create(), t.rotation, t.position, t.scale); }
export function worldMatrix(doc: SceneDocument, id: string): mat4 {
  const node = doc.scene.nodes[id];
  if (!node) throw new SceneError('missing_node', `Node ${id} does not exist`);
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
export function localForParent(doc: SceneDocument, world: mat4, parentId: string | null): Transform {
  if (parentId === null) return matrixTransform(world);
  const inverse = mat4.invert(mat4.create(), worldMatrix(doc, parentId));
  if (!inverse) throw new SceneError('unsupported_transform', 'Parent matrix is singular');
  return matrixTransform(mat4.multiply(mat4.create(), inverse, world));
}
export function translatedTransform(doc: SceneDocument, id: string, delta: Vec3, space: 'world' | 'local'): Transform {
  const node = doc.scene.nodes[id]!;
  if (delta.every(value => value === 0)) return node.transform;
  let localDelta = delta;
  if (space === 'world' && node.parentId !== null) {
    const inverse = mat4.invert(mat4.create(), worldMatrix(doc, node.parentId));
    if (!inverse) throw new SceneError('unsupported_transform', 'Parent matrix is singular');
    // A displacement uses only the inverse linear part. Translation does not
    // change local rotation or scale, and need not round-trip either through Float32.
    localDelta = [0, 1, 2].map(row => inverse[row]! * delta[0] + inverse[4 + row]! * delta[1] + inverse[8 + row]! * delta[2]) as Vec3;
  }
  return { ...node.transform, position: node.transform.position.map((value, axis) => value + localDelta[axis]!) as Vec3 };
}
