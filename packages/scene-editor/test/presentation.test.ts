import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createDeskDocument } from '@societas/scene-core';
import { createStudioEnvironment, fitDirectionalShadow, shadowBounds, type ViewLightingMode } from '../src/presentation.js';
import { SceneViewport, releaseSceneResources } from '../src/viewport.js';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks(); });

function corners(bounds: THREE.Box3): THREE.Vector3[] {
  return [bounds.min.x, bounds.max.x].flatMap(x => [bounds.min.y, bounds.max.y].flatMap(y => [bounds.min.z, bounds.max.z].map(z => new THREE.Vector3(x, y, z))));
}

describe('Directional shadows at the document scale', () => {
  it.each([0.001, 1, 100])('covers all bounds at scale %s while preserving world illumination direction', scale => {
    const root = new THREE.Group(), parent = new THREE.Group(), light = new THREE.DirectionalLight();
    root.position.set(41, -17, 29); parent.rotation.set(0.4, -0.8, 0.2); parent.scale.set(1.7, 0.8, 2.1);
    parent.add(light, light.target); root.add(parent); light.position.set(1, 3, 1); light.target.position.set(0, -1, 0); light.castShadow = true;
    root.updateMatrixWorld(true);
    const direction = light.getWorldPosition(new THREE.Vector3()).sub(light.target.getWorldPosition(new THREE.Vector3())).normalize();
    const bounds = new THREE.Box3(new THREE.Vector3(-3, -0.2, -2).multiplyScalar(scale).addScalar(70), new THREE.Vector3(3, 2.8, 2).multiplyScalar(scale).addScalar(70));
    const parentMatrix = parent.matrixWorld.clone();
    fitDirectionalShadow(light, bounds);
    const after = light.getWorldPosition(new THREE.Vector3()).sub(light.target.getWorldPosition(new THREE.Vector3())).normalize();
    expect(after.distanceTo(direction)).toBeLessThan(1e-9); expect(parent.matrixWorld.equals(parentMatrix)).toBe(true);
    for (const corner of corners(bounds)) {
      const projected = corner.project(light.shadow.camera);
      for (const coordinate of projected.toArray()) expect(Math.abs(coordinate)).toBeLessThan(1);
    }
    expect(light.shadow.camera.far - light.shadow.camera.near).toBeLessThan(12 * scale);
    expect(light.shadow.normalBias).toBeLessThan(0.01 * scale);
    expect(light.shadow.mapSize.toArray()).toEqual([2048, 2048]);
    light.dispose();
  });

  it('excludes hidden feature sources and display-only zones from the shadow extent', () => {
    const root = new THREE.Group(), hidden = new THREE.Group(), geometry = new THREE.BoxGeometry(2, 2, 2), material = new THREE.MeshStandardMaterial();
    cleanup.push(() => { geometry.dispose(); material.dispose(); });
    const visible = new THREE.Mesh(geometry, material); visible.position.set(12, 3, -4); visible.castShadow = visible.receiveShadow = true;
    const source = visible.clone(); source.scale.setScalar(100); hidden.add(source); hidden.visible = false;
    const zone = visible.clone(); zone.scale.setScalar(50); zone.castShadow = zone.receiveShadow = false;
    root.add(visible, hidden, zone);
    expect(shadowBounds(root).min.toArray()).toEqual([11, 2, -5]);
    expect(shadowBounds(root).max.toArray()).toEqual([13, 4, -3]);
  });

  it('replaces an already allocated low resolution shadow target once and leaves an empty scene alone', () => {
    const light = new THREE.DirectionalLight(); light.castShadow = true;
    const map = new THREE.WebGLRenderTarget(512, 512), pass = new THREE.WebGLRenderTarget(512, 512), mapDisposed = vi.fn(), passDisposed = vi.fn();
    map.addEventListener('dispose', mapDisposed); pass.addEventListener('dispose', passDisposed);
    light.shadow.map = map; light.shadow.mapPass = pass;
    fitDirectionalShadow(light, new THREE.Box3());
    expect(light.shadow.map).toBe(map); expect(mapDisposed).not.toHaveBeenCalled();
    const bounds = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
    fitDirectionalShadow(light, bounds); fitDirectionalShadow(light, bounds);
    expect(mapDisposed).toHaveBeenCalledTimes(1); expect(passDisposed).toHaveBeenCalledTimes(1);
    expect(light.shadow.map).toBeNull(); expect(light.shadow.mapPass).toBeNull(); light.dispose();
  });
});

describe('Local presentation mode', () => {
  it.each([false, true])('releases studio capture resources and restores renderer state when capture fails=%s', fails => {
    const previousTarget = new THREE.WebGLRenderTarget(16, 16), environment = new THREE.WebGLRenderTarget(32, 32);
    cleanup.push(() => { previousTarget.dispose(); environment.dispose(); });
    const renderer = { toneMapping: THREE.ACESFilmicToneMapping as THREE.ToneMapping, autoClear: true, xr: { enabled: true }, compile: vi.fn(), getRenderTarget: () => previousTarget, getActiveCubeFace: () => 2, getActiveMipmapLevel: () => 1, setRenderTarget: vi.fn() };
    const listeners: ReturnType<typeof vi.fn>[] = [];
    vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockImplementation(room => {
      const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.InstancedMesh>();
      room.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        resources.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) resources.add(material);
        if (object instanceof THREE.InstancedMesh) resources.add(object);
      });
      for (const resource of resources) {
        const listener = vi.fn(); listeners.push(listener);
        if (resource instanceof THREE.InstancedMesh) resource.addEventListener('dispose', listener);
        else if (resource instanceof THREE.Material) resource.addEventListener('dispose', listener);
        else resource.addEventListener('dispose', listener);
      }
      renderer.toneMapping = THREE.NoToneMapping; renderer.autoClear = false; renderer.xr.enabled = false;
      if (fails) throw new Error('capture failed');
      return environment;
    });
    if (fails) expect(() => createStudioEnvironment(renderer as unknown as THREE.WebGLRenderer)).toThrow('capture failed');
    else expect(createStudioEnvironment(renderer as unknown as THREE.WebGLRenderer)).toBe(environment);
    expect(listeners.length).toBeGreaterThan(5);
    for (const listener of listeners) expect(listener).toHaveBeenCalledTimes(1);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping); expect(renderer.autoClear).toBe(true); expect(renderer.xr.enabled).toBe(true);
    expect(renderer.setRenderTarget).toHaveBeenCalledWith(previousTarget, 2, 1);
  });

  it.each(['studio', 'authored'] as const)('preserves %s viewing light and source while hiding and restoring editing controls', async lightingMode => {
    const document = createDeskDocument(), original = structuredClone(document);
    const build = Reflect.get(SceneViewport.prototype, 'build') as (document: typeof original) => Promise<Parameters<typeof releaseSceneResources>[0]>;
    const resources = await build.call({} as SceneViewport, document), studioEnvironment = new THREE.WebGLRenderTarget(32, 32);
    cleanup.push(() => { releaseSceneResources(resources); studioEnvironment.dispose(); });
    const id = Object.keys(document.scene.nodes).find(id => document.scene.nodes[id]!.kind === 'primitive')!;
    const controls = { enabled: true, object: undefined as THREE.Object3D | undefined, detach() { this.object = undefined; }, attach(object: THREE.Object3D) { this.object = object; } };
    const helpers = new THREE.Group(), scene = new THREE.Scene();
    scene.environment = lightingMode === 'studio' ? studioEnvironment.texture : null;
    const viewport: SceneViewport = Object.assign(Object.create(SceneViewport.prototype), {
      document, renderedDocument: document, resources, studioEnvironment, scene, helpers, controls,
      selected: [id], editable: true, thumbnail: false, presentation: false, lightingMode, selectionHelpers: [], disposed: false, lost: false,
      cancelTransform: vi.fn(), requestRender: vi.fn(),
    });
    viewport.setSelection([id], true); const selectedObject = controls.object;
    expect(selectedObject).toBe(resources.objects.get(id));
    viewport.setPresentation(true);
    expect(viewport.isPresentation()).toBe(true); expect(helpers.visible).toBe(false); expect(controls.enabled).toBe(false); expect(controls.object).toBeUndefined();
    expect(scene.environment).toBe(lightingMode === 'studio' ? studioEnvironment.texture : null);
    viewport.setSelection([id], true); expect(controls.object).toBeUndefined();
    viewport.setPresentation(false);
    expect(viewport.isPresentation()).toBe(false); expect(helpers.visible).toBe(true); expect(controls.enabled).toBe(true); expect(controls.object).toBe(selectedObject);
    expect(scene.environment).toBe(lightingMode === 'studio' ? studioEnvironment.texture : null); expect(document).toEqual(original);
    viewport.setSelection([], false);
  });
});

describe('Viewing light independent of presentation', () => {
  function viewport(lightingMode: ViewLightingMode, thumbnail = false) {
    const document = createDeskDocument(), scene = new THREE.Scene(), studioEnvironment = new THREE.WebGLRenderTarget(32, 32);
    cleanup.push(() => studioEnvironment.dispose());
    scene.background = new THREE.Color(document.scene.environment.background);
    const ambient = new THREE.HemisphereLight('#ffffff', '#7d828d', document.scene.environment.ambientIntensity);
    const renderer = { toneMappingExposure: document.scene.environment.exposure };
    const value: SceneViewport = Object.assign(Object.create(SceneViewport.prototype), {
      document, renderedDocument: document, scene, studioEnvironment, ambient, renderer,
      lightingMode, presentation: false, thumbnail, disposed: false, lost: false, requestRender: vi.fn(),
    });
    Reflect.get(SceneViewport.prototype, 'applyViewLighting').call(value);
    return { value, document, scene, studioEnvironment, ambient, renderer };
  }

  it.each([false, true])('makes neutral reflections available without presentation in thumbnail=%s and restores authored light', thumbnail => {
    const { value, document, scene, studioEnvironment, ambient, renderer } = viewport('studio', thumbnail);
    const before = structuredClone(document), background = scene.background;
    expect(value.getLightingMode()).toBe('studio'); expect(value.isPresentation()).toBe(false);
    expect(scene.environment).toBe(studioEnvironment.texture);
    value.setLightingMode('authored');
    expect(value.getLightingMode()).toBe('authored'); expect(scene.environment).toBeNull();
    value.setLightingMode('studio');
    expect(scene.environment).toBe(studioEnvironment.texture);
    expect(scene.background).toBe(background); expect(renderer.toneMappingExposure).toBe(before.scene.environment.exposure);
    expect(ambient.intensity).toBe(before.scene.environment.ambientIntensity); expect(document).toEqual(before);
  });

  it.each(['studio', 'authored'] as const)('invalidates lost GPU contents and restores %s light according to its own mode', mode => {
    const { value, scene, studioEnvironment } = viewport(mode), replacement = new THREE.WebGLRenderTarget(32, 32);
    cleanup.push(() => replacement.dispose());
    const disposed = vi.fn(); studioEnvironment.addEventListener('dispose', disposed);
    const make = vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockReturnValue(replacement);
    // Replace only PMREM's renderer interaction; its resource disposal still runs.
    Reflect.set(value, 'renderer', { toneMapping: THREE.ACESFilmicToneMapping, autoClear: true, xr: { enabled: false }, compile: vi.fn(), getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, setRenderTarget: vi.fn() });
    Reflect.get(SceneViewport.prototype, 'restoreViewLighting').call(value);
    expect(disposed).toHaveBeenCalledOnce();
    expect(make).toHaveBeenCalledTimes(mode === 'studio' ? 1 : 0);
    expect(scene.environment).toBe(mode === 'studio' ? replacement.texture : null);
  });

  it('rejects unavailable or unknown modes without changing the last environment', () => {
    const { value, scene, studioEnvironment } = viewport('studio');
    expect(() => value.setLightingMode('unknown' as ViewLightingMode)).toThrow('不支持');
    Reflect.set(value, 'lost', true);
    expect(() => value.setLightingMode('authored')).toThrow('WebGL');
    expect(value.getLightingMode()).toBe('studio'); expect(scene.environment).toBe(studioEnvironment.texture);
  });
});
