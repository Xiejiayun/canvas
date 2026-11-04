import * as THREE from 'three';
import { descendantsOf, evaluateSceneGeometry, resolveNodeGeometry, nodeBounds, isNodeVisible, worldMatrix, type SceneDocument } from '@societas/scene-core';

export interface SnapSettings { grid: boolean; step: number; bounds: boolean; plane: 'xz' | 'xy' | 'yz'; axis: 'all' | 'x' | 'y' | 'z' }
export const DEFAULT_SNAP_SETTINGS: SnapSettings = Object.freeze({ grid: false, step: 0.01, bounds: false, plane: 'xz', axis: 'all' });
export interface SnapTarget { nodeId: string; position: THREE.Vector3 }
export interface SnapResult { position: THREE.Vector3; kind: 'grid' | 'bounds' | null; target?: SnapTarget }
const axes = ['x', 'y', 'z'] as const;

/** Display a bounded number of grid lines; every line is still a snap-grid multiple. */
export function gridDisplayStep(step: number): number {
  if (!Number.isFinite(step) || step < 0.00001 || step > 10000) throw new Error('网格步长必须在 0.01–10000000 毫米之间');
  return step * Math.max(1, Math.ceil(0.5 / step));
}

/** These are generated shape world AABB corners, not mesh vertices or points on curved surfaces. */
export function collectSnapTargets(document: SceneDocument, excluded: ReadonlySet<string>): SnapTarget[] {
  const targets: SnapTarget[] = [];
  const evaluation = document.version !== 1 ? evaluateSceneGeometry(document) : undefined;
  for (const [nodeId, node] of Object.entries(document.scene.nodes)) {
    if (node.kind !== 'primitive' && node.kind !== 'parametric-box' && node.kind !== 'extrusion' && node.kind !== 'revolve' && node.kind !== 'boolean' && node.kind !== 'component-instance' || excluded.has(nodeId) || !isNodeVisible(document, nodeId)) continue;
    let bounds: THREE.Box3;
    if (node.kind === 'component-instance') {
      const value = nodeBounds(document, nodeId, evaluation); if (!value) continue;
      bounds = new THREE.Box3(new THREE.Vector3(...value.min), new THREE.Vector3(...value.max));
    } else {
      const g = resolveNodeGeometry(document, nodeId, evaluation)!;
      const world = new THREE.Matrix4().fromArray(worldMatrix(document, nodeId));
      if (g.type === 'mesh') bounds = new THREE.Box3(new THREE.Vector3(...g.bounds.min), new THREE.Vector3(...g.bounds.max)).applyMatrix4(world);
      else {
        const half = g.type === 'box' ? new THREE.Vector3(g.width, g.height, g.depth).multiplyScalar(0.5)
        : g.type === 'sphere' ? new THREE.Vector3(g.radius, g.radius, g.radius)
        : g.type === 'cylinder' ? new THREE.Vector3(Math.max(g.radiusTop, g.radiusBottom), g.height / 2, Math.max(g.radiusTop, g.radiusBottom))
        : new THREE.Vector3(g.width / 2, g.height / 2, 0);
        bounds = new THREE.Box3(half.clone().negate(), half).applyMatrix4(world);
      }
    }
    // A planar primitive has coincident corners. Keep each target only once.
    for (const x of new Set([bounds.min.x, bounds.max.x])) for (const y of new Set([bounds.min.y, bounds.max.y])) for (const z of new Set([bounds.min.z, bounds.max.z])) targets.push({ nodeId, position: new THREE.Vector3(x, y, z) });
  }
  return targets;
}

export function excludedSnapNodes(document: SceneDocument, ids: string[]): Set<string> {
  return new Set(ids.flatMap(id => descendantsOf(document, id)));
}

function screenPoint(point: THREE.Vector3, camera: THREE.Camera, size: { width: number; height: number }): THREE.Vector2 | null {
  const projected = point.clone().project(camera);
  return size.width > 0 && size.height > 0 && [projected.x, projected.y, projected.z].every(Number.isFinite) && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && Math.abs(projected.z) <= 1
    ? new THREE.Vector2((projected.x + 1) * size.width / 2, (1 - projected.y) * size.height / 2) : null;
}

/** Constrain first and last, so snapping cannot move an inactive or locked world axis. */
export function snapTranslation(raw: THREE.Vector3, start: THREE.Vector3, settings: SnapSettings, activeAxis: string, camera: THREE.Camera, size: { width: number; height: number }, targets: readonly SnapTarget[], visible: (target: SnapTarget) => boolean): SnapResult {
  const allowed = axes.filter(axis => activeAxis.includes(axis.toUpperCase()) && (settings.axis === 'all' || settings.axis === axis));
  const position = start.clone(); for (const axis of allowed) position[axis] = raw[axis];
  if (position.distanceToSquared(start) < 1e-24) return { position: start.clone(), kind: null };
  camera.updateMatrixWorld(true);
  const screen = settings.bounds ? screenPoint(position, camera, size) : null;
  let closest: SnapTarget | undefined, distance = 10;
  if (screen) for (const target of targets) {
    if (axes.some(axis => !allowed.includes(axis) && Math.abs(target.position[axis] - start[axis]) > 1e-7 * Math.max(1, Math.abs(start[axis]), Math.abs(target.position[axis])))) continue;
    const point = screenPoint(target.position, camera, size); if (!point) continue;
    const next = point.distanceTo(screen);
    if (next < distance && visible(target)) { closest = target; distance = next; }
  }
  if (closest) {
    for (const axis of allowed) position[axis] = closest.position[axis];
    return { position, kind: 'bounds', target: closest };
  }
  if (settings.grid) {
    for (const axis of allowed) position[axis] = Math.round(position[axis] / settings.step) * settings.step;
    return { position, kind: 'grid' };
  }
  return { position, kind: null };
}

/** Selected previews and the target's own surface do not occlude their snap marker. */
export function snapTargetVisible(target: SnapTarget, root: THREE.Object3D, camera: THREE.Camera, excluded: ReadonlySet<string>): boolean {
  const projected = target.position.clone().project(camera), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(projected.x, projected.y), camera);
  ray.far = Math.max(0, ray.ray.origin.distanceTo(target.position) - 1e-7);
  return !ray.intersectObject(root, true).some(hit => {
    let nodeId: string | undefined;
    for (let object: THREE.Object3D | null = hit.object; object; object = object.parent) {
      if (!object.visible) return false;
      if (nodeId === undefined && typeof object.userData['nodeId'] === 'string') nodeId = object.userData['nodeId'];
    }
    return nodeId !== target.nodeId && (nodeId === undefined || !excluded.has(nodeId));
  });
}
