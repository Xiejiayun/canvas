import { describe, expect, it } from 'vitest';
import { applyOperations, booleanDependents, cloneDocument, createEmptyBooleanDocument, createEmptyConstraintDocument, decodeSnapshot, encodeSnapshot, evaluateSceneGeometry, identityTransform, migrateToAssembly, migrateToBoolean, migrateToComponent, migrateToMechanism, migrateToSpace, parameterDependents, SceneError, SceneHistory, validateDocument, validateSchema, constraintSnapshotSchema, type BooleanDocument, type BooleanMeshGeometry, type BooleanNode, type SceneDocument, type SceneOperation } from '@societas/scene-core';
import { bid, booleanBox, booleanFixture, booleanIds as ids, booleanNode, enclosureFixture, mm } from './boolean-fixtures.js';
import { rectangle, sid, sketchFixture } from './sketch-fixtures.js';
import { revolveFixture } from './revolve-fixtures.js';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { createAssetImport, createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument, compileArray, nodeBounds, SCENE_BOOLEAN_LIMITS, verifyDocumentAssets } from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';

function mesh(document: BooleanDocument, id = ids.result): BooleanMeshGeometry {
  const geometry = evaluateSceneGeometry(document).geometries[id]!;
  expect(geometry.type).toBe('mesh'); expect('measurement' in geometry && geometry.measurement).toBe('mesh');
  return geometry as BooleanMeshGeometry;
}
function rejects(document: SceneDocument, operations: SceneOperation[], code: string): void {
  const before = encodeSnapshot(document); let failure: unknown;
  try { applyOperations(document, operations); } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(SceneError); expect((failure as SceneError).code).toBe(code); expect(encodeSnapshot(document)).toEqual(before);
}

describe('Boolean document graph and atomic editing', () => {
  it('recomputes Case B from SI expressions, preserving inputs and round-trip source', () => {
    const source = enclosureFixture(), baseline = encodeSnapshot(source), history = new SceneHistory(source);
    const before = mesh(source); expect(before.volume * 1e9).toBeCloseTo(56675, 6);
    expect(before.bounds.min).toEqual([-0.06, 0, -0.04]); expect(before.bounds.max).toEqual([0.06, 0.032, 0.04]);
    const changed = history.apply([{ type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: mm(140) } }]);
    const after = mesh(changed.document as BooleanDocument); expect(after.volume * 1e9).toBeCloseTo(64375, 6); expect(after.bounds.max[0] - after.bounds.min[0]).toBeCloseTo(0.14, 14);
    expect(new Set(changed.changedIds)).toEqual(new Set([ids.outer, ids.inner, ids.hollow, ids.result]));
    expect(changed.document.scene.nodes).toEqual(source.scene.nodes); expect(decodeSnapshot(encodeSnapshot(changed.document))).toEqual(changed.document);
    expect(encodeSnapshot(history.undo())).toEqual(baseline); expect(history.redo()).toEqual(changed.document);
    expect(JSON.stringify(changed.document)).not.toMatch(/positions|indices|quantization|measurement/);
    expect(before).not.toHaveProperty('analyticVolume'); expect(before.quantizationDisplacement).toBeLessThan(1e-8);
  });
  it.each([['union', 1500], ['subtract', 500], ['intersect', 500]] as const)('supports %s as a persistent editable operation', (operation, volume) => {
    const source = booleanFixture(), changed = applyOperations(source, [{ type: 'setBoolean', id: ids.result, operation, operands: [ids.outer, ids.inner] }]);
    expect(mesh(changed.document as BooleanDocument).volume * 1e9).toBeCloseTo(volume, 8);
  });
  it('creates a feature and hides inputs in one history step', () => {
    const source = booleanFixture(); delete source.scene.nodes[ids.result];
    source.scene.nodes[ids.outer]!.visible = true; source.scene.nodes[ids.inner]!.visible = true;
    const history = new SceneHistory(source);
    history.apply([{ type: 'createNode', id: ids.result, node: booleanNode([ids.outer, ids.inner]) }, { type: 'updateNode', id: ids.outer, patch: { visible: false } }, { type: 'updateNode', id: ids.inner, patch: { visible: false } }]);
    expect(history.undo()).toEqual(source); expect(history.canUndo).toBe(false); expect(history.redo().scene.nodes[ids.result]).toBeDefined();
  });
  it('includes hidden and unchanged-volume consumers in dependency and lock checks', () => {
    const source = enclosureFixture();
    expect(new Set(parameterDependents(source, [ids.width]))).toEqual(new Set([ids.outer, ids.inner, ids.hollow, ids.result]));
    expect(booleanDependents(source, [ids.inner])).toEqual([ids.hollow, ids.result]);
    source.scene.nodes[ids.result]!.locked = true;
    rejects(source, [{ type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: mm(140) } }], 'node_locked');
    rejects(source, [{ type: 'translate', id: ids.inner, space: 'local', delta: [0.0001, 0, 0] }], 'node_locked');
    const metadata = applyOperations(source, [{ type: 'updateNode', id: ids.inner, patch: { name: 'Cutter' } }]);
    expect(metadata.changedIds).toEqual([ids.inner]);
  });
  it('rejects missing, cyclic, unsupported and empty results atomically', () => {
    const source = booleanFixture();
    rejects(source, [{ type: 'setBoolean', id: ids.result, operation: 'union', operands: [ids.outer, bid(999)] }], 'missing_boolean_input');
    rejects(source, [{ type: 'setBoolean', id: ids.result, operation: 'union', operands: [ids.outer, ids.result] }], 'boolean_cycle');
    rejects(source, [{ type: 'setBoolean', id: ids.result, operation: 'subtract', operands: [ids.outer, ids.outer] }], 'boolean_empty');
    const invalid = cloneDocument(source) as BooleanDocument;
    invalid.scene.nodes[ids.outer] = { ...invalid.scene.nodes[ids.outer]!, kind: 'primitive', geometry: { type: 'plane', width: 1, height: 1 }, materialId: ids.material } as BooleanDocument['scene']['nodes'][string];
    delete (invalid.scene.nodes[ids.outer] as unknown as Record<string, unknown>).dimensions;
    expect(() => validateDocument(invalid)).toThrow(/supported Boolean solid/);
  });
  it('protects referenced sources, but preserves visibility when deleting only the result', () => {
    const source = booleanFixture(); rejects(source, [{ type: 'delete', ids: [ids.outer] }], 'boolean_input_in_use');
    const result = applyOperations(source, [{ type: 'delete', ids: [ids.result] }]);
    expect(result.document.scene.nodes[ids.outer]!.visible).toBe(false); expect(result.document.scene.nodes[ids.inner]!.visible).toBe(false);
    expect(result.document.scene.materials[ids.material]).toBeDefined();
  });
  it('rejects double transforms and direct reparenting, while a complete group moves once', () => {
    const source = booleanFixture(), group = bid(200), target = bid(201);
    rejects(source, [{ type: 'translate', id: ids.outer, delta: [0.001, 0, 0], space: 'world' }, { type: 'translate', id: ids.result, delta: [0.001, 0, 0], space: 'world' }], 'boolean_double_transform');
    rejects(source, [{ type: 'group', ids: [ids.outer, ids.result], name: 'Incomplete', id: group }], 'boolean_parent_mismatch');
    source.scene.nodes[target] = { kind: 'group', name: 'Target', parentId: null, order: 10, visible: true, locked: false, transform: identityTransform() };
    rejects(source, [{ type: 'reparent', ids: [ids.outer, ids.inner, ids.result], parentId: target }], 'boolean_reparent');
    const grouped = applyOperations(source, [{ type: 'group', ids: [ids.outer, ids.inner, ids.result], name: 'Assembly', id: group }]).document as BooleanDocument;
    for (const id of [ids.outer, ids.inner, ids.result]) expect(grouped.scene.nodes[id]!.transform).toEqual(source.scene.nodes[id]!.transform);
    const moved = applyOperations(grouped, [{ type: 'translate', id: group, delta: [1, 2, 3], space: 'world' }, { type: 'reparent', ids: [group], parentId: target }]).document as BooleanDocument;
    expect(mesh(moved)).toEqual(mesh(grouped)); expect(moved.scene.nodes[group]!.transform.position).toEqual([1, 2, 3]);
  });
  it('duplicates a result with shared sources and remaps a complete multi-root copy', () => {
    const source = booleanFixture();
    const single = applyOperations(source, [{ type: 'duplicate', ids: [ids.result], worldOffset: [0.02, 0, 0] }]).document as BooleanDocument;
    const clone = Object.entries(single.scene.nodes).find(([id]) => !source.scene.nodes[id])![1] as BooleanNode;
    expect(clone.operands).toEqual([ids.outer, ids.inner]); expect(clone.transform.position).toEqual([0.02, 0, 0]);
    const complete = applyOperations(source, [{ type: 'duplicate', ids: [ids.outer, ids.inner, ids.result] }]).document as BooleanDocument;
    const copied = Object.entries(complete.scene.nodes).filter(([id]) => !source.scene.nodes[id]);
    const result = copied.find(([, node]) => node.kind === 'boolean')![1] as BooleanNode;
    expect(result.operands.every(id => copied.some(([copyId]) => copyId === id))).toBe(true);
    rejects(source, [{ type: 'duplicate', ids: [ids.outer, ids.inner, ids.result], worldOffset: [0.02, 0, 0] }], 'boolean_double_transform');
  });
  it('keeps Boolean material changes independent of input materials', () => {
    const source = booleanFixture();
    const result = applyOperations(source, [{ type: 'setMaterial', ids: [ids.result], patch: { baseColor: '#FF0000' } }]);
    const node = result.document.scene.nodes[ids.result] as BooleanNode;
    expect(result.document.scene.materials[node.materialId]!.baseColor).toBe('#FF0000'); expect(result.document.scene.materials[ids.material]!.baseColor).toBe('#777777');
    expect(result.changedIds).toEqual([ids.result]);
  });
  it('migrates only forward and preserves the old contract', () => {
    const old = createEmptyConstraintDocument(), copy = migrateToBoolean(old);
    expect(copy).toEqual(createEmptyBooleanDocument()); expect(old.version).toBe(5); expect(() => validateSchema(copy, constraintSnapshotSchema)).toThrow();
    expect(() => migrateToBoolean(copy)).toThrow(/already uses/);
  });
  it('cuts an existing generated extrusion without replacing its source sketch', () => {
    const source = migrateToBoolean(sketchFixture(rectangle(false)));
    source.scene.materials[ids.material] = source.scene.materials[sid(900)]!;
    source.scene.nodes[ids.inner] = booleanBox('Cutter', [mm(40), mm(100), mm(100)], [0.02, 0.02, 0.0025]);
    source.scene.nodes[ids.result] = booleanNode([sid(200), ids.inner], 'intersect');
    expect(mesh(source).volume * 1e9).toBeCloseTo(8000, 7);
    expect(source.scene.sketches[sid(100)]).toEqual(rectangle(false));
  });
  it('accepts a bounded generated revolve entirely within its operand', () => {
    const original = revolveFixture(); const revolve = original.scene.nodes[sid(200)]; if (revolve?.kind !== 'revolve') throw new Error('fixture'); revolve.segments = 8;
    const source = migrateToBoolean(original);
    source.scene.materials[ids.material] = source.scene.materials[sid(900)]!;
    source.scene.nodes[ids.inner] = booleanBox('Envelope', [mm(100), mm(100), mm(100)]);
    source.scene.nodes[ids.result] = booleanNode([sid(200), ids.inner], 'intersect');
    const result = mesh(source); expect(result.volume).toBeCloseTo(evaluateSceneGeometry(original).volumes[sid(200)]!, 14);
    expect(source.scene.nodes[sid(200)]).toEqual(original.scene.nodes[sid(200)]);
  });
  it('uses input local TRS once and keeps result and parent transforms outside its mesh', () => {
    const source = booleanFixture(); source.scene.nodes[ids.result] = booleanNode([ids.outer, ids.inner], 'intersect');
    source.scene.nodes[ids.outer]!.transform.scale = [2, 1, 0.5];
    const result = mesh(source); expect(result.volume * 1e9).toBeCloseTo(500, 7);
    expect(result.bounds).toEqual({ min: [0, -0.005, -0.0025], max: [0.01, 0.005, 0.0025] });
    const changed = applyOperations(source, [{ type: 'setTransform', id: ids.result, transform: { position: [1, 2, 3], scale: [2, 3, 4], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] } }]);
    expect(mesh(changed.document as BooleanDocument)).toEqual(result); expect(changed.changedIds).toEqual([ids.result]);
    rejects(source, [{ type: 'setTransform', id: ids.outer, transform: { scale: [-1, 1, 1] } }], 'invalid_document');
  });
  it('shares an identical recipe within one evaluation but refreshes it after source mutation', () => {
    const source = enclosureFixture(), copied = applyOperations(source, [{ type: 'duplicate', ids: [ids.result], worldOffset: [0.2, 0, 0] }]).document as BooleanDocument;
    const clone = Object.keys(copied.scene.nodes).find(id => !source.scene.nodes[id])!;
    expect(mesh(copied, clone).volume * 1e9).toBeCloseTo(56675, 6);
    copied.scene.parameters[ids.width]!.expression = mm(140);
    expect(mesh(copied, clone).volume * 1e9).toBeCloseTo(64375, 6);
    expect(mesh(source).volume * 1e9).toBeCloseTo(56675, 6);
  });
  it('reports the transitive source impact even when a containment result stays geometrically equal', () => {
    const source = booleanFixture(); source.scene.nodes[ids.inner] = booleanBox('Envelope', [mm(100), mm(100), mm(100)]);
    source.scene.nodes[ids.result] = booleanNode([ids.outer, ids.inner], 'intersect');
    const before = mesh(source), changed = applyOperations(source, [{ type: 'translate', id: ids.inner, space: 'local', delta: [0.001, 0, 0] }]);
    expect(mesh(changed.document as BooleanDocument)).toEqual(before); expect(new Set(changed.changedIds)).toEqual(new Set([ids.inner, ids.result]));
    const locked = cloneDocument(source) as BooleanDocument; locked.scene.nodes[ids.result]!.locked = true;
    rejects(locked, [{ type: 'setParametricBox', id: ids.inner, dimensions: { width: mm(101), height: mm(100), depth: mm(100) } }], 'node_locked');
  });
  it.each([
    [7, (doc: BooleanDocument) => migrateToComponent(doc)],
    [8, (doc: BooleanDocument) => migrateToAssembly(doc)],
    [9, (doc: BooleanDocument) => migrateToMechanism(doc)],
    [10, (doc: BooleanDocument) => migrateToSpace(doc)],
  ] as const)('propagates transitive Boolean changedIds when editing operands in v%i documents', (version, migrate) => {
    const base = enclosureFixture();
    const doc = migrate(base);
    expect(doc.version).toBe(version);
    const translated = applyOperations(doc, [{ type: 'translate', id: ids.inner, space: 'local', delta: [0.001, 0, 0] }]);
    expect(new Set(translated.changedIds)).toEqual(new Set([ids.inner, ids.hollow, ids.result]));
    const resized = applyOperations(doc, [{ type: 'setParametricBox', id: ids.inner, dimensions: { width: mm(105), height: mm(27), depth: mm(70) } }]);
    expect(new Set(resized.changedIds)).toEqual(new Set([ids.inner, ids.hollow, ids.result]));
    const transformed = applyOperations(doc, [{ type: 'setTransform', id: ids.outer, transform: { position: [0.002, 0, 0] } }]);
    expect(new Set(transformed.changedIds)).toEqual(new Set([ids.outer, ids.hollow, ids.result]));
    // Adding a new Boolean consumer also reports it in changedIds alongside direct edits
    const withoutResult = cloneDocument(doc);
    delete withoutResult.scene.nodes[ids.result];
    const added = applyOperations(withoutResult, [{ type: 'createNode', id: ids.result, node: booleanNode([ids.hollow, ids.outer], 'union') }]);
    expect(added.changedIds).toContain(ids.result);
  });
  it('counts hidden features and rejects excessive dependency depth before computing', () => {
    const source = booleanFixture(); delete source.scene.nodes[ids.result];
    for (let index = 0; index <= SCENE_BOOLEAN_LIMITS.features; index++) source.scene.nodes[bid(1000 + index)] = { ...booleanNode([ids.outer, ids.inner], 'union'), visible: false };
    expect(() => validateDocument(source)).toThrow(/feature count/);
    const chain = booleanFixture(); delete chain.scene.nodes[ids.result]; let previous = ids.outer;
    for (let index = 0; index <= SCENE_BOOLEAN_LIMITS.dependencyDepth; index++) { const id = bid(2000 + index); chain.scene.nodes[id] = { ...booleanNode([previous, ids.inner], 'union'), visible: false }; previous = id; }
    expect(() => validateDocument(chain)).toThrow(/dependency depth/);
  });
  it('retains shared sketch source protection through Boolean consumers', () => {
    const source = migrateToBoolean(sketchFixture(rectangle(false)));
    source.scene.materials[ids.material] = source.scene.materials[sid(900)]!;
    source.scene.nodes[ids.inner] = booleanBox('Envelope', [mm(200), mm(200), mm(200)]);
    source.scene.nodes[ids.result] = { ...booleanNode([sid(200), ids.inner], 'intersect'), locked: true };
    rejects(source, [{ type: 'setExtrusion', id: sid(200), sketchId: sid(100), height: mm(6) }], 'node_locked');
    rejects(source, [{ type: 'setSketch', id: sid(100), sketch: rectangle(false) }], 'node_locked');
  });
  it('preserves actual Canvas resource reference assets, tombstones and source bytes across every older format copy', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    for (const empty of [createEmptyDocument(), createEmptyPrototypeDocument(), createEmptySketchDocument(), createEmptyRevolveDocument(), createEmptyConstraintDocument()]) {
      empty.scene.retiredNodeIds.push(bid(9000));
      const source = applyOperations(empty, [imported.operation]).document, before = encodeSnapshot(source), copied = migrateToBoolean(source);
      expect(copied.scene.retiredNodeIds).toEqual(source.scene.retiredNodeIds); expect(copied.scene.assets).toEqual(source.scene.assets);
      expect(isResourceFixture(copied.scene.assets[imported.assetId]!.blob)).toBe(true); await verifyDocumentAssets(copied, async () => bytes);
      expect(decodeSnapshot(encodeSnapshot(copied))).toEqual(copied); copied.scene.nodes[imported.instanceId]!.name = 'Copy'; expect(encodeSnapshot(source)).toEqual(before);
    }
  });
  it('rejects cross-parent grouping that would apply a Boolean basis change twice', () => {
    const source = booleanFixture(), parent = bid(300), bystander = bid(301);
    source.scene.nodes[parent] = { kind: 'group', name: 'Offset parent', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position: [0.01, 0, 0] } };
    source.scene.nodes[bystander] = { ...booleanBox('Bystander', [mm(10), mm(10), mm(10)]), parentId: parent };
    rejects(source, [{ type: 'group', ids: [bystander, ids.outer, ids.inner, ids.result], name: 'Mixed parents' }], 'boolean_reparent');
    // Choosing the existing Boolean basis keeps the closure's TRS unchanged.
    const safe = applyOperations(source, [{ type: 'group', ids: [ids.outer, ids.inner, ids.result, bystander], name: 'Original basis' }]).document as BooleanDocument;
    expect(mesh(safe)).toEqual(mesh(source)); expect(nodeBounds(safe, ids.result)).toEqual(nodeBounds(source, ids.result));
  });
  it('provides world bounds and arrays for Boolean results and earlier generated nodes in v6', () => {
    const source = booleanFixture(); const bounds = nodeBounds(source, ids.result)!;
    expect(bounds).not.toBeNull(); expect(bounds.min[0]).toBeCloseTo(-0.005, 9); expect(bounds.max[0]).toBe(0);
    const array = applyOperations(source, compileArray(source, [ids.result], { axes: [0, 1], counts: [2, 1], spacing: [0.02, 0] })).document;
    const copied = Object.keys(array.scene.nodes).find(id => !source.scene.nodes[id])!;
    expect(nodeBounds(array, copied)!.min[0]).toBeCloseTo(0.015, 8);
    const extrusion = migrateToBoolean(sketchFixture(rectangle(false)));
    expect(compileArray(extrusion, [sid(200)], { axes: [0, 1], counts: [2, 1], spacing: [0.1, 0] })).toHaveLength(1);
    expect(() => compileArray(source, [ids.result], { axes: [0, 1], counts: [33, 1], spacing: [0.02, 0] })).toThrow(/feature count/);
  });
});
