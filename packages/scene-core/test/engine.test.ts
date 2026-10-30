import { describe, expect, it } from 'vitest';
import { validateArtifactResourceRef } from '@societas/blob-store-contracts';
import { resourceFixture } from './resource-fixture.js';
import { applyOperations, cloneDocument, createDeskDocument, createEmptyDocument, decodeSnapshot, encodeSnapshot, identityTransform, newId, sceneLocationSchema, sceneSnapshotSchema, SceneHistory, validateDocument, validateOperations, validateSchema, valuesEqual, worldMatrix, nodeBounds, resolveSceneLocation, SCENE_NODE_LOCATION, type SceneDocument, type SceneNode } from '../src/index.js';
import sample from '../resources/examples/desk.scene.json' with { type: 'json' };

const table = '10000000-0000-4000-8000-000000000002';
const lamp = '10000000-0000-4000-8000-000000000005';
const shade = '10000000-0000-4000-8000-000000000008';
const root = '10000000-0000-4000-8000-000000000001';
const group = (name: string, parentId: string | null = null): SceneNode => ({ kind: 'group', name, parentId, order: 0, visible: true, locked: false, transform: identityTransform() });
function closeArray(a: ArrayLike<number>, b: ArrayLike<number>): void { expect(a.length).toBe(b.length); for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i]!, 4); }

describe('Scene contract and codec', () => {
  it('validates the original desk sample and round trips canonical Canvas CBOR', () => {
    const doc = validateDocument(sample); expect(Object.keys(doc.scene.nodes)).toHaveLength(9);
    expect(valuesEqual(doc, decodeSnapshot(encodeSnapshot(doc)))).toBe(true);
    expect(valuesEqual(doc, createDeskDocument())).toBe(true);
  });
  it('has an initial snapshot below 64 KiB and no resource references', () => {
    const bytes = encodeSnapshot(createEmptyDocument()); expect(bytes.length).toBeLessThanOrEqual(65536);
    expect(decodeSnapshot(bytes).scene.assets).toEqual({});
    validateSchema(createEmptyDocument(), sceneSnapshotSchema as Record<string, unknown>);
  });
  it('keeps explicit Canvas resource descriptors distinct from legacy hash-only objects', () => {
    const doc = createEmptyDocument();
    const blob = resourceFixture('a'.repeat(64), 100); expect(() => validateArtifactResourceRef(blob)).not.toThrow();
    expect(() => validateArtifactResourceRef({ hash: blob.hash })).toThrow();
    // Canvas descriptors are data. Authorization belongs to the Host, not an SDK marker.
    const holder = { ...doc, extra: blob } as unknown as SceneDocument;
    const copied = (cloneDocument(holder) as unknown as { extra: unknown }).extra;
    expect(copied).toEqual(blob); expect(copied).not.toBe(blob);
    expect(() => validateDocument(holder)).toThrow('Unknown field extra');
  });
  it.each([
    ['missing parent', (d: SceneDocument) => { d.scene.nodes[lamp]!.parentId = newId(); }],
    ['hierarchy cycle', (d: SceneDocument) => { d.scene.nodes[root]!.parentId = shade; }],
    ['retired identity', (d: SceneDocument) => { d.scene.retiredNodeIds.push(table); }],
    ['infinite transform', (d: SceneDocument) => { d.scene.nodes[lamp]!.transform.position[0] = Infinity; }],
    ['zero scale', (d: SceneDocument) => { d.scene.nodes[lamp]!.transform.scale[1] = 0; }],
    ['invalid quaternion', (d: SceneDocument) => { d.scene.nodes[lamp]!.transform.rotation = [0, 0, 0, 2]; }],
    ['unknown field', (d: SceneDocument) => { (d.scene.nodes[lamp] as unknown as Record<string, unknown>).script = 'run'; }],
  ])('rejects %s', (_, mutate) => { const doc = createDeskDocument(); mutate(doc); expect(() => validateDocument(doc)).toThrow(); });
  it('validates locations without document mutation and marks deleted / hidden targets', () => {
    const doc = createDeskDocument(), before = encodeSnapshot(doc), payload = { nodeId: lamp };
    validateSchema({ locationType: SCENE_NODE_LOCATION, payload }, sceneLocationSchema as Record<string, unknown>);
    expect(resolveSceneLocation(doc, payload).status).toBe('resolved');
    expect(encodeSnapshot(doc)).toEqual(before);
    doc.scene.nodes[root]!.visible = false; expect(resolveSceneLocation(doc, payload).status).toBe('hidden');
    expect(resolveSceneLocation(doc, { nodeId: newId() }).status).toBe('unresolvable');
  });
});

describe('Atomic operations and identity', () => {
  it('rejects an invalid final operation without applying earlier valid operations', () => {
    const doc = createDeskDocument(), before = encodeSnapshot(doc);
    expect(() => applyOperations(doc, [{ type: 'translate', id: lamp, delta: [0.2, 0, 0], space: 'world' }, { type: 'setTransform', id: table, transform: { scale: [0, 1, 1] } }])).toThrow();
    expect(encodeSnapshot(doc)).toEqual(before);
  });
  it('does not create a false change for a no-op or canonical key order', () => {
    const doc = createDeskDocument();
    expect(applyOperations(doc, []).changed).toBe(false);
    expect(applyOperations(doc, [{ type: 'updateNode', id: lamp, patch: { name: doc.scene.nodes[lamp]!.name } }]).changed).toBe(false);
  });
  it.each(['local', 'world'] as const)('does not dirty history for a zero %s translation', space => {
    const doc = createDeskDocument(), history = new SceneHistory(doc), before = encodeSnapshot(doc);
    const result = history.apply([{ type: 'translate', id: lamp, delta: [0, 0, 0], space }]);
    expect(result.changed).toBe(false); expect(result.changedIds).toEqual([]);
    expect(history.canUndo).toBe(false); expect(encodeSnapshot(history.current)).toEqual(before);
  });
  it('translates through a rotated, scaled parent without rewriting local rotation or scale', () => {
    const doc = createDeskDocument();
    doc.scene.nodes[root]!.transform = { position: [1.1, 2.2, 3.3], rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)], scale: [2, 3, 4] };
    doc.scene.nodes[lamp]!.transform.rotation = [0, Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6)];
    doc.scene.nodes[lamp]!.transform.scale = [1.2, 2.3, 3.4];
    const before = worldMatrix(doc, lamp), original = doc.scene.nodes[lamp]!.transform, delta: [number, number, number] = [0.2, -0.5, 1];
    const result = applyOperations(doc, [{ type: 'translate', id: lamp, delta, space: 'world' }]);
    const after = worldMatrix(result.document, lamp), transformed = result.document.scene.nodes[lamp]!.transform;
    delta.forEach((value, axis) => expect(after[12 + axis]! - before[12 + axis]!).toBeCloseTo(value, 5));
    expect(transformed.rotation).toEqual(original.rotation); expect(transformed.scale).toEqual(original.scale);
  });
  it('moves the selected lamp in world +X and changes only the lampshade color', () => {
    const doc = createDeskDocument(), world = worldMatrix(doc, lamp);
    const result = applyOperations(doc, [{ type: 'translate', id: lamp, delta: [0.2, 0, 0], space: 'world' }, { type: 'setMaterial', ids: [shade], patch: { baseColor: '#0000FF' } }]);
    expect(worldMatrix(result.document, lamp)[12]).toBeCloseTo(world[12]! + 0.2);
    expect(result.document.scene.nodes[table]).toEqual(doc.scene.nodes[table]);
    expect(new Set(result.changedIds)).toEqual(new Set([lamp, shade]));
    const shadeNode = result.document.scene.nodes[shade]!; expect(shadeNode.kind).toBe('primitive');
    if (shadeNode.kind === 'primitive') expect(result.document.scene.materials[shadeNode.materialId]!.baseColor).toBe('#0000FF');
    expect(doc.scene.materials['20000000-0000-4000-8000-000000000002']!.baseColor).toBe('#353A40');
    expect(result.document.scene.materials['20000000-0000-4000-8000-000000000002']!.baseColor).toBe('#353A40');
  });
  it('normalizes nonzero quaternion input and rejects the zero quaternion', () => {
    const doc = createDeskDocument();
    const result = applyOperations(doc, [{ type: 'setTransform', id: lamp, transform: { rotation: [0, 0, 0, 2] } }]);
    expect(result.document.scene.nodes[lamp]!.transform.rotation).toEqual([0, 0, 0, 1]);
    expect(() => applyOperations(doc, [{ type: 'setTransform', id: lamp, transform: { rotation: [0, 0, 0, 0] } }])).toThrow();
  });
  it('copies subtrees with fresh identities and retires deleted identities', () => {
    const doc = createDeskDocument(), copy = applyOperations(doc, [{ type: 'duplicate', ids: [lamp, shade] }]).document;
    expect(Object.keys(copy.scene.nodes)).toHaveLength(14);
    const added = Object.keys(copy.scene.nodes).filter(id => !doc.scene.nodes[id]); expect(new Set(added).size).toBe(5);
    const deleted = applyOperations(copy, [{ type: 'delete', ids: [lamp] }]).document;
    expect(deleted.scene.retiredNodeIds).toContain(shade);
    expect(() => applyOperations(deleted, [{ type: 'createNode', id: lamp, node: group('new') }])).toThrow('retired');
  });
  it.each([
    ['Chinese limit', '灯'.repeat(256)], ['emoji limit', '🪴'.repeat(256)], ['short name', 'Lamp'],
  ])('duplicates %s without exceeding the Unicode character limit', (_, name) => {
    const doc = createDeskDocument(); doc.scene.nodes[lamp]!.name = name;
    const history = new SceneHistory(doc), before = encodeSnapshot(doc);
    const result = history.apply([{ type: 'duplicate', ids: [lamp] }]);
    const copied = Object.entries(result.document.scene.nodes).filter(([id]) => !doc.scene.nodes[id]);
    expect(copied).toHaveLength(5);
    const copyRoot = copied.find(([, node]) => node.parentId === root)![1];
    expect(copyRoot.name).toBe([...name].slice(0, 253).join('') + ' 副本');
    expect([...copyRoot.name].length).toBeLessThanOrEqual(256);
    expect(copyRoot.transform).toEqual(doc.scene.nodes[lamp]!.transform);
    expect(encodeSnapshot(history.undo())).toEqual(before);
    expect(Object.keys(history.redo().scene.nodes)).toHaveLength(14);
  });
  it('preserves exact object identities through undo and redo', () => {
    const doc = createDeskDocument(), history = new SceneHistory(doc);
    history.apply([{ type: 'delete', ids: [lamp] }]); expect(history.current.scene.nodes[lamp]).toBeUndefined();
    expect(valuesEqual(history.undo(), doc)).toBe(true); expect(history.redo().scene.nodes[lamp]).toBeUndefined();
    history.reset(createEmptyDocument()); expect(history.canUndo).toBe(false); expect(history.canRedo).toBe(false);
  });
  it('rejects unknown operation fields and read-only mutations', () => {
    expect(() => validateOperations([{ type: 'translate', id: lamp, delta: [0, 0, 0], space: 'world', force: true }])).toThrow();
    expect(() => applyOperations(createDeskDocument(), [], { readOnly: true })).toThrow('read-only');
  });
});

describe('Hierarchy, locks and budgets', () => {
  it.each([lamp, root])('preserves exact TRS and history when reparenting %s to its current parent', id => {
    const doc = createDeskDocument();
    doc.scene.nodes[id]!.transform = { position: [0.42, 0.75, -0.12], rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)], scale: [1.2, 2.3, 3.4] };
    const before = encodeSnapshot(doc), history = new SceneHistory(doc);
    const result = history.apply([{ type: 'reparent', ids: [id], parentId: doc.scene.nodes[id]!.parentId }]);
    expect(result.changed).toBe(false); expect(result.changedIds).toEqual([]); expect(result.summary).toEqual([]);
    expect(history.canUndo).toBe(false); expect(encodeSnapshot(history.current)).toEqual(before);
  });
  it('checks locked descendants even when the requested parent is unchanged', () => {
    const doc = createDeskDocument(); doc.scene.nodes[shade]!.locked = true;
    expect(() => applyOperations(doc, [{ type: 'reparent', ids: [lamp], parentId: root }])).toThrow('locked');
  });
  it('reparents and groups while preserving world transforms', () => {
    const doc = createDeskDocument(), before = worldMatrix(doc, shade);
    const moved = applyOperations(doc, [{ type: 'reparent', ids: [shade], parentId: root }]).document; closeArray(worldMatrix(moved, shade), before);
    const grouped = applyOperations(moved, [{ type: 'group', ids: [shade, table], name: '组合' }]).document; closeArray(worldMatrix(grouped, shade), before);
    expect(nodeBounds(grouped, root)).not.toBeNull();
  });
  it('groups and reparents rotated nodes with nonuniform scale', () => {
    const doc = createDeskDocument();
    doc.scene.nodes[lamp]!.transform.rotation = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];
    doc.scene.nodes[lamp]!.transform.scale = [2, 1, 3];
    const before = worldMatrix(doc, lamp);
    const grouped = applyOperations(doc, [{ type: 'group', ids: [lamp], name: 'Rotated lamp' }]).document;
    closeArray(worldMatrix(grouped, lamp), before);
    const moved = applyOperations(grouped, [{ type: 'reparent', ids: [lamp], parentId: null }]).document;
    closeArray(worldMatrix(moved, lamp), before);
  });
  it('rejects nonrepresentable shear instead of silently changing geometry', () => {
    const doc = createDeskDocument(), parent = newId();
    doc.scene.nodes[parent] = { ...group('stretched'), transform: { position: [0, 0, 0], rotation: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)], scale: [2, 1, 1] } };
    expect(() => applyOperations(doc, [{ type: 'reparent', ids: [lamp], parentId: parent }])).toThrow('shear');
  });
  it.each(['delete', 'duplicate', 'group', 'reparent', 'translate', 'setMaterial'] as const)('protects locked descendant against %s', type => {
    const doc = createDeskDocument(); doc.scene.nodes[shade]!.locked = true;
    const op = type === 'translate' ? { type, id: lamp, delta: [1, 0, 0] as [number, number, number], space: 'world' as const } : type === 'setMaterial' ? { type, ids: [lamp], patch: { baseColor: '#ffffff' } } : type === 'group' ? { type, ids: [lamp], name: 'group' } : type === 'reparent' ? { type, ids: [lamp], parentId: null } : { type, ids: [lamp] };
    expect(() => applyOperations(doc, [op])).toThrow('locked');
  });
  it('allows explicit unlock while preserving ancestor protection', () => {
    const doc = createDeskDocument(); doc.scene.nodes[shade]!.locked = true;
    expect(applyOperations(doc, [{ type: 'updateNode', id: shade, patch: { locked: false } }]).document.scene.nodes[shade]!.locked).toBe(false);
    doc.scene.nodes[lamp]!.locked = true;
    expect(() => applyOperations(doc, [{ type: 'updateNode', id: shade, patch: { locked: false } }])).toThrow();
  });
  it('checks visible light budget after duplicate and unhide', () => {
    let doc = createEmptyDocument(); const ids: string[] = [];
    for (let i = 0; i < 4; i++) { const id = newId(); ids.push(id); doc = applyOperations(doc, [{ type: 'createNode', id, node: { ...group('light'), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 5 } } }]).document; }
    expect(() => applyOperations(doc, [{ type: 'duplicate', ids: [ids[0]!] }])).toThrow('lights');
    const fifth = newId(); doc = applyOperations(doc, [{ type: 'createNode', id: fifth, node: { ...group('hidden light'), visible: false, kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 5 } } }]).document;
    expect(() => applyOperations(doc, [{ type: 'updateNode', id: fifth, patch: { visible: true } }])).toThrow('lights');
  });
});
