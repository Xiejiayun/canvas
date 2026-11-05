import { describe, expect, it } from 'vitest';
import { encodeSceneValue } from '../../src/codec.js';
import {
  applyOperations, compileSelectionTransform, compileSelectionTranslation, createEmptyDocument, encodeSnapshot, identityTransform, previewSelectionTransform, previewSelectionTranslation, SCENE_LIMITS, validateDocument, worldMatrix,
  type SceneDocument, type SceneNode, type SceneOperation, type Vec3,
} from '@societas/scene-core';

const id = (number: number): string => `10000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const parent = id(1), child = id(2);
const group = (parentId: string | null = null): SceneNode => ({ kind: 'group', name: 'Group', parentId, order: 0, visible: true, locked: false, transform: identityTransform() });
function fixture(): SceneDocument {
  const document = createEmptyDocument(); document.scene.nodes[parent] = group(); document.scene.nodes[child] = group(parent);
  document.scene.nodes[parent]!.transform.scale = [2, 3, 4]; document.scene.nodes[child]!.transform.position = [1, 2, 3];
  return document;
}
const snapshotBytes = (document: SceneDocument): number => encodeSceneValue(document).byteLength;

/** Legal material names fill the real CBOR budget; no mocked limit or codec. */
function budgetFixture(): SceneDocument {
  const document = fixture(), fullName = '🧱'.repeat(256);
  for (let index = 0; index < 1000; index++) document.scene.materials[id(100 + index)] = { name: fullName, type: 'standard', baseColor: '#ffffff', roughness: 0.5, metalness: 0 };
  let excess = snapshotBytes(document) - SCENE_LIMITS.snapshotBytes;
  expect(excess).toBeGreaterThan(0); expect(excess).toBeLessThan(1000 * 768);
  for (const material of Object.values(document.scene.materials)) {
    if (!excess) break;
    const reduction = Math.min(excess, 768), extraBytes = 768 - reduction, emoji = Math.floor(extraBytes / 3), remainder = extraBytes % 3;
    material.name = '🧱'.repeat(emoji) + (remainder === 1 ? 'é' : remainder === 2 ? '场' : '') + 'x'.repeat(256 - emoji - Number(remainder !== 0));
    excess -= reduction;
  }
  expect(snapshotBytes(document)).toBe(SCENE_LIMITS.snapshotBytes);
  // Keep the 256-code-point name and its CBOR header, but free exactly one byte.
  Object.values(document.scene.materials).find(material => material.name === fullName)!.name = '场' + '🧱'.repeat(255);
  expect(snapshotBytes(document)).toBe(SCENE_LIMITS.snapshotBytes - 1);
  return validateDocument(document);
}

describe('Transform-only atomic batch validation', () => {
  it('preserves sequential parent/child and repeated-ID semantics', () => {
    const document = fixture(), before = encodeSnapshot(document);
    const operations: SceneOperation[] = [
      { type: 'translate', id: parent, delta: [1, 0, 0], space: 'world' },
      { type: 'translate', id: child, delta: [2, 0, 0], space: 'world' },
      { type: 'setTransform', id: parent, transform: { rotation: [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)] } },
      { type: 'translate', id: child, delta: [0, 6, 0], space: 'world' },
      { type: 'translate', id: child, delta: [0, 1, 0], space: 'local' },
    ];
    let sequential = document;
    for (const operation of operations) sequential = applyOperations(sequential, [operation]).document;
    const batch = applyOperations(document, operations);
    expect(encodeSnapshot(batch.document)).toEqual(encodeSnapshot(sequential));
    expect(worldMatrix(batch.document, child)[12]).toBeCloseTo(-8);
    expect(worldMatrix(batch.document, child)[13]).toBeCloseTo(10);
    expect(worldMatrix(batch.document, child)[14]).toBeCloseTo(12);
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('keeps canonical equality and no history change across number-width boundaries', () => {
    const document = fixture(), before = encodeSnapshot(document);
    const values = [23, 24, 255, 256, 65535, 65536, 2 ** 32, -25, -257, 0.125, Math.PI, 0];
    const operations: SceneOperation[] = values.map(value => ({ type: 'setTransform', id: parent, transform: { position: [value, value, value] } }));
    const result = applyOperations(document, operations);
    expect(result.changed).toBe(false); expect(result.changedIds).toEqual([]); expect(result.summary).toEqual([]);
    expect(encodeSnapshot(result.document)).toEqual(before); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('retains the original validation path for mixed operation kinds', () => {
    const document = fixture(), before = encodeSnapshot(document);
    expect(() => applyOperations(document, [
      { type: 'translate', id: parent, delta: [1, 2, 3], space: 'world' },
      { type: 'updateNode', id: parent, patch: { locked: true } },
      { type: 'translate', id: child, delta: [1, 0, 0], space: 'world' },
    ])).toThrow('locked');
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('retains read-only and locked-subtree enforcement before returning partial changes', () => {
    const document = fixture(), operations: SceneOperation[] = [{ type: 'translate', id: parent, delta: [1, 0, 0], space: 'world' }];
    const before = encodeSnapshot(document);
    expect(() => applyOperations(document, operations, { readOnly: true })).toThrow('read-only');
    expect(encodeSnapshot(document)).toEqual(before);
    document.scene.nodes[child]!.locked = true; const locked = encodeSnapshot(document);
    expect(() => applyOperations(document, operations)).toThrow('locked'); expect(encodeSnapshot(document)).toEqual(locked);
  });
  it.each([
    { name: 'NaN displacement', operation: { type: 'translate', id: parent, delta: [NaN, 0, 0], space: 'world' } },
    { name: 'infinite displacement', operation: { type: 'translate', id: parent, delta: [0, Infinity, 0], space: 'world' } },
    { name: 'zero quaternion', operation: { type: 'setTransform', id: parent, transform: { rotation: [0, 0, 0, 0] } } },
    { name: 'quaternion norm overflow', operation: { type: 'setTransform', id: parent, transform: { rotation: [1e308, 1e308, 1e308, 1e308] } } },
    { name: 'zero scale', operation: { type: 'setTransform', id: parent, transform: { scale: [1, 0, 1] } } },
  ])('rejects intermediate $name even when the last transform would restore the document', ({ operation }) => {
    const document = fixture(), before = encodeSnapshot(document);
    expect(() => applyOperations(document, [operation as SceneOperation, { type: 'setTransform', id: parent, transform: document.scene.nodes[parent]!.transform }])).toThrow();
    expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects an intermediate translation result outside the CBOR safe-integer range', () => {
    const document = fixture(); document.scene.nodes[parent]!.transform.position[0] = Number.MAX_SAFE_INTEGER;
    const before = encodeSnapshot(document);
    const operations: SceneOperation[] = [1, -1].map(value => ({ type: 'translate', id: parent, delta: [value, 0, 0] as Vec3, space: 'world' }));
    expect(() => applyOperations(document, operations)).toThrow('safely represented numbers'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('admits exact snapshot-limit states and updates the byte delta from each preceding transform', () => {
    const document = budgetFixture(), before = encodeSnapshot(document);
    const operations: SceneOperation[] = [24, 0, 24].map(value => ({ type: 'setTransform', id: parent, transform: { position: [value, 0, 0] } }));
    const result = applyOperations(document, operations);
    expect(snapshotBytes(result.document)).toBe(SCENE_LIMITS.snapshotBytes);
    expect(result.document.scene.nodes[parent]!.transform.position).toEqual([24, 0, 0]); expect(encodeSnapshot(document)).toEqual(before);
  }, 15_000);
  it('rejects intermediate snapshot overflow even if the final transform would fit', () => {
    const document = budgetFixture(), before = encodeSnapshot(document);
    const operations: SceneOperation[] = [256, 0].map(value => ({ type: 'setTransform', id: parent, transform: { position: [value, 0, 0] } }));
    expect(() => applyOperations(document, operations)).toThrow('snapshotBytes'); expect(encodeSnapshot(document)).toEqual(before);
  }, 15_000);
  it('keeps global snapshot budget enforcement at full compilation and commit, not rendering preview', () => {
    const document = budgetFixture(), before = encodeSnapshot(document);
    const delta = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 256, 0, 0, 1];
    const preview = previewSelectionTransform(document, [parent], delta);
    expect(previewSelectionTranslation(document, [parent], [256, 0, 0])).toEqual(preview);
    expect(preview).toEqual([{ type: 'translate', id: parent, delta: [256, 0, 0], space: 'world' }]);
    expect(() => compileSelectionTransform(document, [parent], delta)).toThrow('snapshotBytes');
    expect(() => compileSelectionTranslation(document, [parent], [256, 0, 0])).toThrow('snapshotBytes');
    expect(() => applyOperations(document, preview)).toThrow('snapshotBytes');
    expect(encodeSnapshot(document)).toEqual(before);
  }, 15_000);
});
