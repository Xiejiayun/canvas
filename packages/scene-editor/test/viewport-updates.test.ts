import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { applyOperations, cloneDocument, compileProfileSolid, createEmptyDocument, createEmptySpaceDocument, identityTransform, type SceneDocument, type Transform } from '@societas/scene-core';
import { SceneViewport, releaseSceneResources } from '../src/viewport.js';
import { assemblyFixture, assemblyIds } from './assembly-fixture.js';

type Resources = Parameters<typeof releaseSceneResources>[0];
type InternalViewport = {
  resources: Resources; renderedDocument: SceneDocument; loaded: Promise<void>;
  build(document: SceneDocument): Promise<Resources>;
  restoreTransform(gesture: { localStart: Map<string, Transform> }): void;
};
const id = (value: number): string => `10000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
function legacy(): SceneDocument {
  const document = createEmptyDocument();
  document.scene.materials[id(9)] = { name: 'Material', type: 'standard', baseColor: '#123456', roughness: .5, metalness: 0 };
  document.scene.nodes[id(1)] = { kind: 'group', name: 'Parent', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
  for (const index of [2, 3]) document.scene.nodes[id(index)] = { kind: 'primitive', name: `Box ${index}`, parentId: id(1), order: index, visible: true, locked: false, transform: { ...identityTransform(), position: [index, 0, 0] }, geometry: { type: 'box', width: 1, height: 1, depth: 1 }, materialId: id(9) };
  return document;
}
/** Real Three resource construction; the DOM/WebGL lifecycle is covered by the browser incrementality regression. */
function harness() {
  const error = vi.fn(), ready = vi.fn(), selection = vi.fn();
  const viewport = Object.assign(Object.create(SceneViewport.prototype), {
    scene: new THREE.Scene(), renderer: { toneMappingExposure: 1 }, ambient: new THREE.HemisphereLight(),
    controls: { detach: vi.fn() }, callbacks: { error, ready }, selected: [], editable: true,
    initialCamera: false, generation: 0, disposed: false, transparent: false,
    exportLeases: new Map(), retiredResources: new Set(),
    cancelTransform: vi.fn(), setSelection: selection, requestRender: vi.fn(),
  }) as SceneViewport;
  return { viewport, internal: viewport as unknown as InternalViewport, error, ready, selection };
}

describe('conservative viewport updates', () => {
  it('shares equal extrusions of one sketch, retains geometry across bookmarks and rebuilds for new heights', async () => {
    const { viewport, internal } = harness();
    const solid = compileProfileSolid({ name: 'tube', profile: { type: 'ring', radius: 0.2, boreRadius: 0.1 }, height: 0.4 }, 0);
    const { document } = applyOperations(createEmptySpaceDocument(), solid.operations);
    const copy = structuredClone(document.scene.nodes[solid.id]!);
    if (copy.kind !== 'extrusion') throw new Error('expected extrusion');
    copy.transform.position[0] = 1; copy.order = 1; document.scene.nodes[id(2)] = copy;
    await viewport.setDocument(document);
    const resources = internal.resources, disposed = vi.fn();
    try {
      expect(resources.geometries.size).toBe(1);
      for (const geometry of resources.geometries) geometry.addEventListener('dispose', disposed);
      const bookmarked = cloneDocument(document);
      bookmarked.scene.views['side'] = { ...bookmarked.scene.views['default']!, name: 'Side' };
      await viewport.setDocument(bookmarked);
      expect(internal.resources).toBe(resources); expect(disposed).not.toHaveBeenCalled();
      copy.height = [{ type: 'literal', value: 0.9, unit: 'm' }];
      await viewport.setDocument(document);
      expect(internal.resources.geometries.size).toBe(2); expect(disposed).toHaveBeenCalledTimes(1);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('retains resources for legacy names, locks, visibility and ancestor TRS, while updating world bounds', async () => {
    const { viewport, internal, selection } = harness(), initial = legacy(), before = cloneDocument(initial);
    await viewport.setDocument(initial); const resources = internal.resources;
    const disposed = vi.fn(); for (const geometry of resources.geometries) geometry.addEventListener('dispose', disposed);
    const next = cloneDocument(initial), parent = next.scene.nodes[id(1)]!;
    parent.name = 'Renamed'; parent.locked = true; parent.transform.position = [10, 2, 3]; parent.transform.scale = [2, 1, 1];
    next.scene.nodes[id(3)]!.visible = false;
    try {
      await viewport.setDocument(next);
      expect(internal.resources).toBe(resources); expect(internal.renderedDocument).toBe(next);
      expect(resources.objects.get(id(1))!.name).toBe('Renamed'); expect(resources.objects.get(id(3))!.visible).toBe(false);
      const bounds = new THREE.Box3().setFromObject(resources.objects.get(id(2))!);
      expect(bounds.min.toArray()).toEqual([13, 1.5, 2.5]); expect(bounds.max.toArray()).toEqual([15, 2.5, 3.5]);
      expect(disposed).not.toHaveBeenCalled(); expect(selection).toHaveBeenCalledTimes(2); expect(initial).toEqual(before);
    } finally { releaseSceneResources(internal.resources); }
    expect(disposed).toHaveBeenCalledTimes(2);
  });

  it('does not trust document identity when a caller mutates geometry in place', async () => {
    const { viewport, internal } = harness(), document = legacy();
    await viewport.setDocument(document); const previous = internal.resources, disposed = vi.fn();
    for (const geometry of previous.geometries) geometry.addEventListener('dispose', disposed);
    const node = document.scene.nodes[id(2)]!; if (node.kind !== 'primitive' || node.geometry.type !== 'box') throw Error('fixture');
    node.geometry.width = 3;
    try {
      await viewport.setDocument(document);
      expect(internal.resources).not.toBe(previous); expect(disposed).toHaveBeenCalledTimes(2);
      expect(new THREE.Box3().setFromObject(internal.resources.objects.get(id(2))!).getSize(new THREE.Vector3()).x).toBe(3);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('rejects a pending export after a compatible rename and move without disposing its resources', async () => {
    const { viewport, internal } = harness(), document = legacy();
    await viewport.setDocument(document); const resources = internal.resources, disposed = vi.fn();
    for (const geometry of resources.geometries) geometry.addEventListener('dispose', disposed);
    let finish!: (bytes: ArrayBuffer) => void;
    const exporting = vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const operation = viewport.glb();
    try {
      await vi.waitFor(() => expect(exporting).toHaveBeenCalledOnce());
      const next = cloneDocument(document); next.scene.nodes[id(2)]!.name = 'Renamed during export'; next.scene.nodes[id(1)]!.transform.position = [10, 0, 0];
      await viewport.setDocument(next);
      expect(internal.resources).toBe(resources); expect(disposed).not.toHaveBeenCalled();
      finish(new ArrayBuffer(16)); await expect(operation).rejects.toThrow('场景已改变');
      expect(internal.resources).toBe(resources); expect(disposed).not.toHaveBeenCalled();
    } finally { exporting.mockRestore(); releaseSceneResources(internal.resources); }
    expect(disposed).toHaveBeenCalledTimes(2);
  });

  it.each(['hierarchy', 'order'] as const)('rebuilds when %s inputs change', async change => {
    const { viewport, internal } = harness(), document = legacy();
    await viewport.setDocument(document); const previous = internal.resources, next = cloneDocument(document);
    if (change === 'hierarchy') next.scene.nodes[id(2)]!.parentId = null;
    if (change === 'order') next.scene.nodes[id(2)]!.order = 10;
    try {
      await viewport.setDocument(next); expect(internal.resources).not.toBe(previous);
      if (change === 'hierarchy') expect(internal.resources.objects.get(id(2))!.parent).toBe(internal.resources.root);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('applies material and environment updates via the incremental fast-path without rebuilding', async () => {
    const { viewport, internal } = harness(), document = legacy();
    await viewport.setDocument(document); const previous = internal.resources, next = cloneDocument(document);
    next.scene.materials[id(9)]!.baseColor = '#ff0000';
    next.scene.materials[id(9)]!.roughness = 0.25;
    next.scene.environment.exposure = 1.5;
    next.scene.environment.ambientIntensity = 0.9;
    try {
      await viewport.setDocument(next);
      expect(internal.resources).toBe(previous);
      const mesh = internal.resources.objects.get(id(2))!.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(mesh.material.color.getHexString()).toBe('ff0000');
      expect(mesh.material.roughness).toBe(0.25);
      expect(viewport.renderer.toneMappingExposure).toBe(1.5);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('reuses v8 assembly resources for free-node transforms, visibility, materials and environment while rebuilding on source pose or joint changes', async () => {
    const { viewport, internal } = harness(), document = assemblyFixture(.04);
    const freeId = id(200);
    const matId = Object.keys(document.scene.materials)[0]!;
    document.scene.nodes[freeId] = { kind: 'primitive', name: 'Free Box', parentId: null, order: 99, visible: true, locked: false, transform: identityTransform(), geometry: { type: 'box', width: 1, height: 1, depth: 1 }, materialId: matId };
    await viewport.setDocument(document); const initial = internal.resources;
    const fast = cloneDocument(document);
    fast.scene.nodes[assemblyIds.second]!.name = 'Renamed follower';
    fast.scene.nodes[assemblyIds.base]!.locked = true;
    fast.scene.nodes[freeId]!.transform.position = [3, 4, 5];
    fast.scene.nodes[freeId]!.visible = false;
    fast.scene.materials[matId]!.baseColor = '#00aa55';
    fast.scene.environment.exposure = 1.75;
    try {
      await viewport.setDocument(fast); expect(internal.resources).toBe(initial);
      expect(initial.objects.get(assemblyIds.second)!.position.x).toBe(.04);
      expect(initial.objects.get(freeId)!.position.toArray()).toEqual([3, 4, 5]);
      expect(initial.objects.get(freeId)!.visible).toBe(false);
      const freeMesh = initial.objects.get(freeId)!.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(freeMesh.material.color.getHexString()).toBe('00aa55');
      expect(viewport.renderer.toneMappingExposure).toBe(1.75);
      // Changing a component source node's materialId must propagate to component-instance meshes on fast-path.
      if (fast.version !== 8) throw Error('fixture');
      const altMatId = id(201);
      const sourceId = Object.values(fast.scene.components)[0]!.nodeIds[0]!;
      const matSwitchBase = cloneDocument(fast);
      matSwitchBase.scene.materials[altMatId] = { name: 'Alt', type: 'standard', baseColor: '#cc3399', roughness: 0.3, metalness: 0.1 };
      await viewport.setDocument(matSwitchBase);
      const afterMatAdd = internal.resources;
      const matSwitched = cloneDocument(matSwitchBase);
      const sourceNode = matSwitched.scene.nodes[sourceId]!;
      if ('materialId' in sourceNode) sourceNode.materialId = altMatId;
      await viewport.setDocument(matSwitched);
      expect(internal.resources).toBe(afterMatAdd);
      const instMesh = afterMatAdd.objects.get(assemblyIds.second)!.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(instMesh.material.color.getHexString()).toBe('cc3399');
      const posed = cloneDocument(matSwitched); posed.scene.nodes[assemblyIds.base]!.transform.position[0] = .001;
      await viewport.setDocument(posed); expect(internal.resources).not.toBe(afterMatAdd); const second = internal.resources;
      const moved = cloneDocument(posed); if (moved.version !== 8) throw Error('fixture'); moved.scene.joints[assemblyIds.joint]!.q = .02;
      await viewport.setDocument(moved); expect(internal.resources).not.toBe(second);
      expect(internal.resources.objects.get(assemblyIds.second)!.position.x).toBe(.02);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('supersedes a pending rebuild with a compatible update and disposes the stale result once', async () => {
    const { viewport, internal, ready } = harness(), document = legacy();
    await viewport.setDocument(document); const original = internal.resources;
    const candidate = cloneDocument(document); candidate.scene.nodes[id(2)]!.order = 99;
    const stale = await internal.build(candidate), disposed = vi.fn();
    for (const geometry of stale.geometries) geometry.addEventListener('dispose', disposed);
    let finish!: (resources: Resources) => void;
    vi.spyOn(internal, 'build').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const loading = viewport.setDocument(candidate);
    const latest = cloneDocument(document); latest.scene.nodes[id(2)]!.name = 'Latest';
    try {
      await viewport.setDocument(latest); const currentLoad = internal.loaded;
      finish(stale); await loading;
      expect(internal.resources).toBe(original); expect(internal.renderedDocument).toBe(latest); expect(internal.loaded).toBe(currentLoad);
      expect(original.objects.get(id(2))!.name).toBe('Latest'); expect(disposed).toHaveBeenCalledTimes(2); expect(ready).toHaveBeenCalledTimes(2);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('keeps the previous scene after a failed rebuild and allows a later compatible update', async () => {
    const { viewport, internal, error } = harness(), document = legacy();
    await viewport.setDocument(document); const original = internal.resources;
    const candidate = cloneDocument(document); candidate.scene.nodes[id(2)]!.order = 99;
    vi.spyOn(internal, 'build').mockRejectedValueOnce(new Error('asset unavailable'));
    try {
      await expect(viewport.setDocument(candidate)).rejects.toThrow('asset unavailable');
      expect(internal.resources).toBe(original); expect(internal.renderedDocument).toBe(document); expect(error).toHaveBeenCalledTimes(1);
      const next = cloneDocument(document); next.scene.nodes[id(2)]!.name = 'Recovered';
      await viewport.setDocument(next); await internal.loaded; expect(internal.resources).toBe(original); expect(internal.renderedDocument).toBe(next);
    } finally { releaseSceneResources(internal.resources); }
  });

  it('restores a solved local pose from the gesture without reading or solving the document again', async () => {
    const { viewport, internal } = harness(), document = assemblyFixture(.04);
    await viewport.setDocument(document);
    const object = internal.resources.objects.get(assemblyIds.second)!;
    const localStart = new Map<string, Transform>([[assemblyIds.second, { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() }]]);
    object.position.set(123, 456, 789); object.scale.set(2, 3, 4);
    const gesture = { localStart, get document(): never { throw Error('Restoration must not reevaluate the document'); } };
    try {
      internal.restoreTransform(gesture);
      expect(object.position.toArray()).toEqual([.04, 0, 0]); expect(object.scale.toArray()).toEqual([1, 1, 1]);
      expect(document.scene.nodes[assemblyIds.second]!.transform.position).toEqual([0, 0, 0]);
    } finally { releaseSceneResources(internal.resources); }
  });
});
