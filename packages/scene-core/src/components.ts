import { primitiveTriangleCount } from './document.js';
import { booleanDependents } from './booleans.js';
import { evaluateSceneGeometry, type SceneGeometryEvaluation } from './sketches.js';
import { SCENE_COMPONENT_LIMITS, SCENE_LIMITS, SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, SceneError, identityTransform, newId, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type Geometry, type GeneratedGeometry, type Material, type SceneDocument, type SceneNode, type Transform } from './types.js';

export interface ComponentPart {
  sourceId: string;
  geometry: Geometry | GeneratedGeometry;
  transform: Transform;
  material: Material;
}
export function isComponentSource(node: SceneNode | undefined): node is Extract<SceneNode, { materialId: string }> {
  return !!node && (node.kind === 'primitive' && node.geometry.type !== 'plane' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean');
}
/** Material changes stop at Boolean boundaries; shape changes follow their consumers. */
export function componentDependents(document: SceneDocument, sourceIds: readonly string[], options: { includeBoolean?: boolean } = {}): string[] {
  if (document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return [];
  const sources = new Set([...sourceIds, ...(options.includeBoolean === false ? [] : booleanDependents(document, sourceIds))]);
  const definitions = new Set(Object.entries(document.scene.components).filter(([, definition]) => definition.nodeIds.some(id => sources.has(id))).map(([id]) => id));
  return Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'component-instance' && definitions.has(node.definitionId)).map(([id]) => id).sort();
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function volume(geometry: Geometry | GeneratedGeometry): number {
  if (geometry.type === 'mesh') return geometry.volume;
  if (geometry.type === 'box') return geometry.width * geometry.height * geometry.depth;
  if (geometry.type === 'sphere') return 4 * Math.PI * geometry.radius ** 3 / 3;
  if (geometry.type === 'cylinder') return Math.PI * geometry.height * (geometry.radiusTop ** 2 + geometry.radiusTop * geometry.radiusBottom + geometry.radiusBottom ** 2) / 3;
  return 0;
}
const triangles = (geometry: Geometry | GeneratedGeometry): number => geometry.type === 'mesh' ? geometry.indices.length / 3 : primitiveTriangleCount(geometry);
function limit(name: keyof typeof SCENE_COMPONENT_LIMITS, count: number): void {
  if (count > SCENE_COMPONENT_LIMITS[name]) throw new SceneError('budget_exceeded', `Component ${name}: ${count} exceeds ${SCENE_COMPONENT_LIMITS[name]}`);
}
/** Each evaluation owns its immutable shared geometry; document objects are never frozen. */
export function evaluateComponents(document: ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, evaluation: SceneGeometryEvaluation): void {
  const { components, nodes, retiredComponentIds } = document.scene, retired = new Set(retiredComponentIds);
  limit('definitions', Object.keys(components).length);
  const instances = Object.entries(nodes).filter((entry): entry is [string, Extract<SceneNode, { kind: 'component-instance' }>] => entry[1].kind === 'component-instance');
  limit('instances', instances.length);
  let expanded = 0;
  for (const [, instance] of instances) {
    const definition = components[instance.definitionId];
    if (!definition) throw new SceneError('missing_component', `Component ${instance.definitionId} does not exist`);
    expanded += definition.nodeIds.length; limit('expandedParts', expanded);
  }
  const sourceParts = new Map<string, ComponentPart>(), definitions: Record<string, readonly ComponentPart[]> = {};
  for (const [id, definition] of Object.entries(components)) {
    if (retired.has(id)) throw new SceneError('retired_identity', `Component ${id} was retired`);
    limit('sourcesPerDefinition', definition.nodeIds.length);
    const parent = nodes[definition.nodeIds[0]!]?.parentId;
    definitions[id] = Object.freeze(definition.nodeIds.map(sourceId => {
      const source = nodes[sourceId];
      if (!isComponentSource(source)) throw new SceneError('unsupported_component_source', `Component source ${sourceId} must be a supported solid`);
      if (source.parentId !== parent) throw new SceneError('component_parent_mismatch', 'Component sources must share the same parent coordinate system');
      let part = sourceParts.get(sourceId);
      if (!part) {
        const geometry = source.kind === 'primitive' ? copy(source.geometry) : evaluation.geometries[sourceId];
        const material = document.scene.materials[source.materialId];
        if (!geometry || !material) throw new SceneError('invalid_component_source', `Component source ${sourceId} has missing geometry or material`);
        part = freeze({ sourceId, geometry, transform: copy(source.transform), material: copy(material) }); sourceParts.set(sourceId, part);
      }
      return part;
    }));
  }
  let total = Object.entries(nodes).reduce((sum, [id, node]) => sum + (node.kind === 'primitive' ? primitiveTriangleCount(node.geometry) : evaluation.geometries[id] ? triangles(evaluation.geometries[id]!) : 0), 0);
  for (const [, instance] of instances) total += definitions[instance.definitionId]!.reduce((sum, part) => sum + triangles(part.geometry), 0);
  if (total > SCENE_LIMITS.triangles) throw new SceneError('budget_exceeded', `Expanded component triangles exceed ${SCENE_LIMITS.triangles}`);
  evaluation.componentDefinitions = Object.freeze(definitions); evaluation.componentParts = {};
  for (const [id, instance] of instances) {
    const parts = definitions[instance.definitionId]!;
    evaluation.componentParts[id] = instance.materialOverride ? Object.freeze(parts.map(part => freeze({ ...part, material: { ...part.material, ...instance.materialOverride } }))) : parts;
    // This is a part-volume sum in the definition frame. Overlap is counted
    // per source; component assembly does not perform a Boolean union.
    evaluation.volumes[id] = parts.reduce((sum, part) => sum + volume(part.geometry) * part.transform.scale.reduce((a, b) => a * b, 1), 0);
  }
  Object.freeze(evaluation.componentParts);
}
export function resolveComponentParts(document: SceneDocument, instanceId: string, evaluation?: SceneGeometryEvaluation): readonly ComponentPart[] {
  if (document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10 || document.scene.nodes[instanceId]?.kind !== 'component-instance') throw new SceneError('wrong_node_kind', 'Component parts require a component instance');
  return (evaluation ?? evaluateSceneGeometry(document)).componentParts![instanceId]!;
}
export function componentTriangleCount(document: SceneDocument, instanceId: string, evaluation?: SceneGeometryEvaluation): number {
  return resolveComponentParts(document, instanceId, evaluation).reduce((sum, part) => sum + triangles(part.geometry), 0);
}

/** Source closure remains editable source: no meshes, shared materials or shared parameters. */
export function makeComponentIndependent(document: ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, instanceId: string): void {
  const instance = document.scene.nodes[instanceId];
  if (instance?.kind !== 'component-instance') throw new SceneError('wrong_node_kind', 'Only component instances can become independent');
  const definition = document.scene.components[instance.definitionId]!;
  const sourceIds = new Set<string>(), sketchIds = new Set<string>(), parameterIds = new Set<string>();
  const source = (id: string): void => {
    if (sourceIds.has(id)) return; sourceIds.add(id);
    const node = document.scene.nodes[id]!;
    if (node.kind === 'boolean') node.operands.forEach(source);
    if (node.kind === 'extrusion' || node.kind === 'revolve') sketchIds.add(node.sketchId);
  };
  definition.nodeIds.forEach(source);
  const parameters = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if ('type' in value && value.type === 'parameter' && 'id' in value && typeof value.id === 'string') {
      if (!parameterIds.has(value.id)) { parameterIds.add(value.id); parameters(document.scene.parameters[value.id]); }
    } else Object.values(value).forEach(parameters);
  };
  for (const id of sourceIds) parameters(document.scene.nodes[id]);
  for (const id of sketchIds) { parameters(document.scene.sketches[id]); parameters(document.scene.sketchConstraints[id]); }
  if (Object.keys(document.scene.nodes).length + sourceIds.size + 1 > SCENE_LIMITS.nodes || Object.keys(document.scene.parameters).length + parameterIds.size > SCENE_PARAMETER_LIMITS.parameters || Object.keys(document.scene.sketches).length + sketchIds.size > SCENE_SKETCH_LIMITS.sketches) throw new SceneError('budget_exceeded', 'Independent component source closure exceeds document limits');
  limit('definitions', Object.keys(document.scene.components).length + 1);
  const reserved = new Set([...Object.keys(document.scene.nodes), ...document.scene.retiredNodeIds, ...Object.keys(document.scene.parameters), ...document.scene.retiredParameterIds, ...Object.keys(document.scene.sketches), ...document.scene.retiredSketchIds, ...Object.keys(document.scene.components), ...document.scene.retiredComponentIds, ...Object.keys(document.scene.materials)]);
  const fresh = (): string => { const id = newId(); if (reserved.has(id)) throw new SceneError('identity_reused', 'Allocated component identity already exists'); reserved.add(id); return id; };
  const mapping = (ids: Iterable<string>): Map<string, string> => { const originals = [...ids]; originals.forEach(id => reserved.add(id)); return new Map(originals.map(id => [id, fresh()])); };
  const nodeMap = mapping(sourceIds), sketchMap = mapping(sketchIds), parameterMap = mapping(parameterIds);
  const materialMap = mapping(new Set([...sourceIds].map(id => (document.scene.nodes[id] as Extract<SceneNode, { materialId: string }>).materialId)));
  const remap = (value: unknown, local = new Map<string, string>()): unknown => {
    if (typeof value === 'string') return local.get(value) ?? value;
    if (!value || typeof value !== 'object') return value;
    if ('type' in value && value.type === 'parameter' && 'id' in value) return { type: 'parameter', id: parameterMap.get(value.id as string)! };
    if (Array.isArray(value)) return value.map(item => remap(item, local));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [local.get(key) ?? key, key === 'name' ? item : remap(item, local)]));
  };
  const names = new Set(Object.values(document.scene.parameters).map(parameter => parameter.name));
  for (const [old, id] of parameterMap) {
    const parameter = remap(document.scene.parameters[old]) as typeof document.scene.parameters[string]; let suffix = '_copy', serial = 1;
    while (names.has(parameter.name.slice(0, 64 - suffix.length) + suffix)) suffix = `_copy${++serial}`;
    parameter.name = parameter.name.slice(0, 64 - suffix.length) + suffix; names.add(parameter.name); document.scene.parameters[id] = parameter;
  }
  for (const [old, id] of sketchMap) {
    const sketch = document.scene.sketches[old]!, system = document.scene.sketchConstraints[old];
    const local = mapping(new Set([...Object.keys(sketch.primitives), ...sketch.retiredPrimitiveIds, ...Object.keys(system?.constructionLines ?? {}), ...(system?.retiredConstructionIds ?? []), ...Object.keys(system?.constraints ?? {}), ...(system?.retiredConstraintIds ?? [])]));
    document.scene.sketches[id] = remap(sketch, local) as typeof sketch;
    if (system) document.scene.sketchConstraints[id] = remap(system, local) as typeof system;
  }
  for (const [old, id] of materialMap) document.scene.materials[id] = copy(document.scene.materials[old]!);
  const groupId = fresh();
  document.scene.nodes[groupId] = { kind: 'group', name: `${[...definition.name].slice(0, 240).join('')} 独立源`, parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() };
  for (const [old, id] of nodeMap) {
    const node = remap(document.scene.nodes[old]) as Extract<SceneNode, { materialId: string }>;
    node.parentId = groupId; node.materialId = materialMap.get(node.materialId)!;
    if (node.kind === 'boolean') node.operands = node.operands.map(input => nodeMap.get(input)!) as [string, string];
    if (node.kind === 'extrusion' || node.kind === 'revolve') node.sketchId = sketchMap.get(node.sketchId)!;
    document.scene.nodes[id] = node;
  }
  const definitionId = fresh(); document.scene.components[definitionId] = { name: `${[...definition.name].slice(0, 250).join('')} 副本`, nodeIds: definition.nodeIds.map(id => nodeMap.get(id)!) };
  instance.definitionId = definitionId;
}
