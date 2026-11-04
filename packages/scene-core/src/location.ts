import { mat4, vec3 } from 'gl-matrix';
import { SCENE_NODE_LOCATION, type SceneDocument, type SceneLocationPayload, type Vec3 } from './types.js';
import { sceneLocationSchema, validateSchema, type Schema } from './schema.js';
import { descendantsOf, isNodeVisible } from './document.js';
import { transformMatrix, worldMatrix } from './math.js';
import { resolveNodeGeometry } from './parameters.js';
import { resolveComponentParts } from './components.js';
import type { Geometry, GeneratedGeometry } from './types.js';
import { evaluateSceneGeometry, type SceneGeometryEvaluation } from './sketches.js';

export const SCENE_NODE_LOCATION_TYPE = SCENE_NODE_LOCATION;
export function readSceneLocation(value: unknown): SceneLocationPayload {
  validateSchema(value, sceneLocationSchema as Schema); return (value as { payload: SceneLocationPayload }).payload;
}
export function resolveSceneLocation(doc: SceneDocument, payload: SceneLocationPayload): { status: 'resolved' | 'hidden' | 'unresolvable'; label: string; order: string; nodeId: string } {
  const node = doc.scene.nodes[payload.nodeId];
  return { status: !node ? 'unresolvable' : isNodeVisible(doc, payload.nodeId) ? 'resolved' : 'hidden', label: node?.name ?? '已删除对象', order: node ? `${String(node.order).padStart(8, '0')}:${payload.nodeId}` : payload.nodeId, nodeId: payload.nodeId };
}
function geometryBounds(g: Geometry | GeneratedGeometry): { min: Vec3; max: Vec3 } {
  if (g.type === 'mesh') return g.bounds;
  const half: Vec3 = g.type === 'box' ? [g.width / 2, g.height / 2, g.depth / 2] : g.type === 'sphere' ? [g.radius, g.radius, g.radius] : g.type === 'cylinder' ? [Math.max(g.radiusTop, g.radiusBottom), g.height / 2, Math.max(g.radiusTop, g.radiusBottom)] : [g.width / 2, g.height / 2, 0];
  return { min: half.map(value => -value) as Vec3, max: half };
}
/** Bounds use actual primitive parameters or byte-verified GLB local mesh bounds. */
export function nodeBounds(doc: SceneDocument, id: string, evaluation?: SceneGeometryEvaluation): { min: Vec3; max: Vec3 } | null {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]; let found = false;
  evaluation ??= doc.version !== 1 ? evaluateSceneGeometry(doc) : undefined;
  for (const childId of descendantsOf(doc, id)) {
    const node = doc.scene.nodes[childId]; if (!node) continue;
    let local: { min: Vec3; max: Vec3 } | undefined;
    if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
      const g = resolveNodeGeometry(doc, childId, evaluation)!;
      local = geometryBounds(g);
    } else if (node.kind === 'asset-node') {
      const instance = doc.scene.nodes[node.instanceId]; if (instance?.kind === 'asset-instance') local = doc.scene.assets[instance.assetId]?.metadata.nodes.find(n => n.nodeIndex === node.sourceNodeIndex)?.bounds;
    }
    const instanceWorld = worldMatrix(doc, childId, evaluation?.assembly);
    const parts = node.kind === 'component-instance' ? resolveComponentParts(doc, childId, evaluation).map(part => {
      const localMatrix = (doc.version === 8 || doc.version === 9 || doc.version === 10) ? mat4.fromRotationTranslationScale(new Float64Array(16) as unknown as mat4, part.transform.rotation, part.transform.position, part.transform.scale) : transformMatrix(part.transform);
      return { local: geometryBounds(part.geometry), world: mat4.multiply((doc.version === 8 || doc.version === 9 || doc.version === 10) ? new Float64Array(16) as unknown as mat4 : mat4.create(), instanceWorld, localMatrix) };
    }) : local ? [{ local, world: instanceWorld }] : [];
    // Transform each source box independently; rotating a combined definition
    // AABB would introduce empty corners between separated or L-shaped parts.
    for (const { local: partBounds, world } of parts) {
      found = true;
      for (let i = 0; i < 8; i++) {
        const v = vec3.transformMat4((doc.version === 8 || doc.version === 9 || doc.version === 10) ? new Float64Array(3) as unknown as vec3 : vec3.create(), [i & 1 ? partBounds.max[0] : partBounds.min[0], i & 2 ? partBounds.max[1] : partBounds.min[1], i & 4 ? partBounds.max[2] : partBounds.min[2]], world);
        for (let axis = 0; axis < 3; axis++) { min[axis] = Math.min(min[axis]!, v[axis]!); max[axis] = Math.max(max[axis]!, v[axis]!); }
      }
    }
  }
  return found ? { min, max } : null;
}
export const getNodeBounds = nodeBounds;
export const getWorldMatrix = worldMatrix;
