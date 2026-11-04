import { APPEARANCE_PRESETS, resolveAppearanceMaterial, type AppearanceMaterialInput, type ResolvedAppearanceMaterial } from './appearance.js';
import { validateTransform } from './document.js';
import { inspectGlb } from './glb.js';
import { objectSchema, type Schema } from './schema.js';
import { SceneError, SCENE_LIMITS, type Quaternion, type Vec3 } from './types.js';
import { qualityGeometry, qualityTriangleBudget, validateQualityGeometry, type QualityGeometry } from './quality-geometry.js';
import { qualityTextures, type QualityTextureSet, type SurfaceTexture } from './quality-textures.js';

export type { QualityGeometry } from './quality-geometry.js';
export { qualityTriangleBudget } from './quality-geometry.js';
export const QUALITY_ASSET_LIMITS = Object.freeze({ parts: 32, materials: 8, triangles: 50_000, profilePoints: 32, pathPoints: 16 });
const coordinate: Schema = { type: 'number', minimum: -1000, maximum: 1000 };
const shapeCoordinate: Schema = { type: 'number', minimum: -500, maximum: 500 };
const array = (items: Schema, minimum: number, maximum = minimum): Schema => ({ type: 'array', items, minItems: minimum, maxItems: maximum });
const name: Schema = { type: 'string', minLength: 1, maxLength: 256 };
const key: Schema = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const scalar: Schema = { type: 'number', minimum: 0, maximum: 1 };
const geometrySchema: Schema = { oneOf: [
  objectSchema({ type: { const: 'rounded-box' }, size: array({ type: 'number', minimum: 0.0001, maximum: 1000 }, 3), radius: { type: 'number', minimum: 0.000001, maximum: 500 } }),
  objectSchema({ type: { const: 'sphere' }, radius: { type: 'number', minimum: 0.00005, maximum: 500 } }),
  objectSchema({ type: { const: 'lathe' }, profile: { ...array(array(shapeCoordinate, 2), 3, QUALITY_ASSET_LIMITS.profilePoints), description: 'Simple closed radial/Y contour in metres, [radius from 0 to 500, height from -500 to 500]. Closing edge is implicit; do not repeat the first point. Include wall thickness in the contour for hollow vessels. Horizontal faces receive continuous planar UVs.' } }),
  objectSchema({ type: { const: 'tube' }, path: { ...array(array(shapeCoordinate, 3), 2, QUALITY_ASSET_LIMITS.pathPoints), description: 'Ordered control points for a smooth, open tube centreline in metres. Ends are capped; intersections and tight foldovers are rejected.' }, radius: { type: 'number', minimum: 0.00005, maximum: 500 } }),
] };
export const QUALITY_OBJECT_SCHEMA: Schema = objectSchema({
  name,
  parts: array(objectSchema({
    key, name, geometry: geometrySchema,
    material: objectSchema({ preset: { type: 'string', enum: Object.keys(APPEARANCE_PRESETS) }, baseColor: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, roughness: scalar, metalness: scalar }, ['preset']),
    position: array(coordinate, 3), rotation: array({ type: 'number', minimum: -1, maximum: 1 }, 4),
  }, ['key', 'geometry', 'material']), 1, QUALITY_ASSET_LIMITS.parts),
});

export interface QualityPart {
  key: string; name?: string; geometry: QualityGeometry; material: AppearanceMaterialInput; position?: Vec3; rotation?: Quaternion;
}
export interface QualityObjectRecipe { name: string; parts: QualityPart[] }
export interface CompiledQualityAsset { bytes: Uint8Array; partNodeIndices: Record<string, number> }
interface ValidPart { key: string; name: string; geometry: QualityGeometry; material: ResolvedAppearanceMaterial; position: Vec3; rotation: Quaternion }
const fail = (message: string): never => { throw new SceneError('invalid_quality_asset', message); };
function structured(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Quality asset input must be a structured object');
  const source = raw as Record<string, unknown>;
  if (Object.keys(source).some(key => !keys.includes(key))) fail('Quality asset input contains an unsupported field');
  return source;
}
function label(raw: unknown): string { if (typeof raw !== 'string' || !raw.trim() || raw.length > 256) fail('Asset and part names require 1–256 nonblank characters'); return raw as string; }
function finiteVector(raw: unknown, count: number, bound: number): number[] {
  if (!Array.isArray(raw) || raw.length !== count || raw.some(value => typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > bound)) fail(`Expected ${count} finite coordinates within ±${bound}`);
  return [...raw as number[]];
}
function validateRecipe(input: unknown): { name: string; parts: ValidPart[] } {
  const recipe = structured(input, ['name', 'parts']);
  const assetName = label(recipe.name);
  if (!Array.isArray(recipe.parts) || recipe.parts.length < 1 || recipe.parts.length > QUALITY_ASSET_LIMITS.parts) fail(`Quality assets require 1–${QUALITY_ASSET_LIMITS.parts} named parts`);
  const keys = new Set<string>(), materials = new Set<string>(); let triangles = 0;
  const parts = (recipe.parts as unknown[]).map(raw => {
    const source = structured(raw, ['key', 'name', 'geometry', 'material', 'position', 'rotation']);
    if (typeof source.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(source.key) || keys.has(source.key)) fail('Part keys must be unique short identifiers beginning with a letter');
    const partKey = source.key as string; keys.add(partKey);
    const partName = source.name === undefined ? partKey : label(source.name), geometry = validateQualityGeometry(source.geometry), material = resolveAppearanceMaterial(source.material);
    const position = source.position === undefined ? [0, 0, 0] as Vec3 : finiteVector(source.position, 3, 1000) as Vec3;
    const rotation = source.rotation === undefined ? [0, 0, 0, 1] as Quaternion : finiteVector(source.rotation, 4, 1) as Quaternion;
    validateTransform({ position, rotation, scale: [1, 1, 1] });
    triangles += qualityTriangleBudget(geometry); materials.add(JSON.stringify(material));
    if (triangles > QUALITY_ASSET_LIMITS.triangles) throw new SceneError('budget_exceeded', `Quality geometry exceeds the ${QUALITY_ASSET_LIMITS.triangles} triangle allocation budget; split the object into smaller bounded assets`);
    if (materials.size > QUALITY_ASSET_LIMITS.materials) throw new SceneError('budget_exceeded', `Quality assets allow at most ${QUALITY_ASSET_LIMITS.materials} distinct materials`);
    return { key: partKey, name: partName, geometry, material, position, rotation };
  });
  return { name: assetName, parts };
}

type Json = Record<string, unknown>;
const linear = (channel: number): number => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
function color(value: string): number[] { return [1, 3, 5].map(offset => linear(parseInt(value.slice(offset, offset + 2), 16) / 255)); }

/**
 * Compile a bounded declarative recipe to an ordinary, self-contained core-PBR
 * GLB. Meshes, UVs and maps are real authored asset bytes, so every View/export
 * consumes the same geometry. No renderer-only replacements or executable input.
 */
export function compileQualityAsset(input: unknown): CompiledQualityAsset {
  const recipe = validateRecipe(input), chunks: Uint8Array[] = [], views: Json[] = [], accessors: Json[] = [], images: Json[] = [], textures: Json[] = [], materials: Json[] = [], meshes: Json[] = [];
  const nodes: Json[] = [{ name: recipe.name, children: recipe.parts.map((_, index) => index + 1) }], partNodeIndices: Record<string, number> = Object.create(null);
  let byteLength = 0;
  const bufferView = (bytes: Uint8Array, target?: number): number => {
    const padding = (4 - byteLength % 4) % 4;
    if (byteLength + padding + bytes.length > SCENE_LIMITS.glbBytes) throw new SceneError('budget_exceeded', 'Quality asset binary exceeds the GLB byte budget');
    if (padding) { chunks.push(new Uint8Array(padding)); byteLength += padding; }
    const index = views.length; views.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, ...(target === undefined ? {} : { target }) });
    chunks.push(bytes); byteLength += bytes.length; return index;
  };
  const accessor = (values: number[], components: 1 | 2 | 3, indices = false, bounds = false): number => {
    const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer), min = Array(components).fill(Infinity) as number[], max = Array(components).fill(-Infinity) as number[];
    values.forEach((value, index) => {
      if (indices) view.setUint32(index * 4, value, true); else view.setFloat32(index * 4, value, true);
      const stored = indices ? value : view.getFloat32(index * 4, true), axis = index % components;
      if (!Number.isFinite(stored)) fail('Geometry cannot be represented in finite Float32 coordinates');
      min[axis] = Math.min(min[axis]!, stored); max[axis] = Math.max(max[axis]!, stored);
    });
    const index = accessors.length; accessors.push({ bufferView: bufferView(bytes, indices ? 34963 : 34962), componentType: indices ? 5125 : 5126, count: values.length / components, type: components === 1 ? 'SCALAR' : `VEC${components}`, ...(bounds ? { min, max } : {}) }); return index;
  };
  const textureIndices = new Map<SurfaceTexture, { baseColor: number; normal: number; roughness: number }>();
  const addTexture = (name: string, bytes: Uint8Array): number => {
    const index = textures.length; textures.push({ sampler: 0, source: images.length }); images.push({ name, mimeType: 'image/png', bufferView: bufferView(bytes) }); return index;
  };
  const mapsFor = (kind: SurfaceTexture) => {
    let indices = textureIndices.get(kind);
    if (!indices) {
      const encoded: QualityTextureSet = qualityTextures(kind);
      indices = { baseColor: addTexture(`${kind} color`, encoded.baseColor), normal: addTexture(`${kind} normal`, encoded.normal), roughness: addTexture(`${kind} roughness`, encoded.roughness) };
      textureIndices.set(kind, indices);
    }
    return indices;
  };
  const materialIndices = new Map<string, number>();
  for (const part of recipe.parts) {
    const materialKey = JSON.stringify(part.material); let materialIndex = materialIndices.get(materialKey);
    if (materialIndex === undefined) {
      materialIndex = materials.length; materialIndices.set(materialKey, materialIndex);
      const maps = part.material.texture === 'none' ? undefined : mapsFor(part.material.texture);
      materials.push({ name: part.material.name, pbrMetallicRoughness: {
        baseColorFactor: [...color(part.material.baseColor), 1], roughnessFactor: part.material.roughness, metallicFactor: part.material.metalness,
        ...(maps ? { baseColorTexture: { index: maps.baseColor }, metallicRoughnessTexture: { index: maps.roughness } } : {}),
      }, ...(maps ? { normalTexture: { index: maps.normal } } : {}) });
    }
    const geometry = qualityGeometry(part.geometry, part.material.textureScale), attributes = { POSITION: accessor(geometry.positions, 3, false, true), NORMAL: accessor(geometry.normals, 3), TEXCOORD_0: accessor(geometry.uvs, 2) };
    const meshIndex = meshes.length; meshes.push({ name: part.name, primitives: [{ attributes, indices: accessor(geometry.indices, 1, true), material: materialIndex }] });
    partNodeIndices[part.key] = nodes.length; nodes.push({ name: part.name, mesh: meshIndex, translation: part.position, rotation: part.rotation, scale: [1, 1, 1] });
  }
  const content: Json = { asset: { version: '2.0', generator: 'Scene quality compiler 1' }, scene: 0, scenes: [{ name: recipe.name, nodes: [0] }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength }],
    ...(images.length ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }] } : {}),
  };
  const json = new TextEncoder().encode(JSON.stringify(content)), jsonLength = Math.ceil(json.length / 4) * 4, binaryLength = Math.ceil(byteLength / 4) * 4, total = 28 + jsonLength + binaryLength;
  if (total > SCENE_LIMITS.glbBytes) throw new SceneError('budget_exceeded', 'Quality asset exceeds the complete 8 MiB GLB budget');
  const bytes = new Uint8Array(total), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true); view.setUint32(16, 0x4e4f534a, true); bytes.fill(32, 20, 20 + jsonLength); bytes.set(json, 20);
  view.setUint32(20 + jsonLength, binaryLength, true); view.setUint32(24 + jsonLength, 0x004e4942, true);
  let offset = 28 + jsonLength; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const metadata = inspectGlb(bytes);
  if (metadata.triangleCount > QUALITY_ASSET_LIMITS.triangles) throw new SceneError('budget_exceeded', 'Generated geometry exceeded its declared quality budget');
  return { bytes, partNodeIndices };
}
