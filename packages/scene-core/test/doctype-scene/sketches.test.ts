import { createHash } from 'node:crypto';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { applyOperations, cloneDocument, compileArray, createAssetImport, createEmptyDocument, createEmptyPrototypeDocument, decodeSnapshot, encodeSnapshot, evaluateSceneGeometry, evaluateSketch, migrateToSketch, nodeBounds, parameterDependents, prototypeSnapshotSchema, resolveNodeGeometry, SCENE_SKETCH_LIMITS, sceneSnapshotSchema, SceneError, SceneHistory, validateDocument, validatePrototypeOperations, validateSketchOperations, verifyDocumentAssets, type ExtrusionNode, type MeshGeometry, type SceneOperation, type SketchDocument, type SketchPrimitive } from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';
import { extrusion, length, line, point, rectangle, semicircle, sid, sketchFixture } from './sketch-fixtures.js';

function errorCode(action: () => unknown, code: string): void {
  let error: unknown; try { action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe(code);
}
function mesh(document = sketchFixture()): MeshGeometry {
  const geometry = evaluateSceneGeometry(document).geometries[sid(200)]; expect(geometry?.type).toBe('mesh'); return geometry as MeshGeometry;
}
function unchanged(document: SketchDocument, operations: SceneOperation[], code: string): void {
  const before = encodeSnapshot(document); errorCode(() => applyOperations(document, operations), code); expect(encodeSnapshot(document)).toEqual(before);
}
function oracle(geometry: MeshGeometry): { volume: number; edges: Map<string, { count: number; sum: number }> } {
  let volume = 0; const edges = new Map<string, { count: number; sum: number }>();
  const v = (index: number): number[] => geometry.positions.slice(index * 3, index * 3 + 3);
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const [ia, ib, ic] = geometry.indices.slice(i, i + 3) as [number, number, number], a = v(ia), b = v(ib), c = v(ic);
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    for (const [from, to] of [[ia, ib], [ib, ic], [ic, ia]] as [number, number][]) {
      const key = [Math.min(from, to), Math.max(from, to)].join(':'), edge = edges.get(key) ?? { count: 0, sum: 0 };
      edge.count++; edge.sum += from < to ? 1 : -1; edges.set(key, edge);
    }
  }
  return { volume, edges };
}

describe('Source-only sketch and extrusion geometry', () => {
  it('extrudes the 80×40 mm plate with a 10 mm hole, bounding tessellation and Float32 error', () => {
    const document = sketchFixture(), geometry = mesh(document), expected = 5 * (3200 - 25 * Math.PI);
    expect(geometry.analyticVolume * 1e9).toBeCloseTo(expected, 8);
    expect(geometry.area * 1e6).toBeCloseTo(3200 - 128 * 25 * Math.sin(2 * Math.PI / 256), 8);
    expect(Math.abs(geometry.volume * 1e9 - expected)).toBeLessThanOrEqual(geometry.volumeErrorBound * 1e9);
    expect(geometry.volumeErrorBound * 1e9).toBeLessThan(0.041);
    expect(geometry.maxChordError * 1e6).toBeCloseTo(5e3 * (1 - Math.cos(Math.PI / 256)), 8);
    const independent = oracle(geometry); expect(independent.volume).toBeCloseTo(geometry.volume, 15);
    expect([...independent.edges.values()].every(edge => edge.count === 2 && edge.sum === 0)).toBe(true);
    expect(evaluateSceneGeometry(document)).toBe(evaluateSceneGeometry(document));
    const mutated = cloneDocument(document) as SketchDocument;
    const beforeEval = evaluateSceneGeometry(mutated);
    expect(evaluateSceneGeometry(mutated)).toBe(beforeEval);
    const ext = mutated.scene.nodes[sid(200)]!;
    if (ext.kind !== 'extrusion') throw new Error('expected extrusion');
    ext.height = length(8);
    expect(evaluateSceneGeometry(mutated)).not.toBe(beforeEval);
    expect(geometry.bounds).toEqual({ min: [0, 0, 0], max: [0.08, 0.04, 0.005] });
    expect(resolveNodeGeometry(document, sid(200))).toEqual(geometry);
    expect(nodeBounds(document, sid(200))!.max[2]).toBeCloseTo(0.005, 8);
  });
  it('updates height 5→8 mm atomically and round-trips editable AST sources and stable IDs', () => {
    const document = sketchFixture(), history = new SceneHistory(document);
    const changed = history.apply([{ type: 'setExtrusion', id: sid(200), sketchId: sid(100), height: length(8) }]);
    const after = changed.document as SketchDocument;
    expect(changed.changedIds).toEqual([sid(200)]); expect(after.scene.sketches).toEqual(document.scene.sketches);
    expect(mesh(after).analyticVolume * 1e9).toBeCloseTo(8 * (3200 - 25 * Math.PI), 8);
    const saved = decodeSnapshot(encodeSnapshot(after)); expect(saved).toEqual(after);
    expect(JSON.stringify(saved)).not.toContain('"positions"'); expect(JSON.stringify(saved)).not.toContain('"indices"');
    expect(history.undo()).toEqual(document); expect(history.redo()).toEqual(after);
  });
  it('supports signed arcs, two semicircles, clockwise input and arbitrary orthonormal datum', () => {
    const document = sketchFixture(semicircle()), geometry = mesh(document);
    expect(geometry.analyticArea * 1e6).toBeCloseTo(200 * Math.PI, 8);
    const sketch = document.scene.sketches[sid(100)]!;
    sketch.primitives[sid(2)] = { type: 'arc', center: point(0, 0), radius: length(20), startAngle: Math.PI, sweepAngle: Math.PI };
    expect(mesh(document).analyticArea * 1e6).toBeCloseTo(400 * Math.PI, 8);
    sketch.primitives = { [sid(1)]: { type: 'arc', center: point(0, 0), radius: length(20), startAngle: 0, sweepAngle: -Math.PI }, [sid(2)]: line(-20, 0, 20, 0) };
    sketch.plane = { origin: [0.1, 0.2, 0.3], xAxis: [1, 0, 0], yAxis: [0, 0, 1] };
    const rotated = mesh(document); expect(rotated.volume).toBeCloseTo(geometry.volume, 14);
    expect(rotated.bounds.min[1]).toBeCloseTo(0.195, 12); expect(rotated.bounds.max[1]).toBeCloseTo(0.2, 12);
  });
  it('preserves both old registered schemas and keeps v1/v2 behavior isolated', () => {
    // Computed independently from merged main f1d729ae9db0f72dcdf4ce46e8ba9e70d19a2947.
    expect(createHash('sha256').update(JSON.stringify(sceneSnapshotSchema)).digest('hex')).toBe('5bc070cdcc28013fe11822c50a04e1912408853b352c2f36adfdd2a885ba4a4e');
    expect(createHash('sha256').update(JSON.stringify(prototypeSnapshotSchema)).digest('hex')).toBe('a9f48f2e7912bce079dcd0986ca52ced6d41ecc6d718980da50c238f47d46269');
    const old = createEmptyPrototypeDocument(); expect(evaluateSceneGeometry(old)).toEqual({ parameters: {}, geometries: {}, volumes: {} });
    const original = encodeSnapshot(old), migrated = migrateToSketch(old); expect(migrated.version).toBe(3); expect(encodeSnapshot(old)).toEqual(original);
    expect(migrateToSketch(createEmptyDocument()).scene.sketches).toEqual({});
    expect(() => validatePrototypeOperations([{ type: 'setSketch', id: sid(100), sketch: rectangle() }])).toThrow();
    expect(() => validateSketchOperations([{ type: 'setSketch', id: sid(100), sketch: rectangle() }])).not.toThrow();
    expect(() => validateDocument({ ...sketchFixture(), algorithmVersion: 2 })).toThrow();
    expect(() => validateDocument({ ...old, version: 3 })).toThrow();
  });
  it('migrates existing GLB Canvas resource reference atoms and identities without mutating the original snapshot', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    for (const empty of [createEmptyDocument(), createEmptyPrototypeDocument()]) {
      const source = applyOperations(empty, [imported.operation]).document, before = encodeSnapshot(source), copy = migrateToSketch(source);
      expect(copy.scene.nodes).toEqual(source.scene.nodes); expect(copy.scene.assets).toEqual(source.scene.assets);
      expect(isResourceFixture(copy.scene.assets[imported.assetId]!.blob)).toBe(true); expect(decodeSnapshot(encodeSnapshot(copy))).toEqual(copy);
      await verifyDocumentAssets(copy, async () => bytes);
      copy.scene.nodes[imported.instanceId]!.name = 'Copy'; expect(encodeSnapshot(source)).toEqual(before);
    }
  });
});

describe('Continuous contour rejection and precision', () => {
  it.each([
    ['open line', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(1)] = line(0, 0, 79, 0); }],
    ['subnanometre line gap', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(1)] = line(0, 0, 80 - 1e-8, 0); }],
    ['crossed edges', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(1)] = line(0, 0, 80, 40); s.primitives[sid(2)] = line(80, 40, 80, 0); s.primitives[sid(3)] = line(80, 0, 0, 40); }],
    ['duplicate edge', (s: ReturnType<typeof rectangle>) => { s.outer.push(sid(1)); }],
    ['zero line', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(1)] = line(0, 0, 0, 0); }],
    ['outside hole', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(5)] = { type: 'circle', center: point(100, 20), radius: length(5) }; }],
    ['tangent hole', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(5)] = { type: 'circle', center: point(5, 20), radius: length(5) }; }],
    ['intersecting hole', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(5)] = { type: 'circle', center: point(3, 20), radius: length(5) }; }],
    ['nested hole', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(6)] = { type: 'circle', center: point(40, 20), radius: length(2) }; s.holes.push([sid(6)]); }],
    ['touching holes', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(6)] = { type: 'circle', center: point(50, 20), radius: length(5) }; s.holes.push([sid(6)]); }],
    ['unused primitive', (s: ReturnType<typeof rectangle>) => { s.primitives[sid(6)] = line(1, 1, 2, 2); }],
  ])('rejects %s without modifying the document', (_, change) => {
    const document = sketchFixture(), sketch = rectangle(); change(sketch); const before = encodeSnapshot(document);
    expect(() => applyOperations(document, [{ type: 'setSketch', id: sid(100), sketch }])).toThrow(SceneError); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects co-circular overlapping arcs and a circle mixed into an ordered edge loop', () => {
    const sketch = semicircle(); sketch.primitives[sid(2)] = { type: 'arc', center: point(0, 0), radius: length(20), startAngle: Math.PI, sweepAngle: -Math.PI };
    errorCode(() => evaluateSketch(sketch), 'invalid_contour');
    sketch.primitives[sid(2)] = { type: 'circle', center: point(0, 0), radius: length(20) }; errorCode(() => evaluateSketch(sketch), 'invalid_contour');
  });
  it('rejects analytic tangency between sample angles and chordal topology changes', () => {
    const theta = Math.PI / 256, center = [20 * Math.cos(theta), 20 * Math.sin(theta)] as [number, number];
    const sketch = rectangle(false); sketch.primitives = { [sid(1)]: { type: 'circle', center: point(0, 0), radius: length(20) }, [sid(2)]: { type: 'circle', center: point(center[0] - 1 * Math.cos(theta), center[1] - 1 * Math.sin(theta)), radius: length(1) } }; sketch.outer = [sid(1)]; sketch.holes = [[sid(2)]];
    errorCode(() => evaluateSketch(sketch), 'invalid_contour');
    sketch.primitives[sid(2)] = { type: 'circle', center: point(19.9998 * Math.cos(theta), 19.9998 * Math.sin(theta)), radius: length(0.0001) };
    // Radius must also respect the public minimum (10 µm), so use a larger
    // outer radius whose chordal error contains a supported small hole.
    sketch.primitives[sid(1)] = { type: 'circle', center: point(0, 0), radius: length(2000) };
    sketch.primitives[sid(2)] = { type: 'circle', center: point(1999.98 * Math.cos(theta), 1999.98 * Math.sin(theta)), radius: length(0.01) };
    errorCode(() => evaluateSketch(sketch), 'invalid_contour');
  });
  it.each([0, 2e-10])('rejects a rotated notch touching or penetrating a circular hole by %s metres', depth => {
    const slope = 2e-5, alpha = Math.PI / 256, coordinates = [[0, 1 - depth], [2, 1 - depth + 2 * slope], [2, -2], [-2, -2], [-2, 1 - depth + 2 * slope]].map(([x, y]) => [x! * Math.cos(alpha) - y! * Math.sin(alpha), x! * Math.sin(alpha) + y! * Math.cos(alpha)] as [number, number]);
    const sketch = rectangle(false); sketch.primitives = {}; sketch.outer = [];
    for (let i = 0; i < coordinates.length; i++) {
      const start = coordinates[i]!, end = coordinates[(i + 1) % coordinates.length]!, id = sid(i + 1); sketch.outer.push(id);
      sketch.primitives[id] = { type: 'line', start: [length(start[0], 'm'), length(start[1], 'm')], end: [length(end[0], 'm'), length(end[1], 'm')] };
    }
    sketch.primitives[sid(10)] = { type: 'circle', center: point(0, 0), radius: length(1, 'm') }; sketch.holes = [[sid(10)]];
    errorCode(() => evaluateSketch(sketch), 'invalid_contour'); errorCode(() => validateDocument(sketchFixture(sketch)), 'invalid_contour');
  });
  it('rejects invalid datum, dimensions, and Float32 collapse at a large datum origin', () => {
    const document = sketchFixture(); document.scene.sketches[sid(100)]!.plane.xAxis = [2, 0, 0]; errorCode(() => validateDocument(document), 'invalid_datum');
    const tiny = rectangle(false); tiny.primitives = { [sid(1)]: line(0, 0, 0.01, 0), [sid(2)]: line(0.01, 0, 0.01, 0.01), [sid(3)]: line(0.01, 0.01, 0, 0.01), [sid(4)]: line(0, 0.01, 0, 0) }; tiny.plane.origin = [10000, 0, 0];
    errorCode(() => mesh(sketchFixture(tiny)), 'geometry_precision');
    const height = sketchFixture(); (height.scene.nodes[sid(200)] as ExtrusionNode).height = length(0); errorCode(() => validateDocument(height), 'invalid_dimension');
  });
  it('rejects a surviving but unresolvable narrow gap before Float32 can change its topology', () => {
    const sketch = rectangle(); sketch.plane.origin = [1000, 0, 0];
    sketch.primitives[sid(5)] = { type: 'circle', center: point(5.001, 20), radius: length(5) };
    // The 1 µm analytic gap is valid; at a 1 km datum Float32 steps are ~61 µm.
    expect(() => evaluateSketch(sketch)).not.toThrow(); errorCode(() => mesh(sketchFixture(sketch)), 'geometry_precision');
  });
});

describe('Atomic source edits, dependency closure and bounded work', () => {
  it('protects all direct and parameter consumers, including hidden nodes and locked ancestors', () => {
    const document = sketchFixture(), radiusId = sid(300), derivedId = sid(301), sketch = document.scene.sketches[sid(100)]!;
    document.scene.parameters[radiusId] = { name: 'radius', expression: length(5) };
    document.scene.parameters[derivedId] = { name: 'derived', expression: [{ type: 'parameter', id: radiusId }] };
    (sketch.primitives[sid(5)] as Extract<SketchPrimitive, { type: 'circle' }>).radius = [{ type: 'parameter', id: derivedId }];
    document.scene.nodes[sid(201)] = { ...extrusion(), visible: false };
    expect(parameterDependents(document, [radiusId])).toEqual([sid(200), sid(201)]);
    const changed = applyOperations(document, [{ type: 'setParameter', id: radiusId, parameter: { name: 'radius', expression: length(6) } }]); expect(changed.changedIds.sort()).toEqual([sid(200), sid(201)]);
    document.scene.nodes[sid(201)]!.locked = true;
    unchanged(document, [{ type: 'setParameter', id: radiusId, parameter: { name: 'radius', expression: length(6) } }], 'node_locked');
    unchanged(document, [{ type: 'setSketch', id: sid(100), sketch: rectangle() }], 'node_locked');
    unchanged(document, [{ type: 'deleteSketch', id: sid(100) }], 'node_locked');
    document.scene.nodes[sid(201)]!.locked = false;
    document.scene.nodes[sid(250)] = { kind: 'group', name: 'Locked ancestor', parentId: null, order: 0, transform: extrusion().transform, visible: true, locked: true };
    document.scene.nodes[sid(201)]!.parentId = sid(250);
    unchanged(document, [{ type: 'setSketch', id: sid(100), sketch: rectangle() }], 'node_locked');
  });
  it('retains primitive tombstones on replacement, protects source deletion and preserves shared materials', () => {
    const document = sketchFixture(); const withoutHole = rectangle(false);
    const changed = applyOperations(document, [{ type: 'setSketch', id: sid(100), sketch: withoutHole }]); const after = changed.document as SketchDocument;
    expect(changed.changedIds).toEqual([sid(200)]); expect(after.scene.sketches[sid(100)]!.retiredPrimitiveIds).toEqual([sid(5)]);
    unchanged(after, [{ type: 'setSketch', id: sid(100), sketch: rectangle() }], 'identity_reused');
    unchanged(after, [{ type: 'deleteSketch', id: sid(100) }], 'sketch_in_use');
    const removed = applyOperations(after, [{ type: 'delete', ids: [sid(200)] }, { type: 'deleteSketch', id: sid(100) }]).document as SketchDocument;
    expect(removed.scene.retiredSketchIds).toEqual([sid(100)]); unchanged(removed, [{ type: 'setSketch', id: sid(100), sketch: rectangle() }], 'identity_reused');
    const material = applyOperations(document, [{ type: 'setMaterial', ids: [sid(200)], patch: { baseColor: '#ffffff' } }]); expect(material.changedIds).toEqual([sid(200)]);
  });
  it('validates unused/hidden sources and rejects source, consumer and operation expansion budgets', () => {
    const document = sketchFixture(); document.scene.nodes[sid(200)]!.visible = false;
    const invalid = rectangle(); invalid.primitives[sid(1)] = line(0, 0, 79, 0); document.scene.sketches[sid(101)] = invalid;
    errorCode(() => validateDocument(document), 'invalid_contour'); delete document.scene.sketches[sid(101)];
    for (let i = 1; i < SCENE_SKETCH_LIMITS.extrusions; i++) document.scene.nodes[sid(200 + i)] = extrusion();
    errorCode(() => validateDocument(document), 'budget_exceeded'); // 64 copies exceed the all-mesh triangle cap.
    const smaller = sketchFixture(rectangle(false));
    for (let i = 1; i < SCENE_SKETCH_LIMITS.extrusions; i++) smaller.scene.nodes[sid(200 + i)] = extrusion();
    const random = vi.spyOn(crypto, 'randomUUID');
    errorCode(() => applyOperations(smaller, [{ type: 'duplicate', ids: [sid(200)] }]), 'budget_exceeded'); expect(random).not.toHaveBeenCalled(); random.mockRestore();
    errorCode(() => compileArray(sketchFixture(), [sid(200)], { axes: [0, 1], counts: [64, 1], spacing: [1, 1] }), 'budget_exceeded');
  });
  it('rejects malformed or unknown source data and never accepts generated vertices as source', () => {
    const document = sketchFixture(); Object.assign(document.scene.sketches[sid(100)]!, { positions: [0, 0, 0] }); expect(() => validateDocument(document)).toThrow();
    const missing = sketchFixture(); (missing.scene.nodes[sid(200)] as ExtrusionNode).sketchId = sid(999); errorCode(() => validateDocument(missing), 'missing_sketch');
    const snapshot = cloneDocument(sketchFixture()) as SketchDocument; snapshot.scene.retiredSketchIds = [sid(100)]; errorCode(() => validateDocument(snapshot), 'retired_identity');
  });
  it('duplicates consumers with one shared source and reports both when that source changes', () => {
    const source = sketchFixture(), copied = applyOperations(source, [{ type: 'duplicate', ids: [sid(200)] }]).document as SketchDocument;
    const ids = Object.keys(copied.scene.nodes); expect(ids).toHaveLength(2); expect(Object.keys(copied.scene.sketches)).toEqual([sid(100)]);
    expect(ids.every(id => (copied.scene.nodes[id] as ExtrusionNode).sketchId === sid(100))).toBe(true);
    const changed = applyOperations(copied, [{ type: 'setSketch', id: sid(100), sketch: rectangle(false) }]); expect(changed.changedIds.sort()).toEqual(ids.sort());
  });
  it('counts hidden and unreferenced source expressions in the shared 2048-term cap', () => {
    const document = sketchFixture(); delete document.scene.nodes[sid(200)];
    const expression = length(0); let root = 0;
    for (let i = 0; i < 31; i++) { const right = expression.push(...length(0)) - 1; root = expression.push({ type: 'add', left: root, right }) - 1; }
    for (let i = 0; i < 33; i++) document.scene.parameters[sid(400 + i)] = { name: `unused${i}`, expression };
    errorCode(() => validateDocument(document), 'budget_exceeded');
    const coordinate = rectangle(); (coordinate.primitives[sid(1)] as Extract<SketchPrimitive, { type: 'line' }>).start[0] = [{ type: 'literal', value: 0, unit: 'scalar' }];
    errorCode(() => evaluateSketch(coordinate), 'unit_mismatch');
  });
});
