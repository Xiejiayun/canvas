import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { inspectGlb } from '@societas/scene-core';
import { cloneAssetMesh, projectObjectAnchor, framingDistance, releaseSceneResources } from '../src/viewport.js';
import { makeGlb, triangleFixture } from './glb-fixtures.js';

describe('Scene resource disposal', () => {
  it.each([THREE.PointLight, THREE.SpotLight, THREE.DirectionalLight])('releases shadow render targets together with scene resources for %s', Light => {
    const light = new Light(), root = new THREE.Group(), geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const shadowMap = new THREE.WebGLRenderTarget(16, 16), shadowPass = new THREE.WebGLRenderTarget(16, 16);
    light.shadow.map = shadowMap; light.shadow.mapPass = shadowPass;
    const mapDisposed = vi.fn(), passDisposed = vi.fn(), geometryDisposed = vi.fn(), materialDisposed = vi.fn(), leaseReleased = vi.fn();
    shadowMap.addEventListener('dispose', mapDisposed); shadowPass.addEventListener('dispose', passDisposed);
    geometry.addEventListener('dispose', geometryDisposed); material.addEventListener('dispose', materialDisposed);
    root.add(light, new THREE.Mesh(geometry, material));
    releaseSceneResources({ root, objects: new Map(), geometries: new Set([geometry]), materials: new Set([material]), lights: new Set([light]), leases: [{ gltf: {} as never, release: leaseReleased }] });
    for (const listener of [mapDisposed, passDisposed, geometryDisposed, materialDisposed, leaseReleased]) expect(listener).toHaveBeenCalledTimes(1);
    expect(root.children).toHaveLength(0);
  });
});

describe('GLTFLoader resource boundary', () => {
  it('rejects invalid unselected scenes that the real loader also consumes', async () => {
    const fixture = triangleFixture(); fixture.json.scenes = [{ nodes: [0] }, { nodes: [9] }];
    const bytes = makeGlb(fixture.json, fixture.binary);
    expect(() => inspectGlb(bytes, { sceneIndex: 0 })).toThrow('out of bounds');
    await expect(new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')).rejects.toThrow();
  });
  it('applies source TRS once even when the loader has transformed its cached mesh dependency', async () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/hierarchy-box.glb', import.meta.url)));
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    const source = await gltf.parser.getDependency('mesh', 0) as THREE.Object3D;
    // This is the actual loader behavior that caused the double transform.
    expect(source.position.y).toBeCloseTo(0.1); expect(source.scale.x).toBeCloseTo(0.4);
    const sourceNodes = new Set<THREE.Object3D>(await Promise.all([0, 1].map(index => gltf.parser.getDependency('node', index))));
    const primitive = cloneAssetMesh(source, undefined, sourceNodes);
    const node = new THREE.Group(); node.position.set(0, 0.1, 0); node.scale.set(0.4, 0.4, 0.4); node.add(primitive);
    const parent = new THREE.Group(); parent.position.set(0.3, 0.05, -0.2); parent.rotation.y = Math.PI / 2; parent.add(node); parent.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(parent);
    [0.15, 0.05, -0.4].forEach((value, index) => expect(box.min.toArray()[index]).toBeCloseTo(value, 5));
    [0.45, 0.25, 0].forEach((value, index) => expect(box.max.toArray()[index]).toBeCloseTo(value, 5));
    expect(source.position.y).toBeCloseTo(0.1); expect(source.scale.x).toBeCloseTo(0.4);
  });
  it.each([1, 2])('keeps %i mesh primitives while excluding source node descendants in a multi-scene GLB', async primitiveCount => {
    const fixture = triangleFixture();
    const primitives = Array.from({ length: primitiveCount }, () => ({ attributes: { POSITION: 0 } }));
    fixture.json['meshes'] = [{ primitives }, { primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ attributes: { POSITION: 0 } }] }];
    fixture.json['nodes'] = [{ mesh: 0, translation: [2, 3, 4], children: [1] }, { mesh: 1, translation: [0, 5, 0] }, { mesh: 2 }];
    fixture.json['scenes'] = [{ nodes: [0] }, { nodes: [2] }];
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(makeGlb(fixture.json, fixture.binary)).buffer, '');
    const source = await gltf.parser.getDependency('mesh', 0) as THREE.Object3D;
    const nodes = new Set<THREE.Object3D>(await Promise.all([0, 1].map(index => gltf.parser.getDependency('node', index))));
    const sourceChild = await gltf.parser.getDependency('node', 1) as THREE.Object3D;
    expect(source.children).toContain(sourceChild);
    if (primitiveCount > 1) source.children[0]!.position.x = 0.25;
    const cloned = cloneAssetMesh(source, undefined, nodes);
    let count = 0; cloned.traverse(object => { if (object instanceof THREE.Mesh) count++; });
    expect(count).toBe(primitiveCount);
    expect(cloned.position.toArray()).toEqual([0, 0, 0]);
    if (primitiveCount > 1) expect(cloned.children[0]!.position.x).toBe(0.25);
    expect(source.children).toContain(sourceChild); expect(source.position.toArray()).toEqual([2, 3, 4]);
  });
  it('clones materials per instance while sharing immutable geometry', () => {
    const source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.6 }));
    const first = cloneAssetMesh(source, { baseColor: '#ef4444' }, new Set()) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const second = cloneAssetMesh(source, undefined, new Set()) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(first.material).not.toBe(second.material); expect(second.material).not.toBe(source.material);
    expect(first.geometry).toBe(second.geometry);
    expect(first.material.color.getHexString()).toBe('ef4444'); expect(second.material.color.getHexString()).toBe('2563eb');
    first.material.dispose(); expect(second.material.color.getHexString()).toBe('2563eb');
    source.geometry.dispose(); source.material.dispose(); second.material.dispose();
  });
});

describe('Comment anchor projection', () => {
  const rect = { left: 20, top: 30, width: 800, height: 600 };
  function scene() {
    const root = new THREE.Group(), node = new THREE.Group(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    node.add(mesh); root.add(node);
    const camera = new THREE.PerspectiveCamera(45, rect.width / rect.height, 0.01, 100);
    camera.position.set(0, 0, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); root.updateMatrixWorld(true);
    return { root, node, mesh, camera };
  }
  it('projects the object in CSS pixels and keeps camera/object transforms unchanged', () => {
    const { root, node, mesh, camera } = scene();
    const before = { camera: camera.position.toArray(), rotation: camera.quaternion.toArray(), node: node.position.toArray() };
    expect(projectObjectAnchor(node, root, camera, rect)).toEqual({ status: 'visible', rect: { left: 414, top: 324, width: 12, height: 12 } });
    expect({ camera: camera.position.toArray(), rotation: camera.quaternion.toArray(), node: node.position.toArray() }).toEqual(before);
    mesh.geometry.dispose(); mesh.material.dispose();
  });
  it('distinguishes absent, ancestor-hidden, offscreen and unavailable objects without false anchors', () => {
    const { root, node, mesh, camera } = scene();
    expect(projectObjectAnchor(undefined, root, camera, rect)).toEqual({ status: 'missing' });
    root.visible = false; expect(projectObjectAnchor(node, root, camera, rect)).toEqual({ status: 'hidden' }); root.visible = true;
    node.position.x = 20; root.updateMatrixWorld(true); expect(projectObjectAnchor(node, root, camera, rect)).toEqual({ status: 'offscreen' });
    node.position.set(0, 0, 10); root.updateMatrixWorld(true); expect(projectObjectAnchor(node, root, camera, rect)).toEqual({ status: 'offscreen' });
    expect(projectObjectAnchor(node, root, camera, { ...rect, width: 0 })).toEqual({ status: 'unavailable' });
    mesh.geometry.dispose(); mesh.material.dispose();
  });
  it('reports an occluder but does not mistake the object own child geometry or hidden occluders for one', () => {
    const { root, node, mesh, camera } = scene(), blocker = new THREE.Mesh(mesh.geometry, mesh.material);
    blocker.position.z = 2; root.add(blocker); root.updateMatrixWorld(true);
    expect(projectObjectAnchor(node, root, camera, rect)).toEqual({ status: 'occluded' });
    blocker.visible = false; expect(projectObjectAnchor(node, root, camera, rect).status).toBe('visible');
    mesh.geometry.dispose(); mesh.material.dispose();
  });
});

describe('Object focus framing', () => {
  it.each([0.35, 0.8, 2.5])('keeps the entire object inside a viewport with aspect %s', aspect => {
    const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(2, 1, 0.5));
    const camera = new THREE.PerspectiveCamera(45, aspect, 0.01, 10_000), center = bounds.getCenter(new THREE.Vector3());
    const direction = new THREE.Vector3(1, 0.6, 1).normalize();
    camera.position.copy(center).addScaledVector(direction, framingDistance(bounds, camera)); camera.lookAt(center); camera.updateMatrixWorld(true);
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const projected = new THREE.Vector3(x, y, z).project(camera);
      expect(Math.abs(projected.x)).toBeLessThan(1); expect(Math.abs(projected.y)).toBeLessThan(1);
      expect(projected.z).toBeGreaterThan(-1); expect(projected.z).toBeLessThan(1);
    }
  });
});
