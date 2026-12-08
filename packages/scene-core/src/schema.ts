import { SceneError, SCENE_LIMITS, SCENE_NODE_LOCATION, SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, SCENE_REVOLVE_LIMITS, SCENE_CONSTRAINT_LIMITS, SCENE_COMPONENT_LIMITS, SCENE_ASSEMBLY_LIMITS, SCENE_MECHANISM_LIMITS, SCENE_SPACE_LIMITS } from './types.js';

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
export const orthographicViewSchema = objectSchema({
  name: text, projection: { const: 'orthographic' }, orientation: { enum: ['top', 'front', 'right'] }, target: vec3Schema,
  distance: { type: 'number', minimum: SCENE_SPACE_LIMITS.minViewExtent, maximum: SCENE_SPACE_LIMITS.maxViewExtent },
  verticalSpan: { type: 'number', minimum: SCENE_SPACE_LIMITS.minViewExtent, maximum: SCENE_SPACE_LIMITS.maxViewExtent },
});
export const anySavedViewSchema: Schema = { oneOf: [viewSchema, orthographicViewSchema] };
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
export const sceneSnapshotSchema = documentSchema(assetSchema) as Schema;
/** Local editing accepts unuploaded assets. This schema is never registered as the snapshot contract. */
export const sceneDocumentSchema: Schema = documentSchema(draftAssetSchema);
export const parameterExpressionSchema: Schema = array({ oneOf: [
  objectSchema({ type: { const: 'literal' }, value: number, unit: { enum: ['mm', 'cm', 'm', 'scalar'] } }),
  objectSchema({ type: { const: 'parameter' }, id }),
  objectSchema({ type: { enum: ['add', 'subtract', 'multiply', 'divide'] }, left: integer, right: integer }),
] }, 1, SCENE_PARAMETER_LIMITS.terms);
export const lengthParameterSchema: Schema = objectSchema({ name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$', minLength: 1, maxLength: 64 }, expression: parameterExpressionSchema });
export const boxDimensionsSchema: Schema = objectSchema({ width: parameterExpressionSchema, height: parameterExpressionSchema, depth: parameterExpressionSchema });
export const prototypeNodeSchema: Schema = { oneOf: [...nodeSchema.oneOf as Schema[], nodeVariant('parametric-box', { dimensions: boxDimensionsSchema, materialId: id })] };
const prototypeSchema = (asset: Schema) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...objectSchema({ format: { const: 'scene-document' }, version: { const: 2 }, algorithmVersion: { const: 1 }, scene: objectSchema({
    unit: { const: 'meter' }, upAxis: { const: 'Y' }, nodes: map(prototypeNodeSchema), materials: map(materialSchema, id, 2000), assets: map(asset), views: { ...map(viewSchema, viewIdSchema, 64), required: ['default'] }, environment: environmentSchema,
    retiredNodeIds: { ...array(id, 0, 10000), uniqueItems: true }, parameters: map(lengthParameterSchema, id, SCENE_PARAMETER_LIMITS.parameters), retiredParameterIds: { ...array(id, 0, 10000), uniqueItems: true },
  }) }),
});
export const prototypeSnapshotSchema = prototypeSchema(assetSchema) as Schema;
export const prototypeDocumentSchema: Schema = prototypeSchema(draftAssetSchema);
const sketchPointSchema = array(parameterExpressionSchema, 2, 2);
export const sketchPrimitiveSchema: Schema = { oneOf: [
  objectSchema({ type: { const: 'line' }, start: sketchPointSchema, end: sketchPointSchema }),
  objectSchema({ type: { const: 'circle' }, center: sketchPointSchema, radius: parameterExpressionSchema }),
  objectSchema({ type: { const: 'arc' }, center: sketchPointSchema, radius: parameterExpressionSchema, startAngle: { ...number, minimum: -Math.PI * 2, maximum: Math.PI * 2 }, sweepAngle: { ...number, exclusiveMinimum: -Math.PI * 2, exclusiveMaximum: Math.PI * 2 } }),
] };
export const sketchSchema: Schema = objectSchema({
  name: text, plane: objectSchema({ origin: vec3Schema, xAxis: vec3Schema, yAxis: vec3Schema }), primitives: map(sketchPrimitiveSchema, id, SCENE_SKETCH_LIMITS.primitivesPerSketch),
  outer: { ...array(id, 1, SCENE_SKETCH_LIMITS.primitivesPerSketch), uniqueItems: true },
  holes: array({ ...array(id, 1, SCENE_SKETCH_LIMITS.primitivesPerSketch), uniqueItems: true }, 0, SCENE_SKETCH_LIMITS.holes), retiredPrimitiveIds: { ...array(id, 0, 10000), uniqueItems: true },
});
export const sketchNodeSchema: Schema = { oneOf: [...prototypeNodeSchema.oneOf as Schema[], nodeVariant('extrusion', { sketchId: id, height: parameterExpressionSchema, materialId: id })] };
const sketchDocument = (asset: Schema, version = 3, nodes = sketchNodeSchema, extraScene: Record<string, Schema> = {}) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...objectSchema({ format: { const: 'scene-document' }, version: { const: version }, algorithmVersion: { const: 1 }, scene: objectSchema({
    unit: { const: 'meter' }, upAxis: { const: 'Y' }, nodes: map(nodes), materials: map(materialSchema, id, 2000), assets: map(asset), views: { ...map(viewSchema, viewIdSchema, 64), required: ['default'] }, environment: environmentSchema,
    retiredNodeIds: { ...array(id, 0, 10000), uniqueItems: true }, parameters: map(lengthParameterSchema, id, SCENE_PARAMETER_LIMITS.parameters), retiredParameterIds: { ...array(id, 0, 10000), uniqueItems: true },
    sketches: map(sketchSchema, id, SCENE_SKETCH_LIMITS.sketches), retiredSketchIds: { ...array(id, 0, 10000), uniqueItems: true },
    ...extraScene,
  }) }),
});
export const sketchSnapshotSchema = sketchDocument(assetSchema) as Schema;
export const sketchDocumentSchema: Schema = sketchDocument(draftAssetSchema);
const revolveProperties = {
  sketchId: id, axis: objectSchema({ origin: array(number, 2, 2), direction: array(number, 2, 2) }),
  angle: { ...number, minimum: -Math.PI * 2, maximum: Math.PI * 2 }, segments: { type: 'integer', minimum: 3, maximum: SCENE_REVOLVE_LIMITS.segments },
};
export const revolveNodeSchema: Schema = { oneOf: [...sketchNodeSchema.oneOf as Schema[], nodeVariant('revolve', { ...revolveProperties, materialId: id })] };
export const revolveSnapshotSchema = sketchDocument(assetSchema, 4, revolveNodeSchema) as Schema;
export const revolveDocumentSchema: Schema = sketchDocument(draftAssetSchema, 4, revolveNodeSchema);
const pointRef = objectSchema({ primitiveId: id, point: { enum: ['start', 'end', 'center'] } }), axis = { enum: ['x', 'y'] };
const relation = (type: string, fields: Record<string, Schema>) => objectSchema({ type: { const: type }, ...fields });
export const sketchConstraintSchema: Schema = { oneOf: [
  relation('coincident', { a: pointRef, b: pointRef }), relation('horizontal', { lineId: id }), relation('vertical', { lineId: id }),
  relation('fixed', { point: pointRef, position: sketchPointSchema }), relation('coordinate', { point: pointRef, axis, value: parameterExpressionSchema }),
  relation('dimension', { from: pointRef, to: pointRef, axis, value: parameterExpressionSchema }), relation('radius', { circleId: id, value: parameterExpressionSchema }),
  relation('equal-projection', { firstLineId: id, secondLineId: id, axis }), relation('midpoint', { point: pointRef, start: pointRef, end: pointRef }),
] };
export const sketchConstraintSystemSchema = objectSchema({
  constructionLines: map(objectSchema({ start: sketchPointSchema, end: sketchPointSchema }), id, SCENE_CONSTRAINT_LIMITS.constructionLinesPerSketch),
  retiredConstructionIds: { ...array(id, 0, 10000), uniqueItems: true }, constraints: map(sketchConstraintSchema, id, SCENE_CONSTRAINT_LIMITS.constraintsPerSketch),
  retiredConstraintIds: { ...array(id, 0, 10000), uniqueItems: true },
});
const constraintScene = { sketchConstraints: map(sketchConstraintSystemSchema, id, SCENE_SKETCH_LIMITS.sketches) };
export const constraintSnapshotSchema = sketchDocument(assetSchema, 5, revolveNodeSchema, constraintScene) as Schema;
export const constraintDocumentSchema: Schema = sketchDocument(draftAssetSchema, 5, revolveNodeSchema, constraintScene);
const booleanProperties = { operation: { enum: ['union', 'subtract', 'intersect'] }, operands: array(id, 2, 2) };
export const booleanNodeSchema: Schema = { oneOf: [...revolveNodeSchema.oneOf as Schema[], nodeVariant('boolean', { ...booleanProperties, materialId: id })] };
export const booleanSnapshotSchema = sketchDocument(assetSchema, 6, booleanNodeSchema, constraintScene) as Schema;
export const booleanDocumentSchema: Schema = sketchDocument(draftAssetSchema, 6, booleanNodeSchema, constraintScene);
export const componentDefinitionSchema: Schema = objectSchema({ name: text, nodeIds: { ...array(id, 1, SCENE_COMPONENT_LIMITS.sourcesPerDefinition), uniqueItems: true } });
export const componentNodeSchema: Schema = { oneOf: [...booleanNodeSchema.oneOf as Schema[], nodeVariant('component-instance', { definitionId: id, materialOverride: materialPatchSchema }, ['materialOverride'])] };
const componentScene = { ...constraintScene, components: map(componentDefinitionSchema, id, SCENE_COMPONENT_LIMITS.definitions), retiredComponentIds: { ...array(id, 0, 10000), uniqueItems: true } };
export const componentSnapshotSchema = sketchDocument(assetSchema, 7, componentNodeSchema, componentScene) as Schema;
export const componentDocumentSchema: Schema = sketchDocument(draftAssetSchema, 7, componentNodeSchema, componentScene);
const assemblyLength = { type: 'number', minimum: -SCENE_ASSEMBLY_LIMITS.coordinate, maximum: SCENE_ASSEMBLY_LIMITS.coordinate };
const assemblyName = { ...text, minLength: 1 };
export const componentFrameSchema: Schema = objectSchema({ name: assemblyName, definitionId: id, origin: array(assemblyLength, 3, 3), rotation: array(number, 4, 4) });
const jointEndpointSchema = objectSchema({ instanceId: id, frameId: id });
export const prismaticJointSchema: Schema = objectSchema({ type: { const: 'prismatic' }, name: assemblyName, parent: jointEndpointSchema, child: jointEndpointSchema, q: assemblyLength, min: assemblyLength, max: assemblyLength });
const assemblyScene = { ...componentScene, componentFrames: map(componentFrameSchema, id, SCENE_ASSEMBLY_LIMITS.frames), retiredFrameIds: { ...array(id, 0, 10000), uniqueItems: true }, fixedInstances: { ...array(id, 0, SCENE_COMPONENT_LIMITS.instances), uniqueItems: true }, joints: map(prismaticJointSchema, id, SCENE_ASSEMBLY_LIMITS.joints), retiredJointIds: { ...array(id, 0, 10000), uniqueItems: true } };
export const assemblySnapshotSchema = sketchDocument(assetSchema, 8, componentNodeSchema, assemblyScene) as Schema;
export const assemblyDocumentSchema: Schema = sketchDocument(draftAssetSchema, 8, componentNodeSchema, assemblyScene);
const mechanismAngle = { type: 'number', minimum: -SCENE_MECHANISM_LIMITS.angle, maximum: SCENE_MECHANISM_LIMITS.angle };
export const revoluteJointSchema: Schema = objectSchema({ type: { const: 'revolute' }, name: assemblyName, parent: jointEndpointSchema, child: jointEndpointSchema, q: mechanismAngle, min: mechanismAngle, max: mechanismAngle });
const mechanismScene = { ...assemblyScene, joints: map({ oneOf: [prismaticJointSchema, revoluteJointSchema] }, id, SCENE_ASSEMBLY_LIMITS.joints) };
export const mechanismSnapshotSchema = sketchDocument(assetSchema, 9, componentNodeSchema, mechanismScene) as Schema;
export const mechanismDocumentSchema: Schema = sketchDocument(draftAssetSchema, 9, componentNodeSchema, mechanismScene);
const spaceScene = { ...mechanismScene, views: { ...map(anySavedViewSchema, viewIdSchema, 64), required: ['default'] }, clearanceZones: { ...array(id), uniqueItems: true } };
export const spaceSnapshotSchema = sketchDocument(assetSchema, 10, componentNodeSchema, spaceScene) as Schema;
export const spaceDocumentSchema: Schema = sketchDocument(draftAssetSchema, 10, componentNodeSchema, spaceScene);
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
  operation('duplicate', { ids, worldOffset: vec3Schema }, ['worldOffset']), operation('group', { ids, name: text, id }, ['id']), operation('reparent', { ids, parentId: nullableId }), operation('delete', { ids }),
  operation('saveView', { id: viewIdSchema, view: viewSchema }), operation('setEnvironment', { patch: { ...environmentSchema, required: [], minProperties: 1 } }),
];
/** Model tools cannot fabricate resource references; import is a separately verified binary path. */
export const sceneOperationSchema: Schema = { oneOf: operationVariants };
export const sceneOperationsSchema: Schema = array(sceneOperationSchema, 1, SCENE_LIMITS.operations);
export const allOperationsSchema: Schema = array({ oneOf: [...operationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const prototypeOperationVariants = [
  operation('createNode', { id, node: prototypeNodeSchema, material: materialSchema }, ['material']), ...operationVariants.slice(1),
  operation('setParameter', { id, parameter: lengthParameterSchema }), operation('deleteParameter', { id }), operation('setParametricBox', { id, dimensions: boxDimensionsSchema }),
];
export const prototypeOperationsSchema: Schema = array({ oneOf: prototypeOperationVariants }, 1, SCENE_LIMITS.operations);
export const allPrototypeOperationsSchema: Schema = array({ oneOf: [...prototypeOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const sketchOperationVariants = [
  operation('createNode', { id, node: sketchNodeSchema, material: materialSchema }, ['material']), ...prototypeOperationVariants.slice(1),
  operation('setSketch', { id, sketch: sketchSchema }), operation('deleteSketch', { id }), operation('setExtrusion', { id, sketchId: id, height: parameterExpressionSchema }),
];
export const sketchOperationsSchema: Schema = array({ oneOf: sketchOperationVariants }, 1, SCENE_LIMITS.operations);
export const allSketchOperationsSchema: Schema = array({ oneOf: [...sketchOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const revolveOperationVariants = [
  operation('createNode', { id, node: revolveNodeSchema, material: materialSchema }, ['material']), ...sketchOperationVariants.slice(1),
  operation('setRevolve', { id, ...revolveProperties }),
];
export const revolveOperationsSchema: Schema = array({ oneOf: revolveOperationVariants }, 1, SCENE_LIMITS.operations);
export const allRevolveOperationsSchema: Schema = array({ oneOf: [...revolveOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const constraintOperationVariants = [...revolveOperationVariants, operation('setSketchConstraints', { sketchId: id, system: sketchConstraintSystemSchema, sketch: sketchSchema }, ['sketch'])];
export const constraintOperationsSchema: Schema = array({ oneOf: constraintOperationVariants }, 1, SCENE_LIMITS.operations);
export const allConstraintOperationsSchema: Schema = array({ oneOf: [...constraintOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const booleanOperationVariants = [
  operation('createNode', { id, node: booleanNodeSchema, material: materialSchema }, ['material']), ...constraintOperationVariants.slice(1),
  operation('setBoolean', { id, ...booleanProperties }),
];
export const booleanOperationsSchema: Schema = array({ oneOf: booleanOperationVariants }, 1, SCENE_LIMITS.operations);
export const allBooleanOperationsSchema: Schema = array({ oneOf: [...booleanOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const componentOperationVariants = [
  operation('createNode', { id, node: componentNodeSchema, material: materialSchema }, ['material']), ...booleanOperationVariants.slice(1),
  operation('setComponent', { id, component: componentDefinitionSchema }), operation('deleteComponent', { id }),
  operation('setComponentInstance', { id, definitionId: id, materialOverride: { anyOf: [materialPatchSchema, { type: 'null' }] } }, ['materialOverride']),
  operation('makeComponentIndependent', { id }),
];
export const componentOperationsSchema: Schema = array({ oneOf: componentOperationVariants }, 1, SCENE_LIMITS.operations);
export const allComponentOperationsSchema: Schema = array({ oneOf: [...componentOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
const assemblyOperationVariants = [...componentOperationVariants,
  operation('setComponentFrame', { id, frame: componentFrameSchema }), operation('deleteComponentFrame', { id }),
  operation('setAssemblyFixed', { id, fixed: { type: 'boolean' } }), operation('setPrismaticJoint', { id, joint: prismaticJointSchema }),
  operation('setJointPosition', { id, q: assemblyLength }), operation('deleteJoint', { id }),
];
export const assemblyOperationsSchema: Schema = array({ oneOf: assemblyOperationVariants }, 1, SCENE_LIMITS.operations);
export const allAssemblyOperationsSchema: Schema = array({ oneOf: [...assemblyOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);
// setJointPosition retains its broad numeric envelope; the target joint's
// schema and inclusive limits validate its unit and range before commit.
const mechanismOperationVariants = [...assemblyOperationVariants, operation('setRevoluteJoint', { id, joint: revoluteJointSchema })];
export const mechanismOperationsSchema: Schema = array({ oneOf: mechanismOperationVariants }, 1, SCENE_LIMITS.operations);
export const allMechanismOperationsSchema: Schema = array({ oneOf: [...mechanismOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);

const spaceOperationVariants = [...mechanismOperationVariants.map(variant => (variant.properties as Record<string, Schema>).type!.const === 'saveView' ? operation('saveView', { id: viewIdSchema, view: anySavedViewSchema }) : variant), operation('setClearanceZone', { id, enabled: { type: 'boolean' } })];
export const spaceOperationsSchema: Schema = array({ oneOf: spaceOperationVariants }, 1, SCENE_LIMITS.operations);
export const allSpaceOperationsSchema: Schema = array({ oneOf: [...spaceOperationVariants, operation('importAsset', { assetId: id, asset: draftAssetSchema, nodes: map(nodeSchema) })] }, 0, SCENE_LIMITS.operations);

const compiledPatterns = new Map<string, RegExp>();
function getPattern(pattern: string): RegExp {
  let compiled = compiledPatterns.get(pattern);
  if (compiled === undefined) {
    compiled = new RegExp(pattern);
    compiledPatterns.set(pattern, compiled);
  }
  return compiled;
}

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const COLOR_PATTERN = '^#[0-9a-fA-F]{6}$';

function isHexLower(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 102);
}

function isHexAny(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 102) || (code >= 65 && code <= 70);
}

function isValidUuid(s: string): boolean {
  if (s.length !== 36) return false;
  if (s.charCodeAt(8) !== 45 || s.charCodeAt(13) !== 45 || s.charCodeAt(18) !== 45 || s.charCodeAt(23) !== 45) return false;
  const ver = s.charCodeAt(14);
  if (ver < 49 || ver > 56) return false; // '1'-'8'
  const variant = s.charCodeAt(19);
  if (variant !== 56 && variant !== 57 && variant !== 97 && variant !== 98) return false; // '8','9','a','b'
  for (let i = 0; i < 8; i++) if (!isHexLower(s.charCodeAt(i))) return false;
  for (let i = 9; i < 13; i++) if (!isHexLower(s.charCodeAt(i))) return false;
  for (let i = 15; i < 18; i++) if (!isHexLower(s.charCodeAt(i))) return false;
  for (let i = 20; i < 23; i++) if (!isHexLower(s.charCodeAt(i))) return false;
  for (let i = 24; i < 36; i++) if (!isHexLower(s.charCodeAt(i))) return false;
  return true;
}

function isValidColor(s: string): boolean {
  if (s.length !== 7 || s.charCodeAt(0) !== 35) return false;
  for (let i = 1; i < 7; i++) if (!isHexAny(s.charCodeAt(i))) return false;
  return true;
}

interface CompiledObjectPlan {
  required: string[] | undefined;
  props: Record<string, Schema> | undefined;
  propNames: Schema | undefined;
  addlFalse: boolean;
  addlSchema: Schema | undefined;
  minProperties: number | undefined;
  maxProperties: number | undefined;
  /** When required covers every allowed property and addlFalse is true, check fast exact-key count. */
  exactKeys: string[] | undefined;
}

interface CompiledVariantPlan {
  discriminatorKey?: string | undefined;
  byTag?: Map<unknown, Schema[]> | undefined;
  nullableSchema?: Schema | undefined;
}

const variantPlanCache = new WeakMap<Schema[], CompiledVariantPlan>();
const objectPlanCache = new WeakMap<Schema, CompiledObjectPlan>();

function getObjectPlan(schema: Schema): CompiledObjectPlan {
  const existing = objectPlanCache.get(schema);
  if (existing !== undefined) return existing;
  const props = schema.properties as Record<string, Schema> | undefined;
  const required = schema.required as string[] | undefined;
  const addl = schema.additionalProperties;
  const addlFalse = addl === false;
  const addlSchema = addl && typeof addl === 'object' ? addl as Schema : undefined;
  const propNames = schema.propertyNames as Schema | undefined;
  const propKeys = props ? Object.keys(props) : undefined;
  const exactKeys = addlFalse && !propNames && props && required && propKeys && required.length === propKeys.length
    ? required
    : undefined;
  const plan: CompiledObjectPlan = {
    required,
    props,
    propNames,
    addlFalse,
    addlSchema,
    minProperties: typeof schema.minProperties === 'number' ? schema.minProperties : undefined,
    maxProperties: typeof schema.maxProperties === 'number' ? schema.maxProperties : undefined,
    exactKeys,
  };
  objectPlanCache.set(schema, plan);
  return plan;
}

function getVariantPlan(variants: Schema[]): CompiledVariantPlan {
  let plan = variantPlanCache.get(variants);
  if (plan !== undefined) return plan;
  if (variants.length === 2) {
    if (variants[1]!.type === 'null') {
      plan = { nullableSchema: variants[0]! };
      variantPlanCache.set(variants, plan);
      return plan;
    }
    if (variants[0]!.type === 'null') {
      plan = { nullableSchema: variants[1]! };
      variantPlanCache.set(variants, plan);
      return plan;
    }
  }
  // Detect a common required discriminator field (e.g. `kind` or `type`) whose values are const/enum across every variant.
  const first = variants[0];
  if (first && first.type === 'object' && first.properties && Array.isArray(first.required)) {
    for (const key of first.required as string[]) {
      const byTag = new Map<unknown, Schema[]>();
      let coversAll = true;
      for (let i = 0; i < variants.length; i++) {
        const variant = variants[i]!;
        if (variant.type !== 'object' || !variant.properties || !Array.isArray(variant.required)) { coversAll = false; break; }
        const props = variant.properties as Record<string, Schema>;
        const prop = props[key];
        if (!prop || !(variant.required as string[]).includes(key)) { coversAll = false; break; }
        if ('const' in prop) {
          let list = byTag.get(prop.const);
          if (list === undefined) { list = []; byTag.set(prop.const, list); }
          list.push(variant);
        } else if (Array.isArray(prop.enum)) {
          for (const tag of prop.enum) {
            let list = byTag.get(tag);
            if (list === undefined) { list = []; byTag.set(tag, list); }
            list.push(variant);
          }
        } else {
          coversAll = false;
          break;
        }
      }
      if (coversAll && byTag.size > 0) {
        plan = { discriminatorKey: key, byTag };
        variantPlanCache.set(variants, plan);
        return plan;
      }
    }
  }
  plan = {};
  variantPlanCache.set(variants, plan);
  return plan;
}

function codePointLength(value: string): number {
  const len = value.length;
  let count = len;
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        count--;
        i++;
      }
    }
  }
  return count;
}

function validateSchemaInternal(value: unknown, schema: Schema, path: string | undefined): void {
  const fail = (message: string): never => { throw new SceneError('invalid_document', message, path ?? '$'); };
  if ('const' in schema && value !== schema.const) fail(`Expected ${String(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) fail('Value is not supported');
  const variants = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
  if (variants) {
    const plan = getVariantPlan(variants);
    if (plan.nullableSchema !== undefined) {
      if (value === null) return;
      validateSchemaInternal(value, plan.nullableSchema, path);
      return;
    }
    let matches = 0; let reason = '';
    const isPlainObj = value !== null && typeof value === 'object' && !Array.isArray(value);
    let candidates: Schema[] = variants;
    if (isPlainObj && plan.discriminatorKey !== undefined && plan.byTag !== undefined) {
      const matched = plan.byTag.get((value as Record<string, unknown>)[plan.discriminatorKey]);
      if (matched !== undefined) {
        candidates = matched;
      } else {
        fail(`Unsupported structure (Expected ${plan.discriminatorKey})`);
      }
    }
    if (candidates.length === 1) {
      validateSchemaInternal(value, candidates[0]!, path);
      matches = 1;
    } else {
      for (let i = 0; i < candidates.length; i++) {
        try { validateSchemaInternal(value, candidates[i]!, path); matches++; } catch (e) { if (e instanceof SceneError) reason = e.message; else throw e; }
      }
    }
    if (schema.oneOf ? matches !== 1 : matches === 0) fail(`Unsupported structure (${reason})`);
  }
  const type = schema.type;
  if (type === 'null') { if (value !== null) fail('Expected null'); return; }
  if (type === 'boolean') { if (typeof value !== 'boolean') fail('Expected boolean'); return; }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail('Expected finite number');
    const n = value as number;
    if (type === 'integer' && !Number.isSafeInteger(n)) fail('Expected safe integer');
    if (typeof schema.minimum === 'number' && n < schema.minimum) fail(`Number violates minimum ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && n > schema.maximum) fail(`Number violates maximum ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === 'number' && n <= schema.exclusiveMinimum) fail(`Number violates exclusiveMinimum ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === 'number' && n >= schema.exclusiveMaximum) fail(`Number violates exclusiveMaximum ${schema.exclusiveMaximum}`);
    return;
  }
  if (type === 'string') {
    if (typeof value !== 'string') fail('Expected string'); const s = value as string;
    const minLen = schema.minLength;
    const maxLen = schema.maxLength;
    if (typeof minLen === 'number' || typeof maxLen === 'number') {
      // UTF-16 length is always >= codePointLength (and <= 2 * codePointLength)
      const needsExact = (typeof minLen === 'number' && s.length >= minLen && s.length < minLen * 2)
        || (typeof maxLen === 'number' && s.length > maxLen);
      const len = needsExact ? codePointLength(s) : s.length;
      if (typeof minLen === 'number' && len < minLen || typeof maxLen === 'number' && len > maxLen) fail('String length is out of bounds');
    }
    const pattern = schema.pattern;
    if (typeof pattern === 'string') {
      if (pattern === UUID_PATTERN) { if (!isValidUuid(s)) fail('String format is invalid'); }
      else if (pattern === COLOR_PATTERN) { if (!isValidColor(s)) fail('String format is invalid'); }
      else if (!getPattern(pattern).test(s)) fail('String format is invalid');
    }
    return;
  }
  if (type === 'array') {
    if (!Array.isArray(value)) fail('Expected array'); const a = value as unknown[];
    if (typeof schema.minItems === 'number' && a.length < schema.minItems || typeof schema.maxItems === 'number' && a.length > schema.maxItems) fail('Array length is out of bounds');
    if (schema.uniqueItems && a.length > 1) {
      let allPrimitives = true;
      const seen = new Set<unknown>();
      for (let i = 0; i < a.length; i++) {
        const item = a[i];
        if (item !== null && typeof item === 'object') { allPrimitives = false; break; }
        if (seen.has(item)) fail('Array contains duplicates');
        seen.add(item);
      }
      if (!allPrimitives) {
        const seenJson = new Set<string>();
        for (let i = 0; i < a.length; i++) {
          const serialized = JSON.stringify(a[i]);
          if (seenJson.has(serialized)) fail('Array contains duplicates');
          seenJson.add(serialized);
        }
      }
    }
    const itemSchema = schema.items as Schema;
    for (let i = 0; i < a.length; i++) if (i in a) validateSchemaInternal(a[i], itemSchema, path === undefined ? undefined : `${path}[${i}]`);
    return;
  }
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected object');
    const proto = Object.getPrototypeOf(value); if (proto !== Object.prototype && proto !== null) fail('Expected plain object');
    const obj = value as Record<string, unknown>;
    const plan = getObjectPlan(schema);
    if (plan.exactKeys !== undefined && path === undefined) {
      // Fast path for closed fixed-shape objects: verify every required key exists and count keys without allocating Object.keys().
      const req = plan.exactKeys;
      const props = plan.props!;
      let ownCount = 0;
      for (const _k in obj) {
        if (Object.hasOwn(obj, _k)) ownCount++;
      }
      if (plan.maxProperties !== undefined && ownCount > plan.maxProperties || plan.minProperties !== undefined && ownCount < plan.minProperties) {
        fail('Object property count is out of bounds');
      }
      for (let i = 0; i < req.length; i++) {
        const key = req[i]!;
        if (!Object.hasOwn(obj, key)) fail(`Missing ${key}`);
      }
      if (ownCount !== req.length) {
        // There is an unknown key; find it and fail.
        for (const k in obj) {
          if (Object.hasOwn(obj, k) && !Object.hasOwn(props, k)) fail(`Unknown field ${k}`);
        }
      }
      for (let i = 0; i < req.length; i++) {
        const key = req[i]!;
        validateSchemaInternal(obj[key], props[key]!, undefined);
      }
      return;
    }
    const keys = Object.keys(obj);
    if (plan.maxProperties !== undefined && keys.length > plan.maxProperties || plan.minProperties !== undefined && keys.length < plan.minProperties) fail('Object property count is out of bounds');
    if (plan.required) {
      for (let i = 0; i < plan.required.length; i++) if (!Object.hasOwn(obj, plan.required[i]!)) fail(`Missing ${plan.required[i]}`);
    }
    const props = plan.props;
    const propNames = plan.propNames;
    const addlFalse = plan.addlFalse;
    const addlSchema = plan.addlSchema;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (propNames) validateSchemaInternal(key, propNames, path === undefined ? undefined : `${path}.[key]`);
      if (props && Object.hasOwn(props, key)) validateSchemaInternal(obj[key], props[key]!, path === undefined ? undefined : `${path}.${key}`);
      else if (addlFalse) fail(`Unknown field ${key}`);
      else if (addlSchema) validateSchemaInternal(obj[key], addlSchema, path === undefined ? undefined : `${path}.${key}`);
    }
  }
}

/** Small, non-code-generating interpreter for the exact schema subset above; safe in Workers. */
export function validateSchema(value: unknown, schema: Schema, path = '$'): void {
  try {
    validateSchemaInternal(value, schema, undefined);
  } catch (error) {
    if (error instanceof SceneError) {
      // Re-run with full JSON path tracking on error to report the exact failing path.
      validateSchemaInternal(value, schema, path);
    }
    throw error;
  }
}
