// Adapted from Scene 3557e637; pure geometry compilation, without UniDocs runtime.
import {
  descendantsOf, evaluateSceneGeometry, identityTransform, isNodeVisible, newId, nodeBounds, objectSchema, selectedRoots, SceneError,
  validateDocument, validateOperations, validateSchema,
  type Quaternion, type SceneAsset, type SceneDocument, type SceneOperation, type Schema, type Vec3,
} from '@societas/scene-core';
import { productSupportY } from './scene-product-support.js';

export const productStageSchema: Schema = objectSchema({
  objectIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' } },
  replaceLights: { type: 'boolean' },
}, ['objectIds']);

export interface CompiledProductStage {
  operations: SceneOperation[];
  objectIds: string[];
  bounds: { min: Vec3; max: Vec3 };
  groundY: number;
  floorId: string;
  lightIds: { key: string; fill: string; rim: string };
  viewIds: { main: 'default'; detail: 'detail' };
}
const offset = (centre: Vec3, direction: Vec3, distance: number): Vec3 => {
  const length = Math.hypot(...direction);
  return centre.map((value, axis) => value + direction[axis]! / length * distance) as Vec3;
};
function aimDownAxis(position: Vec3, target: Vec3): Quaternion {
  const direction = target.map((value, axis) => value - position[axis]!) as Vec3, length = Math.hypot(...direction);
  const [x, y, z] = direction.map(value => value / length) as Vec3;
  // View's directed light target is (0,-1,0) in its parent node. Rotate -Y
  // into the light-to-product direction, rather than using camera's -Z basis.
  if (1 - y < 1e-12) return [1, 0, 0, 0];
  const rotation: Quaternion = [-z, 0, x, 1 - y], norm = Math.hypot(...rotation);
  return rotation.map(value => value / norm) as Quaternion;
}

interface ProductStageOptions {
  /** Trusted host reads only; never part of the model's input schema. */
  readAssetBytes?: (asset: SceneAsset) => Promise<Uint8Array>;
  preflight?: (stage: CompiledProductStage) => void;
  allocateId?: () => string;
}

/** Compile an ordinary typed batch from current visible geometry, without mutating it. */
export async function compileProductStage(document: SceneDocument, raw: unknown, options: ProductStageOptions = {}): Promise<CompiledProductStage> {
  validateDocument(document); validateSchema(raw, productStageSchema);
  const input = raw as { objectIds: string[]; replaceLights?: boolean };
  for (const id of input.objectIds) {
    const node = document.scene.nodes[id];
    if (!node) throw new SceneError('missing_node', `Product object ${id} does not exist`);
    if (!isNodeVisible(document, id)) throw new SceneError('hidden_product', `Product object ${id} is hidden; choose currently visible geometry`);
    if (node.kind === 'light') throw new SceneError('invalid_product', `Light ${id} cannot define product framing`);
  }
  const objectIds = selectedRoots(document, input.objectIds), evaluation = document.version !== 1 ? evaluateSceneGeometry(document) : undefined;
  // nodeBounds includes hidden descendants. This read-only projection removes
  // them while retaining every visible node's ancestor chain. Derived component
  // and assembly data comes from the complete, validated original document.
  const visibleDocument = { ...document, scene: { ...document.scene, nodes: Object.fromEntries(Object.entries(document.scene.nodes).filter(([id]) => isNodeVisible(document, id))) } } as SceneDocument;
  const bounds = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 };
  for (const id of objectIds) {
    const part = nodeBounds(visibleDocument, id, evaluation);
    if (!part || [...part.min, ...part.max].some(value => !Number.isFinite(value))) throw new SceneError('missing_product_bounds', `Product object ${id} has no finite visible geometry bounds`);
    for (let axis = 0; axis < 3; axis++) { bounds.min[axis] = Math.min(bounds.min[axis]!, part.min[axis]!); bounds.max[axis] = Math.max(bounds.max[axis]!, part.max[axis]!); }
  }
  const size = bounds.max.map((value, axis) => value - bounds.min[axis]!) as Vec3, span = Math.max(...size);
  if (!Number.isFinite(span) || span <= 1e-8) throw new SceneError('invalid_product_bounds', 'Product bounds must have a finite, nonzero extent');
  const centre = bounds.min.map((value, axis) => value + size[axis]! / 2) as Vec3, radius = Math.hypot(...size) / 2;
  const used = new Set([...Object.keys(document.scene.nodes), ...document.scene.retiredNodeIds, ...Object.keys(document.scene.materials), ...Object.keys(document.scene.assets)]);
  const allocateId = options.allocateId ?? newId;
  const freshId = (): string => { const id = allocateId(); if (used.has(id)) throw new SceneError('identity_reused', 'Product stage identity is already in use'); used.add(id); return id; };
  const floorId = freshId(), materialId = freshId(), lightIds = { key: freshId(), fill: freshId(), rim: freshId() };
  const operations: SceneOperation[] = [];
  if (input.replaceLights) {
    const ids = Object.keys(document.scene.nodes).filter(id => document.scene.nodes[id]!.kind === 'light');
    for (const id of ids) if (descendantsOf(document, id).some(childId => document.scene.nodes[childId]!.kind !== 'light')) {
      throw new SceneError('light_subtree_in_use', `Light ${id} contains non-light objects; separate them before replacing scene lights`);
    }
    if (ids.length) operations.push({ type: 'delete', ids });
  }
  const floorHeight = Math.max(span * 0.01, 0.000001);
  const floor: Extract<SceneOperation, { type: 'createNode' }> = { type: 'createNode', id: floorId, node: {
    kind: 'primitive', name: '产品展示地面', parentId: null, order: 0, visible: true, locked: false,
    transform: { ...identityTransform(), position: [centre[0], bounds.min[1] - floorHeight / 2, centre[2]] },
    geometry: { type: 'box', width: span * 8, height: floorHeight, depth: span * 8 }, materialId,
  }, material: { name: '中性哑光展示地面', type: 'standard', baseColor: '#c8c5bf', roughness: 0.85, metalness: 0 } };
  operations.push(floor);
  const lights = [
    { key: 'key', name: '产品主光', direction: [-3, 4, 5] as Vec3, intensity: 2.4, color: '#fff6ef', castShadow: true },
    { key: 'fill', name: '产品补光', direction: [4, 2, 1] as Vec3, intensity: 0.45, color: '#e9f0ff', castShadow: false },
    { key: 'rim', name: '产品轮廓光', direction: [-1, 3, -4] as Vec3, intensity: 0.9, color: '#ffffff', castShadow: false },
  ] as const;
  for (const [index, light] of lights.entries()) {
    const position = centre.map((value, axis) => value + light.direction[axis]! * span) as Vec3;
    operations.push({ type: 'createNode', id: lightIds[light.key], node: {
      kind: 'light', name: light.name, parentId: null, order: index + 1, visible: true, locked: false,
      transform: { ...identityTransform(), position, rotation: aimDownAxis(position, centre) },
      light: { type: 'directional', color: light.color, intensityCandela: light.intensity, distance: 0, castShadow: light.castShadow },
    } });
  }
  operations.push(
    { type: 'setEnvironment', patch: { background: '#d8d5cf', ambientIntensity: 0.25, exposure: 1 } },
    { type: 'saveView', id: 'default', view: { name: '产品主视角', projection: 'perspective', target: centre, position: offset(centre, [1, 1.5, 1.1], radius / Math.sin(19 * Math.PI / 180) * 1.16), fovDegrees: 38 } },
    { type: 'saveView', id: 'detail', view: { name: '产品细节视角', projection: 'perspective', target: centre, position: offset(centre, [-0.8, 1.25, 1], radius / Math.sin(17 * Math.PI / 180) * 1.02), fovDegrees: 34 } },
  );
  const compiled: CompiledProductStage = { operations: validateOperations(operations), objectIds, bounds, groundY: bounds.min[1], floorId, lightIds, viewIds: { main: 'default', detail: 'detail' } };
  // First reject permissions, locks and the complete added geometry/light budget
  // without IO. Bounds are conservative framing only, never the final contact.
  options.preflight?.(compiled);
  compiled.groundY = await productSupportY(document, objectIds, options.readAssetBytes ?? (async () => { throw new SceneError('missing_asset_context', 'Verified asset access is required to place the product floor'); }));
  floor.node.transform.position[1] = compiled.groundY - floorHeight / 2;
  // Actual support can change number encoding and scope may change during IO.
  options.preflight?.(compiled);
  return compiled;
}
