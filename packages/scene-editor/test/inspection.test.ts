import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { clearanceMeshes, DEFAULT_INSPECTION, SceneInspection, sectionPlane, surfaceHit, visibleBounds } from '../src/inspection.js';

function fixture() {
  const root = new THREE.Group(), front = new THREE.Group(), back = new THREE.Group();
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
  const frontMesh = new THREE.Mesh(geometry, material), backMesh = new THREE.Mesh(geometry, material);
  front.userData.nodeId = 'front'; back.userData.nodeId = 'back'; frontMesh.userData.nodeId = 'back';
  front.add(frontMesh); back.add(backMesh); front.position.z = 2;
  root.add(front, back); root.updateMatrixWorld(true);
  const objects = new Map([['front', front], ['back', back]]);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.z = 5; camera.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(), camera);
  const pick = (plane?: THREE.Plane | null) => surfaceHit(ray, root, camera, objects, plane);
  return { root, front, back, frontMesh, backMesh, camera, pick };
}

describe('viewport-only inspection', () => {
  it('resolves the registered owner rather than nested asset metadata and skips hidden or clipped faces', () => {
    const { root, front, camera, pick } = fixture();
    expect(pick()?.nodeId).toBe('front'); expect(pick()?.point.z).toBe(2.5);
    const settings = { ...DEFAULT_INSPECTION, mode: 'section', axis: 'z' } as const;
    expect(pick(sectionPlane(settings, visibleBounds([root])))?.nodeId).toBe('back');
    expect(pick(sectionPlane({ ...settings, reversed: true }, visibleBounds([root])))?.nodeId).toBe('front');
    front.visible = false;
    expect(visibleBounds([root]).max.z).toBe(0.5); expect(pick()?.nodeId).toBe('back');
    camera.far = 3; camera.updateProjectionMatrix(); expect(pick()).toBeNull();
    camera.far = 10; camera.near = 6; camera.updateProjectionMatrix(); expect(pick()).toBeNull();
  });

  it('transforms triangle normals through scaled parents and orients them toward the camera', () => {
    const { root, front, frontMesh, pick } = fixture();
    frontMesh.rotation.y = Math.PI / 6; front.scale.set(2, 1, 1); root.updateMatrixWorld(true);
    expect(pick()!.normal.distanceTo(new THREE.Vector3(0.25, 0, Math.sqrt(3) / 2).normalize())).toBeLessThan(1e-6);
  });

  it('restores original materials even on errors and excludes clearance helpers from the cut range', () => {
    const { root, frontMesh, backMesh } = fixture(), inspection = new SceneInspection();
    const original = backMesh.material;
    clearanceMeshes.add(frontMesh);
    for (const mode of ['clay', 'wireframe', 'section'] as const) {
      inspection.update({ ...DEFAULT_INSPECTION, mode, axis: 'z' }, root);
      expect(() => inspection.withMaterials(root, () => {
        expect(frontMesh.material).toBe(original); expect(backMesh.material).not.toBe(original);
        expect(backMesh.material.wireframe).toBe(mode === 'wireframe'); throw new Error('render failure');
      })).toThrow('render failure');
      expect(backMesh.material).toBe(original);
    }
    expect(inspection.cut?.constant).toBeCloseTo(0);
    inspection.update(DEFAULT_INSPECTION, root); expect(inspection.cut).toBeNull(); inspection.dispose();
  });
});
