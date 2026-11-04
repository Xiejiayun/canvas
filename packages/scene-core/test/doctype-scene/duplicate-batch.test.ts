import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyOperations, createEmptyDocument, encodeSnapshot, identityTransform, SceneError, SCENE_LIMITS, validateDocument,
  type SceneDocument, type SceneNode, type SceneOperation, type Vec3,
} from '@societas/scene-core';

const id = (number: number): ReturnType<typeof crypto.randomUUID> => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const parent = id(1), child = id(2), other = id(3), material = id(9000);
const group = (parentId: string | null = null): SceneNode => ({ kind: 'group', name: 'Group', parentId, order: 0, visible: true, locked: false, transform: identityTransform() });
function fixture(): SceneDocument {
  const document = createEmptyDocument();
  document.scene.nodes[parent] = group(); document.scene.nodes[child] = group(parent); document.scene.nodes[other] = group();
  document.scene.nodes[parent]!.transform.scale = [2, 3, 4]; document.scene.nodes[child]!.transform.position = [1, 2, 3];
  return document;
}
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown; try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code);
}
afterEach(() => vi.restoreAllMocks());

describe('Duplicate-only atomic batch validation', () => {
  it('matches individually validated operations for overlapping roots, new sources, and repeated sources', () => {
    const document = fixture(), before = encodeSnapshot(document);
    const operations: SceneOperation[] = [
      { type: 'duplicate', ids: [child, parent, other], worldOffset: [2, 3, 4] },
      { type: 'duplicate', ids: [id(1000)], worldOffset: [-1, 2, 0] },
      { type: 'duplicate', ids: [child], worldOffset: [0, 0, 8] },
      { type: 'duplicate', ids: [parent] },
    ];
    let next = 1000;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => id(next++));
    const result = applyOperations(document, operations);
    next = 1000;
    let sequential = document;
    for (const operation of operations) sequential = applyOperations(sequential, [operation]).document;
    expect(encodeSnapshot(result.document)).toEqual(encodeSnapshot(sequential));
    // The third operation adds a sibling below the original parent, so the
    // last operation copies that enlarged three-node subtree.
    expect(result.changedIds).toHaveLength(9);
    for (const nodeId of [parent, child, other]) expect(result.document.scene.nodes[nodeId]).toEqual(document.scene.nodes[nodeId]);
    expect(result.document.scene.nodes[id(1001)]!.parentId).toBe(id(1000));
    expect(result.document.scene.nodes[id(1004)]!.parentId).toBe(id(1003));
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([NaN, Infinity, -Infinity])('rejects invalid offset %s before allocating any identities', value => {
    const document = fixture(), before = encodeSnapshot(document), random = vi.spyOn(crypto, 'randomUUID');
    expect(() => applyOperations(document, [{ type: 'duplicate', ids: [parent], worldOffset: [value, 0, 0] }])).toThrow();
    expect(random).not.toHaveBeenCalled(); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects an invalid copied transform even when later duplicates have valid offsets', () => {
    const document = fixture(); document.scene.nodes[other]!.transform.position = [Number.MAX_SAFE_INTEGER, 0, 0];
    const before = encodeSnapshot(document);
    const operations: SceneOperation[] = [1, -1].map(offset => ({ type: 'duplicate', ids: [other], worldOffset: [offset, 0, 0] as Vec3 }));
    expect(() => applyOperations(document, operations)).toThrow('safely represented numbers'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects a missing later source without exposing the earlier copy', () => {
    const document = fixture(), before = encodeSnapshot(document), random = vi.spyOn(crypto, 'randomUUID');
    expectCode(() => applyOperations(document, [{ type: 'duplicate', ids: [other] }, { type: 'duplicate', ids: [id(99)] }]), 'missing_node');
    expect(random).toHaveBeenCalledTimes(1); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('retains read-only and later locked-subtree enforcement', () => {
    const document = fixture(); document.scene.nodes[child]!.locked = true;
    const before = encodeSnapshot(document), operations: SceneOperation[] = [{ type: 'duplicate', ids: [other] }, { type: 'duplicate', ids: [parent] }];
    expectCode(() => applyOperations(document, operations, { readOnly: true }), 'read_only');
    expectCode(() => applyOperations(document, operations), 'node_locked'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each(['existing', 'retired', 'same-subtree', 'same-operation', 'later-operation'] as const)('rejects %s identity collisions without mutating the source', kind => {
    const document = fixture(); document.scene.retiredNodeIds.push(id(99));
    const before = encodeSnapshot(document), fresh = id(1000);
    const values = kind === 'existing' ? [parent] : kind === 'retired' ? [id(99)] : kind === 'same-operation' ? [fresh, id(1001), fresh] : [fresh, fresh];
    let index = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => values[index++]!);
    const operations: SceneOperation[] = kind === 'later-operation'
      ? [{ type: 'duplicate', ids: [other] }, { type: 'duplicate', ids: [other] }]
      : [{ type: 'duplicate', ids: kind === 'same-operation' ? [parent, other] : [parent] }];
    expectCode(() => applyOperations(document, operations), 'identity_reused'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('checks each full subtree allocation before generating IDs, even when called without a layout compiler', () => {
    const document = fixture();
    for (let index = 4; index <= SCENE_LIMITS.nodes - 1; index++) document.scene.nodes[id(index)] = group();
    const before = encodeSnapshot(document), random = vi.spyOn(crypto, 'randomUUID').mockReturnValue(id(1000));
    expectCode(() => applyOperations(document, [{ type: 'duplicate', ids: [parent] }]), 'budget_exceeded');
    expect(random).not.toHaveBeenCalled();
    expectCode(() => applyOperations(document, [{ type: 'duplicate', ids: [other] }, { type: 'duplicate', ids: [other] }]), 'budget_exceeded');
    expect(random).toHaveBeenCalledTimes(1); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects the visible triangle budget in a direct duplicate-only batch', () => {
    const document = createEmptyDocument(); document.scene.nodes[parent] = group();
    document.scene.materials[material] = { name: 'White', type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
    for (let index = 0; index < 104; index++) document.scene.nodes[id(index + 10)] = { ...group(parent), kind: 'primitive', materialId: material, geometry: { type: 'sphere', radius: 1 } };
    validateDocument(document); const before = encodeSnapshot(document);
    const operations: SceneOperation[] = [{ type: 'duplicate', ids: [parent] }, { type: 'duplicate', ids: [parent] }];
    expect(() => applyOperations(document, operations)).toThrow('triangles'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([false, true])('rejects direct light budgets with castShadow=%s', castShadow => {
    const document = createEmptyDocument(); document.scene.nodes[parent] = { ...group(), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 0, castShadow } };
    const before = encodeSnapshot(document), operations: SceneOperation[] = Array.from({ length: castShadow ? 1 : 4 }, () => ({ type: 'duplicate', ids: [parent] }));
    expect(() => applyOperations(document, operations)).toThrow(castShadow ? 'shadowLights' : 'lights'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('still rejects intermediate overflow in a mixed duplicate/delete batch whose final state would fit', () => {
    const document = createEmptyDocument(); document.scene.nodes[parent] = { ...group(), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 0, castShadow: true } };
    const before = encodeSnapshot(document);
    expect(() => applyOperations(document, [{ type: 'duplicate', ids: [parent] }, { type: 'delete', ids: [parent] }])).toThrow('shadowLights');
    expect(encodeSnapshot(document)).toEqual(before);
  });
});
