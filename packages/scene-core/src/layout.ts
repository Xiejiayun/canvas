import { descendantsOf, isNodeVisible, measureScene, primitiveTriangleCount, validateDocument } from './document.js';
import { componentTriangleCount } from './components.js';
import { nodeBounds } from './location.js';
import { applyOperations, assertEditable } from './operations.js';
import { evaluateSceneGeometry, type SceneGeometryEvaluation } from './sketches.js';
import { selectedRoots } from './selection-transform.js';
import { SCENE_LIMITS, SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, SCENE_REVOLVE_LIMITS, SCENE_BOOLEAN_LIMITS, SCENE_COMPONENT_LIMITS, SceneError, type SceneDocument, type SceneOperation, type Vec3 } from './types.js';

export type Axis = 0 | 1 | 2;
export type AlignmentAnchor = 'min' | 'center' | 'max';
export interface ArrayOptions { axes: [Axis, Axis]; counts: [number, number]; spacing: [number, number] }

function invalid(message: string): never { throw new SceneError('invalid_layout', message); }
function axis(value: Axis): void { if (value !== 0 && value !== 1 && value !== 2) invalid('Layout axis must be X, Y or Z'); }
function selection(document: SceneDocument, ids: readonly string[]): string[] {
  const roots = selectedRoots(document, ids);
  roots.forEach(id => assertEditable(document, id));
  return roots;
}
function bounds(document: SceneDocument, id: string, evaluation?: SceneGeometryEvaluation): NonNullable<ReturnType<typeof nodeBounds>> {
  const value = nodeBounds(document, id, evaluation);
  if (!value || [...value.min, ...value.max].some(number => !Number.isFinite(number))) throw new SceneError('missing_bounds', `Node ${id} has no finite geometry bounds`);
  return value;
}
function translate(id: string, dimension: Axis, distance: number): SceneOperation[] {
  if (distance === 0) return [];
  const delta: Vec3 = [0, 0, 0]; delta[dimension] = distance;
  return [{ type: 'translate', id, delta, space: 'world' }];
}
function validated(document: SceneDocument, operations: SceneOperation[]): SceneOperation[] {
  // The actual atomic operation path enforces intermediate and final budgets.
  // Generated duplicate identities remain internal; every commit allocates its own.
  return applyOperations(document, operations).changed ? operations : [];
}

/**
 * Prepare alignment from a validated UI baseline without a trial application.
 * The first root stays fixed. Persist only through applyOperations/session.apply.
 */
export function previewAlignment(document: SceneDocument, ids: readonly string[], dimension: Axis, anchor: AlignmentAnchor): SceneOperation[] {
  axis(dimension);
  if (!['min', 'center', 'max'].includes(anchor)) invalid('Alignment anchor must be min, center or max');
  const roots = selection(document, ids), evaluation = document.version === 1 ? undefined : evaluateSceneGeometry(document), entries = roots.map(id => ({ id, bounds: bounds(document, id, evaluation) }));
  const coordinate = (value: ReturnType<typeof bounds>): number => anchor === 'center' ? value.min[dimension] / 2 + value.max[dimension] / 2 : value[anchor][dimension];
  const reference = entries[0];
  return !reference ? [] : entries.slice(1).flatMap(entry => translate(entry.id, dimension, coordinate(reference.bounds) - coordinate(entry.bounds)));
}

/** Fully validate the baseline and proposed alignment before returning operations. */
export function compileAlignment(document: SceneDocument, ids: readonly string[], dimension: Axis, anchor: AlignmentAnchor): SceneOperation[] {
  validateDocument(document);
  return validated(document, previewAlignment(document, ids, dimension, anchor));
}

/**
 * Prepare clear-gap distribution from a validated UI baseline; keep the first
 * world AABB fixed. Persist only through applyOperations/session.apply.
 */
export function previewDistribution(document: SceneDocument, ids: readonly string[], dimension: Axis, gap: number): SceneOperation[] {
  axis(dimension);
  if (!Number.isFinite(gap) || gap < 0) invalid('Distribution gap must be a finite nonnegative distance');
  const roots = selection(document, ids), evaluation = document.version === 1 ? undefined : evaluateSceneGeometry(document);
  const entries = roots.map((id, order) => ({ id, order, bounds: bounds(document, id, evaluation) }))
    .sort((left, right) => left.bounds.min[dimension] - right.bounds.min[dimension] || left.order - right.order);
  const operations: SceneOperation[] = [];
  let end = entries[0]?.bounds.max[dimension];
  for (const entry of entries.slice(1)) {
    const distance = end! + gap - entry.bounds.min[dimension];
    operations.push(...translate(entry.id, dimension, distance));
    end = entry.bounds.max[dimension] + distance;
  }
  return operations;
}

/** Fully validate the baseline and proposed distribution before returning operations. */
export function compileDistribution(document: SceneDocument, ids: readonly string[], dimension: Axis, gap: number): SceneOperation[] {
  validateDocument(document);
  return validated(document, previewDistribution(document, ids, dimension, gap));
}

function arrayBudget(document: SceneDocument, roots: string[], copies: number): void {
  const exceed = (name: 'nodes' | 'triangles' | 'lights' | 'shadowLights' | 'operations', value: number): void => {
    if (!Number.isSafeInteger(value) || value > SCENE_LIMITS[name]) throw new SceneError('budget_exceeded', `${name}: ${value} exceeds ${SCENE_LIMITS[name]}`);
  };
  exceed('operations', copies);
  const budget = measureScene(document), selected = roots.flatMap(id => descendantsOf(document, id));
  exceed('nodes', budget.nodes + selected.length * copies);
  if (document.version !== 1) {
    const boxes = Object.values(document.scene.nodes).filter(node => node.kind === 'parametric-box').length + selected.filter(id => document.scene.nodes[id]!.kind === 'parametric-box').length * copies;
    if (boxes > SCENE_PARAMETER_LIMITS.boxes) throw new SceneError('budget_exceeded', `boxes: ${boxes} exceeds ${SCENE_PARAMETER_LIMITS.boxes}`);
  }
  const evaluation = document.version !== 1 && document.version !== 2 ? evaluateSceneGeometry(document) : undefined;
  if (document.version !== 1 && document.version !== 2) {
    const extrusions = Object.values(document.scene.nodes).filter(node => node.kind === 'extrusion').length + selected.filter(id => document.scene.nodes[id]!.kind === 'extrusion').length * copies;
    if (extrusions > SCENE_SKETCH_LIMITS.extrusions) throw new SceneError('budget_exceeded', `extrusions: ${extrusions} exceeds ${SCENE_SKETCH_LIMITS.extrusions}`);
    const revolves = Object.values(document.scene.nodes).filter(node => node.kind === 'revolve').length + selected.filter(id => document.scene.nodes[id]!.kind === 'revolve').length * copies;
    if (revolves > SCENE_REVOLVE_LIMITS.revolves) throw new SceneError('budget_exceeded', `revolves: ${revolves} exceeds ${SCENE_REVOLVE_LIMITS.revolves}`);
    const meshTriangles = (id: string): number => { const geometry = evaluation!.geometries[id]; return geometry?.type === 'mesh' ? geometry.indices.length / 3 : 0; };
    const count = Object.keys(document.scene.nodes).reduce((sum, id) => sum + meshTriangles(id), 0) + selected.reduce((sum, id) => sum + meshTriangles(id), 0) * copies;
    if (count > SCENE_SKETCH_LIMITS.meshTriangles) throw new SceneError('budget_exceeded', `meshTriangles: ${count} exceeds ${SCENE_SKETCH_LIMITS.meshTriangles}`);
  }
  if (document.version === 6 || document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) {
    const booleans = Object.values(document.scene.nodes).filter(node => node.kind === 'boolean').length + selected.filter(id => document.scene.nodes[id]!.kind === 'boolean').length * copies;
    if (booleans > SCENE_BOOLEAN_LIMITS.features) throw new SceneError('budget_exceeded', `Boolean feature count exceeds ${SCENE_BOOLEAN_LIMITS.features}`);
  }
  if (document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) {
    const counts = (ids: string[]): [number, number, number] => ids.reduce<[number, number, number]>((sum, id) => {
      const node = document.scene.nodes[id]!;
      if (node.kind === 'component-instance') { sum[0]++; sum[1] += document.scene.components[node.definitionId]!.nodeIds.length; sum[2] += componentTriangleCount(document, id, evaluation); }
      return sum;
    }, [0, 0, 0]);
    const current = counts(Object.keys(document.scene.nodes)), added = counts(selected);
    if (current[0] + added[0] * copies > SCENE_COMPONENT_LIMITS.instances || current[1] + added[1] * copies > SCENE_COMPONENT_LIMITS.expandedParts || current[2] + added[2] * copies > SCENE_LIMITS.triangles) throw new SceneError('budget_exceeded', 'Component array expansion exceeds limits');
  }
  let triangles = 0, lights = 0, shadowLights = 0;
  for (const id of selected) {
    if (!isNodeVisible(document, id)) continue;
    const node = document.scene.nodes[id]!;
    if (node.kind === 'primitive') triangles += primitiveTriangleCount(node.geometry);
    if (node.kind === 'parametric-box') triangles += 12;
    if (node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') { const geometry = evaluation!.geometries[id]!; if (geometry.type === 'mesh') triangles += geometry.indices.length / 3; }
    if (node.kind === 'component-instance') triangles += componentTriangleCount(document, id, evaluation);
    if (node.kind === 'light') { lights++; if (node.light.castShadow) shadowLights++; }
    if (node.kind === 'asset-node') {
      const instance = document.scene.nodes[node.instanceId]!;
      if (instance.kind === 'asset-instance') triangles += document.scene.assets[instance.assetId]!.metadata.nodes.find(metadata => metadata.nodeIndex === node.sourceNodeIndex)!.triangleCount;
    }
  }
  exceed('triangles', budget.triangles + triangles * copies);
  exceed('lights', budget.lights + lights * copies);
  exceed('shadowLights', budget.shadowLights + shadowLights * copies);
}

/**
 * Prepare an array from a validated UI baseline. Counts include the source cell;
 * spacing is world-axis metres. Allocation estimates are checked here, but the
 * authoritative snapshot/transform checks still require applyOperations/session.apply.
 */
export function previewArray(document: SceneDocument, ids: readonly string[], options: ArrayOptions): SceneOperation[] {
  if (!options || !Array.isArray(options.axes) || options.axes.length !== 2 || !Array.isArray(options.counts) || options.counts.length !== 2 || !Array.isArray(options.spacing) || options.spacing.length !== 2) invalid('Array requires two axes, counts and spacing values');
  Array.from(options.axes).forEach(axis);
  if (options.axes[0] === options.axes[1]) invalid('Array axes must be different');
  if (!Array.from(options.counts).every(count => Number.isSafeInteger(count) && count >= 1)) invalid('Array counts must be positive safe integers including the source cell');
  if (!Array.from(options.spacing).every((spacing, index) => Number.isFinite(spacing) && spacing >= 0 && (options.counts[index] === 1 || spacing > 0))) invalid('Array spacing must be finite and positive on every repeated axis');
  const roots = selection(document, ids);
  for (const id of roots) if (document.scene.nodes[id]!.kind === 'asset-node') throw new SceneError('unsupported_asset_edit', 'Imported internal nodes cannot be duplicated separately');
  const copies = options.counts[0] * options.counts[1] - 1;
  if (!roots.length) return [];
  // Reject impractical grids before allocating either operation arrays or IDs.
  arrayBudget(document, roots, copies);
  const operations: SceneOperation[] = [];
  for (let second = 0; second < options.counts[1]; second++) for (let first = 0; first < options.counts[0]; first++) {
    if (first === 0 && second === 0) continue;
    const worldOffset: Vec3 = [0, 0, 0];
    worldOffset[options.axes[0]] = first * options.spacing[0]; worldOffset[options.axes[1]] = second * options.spacing[1];
    operations.push({ type: 'duplicate', ids: [...roots], worldOffset });
  }
  return operations;
}

/** Fully validate the baseline and trial array before returning operations. */
export function compileArray(document: SceneDocument, ids: readonly string[], options: ArrayOptions): SceneOperation[] {
  validateDocument(document);
  return validated(document, previewArray(document, ids, options));
}
