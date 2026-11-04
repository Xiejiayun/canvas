import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const VIEW_LIGHTING_LABELS = { studio: '中性棚拍', authored: '原始光照' } as const;
export type ViewLightingMode = keyof typeof VIEW_LIGHTING_LABELS;
export const DEFAULT_VIEW_LIGHTING: ViewLightingMode = 'studio';

/** The studio is a local viewing aid; no image or URL enters the document. */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const room = new RoomEnvironment(), generator = new THREE.PMREMGenerator(renderer);
  const previous = { target: renderer.getRenderTarget(), face: renderer.getActiveCubeFace(), mip: renderer.getActiveMipmapLevel(), toneMapping: renderer.toneMapping, autoClear: renderer.autoClear, xr: renderer.xr.enabled };
  try { return generator.fromScene(room, 0.04); }
  finally {
    // RoomEnvironment.dispose releases its geometry/materials. InstancedMesh owns
    // separate instance buffers, which also need disposal after the six captures.
    room.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
    room.dispose(); generator.dispose();
    // PMREM changes these during capture; also restore them when capture fails.
    renderer.toneMapping = previous.toneMapping; renderer.autoClear = previous.autoClear; renderer.xr.enabled = previous.xr;
    renderer.setRenderTarget(previous.target, previous.face, previous.mip);
  }
}

/** Visible receivers and casters only: hidden feature sources must not dilute resolution. */
export function shadowBounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  root.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh) || (!object.castShadow && !object.receiveShadow)) return;
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    if (object.geometry.boundingBox) bounds.union(object.geometry.boundingBox.clone().applyMatrix4(object.matrixWorld));
  });
  return bounds;
}

/**
 * Directional illumination depends on direction, not position. Translate its
 * derived light and target together so the shadow camera covers this scene,
 * including scenes away from the origin or much smaller than the default 10 m.
 */
export function fitDirectionalShadow(light: THREE.DirectionalLight, bounds: THREE.Box3): void {
  if (bounds.isEmpty() || !light.castShadow) return;
  light.updateWorldMatrix(true, false); light.target.updateWorldMatrix(true, false);
  const direction = light.getWorldPosition(new THREE.Vector3()).sub(light.target.getWorldPosition(new THREE.Vector3()));
  if (direction.lengthSq() === 0) return;
  direction.normalize();
  const sphere = bounds.getBoundingSphere(new THREE.Sphere()), radius = Math.max(sphere.radius, 1e-5);
  const worldPosition = sphere.center.clone().addScaledVector(direction, radius * 2.2);
  light.position.copy(light.parent ? light.parent.worldToLocal(worldPosition) : worldPosition);
  const target = sphere.center.clone();
  light.target.position.copy(light.target.parent ? light.target.parent.worldToLocal(target) : target);
  light.updateWorldMatrix(true, false); light.target.updateWorldMatrix(true, false);
  light.shadow.updateMatrices(light);
  const camera = light.shadow.camera, viewBounds = bounds.clone().applyMatrix4(camera.matrixWorldInverse), padding = radius * 0.04;
  camera.left = viewBounds.min.x - padding; camera.right = viewBounds.max.x + padding;
  camera.bottom = viewBounds.min.y - padding; camera.top = viewBounds.max.y + padding;
  camera.near = Math.max(radius * 0.01, -viewBounds.max.z - padding);
  camera.far = Math.max(camera.near + radius, -viewBounds.min.z + padding);
  camera.updateProjectionMatrix(); light.shadow.updateMatrices(light);
  const resolution = 2048;
  if (light.shadow.mapSize.x !== resolution || light.shadow.mapSize.y !== resolution) {
    // Three allocates a shadow target only when map is null; changing mapSize
    // alone after a first render would leave the old allocation in use.
    light.shadow.map?.dispose(); light.shadow.map = null;
    light.shadow.mapPass?.dispose(); light.shadow.mapPass = null;
    light.shadow.mapSize.set(resolution, resolution);
  }
  light.shadow.bias = -0.00005;
  light.shadow.normalBias = Math.max(camera.right - camera.left, camera.top - camera.bottom) / resolution * 0.35;
}

export function fitSceneShadows(root: THREE.Object3D, lights: ReadonlySet<THREE.Light>): void {
  const directional = [...lights].filter((light): light is THREE.DirectionalLight => light instanceof THREE.DirectionalLight && light.castShadow);
  if (!directional.length) return;
  const bounds = shadowBounds(root);
  for (const light of directional) fitDirectionalShadow(light, bounds);
}
