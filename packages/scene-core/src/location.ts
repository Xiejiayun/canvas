import { vec3 } from 'gl-matrix';
import { SCENE_NODE_LOCATION, type SceneDocument, type SceneLocationPayload, type Vec3 } from './types.js';
import { sceneLocationSchema, validateSchema, type Schema } from './schema.js';
import { descendantsOf, isNodeVisible } from './document.js';
import { worldMatrix } from './math.js';

export const SCENE_NODE_LOCATION_TYPE = SCENE_NODE_LOCATION;
export function readSceneLocation(value: unknown): SceneLocationPayload {
  validateSchema(value, sceneLocationSchema as Schema); return (value as { payload: SceneLocationPayload }).payload;
}
export function resolveSceneLocation(doc: SceneDocument, payload: SceneLocationPayload): { status: 'resolved' | 'hidden' | 'unresolvable'; label: string; order: string; nodeId: string } {
  const node = doc.scene.nodes[payload.nodeId];
  return { status: !node ? 'unresolvable' : isNodeVisible(doc, payload.nodeId) ? 'resolved' : 'hidden', label: node?.name ?? '已删除对象', order: node ? `${String(node.order).padStart(8, '0')}:${payload.nodeId}` : payload.nodeId, nodeId: payload.nodeId };
}
/** Bounds use actual primitive parameters or byte-verified GLB local mesh bounds. */
export function nodeBounds(doc: SceneDocument, id: string): { min: Vec3; max: Vec3 } | null {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]; let found = false;
  for (const childId of descendantsOf(doc, id)) {
    const node = doc.scene.nodes[childId]; if (!node) continue;
    let local: { min: Vec3; max: Vec3 } | undefined;
    if (node.kind === 'primitive') {
      const g = node.geometry;
      const half: Vec3 = g.type === 'box' ? [g.width / 2, g.height / 2, g.depth / 2] : g.type === 'sphere' ? [g.radius, g.radius, g.radius] : g.type === 'cylinder' ? [Math.max(g.radiusTop, g.radiusBottom), g.height / 2, Math.max(g.radiusTop, g.radiusBottom)] : [g.width / 2, g.height / 2, 0];
      local = { min: half.map(v => -v) as Vec3, max: half };
    } else if (node.kind === 'asset-node') {
      const instance = doc.scene.nodes[node.instanceId]; if (instance?.kind === 'asset-instance') local = doc.scene.assets[instance.assetId]?.metadata.nodes.find(n => n.nodeIndex === node.sourceNodeIndex)?.bounds;
    }
    if (!local) continue; const world = worldMatrix(doc, childId); found = true;
    for (let i = 0; i < 8; i++) {
      const v = vec3.transformMat4(vec3.create(), [i & 1 ? local.max[0] : local.min[0], i & 2 ? local.max[1] : local.min[1], i & 4 ? local.max[2] : local.min[2]], world);
      for (let axis = 0; axis < 3; axis++) { min[axis] = Math.min(min[axis]!, v[axis]!); max[axis] = Math.max(max[axis]!, v[axis]!); }
    }
  }
  return found ? { min, max } : null;
}
export const getNodeBounds = nodeBounds;
export const getWorldMatrix = worldMatrix;
