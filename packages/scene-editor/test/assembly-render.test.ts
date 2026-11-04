import { describe, expect, it } from 'vitest';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { applyOperations, identityTransform, type AssemblyDocument, type SceneDocument } from '@societas/scene-core';
import { SceneViewport, releaseSceneResources } from '../src/viewport.js';
import { collectSnapTargets } from '../src/snapping.js';
import { assemblyTransformError } from '../src/assembly-transform.js';
import { assemblyFixture, assemblyIds as ids } from './assembly-fixture.js';
import { cid } from '../../scene-core/test/doctype-scene/component-fixtures.js';

const build = Reflect.get(SceneViewport.prototype, 'build') as (document: SceneDocument) => Promise<Parameters<typeof releaseSceneResources>[0]>;

describe('Assembly rendering and transform input boundary', () => {
  it.each([-.04, 0, .04])('renders and snaps the evaluated q=%s pose without changing the source', async q => {
    const document = assemblyFixture(q), original = structuredClone(document), resources = await build.call({} as SceneViewport, document);
    try {
      const child = resources.objects.get(ids.second)!;
      expect(child.position.toArray()).toEqual([q, 0, 0]); expect(document.scene.nodes[ids.second]!.transform.position).toEqual([0, 0, 0]);
      const rendered = new Box3().setFromObject(child), snapped = new Box3().setFromPoints(collectSnapTargets(document, new Set()).filter(value => value.nodeId === ids.second).map(value => value.position));
      const expected = new Box3(new Vector3(q - .02, 0, -.015), new Vector3(q + .02, .04, .015));
      for (const bound of ['min', 'max'] as const) for (const axis of ['x', 'y', 'z'] as const) { expect(rendered[bound][axis]).toBeCloseTo(expected[bound][axis], 7); expect(snapped[bound][axis]).toBeCloseTo(expected[bound][axis], 7); }
      expect(assemblyTransformError(document, ids.first)).not.toBeNull(); expect(assemblyTransformError(document, ids.second)).not.toBeNull(); expect(assemblyTransformError(document, ids.base)).toBeNull(); expect(document).toEqual(original);
    } finally { releaseSceneResources(resources); }
  });
  it('composes a rotated parent and nonworld frame axis consistently with Three world coordinates', async () => {
    let document = assemblyFixture(); document = applyOperations(document, [{ type: 'deleteJoint', id: ids.joint }, { type: 'setAssemblyFixed', id: ids.first, fixed: false }]).document as AssemblyDocument;
    // Both frames share a 90° Z rotation: local +X becomes +Y. The parent
    // group rotates that direction into world +Z, then offsets both parts.
    const groupRotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2).toArray();
    document.scene.nodes[ids.group] = { kind: 'group', name: '坐标父组', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position: [.1, .2, .3], rotation: groupRotation } };
    document.scene.nodes[ids.first]!.parentId = ids.group; document.scene.nodes[ids.second]!.parentId = ids.group;
    document.scene.componentFrames[ids.frame]!.rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2).toArray();
    const newJoint = { type: 'prismatic' as const, name: '转轴测试', parent: { instanceId: ids.first, frameId: ids.frame }, child: { instanceId: ids.second, frameId: ids.frame }, q: .04, min: -.04, max: .04 };
    document = applyOperations(document, [{ type: 'setAssemblyFixed', id: ids.first, fixed: true }, { type: 'setPrismaticJoint', id: cid(803), joint: newJoint }]).document as AssemblyDocument;
    const resources = await build.call({} as SceneViewport, document);
    try {
      const child = resources.objects.get(ids.second)!, world = child.getWorldPosition(new Vector3());
      world.toArray().forEach((value, axis) => expect(value).toBeCloseTo([.1, .2, .34][axis]!, 10));
      const expected = new Matrix4().compose(new Vector3(.1, .2, .3), new Quaternion().fromArray(groupRotation), new Vector3(1, 1, 1)).multiply(new Matrix4().makeTranslation(0, .04, 0));
      child.matrixWorld.elements.forEach((value, index) => expect(value).toBeCloseTo(expected.elements[index]!, 9));
      expect(assemblyTransformError(document, ids.group)).not.toBeNull();
      const targets = new Box3().setFromPoints(collectSnapTargets(document, new Set()).filter(value => value.nodeId === ids.second).map(value => value.position)), rendered = new Box3().setFromObject(child);
      targets.min.toArray().forEach((value, axis) => expect(value).toBeCloseTo(rendered.min.toArray()[axis]!, 7)); targets.max.toArray().forEach((value, axis) => expect(value).toBeCloseTo(rendered.max.toArray()[axis]!, 7));
    } finally { releaseSceneResources(resources); }
  });
});
