import { afterEach, describe, expect, it, vi } from 'vitest';
import { Box3, Mesh, PerspectiveCamera, Raycaster, Vector2, Vector3, type Object3D } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { applyOperations, compileClearanceZone, createEmptySpaceDocument, identityTransform, newId, validateDocument, type SceneDocument, type SpaceDocument } from '@societas/scene-core';
import { SceneViewport, releaseSceneResources, projectObjectAnchor } from '../src/viewport.js';
import { snapTargetVisible } from '../src/snapping.js';

const build = Reflect.get(SceneViewport.prototype, 'build') as (document: SceneDocument) => Promise<Parameters<typeof releaseSceneResources>[0]>;
const resources: Parameters<typeof releaseSceneResources>[0][] = [];
afterEach(() => { vi.restoreAllMocks(); resources.splice(0).forEach(releaseSceneResources); });
const pending = () => { let resolve!: () => void; return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() }; };
async function fixture() {
  let document = createEmptySpaceDocument(); const zone = compileClearanceZone(document, { name: '保护区域', min: [2, 0, 0], size: [1, 2, 4] });
  document = applyOperations(document, zone.operations).document as SpaceDocument;
  const child = newId(), materialId = newId(), zoneId = zone.nodeIds[0]!;
  document = applyOperations(document, [{ type: 'createNode', id: child, node: { kind: 'primitive', name: '实体子节点', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position: [1, 0, 0] }, geometry: { type: 'box', width: .5, height: 1, depth: .5 }, materialId }, material: { name: '实体材质', type: 'standard', baseColor: '#112233', roughness: .5, metalness: 0 } }]).document as SpaceDocument;
  // Native snapshots can retain this hierarchy; new editor children require a group.
  document.scene.nodes[child]!.parentId = zoneId; validateDocument(document);
  const rendered = await build.call({} as SceneViewport, document); resources.push(rendered);
  return { document, rendered, zoneId, childId: child };
}
function viewport(document: SceneDocument, rendered: Parameters<typeof releaseSceneResources>[0], loaded: Promise<void>): SceneViewport {
  // Only the asynchronous build completion is controlled; real renderer-derived
  // resources and the production GLB preparation path are exercised below.
  return Object.assign(Object.create(SceneViewport.prototype) as SceneViewport, { document, renderedDocument: document, resources: rendered, loaded, disposed: false, exportLeases: new Map(), retiredResources: new Set(), generation: 1, cancelTransform: () => {} });
}
function captureExport() {
  let output: Object3D | undefined;
  const spy = vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async input => { output = input as Object3D; return new ArrayBuffer(8); });
  return { spy, output: () => { if (!output) throw new Error('Exporter was not reached'); return output; } };
}

describe('Space GLB preparation', () => {
  it('lets selection, comments and snapping see the physical child through a protection region', async () => {
    const { document, rendered, zoneId, childId } = await fixture(), camera = new PerspectiveCamera(45, 1, .01, 100);
    camera.position.set(-2, 1, 2); camera.lookAt(3.5, 1, 2); camera.updateMatrixWorld(true);
    const ray = new Raycaster(); ray.setFromCamera(new Vector2(), camera);
    const hits = ray.intersectObject(rendered.root, true); expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(hit => hit.object.parent === rendered.objects.get(childId))).toBe(true);
    const rect = { left: 0, top: 0, width: 800, height: 800 }, target = { nodeId: childId, position: new Vector3(3.5, 1, 2) };
    expect(projectObjectAnchor(rendered.objects.get(childId), rendered.root, camera, rect).status).toBe('visible');
    expect(snapTargetVisible(target, rendered.root, camera, new Set())).toBe(true);
    const solid = applyOperations(document, [{ type: 'setClearanceZone', id: zoneId, enabled: false }]).document;
    const opaque = await build.call({} as SceneViewport, solid); resources.push(opaque);
    expect(ray.intersectObject(opaque.root, true)[0]!.object.parent).toBe(opaque.objects.get(zoneId));
    expect(projectObjectAnchor(opaque.objects.get(childId), opaque.root, camera, rect).status).toBe('occluded');
    expect(snapTargetVisible(target, opaque.root, camera, new Set())).toBe(false);
  });
  it('excludes only the region mesh while retaining authored children, world transform and live resources', async () => {
    const { document, rendered, zoneId } = await fixture(), captured = captureExport(), current = viewport(document, rendered, Promise.resolve());
    await current.glb(); const output = captured.output(); output.updateMatrixWorld(true);
    const zone = output.getObjectByName('保护区域')!, child = output.getObjectByName('实体子节点')!;
    expect(zone.children.filter(value => value instanceof Mesh)).toHaveLength(0); expect(child.parent).toBe(zone);
    const bounds = new Box3().setFromObject(child); expect(bounds.min.toArray()).toEqual([3.25, .5, 1.75]); expect(bounds.max.toArray()).toEqual([3.75, 1.5, 2.25]);
    expect(rendered.objects.get(zoneId)!.children.filter(value => value instanceof Mesh)).toHaveLength(1);
    const regionMesh = rendered.objects.get(zoneId)!.children.find(value => value instanceof Mesh) as Mesh;
    expect(regionMesh.material).toMatchObject({ wireframe: true, depthWrite: false }); expect(regionMesh.castShadow).toBe(false);
  });
  it('waits for the latest build before pairing its geometry with the same document roles', async () => {
    const { document, rendered, zoneId } = await fixture(), first = pending(), second = pending(), captured = captureExport();
    const current = viewport(document, rendered, first.promise), exporting = current.glb();
    const changed = applyOperations(document, [{ type: 'setClearanceZone', id: zoneId, enabled: false }]).document;
    Object.assign(current, { document: changed, loaded: second.promise }); first.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(captured.spy).not.toHaveBeenCalled();
    const updated = await build.call({} as SceneViewport, changed); resources.push(updated);
    Object.assign(current, { renderedDocument: changed, resources: updated }); second.resolve(); await exporting;
    const meshes: Mesh[] = []; captured.output().traverse(object => { if (object instanceof Mesh) meshes.push(object); });
    expect(meshes).toHaveLength(2); expect(meshes[0]!.material).toMatchObject({ wireframe: false });
  });
  it('refuses old resources after the current build failed or the viewport was disposed', async () => {
    const { document, rendered, zoneId } = await fixture(), captured = captureExport();
    const changed = applyOperations(document, [{ type: 'setClearanceZone', id: zoneId, enabled: false }]).document;
    const current = viewport(document, rendered, Promise.resolve()); Object.assign(current, { document: changed });
    await expect(current.glb()).rejects.toThrow('场景未完成加载'); expect(captured.spy).not.toHaveBeenCalled();
    Object.assign(current, { document, disposed: true }); await expect(current.glb()).rejects.toThrow('已关闭'); expect(captured.spy).not.toHaveBeenCalled();
  });
});
