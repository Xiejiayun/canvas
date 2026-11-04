import * as THREE from 'three';
import type { AnySavedView, SavedView } from '@societas/scene-core';

export type CameraMode = 'perspective' | 'top' | 'front' | 'right';
export type SceneCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export function framingDistance(bounds: THREE.Box3, camera: THREE.PerspectiveCamera): number {
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const vertical = THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2, horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  // Fit both axes at the object's scale; the floor only protects degenerate bounds.
  return Math.max(radius / Math.sin(Math.min(vertical, horizontal)) * 1.1, 1e-6);
}

export function cameraVerticalSpan(camera: SceneCamera, target: THREE.Vector3): number {
  return camera instanceof THREE.PerspectiveCamera
    ? 2 * camera.position.distanceTo(target) * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2)
    : (camera.top - camera.bottom) / camera.zoom;
}

/** Local observation state. Only an explicit save writes a document view. */
export class ViewportCamera {
  readonly target = new THREE.Vector3();
  private perspective = new THREE.PerspectiveCamera(45, 1, 0.01, 10_000);
  private active: SceneCamera = this.perspective;
  private mode: CameraMode = 'perspective';
  private direction = new THREE.Vector3(1, 0.6, 1).normalize();
  private aspect = 1;

  get camera(): SceneCamera { return this.active; }
  get cameraMode(): CameraMode { return this.mode; }

  setMode(mode: CameraMode): void {
    if (mode === this.mode) return;
    const height = cameraVerticalSpan(this.active, this.target) || 0.01;
    const distance = Math.max(this.active.position.distanceTo(this.target), 0.05);
    if (this.mode === 'perspective' && this.active.position.distanceToSquared(this.target) > 0) this.direction.copy(this.active.position).sub(this.target).normalize();
    if (mode === 'perspective') {
      this.active = this.perspective;
      this.active.position.copy(this.target).addScaledVector(this.direction, height / (2 * Math.tan(THREE.MathUtils.degToRad(this.perspective.getEffectiveFOV()) / 2)));
    } else {
      const camera = new THREE.OrthographicCamera(-height * this.aspect / 2, height * this.aspect / 2, height / 2, -height / 2, 0.01, this.active.far);
      const direction = mode === 'top' ? new THREE.Vector3(0, 1, 0) : mode === 'front' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      if (mode === 'top') camera.up.set(0, 0, -1);
      camera.position.copy(this.target).addScaledVector(direction, distance);
      this.active = camera;
    }
    this.mode = mode;
    this.updateCamera();
  }

  resize(aspect: number): void {
    this.aspect = aspect; this.perspective.aspect = aspect; this.perspective.updateProjectionMatrix();
    if (this.active instanceof THREE.OrthographicCamera) {
      const halfHeight = (this.active.top - this.active.bottom) / 2;
      this.active.left = -halfHeight * aspect; this.active.right = halfHeight * aspect;
      this.active.updateProjectionMatrix();
    }
  }

  setView(view: AnySavedView): void {
    this.setMode(view.projection === 'perspective' ? 'perspective' : view.orientation);
    this.target.fromArray(view.target);
    if (view.projection === 'perspective') {
      this.perspective.position.fromArray(view.position); this.perspective.fov = view.fovDegrees;
    } else {
      const camera = this.active as THREE.OrthographicCamera, half = view.verticalSpan / 2;
      camera.zoom = 1; camera.top = half; camera.bottom = -half; camera.left = -half * this.aspect; camera.right = half * this.aspect;
      const direction = view.orientation === 'top' ? new THREE.Vector3(0, 1, 0) : view.orientation === 'front' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      camera.position.copy(this.target).addScaledVector(direction, view.distance);
    }
    this.updateCamera();
  }

  savedView(name: string): SavedView;
  savedView(name: string, allowOrthographic: boolean): AnySavedView;
  savedView(name: string, allowOrthographic = false): AnySavedView {
    if (!(this.active instanceof THREE.PerspectiveCamera)) {
      if (!allowOrthographic || this.mode === 'perspective') throw new Error('正交视图暂不支持保存为文档视角，请切换透视视图');
      return { name, projection: 'orthographic', orientation: this.mode, target: this.target.toArray(), distance: this.active.position.distanceTo(this.target), verticalSpan: cameraVerticalSpan(this.active, this.target) };
    }
    return { name, projection: 'perspective', position: this.active.position.toArray(), target: this.target.toArray(), fovDegrees: this.active.fov };
  }

  focus(bounds: THREE.Box3): void {
    const camera = this.active, center = bounds.getCenter(new THREE.Vector3()), radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
    const direction = camera.position.clone().sub(this.target).normalize();
    if (direction.lengthSq() === 0) direction.copy(this.direction);
    let distance: number;
    if (camera instanceof THREE.PerspectiveCamera) distance = framingDistance(bounds, camera);
    else {
      camera.updateMatrixWorld(true);
      const size = bounds.clone().applyMatrix4(camera.matrixWorldInverse).getSize(new THREE.Vector3());
      const height = Math.max(size.y, size.x / this.aspect, 0.000001) * 1.1;
      camera.zoom = 1; camera.top = height / 2; camera.bottom = -height / 2; camera.left = -height * this.aspect / 2; camera.right = height * this.aspect / 2;
      distance = Math.max(radius * 2, 0.3);
    }
    this.target.copy(center); camera.position.copy(center).addScaledVector(direction, distance);
    this.updateCamera();
  }

  private updateCamera(): void {
    const distance = this.active.position.distanceTo(this.target);
    // Close orthographic inspection must remain visible when returning to perspective.
    this.active.near = Math.min(0.01, Math.max(distance / 100, 1e-8)); this.active.far = Math.max(10_000, distance * 2);
    this.active.lookAt(this.target); this.active.updateProjectionMatrix(); this.active.updateMatrixWorld(true);
  }
}
