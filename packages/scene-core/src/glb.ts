import type { ArtifactResourceRef } from '@societas/blob-store-contracts';
import { matrixTransform } from './math.js';
import { identityTransform, newId, SCENE_LIMITS, SceneError, type GlbMetadata, type GlbNodeMetadata, type SceneAsset, type SceneDocument, type SceneNode, type SceneOperation, type Transform, type Vec3 } from './types.js';
import { validateDocument, validateTransform, valuesEqual } from './document.js';

type Json = Record<string, unknown>;
function reject(message: string, code = 'unsupported_glb'): never { throw new SceneError(code, message); }
function record(v: unknown, label: string): Json { if (!v || typeof v !== 'object' || Array.isArray(v)) reject(`${label} must be an object`, 'invalid_glb'); return v as Json; }
function list(v: unknown, label: string): unknown[] { if (!Array.isArray(v)) reject(`${label} must be an array`, 'invalid_glb'); return v as unknown[]; }
function int(v: unknown, label: string, min = 0): number { if (!Number.isSafeInteger(v) || (v as number) < min) reject(`${label} must be an integer >= ${min}`, 'invalid_glb'); return v as number; }
function finiteArray(v: unknown, n: number, label: string): number[] { const a = list(v, label); if (a.length !== n || a.some(x => typeof x !== 'number' || !Number.isFinite(x))) reject(`${label} must contain ${n} finite numbers`, 'invalid_glb'); return a as number[]; }
function at(items: unknown[], index: unknown, label: string): Json { const i = int(index, label); if (i >= items.length) reject(`${label} is out of bounds`, 'invalid_glb'); return record(items[i], label); }
function inspectUnsupported(value: unknown, depth = 0): void {
  if (depth > 64) reject('GLB JSON is too deeply nested', 'budget_exceeded');
  if (typeof value === 'number' && !Number.isFinite(value)) reject('GLB contains a non-finite number', 'invalid_glb');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'extensions' && child && Object.keys(record(child, 'extensions')).length) || (key === 'extensionsRequired' || key === 'extensionsUsed') && list(child, key).length) reject('GLB extensions are not supported by the core PBR import profile');
    if (key === 'uri') reject('All GLB buffers and images must be embedded; URI resources are forbidden');
    inspectUnsupported(child, depth + 1);
  }
}
export function parseGlb(bytes: Uint8Array): { json: Json; binary: Uint8Array } {
  if (bytes.byteLength > SCENE_LIMITS.glbBytes) reject('GLB exceeds 8 MiB import budget', 'budget_exceeded');
  if (bytes.byteLength < 20) reject('GLB header is truncated', 'invalid_glb');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.byteLength) reject('Invalid GLB 2.0 header or length', 'invalid_glb');
  let offset = 12, json: Json | undefined, binary = new Uint8Array();
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) reject('Truncated GLB chunk', 'invalid_glb');
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true); offset += 8;
    if (length % 4 || offset + length > bytes.length) reject('Invalid GLB chunk size', 'invalid_glb');
    if (type === 0x4e4f534a && offset === 20 && !json) {
      try { json = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, offset + length))), 'GLB JSON'); }
      catch (e) { if (e instanceof SceneError) throw e; reject('GLB JSON could not be decoded', 'invalid_glb'); }
    } else if (type === 0x004e4942 && json && binary.length === 0) binary = bytes.slice(offset, offset + length);
    else reject('Only one JSON chunk followed by one BIN chunk is supported');
    offset += length;
  }
  if (!json) reject('GLB JSON chunk is missing', 'invalid_glb');
  inspectUnsupported(json);
  const asset = record(json.asset, 'asset'); if (asset.version !== '2.0' || asset.minVersion !== undefined && asset.minVersion !== '2.0') reject('Only glTF 2.0 is supported');
  return { json, binary };
}
function imageSize(bytes: Uint8Array, mime: unknown): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (mime === 'image/png') {
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) reject('Invalid PNG texture', 'invalid_glb');
    return [view.getUint32(16), view.getUint32(20)];
  }
  if (mime === 'image/jpeg') {
    if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) reject('Invalid JPEG texture', 'invalid_glb');
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) reject('Invalid JPEG marker', 'invalid_glb');
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset); if (length < 2 || offset + length > bytes.length) reject('Truncated JPEG', 'invalid_glb');
      if ([0xc0, 0xc1, 0xc2].includes(marker)) { if (length < 8) reject('Invalid JPEG frame', 'invalid_glb'); return [view.getUint16(offset + 5), view.getUint16(offset + 3)]; }
      offset += length;
    }
    reject('JPEG dimensions are unavailable', 'invalid_glb');
  }
  reject('Only embedded PNG and JPEG textures are supported');
}
export function inspectGlb(bytes: Uint8Array, options: { sceneIndex?: number } = {}): GlbMetadata {
  const { json: gltf, binary } = parseGlb(bytes);
  const nodes = list(gltf.nodes ?? [], 'nodes'), scenes = list(gltf.scenes, 'scenes'), meshes = list(gltf.meshes ?? [], 'meshes');
  const accessors = list(gltf.accessors ?? [], 'accessors'), bufferViews = list(gltf.bufferViews ?? [], 'bufferViews');
  const buffers = list(gltf.buffers ?? [], 'buffers'), images = list(gltf.images ?? [], 'images'), textures = list(gltf.textures ?? [], 'textures'), materials = list(gltf.materials ?? [], 'materials');
  if (nodes.length > SCENE_LIMITS.nodes || accessors.length > 5000 || bufferViews.length > 5000) reject('GLB structural budget exceeded', 'budget_exceeded');
  if (scenes.length > SCENE_LIMITS.nodes) reject(`GLB scene count exceeds ${SCENE_LIMITS.nodes}`, 'budget_exceeded');
  if (list(gltf.animations ?? [], 'animations').length || list(gltf.skins ?? [], 'skins').length) reject('Animations and skins are not supported');
  if (buffers.length > 1 || buffers.length === 0 && binary.length) reject('GLB must use a single embedded buffer');
  const bufferLength = buffers.length ? int(record(buffers[0], 'buffer').byteLength, 'buffer.byteLength', 1) : 0;
  if (bufferLength > binary.length || binary.length - bufferLength > 3) reject('Embedded buffer byte length does not match GLB BIN chunk', 'invalid_glb');
  const sliceView = (index: unknown): Uint8Array => {
    const bv = at(bufferViews, index, 'bufferView'), start = int(bv.byteOffset ?? 0, 'bufferView.byteOffset'), length = int(bv.byteLength, 'bufferView.byteLength', 1);
    if (bv.buffer !== 0 || start + length > bufferLength) reject('bufferView is outside embedded buffer', 'invalid_glb');
    return binary.subarray(start, start + length);
  };
  bufferViews.forEach((v, i) => { const bv = record(v, `bufferViews[${i}]`); sliceView(i); if (bv.byteStride !== undefined && (int(bv.byteStride, 'byteStride', 4) > 252 || (bv.byteStride as number) % 4)) reject('Invalid bufferView byteStride', 'invalid_glb'); });
  interface Accessor { count: number; components: number; type: string; componentType: number; normalized: boolean; values: number[]; min?: number[]; max?: number[] }
  const accessorCache = new Map<number, Accessor>(); let decodedScalars = 0;
  const readAccessor = (index: unknown): Accessor => {
    const i = int(index, 'accessor index'); const cached = accessorCache.get(i); if (cached) return cached;
    const a = at(accessors, i, 'accessor'); if (a.sparse !== undefined) reject('Sparse accessors are not supported');
    const count = int(a.count, 'accessor.count', 1); if (count > 600_000) reject('Accessor exceeds geometry budget', 'budget_exceeded');
    const type = String(a.type), components = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as Record<string, number>)[type]; if (!components) reject('Only scalar and vector geometry accessors are supported');
    const componentType = int(a.componentType, 'accessor.componentType');
    if (a.normalized !== undefined && typeof a.normalized !== 'boolean') reject('Accessor normalized must be boolean', 'invalid_glb');
    if (a.normalized === true && ![5120, 5121, 5122, 5123].includes(componentType)) reject('Invalid normalized component type', 'invalid_glb');
    decodedScalars += count * components;
    if (decodedScalars > 4_000_000) reject('Decoded accessor data exceeds import working-memory budget', 'budget_exceeded');
    const sizes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }; const size = sizes[componentType]; if (!size) reject('Unsupported accessor component type');
    const bv = at(bufferViews, a.bufferView, 'accessor.bufferView'), data = sliceView(a.bufferView), start = int(a.byteOffset ?? 0, 'accessor.byteOffset');
    const stride = int(bv.byteStride ?? size * components, 'accessor stride', 1);
    if (stride < size * components || stride % size || start % size || (int(bv.byteOffset ?? 0, 'bufferView.byteOffset') + start) % size || start + (count - 1) * stride + size * components > data.length) reject('Accessor range or alignment is invalid', 'invalid_glb');
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength), values: number[] = [];
    for (let n = 0; n < count; n++) for (let c = 0; c < components; c++) {
      const offset = start + n * stride + c * size;
      const value = componentType === 5126 ? view.getFloat32(offset, true) : componentType === 5125 ? view.getUint32(offset, true) : componentType === 5123 ? view.getUint16(offset, true) : componentType === 5122 ? view.getInt16(offset, true) : componentType === 5121 ? view.getUint8(offset) : view.getInt8(offset);
      if (!Number.isFinite(value)) reject('Geometry contains non-finite coordinates', 'invalid_glb'); values.push(value);
    }
    const min = a.min === undefined ? undefined : finiteArray(a.min, components, 'accessor.min');
    const max = a.max === undefined ? undefined : finiteArray(a.max, components, 'accessor.max');
    if (min && max && min.some((v, i) => v > max[i]!)) reject('Accessor min/max bounds are inverted', 'invalid_glb');
    const result: Accessor = { count, components, type, componentType, values, normalized: a.normalized === true, ...(min ? { min } : {}), ...(max ? { max } : {}) }; accessorCache.set(i, result); return result;
  };
  // All accessor ranges are validated even if the selected scene does not reference them.
  accessors.forEach((_, i) => readAccessor(i));
  let maxTextureDimension = 0;
  const imageBytes = images.map((value, i) => {
    const img = record(value, `images[${i}]`), [w, h] = imageSize(sliceView(img.bufferView), img.mimeType);
    if (!w || !h || Math.max(w, h) > SCENE_LIMITS.textureDimension) reject('Texture dimensions exceed 2048 px', 'budget_exceeded');
    maxTextureDimension = Math.max(maxTextureDimension, w, h); return Math.ceil(w * h * 4 * 4 / 3);
  });
  const samplers = list(gltf.samplers ?? [], 'samplers');
  samplers.forEach(value => {
    const s = record(value, 'sampler');
    if (s.magFilter !== undefined && ![9728, 9729].includes(s.magFilter as number) || s.minFilter !== undefined && ![9728, 9729, 9984, 9985, 9986, 9987].includes(s.minFilter as number)) reject('Invalid texture filter', 'invalid_glb');
    for (const key of ['wrapS', 'wrapT']) if (s[key] !== undefined && ![33071, 33648, 10497].includes(s[key] as number)) reject('Invalid texture wrap mode', 'invalid_glb');
  });
  textures.forEach(value => { const t = record(value, 'texture'); at(images, t.source, 'texture.source'); if (t.sampler !== undefined) at(samplers, t.sampler, 'texture.sampler'); });
  const textureColorSpaces = new Map<number, Set<'srgb' | 'linear'>>();
  const textureInfo = (info: unknown, colorSpace: 'srgb' | 'linear'): void => {
    const t = record(info, 'textureInfo'); at(textures, t.index, 'textureInfo.index'); if ((t.texCoord ?? 0) !== 0) reject('Only TEXCOORD_0 texture coordinates are supported');
    const index = t.index as number, spaces = textureColorSpaces.get(index) ?? new Set<'srgb' | 'linear'>(); spaces.add(colorSpace); textureColorSpaces.set(index, spaces);
  };
  materials.forEach(value => {
    const m = record(value, 'material'), pbr = record(m.pbrMetallicRoughness ?? {}, 'pbrMetallicRoughness');
    if (pbr.baseColorFactor !== undefined && finiteArray(pbr.baseColorFactor, 4, 'baseColorFactor').some(v => v < 0 || v > 1)) reject('Invalid baseColorFactor', 'invalid_glb');
    for (const key of ['metallicFactor', 'roughnessFactor']) if (pbr[key] !== undefined && (typeof pbr[key] !== 'number' || !Number.isFinite(pbr[key]) || (pbr[key] as number) < 0 || (pbr[key] as number) > 1)) reject(`Invalid ${key}`, 'invalid_glb');
    for (const key of ['baseColorTexture', 'metallicRoughnessTexture']) if (pbr[key] !== undefined) textureInfo(pbr[key], key === 'baseColorTexture' ? 'srgb' : 'linear');
    for (const key of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) if (m[key] !== undefined) textureInfo(m[key], key === 'emissiveTexture' ? 'srgb' : 'linear');
    if (m.emissiveFactor !== undefined && finiteArray(m.emissiveFactor, 3, 'emissiveFactor').some(v => v < 0 || v > 1)) reject('Invalid emissiveFactor', 'invalid_glb');
    if (m.alphaMode !== undefined && !['OPAQUE', 'MASK', 'BLEND'].includes(String(m.alphaMode))) reject('Invalid alphaMode', 'invalid_glb');
  });
  // A shared image can occupy several GPU textures when sampler state or color
  // space differs. Normalize defaults so identical texture definitions share
  // one estimate, while different material uses cannot hide extra allocations.
  const imageVariants = images.map(() => new Set<string>());
  textures.forEach((value, index) => {
    const texture = record(value, 'texture'), sampler = texture.sampler === undefined ? {} : at(samplers, texture.sampler, 'texture.sampler');
    for (const colorSpace of textureColorSpaces.get(index) ?? ['linear']) imageVariants[texture.source as number]!.add(JSON.stringify([
      sampler.magFilter ?? 9729, sampler.minFilter ?? 9987, sampler.wrapS ?? 10497, sampler.wrapT ?? 10497, colorSpace,
    ]));
  });
  // Retain at least one conservative RGBA+mipmap estimate for every embedded
  // image, including unused images; non-mipmapped samplers also keep this bound.
  const textureBytes = imageBytes.reduce((sum, bytes, index) => sum + bytes * Math.max(1, imageVariants[index]!.size), 0);
  if (textureBytes > SCENE_LIMITS.textureBytes) reject('Decoded textures exceed 64 MiB', 'budget_exceeded');
  let uniqueMeshTriangles = 0;
  const meshMetadata = meshes.map(value => {
    const mesh = record(value, 'mesh'); if (mesh.weights !== undefined) reject('Morph targets are not supported');
    let triangles = 0; const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    const primitives = list(mesh.primitives, 'mesh.primitives'); if (!primitives.length) reject('Mesh has no primitives', 'invalid_glb');
    if (primitives.length > 1000) reject('Mesh primitive count exceeds import budget', 'budget_exceeded');
    for (const value of primitives) {
      const p = record(value, 'primitive'); if (p.targets !== undefined || (p.mode ?? 4) !== 4) reject('Only static triangle primitives are supported');
      if (p.material !== undefined) at(materials, p.material, 'primitive.material');
      const attributes = record(p.attributes, 'attributes'), positions = readAccessor(attributes.POSITION);
      if (positions.type !== 'VEC3' || positions.componentType !== 5126 || positions.normalized) reject('POSITION must be float VEC3', 'invalid_glb');
      if (!positions.min || !positions.max) reject('POSITION accessor requires min and max bounds', 'invalid_glb');
      for (const [name, index] of Object.entries(attributes)) {
        if (!['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'COLOR_0'].includes(name)) reject(`Unsupported geometry attribute ${name}`);
        const attribute = readAccessor(index);
        if (attribute.count !== positions.count) reject('Vertex attribute counts differ', 'invalid_glb');
        if (name === 'NORMAL' && (attribute.type !== 'VEC3' || attribute.componentType !== 5126) || name === 'TANGENT' && (attribute.type !== 'VEC4' || attribute.componentType !== 5126)) reject(`Invalid ${name} accessor`, 'invalid_glb');
        if (name === 'TEXCOORD_0' || name === 'COLOR_0') {
          const shapeValid = name === 'TEXCOORD_0' ? attribute.type === 'VEC2' : ['VEC3', 'VEC4'].includes(attribute.type);
          const encodingValid = attribute.componentType === 5126 || [5121, 5123].includes(attribute.componentType) && attribute.normalized;
          if (!shapeValid || !encodingValid) reject(`Invalid ${name} accessor`, 'invalid_glb');
        }
      }
      const actualMin = [Infinity, Infinity, Infinity], actualMax = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.values.length; i++) { const axis = i % 3; actualMin[axis] = Math.min(actualMin[axis]!, positions.values[i]!); actualMax[axis] = Math.max(actualMax[axis]!, positions.values[i]!); }
      for (let axis = 0; axis < 3; axis++) if (Math.abs(positions.min[axis]! - actualMin[axis]!) > 1e-6 * Math.max(1, Math.abs(actualMin[axis]!)) || Math.abs(positions.max[axis]! - actualMax[axis]!) > 1e-6 * Math.max(1, Math.abs(actualMax[axis]!))) reject('POSITION bounds do not match actual vertex coordinates', 'invalid_glb');
      for (let i = 0; i < positions.values.length; i += 3) for (let j = 0; j < 3; j++) { min[j] = Math.min(min[j]!, positions.values[i + j]!); max[j] = Math.max(max[j]!, positions.values[i + j]!); }
      if (p.indices === undefined) { if (positions.count % 3) reject('Unindexed triangle count is invalid', 'invalid_glb'); triangles += positions.count / 3; }
      else {
        const indices = readAccessor(p.indices), indexAccessor = at(accessors, p.indices, 'indices accessor');
        if (indices.type !== 'SCALAR' || indices.normalized || ![5121, 5123, 5125].includes(indices.componentType) || indices.count % 3 || indices.values.some(i => i >= positions.count) || at(bufferViews, indexAccessor.bufferView, 'indices bufferView').byteStride !== undefined) reject('Triangle indices are invalid', 'invalid_glb'); triangles += indices.count / 3;
      }
      if (triangles > SCENE_LIMITS.triangles) reject('Mesh exceeds triangle budget', 'budget_exceeded');
    }
    uniqueMeshTriangles += triangles;
    if (uniqueMeshTriangles > SCENE_LIMITS.triangles) reject('GLB mesh geometry exceeds triangle budget', 'budget_exceeded');
    return { triangleCount: triangles, bounds: { min, max } };
  });
  const sceneIndex = options.sceneIndex ?? (gltf.scene === undefined ? scenes.length === 1 ? 0 : reject('GLB has multiple scenes. Choose sceneIndex explicitly.', 'scene_selection_required') : int(gltf.scene, 'scene'));
  at(scenes, sceneIndex, 'scene');
  const metadataNodes: GlbNodeMetadata[] = [];
  const nodeTransform = (n: Json): Transform => {
    if (n.matrix !== undefined) {
      if (n.translation !== undefined || n.rotation !== undefined || n.scale !== undefined) reject('Node cannot contain both matrix and TRS', 'invalid_glb');
      return matrixTransform(finiteArray(n.matrix, 16, 'node.matrix'));
    }
    const result: Transform = { position: finiteArray(n.translation ?? [0, 0, 0], 3, 'node.translation') as Vec3, rotation: finiteArray(n.rotation ?? [0, 0, 0, 1], 4, 'node.rotation') as Transform['rotation'], scale: finiteArray(n.scale ?? [1, 1, 1], 3, 'node.scale') as Vec3 };
    if (result.scale.some(v => v <= 0)) reject('Mirrored or zero scales are unsupported'); validateTransform(result); return result;
  };
  nodes.forEach(value => { const n = record(value, 'node'); if (n.skin !== undefined || n.weights !== undefined || n.camera !== undefined) reject('Skinned, morphed and camera nodes are unsupported'); nodeTransform(n); if (n.mesh !== undefined) at(meshes, n.mesh, 'node.mesh'); });
  // GLTFLoader loads every scene before resolving parseAsync, including scenes
  // not selected for import. Count repeated trees again: each scene allocates a
  // group and schedules/traverses its nodes even when node dependencies are cached.
  let expandedNodes = 0;
  scenes.forEach((value, index) => {
    const scene = record(value, 'scene'), visited = new Set<number>();
    const traverse = (nodeIndex: unknown, parentNodeIndex: number | null): void => {
      if (++expandedNodes > SCENE_LIMITS.nodes) reject(`GLB scene node expansion exceeds ${SCENE_LIMITS.nodes}`, 'budget_exceeded');
      const i = int(nodeIndex, 'node index'); if (visited.has(i)) reject('GLB scene contains cycles or multiple parents', 'invalid_glb'); visited.add(i);
      const n = at(nodes, i, 'node'), meshIndex = n.mesh === undefined ? undefined : int(n.mesh, 'node.mesh'), meta = meshIndex === undefined ? undefined : meshMetadata[meshIndex];
      if (index === sceneIndex) metadataNodes.push({ nodeIndex: i, parentNodeIndex, name: typeof n.name === 'string' ? n.name.slice(0, 256) : `Node ${i}`, transform: nodeTransform(n), triangleCount: meta?.triangleCount ?? 0, ...(meshIndex === undefined ? {} : { meshIndex }), ...(meta ? { bounds: meta.bounds } : {}) });
      for (const child of list(n.children ?? [], 'node.children')) traverse(child, i);
    };
    for (const root of list(scene.nodes ?? [], 'scene.nodes')) traverse(root, null);
  });
  if (!metadataNodes.length) reject('Selected GLB scene is empty', 'invalid_glb');
  const triangleCount = metadataNodes.reduce((n, node) => n + node.triangleCount, 0);
  if (triangleCount > SCENE_LIMITS.triangles) reject('GLB exceeds 200,000 triangles', 'budget_exceeded');
  return { version: 1, sceneIndex, nodes: metadataNodes, triangleCount, textureBytes, maxTextureDimension };
}
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('');
}
export async function createAssetImport(bytes: Uint8Array, name: string, options: { sceneIndex?: number; parentId?: string | null } = {}): Promise<{ operation: Extract<SceneOperation, { type: 'importAsset' }>; assetId: string; instanceId: string; bytes: Uint8Array }> {
  const metadata = inspectGlb(bytes, options), assetId = newId(), instanceId = newId();
  const asset: SceneAsset = { name: name.slice(0, 256), sha256: await sha256(bytes), blob: null, byteLength: bytes.length, contentType: 'model/gltf-binary', metadata };
  const nodes: Record<string, SceneNode> = { [instanceId]: { name: asset.name, kind: 'asset-instance', assetId, parentId: options.parentId ?? null, order: 0, visible: true, locked: false, transform: identityTransform() } };
  const ids = new Map(metadata.nodes.map(n => [n.nodeIndex, newId()]));
  metadata.nodes.forEach((n, order) => { nodes[ids.get(n.nodeIndex)!] = { name: n.name, kind: 'asset-node', instanceId, sourceNodeIndex: n.nodeIndex, parentId: n.parentNodeIndex === null ? instanceId : ids.get(n.parentNodeIndex)!, order, visible: true, locked: false, transform: n.transform }; });
  return { operation: { type: 'importAsset', assetId, asset, nodes }, assetId, instanceId, bytes: bytes.slice() };
}
/** Metadata is untrusted until bound to the immutable bytes; call at Host/Operator load boundaries. */
export async function verifyAssetBytes(asset: SceneAsset, bytes: Uint8Array): Promise<void> {
  if (asset.byteLength !== bytes.length || await sha256(bytes) !== asset.sha256) throw new SceneError('asset_integrity', 'Asset bytes do not match content reference');
  const actual = inspectGlb(bytes, { sceneIndex: asset.metadata.sceneIndex });
  if (!valuesEqual(actual, asset.metadata)) throw new SceneError('asset_metadata', 'Asset metadata does not match verified GLB content');
}
export async function verifyDocumentAssets(doc: SceneDocument, read: (reference: ArtifactResourceRef) => Promise<Uint8Array>): Promise<void> {
  // The host checks project/revision ownership before resolving each reference.
  // Core validation never turns the existence of a hash into read authorization.
  validateDocument(doc);
  const bytes = new Map<string, Uint8Array>();
  for (const asset of Object.values(doc.scene.assets)) {
    if (asset.blob === null) throw new SceneError('pending_asset', 'Cannot read an asset without a stored resource reference');
    const hash = asset.blob.hash;
    if (!bytes.has(hash)) bytes.set(hash, await read(asset.blob));
    await verifyAssetBytes(asset, bytes.get(hash)!);
  }
}
