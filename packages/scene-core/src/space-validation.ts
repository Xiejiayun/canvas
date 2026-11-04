import { spaceDocumentSchema, validateSchema } from './schema.js';
import { SceneError, type MechanismDocument, type OrthographicSavedView, type SavedView, type SpaceDocument, type SceneNode, type Vec3 } from './types.js';

/** Fixed world-axis views use the same camera directions as the viewport. */
export function orthographicViewPosition(view: OrthographicSavedView): Vec3 {
  const position: Vec3 = [...view.target];
  const axis = view.orientation === 'top' ? 1 : view.orientation === 'front' ? 2 : 0;
  position[axis] += view.distance;
  if (!position.every(Number.isFinite) || position[axis] === view.target[axis]) throw new SceneError('invalid_camera', 'Orthographic camera distance must remain representable at its target');
  return position;
}

/** Validate roles before projecting format 10 into the unchanged geometry evaluator. */
export function validateSpaceMetadata(document: SpaceDocument): void {
  for (const view of Object.values(document.scene.views)) {
    if (view.projection === 'orthographic') orthographicViewPosition(view);
    else if (view.position.every((value, axis) => value === view.target[axis])) throw new SceneError('invalid_camera', 'Camera position and target must differ');
  }
  const { nodes, components, joints, fixedInstances } = document.scene;
  const sources = new Set([
    ...Object.values(nodes).flatMap(node => node.kind === 'boolean' ? node.operands : []),
    ...Object.values(components).flatMap(component => component.nodeIds),
    ...fixedInstances, ...Object.values(joints).flatMap(joint => [joint.parent.instanceId, joint.child.instanceId]),
  ]);
  const ancestors = (id: string): Set<string> => {
    const result = new Set<string>(); let cursor: string | null = id;
    while (cursor !== null) {
      if (result.has(cursor)) throw new SceneError('hierarchy_cycle', 'Clearance zone hierarchy contains a cycle');
      result.add(cursor);
      const node: SceneNode | undefined = nodes[cursor]; if (!node) throw new SceneError('missing_node', `Node ${cursor} does not exist`);
      cursor = node.parentId;
    }
    return result;
  };
  for (const id of document.scene.clearanceZones) {
    const node = nodes[id];
    if (!node || !(node.kind === 'parametric-box' || node.kind === 'primitive' && node.geometry.type === 'box')) throw new SceneError('invalid_clearance_zone', 'A clearance zone must reference an existing closed box');
    const lineage = ancestors(id);
    for (const source of sources) if (lineage.has(source) || ancestors(source).has(id)) throw new SceneError('clearance_zone_in_use', 'Clearance zones cannot be component/Boolean sources or participate in assembly motion');
  }
}

/** Cameras and roles do not affect geometry. Only this validated, transient copy
 * adapts new camera metadata to the legacy evaluator's required perspective map. */
export function spaceGeometrySource(document: SpaceDocument): MechanismDocument {
  validateSchema(document, spaceDocumentSchema); validateSpaceMetadata(document);
  const { clearanceZones, views, ...scene } = document.scene;
  void clearanceZones;
  const geometryViews: Record<string, SavedView> = Object.fromEntries(Object.entries(views).map(([id, view]) => [id, view.projection === 'perspective' ? view : {
    name: view.name, projection: 'perspective' as const, position: orthographicViewPosition(view), target: view.target, fovDegrees: 45,
  }]));
  return { ...document, version: 9, scene: { ...scene, views: geometryViews } };
}
