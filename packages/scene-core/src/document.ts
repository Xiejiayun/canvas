import { validateArtifactResourceRef } from '@societas/blob-store-contracts';
import { decodeSceneValue, encodeSceneValue, SCENE_SNAPSHOT_FORMAT } from './codec.js';
import { sceneDocumentSchema, sceneSnapshotSchema, validateSchema } from './schema.js';
import { GEOMETRY_SEGMENTS, SCENE_LIMITS, SceneError, type Geometry, type SceneDocument, type SceneBudget, type SceneNode, type Transform } from './types.js';

export function createEmptyDocument(): SceneDocument {
  return { format: 'scene-document', version: 1, scene: { unit: 'meter', upAxis: 'Y', nodes: {}, materials: {}, assets: {}, views: { default: { name: '默认视角', projection: 'perspective', position: [2.2, 1.6, 2.3], target: [0, 0.6, 0], fovDegrees: 45 } }, environment: { background: '#F5F5F4', ambientIntensity: 0.4, exposure: 1 }, retiredNodeIds: [] } };
}
/** Copies domain state without a Host SDK or mutable aliases to resource descriptors. */
export function cloneDocument(doc: SceneDocument): SceneDocument {
  return decodeSceneValue(encodeSceneValue(doc), SCENE_LIMITS.downloadBytes) as SceneDocument;
}
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  const left = encodeSceneValue(a), right = encodeSceneValue(b);
  return left.length === right.length && left.every((v, i) => v === right[i]);
}
export function validateTransform(t: Transform, path = '$'): void {
  const norm = Math.hypot(...t.rotation);
  if (Math.abs(norm - 1) > 1e-5) throw new SceneError('invalid_rotation', 'Rotation quaternion must be normalized', path);
}
export function primitiveTriangleCount(g: Geometry): number {
  if (g.type === 'box') return 12;
  if (g.type === 'plane') return 2;
  if (g.type === 'sphere') return GEOMETRY_SEGMENTS.sphereWidth * (GEOMETRY_SEGMENTS.sphereHeight - 1) * 2;
  return GEOMETRY_SEGMENTS.cylinderRadial * (2 + Number(g.radiusTop > 0) + Number(g.radiusBottom > 0));
}
export function childrenOf(doc: SceneDocument, parentId: string | null): string[] {
  return Object.keys(doc.scene.nodes).filter(id => doc.scene.nodes[id]!.parentId === parentId).sort((a, b) => doc.scene.nodes[a]!.order - doc.scene.nodes[b]!.order || a.localeCompare(b));
}
export function descendantsOf(doc: SceneDocument, id: string, includeSelf = true): string[] {
  const result: string[] = includeSelf ? [id] : [];
  const queue = childrenOf(doc, id);
  while (queue.length) { const next = queue.shift()!; result.push(next); queue.push(...childrenOf(doc, next)); }
  return result;
}
export function isNodeVisible(doc: SceneDocument, id: string): boolean {
  let cursor: string | null = id;
  while (cursor !== null) { const node: SceneNode | undefined = doc.scene.nodes[cursor]; if (!node || !node.visible) return false; cursor = node.parentId; }
  return true;
}
export function isNodeLocked(doc: SceneDocument, id: string): boolean {
  let cursor: string | null = id;
  while (cursor !== null) { const node: SceneNode | undefined = doc.scene.nodes[cursor]; if (!node) throw new SceneError('missing_node', `Node ${cursor} does not exist`); if (node.locked) return true; cursor = node.parentId; }
  return false;
}
export function measureScene(doc: SceneDocument): SceneBudget {
  let triangles = 0, lights = 0, shadowLights = 0;
  for (const [id, node] of Object.entries(doc.scene.nodes)) {
    if (!isNodeVisible(doc, id)) continue;
    if (node.kind === 'primitive') triangles += primitiveTriangleCount(node.geometry);
    if (node.kind === 'light') { lights++; if (node.light.castShadow) shadowLights++; }
    if (node.kind === 'asset-node') {
      const instance = doc.scene.nodes[node.instanceId];
      if (instance?.kind === 'asset-instance') triangles += doc.scene.assets[instance.assetId]!.metadata.nodes.find(n => n.nodeIndex === node.sourceNodeIndex)!.triangleCount;
    }
  }
  const uniqueAssets = new Map(Object.values(doc.scene.assets).map(a => [a.sha256, a]));
  return { nodes: Object.keys(doc.scene.nodes).length, triangles, lights, shadowLights, assetBytes: [...uniqueAssets.values()].reduce((n, a) => n + a.byteLength, 0), textureBytes: [...uniqueAssets.values()].reduce((n, a) => n + a.metadata.textureBytes, 0), snapshotBytes: encodeSceneValue(doc).byteLength };
}
export function validateDocument(value: unknown): SceneDocument {
  validateSchema(value, sceneDocumentSchema);
  const doc = value as SceneDocument, { nodes, materials, assets, retiredNodeIds } = doc.scene;
  const retired = new Set(retiredNodeIds);
  const visited = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new SceneError('hierarchy_cycle', 'Node parent relationship contains a cycle', `$.scene.nodes.${id}`);
    const node = nodes[id]; if (!node) throw new SceneError('missing_parent', `Node ${id} does not exist`);
    visiting.add(id); if (node.parentId !== null) visit(node.parentId); visiting.delete(id); visited.add(id);
  };
  for (const [id, node] of Object.entries(nodes)) {
    if (retired.has(id)) throw new SceneError('retired_identity', `Node ${id} was retired and cannot be reused`);
    visit(id); validateTransform(node.transform, `$.scene.nodes.${id}.transform`);
    if (node.kind === 'primitive') {
      if (!materials[node.materialId]) throw new SceneError('missing_material', `Node ${id} references missing material`);
      if (node.geometry.type === 'cylinder' && node.geometry.radiusTop + node.geometry.radiusBottom <= 0) throw new SceneError('invalid_geometry', 'Cylinder must have a positive radius');
    }
    if (node.kind === 'asset-instance' && !assets[node.assetId]) throw new SceneError('missing_asset', `Node ${id} references missing asset`);
    if (node.kind === 'asset-node') {
      const instance = nodes[node.instanceId];
      if (instance?.kind !== 'asset-instance') throw new SceneError('invalid_asset_mapping', `Node ${id} has no asset instance`);
      const meta = assets[instance.assetId]?.metadata.nodes.find(n => n.nodeIndex === node.sourceNodeIndex);
      if (!meta) throw new SceneError('invalid_asset_mapping', `Node ${id} references missing source node`);
      const parent = node.parentId === null ? undefined : nodes[node.parentId];
      if (meta.parentNodeIndex === null ? node.parentId !== node.instanceId : parent?.kind !== 'asset-node' || parent.instanceId !== node.instanceId || parent.sourceNodeIndex !== meta.parentNodeIndex) throw new SceneError('invalid_asset_hierarchy', 'Imported node hierarchy cannot be rearranged');
    }
    if (node.parentId !== null && nodes[node.parentId]?.kind === 'asset-node' && node.kind !== 'asset-node') throw new SceneError('invalid_asset_hierarchy', 'Ordinary nodes cannot be inserted inside imported geometry');
  }
  for (const [assetId, asset] of Object.entries(assets)) {
    if (asset.blob !== null) {
      validateArtifactResourceRef(asset.blob);
      if (asset.blob.mediaType !== asset.contentType || asset.blob.sizeBytes !== asset.byteLength) throw new SceneError('invalid_asset', 'Resource media type and size must match the Scene asset');
      if (asset.blob.hash !== `sha256:${asset.sha256}`) throw new SceneError('invalid_asset', 'Resource hash must match the raw GLB checksum');
    }
    const seen = new Set<number>();
    for (const meta of asset.metadata.nodes) {
      if (seen.has(meta.nodeIndex)) throw new SceneError('invalid_asset_mapping', 'Duplicate source node index');
      seen.add(meta.nodeIndex); validateTransform(meta.transform);
      if (meta.bounds && meta.bounds.min.some((n, i) => n > meta.bounds!.max[i]!)) throw new SceneError('invalid_asset_bounds', 'Inverted asset bounds');
    }
    if (asset.metadata.nodes.reduce((n, m) => n + m.triangleCount, 0) !== asset.metadata.triangleCount) throw new SceneError('invalid_asset_budget', 'Asset triangle count does not match source nodes');
    for (const meta of asset.metadata.nodes) {
      const ancestors = new Set([meta.nodeIndex]); let parent = meta.parentNodeIndex;
      while (parent !== null) {
        if (ancestors.has(parent)) throw new SceneError('hierarchy_cycle', 'Asset source hierarchy contains a cycle');
        ancestors.add(parent); const p = asset.metadata.nodes.find(m => m.nodeIndex === parent);
        if (!p) throw new SceneError('invalid_asset_mapping', 'Asset metadata references missing parent'); parent = p.parentNodeIndex;
      }
    }
    for (const [instanceId, instance] of Object.entries(nodes)) if (instance.kind === 'asset-instance' && instance.assetId === assetId) {
      const mapped = Object.values(nodes).filter(n => n.kind === 'asset-node' && n.instanceId === instanceId).map(n => (n as SceneNode & { sourceNodeIndex: number }).sourceNodeIndex);
      if (new Set(mapped).size !== seen.size || mapped.length !== seen.size || mapped.some(i => !seen.has(i))) throw new SceneError('invalid_asset_mapping', 'Every imported source node must have exactly one stable document node');
    }
  }
  for (const view of Object.values(doc.scene.views)) if (view.position.every((n, i) => n === view.target[i])) throw new SceneError('invalid_camera', 'Camera position and target must differ');
  const budget = measureScene(doc);
  for (const key of ['nodes', 'triangles', 'assetBytes', 'textureBytes', 'lights', 'shadowLights', 'snapshotBytes'] as const) if (budget[key] > SCENE_LIMITS[key]) throw new SceneError('budget_exceeded', `${key}: ${budget[key]} exceeds ${SCENE_LIMITS[key]}`);
  return doc;
}
export function snapshotToValue(doc: SceneDocument): SceneDocument {
  validateDocument(doc);
  for (const asset of Object.values(doc.scene.assets)) if (asset.blob === null) throw new SceneError('pending_asset', 'Upload every pending asset before saving a snapshot');
  return doc;
}
export function snapshotFromValue(value: unknown): SceneDocument { validateSchema(value, sceneSnapshotSchema); return validateDocument(value); }
/** Canvas snapshots have an explicit envelope and are not UniDocs SValue binaries. */
export function encodeSnapshot(doc: SceneDocument): Uint8Array {
  return encodeSceneValue({ format: SCENE_SNAPSHOT_FORMAT, version: 1, document: snapshotToValue(doc) });
}
export function decodeSnapshot(bytes: Uint8Array): SceneDocument {
  // The domain limit counts the document; the fixed wire envelope has its own small allowance.
  const value = decodeSceneValue(bytes, SCENE_LIMITS.snapshotBytes + 128);
  validateSchema(value, { type: 'object', properties: { format: { const: SCENE_SNAPSHOT_FORMAT }, version: { const: 1 }, document: {} }, required: ['format', 'version', 'document'], additionalProperties: false });
  return snapshotFromValue((value as { document: unknown }).document);
}
export const initialSceneSnapshot = (): SceneDocument => snapshotToValue(createEmptyDocument());
