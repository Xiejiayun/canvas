import { SceneError, SCENE_LIMITS, SCENE_NODE_LOCATION } from './types.js';

export type Schema = Record<string, unknown>;
const number: Schema = { type: 'number' };
const positive: Schema = { type: 'number', exclusiveMinimum: 0 };
const nonnegative: Schema = { type: 'number', minimum: 0 };
const integer: Schema = { type: 'integer', minimum: 0 };
const text: Schema = { type: 'string', maxLength: 256 };
const color: Schema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const id: Schema = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' };
const nullableId = { anyOf: [id, { type: 'null' }] };
const array = (items: Schema, minItems: number = 0, maxItems: number = SCENE_LIMITS.nodes): Schema => ({ type: 'array', items, minItems, maxItems });
export const objectSchema = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: 'object', properties, required, additionalProperties: false });
const map = (values: Schema, keys: Schema = id, maxProperties: number = SCENE_LIMITS.nodes): Schema => ({ type: 'object', propertyNames: keys, additionalProperties: values, maxProperties });
export const vec3Schema = array(number, 3, 3);
export const transformSchema = objectSchema({ position: vec3Schema, rotation: array(number, 4, 4), scale: array(positive, 3, 3) });
export const geometrySchema: Schema = { oneOf: [
  objectSchema({ type: { const: 'box' }, width: positive, height: positive, depth: positive }),
  objectSchema({ type: { const: 'sphere' }, radius: positive }),
  objectSchema({ type: { const: 'cylinder' }, radiusTop: nonnegative, radiusBottom: nonnegative, height: positive }),
  objectSchema({ type: { const: 'plane' }, width: positive, height: positive }),
] };
const materialProperties = { baseColor: color, roughness: { type: 'number', minimum: 0, maximum: 1 }, metalness: { type: 'number', minimum: 0, maximum: 1 } };
export const materialSchema = objectSchema({ name: text, type: { const: 'standard' }, ...materialProperties });
const materialPatchSchema = { ...objectSchema(materialProperties, []), minProperties: 1 };
export const lightSchema = objectSchema({ type: { enum: ['point', 'directional', 'spot'] }, color, intensityCandela: nonnegative, distance: nonnegative, castShadow: { type: 'boolean' }, angle: { type: 'number', exclusiveMinimum: 0, maximum: Math.PI / 2 } }, ['type', 'color', 'intensityCandela', 'distance']);
const baseProperties = { name: text, parentId: nullableId, order: integer, visible: { type: 'boolean' }, locked: { type: 'boolean' }, transform: transformSchema };
const nodeVariant = (kind: string, extra: Record<string, Schema> = {}, optional: string[] = []): Schema => {
  const p = { ...baseProperties, kind: { const: kind }, ...extra };
  return objectSchema(p, Object.keys(p).filter(k => !optional.includes(k)));
};
export const nodeSchema: Schema = { oneOf: [
  nodeVariant('group'), nodeVariant('primitive', { geometry: geometrySchema, materialId: id }), nodeVariant('light', { light: lightSchema }),
  nodeVariant('asset-instance', { assetId: id }), nodeVariant('asset-node', { instanceId: id, sourceNodeIndex: integer, materialOverride: materialPatchSchema }, ['materialOverride']),
] };
export const viewSchema = objectSchema({ name: text, projection: { const: 'perspective' }, position: vec3Schema, target: vec3Schema, fovDegrees: { type: 'number', exclusiveMinimum: 1, exclusiveMaximum: 179 } });
export const environmentSchema = objectSchema({ background: color, ambientIntensity: { ...nonnegative, maximum: 100 }, exposure: { ...positive, maximum: 100 } });
const metadataNode = objectSchema({ nodeIndex: integer, parentNodeIndex: { anyOf: [integer, { type: 'null' }] }, name: text, transform: transformSchema, triangleCount: integer, meshIndex: integer, bounds: objectSchema({ min: vec3Schema, max: vec3Schema }) }, ['nodeIndex', 'parentNodeIndex', 'name', 'transform', 'triangleCount']);
export const assetMetadataSchema = objectSchema({ version: { const: 1 }, sceneIndex: integer, nodes: array(metadataNode, 1), triangleCount: { ...integer, maximum: SCENE_LIMITS.triangles }, textureBytes: { ...integer, maximum: SCENE_LIMITS.textureBytes }, maxTextureDimension: { ...integer, maximum: SCENE_LIMITS.textureDimension } });
const blobSchema: Schema = objectSchema({
  kind: { const: 'canvas-resource' },
  hash: { type: 'string', pattern: '^sha256:[0-9a-f]{64}$' },
  mediaType: { const: 'model/gltf-binary' },
  sizeBytes: { type: 'integer', minimum: 20, maximum: SCENE_LIMITS.glbBytes },
});
const assetProperties = { name: text, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, contentType: { const: 'model/gltf-binary' }, byteLength: { type: 'integer', minimum: 20, maximum: SCENE_LIMITS.glbBytes }, metadata: assetMetadataSchema };
export const assetSchema = objectSchema({ ...assetProperties, blob: blobSchema });
const draftAssetSchema = objectSchema({ ...assetProperties, blob: { anyOf: [blobSchema, { type: 'null' }] } });
const viewIdSchema: Schema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' };
const documentSchema = (asset: Schema) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...objectSchema({ format: { const: 'scene-document' }, version: { const: 1 }, scene: objectSchema({
    unit: { const: 'meter' }, upAxis: { const: 'Y' }, nodes: map(nodeSchema), materials: map(materialSchema, id, 2000), assets: map(asset), views: { ...map(viewSchema, viewIdSchema, 64), required: ['default'] }, environment: environmentSchema,
    retiredNodeIds: { ...array(id, 0, 10000), uniqueItems: true },
  }) }),
});
export const sceneSnapshotSchema: Schema = documentSchema(assetSchema);
/** Local editing accepts unuploaded assets. This schema is never registered as the snapshot contract. */
export const sceneDocumentSchema: Schema = documentSchema(draftAssetSchema);
export const sceneLocationSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...objectSchema({ locationType: { const: SCENE_NODE_LOCATION }, payload: objectSchema({ nodeId: id, localPoint: vec3Schema, view: viewSchema }, ['nodeId']) }),
} as Schema;
const ids = { ...array(id, 1), uniqueItems: true };
const operation = (type: string, fields: Record<string, Schema>, optional: string[] = []): Schema => {
  const p = { type: { const: type }, ...fields }; return objectSchema(p, Object.keys(p).filter(k => !optional.includes(k)));
};
const operationVariants = [
  operation('createNode', { id, node: nodeSchema, material: materialSchema }, ['material']),
  operation('setTransform', { id, transform: { ...transformSchema, required: [], minProperties: 1 } }),
  operation('translate', { id, delta: vec3Schema, space: { enum: ['world', 'local'] } }),
  operation('updateNode', { id, patch: { ...objectSchema({ name: text, visible: { type: 'boolean' }, locked: { type: 'boolean' } }, []), minProperties: 1 } }),
  operation('setGeometry', { id, geometry: geometrySchema }), operation('setMaterial', { ids, patch: materialPatchSchema }),
  operation('updateSharedMaterial', { materialId: id, patch: materialPatchSchema }), operation('setLight', { id, light: lightSchema }),
  operation('duplicate', { ids }), operation('group', { ids, name: text, id }, ['id']), operation('reparent', { ids, parentId: nullableId }), operation('delete', { ids }),
  operation('saveView', { id: viewIdSchema, view: viewSchema }), operation('setEnvironment', { patch: { ...environmentSchema, required: [], minProperties: 1 } }),
];
/** Model tools cannot fabricate asset references; import is a separately verified binary path. */
export const sceneOperationSchema: Schema = { oneOf: operationVariants };
export const sceneOperationsSchema: Schema = array(sceneOperationSchema, 1, SCENE_LIMITS.operations);
export const allOperationsSchema: Schema = array({ oneOf: [...operationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);

/** Small, non-code-generating interpreter for the exact schema subset above; safe in Workers. */
export function validateSchema(value: unknown, schema: Schema, path = '$'): void {
  const fail = (message: string): never => { throw new SceneError('invalid_document', message, path); };
  if ('const' in schema && value !== schema.const) fail(`Expected ${String(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) fail('Value is not supported');
  const variants = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
  if (variants) {
    let matches = 0; let reason = '';
    for (const variant of variants) try { validateSchema(value, variant, path); matches++; } catch (e) { if (e instanceof SceneError) reason = e.message; else throw e; }
    if (schema.oneOf ? matches !== 1 : matches === 0) fail(`Unsupported structure (${reason})`);
  }
  if (schema.type === 'null') { if (value !== null) fail('Expected null'); }
  if (schema.type === 'boolean') { if (typeof value !== 'boolean') fail('Expected boolean'); }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail('Expected finite number');
    const n = value as number;
    if (schema.type === 'integer' && !Number.isSafeInteger(n)) fail('Expected safe integer');
    for (const [key, bad] of [['minimum', (b: number) => n < b], ['maximum', (b: number) => n > b], ['exclusiveMinimum', (b: number) => n <= b], ['exclusiveMaximum', (b: number) => n >= b]] as const) if (typeof schema[key] === 'number' && bad(schema[key])) fail(`Number violates ${key} ${schema[key]}`);
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') fail('Expected string'); const s = value as string;
    if (typeof schema.minLength === 'number' && [...s].length < schema.minLength || typeof schema.maxLength === 'number' && [...s].length > schema.maxLength) fail('String length is out of bounds');
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(s)) fail('String format is invalid');
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('Expected array'); const a = value as unknown[];
    if (typeof schema.minItems === 'number' && a.length < schema.minItems || typeof schema.maxItems === 'number' && a.length > schema.maxItems) fail('Array length is out of bounds');
    if (schema.uniqueItems && new Set(a.map(v => JSON.stringify(v))).size !== a.length) fail('Array contains duplicates');
    a.forEach((v, i) => validateSchema(v, schema.items as Schema, `${path}[${i}]`));
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected object');
    const proto = Object.getPrototypeOf(value); if (proto !== Object.prototype && proto !== null) fail('Expected plain object');
    const obj = value as Record<string, unknown>, keys = Object.keys(obj), props = (schema.properties ?? {}) as Record<string, Schema>;
    if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties || typeof schema.minProperties === 'number' && keys.length < schema.minProperties) fail('Object property count is out of bounds');
    for (const key of (schema.required ?? []) as string[]) if (!Object.hasOwn(obj, key)) fail(`Missing ${key}`);
    for (const key of keys) {
      if (schema.propertyNames) validateSchema(key, schema.propertyNames as Schema, `${path}.[key]`);
      if (Object.hasOwn(props, key)) validateSchema(obj[key], props[key]!, `${path}.${key}`);
      else if (schema.additionalProperties === false) fail(`Unknown field ${key}`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') validateSchema(obj[key], schema.additionalProperties as Schema, `${path}.${key}`);
    }
  }
}
