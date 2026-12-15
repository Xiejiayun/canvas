// Adapted from Scene 3557e637; pure geometry compilation, without UniDocs runtime.
import {
  descendantsOf, evaluateSceneGeometry, isNodeVisible, parseGlb, resolveComponentParts, resolveNodeGeometry,
  selectedRoots, SceneError, validateDocument, verifyAssetBytes, worldMatrix,
  type GeneratedGeometry, type Geometry, type SceneAsset, type SceneDocument, type Transform, type Vec3,
} from '@societas/scene-core';

type Matrix = readonly number[];
function localMatrix(transform: Transform): Matrix {
  const [x, y, z, w] = transform.rotation, [sx, sy, sz] = transform.scale, [px, py, pz] = transform.position;
  const xx = 2 * x * x, xy = 2 * x * y, xz = 2 * x * z, yy = 2 * y * y, yz = 2 * y * z, zz = 2 * z * z, wx = 2 * w * x, wy = 2 * w * y, wz = 2 * w * z;
  return [(1 - yy - zz) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - xx - zz) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - xx - yy) * sz, 0, px, py, pz, 1];
}
function multiply(a: Matrix, b: Matrix): Matrix {
  return Array.from({ length: 16 }, (_, index) => {
    const row = index % 4, column = Math.floor(index / 4);
    return a[row]! * b[column * 4]! + a[row + 4]! * b[column * 4 + 1]! + a[row + 8]! * b[column * 4 + 2]! + a[row + 12]! * b[column * 4 + 3]!;
  });
}
const worldY = (matrix: Matrix, x: number, y: number, z: number): number => matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!;
function geometrySupport(geometry: Geometry | GeneratedGeometry, matrix: Matrix): number {
  const x = matrix[1]!, y = matrix[5]!, z = matrix[9]!, translation = matrix[13]!;
  switch (geometry.type) {
    case 'box': return translation - (Math.abs(x) * geometry.width + Math.abs(y) * geometry.height + Math.abs(z) * geometry.depth) / 2;
    case 'plane': return translation - (Math.abs(x) * geometry.width + Math.abs(y) * geometry.height) / 2;
    case 'sphere': return translation - geometry.radius * Math.hypot(x, y, z);
    case 'cylinder': {
      const radial = Math.hypot(x, z), half = geometry.height / 2;
      return Math.min(translation + y * half - geometry.radiusTop * radial, translation - y * half - geometry.radiusBottom * radial);
    }
    case 'mesh': {
      let minimum = Infinity;
      for (const index of geometry.indices) minimum = Math.min(minimum, worldY(matrix, geometry.positions[index * 3]!, geometry.positions[index * 3 + 1]!, geometry.positions[index * 3 + 2]!));
      return minimum;
    }
  }
}

interface GlbAccessor { bufferView: number; byteOffset?: number; componentType: number; count: number }
interface GlbBufferView { byteOffset?: number; byteLength: number; byteStride?: number }
interface GlbContent {
  nodes: { mesh?: number }[];
  meshes: { primitives: { attributes: { POSITION: number }; indices?: number }[] }[];
  accessors: GlbAccessor[];
  bufferViews: GlbBufferView[];
}
type ParsedAsset = { json: GlbContent; binary: Uint8Array };
function glbSupport(asset: ParsedAsset, sourceNodeIndex: number, matrix: Matrix): number {
  const { json, binary } = asset, meshIndex = json.nodes[sourceNodeIndex]!.mesh;
  if (meshIndex === undefined) return Infinity;
  const data = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  let minimum = Infinity;
  for (const primitive of json.meshes[meshIndex]!.primitives) {
    const positions = json.accessors[primitive.attributes.POSITION]!, positionView = json.bufferViews[positions.bufferView]!;
    // verifyAssetBytes/inspectGlb establishes float VEC3 POSITION, valid ranges,
    // triangle mode and unsigned index types before this focused reader runs.
    const start = (positionView.byteOffset ?? 0) + (positions.byteOffset ?? 0), stride = positionView.byteStride ?? 12;
    const add = (index: number): void => {
      const offset = start + index * stride;
      minimum = Math.min(minimum, worldY(matrix, data.getFloat32(offset, true), data.getFloat32(offset + 4, true), data.getFloat32(offset + 8, true)));
    };
    if (primitive.indices === undefined) {
      for (let index = 0; index < positions.count; index++) add(index);
    } else {
      const indices = json.accessors[primitive.indices]!, indexView = json.bufferViews[indices.bufferView]!, indexStart = (indexView.byteOffset ?? 0) + (indices.byteOffset ?? 0);
      const width = indices.componentType === 5121 ? 1 : indices.componentType === 5123 ? 2 : 4;
      // Unreferenced POSITION values may be outside the rendered mesh. They
      // must not move the support plane even when included in accessor bounds.
      for (let index = 0; index < indices.count; index++) {
        const offset = indexStart + index * width;
        add(width === 1 ? data.getUint8(offset) : width === 2 ? data.getUint16(offset, true) : data.getUint32(offset, true));
      }
    }
  }
  return minimum;
}

function projectedMatrix(matrix: Matrix, direction: Vec3): Matrix {
  if (direction[0] === 0 && direction[1] === 1 && direction[2] === 0) return matrix;
  const projected = [...matrix];
  for (const offset of [0, 4, 8, 12]) {
    projected[offset + 1] = matrix[offset]! * direction[0] + matrix[offset + 1]! * direction[1] + matrix[offset + 2]! * direction[2];
  }
  return projected;
}

export function createProductMeasurement(document: SceneDocument, readAssetBytes: (asset: SceneAsset) => Promise<Uint8Array>) {
  validateDocument(document);
  const evaluation = document.version !== 1 ? evaluateSceneGeometry(document) : undefined;
  const matrices = new Map<string, Matrix>();
  const world = (id: string): Matrix => {
    let result = matrices.get(id);
    if (!result) {
      if (evaluation?.assembly) result = Array.from(worldMatrix(document, id, evaluation.assembly));
      else {
        const node = document.scene.nodes[id]!, local = localMatrix(node.transform);
        // Contact height must not inherit Float32 AABB rounding far from origin.
        result = node.parentId === null ? local : multiply(world(node.parentId), local);
      }
      matrices.set(id, result);
    }
    return result;
  };
  const bytesByHash = new Map<string, Promise<Uint8Array>>(), parsedByHash = new Map<string, ParsedAsset>(), verifiedAssets = new Set<SceneAsset>();
  const read = async (asset: SceneAsset): Promise<ParsedAsset> => {
    let pending = bytesByHash.get(asset.sha256);
    if (!pending) { pending = readAssetBytes(asset); bytesByHash.set(asset.sha256, pending); }
    const bytes = await pending;
    if (!verifiedAssets.has(asset)) { await verifyAssetBytes(asset, bytes); verifiedAssets.add(asset); }
    let parsed = parsedByHash.get(asset.sha256);
    if (!parsed) { const result = parseGlb(bytes); parsed = { json: result.json as unknown as GlbContent, binary: result.binary }; parsedByHash.set(asset.sha256, parsed); }
    return parsed;
  };
  const support = async (selected: Iterable<string>, direction: Vec3) => {
    let minimum = Infinity;
    for (const id of selected) {
      if (!isNodeVisible(document, id)) continue;
      const node = document.scene.nodes[id]!;
      if (node.kind === 'light' || node.kind === 'group' || node.kind === 'asset-instance') continue;
      const matrix = projectedMatrix(world(id), direction);
      if (node.kind === 'asset-node') {
        const instance = document.scene.nodes[node.instanceId]!;
        if (instance.kind !== 'asset-instance') throw new SceneError('invalid_asset_mapping', 'Product support requires a mapped asset instance');
        minimum = Math.min(minimum, glbSupport(await read(document.scene.assets[instance.assetId]!), node.sourceNodeIndex, matrix));
      } else if (node.kind === 'component-instance') {
        // Definitions may have hidden source nodes. Their visible instance still
        // renders those parts, using the complete original evaluation.
        for (const part of resolveComponentParts(document, id, evaluation)) minimum = Math.min(minimum, geometrySupport(part.geometry, multiply(matrix, localMatrix(part.transform))));
      } else {
        const geometry = resolveNodeGeometry(document, id, evaluation);
        if (geometry) minimum = Math.min(minimum, geometrySupport(geometry, matrix));
      }
    }
    if (!Number.isFinite(minimum)) throw new SceneError('missing_product_support', 'Product objects have no finite visible geometry support');
    return minimum;
  };
  return { world, support };
}

/** True support height for visible authored geometry; asset bytes stay on the trusted side of the tool boundary. */
export async function productSupportY(document: SceneDocument, objectIds: readonly string[], readAssetBytes: (asset: SceneAsset) => Promise<Uint8Array>): Promise<number> {
  const measurement = createProductMeasurement(document, readAssetBytes);
  const roots = selectedRoots(document, objectIds);
  return measurement.support(new Set(roots.flatMap(id => descendantsOf(document, id))), [0, 1, 0]);
}
