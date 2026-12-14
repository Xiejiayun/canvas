import * as THREE from 'three';

export type InspectionMode = 'material' | 'clay' | 'wireframe' | 'section';
export interface InspectionSettings {
  mode: InspectionMode; grid: boolean; axis: 'x' | 'y' | 'z'; fraction: number; reversed: boolean;
}
export const DEFAULT_INSPECTION: InspectionSettings = { mode: 'material', grid: true, axis: 'x', fraction: 0.5, reversed: false };
export const clearanceMeshes = new WeakSet<THREE.Mesh>();

export function visibleBounds(objects: THREE.Object3D[], excludeZones = false): THREE.Box3 {
  const box = new THREE.Box3(), part = new THREE.Box3();
  for (const object of objects) {
    object.updateWorldMatrix(true, true);
    object.traverseVisible(child => {
      if (!(child instanceof THREE.Mesh) || excludeZones && clearanceMeshes.has(child)) return;
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      box.union(part.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld));
    });
  }
  return box;
}

export function sectionPlane(settings: InspectionSettings, bounds: THREE.Box3): THREE.Plane | null {
  if (settings.mode !== 'section' || bounds.isEmpty()) return null;
  const { axis, reversed, fraction } = settings;
  const offset = THREE.MathUtils.lerp(bounds.min[axis], bounds.max[axis], fraction);
  const normal = new THREE.Vector3(); normal[axis] = reversed ? 1 : -1;
  return new THREE.Plane(normal, -normal[axis] * offset);
}

export interface SurfaceHit { point: THREE.Vector3; normal: THREE.Vector3; nodeId: string }
export interface ViewportPick { ray: THREE.Ray; hit: SurfaceHit | null }

export function surfaceHit(raycaster: THREE.Raycaster, root: THREE.Object3D, camera: THREE.Camera, objects: ReadonlyMap<string, THREE.Object3D>, cut?: THREE.Plane | null): SurfaceHit | null {
  for (const hit of raycaster.intersectObject(root, true)) {
    if (!hit.face || !(hit.object instanceof THREE.Mesh) || (cut && cut.distanceToPoint(hit.point) < 0)) continue;
    const depth = hit.point.clone().project(camera).z;
    if (!(depth >= -1 && depth <= 1)) continue;
    let nodeId: string | undefined, visible = true;
    for (let current: THREE.Object3D | null = hit.object; current; current = current.parent) {
      if (!current.visible) { visible = false; break; }
      const id = current.userData['nodeId'];
      if (!nodeId && typeof id === 'string' && objects.get(id) === current) nodeId = id;
    }
    if (!visible || !nodeId) continue;
    const normal = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    if (normal.dot(raycaster.ray.direction) > 0) normal.negate();
    return { nodeId, point: hit.point, normal };
  }
  return null;
}

export class SceneInspection {
  settings = DEFAULT_INSPECTION;
  cut: THREE.Plane | null = null;
  private clay = new THREE.MeshStandardMaterial({ color: '#e4e1da', roughness: 0.78, side: THREE.DoubleSide });
  private wire = new THREE.MeshBasicMaterial({ color: '#245a51', wireframe: true, side: THREE.DoubleSide });
  private section = new THREE.MeshStandardMaterial({ color: '#bed5d2', roughness: 0.7, side: THREE.DoubleSide, clipShadows: true });

  update(settings: InspectionSettings, root?: THREE.Object3D): void {
    this.settings = settings;
    this.cut = settings.mode === 'section' && root ? sectionPlane(settings, visibleBounds([root], true)) : null;
    this.section.clippingPlanes = this.cut ? [this.cut] : null;
  }

  withMaterials<Result>(root: THREE.Object3D, action: () => Result): Result {
    const { mode } = this.settings;
    if (mode === 'material') return action();
    const material = mode === 'clay' ? this.clay : mode === 'section' ? this.section : this.wire;
    const saved: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
    try {
      root.traverseVisible(object => {
        if (!(object instanceof THREE.Mesh) || clearanceMeshes.has(object)) return;
        saved.push([object, object.material]); object.material = material;
      });
      return action();
    } finally {
      for (const [mesh, original] of saved) mesh.material = original;
    }
  }

  dispose(): void { this.clay.dispose(); this.wire.dispose(); this.section.dispose(); }
}
