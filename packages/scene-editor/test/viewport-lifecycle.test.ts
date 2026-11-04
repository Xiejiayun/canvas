import * as THREE from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {createEmptyDocument} from '@societas/scene-core';
import {SceneViewport} from '../src/viewport.js';

function deferred<T>() {let resolve!: (value: T) => void; const promise = new Promise<T>(done => {resolve = done;}); return {promise, resolve};}
function fixture() {
  vi.stubGlobal('window', {removeEventListener: vi.fn()});
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial(), root = new THREE.Group(); root.add(new THREE.Mesh(geometry, material));
  const geometryDisposed = vi.fn(), materialDisposed = vi.fn(), leaseReleased = vi.fn(); geometry.addEventListener('dispose', geometryDisposed); material.addEventListener('dispose', materialDisposed);
  const resources = {root, objects: new Map(), geometries: new Set([geometry]), materials: new Set([material]), lights: new Set(), leases: [{gltf: {}, release: leaseReleased}]};
  const renderer = {dispose: vi.fn(), forceContextLoss: vi.fn(), render: vi.fn(), domElement: {isConnected: true, removeEventListener: vi.fn(), remove: vi.fn()}};
  const viewport: SceneViewport = Object.create(SceneViewport.prototype) as SceneViewport;
  const document = createEmptyDocument();
  Object.assign(viewport, {loaded: Promise.resolve(), disposed: false, lost: false, generation: 1, frame: 0,
    document, renderedDocument: document, scene: new THREE.Scene(), callbacks: {}, snapHint: {remove: vi.fn()}, snapMark: {remove: vi.fn()},
    resources, exportLeases: new Map(), retiredResources: new Set(), renderer, resizeObserver: {disconnect: vi.fn()}, orbit: {dispose: vi.fn()}, controls: {dispose: vi.fn()},
    grid: {dispose: vi.fn()}, selectionHelpers: [], drawListeners: new Set()});
  return {viewport, renderer, geometryDisposed, materialDisposed, leaseReleased};
}
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});
describe('Scene viewport asynchronous lifecycle', () => {
  it('holds shared export resources until export settles after close, then releases each exactly once', async () => {
    const {viewport, renderer, geometryDisposed, materialDisposed, leaseReleased} = fixture(), gate = deferred<ArrayBuffer>();
    const exporting = vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(() => gate.promise);
    const operation = viewport.glb(); await vi.waitFor(() => expect(exporting).toHaveBeenCalledOnce()); viewport.dispose(); viewport.dispose();
    expect(renderer.dispose).toHaveBeenCalledOnce(); expect(renderer.forceContextLoss).toHaveBeenCalledOnce(); for (const listener of [geometryDisposed, materialDisposed, leaseReleased]) expect(listener).not.toHaveBeenCalled();
    gate.resolve(new ArrayBuffer(16)); await expect(operation).rejects.toThrow('已关闭');
    for (const listener of [geometryDisposed, materialDisposed, leaseReleased]) expect(listener).toHaveBeenCalledOnce();
  });
  it('retains the active scene after export failure and releases it on disposal', async () => {
    const {viewport, geometryDisposed} = fixture(); vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockRejectedValue(new Error('encoding failed'));
    await expect(viewport.glb()).rejects.toThrow('encoding failed'); expect(geometryDisposed).not.toHaveBeenCalled(); viewport.dispose(); expect(geometryDisposed).toHaveBeenCalledOnce();
  });
  it('rejects ready after close between the load and animation frame without rendering', async () => {
    const {viewport, renderer} = fixture(), frame = deferred<void>(); vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {void frame.promise.then(callback); return 1;});
    const ready = viewport.ready(); await Promise.resolve(); await Promise.resolve(); viewport.dispose(); frame.resolve();
    await expect(ready).rejects.toThrow('已关闭'); expect(renderer.render).not.toHaveBeenCalled(); await expect(viewport.setDocument(createEmptyDocument())).rejects.toThrow('已关闭');
  });
  it('rejects exports during context loss', async () => {
    const {viewport} = fixture(); Object.assign(viewport, {lost: true});
    expect(viewport.exportState()).toEqual({disposed: false, contextLost: true, canvasConnected: true}); await expect(viewport.glb()).rejects.toThrow('上下文'); await expect(viewport.png()).rejects.toThrow('上下文'); viewport.dispose();
  });
});
