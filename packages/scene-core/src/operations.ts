import { cloneDocument, descendantsOf, isNodeLocked, validateDocument, valuesEqual } from './document.js';
import { allOperationsSchema, validateSchema } from './schema.js';
import { localForParent, translatedTransform, worldMatrix } from './math.js';
import { identityTransform, newId, SceneError, type MaterialPatch, type OperationResult, type SceneDocument, type SceneNode, type SceneOperation, type Transform } from './types.js';

export function validateOperations(value: unknown): SceneOperation[] { validateSchema(value, allOperationsSchema); return value as SceneOperation[]; }
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function requireNode(doc: SceneDocument, id: string): SceneNode { const n = doc.scene.nodes[id]; if (!n) throw new SceneError('missing_node', `Node ${id} does not exist`); return n; }
function assertEditable(doc: SceneDocument, id: string, descendants = true): void {
  requireNode(doc, id);
  if ((descendants ? descendantsOf(doc, id) : [id]).some(n => isNodeLocked(doc, n))) throw new SceneError('node_locked', `Node ${id} or its protected subtree is locked`);
}
function freshId(doc: SceneDocument, proposed = newId()): string {
  if (doc.scene.nodes[proposed] || doc.scene.retiredNodeIds.includes(proposed)) throw new SceneError('identity_reused', `Node identity ${proposed} is already used or retired`);
  return proposed;
}
function roots(doc: SceneDocument, ids: string[]): string[] {
  ids.forEach(id => requireNode(doc, id));
  return ids.filter(id => { let p = doc.scene.nodes[id]!.parentId; while (p !== null) { if (ids.includes(p)) return false; p = doc.scene.nodes[p]!.parentId; } return true; });
}
function ordinaryRoot(doc: SceneDocument, id: string): void { if (requireNode(doc, id).kind === 'asset-node') throw new SceneError('unsupported_asset_edit', 'Imported internal nodes cannot be deleted, regrouped, duplicated or reparented separately'); }
function parentAllowed(doc: SceneDocument, parent: string | null): void {
  if (parent !== null) { assertEditable(doc, parent, false); const node = requireNode(doc, parent); if (node.kind !== 'group') throw new SceneError('invalid_parent', 'New children can only be attached to an ordinary group'); }
}
function setMaterial(doc: SceneDocument, ids: string[], patch: MaterialPatch): void {
  const targets = [...new Set(ids.flatMap(id => { assertEditable(doc, id); return descendantsOf(doc, id); }))];
  for (const id of targets) {
    const node = doc.scene.nodes[id]!;
    if (node.kind === 'primitive') {
      const old = doc.scene.materials[node.materialId]!;
      if (Object.entries(patch).every(([key, value]) => old[key as keyof typeof old] === value)) continue;
      const previousId = node.materialId, materialId = newId(); doc.scene.materials[materialId] = { ...old, ...patch }; node.materialId = materialId;
      if (!Object.values(doc.scene.nodes).some(n => n.kind === 'primitive' && n.materialId === previousId)) delete doc.scene.materials[previousId];
    } else if (node.kind === 'asset-node') {
      node.materialOverride = { ...node.materialOverride, ...patch };
    }
  }
}
function normalizeTransform(t: Transform): Transform {
  const length = Math.hypot(...t.rotation); if (length < 1e-12) throw new SceneError('invalid_rotation', 'Quaternion cannot be zero');
  return { position: [...t.position], scale: [...t.scale], rotation: t.rotation.map(n => n / length) as Transform['rotation'] };
}
function applyOne(doc: SceneDocument, op: SceneOperation): void {
  const { nodes, materials } = doc.scene;
  switch (op.type) {
    case 'createNode': {
      freshId(doc, op.id); parentAllowed(doc, op.node.parentId);
      if (op.node.kind === 'asset-node' || op.node.kind === 'asset-instance') throw new SceneError('unsupported_asset_edit', 'Use verified asset import to create imported nodes');
      if (op.material) {
        if (op.node.kind !== 'primitive') throw new SceneError('invalid_material', 'Only primitives receive a material');
        if (materials[op.node.materialId] && !valuesEqual(materials[op.node.materialId], op.material)) throw new SceneError('material_exists', 'createNode cannot overwrite an existing shared material');
        materials[op.node.materialId] = copy(op.material);
      }
      nodes[op.id] = copy(op.node); nodes[op.id]!.transform = normalizeTransform(nodes[op.id]!.transform); break;
    }
    case 'setTransform': { assertEditable(doc, op.id); const n = nodes[op.id]!; n.transform = normalizeTransform({ ...n.transform, ...copy(op.transform) }); break; }
    case 'translate': { assertEditable(doc, op.id); nodes[op.id]!.transform = translatedTransform(doc, op.id, op.delta, op.space); break; }
    case 'updateNode': {
      const n = requireNode(doc, op.id);
      const unlockOnly = Object.keys(op.patch).length === 1 && op.patch.locked === false;
      if (unlockOnly) { if (n.parentId !== null && isNodeLocked(doc, n.parentId)) throw new SceneError('node_locked', 'Locked ancestor prevents unlocking a child'); }
      else assertEditable(doc, op.id);
      Object.assign(n, op.patch); break;
    }
    case 'setGeometry': { assertEditable(doc, op.id); const n = nodes[op.id]!; if (n.kind !== 'primitive') throw new SceneError('wrong_node_kind', 'Geometry belongs to primitives'); n.geometry = copy(op.geometry); break; }
    case 'setMaterial': setMaterial(doc, op.ids, op.patch); break;
    case 'updateSharedMaterial': {
      if (!materials[op.materialId]) throw new SceneError('missing_material', 'Shared material does not exist');
      for (const [id, n] of Object.entries(nodes)) if (n.kind === 'primitive' && n.materialId === op.materialId) assertEditable(doc, id);
      Object.assign(materials[op.materialId]!, op.patch); break;
    }
    case 'setLight': { assertEditable(doc, op.id); const n = nodes[op.id]!; if (n.kind !== 'light') throw new SceneError('wrong_node_kind', 'Light parameters belong to lights'); n.light = copy(op.light); break; }
    case 'duplicate': {
      for (const id of roots(doc, op.ids)) {
        ordinaryRoot(doc, id); assertEditable(doc, id);
        const all = descendantsOf(doc, id), mapping = new Map(all.map(old => [old, newId()]));
        for (const old of all) {
          const node = copy(nodes[old]!); node.parentId = node.parentId === null ? null : mapping.get(node.parentId) ?? node.parentId;
          if (node.kind === 'asset-node') node.instanceId = mapping.get(node.instanceId)!;
          if (old === id) {
            // The schema counts Unicode code points, including non-BMP names.
            const suffix = ' 副本'; node.name = [...node.name].slice(0, 256 - [...suffix].length).join('') + suffix; node.order++;
          }
          nodes[mapping.get(old)!] = node;
        }
      } break;
    }
    case 'group': {
      const ids = roots(doc, op.ids); ids.forEach(id => { ordinaryRoot(doc, id); assertEditable(doc, id); });
      const parentId = nodes[ids[0]!]!.parentId; parentAllowed(doc, parentId);
      const id = freshId(doc, op.id); nodes[id] = { kind: 'group', name: op.name, parentId, order: Math.min(...ids.map(n => nodes[n]!.order)), visible: true, locked: false, transform: identityTransform() };
      for (const childId of ids) { const world = worldMatrix(doc, childId); nodes[childId]!.transform = localForParent(doc, world, id); nodes[childId]!.parentId = id; }
      break;
    }
    case 'reparent': {
      parentAllowed(doc, op.parentId);
      for (const id of roots(doc, op.ids)) {
        ordinaryRoot(doc, id); assertEditable(doc, id);
        if (nodes[id]!.parentId === op.parentId) continue;
        if (op.parentId !== null && descendantsOf(doc, id).includes(op.parentId)) throw new SceneError('hierarchy_cycle', 'Cannot attach a node to its own subtree');
        const world = worldMatrix(doc, id); nodes[id]!.transform = localForParent(doc, world, op.parentId); nodes[id]!.parentId = op.parentId;
      } break;
    }
    case 'delete': {
      for (const id of roots(doc, op.ids)) { ordinaryRoot(doc, id); assertEditable(doc, id); for (const child of descendantsOf(doc, id)) { delete nodes[child]; doc.scene.retiredNodeIds.push(child); } }
      // Deleted content no longer pins orphaned CAS assets or materials.
      const materialIds = new Set(Object.values(nodes).flatMap(n => n.kind === 'primitive' ? [n.materialId] : []));
      const assetIds = new Set(Object.values(nodes).flatMap(n => n.kind === 'asset-instance' ? [n.assetId] : []));
      for (const id of Object.keys(materials)) if (!materialIds.has(id)) delete materials[id];
      for (const id of Object.keys(doc.scene.assets)) if (!assetIds.has(id)) delete doc.scene.assets[id];
      break;
    }
    case 'saveView': doc.scene.views[op.id] = copy(op.view); break;
    case 'setEnvironment': Object.assign(doc.scene.environment, op.patch); break;
    case 'importAsset': {
      if (doc.scene.assets[op.assetId]) throw new SceneError('asset_exists', 'Asset ID already exists');
      for (const [id, node] of Object.entries(op.nodes)) {
        freshId(doc, id);
        if (node.kind !== 'asset-instance' && node.kind !== 'asset-node') throw new SceneError('invalid_asset_mapping', 'Asset import only accepts mapped asset nodes');
        if (node.kind === 'asset-instance') { if (node.assetId !== op.assetId) throw new SceneError('invalid_asset_mapping', 'Imported instance must reference imported asset'); parentAllowed(doc, node.parentId); }
      }
      doc.scene.assets[op.assetId] = { ...op.asset, metadata: copy(op.asset.metadata) };
      Object.assign(nodes, copy(op.nodes)); break;
    }
  }
}
export function applyOperations(document: SceneDocument, operations: readonly SceneOperation[], options: { readOnly?: boolean } = {}): OperationResult {
  if (options.readOnly) throw new SceneError('read_only', 'Document is read-only');
  validateDocument(document); validateOperations(operations);
  const candidate = cloneDocument(document);
  for (const operation of operations) { applyOne(candidate, operation); validateDocument(candidate); }
  const changed = !valuesEqual(document, candidate);
  const changedIds = [...new Set([...Object.keys(document.scene.nodes), ...Object.keys(candidate.scene.nodes)])].filter(id => {
    if (!valuesEqual(document.scene.nodes[id], candidate.scene.nodes[id])) return true;
    const n = candidate.scene.nodes[id]; return n?.kind === 'primitive' && !valuesEqual(document.scene.materials[n.materialId], candidate.scene.materials[n.materialId]);
  });
  return { document: candidate, changedIds, changed, summary: !changed ? [] : operations.map(op => `${op.type}: ${'id' in op ? op.id ?? '' : 'ids' in op ? op.ids.join(', ') : ''}`) };
}
/** Undo restores a previously validated session state, retaining the exact original node IDs. */
export class SceneHistory {
  #past: SceneDocument[] = []; #future: SceneDocument[] = [];
  constructor(public current: SceneDocument, readonly capacity = 100) { validateDocument(current); }
  apply(operations: SceneOperation[]): OperationResult {
    const result = applyOperations(this.current, operations);
    if (result.changed) { this.#past.push(this.current); if (this.#past.length > this.capacity) this.#past.shift(); this.current = result.document; this.#future = []; }
    return result;
  }
  get canUndo(): boolean { return this.#past.length > 0; }
  get canRedo(): boolean { return this.#future.length > 0; }
  undo(): SceneDocument { if (this.canUndo) { this.#future.push(this.current); this.current = this.#past.pop()!; } return this.current; }
  redo(): SceneDocument { if (this.canRedo) { this.#past.push(this.current); this.current = this.#future.pop()!; } return this.current; }
  reset(doc: SceneDocument): void { validateDocument(doc); this.current = doc; this.#past = []; this.#future = []; }
}
