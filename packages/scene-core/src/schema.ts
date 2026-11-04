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

/** Small, non-code-generating interpreter for the exact schema subset above; safe in Workers. */
export function validateSchema(value: unknown, schema: Schema, path = '$'): void {
  const fail = (message: string): never => { throw new SceneError('invalid_document', message, path); };
  if ('const' in schema && value !== schema.const) fail(`Expected ${String(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) fail('Value is not supported');
  const variants = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
  if (variants) {
    let matches = 0; let reason = '';
    // Large parameter graphs contain thousands of small tagged expressions.
    // Avoid throwaway errors for variants whose required tags contradict the
    // input. All remaining variants still participate in exact oneOf matching.
    const possible = value !== null && typeof value === 'object' && !Array.isArray(value) ? variants.filter(variant => {
      if (variant.type !== 'object') return true;
      const properties = (variant.properties ?? {}) as Record<string, Schema>;
      return ((variant.required ?? []) as string[]).every(key => {
        const property = properties[key]; if (!property) return true;
        const actual = (value as Record<string, unknown>)[key];
        return (!('const' in property) || actual === property.const) && (!Array.isArray(property.enum) || property.enum.includes(actual));
      });
    }) : variants;
    for (const variant of possible.length ? possible : variants) try { validateSchema(value, variant, path); matches++; } catch (e) { if (e instanceof SceneError) reason = e.message; else throw e; }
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
