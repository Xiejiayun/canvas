import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { SavedView } from '@societas/scene-core';
import { ViewportCamera, cameraVerticalSpan, type CameraMode } from '../src/camera.js';

const saved: SavedView = { name: '原视角', projection: 'perspective', position: [8, 6, 9], target: [1, 2, -3], fovDegrees: 60 };
function state(): ViewportCamera { const state = new ViewportCamera(); state.resize(4 / 3); state.setView(saved); return state; }
function expectVector(actual: THREE.Vector3, expected: THREE.Vector3): void {
  actual.toArray().forEach((value, index) => expect(value).toBeCloseTo(expected.toArray()[index]!, 8));
}

describe('Local camera modes', () => {
  it.each([
    ['top', [0, 1, 0], [1, 0, 0], [0, 0, -1]],
    ['front', [0, 0, 1], [1, 0, 0], [0, 1, 0]],
    ['right', [1, 0, 0], [0, 0, -1], [0, 1, 0]]
  ] as const)('uses the expected direction and screen axes in %s view', (mode, direction, right, up) => {
    const view = state(), target = view.target.clone(); view.setMode(mode);
    expect(view.camera).toBeInstanceOf(THREE.OrthographicCamera); expect(view.cameraMode).toBe(mode);
    expectVector(view.camera.position.clone().sub(target).normalize(), new THREE.Vector3(...direction));
    expectVector(view.camera.up, new THREE.Vector3(...up));
    expectVector(target.clone().project(view.camera).setZ(0), new THREE.Vector3());
    const screenRight = target.clone().add(new THREE.Vector3(...right)).project(view.camera), screenUp = target.clone().add(new THREE.Vector3(...up)).project(view.camera);
    expect(screenRight.x).toBeGreaterThan(0); expect(screenRight.y).toBeCloseTo(0);
    expect(screenUp.y).toBeGreaterThan(0); expect(screenUp.x).toBeCloseTo(0);
    // Exercise the real control basis, including its constructor's cached camera.up.
    const orbit = new OrbitControls(view.camera); orbit.target = view.target; orbit.enableRotate = false; orbit.update(); view.camera.updateMatrixWorld(true);
    expectVector(view.camera.position.clone().sub(target).normalize(), new THREE.Vector3(...direction));
    expectVector(view.target, target);
  });

  it('keeps target, visible span and prior perspective direction through pan, zoom and mode switches', () => {
    const view = state(), originalHeight = cameraVerticalSpan(view.camera, view.target), originalDirection = view.camera.position.clone().sub(view.target).normalize();
    view.setMode('top'); expect(cameraVerticalSpan(view.camera, view.target)).toBeCloseTo(originalHeight);
    const orthographic = view.camera as THREE.OrthographicCamera;
    orthographic.zoom = 2.5; orthographic.updateProjectionMatrix();
    const pan = new THREE.Vector3(3, -1, 4); view.target.add(pan); view.camera.position.add(pan);
    const target = view.target.clone(), height = cameraVerticalSpan(view.camera, view.target);
    for (const mode of ['front', 'right', 'top', 'perspective'] as const) {
      view.setMode(mode); expectVector(view.target, target); expect(cameraVerticalSpan(view.camera, view.target)).toBeCloseTo(height);
    }
    expect(view.camera).toBeInstanceOf(THREE.PerspectiveCamera);
    expectVector(view.camera.position.clone().sub(target).normalize(), originalDirection);
    expect((view.camera as THREE.PerspectiveCamera).fov).toBe(saved.fovDegrees);
  });

  it.each(['top', 'front', 'right'] as const)('preserves %s mode, zoom, target and vertical span on resize', mode => {
    const view = state(); view.setMode(mode);
    const camera = view.camera as THREE.OrthographicCamera; camera.zoom = 3; camera.updateProjectionMatrix();
    const height = cameraVerticalSpan(camera, view.target), target = view.target.clone(), position = camera.position.clone();
    for (const aspect of [0.35, 0.8, 2.5]) {
      view.resize(aspect); expect(view.cameraMode).toBe(mode); expect(camera.zoom).toBe(3);
      expect(cameraVerticalSpan(camera, view.target)).toBeCloseTo(height);
      expect((camera.right - camera.left) / (camera.top - camera.bottom)).toBeCloseTo(aspect);
      expectVector(view.target, target); expectVector(camera.position, position);
    }
    view.setMode('perspective'); expect((view.camera as THREE.PerspectiveCamera).aspect).toBe(2.5);
  });

  it('does not replace or reset the active camera when the mode is selected again', () => {
    const view = state(); view.setMode('top'); const camera = view.camera as THREE.OrthographicCamera;
    camera.zoom = 4; view.setMode('top'); expect(view.camera).toBe(camera); expect(camera.zoom).toBe(4);
  });

  it.each([0.001, 1000])('retains the visible span and clipping range after orthographic zoom %s', zoom => {
    const view = state(); view.setMode('top'); view.camera.zoom = zoom; view.camera.updateProjectionMatrix();
    const span = cameraVerticalSpan(view.camera, view.target);
    for (const mode of ['front', 'perspective'] as const) {
      view.setMode(mode); expect(cameraVerticalSpan(view.camera, view.target)).toBeCloseTo(span, 7);
      const projected = view.target.clone().project(view.camera);
      expect(projected.z).toBeGreaterThan(-1); expect(projected.z).toBeLessThan(1);
    }
  });

  it('rejects saving an orthographic view and restores the original perspective-only SavedView', () => {
    const view = state(), before = structuredClone(saved);
    view.setMode('right'); expect(() => view.savedView('右视图')).toThrow('正交视图暂不支持保存');
    view.setView(saved); expect(view.cameraMode).toBe('perspective'); expect(view.savedView(saved.name)).toEqual(saved); expect(saved).toEqual(before);
    const snapshot = view.savedView(saved.name); snapshot.position[0] = 100; snapshot.target[0] = 100;
    expect(view.savedView(saved.name)).toEqual(saved);
  });
});

describe('Focus with perspective and orthographic cameras', () => {
  it.each((['perspective', 'top', 'front', 'right'] as CameraMode[]).flatMap(mode => [0.35, 4 / 3, 2.5].map(aspect => ({ mode, aspect }))))('frames millimetre and large prototypes at the same useful size in $mode at aspect $aspect', ({ mode, aspect }) => {
    let reference: THREE.Vector3[] | undefined;
    for (const size of [0.001, 0.03, 1, 1000]) {
      const view = state(); view.resize(aspect); view.setMode(mode);
      const bounds = new THREE.Box3(new THREE.Vector3(-size / 2, 0, -size / 2), new THREE.Vector3(size / 2, size / 3, size / 2));
      view.focus(bounds);
      const projected: THREE.Vector3[] = [];
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
        const point = new THREE.Vector3(x, y, z).project(view.camera); projected.push(point);
        expect(Math.abs(point.x)).toBeLessThan(1); expect(Math.abs(point.y)).toBeLessThan(1);
        expect(point.z).toBeGreaterThan(-1); expect(point.z).toBeLessThan(1);
      }
      const extent = Math.max(...projected.flatMap(point => [Math.abs(point.x), Math.abs(point.y)]));
      expect(extent).toBeGreaterThan(0.35);
      if (reference) projected.forEach((point, index) => {
        expect(point.x).toBeCloseTo(reference![index]!.x, 7); expect(point.y).toBeCloseTo(reference![index]!.y, 7);
      });
      reference = projected;
    }
  });
  it.each(['perspective', 'top', 'front', 'right'] as const)('keeps degenerate and extremely small bounds finite and unclipped in %s', mode => {
    for (const size of [0, 1e-12]) {
      const view = state(); view.setMode(mode);
      const center = new THREE.Vector3(1, -2, 3), half = new THREE.Vector3(size / 2, size / 2, size / 2);
      view.focus(new THREE.Box3(center.clone().sub(half), center.clone().add(half)));
      expect(view.camera.position.toArray().every(Number.isFinite)).toBe(true);
      expect(view.camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
      expect(view.camera.near).toBeGreaterThan(0); expect(view.camera.near).toBeLessThan(view.camera.position.distanceTo(view.target));
      const projected = center.clone().project(view.camera);
      expect(projected.toArray().every(Number.isFinite)).toBe(true);
      expect(projected.x).toBeCloseTo(0); expect(projected.y).toBeCloseTo(0);
      expect(projected.z).toBeGreaterThan(-1); expect(projected.z).toBeLessThan(1);
    }
  });
  it('can inspect a millimetre object and keep it visible when returning to perspective', () => {
    const view = state(); view.setMode('front');
    const bounds = new THREE.Box3(new THREE.Vector3(-0.0005, -0.0005, -0.0005), new THREE.Vector3(0.0005, 0.0005, 0.0005));
    view.focus(bounds); const height = cameraVerticalSpan(view.camera, view.target);
    expect(height).toBeCloseTo(0.0011); view.setMode('perspective');
    expect(cameraVerticalSpan(view.camera, view.target)).toBeCloseTo(height);
    expect(view.target.clone().project(view.camera).z).toBeGreaterThan(-1);
    expect(view.target.clone().project(view.camera).z).toBeLessThan(1);
  });
  it.each((['perspective', 'top', 'front', 'right'] as CameraMode[]).flatMap(mode => [0.35, 0.8, 2.5].map(aspect => ({ mode, aspect }))))('fits every corner in $mode view at aspect $aspect without changing bounds', ({ mode, aspect }) => {
    const view = state(); view.resize(aspect); view.setMode(mode);
    const bounds = new THREE.Box3(new THREE.Vector3(10, -5, -12), new THREE.Vector3(24, 2, 8)), before = bounds.clone();
    view.camera.zoom = 4; view.camera.updateProjectionMatrix(); view.focus(bounds);
    expect(view.cameraMode).toBe(mode); expectVector(view.target, bounds.getCenter(new THREE.Vector3())); expect(bounds).toEqual(before);
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const projected = new THREE.Vector3(x, y, z).project(view.camera);
      expect(Math.abs(projected.x)).toBeLessThan(1); expect(Math.abs(projected.y)).toBeLessThan(1);
      expect(projected.z).toBeGreaterThan(-1); expect(projected.z).toBeLessThan(1);
    }
    if (mode !== 'perspective') {
      const size = bounds.clone().applyMatrix4(view.camera.matrixWorldInverse).getSize(new THREE.Vector3());
      expect(cameraVerticalSpan(view.camera, view.target)).toBeCloseTo(Math.max(size.y, size.x / aspect) * 1.1);
      expect(view.camera.zoom).toBe(1);
    }
  });
});


describe('Space orthographic saved views', () => {
  it.each(['top', 'front', 'right'] as const)('restores %s after zoom, pan and an aspect change without perspective distortion', mode => {
    const original = state(); original.setMode(mode);
    original.target.set(4, 1.4, 3); original.camera.position.copy(original.target).add(mode === 'top' ? new THREE.Vector3(0, 20, 0) : mode === 'front' ? new THREE.Vector3(0, 0, 20) : new THREE.Vector3(20, 0, 0));
    original.camera.lookAt(original.target); original.camera.zoom = 2.5; original.camera.updateProjectionMatrix(); original.camera.updateMatrixWorld(true);
    const snapshot = original.savedView('办公室', true); expect(snapshot.projection).toBe('orthographic');
    if (snapshot.projection !== 'orthographic') throw new Error('Expected orthographic source');
    expect(snapshot.orientation).toBe(mode); expect(snapshot.distance).toBe(20); expect(snapshot.target).toEqual([4, 1.4, 3]);
    const restored = state(); restored.resize(390 / 700); restored.setView(snapshot);
    expect(restored.cameraMode).toBe(mode); expect(restored.camera.zoom).toBe(1); expect(cameraVerticalSpan(restored.camera, restored.target)).toBeCloseTo(snapshot.verticalSpan, 12);
    expectVector(restored.camera.position, original.camera.position); expect(restored.camera.up.toArray()).toEqual(mode === 'top' ? [0, 0, -1] : [0, 1, 0]);
    const offset = mode === 'right' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const depth = restored.camera.position.clone().sub(restored.target).normalize();
    const a = restored.target.clone().add(offset).project(restored.camera), b = restored.target.clone().add(offset).addScaledVector(depth, 2).project(restored.camera);
    expect(a.x).toBeCloseTo(b.x, 12); expect(a.y).toBeCloseTo(b.y, 12);
    snapshot.target[0] = 900; expect(restored.target.x).toBe(4);
    restored.setView(saved); expect(restored.savedView(saved.name)).toEqual(saved);
  });
});
