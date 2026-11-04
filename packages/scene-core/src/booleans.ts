import { booleanPolygonsFromMesh, chargeBoolean, computeBoolean, createBooleanBudget, withBooleanBudget, type BooleanBudget, type BooleanPolygons } from './boolean-kernel.js';
import type { SceneGeometryEvaluation } from './sketches.js';
import { SCENE_BOOLEAN_LIMITS, SCENE_SKETCH_LIMITS, SceneError, type BooleanDocument, type BooleanNode, type BoxGeometry, type SceneDocument, type SceneNode, type Transform, type Vec3 } from './types.js';

export function isBooleanOperand(node: SceneNode): boolean {
  return node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean' || (node.kind === 'primitive' && node.geometry.type === 'box');
}

/** Includes every transitive consumer, even when hidden or geometrically unchanged. */
export function booleanDependents(document: SceneDocument, ids: readonly string[]): string[] {
  if (document.version !== 6 && document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return [];
  const affected = new Set(ids), consumers = new Set<string>();
  const entries = Object.entries(document.scene.nodes).filter((entry): entry is [string, BooleanNode] => entry[1].kind === 'boolean');
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, node] of entries) if (!consumers.has(id) && node.operands.some(input => affected.has(input))) {
      consumers.add(id); affected.add(id); changed = true;
    }
  }
  return [...consumers].sort();
}

export function boxPolygons(geometry: BoxGeometry): BooleanPolygons {
  chargeBoolean('work', 24); chargeBoolean('fragments', 6); chargeBoolean('vertices', 24); chargeBoolean('slots', 6 + 24 * 4);
  const half = [geometry.width * 500, geometry.height * 500, geometry.depth * 500];
  const faces = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return faces.map(face => face.map(index => [index & 1 ? half[0]! : -half[0]!, index & 2 ? half[1]! : -half[1]!, index & 4 ? half[2]! : -half[2]!]));
}

/** Double precision, matching the renderer's TRS convention without a Float32 matrix. */
export function transformPolygons(polygons: BooleanPolygons, transform: Transform): BooleanPolygons {
  const { position, rotation: [x, y, z, w], scale } = transform;
  if (Math.abs(Math.hypot(x, y, z, w) - 1) > 1e-5) throw new SceneError('invalid_rotation', 'Boolean input rotation must be normalized');
  chargeBoolean('work', polygons.length); chargeBoolean('fragments', polygons.length); chargeBoolean('slots', polygons.length + 12);
  const xx = 2 * x * x, yy = 2 * y * y, zz = 2 * z * z, xy = 2 * x * y, xz = 2 * x * z, yz = 2 * y * z, wx = 2 * w * x, wy = 2 * w * y, wz = 2 * w * z;
  return polygons.map(polygon => {
    chargeBoolean('work', polygon.length); chargeBoolean('vertices', polygon.length); chargeBoolean('slots', polygon.length * 4);
    return polygon.map(([a, b, c]): Vec3 => {
      a *= scale[0]; b *= scale[1]; c *= scale[2];
      return [(1 - yy - zz) * a + (xy - wz) * b + (xz + wy) * c + position[0] * 1000,
        (xy + wz) * a + (1 - xx - zz) * b + (yz - wx) * c + position[1] * 1000,
        (xz - wy) * a + (yz + wx) * b + (1 - xx - yy) * c + position[2] * 1000];
    });
  });
}

/** Adds v6 results to one fresh base evaluation. No persistent or identity-only cache. */
export function evaluateBooleans(document: BooleanDocument, evaluation: SceneGeometryEvaluation, sharedBudget?: BooleanBudget): void {
  const entries = Object.entries(document.scene.nodes).filter((entry): entry is [string, BooleanNode] => entry[1].kind === 'boolean').sort(([a], [b]) => a.localeCompare(b));
  if (entries.length > SCENE_BOOLEAN_LIMITS.features) throw new SceneError('budget_exceeded', `Boolean feature count exceeds ${SCENE_BOOLEAN_LIMITS.features}`);
  if (!entries.length) return;
  withBooleanBudget(sharedBudget ?? createBooleanBudget(), () => {
    const { nodes } = document.scene, order: string[] = [], ranks = new Map<string, number>(), visiting = new Set<string>();
    chargeBoolean('work', Object.keys(nodes).length); chargeBoolean('slots', Object.keys(nodes).length * 6);
    const visit = (id: string): number => {
      chargeBoolean('work', 1);
      const cached = ranks.get(id); if (cached !== undefined) return cached;
      if (visiting.has(id)) throw new SceneError('boolean_cycle', 'Boolean input references contain a cycle', `$.scene.nodes.${id}`);
      const node = nodes[id];
      if (!node) throw new SceneError('missing_boolean_input', `Boolean input ${id} does not exist`);
      if (!isBooleanOperand(node)) throw new SceneError('unsupported_boolean_input', `Node ${id} is not a supported Boolean solid`);
      if (node.kind !== 'boolean') { ranks.set(id, 0); return 0; }
      visiting.add(id);
      let rank = 0;
      for (const input of node.operands) {
        const source = nodes[input];
        if (source && source.parentId !== node.parentId) throw new SceneError('boolean_parent_mismatch', 'Boolean inputs and result must share a parent; group the complete input/result set together');
        rank = Math.max(rank, visit(input) + 1);
      }
      if (rank > SCENE_BOOLEAN_LIMITS.dependencyDepth) throw new SceneError('budget_exceeded', `Boolean dependency depth exceeds ${SCENE_BOOLEAN_LIMITS.dependencyDepth}`);
      visiting.delete(id); ranks.set(id, rank); order.push(id); return rank;
    };
    for (const [id] of entries) visit(id);
    const native = new Map<string, BooleanPolygons>(), transformed = new Map<string, BooleanPolygons>();
    // Copies of a result can share sources and an identical recipe. This cache
    // lives only for this evaluation; every later edit starts with fresh inputs.
    const recipes = new Map<string, ReturnType<typeof computeBoolean>>();
    let triangles = Object.values(evaluation.geometries).reduce((sum, geometry) => sum + (geometry.type === 'mesh' ? geometry.indices.length / 3 : 0), 0);
    const inputPolygons = (id: string): BooleanPolygons => {
      const cached = transformed.get(id); if (cached) return cached;
      const node = nodes[id]!;
      let local = native.get(id);
      if (!local) {
        const geometry = node.kind === 'primitive' ? node.geometry : evaluation.geometries[id];
        if (!geometry || (geometry.type !== 'box' && geometry.type !== 'mesh')) throw new SceneError('unsupported_boolean_input', `Node ${id} has no supported evaluated solid`);
        local = geometry.type === 'box' ? boxPolygons(geometry) : booleanPolygonsFromMesh(geometry.positions, geometry.indices);
        native.set(id, local);
      }
      const result = transformPolygons(local, node.transform); transformed.set(id, result); return result;
    };
    for (const id of order) {
      const node = nodes[id] as BooleanNode;
      chargeBoolean('work', 1); chargeBoolean('slots', 8);
      const recipe = `${node.operation}:${node.operands[0]}:${node.operands[1]}`;
      let result = recipes.get(recipe);
      if (!result) { result = computeBoolean(node.operation, inputPolygons(node.operands[0]), inputPolygons(node.operands[1])); recipes.set(recipe, result); }
      triangles += result.mesh.indices.length / 3;
      if (triangles > SCENE_SKETCH_LIMITS.meshTriangles) throw new SceneError('budget_exceeded', `Generated mesh triangle count exceeds ${SCENE_SKETCH_LIMITS.meshTriangles}`);
      native.set(id, result.polygons);
      evaluation.geometries[id] = { type: 'mesh', measurement: 'mesh', ...result.mesh };
      evaluation.volumes[id] = result.mesh.volume;
    }
  });
}
