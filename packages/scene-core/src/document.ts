import { validateArtifactResourceRef } from '@societas/blob-store-contracts';
import { clonePlainSceneValue, decodeSceneValue, encodedSceneByteLength, encodeSceneValue, SCENE_SNAPSHOT_FORMAT } from './codec.js';
import { sceneDocumentSchema, sceneSnapshotSchema, prototypeSnapshotSchema, sketchSnapshotSchema, revolveSnapshotSchema, constraintSnapshotSchema, booleanSnapshotSchema, componentSnapshotSchema, assemblySnapshotSchema, mechanismSnapshotSchema, spaceSnapshotSchema, validateSchema, type Schema } from './schema.js';
import { componentTriangleCount } from './components.js';
import { evaluateSceneGeometry, type SceneGeometryEvaluation } from './sketches.js';
import type { BooleanBudget } from './boolean-kernel.js';
import { GEOMETRY_SEGMENTS, SCENE_LIMITS, SceneBudgetError, SceneError, type Geometry, type SceneDocument, type PrototypeDocument, type SketchDocument, type RevolveDocument, type ConstraintDocument, type BooleanDocument, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type LegacySceneDocument, type SceneBudget, type SceneNode, type Transform } from './types.js';

export function createEmptyDocument(): SceneDocument {
  return { format: 'scene-document', version: 1, scene: { unit: 'meter', upAxis: 'Y', nodes: {}, materials: {}, assets: {}, views: { default: { name: '默认视角', projection: 'perspective', position: [2.2, 1.6, 2.3], target: [0, 0.6, 0], fovDegrees: 45 } }, environment: { background: '#F5F5F4', ambientIntensity: 0.4, exposure: 1 }, retiredNodeIds: [] } };
}
export function createEmptyPrototypeDocument(): PrototypeDocument {
  return { format: 'scene-document', version: 2, algorithmVersion: 1, scene: { ...(createEmptyDocument() as LegacySceneDocument).scene, parameters: {}, retiredParameterIds: [] } };
}
export function createEmptySketchDocument(): SketchDocument {
  return { format: 'scene-document', version: 3, algorithmVersion: 1, scene: { ...createEmptyPrototypeDocument().scene, sketches: {}, retiredSketchIds: [] } };
}
export function createEmptyRevolveDocument(): RevolveDocument {
  return { ...createEmptySketchDocument(), version: 4 };
}
export function createEmptyConstraintDocument(): ConstraintDocument {
  const source = createEmptyRevolveDocument();
  return { ...source, version: 5, scene: { ...source.scene, sketchConstraints: {} } };
}
export function createEmptyBooleanDocument(): BooleanDocument {
  return { ...createEmptyConstraintDocument(), version: 6 };
}
export function createEmptyComponentDocument(): ComponentDocument {
  const base = createEmptyBooleanDocument();
  return { ...base, version: 7, scene: { ...base.scene, components: {}, retiredComponentIds: [] } };
}
export function createEmptyAssemblyDocument(): AssemblyDocument {
  const base = createEmptyComponentDocument();
  return { ...base, version: 8, scene: { ...base.scene, componentFrames: {}, retiredFrameIds: [], fixedInstances: [], joints: {}, retiredJointIds: [] } };
}
export function createEmptyMechanismDocument(): MechanismDocument { return { ...createEmptyAssemblyDocument(), version: 9 }; }
export function createEmptySpaceDocument(): SpaceDocument {
  const base = createEmptyMechanismDocument();
  return { ...base, version: 10, scene: { ...base.scene, clearanceZones: [] } };
}
/** Explicit copy migration retains source identities, perspective views and Canvas resource references. */
export function migrateToSpace(document: SceneDocument): SpaceDocument {
  if (document.version === 10) throw new SceneError('unsupported_format', 'Document already uses the space format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const base = source.version === 9 ? source : migrateToMechanism(source);
  const result: SpaceDocument = { ...base, version: 10, scene: { ...base.scene, clearanceZones: [] } };
  validateDocument(result); return result;
}
/** Copy migration; existing prismatic relations and genuine Canvas resource references are unchanged. */
export function migrateToMechanism(document: SceneDocument): MechanismDocument {
  if (document.version === 9 || document.version === 10) throw new SceneError('unsupported_format', 'Document already uses the mechanism format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const result: MechanismDocument = { ...(source.version === 8 ? source : migrateToAssembly(source)), version: 9 };
  validateDocument(result); return result;
}
/** Copy migration preserves all prior source and Canvas resource references. */
export function migrateToAssembly(document: SceneDocument): AssemblyDocument {
  if (document.version >= 8) throw new SceneError('unsupported_format', 'Document already uses the assembly format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 8 || source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const base = source.version === 7 ? source : migrateToComponent(source);
  const result: AssemblyDocument = { ...base, version: 8, scene: { ...base.scene, componentFrames: {}, retiredFrameIds: [], fixedInstances: [], joints: {}, retiredJointIds: [] } };
  validateDocument(result); return result;
}
export function migrateToComponent(document: SceneDocument): ComponentDocument {
  if (document.version >= 7) throw new SceneError('unsupported_format', 'Document already uses the component format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 7 || source.version === 8 || source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const base = source.version === 6 ? source : migrateToBoolean(source);
  const result: ComponentDocument = { ...base, version: 7, scene: { ...base.scene, components: {}, retiredComponentIds: [] } };
  validateDocument(result); return result;
}
/** Copy migration; all earlier source features and genuine Canvas resource references survive. */
export function migrateToBoolean(document: SceneDocument): BooleanDocument {
  if (document.version >= 6) throw new SceneError('unsupported_format', 'Document already uses the boolean format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 6 || source.version === 7 || source.version === 8 || source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const result: BooleanDocument = { ...(source.version === 5 ? source : migrateToConstraint(source)), version: 6 };
  validateDocument(result); return result;
}
/** Copy only; constraints are opt-in, so existing v1-v4 sources keep their evaluator. */
export function migrateToConstraint(document: SceneDocument): ConstraintDocument {
  if (document.version >= 5) throw new SceneError('unsupported_format', 'Only earlier sources can be copied into the constraint format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 5 || source.version === 6 || source.version === 7 || source.version === 8 || source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const base = source.version === 4 ? source : migrateToRevolve(source);
  const result: ConstraintDocument = { ...base, version: 5, scene: { ...base.scene, sketchConstraints: {} } };
  validateDocument(result); return result;
}
/** Copy migration; existing source, stable identities and Canvas resource references are retained. */
export function migrateToRevolve(document: SceneDocument): RevolveDocument {
  if (document.version >= 4) throw new SceneError('unsupported_format', 'Only earlier sources can be copied into the revolve format');
  const source = cloneDocument(validateDocument(document));
  if (source.version === 4 || source.version === 5 || source.version === 6 || source.version === 7 || source.version === 8 || source.version === 9 || source.version === 10) throw new SceneError('unsupported_format', 'Unexpected source format');
  const result: RevolveDocument = { ...(source.version === 3 ? source : migrateToSketch(source)), version: 4 };
  validateDocument(result); return result;
}
/** Copy migration; all existing IDs, expressions and Canvas resource references are retained. */
export function migrateToSketch(document: SceneDocument): SketchDocument {
  if (document.version !== 1 && document.version !== 2) throw new SceneError('unsupported_format', 'Only legacy and prototype sources can be copied into the sketch format');
  const source = cloneDocument(validateDocument(document));
  if (source.version !== 1 && source.version !== 2) throw new SceneError('unsupported_format', 'Unexpected source format');
  const result: SketchDocument = { format: 'scene-document', version: 3, algorithmVersion: 1, scene: { ...source.scene, parameters: source.version === 2 ? source.scene.parameters : {}, retiredParameterIds: source.version === 2 ? source.scene.retiredParameterIds : [], sketches: {}, retiredSketchIds: [] } };
  validateDocument(result); return result;
}
/** Explicit copy conversion; keeps original identities, literal shapes and Canvas resource references. */
export function migrateLegacyToPrototype(document: SceneDocument): PrototypeDocument {
  if (document.version !== 1) throw new SceneError('unsupported_format', 'Only a legacy Scene can be converted to a prototype copy');
  const source = cloneDocument(validateDocument(document));
  if (source.version !== 1) throw new SceneError('unsupported_format', 'Unexpected source format');
  const result: PrototypeDocument = { format: 'scene-document', version: 2, algorithmVersion: 1, scene: { ...source.scene, parameters: {}, retiredParameterIds: [] } };
  validateDocument(result); return result;
}
function plainEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!plainEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const oa = a as Record<string, unknown>, ob = b as Record<string, unknown>;
  const ka = Object.keys(oa), kb = Object.keys(ob);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const key = ka[i]!;
    if (!Object.hasOwn(ob, key) || !plainEqual(oa[key], ob[key])) return false;
  }
  return true;
}

/** Copies domain state without a Host SDK or mutable aliases to resource descriptors. */
export function cloneDocument(doc: SceneDocument): SceneDocument {
  return clonePlainSceneValue(doc) as SceneDocument;
}
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return plainEqual(a, b);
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
  const nodes = doc.scene.nodes;
  const result: string[] = [];
  for (const id of Object.keys(nodes)) {
    if (nodes[id]!.parentId === parentId) result.push(id);
  }
  return result.sort((a, b) => nodes[a]!.order - nodes[b]!.order || a.localeCompare(b));
}
export function descendantsOf(doc: SceneDocument, id: string, includeSelf = true): string[] {
  const nodes = doc.scene.nodes;
  const byParent = new Map<string, string[]>();
  for (const nodeId of Object.keys(nodes)) {
    const parentId = nodes[nodeId]!.parentId;
    if (parentId === null) continue;
    let list = byParent.get(parentId);
    if (list === undefined) { list = []; byParent.set(parentId, list); }
    list.push(nodeId);
  }
  const sortChildren = (list: string[]): string[] =>
    list.length <= 1 ? list : list.sort((a, b) => nodes[a]!.order - nodes[b]!.order || a.localeCompare(b));
  const result: string[] = includeSelf ? [id] : [];
  const initial = byParent.get(id);
  if (!initial) return result;
  const queue = sortChildren(initial.slice());
  let head = 0;
  while (head < queue.length) {
    const next = queue[head++]!;
    result.push(next);
    const children = byParent.get(next);
    if (children) {
      const sorted = sortChildren(children);
      for (let i = 0; i < sorted.length; i++) queue.push(sorted[i]!);
    }
  }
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
  return measureSceneWithEvaluation(doc, doc.version !== 1 ? evaluateSceneGeometry(doc) : undefined);
}
function measureSceneWithEvaluation(doc: SceneDocument, evaluation?: SceneGeometryEvaluation, snapshotBytes?: number): SceneBudget {
  let triangles = 0, lights = 0, shadowLights = 0;
  let assetMetaCache: Map<string, Map<number, number>> | undefined;
  for (const id in doc.scene.nodes) {
    if (!Object.hasOwn(doc.scene.nodes, id)) continue;
    const node = doc.scene.nodes[id]!;
    if (!isNodeVisible(doc, id)) continue;
    if (node.kind === 'primitive') triangles += primitiveTriangleCount(node.geometry);
    else if (node.kind === 'parametric-box') triangles += 12;
    else if (node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') { const geometry = evaluation!.geometries[id]!; if (geometry.type === 'mesh') triangles += geometry.indices.length / 3; }
    else if (node.kind === 'component-instance') triangles += componentTriangleCount(doc, id, evaluation);
    else if (node.kind === 'light') { lights++; if (node.light.castShadow) shadowLights++; }
    else if (node.kind === 'asset-node') {
      const instance = doc.scene.nodes[node.instanceId];
      if (instance?.kind === 'asset-instance') {
        assetMetaCache ??= new Map();
        let byNodeIdx = assetMetaCache.get(instance.assetId);
        if (byNodeIdx === undefined) {
          byNodeIdx = new Map();
          for (const m of doc.scene.assets[instance.assetId]!.metadata.nodes) {
            byNodeIdx.set(m.nodeIndex, m.triangleCount);
          }
          assetMetaCache.set(instance.assetId, byNodeIdx);
        }
        triangles += byNodeIdx.get(node.sourceNodeIndex)!;
      }
    }
  }
  const uniqueAssets = new Map<string, SceneDocument['scene']['assets'][string]>();
  for (const aid in doc.scene.assets) {
    if (Object.hasOwn(doc.scene.assets, aid)) {
      const a = doc.scene.assets[aid]!;
      uniqueAssets.set(a.sha256, a);
    }
  }
  let assetBytes = 0, textureBytes = 0;
  for (const a of uniqueAssets.values()) {
    assetBytes += a.byteLength;
    textureBytes += a.metadata.textureBytes;
  }
  let nodeCount = 0;
  for (const id in doc.scene.nodes) {
    if (Object.hasOwn(doc.scene.nodes, id)) nodeCount++;
  }
  return { nodes: nodeCount, triangles, lights, shadowLights, assetBytes, textureBytes, snapshotBytes: snapshotBytes ?? encodedSceneByteLength(doc, false) };
}
export function validateDocument(value: unknown): SceneDocument { return validateDocumentGeometry(value).document; }
/** One trusted validation path; callers may share a budget, never supply derived geometry. */
export function validateDocumentGeometry(value: unknown, booleanBudget?: BooleanBudget): { document: SceneDocument; evaluation?: SceneGeometryEvaluation } {
  return validateDocumentGeometryWithBudget(value, booleanBudget).result;
}
/** Internal variant returning the computed canonical CBOR byte length to avoid re-encoding in applyOperations. */
export function validateDocumentGeometryWithBudget(value: unknown, booleanBudget?: BooleanBudget, precomputedSnapshotBytes?: number): { result: { document: SceneDocument; evaluation?: SceneGeometryEvaluation }; snapshotBytes: number } {
  let evaluation: SceneGeometryEvaluation | undefined;
  if (value && typeof value === 'object' && [2, 3, 4, 5, 6, 7, 8, 9, 10].includes((value as SceneDocument).version)) evaluation = evaluateSceneGeometry(value as Exclude<SceneDocument, { version: 1 }>, booleanBudget);
  else validateSchema(value, sceneDocumentSchema);
  const doc = value as SceneDocument, { nodes, materials, assets, retiredNodeIds } = doc.scene;
  const retired = new Set(retiredNodeIds);
  const visited = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new SceneError('hierarchy_cycle', 'Node parent relationship contains a cycle', `$.scene.nodes.${id}`);
    const node = nodes[id]; if (!node) throw new SceneError('missing_parent', `Node ${id} does not exist`);
    visiting.add(id); if (node.parentId !== null) visit(node.parentId); visiting.delete(id); visited.add(id);
  };

  // Pre-build per-asset source node index maps and per-instance asset-node source indices
  const assetMetaById = new Map<string, Map<number, SceneDocument['scene']['assets'][string]['metadata']['nodes'][number]>>();
  for (const assetId in assets) {
    if (!Object.hasOwn(assets, assetId)) continue;
    const asset = assets[assetId]!;
    const metaMap = new Map<number, typeof asset.metadata.nodes[number]>();
    for (const meta of asset.metadata.nodes) {
      if (!metaMap.has(meta.nodeIndex)) metaMap.set(meta.nodeIndex, meta);
    }
    assetMetaById.set(assetId, metaMap);
  }
  const assetNodeSourceIndicesByInstance = new Map<string, number[]>();

  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue;
    const node = nodes[id]!;
    if (retired.has(id)) throw new SceneError('retired_identity', `Node ${id} was retired and cannot be reused`);
    visit(id); validateTransform(node.transform, `$.scene.nodes.${id}.transform`);
    if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
      if (!materials[node.materialId]) throw new SceneError('missing_material', `Node ${id} references missing material`);
      if (node.kind === 'primitive' && node.geometry.type === 'cylinder' && node.geometry.radiusTop + node.geometry.radiusBottom <= 0) throw new SceneError('invalid_geometry', 'Cylinder must have a positive radius');
    }
    if (node.kind === 'asset-instance' && !assets[node.assetId]) throw new SceneError('missing_asset', `Node ${id} references missing asset`);
    if (node.kind === 'asset-node') {
      const instance = nodes[node.instanceId];
      if (instance?.kind !== 'asset-instance') throw new SceneError('invalid_asset_mapping', `Node ${id} has no asset instance`);
      const meta = assetMetaById.get(instance.assetId)?.get(node.sourceNodeIndex);
      if (!meta) throw new SceneError('invalid_asset_mapping', `Node ${id} references missing source node`);
      const parent = node.parentId === null ? undefined : nodes[node.parentId];
      if (meta.parentNodeIndex === null ? node.parentId !== node.instanceId : parent?.kind !== 'asset-node' || parent.instanceId !== node.instanceId || parent.sourceNodeIndex !== meta.parentNodeIndex) throw new SceneError('invalid_asset_hierarchy', 'Imported node hierarchy cannot be rearranged');
      let list = assetNodeSourceIndicesByInstance.get(node.instanceId);
      if (list === undefined) {
        list = [];
        assetNodeSourceIndicesByInstance.set(node.instanceId, list);
      }
      list.push(node.sourceNodeIndex);
    }
    if (node.parentId !== null && nodes[node.parentId]?.kind === 'asset-node' && node.kind !== 'asset-node') throw new SceneError('invalid_asset_hierarchy', 'Ordinary nodes cannot be inserted inside imported geometry');
  }
  for (const assetId in assets) {
    if (!Object.hasOwn(assets, assetId)) continue;
    const asset = assets[assetId]!;
    if (asset.blob !== null) {
      validateArtifactResourceRef(asset.blob);
      if (asset.blob.mediaType !== asset.contentType || asset.blob.sizeBytes !== asset.byteLength) throw new SceneError('invalid_asset', 'Resource media type and size must match the Scene asset');
      if (asset.blob.hash !== `sha256:${asset.sha256}`) throw new SceneError('invalid_asset', 'Resource hash must match the raw GLB checksum');
    }
    const seen = new Set<number>();
    let triSum = 0;
    for (const meta of asset.metadata.nodes) {
      if (seen.has(meta.nodeIndex)) throw new SceneError('invalid_asset_mapping', 'Duplicate source node index');
      seen.add(meta.nodeIndex); validateTransform(meta.transform);
      if (meta.bounds && meta.bounds.min.some((n, i) => n > meta.bounds!.max[i]!)) throw new SceneError('invalid_asset_bounds', 'Inverted asset bounds');
      triSum += meta.triangleCount;
    }
    if (triSum !== asset.metadata.triangleCount) throw new SceneError('invalid_asset_budget', 'Asset triangle count does not match source nodes');
    const metaMap = assetMetaById.get(assetId)!;
    for (const meta of asset.metadata.nodes) {
      const ancestors = new Set([meta.nodeIndex]); let parent = meta.parentNodeIndex;
      while (parent !== null) {
        if (ancestors.has(parent)) throw new SceneError('hierarchy_cycle', 'Asset source hierarchy contains a cycle');
        ancestors.add(parent); const p = metaMap.get(parent);
        if (!p) throw new SceneError('invalid_asset_mapping', 'Asset metadata references missing parent'); parent = p.parentNodeIndex;
      }
    }
    for (const instanceId in nodes) {
      if (!Object.hasOwn(nodes, instanceId)) continue;
      const instance = nodes[instanceId]!;
      if (instance.kind === 'asset-instance' && instance.assetId === assetId) {
        const mapped = assetNodeSourceIndicesByInstance.get(instanceId) ?? [];
        if (mapped.length !== seen.size || new Set(mapped).size !== seen.size || mapped.some(i => !seen.has(i))) {
          throw new SceneError('invalid_asset_mapping', 'Every imported source node must have exactly one stable document node');
        }
      }
    }
  }
  for (const view of Object.values(doc.scene.views)) if (view.projection === 'perspective' && view.position.every((n, i) => n === view.target[i])) throw new SceneError('invalid_camera', 'Camera position and target must differ');
  const budget = measureSceneWithEvaluation(doc, evaluation, precomputedSnapshotBytes);
  for (const key of ['nodes', 'triangles', 'assetBytes', 'textureBytes', 'lights', 'shadowLights', 'snapshotBytes'] as const) if (budget[key] > SCENE_LIMITS[key]) throw new SceneBudgetError(key, budget[key]);
  return { result: { document: doc, ...(evaluation === undefined ? {} : { evaluation }) }, snapshotBytes: budget.snapshotBytes };
}
export function snapshotToValue(doc: SceneDocument): SceneDocument {
  validateDocument(doc);
  for (const asset of Object.values(doc.scene.assets)) if (asset.blob === null) throw new SceneError('pending_asset', 'Upload every pending asset before saving a snapshot');
  return doc;
}
export function snapshotFromValue(value: unknown): SceneDocument {
  const version = value && typeof value === 'object' && !Array.isArray(value) ? (value as unknown as SceneDocument).version : undefined;
  validateSchema(value, (version === 10 ? spaceSnapshotSchema : version === 9 ? mechanismSnapshotSchema : version === 8 ? assemblySnapshotSchema : version === 7 ? componentSnapshotSchema : version === 6 ? booleanSnapshotSchema : version === 5 ? constraintSnapshotSchema : version === 4 ? revolveSnapshotSchema : version === 3 ? sketchSnapshotSchema : version === 2 ? prototypeSnapshotSchema : sceneSnapshotSchema) as Schema); return validateDocument(value);
}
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
