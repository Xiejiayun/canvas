import { afterEach, describe, expect, it, vi } from 'vitest';
import { Box3, BufferGeometry, Mesh, type Object3D } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { applyOperations, createEmptyDocument, identityTransform, newId, type Geometry, type SceneDocument } from '@societas/scene-core';
import { componentFixture, componentIds } from '../../scene-core/test/doctype-scene/component-fixtures.js';
import { exportGlb } from '../src/glb-export.js';
import { SceneViewport, releaseSceneResources } from '../src/viewport.js';

const build = Reflect.get(SceneViewport.prototype, 'build') as (document: SceneDocument) => Promise<Parameters<typeof releaseSceneResources>[0]>;
const resources: Parameters<typeof releaseSceneResources>[0][] = [];
afterEach(() => { vi.restoreAllMocks(); resources.splice(0).forEach(releaseSceneResources); });
async function rendered(document: SceneDocument) { const result = await build.call({} as SceneViewport, document); resources.push(result); return result; }
function primitive(geometry: Geometry) {
  const id = newId(), materialId = newId();
  const document = applyOperations(createEmptyDocument(), [{ type: 'createNode', id, node: { kind: 'primitive', name: '原型', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), geometry, materialId }, material: { name: '蓝色', type: 'standard', baseColor: '#2563eb', roughness: .35, metalness: .2 } }]).document;
  return { document, id };
}
function meshes(root: Object3D): Mesh[] { const result: Mesh[] = []; root.traverse(object => { if (object instanceof Mesh) result.push(object); }); return result; }
// Independent coordinate-edge count checks the geometry handed to Three's actual exporter.
function closedEdges(geometry: BufferGeometry) {
  const positions = geometry.getAttribute('position'), index = geometry.getIndex(), edges = new Map<string, number[]>();
  const vertex = (i: number) => { const id = index ? index.getX(i) : i; return [positions.getX(id), positions.getY(id), positions.getZ(id)].join(','); };
  for (let i = 0; i < (index?.count ?? positions.count); i += 3) for (let side = 0; side < 3; side++) {
    const a = vertex(i + side), b = vertex(i + (side + 1) % 3), key = [a, b].sort().join('|');
    const edge = edges.get(key) ?? [0, 0]; edge[0]!++; edge[1]! += a < b ? 1 : -1; edges.set(key, edge);
  }
  expect([...edges.values()].every(([count, direction]) => count === 2 && direction === 0)).toBe(true);
}

describe('GLB delivery geometry', () => {
  it.each<Geometry>([
    { type: 'sphere', radius: .05 },
    { type: 'cylinder', radiusTop: .02, radiusBottom: .04, height: .08 },
    { type: 'cylinder', radiusTop: 0, radiusBottom: .04, height: .08 },
  ])('exports closed $type coordinates and unit normals without disposing live resources', async shape => {
    const { document } = primitive(shape), source = await rendered(document), before = JSON.stringify(document);
    const live = meshes(source.root)[0]!, liveDisposed = vi.fn(); live.geometry.addEventListener('dispose', liveDisposed);
    const positions = Array.from(live.geometry.getAttribute('position').array), disposed = vi.fn();
    vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async input => {
      const mesh = meshes(input as Object3D)[0]!;
      expect(mesh.geometry).not.toBe(live.geometry); expect(mesh.material).toBe(live.material); closedEdges(mesh.geometry);
      const normal = mesh.geometry.getAttribute('normal');
      for (let index = 0; index < normal.count; index++) expect(Math.hypot(normal.getX(index), normal.getY(index), normal.getZ(index))).toBeCloseTo(1, 6);
      mesh.geometry.addEventListener('dispose', disposed); return new ArrayBuffer(8);
    });
    const result = await exportGlb(document, source.root);
    expect(result.report.certifiedMeshes).toBe(1); expect(result.report.uncertifiedNodes).toEqual([]);
    expect(disposed).toHaveBeenCalledOnce(); expect(liveDisposed).not.toHaveBeenCalled();
    expect(Array.from(live.geometry.getAttribute('position').array)).toEqual(positions); expect(JSON.stringify(document)).toBe(before);
  });

  it('shares each component source geometry while applying each instance and part transform once', async () => {
    const document = componentFixture(), source = await rendered(document), geometries = new Set<BufferGeometry>();
    vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async input => {
      const output = input as Object3D; output.updateMatrixWorld(true);
      const visible = meshes(output).filter(mesh => mesh.parent?.visible);
      expect(visible).toHaveLength(4); visible.forEach(mesh => { geometries.add(mesh.geometry); closedEdges(mesh.geometry); });
      expect(geometries.size).toBe(2);
      for (const [index, center] of [0, .12].entries()) {
        const node = source.objects.get(index === 0 ? componentIds.first : componentIds.second)!;
        const original = new Box3().setFromObject(node), actual = new Box3().setFromObject(visible[index * 2]!.parent!);
        expect(actual.min.x).toBeCloseTo(center - .02, 8); expect(actual.max.x).toBeCloseTo(center + .02, 8);
        expect(actual.min.y).toBeCloseTo(0, 8); expect(actual.max.y).toBeCloseTo(.04, 8);
        expect(actual.min.distanceTo(original.min)).toBeLessThan(1e-8); expect(actual.max.distanceTo(original.max)).toBeLessThan(1e-8);
      }
      return new ArrayBuffer(8);
    });
    expect((await exportGlb(document, source.root)).report.certifiedMeshes).toBe(4);
  });

  it('keeps legal planes exportable and identifies the uncertified scope', async () => {
    const { document, id } = primitive({ type: 'plane', width: 1, height: 2 }), source = await rendered(document);
    vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async input => { expect(meshes(input as Object3D)).toHaveLength(1); return new ArrayBuffer(8); });
    const result = await exportGlb(document, source.root);
    expect(result.report.certifiedMeshes).toBe(0); expect(result.report.bounds).toBeNull();
    expect(result.report.uncertifiedNodes).toEqual([expect.objectContaining({ nodeId: id })]);
  });

  it('disposes only private geometry when encoding fails', async () => {
    const { document } = primitive({ type: 'box', width: 1, height: 2, depth: 3 }), source = await rendered(document), disposed = vi.fn(), liveDisposed = vi.fn();
    meshes(source.root)[0]!.geometry.addEventListener('dispose', liveDisposed);
    vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async input => { meshes(input as Object3D)[0]!.geometry.addEventListener('dispose', disposed); throw new Error('encoding failed'); });
    await expect(exportGlb(document, source.root)).rejects.toThrow('encoding failed');
    expect(disposed).toHaveBeenCalledOnce(); expect(liveDisposed).not.toHaveBeenCalled();
  });

  it('rejects a scene replaced while GLB encoding is in flight and does not deliver its report', async () => {
    const { document } = primitive({ type: 'box', width: 1, height: 2, depth: 3 }), source = await rendered(document);
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(GLTFExporter.prototype, 'parseAsync').mockImplementation(async () => { entered(); await held; return new ArrayBuffer(8); });
    const current: SceneViewport = Object.assign(Object.create(SceneViewport.prototype), { document, renderedDocument: document, resources: source, loaded: Promise.resolve(), disposed: false, exportLeases: new Map(), retiredResources: new Set(), generation: 1, cancelTransform: () => {} });
    const report = vi.fn(), pending = current.glb(report); await started;
    Object.assign(current, { document: createEmptyDocument() }); release();
    await expect(pending).rejects.toThrow('导出期间场景已改变'); expect(report).not.toHaveBeenCalled();
  });
});
