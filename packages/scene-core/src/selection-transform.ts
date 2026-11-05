import { mat4 } from 'gl-matrix';
import { isNodeLocked, validateTransform } from './document.js';
import { localForParent, matrixTransform, preciseMatrixTransform, translatedTransform, worldMatrix } from './math.js';
import { applyOperations } from './operations.js';
import { transformSchema, validateSchema } from './schema.js';
import { SceneError, type SceneDocument, type SceneOperation, type Transform, type Vec3 } from './types.js';
import { assertAssemblyTransformEditable, evaluateAssembly, type AssemblyEvaluation } from './assembly.js';

export type SelectionTransformOperation = Extract<SceneOperation, { type: 'translate' | 'setTransform' }>;
export interface SelectionTransformOptions {
  /** v8 rotation gestures preserve authored scale after checking the delta is rigid. */
  rigidDelta?: boolean;
}
export interface SelectionTransformPreviewOptions extends SelectionTransformOptions {
  /** Derived render data for this exact baseline only; never authorizes a commit. */
  assembly?: AssemblyEvaluation;
}

/** Preserve selection order while moving each selected subtree exactly once. */
export function selectedRoots(document: SceneDocument, ids: readonly string[]): string[] {
  const selected = new Set(ids), nodes = document.scene.nodes;
  for (const id of selected) if (!nodes[id]) throw new SceneError('missing_node', `Node ${id} does not exist`);
  return [...selected].filter(id => {
    const visited = new Set([id]); let parent = nodes[id]!.parentId, covered = false;
    while (parent !== null) {
      if (visited.has(parent)) throw new SceneError('hierarchy_cycle', 'Node parent relationship contains a cycle');
      visited.add(parent);
      const ancestor = nodes[parent];
      if (!ancestor) throw new SceneError('missing_node', `Node ${parent} does not exist`);
      if (selected.has(parent)) covered = true;
      parent = ancestor.parentId;
    }
    return !covered;
  });
}

function validated(document: SceneDocument, operations: SelectionTransformOperation[]): SelectionTransformOperation[] {
  // Full compilation and commits use the same atomic validation, including
  // every intermediate snapshot budget; rendering previews do not commit.
  return applyOperations(document, operations).changed ? operations : [];
}

function validateLocalTransform(transform: Transform): void {
  validateSchema(transform, transformSchema); validateTransform(transform);
  // Canvas CBOR numbers also reject unsafe integers; check locally without encoding
  // the full document on each pointer event.
  for (const value of [...transform.position, ...transform.rotation, ...transform.scale]) if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new SceneError('unsupported_transform', 'Transform contains an unsafe integer');
}

function editableRoots(document: SceneDocument, ids: readonly string[]): string[] {
  const roots = selectedRoots(document, ids), children = new Map<string, string[]>();
  if (!roots.length) return roots;
  // Selected roots have disjoint subtrees. Index the hierarchy once instead of
  // scanning every scene node for each selected leaf and each descendant.
  for (const [id, node] of Object.entries(document.scene.nodes)) if (node.parentId !== null) {
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(id); else children.set(node.parentId, [id]);
  }
  for (const root of roots) {
    assertAssemblyTransformEditable(document, root);
    if (isNodeLocked(document, root)) throw new SceneError('node_locked', `Node ${root} or its protected subtree is locked`);
    const pending = [...(children.get(root) ?? [])];
    while (pending.length) {
      const id = pending.pop()!;
      if (document.scene.nodes[id]!.locked) throw new SceneError('node_locked', `Node ${root} or its protected subtree is locked`);
      pending.push(...(children.get(id) ?? []));
    }
  }
  return roots;
}

/**
 * Build world-displacement operations from an already validated UI baseline.
 * Local TRS and locks are checked; applyOperations/session.apply must enforce
 * document validity and all intermediate budgets before persisting the result.
 */
export function previewSelectionTranslation(document: SceneDocument, ids: readonly string[], delta: Vec3, options: SelectionTransformPreviewOptions = {}): SelectionTransformOperation[] {
  if (delta.length !== 3 || !Array.from(delta).every(Number.isFinite)) throw new SceneError('unsupported_transform', 'Translation must contain three finite numbers');
  const roots = editableRoots(document, ids);
  const assembly = roots.length && (document.version === 8 || document.version === 9 || document.version === 10) ? options.assembly ?? evaluateAssembly(document) : undefined;
  return roots.flatMap(id => {
    const transform = translatedTransform(document, id, delta, 'world', assembly); validateLocalTransform(transform);
    if (transform.position.every((value, axis) => value === document.scene.nodes[id]!.transform.position[axis])) return [];
    return [{ type: 'translate' as const, id, delta: [...delta] as Vec3, space: 'world' as const }];
  });
}

/** World displacement preserves each root's exact local rotation and scale. */
export function compileSelectionTranslation(document: SceneDocument, ids: readonly string[], delta: Vec3): SelectionTransformOperation[] {
  return validated(document, previewSelectionTranslation(document, ids, delta));
}

/**
 * Temporary rendering operations from an already validated baseline document.
 * Checks local TRS and locks, but defers global snapshot budgets to the atomic
 * commit. Never persist these operations without applyOperations/session.apply.
 * Matrices are column-major: nextWorld = deltaMatrix * currentWorld.
 */
export function previewSelectionTransform(document: SceneDocument, ids: readonly string[], deltaMatrix: ArrayLike<number>, options: SelectionTransformPreviewOptions = {}): SelectionTransformOperation[] {
  if (deltaMatrix.length !== 16 || Array.from(deltaMatrix).some(value => !Number.isFinite(value))) throw new SceneError('unsupported_transform', 'Transform matrix must contain sixteen finite numbers');
  if (deltaMatrix[3] !== 0 || deltaMatrix[7] !== 0 || deltaMatrix[11] !== 0 || deltaMatrix[15] !== 1) throw new SceneError('unsupported_transform', 'Transform matrix must be affine');
  const linearIndices = [0, 1, 2, 4, 5, 6, 8, 9, 10];
  if (linearIndices.every(index => deltaMatrix[index] === (index === 0 || index === 5 || index === 10 ? 1 : 0))) {
    // Avoid a TRS round-trip for identity and pure translation, including small
    // displacements under rotated, nonuniformly scaled parent hierarchies.
    return previewSelectionTranslation(document, ids, [deltaMatrix[12]!, deltaMatrix[13]!, deltaMatrix[14]!], options);
  }
  const delta = (document.version === 8 || document.version === 9 || document.version === 10) ? new Float64Array(Array.from(deltaMatrix)) as unknown as mat4 : mat4.clone(deltaMatrix as mat4);
  if ([...delta].some(value => !Number.isFinite(value))) throw new SceneError('unsupported_transform', 'Transform exceeds supported matrix precision');
  if (document.version === 8 || document.version === 9 || document.version === 10) {
    preciseMatrixTransform(delta); // Reject singular, mirrored or sheared deltas too.
    if (options.rigidDelta) for (let first = 0; first < 3; first++) for (let second = first; second < 3; second++) {
      let dot = 0;
      for (let row = 0; row < 3; row++) dot += delta[first * 4 + row]! * delta[second * 4 + row]!;
      if (Math.abs(dot - (first === second ? 1 : 0)) > 64 * Number.EPSILON) throw new SceneError('unsupported_transform', 'Rigid selection delta must not contain scale');
    }
  } else matrixTransform(delta);
  const roots = editableRoots(document, ids);
  const assembly = roots.length && (document.version === 8 || document.version === 9 || document.version === 10) ? options.assembly ?? evaluateAssembly(document) : undefined;
  return roots.map(id => {
    const nextWorld = mat4.multiply((document.version === 8 || document.version === 9 || document.version === 10) ? new Float64Array(16) as unknown as mat4 : mat4.create(), delta, worldMatrix(document, id, assembly));
    const transform = localForParent(document, nextWorld, document.scene.nodes[id]!.parentId, options.rigidDelta ? id : undefined, assembly);
    validateLocalTransform(transform);
    return { type: 'setTransform', id, transform };
  });
}

/** Fully validate the compiled world delta before returning an atomic batch. */
export function compileSelectionTransform(document: SceneDocument, ids: readonly string[], deltaMatrix: ArrayLike<number>, options: SelectionTransformOptions = {}): SelectionTransformOperation[] {
  // Public compilation derives its own transforms even if a structurally wider
  // options object came from a renderer that has cached preview data.
  return validated(document, previewSelectionTransform(document, ids, deltaMatrix, options.rigidDelta === undefined ? {} : { rigidDelta: options.rigidDelta }));
}
