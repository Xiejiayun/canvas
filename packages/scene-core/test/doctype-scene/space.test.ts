import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import * as core from '@societas/scene-core';
import {
  analyzeInterference, applyOperations, cloneDocument, compileClearanceZone, compileRoom, compileWorkstations,
  createAssetImport, createEmptyAssemblyDocument, createEmptyBooleanDocument, createEmptyComponentDocument,
  createEmptyConstraintDocument, createEmptyDocument, createEmptyMechanismDocument, createEmptyPrototypeDocument,
  createEmptyRevolveDocument, createEmptySketchDocument, createEmptySpaceDocument, decodeSnapshot, encodeSnapshot,
  evaluateAssembly, evaluateSceneGeometry, identityTransform, migrateToSpace, nodeBounds, orthographicViewPosition,
  readSceneLocation, SCENE_NODE_LOCATION, SceneError, SceneHistory, validateDocument, validateSpaceOperations, worldMatrix,
  type OrthographicSavedView, type ParameterExpression, type SceneNode, type SceneDocument, type SceneOperation,
  type SpaceCompilation, type SpaceDocument, type Vec3,
} from '@societas/scene-core';
import { assemblyFixture, assemblyIds } from './assembly-fixtures.js';
import { mechanismFixture, mechanismIds, radians } from './mechanism-fixtures.js';
import { triangleFixture } from '../glb-fixtures.js';

const sid = (value: number): string => `ac000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
type PrimitiveNode = Extract<SceneNode, { kind: 'primitive' }>;
const metres = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'm' }];
const edit = (source: SpaceDocument, operations: SceneOperation[]): SpaceDocument => applyOperations(source, operations).document as SpaceDocument;
const run = (source: SpaceDocument, compiled: SpaceCompilation): SpaceDocument => edit(source, compiled.operations);
function closeVector(actual: ArrayLike<number>, expected: ArrayLike<number>, precision = 10): void {
  expect(actual.length).toBe(expected.length);
  for (let index = 0; index < actual.length; index++) expect(actual[index]).toBeCloseTo(expected[index]!, precision);
}
function bounds(document: SpaceDocument, id: string, min: Vec3, max: Vec3): void {
  const actual = nodeBounds(document, id)!; closeVector(actual.min, min); closeVector(actual.max, max);
}
function changeParameter(document: SpaceDocument, compilation: SpaceCompilation, key: string, value: number): SpaceDocument {
  const id = compilation.parameterIds[key]!;
  return edit(document, [{ type: 'setParameter', id, parameter: { ...document.scene.parameters[id]!, expression: metres(value) } }]);
}
function rejects(document: SceneDocument, operations: SceneOperation[], code?: string): void {
  const before = encodeSnapshot(document); let error: unknown;
  try { applyOperations(document, operations); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); if (code) expect((error as SceneError).code).toBe(code);
  expect(encodeSnapshot(document)).toEqual(before);
}
function box(name = 'Box', position: Vec3 = [0, 0, 0]): PrimitiveNode {
  return { kind: 'primitive', name, parentId: null, order: 0, visible: true, locked: false, geometry: { type: 'box', width: 1, height: 1, depth: 1 }, materialId: sid(100), transform: { ...identityTransform(), position } };
}
function zoneFixture(): SpaceDocument {
  const document = createEmptySpaceDocument();
  document.scene.materials[sid(100)] = { name: 'Test', type: 'standard', baseColor: '#777777', roughness: 0.5, metalness: 0 };
  document.scene.nodes[sid(1)] = box(); document.scene.nodes[sid(2)] = box('Second box', [2, 0, 0]);
  document.scene.clearanceZones = [sid(1)]; return document;
}
const ortho = (orientation: OrthographicSavedView['orientation'] = 'top'): OrthographicSavedView => ({ name: orientation, projection: 'orthographic', orientation, target: [4, 1, 3], distance: 10, verticalSpan: 7 });

describe('format 10 spatial source compilers', () => {
  it('creates an editable wall ring and actual south door with independently computed volume', () => {
    const empty = createEmptySpaceDocument(), before = encodeSnapshot(empty), compiled = compileRoom(empty), room = run(empty, compiled), id = compiled.nodeIds[0]!;
    expect(encodeSnapshot(empty)).toEqual(before);
    expect(compiled.nodeIds).toHaveLength(1); expect(Object.values(room.scene.sketches)).toHaveLength(2);
    expect(Object.values(room.scene.nodes).filter(node => node.visible).map(node => node.name)).toEqual(['房间墙体']);
    expect(Object.values(room.scene.nodes).filter(node => !node.visible).map(node => node.name)).toEqual(['墙环构造体', '门洞构造体']);
    expect(evaluateSceneGeometry(room).volumes[id]).toBeCloseTo(((8 + 0.24) * (6 + 0.24) - 48) * 2.8 - 1 * 0.12 * 2.1, 10);
    bounds(room, id, [-0.12, 0, -0.12], [8.12, 2.8, 6.12]);
    const wider = changeParameter(room, compiled, 'door_width', 1.2);
    expect(evaluateSceneGeometry(wider).volumes[id]).toBeCloseTo(9.26688, 10);
    expect(new Set(Object.keys(wider.scene.nodes))).toEqual(new Set(Object.keys(room.scene.nodes)));
    expect(new Set(Object.keys(wider.scene.sketches))).toEqual(new Set(Object.keys(room.scene.sketches)));
    expect(JSON.stringify(wider)).not.toMatch(/positions|indices|meshTriangles/);
    expect(decodeSnapshot(encodeSnapshot(wider))).toEqual(wider);
  });

  it('keeps the door opening empty below its header and cuts wider after source edits', async () => {
    const empty = createEmptySpaceDocument(), compiled = compileRoom(empty), room = run(empty, compiled), wall = compiled.nodeIds[0]!;
    room.scene.materials[sid(100)] = { name: 'Probe', type: 'standard', baseColor: '#777777', roughness: 0.5, metalness: 0 };
    room.scene.nodes[sid(1)] = { ...box('Door probe', [3.5, 1, -0.06]), geometry: { type: 'box', width: 0.2, height: 0.2, depth: 0.08 } };
    room.scene.nodes[sid(2)] = { ...box('Jamb probe', [4.05, 1, -0.06]), geometry: { type: 'box', width: 0.04, height: 0.2, depth: 0.08 } };
    room.scene.nodes[sid(3)] = { ...box('Header probe', [3.5, 2.4, -0.06]), geometry: { type: 'box', width: 0.2, height: 0.2, depth: 0.08 } };
    const request = { nodeIds: [wall, sid(1), sid(2), sid(3)] };
    const report = await analyzeInterference(room, request), wider = await analyzeInterference(changeParameter(room, compiled, 'door_width', 1.2), request);
    const status = (result: typeof report, id: string) => result.pairs.find(pair => pair.aId === wall && pair.bId === id || pair.aId === id && pair.bId === wall)!.status;
    expect(status(report, sid(1))).toBe('separated'); expect(status(report, sid(2))).toBe('penetrating'); expect(status(report, sid(3))).toBe('penetrating');
    expect(status(wider, sid(2))).toBe('separated');
  });

  it('builds four thin desks and four chairs whose source expressions follow width, depth and row edits', () => {
    const empty = createEmptySpaceDocument(), compiled = compileWorkstations(empty), document = run(empty, compiled), geometry = evaluateSceneGeometry(document);
    expect(Object.values(document.scene.sketches)).toHaveLength(8);
    expect(Object.values(document.scene.nodes).every(node => node.kind === 'extrusion')).toBe(true);
    expect(compiled.nodeIds.map(id => document.scene.nodes[id]!.name)).toEqual(['1排左桌面', '1排左椅占位', '1排右桌面', '1排右椅占位', '2排左桌面', '2排左椅占位', '2排右桌面', '2排右椅占位']);
    for (let row = 0; row < 2; row++) for (let side = 0; side < 2; side++) {
      const offset = row * 4 + side * 2, desk = compiled.nodeIds[offset]!, chair = compiled.nodeIds[offset + 1]!, x = side ? 4.4 : 1.2, z = [1.3, 3.4][row]!;
      bounds(document, desk, [x, 0.72, z], [x + 1.4, 0.75, z + 0.7]);
      bounds(document, chair, [x + 0.4, 0, z + 0.8], [x + 1, 1, z + 1.4]);
      expect(geometry.volumes[desk]).toBeCloseTo(1.4 * 0.7 * 0.03, 12); expect(geometry.volumes[chair]).toBeCloseTo(0.36, 12);
    }
    const wider = changeParameter(document, compiled, 'desk_width', 1.6);
    bounds(wider, compiled.nodeIds[0]!, [1.2, 0.72, 1.3], [2.8, 0.75, 2]);
    bounds(wider, compiled.nodeIds[2]!, [4.2, 0.72, 1.3], [5.8, 0.75, 2]);
    bounds(wider, compiled.nodeIds[1]!, [1.7, 0, 2.1], [2.3, 1, 2.7]);
    bounds(wider, compiled.nodeIds[3]!, [4.7, 0, 2.1], [5.3, 1, 2.7]);
    const deeper = changeParameter(wider, compiled, 'desk_depth', 0.9), movedRow = changeParameter(deeper, compiled, 'row_2_z', 4);
    bounds(movedRow, compiled.nodeIds[5]!, [1.7, 0, 5], [2.3, 1, 5.6]);
    expect(new Set(applyOperations(document, [{ type: 'setParameter', id: compiled.parameterIds.desk_width!, parameter: { ...document.scene.parameters[compiled.parameterIds.desk_width!]!, expression: metres(1.6) } }]).changedIds)).toEqual(new Set(compiled.nodeIds));
    expect(new Set(Object.keys(movedRow.scene.nodes))).toEqual(new Set(Object.keys(document.scene.nodes)));
  });

  it('creates an ordinary parameterized clearance box and respects custom placement', () => {
    const empty = createEmptySpaceDocument(), compiled = compileClearanceZone(empty), document = run(empty, compiled), id = compiled.nodeIds[0]!;
    expect(document.scene.clearanceZones).toEqual([id]); bounds(document, id, [2.9, 0, 0], [4.1, 2.1, 6]);
    const custom = compileClearanceZone(empty, { prefix: 'exit', name: 'Exit', min: [-1, 2, 3], size: [2, 3, 4] }), placed = run(empty, custom);
    bounds(placed, custom.nodeIds[0]!, [-1, 2, 3], [1, 5, 7]); expect(placed.scene.nodes[custom.nodeIds[0]!]!.name).toBe('Exit');
    const resized = changeParameter(placed, custom, 'width', 4); bounds(resized, custom.nodeIds[0]!, [-2, 2, 3], [2, 5, 7]);
    expect(evaluateSceneGeometry(resized).volumes[custom.nodeIds[0]!]).toBeCloseTo(48, 12);
  });

  it('uses custom construction dimensions and collision-free default prefixes', () => {
    const empty = createEmptySpaceDocument(), first = compileRoom(empty, { width: 5, depth: 4, height: 3, wallThickness: 0.125, doorCenter: 2, doorWidth: 1, doorHeight: 2 }), room = run(empty, first);
    expect(evaluateSceneGeometry(room).volumes[first.nodeIds[0]!]).toBeCloseTo((5.25 * 4.25 - 20) * 3 - 1 * 0.125 * 2, 10);
    const second = run(room, compileRoom(room)); expect(Object.values(second.scene.parameters).map(p => p.name)).toContain('room2_width');
    expect(() => compileRoom(room, { prefix: 'room' })).toThrow(/already in use/);
    const desks = compileWorkstations(empty, { rowZ: [2], leftX: -2, rightX: 4, deskWidth: 2, deskDepth: 1, deskBottom: 0.8, deskThickness: 0.05, chairSize: [0.8, 1.2, 0.7], chairGap: 0.2 }), placed = run(empty, desks);
    expect(desks.nodeIds).toHaveLength(4); bounds(placed, desks.nodeIds[0]!, [-2, 0.8, 2], [0, 0.85, 3]); bounds(placed, desks.nodeIds[1]!, [-1.4, 0, 3.2], [-0.6, 1.2, 3.9]);
  });

  it('rejects invalid options and shared-budget overflow without changing its input', () => {
    const source = createEmptySpaceDocument(), before = encodeSnapshot(source);
    // This valid-sized input exceeds the existing Boolean kernel's precision
    // domain. The compiler must preserve that explicit refusal, without snapping.
    expect(() => compileRoom(source, { width: 5, depth: 4, height: 3, wallThickness: 0.2, doorCenter: 2, doorWidth: 0.8, doorHeight: 2 })).toThrow(/intersection cannot be clamped/);
    for (const options of [{ width: -1 }, { doorHeight: 2.8 }, { doorWidth: 8 }, { doorCenter: Number.NaN }, { wallThickness: 0 }, { width: 10000 }, { prefix: '' }, { prefix: 'bad-name' }, { prefix: 'a'.repeat(33) }]) expect(() => compileRoom(source, options)).toThrow(SceneError);
    for (const options of [{ rowZ: [] }, { rowZ: Array(9).fill(1) }, { rowZ: [Number.NaN] }, { rowZ: new Array<number>(2) }, { deskWidth: 3 }, { chairGap: -1 }, { deskBottom: -1 }, { chairSize: [1, 0, 1] as Vec3 }]) expect(() => compileWorkstations(source, options)).toThrow(SceneError);
    for (const options of [{ min: [0, Infinity, 0] as Vec3 }, { size: [1, -1, 1] as Vec3 }, { name: 'a'.repeat(257) }]) expect(() => compileClearanceZone(source, options)).toThrow(SceneError);
    const room = run(source, compileRoom(source)), roomBefore = encodeSnapshot(room);
    expect(() => compileWorkstations(room, { rowZ: Array.from({ length: 8 }, (_, index) => index) })).toThrow(SceneError);
    expect(encodeSnapshot(room)).toEqual(roomBefore); expect(encodeSnapshot(source)).toEqual(before);
  });
});

describe('format 10 clearance roles and camera metadata', () => {
  it('tracks role-only and net-zero edits, preserving exact identities through duplicate/delete/undo', () => {
    const source = zoneFixture(), history = new SceneHistory(source);
    const off = history.apply([{ type: 'setClearanceZone', id: sid(1), enabled: false }]); expect(off.changedIds).toEqual([sid(1)]);
    expect(history.undo()).toEqual(source); expect(history.redo()).toEqual(off.document); history.undo();
    const netZero = applyOperations(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }, { type: 'setClearanceZone', id: sid(1), enabled: true }]);
    expect(netZero.changed).toBe(false); expect(netZero.changedIds).toEqual([sid(1)]);
    const duplicated = history.apply([{ type: 'duplicate', ids: [sid(1)], worldOffset: [0, 0, 2] }]).document as SpaceDocument;
    const duplicate = duplicated.scene.clearanceZones.find(id => id !== sid(1))!; expect(duplicate).toBeTruthy(); expect(duplicated.scene.nodes[duplicate]!.transform.position).toEqual([0, 0, 2]);
    expect(history.undo()).toEqual(source); expect(history.redo()).toEqual(duplicated);
    const deleted = history.apply([{ type: 'delete', ids: [sid(1), duplicate] }]).document as SpaceDocument;
    expect(deleted.scene.clearanceZones).toEqual([]); expect(deleted.scene.retiredNodeIds).toEqual([sid(1), duplicate]);
    expect(history.undo()).toEqual(duplicated); expect(history.redo()).toEqual(deleted);
    expect(decodeSnapshot(encodeSnapshot(duplicated))).toEqual(duplicated);
  });

  it('rejects locked or invalid role edits and invalid geometry atomically', () => {
    const source = zoneFixture(); rejects(source, [{ type: 'setClearanceZone', id: sid(999), enabled: true }], 'missing_node');
    rejects(source, [{ type: 'setGeometry', id: sid(1), geometry: { type: 'sphere', radius: 1 } }], 'invalid_clearance_zone');
    expect(edit(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }, { type: 'setGeometry', id: sid(1), geometry: { type: 'sphere', radius: 1 } }]).scene.clearanceZones).toEqual([]);
    source.scene.nodes[sid(10)] = { kind: 'group', name: 'Parent', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
    source.scene.nodes[sid(1)]!.parentId = sid(10); validateDocument(source);
    rejects(source, [{ type: 'setClearanceZone', id: sid(10), enabled: true }], 'invalid_clearance_zone');
    source.scene.nodes[sid(10)]!.locked = true;
    rejects(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }], 'node_locked');
    expect(() => applyOperations(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }], { readOnly: true })).toThrow(/read-only/);
    source.scene.nodes[sid(10)]!.locked = false; source.scene.nodes[sid(1)]!.locked = true;
    rejects(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }], 'node_locked');
    for (const mutate of [(d: SpaceDocument) => d.scene.clearanceZones.push(sid(1)), (d: SpaceDocument) => d.scene.clearanceZones.push(sid(999))]) {
      const invalid = cloneDocument(source) as SpaceDocument; mutate(invalid); expect(() => validateDocument(invalid)).toThrow(); expect(() => evaluateSceneGeometry(invalid)).toThrow();
    }
  });

  it('excludes Boolean/component sources and assembly participants while allowing ordinary group ancestry', () => {
    const source = zoneFixture();
    rejects(source, [{ type: 'setComponent', id: sid(20), component: { name: 'Source', nodeIds: [sid(1)] } }], 'clearance_zone_in_use');
    const boolean: SceneOperation = { type: 'createNode', id: sid(3), node: { kind: 'boolean', operation: 'union', operands: [sid(1), sid(2)], name: 'Union', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), materialId: sid(100) } };
    rejects(source, [boolean], 'clearance_zone_in_use');
    const part = migrateToSpace(mechanismFixture());
    for (const id of [mechanismIds.baseSource, mechanismIds.lidSource]) rejects(part, [{ type: 'setClearanceZone', id, enabled: true }], 'clearance_zone_in_use');
    rejects(part, [{ type: 'setClearanceZone', id: mechanismIds.base, enabled: true }], 'invalid_clearance_zone');
    // Imported malformed trees must not bypass roles through a source ancestor/descendant.
    for (const reverse of [false, true]) {
      const malformed = zoneFixture(); malformed.scene.nodes[reverse ? sid(1) : sid(2)]!.parentId = reverse ? sid(2) : sid(1);
      malformed.scene.components[sid(20)] = { name: 'Definition', nodeIds: [sid(2)] };
      expect(() => validateDocument(malformed)).toThrow(/Clearance zones/);
    }
  });

  it('persists all orthographic orientations without changing their geometry or perspective locations', () => {
    const source = migrateToSpace(mechanismFixture({ q: radians(45) })), geometry = evaluateSceneGeometry(source);
    const current = edit(source, (['top', 'front', 'right'] as const).map(orientation => ({ type: 'saveView', id: orientation, view: ortho(orientation) })));
    expect(decodeSnapshot(encodeSnapshot(current))).toEqual(current); expect(evaluateSceneGeometry(current)).toEqual(geometry);
    closeVector(orthographicViewPosition(ortho('top')), [4, 11, 3]); closeVector(orthographicViewPosition(ortho('front')), [4, 1, 13]); closeVector(orthographicViewPosition(ortho('right')), [14, 1, 3]);
    const defaultOrtho = edit(current, [{ type: 'saveView', id: 'default', view: ortho() }]); expect(decodeSnapshot(encodeSnapshot(defaultOrtho))).toEqual(defaultOrtho);
    for (const extent of [1e-6, 1e4]) expect(() => edit(source, [{ type: 'saveView', id: 'top', view: { ...ortho(), distance: extent, verticalSpan: extent } }])).not.toThrow();
    const location = { locationType: SCENE_NODE_LOCATION, payload: { nodeId: mechanismIds.lid, localPoint: [0, 0, 0], view: source.scene.views.default } };
    expect(readSceneLocation(location)).toEqual(location.payload);
    expect(() => readSceneLocation({ ...location, payload: { ...location.payload, view: ortho() } })).toThrow();
    expect(() => validateSpaceOperations([{ type: 'saveView', id: 'top', view: ortho() }])).not.toThrow();
  });

  it('rejects unrepresentable or out-of-range orthographic cameras before geometry projection', () => {
    const source = createEmptySpaceDocument();
    const invalidViews = [
      ...[0, -1, 1e-7, 10001, Infinity, Number.NaN].flatMap(value => [{ ...ortho(), distance: value }, { ...ortho(), verticalSpan: value }]),
      { ...ortho(), target: [0, 1e15, 0] as Vec3, distance: 1e-6 },
      { ...ortho(), target: [0, 1, 0] as Vec3, position: [1, 1, 1] },
    ];
    for (const view of invalidViews) {
      rejects(source, [{ type: 'saveView', id: 'top', view }]);
      const malformed = cloneDocument(source) as SpaceDocument; malformed.scene.views.default = view;
      expect(() => validateDocument(malformed)).toThrow(); expect(() => evaluateSceneGeometry(malformed)).toThrow(); expect(() => evaluateAssembly(malformed)).toThrow();
    }
  });

  it('preserves the reviewed Canvas document/operation/location schemas byte for byte and rejects new metadata in old contracts', () => {
    const fingerprints = JSON.parse(readFileSync(new URL('./space-legacy-schemas.json', import.meta.url), 'utf8')) as Record<string, string>;
    expect(Object.keys(fingerprints)).toHaveLength(64);
    for (const [name, hash] of Object.entries(fingerprints)) expect(createHash('sha256').update(JSON.stringify(core[name as keyof typeof core])).digest('hex'), name).toBe(hash);
    for (const factory of [createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument, createEmptyConstraintDocument, createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyAssemblyDocument, createEmptyMechanismDocument]) {
      const source = factory(); rejects(source, [{ type: 'saveView', id: 'top', view: ortho() }]); rejects(source, [{ type: 'setClearanceZone', id: sid(1), enabled: false }]);
      expect(() => validateDocument({ ...source, scene: { ...source.scene, clearanceZones: [] } })).toThrow();
    }
  });

  it('migrates versions 1–9 with exact source identities, Canvas resource reference atoms and analytic motion results', async () => {
    for (const factory of [createEmptyDocument, createEmptyPrototypeDocument, createEmptySketchDocument, createEmptyRevolveDocument, createEmptyConstraintDocument, createEmptyBooleanDocument, createEmptyComponentDocument, createEmptyAssemblyDocument, createEmptyMechanismDocument]) {
      const source = factory(), before = encodeSnapshot(source), migrated = migrateToSpace(source);
      expect(migrated.version).toBe(10); expect(migrated.scene.clearanceZones).toEqual([]); expect(encodeSnapshot(source)).toEqual(before);
      for (const [key, value] of Object.entries(source.scene)) expect(migrated.scene[key as keyof SpaceDocument['scene']]).toEqual(value);
    }
    for (const original of [assemblyFixture({ q: 0.03 }), mechanismFixture({ q: radians(45) })]) {
      const migrated = migrateToSpace(original), instances = original.version === 8 ? [assemblyIds.rail, assemblyIds.sleeve] : [mechanismIds.base, mechanismIds.lid];
      expect(evaluateAssembly(migrated)).toEqual(evaluateAssembly(original)); expect(evaluateSceneGeometry(migrated)).toEqual(evaluateSceneGeometry(original));
      for (const id of instances) { closeVector(worldMatrix(migrated, id), worldMatrix(original, id), 14); expect(nodeBounds(migrated, id)).toEqual(nodeBounds(original, id)); }
      const oldReport = await analyzeInterference(original, { nodeIds: instances }), newReport = await analyzeInterference(migrated, { nodeIds: instances });
      expect(newReport.pairs).toEqual(oldReport.pairs);
    }
    const imported = await createAssetImport(triangleFixture().bytes, 'Triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    const source = applyOperations(mechanismFixture(), [imported.operation]).document, before = encodeSnapshot(source), migrated = migrateToSpace(source);
    expect(encodeSnapshot(source)).toEqual(before); expect(migrated.scene.assets).toEqual(source.scene.assets);
    expect(Object.values(decodeSnapshot(encodeSnapshot(migrated)).scene.assets).every(asset => isResourceFixture(asset.blob))).toBe(true);
    expect(() => migrateToSpace(migrated)).toThrow(/already/); expect(() => core.migrateToMechanism(migrated)).toThrow(/already/);
  });
});
