import { describe, expect, it } from 'vitest';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { identityTransform } from '@societas/scene-core';
import { collectSnapTargets, excludedSnapNodes } from '../src/snapping.js';
import { componentFixture, componentIds as ids, cid } from '../../scene-core/test/doctype-scene/component-fixtures.js';
import { enclosureFixture, booleanIds } from '../../scene-core/test/doctype-scene/boolean-fixtures.js';

describe('Component and Boolean boundary snapping', () => {
  it('targets visible instances under their own IDs while hiding sources and excluding selected or hidden subtrees', () => {
    const document = componentFixture(), original = structuredClone(document);
    const targets = collectSnapTargets(document, new Set()); expect(targets).toHaveLength(16); expect(new Set(targets.map(target => target.nodeId))).toEqual(new Set([ids.first, ids.second]));
    expect(collectSnapTargets(document, excludedSnapNodes(document, [ids.first]))).toHaveLength(8); expect(document).toEqual(original);
    document.scene.nodes[cid(90)] = { kind: 'group', name: 'Hidden', parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() };
    document.scene.nodes[ids.second]!.parentId = cid(90); expect(new Set(collectSnapTargets(document, new Set()).map(target => target.nodeId))).toEqual(new Set([ids.first]));
    document.scene.nodes[ids.first]!.visible = false; expect(collectSnapTargets(document, new Set())).toEqual([]);
  });
  it('unions transformed part corners for a rotated instance, without rotating an already-combined definition box', () => {
    const document = componentFixture(), instance = document.scene.nodes[ids.first]!;
    instance.transform.rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 4).toArray(); instance.transform.position = [.2, .3, .4];
    const rotation = new Quaternion().fromArray(instance.transform.rotation), world = new Matrix4().compose(new Vector3(...instance.transform.position), rotation, new Vector3(1, 1, 1));
    const expected = new Box3();
    for (const [center, size] of [[[0, .004, 0], [.04, .008, .03]], [[0, .024, -.011], [.04, .032, .008]]] as const) {
      const half = new Vector3(...size).multiplyScalar(.5), point = new Vector3(...center); expected.union(new Box3(point.clone().sub(half), point.clone().add(half)).applyMatrix4(world));
    }
    const naive = new Box3(new Vector3(-.02, 0, -.015), new Vector3(.02, .04, .015)).applyMatrix4(world);
    expect(naive.max.z - expected.max.z).toBeGreaterThan(.01);
    const targets = collectSnapTargets(document, new Set()).filter(target => target.nodeId === ids.first), actual = new Box3().setFromPoints(targets.map(target => target.position));
    expect(targets).toHaveLength(8); actual.min.toArray().forEach((value, axis) => expect(value).toBeCloseTo(expected.min.toArray()[axis]!, 7)); actual.max.toArray().forEach((value, axis) => expect(value).toBeCloseTo(expected.max.toArray()[axis]!, 7));
  });
  it('makes visible Boolean results available as generated-geometry boundary targets', () => {
    const targets = collectSnapTargets(enclosureFixture(), new Set()); expect(targets).toHaveLength(8); expect(new Set(targets.map(target => target.nodeId))).toEqual(new Set([booleanIds.result]));
    const bounds = new Box3().setFromPoints(targets.map(target => target.position)); expect(bounds.getSize(new Vector3()).toArray()).toEqual([.12, .032, .08]);
  });
});
