import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, OrthographicCamera, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { applyOperations, createEmptyDocument, createEmptyMechanismDocument, createEmptySpaceDocument, type AnySavedView, type OrthographicSavedView, type SavedView, type SceneDocument } from '@societas/scene-core';
import { ViewportCamera } from '../src/camera.js';
import { SceneViewport } from '../src/viewport.js';

// The real wheel/pan E2E exposed these non-integer source values drifting during
// OrbitControls synchronization, before any subsequent user interaction.
function orthographic(orientation: OrthographicSavedView['orientation'] = 'top'): OrthographicSavedView {
  return { name: '默认视角', projection: 'orthographic', orientation, target: [3.371304179942554, 1.399999976158142, 2.595838381434731], distance: 10.708650537816816, verticalSpan: 6.8617651976008815 };
}
const perspective: SavedView = { name: '透视视角', projection: 'perspective', position: [8.2, 6.1, 9.3], target: [1.4, 2.3, -3.2], fovDegrees: 60 };
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(dispose => dispose()));

function viewport(document: SceneDocument = createEmptySpaceDocument()) {
  const cameraState = new ViewportCamera(); cameraState.resize(4 / 3);
  const root = new EventTarget();
  const element = Object.assign(new EventTarget(), { style: { touchAction: '' }, getRootNode: () => root });
  // Only GPU rendering, snapping and transform gestures are outside this fixture.
  // Camera restoration and the creation/replacement/update of OrbitControls use
  // the production methods, including the constructor's initial update.
  const current: SceneViewport = Object.assign(Object.create(SceneViewport.prototype) as SceneViewport, {
    cameraState, document, callbacks: {}, controls: { camera: cameraState.camera }, selected: [],
    renderer: { domElement: element }, cancelTransform: () => false, setSnapping: () => {}, requestRender: () => {}
  });
  const createOrbit = Reflect.get(SceneViewport.prototype, 'createOrbit') as () => OrbitControls;
  Object.assign(current, { orbit: createOrbit.call(current) });
  const orbit = () => Reflect.get(current, 'orbit') as OrbitControls;
  cleanup.push(() => orbit().dispose());
  return { current, cameraState, orbit };
}

describe('Saved camera source after real OrbitControls synchronization', () => {
  it.each(['top', 'front', 'right'] as const)('restores %s exactly and keeps save/resize as document no-ops', orientation => {
    const source = orthographic(orientation), document = createEmptySpaceDocument(); document.scene.views.default = source;
    const { current, cameraState, orbit } = viewport(document); current.setCamera(source);
    expect(orbit()).toBeInstanceOf(OrbitControls); expect(orbit().target).toBe(cameraState.target);
    expect(cameraState.savedView(source.name, true)).not.toEqual(source);
    for (const aspect of [4 / 3, 390 / 700, 2.5]) {
      cameraState.resize(aspect);
      const restored = current.cameraView(source.name);
      expect(restored).toEqual(source);
      expect(applyOperations(document, [{ type: 'saveView', id: 'default', view: restored }]).changed).toBe(false);
    }
    // Restoring while already in this mode also calls the real controls update.
    current.setCamera(source); expect(current.cameraView(source.name)).toEqual(source);
  });

  it.each([orthographic(), perspective])('isolates $projection source and returned arrays and honors the requested name', input => {
    const source: AnySavedView = structuredClone(input), expected = structuredClone(input);
    const { current } = viewport(); current.setCamera(source);
    source.target[0] = 900;
    if (source.projection === 'perspective') source.position[0] = 800;
    const saved = current.cameraView('复制视角');
    expect(saved).toEqual({ ...expected, name: '复制视角' });
    saved.target[1] = 700;
    if (saved.projection === 'perspective') saved.position[1] = 600;
    expect(current.cameraView('再次保存')).toEqual({ ...expected, name: '再次保存' });
  });

  it.each(['pan', 'distance', 'zoom'] as const)('does not swallow a real 1e-12-scale %s change', change => {
    const source = orthographic(), { current, cameraState, orbit } = viewport(); current.setCamera(source);
    const camera = current.camera as OrthographicCamera, delta = 1e-12;
    if (change === 'pan') { const offset = new Vector3(delta, 0, 0); cameraState.target.add(offset); camera.position.add(offset); }
    else if (change === 'distance') camera.position.y += delta;
    else { camera.zoom *= 1 + delta; camera.updateProjectionMatrix(); }
    orbit().update();
    const saved = current.cameraView(source.name);
    expect(saved.projection).toBe('orthographic');
    if (saved.projection !== 'orthographic') throw new Error('Expected orthographic view');
    const actual = change === 'pan' ? saved.target[0] : change === 'distance' ? saved.distance : saved.verticalSpan;
    const before = change === 'pan' ? source.target[0] : change === 'distance' ? source.distance : source.verticalSpan;
    const observed = change === 'pan' ? cameraState.target.x : change === 'distance' ? camera.position.distanceTo(cameraState.target) : (camera.top - camera.bottom) / camera.zoom;
    expect(actual).toBe(observed); expect(Math.abs(actual - before)).toBeGreaterThan(0); expect(Math.abs(actual - before)).toBeLessThan(1e-9);
    expect(current.cameraView(source.name)).toEqual(saved);
  });

  it('saves a real focus change instead of returning the restored source', () => {
    const source = orthographic(), { current } = viewport(); current.setCamera(source);
    const geometry = new BoxGeometry(2, 4, 6), material = new MeshBasicMaterial(), mesh = new Mesh(geometry, material), root = new Group();
    mesh.position.set(12, 4, -5); root.add(mesh);
    Object.assign(current, { resources: { root, objects: new Map() } });
    cleanup.push(() => { geometry.dispose(); material.dispose(); });
    expect(current.focus()).toBe(true);
    const focused = current.cameraView(source.name);
    expect(focused.projection).toBe('orthographic'); expect(focused).not.toEqual(source);
    focused.target.forEach((value, index) => expect(value).toBeCloseTo([12, 4, -5][index]!, 12));
    current.setCamera(source); expect(current.cameraView(source.name)).toEqual(source);
  });

  it('saves mode changes and replaces the source on subsequent restorations', () => {
    const source = orthographic(), { current } = viewport(); current.setCamera(source);
    current.setCameraMode('front'); expect(current.cameraView()).toMatchObject({ projection: 'orthographic', orientation: 'front' });
    current.setCameraMode('perspective'); expect(current.cameraView().projection).toBe('perspective');
    const replacement: OrthographicSavedView = { ...orthographic('right'), name: '另一视角', target: [-3.1, 2.7, 8.3], distance: 7.1, verticalSpan: 3.4 };
    current.setCamera(replacement); expect(current.cameraView(replacement.name)).toEqual(replacement);
    current.setCamera(source); expect(current.cameraView(source.name)).toEqual(source);
    const sameMode: OrthographicSavedView = { ...source, target: [5.1, 2.2, 7.3], distance: 9.7, verticalSpan: 4.1 };
    current.setCamera(sameMode); expect(current.cameraView(sameMode.name)).toEqual(sameMode);
  });

  it.each([createEmptyDocument, createEmptyMechanismDocument])('retains the old-format orthographic save restriction', factory => {
    const { current } = viewport(factory()); current.setCamera(orthographic());
    expect(() => current.cameraView()).toThrow('正交视图暂不支持保存');
    current.setCamera(perspective); expect(current.cameraView(perspective.name)).toEqual(perspective);
  });
});
