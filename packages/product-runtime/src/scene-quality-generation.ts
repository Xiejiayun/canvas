import { validateArtifactResourceRef, type ArtifactResourceRef } from '@societas/blob-store-contracts';
import { SCENE_LIGHT_BUDGET_GUIDANCE } from './scene-modeling.js';
import {
  applyOperations, APPEARANCE_PRESETS, cloneDocument, compileProfileSolid, compileQualityAsset, createAssetImport, descendantsOf,
  objectSchema, QUALITY_ASSET_LIMITS, QUALITY_OBJECT_SCHEMA, qualityTriangleBudget, SCENE_LIMITS, SceneError, validateSchema, vec3Schema,
  solidProfileSchema, type ProfileSolid, type Quaternion, type SceneDocument, type SceneOperation, type Schema, type Vec3,
} from '@societas/scene-core';
import {
  createSourcePolicy, parseArtifactResourceBindings, parseNativeArtifactEditScope, validateScopedNativeArtifactEdit,
  type ArtifactResourceBinding, type NativeArtifactEditScope, type SceneArtifactDocument,
} from '@societas/editable-artifact-contracts';
import { compileProductStage, productStageSchema } from './scene-product-stage.js';

export interface SceneGeneratedResource { resource: ArtifactResourceRef; binding: ArtifactResourceBinding }
export interface SceneModelOperationInput {
  document: SceneArtifactDocument;
  operations: unknown[];
  scope: NativeArtifactEditScope;
  now: string;
  signal?: AbortSignal;
  stageResource?: (resource: ArtifactResourceRef, bytes: Uint8Array) => Promise<ArtifactResourceBinding>;
  readResource?: (resource: ArtifactResourceRef) => Promise<Uint8Array>;
}
type AssetImport = Extract<SceneOperation, { type: 'importAsset' }>;
const reference: Schema = { type: 'string', pattern: '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\\$[A-Za-z][A-Za-z0-9_-]{0,63}(?:\\.[A-Za-z][A-Za-z0-9_-]{0,63})?)$' };
const placementFields = {
  alias: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
  parentId: { anyOf: [reference, { type: 'null' }] }, position: vec3Schema,
  rotation: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' } },
};
const profileCreationSchema = objectSchema({
  type: { const: 'createProfileSolid' }, ...placementFields,
  name: { type: 'string', minLength: 1, maxLength: 256 }, profile: solidProfileSchema,
  height: { type: 'number', exclusiveMinimum: 0 }, baseColor: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
}, ['type', 'alias', 'name', 'profile', 'height']);
const qualityCreationSchema = objectSchema({
  type: { const: 'createQualityObject' }, ...placementFields,
  ...(QUALITY_OBJECT_SCHEMA.properties as Record<string, Schema>),
}, ['type', 'alias', 'name', 'parts']);
const stageCreationSchema = objectSchema({
  ...(productStageSchema.properties as Record<string, Schema>), type: { const: 'createProductStage' },
  objectIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: reference },
}, ['type', 'objectIds']);
const referenceFields = new Set(['id', 'ids', 'parentId', 'objectIds', 'materialId', 'instanceId', 'assetId', 'definitionId', 'nodeIds', 'operands', 'sketchId', 'frameId']);
function resolveReferences(value: unknown, aliases: ReadonlyMap<string, string>, field = ''): unknown {
  if (typeof value === 'string' && value.startsWith('$') && referenceFields.has(field)) {
    const resolved = aliases.get(value);
    if (!resolved) throw new SceneError('unknown_quality_alias', `Unknown or forward quality-object reference ${value}`);
    return resolved;
  }
  if (Array.isArray(value)) return value.map(item => resolveReferences(item, aliases, field));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveReferences(child, aliases, key)]));
  return value;
}
export function hasSceneQualityOperations(raw: unknown): boolean {
  return Array.isArray(raw) && raw.some(item => item && typeof item === 'object' && ['createProfileSolid', 'createQualityObject', 'createProductStage'].includes((item as { type?: string }).type ?? ''));
}
export function sceneProfileOperationsPrompt(): string {
  return `For new editable solids prefer createProfileSolid in operationsJson. Each request expands to setSketch and createNode (two operations; at most 32 total sketches). Dimensions are metres, profile coordinates [u,v] map to local [u,0,-v], and height extends along +Y before rotation. Position is the base center (local origin for a custom polygon). Do not repeat a polygon's first point. Use ring or frame for actual open holes, rounded-rectangle for tangent corner arcs. Use a unique alias; later ID fields can reference its extrusion as "$alias". Selection edits must set parentId inside the selected subtree. No uploads required. Example: {"type":"createProfileSolid","alias":"tube","name":"Tube","profile":{"type":"ring","radius":0.3,"boreRadius":0.24},"height":0.5}. Schema: ${JSON.stringify(profileCreationSchema)}`;
}
// Use the compiler's allocation calculation, which may exceed the final mesh count.
const roundedBoxTriangles = qualityTriangleBudget({ type: 'rounded-box', size: [1, 1, 1], radius: 0.1 });
const sphereTriangles = qualityTriangleBudget({ type: 'sphere', radius: 1 });
const trianglePlanningGuidance = `A rounded-box reserves ${roundedBoxTriangles} triangles and a sphere reserves ${sphereTriangles}; smaller dimensions or radii do not reduce these allocations. An object made only of rounded boxes therefore allows at most ${Math.min(QUALITY_ASSET_LIMITS.parts, Math.floor(QUALITY_ASSET_LIMITS.triangles / roundedBoxTriangles))} rounded-box parts, fewer when mixed with more expensive shapes. The whole scene also has limits of ${SCENE_LIMITS.triangles} triangles, ${SCENE_LIMITS.nodes} nodes and ${SCENE_LIMITS.assetBytes} asset bytes; splitting objects does not reset those totals. Plan a room as separate furniture items or small coherent groups, tally each object's material variants and triangle allocations before emitting it, and keep source-driven architecture editable.`;
/** Fixed model-facing hints; never interpolate validator paths or authored values. */
export const SCENE_QUALITY_REPAIR_GUIDANCE = {
  lighting_budget_exceeded: SCENE_LIGHT_BUDGET_GUIDANCE,
  budget_exceeded: `Respect scene and batch limits. Each compiled quality object allows at most ${QUALITY_ASSET_LIMITS.parts} parts, ${QUALITY_ASSET_LIMITS.materials} distinct resolved materials and ${QUALITY_ASSET_LIMITS.triangles} triangles. Different color/roughness/metalness overrides of one preset count as different materials. ${trianglePlanningGuidance} Split large compositions into multiple named quality objects within these per-object limits, keeping the requested detail instead of omitting furnishings or replacing them with plain boxes solely to fit one asset.`,
  invalid_quality_geometry: 'Check the quality shape dimensions and cross-field constraints. For rounded-box size [x,y,z] in metres, radius must satisfy max(0.000001, max(size) * 0.00001) <= radius <= min(size) / 2. A thin tabletop or panel therefore needs a radius no greater than half its thickness. Preserve the requested dimensions and correct the radius. Lathe contours must be simple closed profiles without repeated closing points or crossings; tube paths need distinct spaced points and non-overlapping ends.',
} as const;
export function sceneQualityOperationsPrompt(): string {
  return `Trusted static product creation is available through createQualityObject and createProductStage in operationsJson. These are structured authoring requests, compiled on the server; never emit importAsset, hashes, URLs, scripts, binary data or upload IDs. createQualityObject requires a unique alias plus name and parts. ${SCENE_QUALITY_REPAIR_GUIDANCE.budget_exceeded} ${SCENE_QUALITY_REPAIR_GUIDANCE.invalid_quality_geometry} Requested openings, hollows and recesses need actual empty space and correct surface depth. Quality parts are positive solids, not automatic cutouts: for a recessed panel, build an open-front shell from side/back panels and rim pieces, leave the aperture clear, and place the visible inset surface behind the surrounding rim. Compare facing surface extents including part thickness and transforms; stacking a smaller plate in front of a solid box creates a protrusion, regardless of its name or dark material. Keep the required depth relationship visible in the default view. Later ID fields in this batch may use "$alias" for its root or "$alias.partKey" for a named part; references must point backwards. Part transforms are local, root position/rotation/parentId are optional. A selection edit must parent new objects inside that selection. Material presets embed real texture bytes when supported; preset choices: ${JSON.stringify(APPEARANCE_PRESETS)}. Quality object schema: ${JSON.stringify(qualityCreationSchema)}. After creating a new standalone product, use createProductStage {objectIds:["$alias"],replaceLights?:boolean} once to add a floor at its actual visible support, three directional lights, background/exposure and fitted default/detail cameras. Staging requires document scope. Use replaceLights:true only when the user asks to restage existing lighting; it preserves existing floors and rejects protected light subtrees. Quality objects are static meshes; preserve editable CAD source features when the user requests source-driven engineering edits.`;
}

/** Compile and authorize the complete candidate before uploading any generated bytes. */
export async function prepareSceneModelOperations(input: SceneModelOperationInput): Promise<{ document: SceneArtifactDocument; generatedResources: SceneGeneratedResource[] }> {
  const scope = parseNativeArtifactEditScope(input.scope), source = structuredClone(input.document), raw = structuredClone(input.operations);
  const signal = input.signal, stageResource = input.stageResource, readResource = input.readResource, now = input.now;
  signal?.throwIfAborted();
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 128) throw new SceneError('invalid_operations', 'Provide 1–128 authoring operations');
  if (scope.scope !== 'document' && scope.scope !== 'selection') throw new SceneError('outside_selection_scope', 'Scene supports document or node selection scope');
  const baseline = cloneDocument(source.content), allowed = scope.scope === 'document' ? null : new Set(scope.objectIds.flatMap(id => descendantsOf(baseline, id)));
  const operations: SceneOperation[] = [], imports: AssetImport[] = [], aliases = new Map<string, string>();
  const generated = new Map<string, { resource: ArtifactResourceRef; bytes: Uint8Array }>();
  const evaluate = (batch: SceneOperation[], finish = false): SceneDocument => {
    if (batch.length > 128) throw new SceneError('budget_exceeded', 'Expanded authoring batch exceeds 128 domain operations');
    const policy = createSourcePolicy(baseline, allowed, imports), candidate = applyOperations(baseline, batch, policy).document;
    if (finish) policy.finish(candidate);
    return candidate;
  };
  for (const operation of raw) {
    signal?.throwIfAborted();
    const type = operation && typeof operation === 'object' ? (operation as { type?: string }).type : undefined;
    if (type === 'createProfileSolid') {
      if (baseline.version < 3) throw new SceneError('unsupported_format', 'Editable profiles require a sketch-enabled Scene');
      validateSchema(operation, profileCreationSchema);
      const request = resolveReferences(operation, aliases) as ProfileSolid & { alias: string };
      if (aliases.has(`$${request.alias}`)) throw new SceneError('duplicate_quality_alias', 'Authoring aliases must be unique within the batch');
      const solid = compileProfileSolid(request, Object.keys(baseline.scene.nodes).length + operations.length);
      aliases.set(`$${request.alias}`, solid.id);
      operations.push(...solid.operations);
    } else if (type === 'createQualityObject') {
      validateSchema(operation, qualityCreationSchema);
      const request = resolveReferences(operation, aliases) as { alias: string; name: string; parts: unknown; parentId?: string | null; position?: Vec3; rotation?: Quaternion };
      if (aliases.has(`$${request.alias}`)) throw new SceneError('duplicate_quality_alias', 'Quality-object aliases must be unique within the batch');
      if (!stageResource) throw new SceneError('missing_asset_context', 'Trusted generated-resource upload is unavailable');
      const compiled = compileQualityAsset({ name: request.name, parts: request.parts });
      const imported = await createAssetImport(compiled.bytes, request.name, request.parentId === undefined ? {} : { parentId: request.parentId });
      signal?.throwIfAborted();
      const root = imported.operation.nodes[imported.instanceId]!;
      if (request.position) root.transform.position = [...request.position];
      if (request.rotation) root.transform.rotation = [...request.rotation];
      // This is verified content metadata, not an upload grant. It is not returned
      // or persisted until stageResource supplies the actor's real upload binding.
      const resource: ArtifactResourceRef = { kind: 'canvas-resource', hash: `sha256:${imported.operation.asset.sha256}`, mediaType: 'model/gltf-binary', sizeBytes: imported.bytes.length };
      validateArtifactResourceRef(resource); imported.operation.asset.blob = resource;
      aliases.set(`$${request.alias}`, imported.instanceId);
      for (const [partKey, sourceNodeIndex] of Object.entries(compiled.partNodeIndices)) {
        const node = Object.entries(imported.operation.nodes).find(([, node]) => node.kind === 'asset-node' && node.sourceNodeIndex === sourceNodeIndex);
        if (!node) throw new SceneError('quality_asset_mapping', 'A compiled part is absent from the verified GLB import');
        aliases.set(`$${request.alias}.${partKey}`, node[0]);
      }
      imports.push(imported.operation); operations.push(imported.operation);
      generated.set(resource.hash, { resource, bytes: imported.bytes });
    } else if (type === 'createProductStage') {
      validateSchema(operation, stageCreationSchema);
      if (scope.scope !== 'document') throw new SceneError('outside_selection_scope', 'Product staging requires document scope');
      const request = resolveReferences(operation, aliases) as { objectIds: string[]; replaceLights?: boolean };
      const stage = await compileProductStage(evaluate(operations), { objectIds: request.objectIds, ...(request.replaceLights === undefined ? {} : { replaceLights: request.replaceLights }) }, {
        preflight: compiled => { signal?.throwIfAborted(); evaluate([...operations, ...compiled.operations]); },
        readAssetBytes: async asset => {
          signal?.throwIfAborted();
          const local = generated.get(`sha256:${asset.sha256}`);
          if (local) return local.bytes.slice();
          if (!asset.blob || !readResource) throw new SceneError('missing_asset_context', 'Verified resource access is required for product staging');
          const bytes = await readResource(structuredClone(asset.blob)); signal?.throwIfAborted(); return Uint8Array.from(bytes);
        },
      });
      signal?.throwIfAborted(); operations.push(...stage.operations);
    } else operations.push(resolveReferences(operation, aliases) as SceneOperation);
  }
  const candidate: SceneArtifactDocument = { ...source, updatedAt: now, content: evaluate(operations, true) };
  const admittedResources = [...generated.values()].map(item => item.resource);
  validateScopedNativeArtifactEdit(source, candidate, scope, { admittedResources });
  signal?.throwIfAborted();
  const generatedResources: SceneGeneratedResource[] = [];
  for (const { resource, bytes } of generated.values()) {
    signal?.throwIfAborted();
    const binding = parseArtifactResourceBindings([await stageResource!(structuredClone(resource), bytes.slice())])[0]!;
    signal?.throwIfAborted();
    if (binding.hash !== resource.hash || binding.source.kind !== 'upload') throw new SceneError('invalid_quality_upload', 'Generated resource upload did not return its exact actor-scoped binding');
    generatedResources.push({ resource: structuredClone(resource), binding });
  }
  // Every retained generated hash is now backed by an upload binding. Revalidate
  // the complete captured result, including locks, scope and all resource metadata.
  validateScopedNativeArtifactEdit(source, candidate, scope, { admittedResources });
  return { document: candidate, generatedResources };
}
