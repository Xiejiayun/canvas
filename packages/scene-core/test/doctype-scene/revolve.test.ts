import { createHash } from 'node:crypto';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { applyOperations, cloneDocument, compileArray, createAssetImport, createEmptyDocument, createEmptyPrototypeDocument, decodeSnapshot, encodeSnapshot, evaluateSceneGeometry, migrateToRevolve, migrateToSketch, nodeBounds, parameterDependents, prototypeSnapshotSchema, resolveNodeGeometry, revolveSnapshotSchema, SCENE_REVOLVE_LIMITS, sceneSnapshotSchema, SceneError, SceneHistory, sketchDependents, sketchSnapshotSchema, validateDocument, validateRevolveOperations, validateSketchOperations, verifyDocumentAssets, type MeshGeometry, type RevolveDocument, type RevolveNode, type SceneOperation, type SketchPrimitive } from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';
import { extrusion, length, line, point, sid, sketchFixture } from './sketch-fixtures.js';
import { revolve, revolveFixture, ringProfile, torusProfile } from './revolve-fixtures.js';

function errorCode(action: () => unknown, code: string): void {
  let error: unknown; try { action(); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe(code);
}
function mesh(document = revolveFixture()): MeshGeometry {
  const result = evaluateSceneGeometry(document).geometries[sid(200)]; expect(result?.type).toBe('mesh'); return result as MeshGeometry;
}
function input(document: RevolveDocument): RevolveNode { return document.scene.nodes[sid(200)] as RevolveNode; }
function update(node: RevolveNode, change: Partial<RevolveNode>): SceneOperation {
  const { sketchId, axis, angle, segments } = { ...node, ...change }; return { type: 'setRevolve', id: sid(200), sketchId, axis, angle, segments };
}
function unchanged(document: RevolveDocument, operation: SceneOperation, code: string): void {
  const before = encodeSnapshot(document); errorCode(() => applyOperations(document, [operation]), code); expect(encodeSnapshot(document)).toEqual(before);
}
function closedMesh(geometry: MeshGeometry): void {
  const edges = new Map<string, number[]>(), vertexFaces = new Map<number, number[]>(); let volume = 0;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const ids = geometry.indices.slice(i, i + 3), [a, b, c] = ids.map(index => geometry.positions.slice(index * 3, index * 3 + 3)) as [number[], number[], number[]];
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    for (let j = 0; j < 3; j++) {
      const from = ids[j]!, to = ids[(j + 1) % 3]!, key = [Math.min(from, to), Math.max(from, to)].join(':');
      edges.set(key, [...edges.get(key) ?? [], from < to ? 1 : -1]); vertexFaces.set(from, [...vertexFaces.get(from) ?? [], i / 3]);
    }
  }
  expect(volume).toBeGreaterThan(0); expect(volume).toBeCloseTo(geometry.volume, 14);
  expect([...edges.values()].every(value => value.length === 2 && value[0]! + value[1]! === 0)).toBe(true);
  // Every vertex link must be one cycle, ruling out a manifold edge count with a pinched vertex.
  for (const [vertex, faces] of vertexFaces) {
    const neighbors = new Map<number, number[]>();
    for (const face of faces) {
      const [a, b] = geometry.indices.slice(face * 3, face * 3 + 3).filter(id => id !== vertex) as [number, number];
      neighbors.set(a, [...neighbors.get(a) ?? [], b]); neighbors.set(b, [...neighbors.get(b) ?? [], a]);
    }
    expect([...neighbors.values()].every(values => values.length === 2)).toBe(true);
    const seen = new Set<number>(), queue = [[...neighbors.keys()][0]!];
    while (queue.length) { const next = queue.pop()!; if (seen.has(next)) continue; seen.add(next); queue.push(...neighbors.get(next)!); }
    expect(seen.size).toBe(neighbors.size);
  }
}

describe('Editable revolve geometry', () => {
  it('creates the r5–15 mm, h10 mm full ring with exact analytic and independent mesh volume', () => {
    const document = revolveFixture(), geometry = mesh(document), expected = 2000 * Math.PI;
    expect(geometry.analyticVolume * 1e9).toBeCloseTo(expected, 8);
    expect(geometry.volume * 1e9).toBeCloseTo(1000 * 64 * Math.sin(2 * Math.PI / 64), 8);
    expect(Math.abs(geometry.volume - geometry.analyticVolume)).toBeLessThanOrEqual(geometry.volumeErrorBound);
    expect(geometry.volumeErrorBound * 1e9).toBeLessThan(10.2);
    expect(geometry.positions.length / 3).toBe(4 * 64); expect(geometry.indices.length / 3).toBe(8 * 64);
    expect(geometry.area * 1e6).toBeCloseTo(100, 8); expect(geometry.analyticArea).toBe(geometry.area);
    expect(geometry.bounds.min).toEqual([-0.015, 0, -0.015]); expect(geometry.bounds.max).toEqual([0.015, 0.01, 0.015]);
    expect(resolveNodeGeometry(document, sid(200))).toEqual(geometry); expect(nodeBounds(document, sid(200))!.max[0]).toBeCloseTo(0.015, 8);
    closedMesh(geometry); expect(evaluateSceneGeometry(document)).toEqual(evaluateSceneGeometry(document));
  });
  it.each([Math.PI / 2, -Math.PI / 2, Math.PI, -2 * Math.PI])('caps a signed sweep %s with right-hand direction and positive winding', angle => {
    const document = revolveFixture(); input(document).angle = angle;
    const geometry = mesh(document); expect(geometry.analyticVolume * 1e9).toBeCloseTo(1000 * Math.abs(angle), 8); closedMesh(geometry);
    const full = Math.abs(angle) === 2 * Math.PI;
    expect(geometry.positions.length / 3).toBe(4 * (64 + Number(!full)));
    expect(geometry.indices.length / 3).toBe(512 + (full ? 0 : 4));
    if (angle === Math.PI / 2) { expect(geometry.bounds.max[2]).toBe(0); expect(geometry.bounds.min[2]).toBe(-0.015); }
    if (angle === -Math.PI / 2) { expect(geometry.bounds.min[2]).toBe(0); expect(geometry.bounds.max[2]).toBe(0.015); }
  });
  it('keeps negative-side sources in their original half-plane and reverses axis with sweep consistently', () => {
    const positive = revolveFixture(), negative = revolveFixture(ringProfile(-15, -5)); input(positive).angle = input(negative).angle = Math.PI / 2;
    const a = mesh(positive), b = mesh(negative); expect(b.volume).toBeCloseTo(a.volume, 15); expect(b.bounds.max[0]).toBeLessThan(1e-15); expect(b.bounds.min[2]).toBe(0); closedMesh(b);
    input(positive).axis.direction = [0, -1]; input(positive).angle *= -1;
    const reversed = mesh(positive); expect(reversed.positions).toEqual(a.positions); expect(reversed.indices).toEqual(a.indices);
    input(positive).axis.origin = [0, 0.123]; expect(mesh(positive).volume).toBeCloseTo(a.volume, 15);
  });
  it('computes a circular and a one-sided semicircular profile first moment instead of a box-average radius', () => {
    const document = revolveFixture(torusProfile()), geometry = mesh(document);
    expect(geometry.analyticVolume * 1e9).toBeCloseTo(2 * Math.PI ** 2 * 20 * 25, 7);
    expect(Math.abs(geometry.analyticVolume - geometry.volume)).toBeLessThanOrEqual(geometry.volumeErrorBound); closedMesh(geometry);
    const sketch = torusProfile(); sketch.primitives = { [sid(1)]: { type: 'arc', center: point(20, 0), radius: length(5), startAngle: -Math.PI / 2, sweepAngle: Math.PI }, [sid(2)]: line(20, 5, 20, -5) }; sketch.outer = [sid(1), sid(2)];
    const half = mesh(revolveFixture(sketch)); expect(half.analyticVolume * 1e9).toBeCloseTo(Math.PI ** 2 * 25 * 20 + 4 * Math.PI * 125 / 3, 7); closedMesh(half);
    expect(Math.abs(half.volume - half.analyticVolume)).toBeLessThanOrEqual(half.volumeErrorBound);
  });
  it('subtracts an off-center curved hole and keeps partial caps open only at the hole', () => {
    const sketch = ringProfile(5, 25, 20); sketch.primitives[sid(5)] = { type: 'circle', center: point(18, 10), radius: length(3) }; sketch.holes = [[sid(5)]];
    const document = revolveFixture(sketch); input(document).angle = -Math.PI;
    const geometry = mesh(document); expect(geometry.analyticVolume * 1e9).toBeCloseTo(Math.PI * (6000 - 162 * Math.PI), 7);
    expect(Math.abs(geometry.volume - geometry.analyticVolume)).toBeLessThanOrEqual(geometry.volumeErrorBound); closedMesh(geometry);
  });
  it('supports a non-world axis and datum without changing the physical volume', () => {
    const document = revolveFixture(), sketch = document.scene.sketches[sid(100)]!;
    for (const primitive of Object.values(sketch.primitives)) if (primitive.type === 'line') for (const key of ['start', 'end'] as const) {
      const [x, y] = primitive[key].map(expression => expression[0]!.type === 'literal' ? expression[0]!.value : NaN); primitive[key] = point(-y! + 100, x! + 200);
    }
    input(document).axis = { origin: [0.1, 0.2], direction: [-1, 0] };
    sketch.plane = { origin: [0.01, 0.02, 0.03], xAxis: [1, 0, 0], yAxis: [0, 0, 1] };
    const geometry = mesh(document); expect(geometry.analyticVolume * 1e9).toBeCloseTo(2000 * Math.PI, 7);
    expect(geometry.bounds.min[0]).toBeCloseTo(0.1, 12); expect(geometry.bounds.max[0]).toBeCloseTo(0.11, 12); expect(geometry.bounds.min[1]).toBeCloseTo(0.005, 12); expect(geometry.bounds.max[2]).toBeCloseTo(0.245, 12);
  });
  it('atomically changes source, angle, axis and precision with undo and source-only serialization', () => {
    const document = revolveFixture(), history = new SceneHistory(document);
    const result = history.apply([update(input(document), { angle: Math.PI, segments: 128, axis: { origin: [-0.001, 0], direction: [0, 1] } })]);
    expect(result.changedIds).toEqual([sid(200)]); expect(result.document.scene.nodes[sid(200)]!.kind).toBe('revolve');
    const after = result.document as RevolveDocument; expect(mesh(after).analyticVolume * 1e9).toBeCloseTo(1100 * Math.PI, 8);
    expect(decodeSnapshot(encodeSnapshot(after))).toEqual(after); expect(JSON.stringify(after)).not.toContain('"positions"'); expect(JSON.stringify(after)).not.toContain('"indices"');
    expect(history.undo()).toEqual(document); expect(history.redo()).toEqual(after);
    const finer = revolveFixture(); input(finer).segments = 128; expect(mesh(finer).volumeErrorBound).toBeLessThan(mesh(document).volumeErrorBound);
  });
});

describe('Revolve rejection, budgets and source compatibility', () => {
  it.each([0, -0, 2 * Math.PI + 1e-10, Infinity, NaN])('atomically rejects invalid angle %s', angle => {
    const document = revolveFixture(), before = encodeSnapshot(document); expect(() => applyOperations(document, [update(input(document), { angle })])).toThrow(); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([0, 2, 3.5, 257])('rejects invalid angular subdivisions %s', segments => {
    const document = revolveFixture(); expect(() => applyOperations(document, [update(input(document), { segments })])).toThrow();
  });
  it.each([ringProfile(0, 15), ringProfile(-1, 15), torusProfile(5, 5), torusProfile(5, 4.999)])('rejects exact continuous axis contact or crossing without moving the profile', sketch => {
    const document = revolveFixture(sketch.outer.length === 1 ? torusProfile() : ringProfile()), before = encodeSnapshot(document); errorCode(() => applyOperations(document, [{ type: 'setSketch', id: sid(100), sketch }]), 'axis_intersection'); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('detects an arc interior axis crossing between chord samples', () => {
    const sketch = torusProfile(), angle = Math.PI + Math.PI / 256, radius = 5, center = 5 - 1e-5;
    const a = [center + radius * Math.cos(angle - 0.1), radius * Math.sin(angle - 0.1)] as [number, number], b = [center + radius * Math.cos(angle + 0.1), radius * Math.sin(angle + 0.1)] as [number, number];
    sketch.primitives = { [sid(1)]: { type: 'arc', center: point(center, 0), radius: length(radius), startAngle: angle - 0.1, sweepAngle: 0.2 }, [sid(2)]: line(...b, ...a) }; sketch.outer = [sid(1), sid(2)];
    errorCode(() => validateDocument(revolveFixture(sketch)), 'axis_intersection');
  });
  it('rejects non-unit/unbounded axes and unrepresentable angular/end gaps rather than closing them', () => {
    const document = revolveFixture(); unchanged(document, update(input(document), { axis: { origin: [0, 0], direction: [0, 2] } }), 'invalid_axis');
    unchanged(document, update(input(document), { axis: { origin: [10001, 0], direction: [0, 1] } }), 'invalid_axis');
    for (const angle of [1e-10, 2 * Math.PI - 1e-10]) unchanged(document, update(input(document), { angle }), 'geometry_precision');
    const offset = revolveFixture(); offset.scene.sketches[sid(100)]!.plane.origin = [1000, 1000, 1000]; errorCode(() => validateDocument(offset), 'geometry_precision');
  });
  it('counts hidden consumers, curved source ring expansion, and mixed meshes before allocating geometry', () => {
    const document = revolveFixture(); input(document).segments = 128;
    for (let i = 1; i < 64; i++) document.scene.nodes[sid(200 + i)] = { ...revolve(), segments: 128, visible: false };
    expect(() => validateDocument(document)).not.toThrow();
    document.scene.nodes[sid(500)] = { ...extrusion(), visible: false }; errorCode(() => validateDocument(document), 'budget_exceeded'); delete document.scene.nodes[sid(500)];
    const random = vi.spyOn(crypto, 'randomUUID'); unchanged(document, { type: 'duplicate', ids: [sid(200)] }, 'budget_exceeded'); expect(random).not.toHaveBeenCalled(); random.mockRestore();
    const dense = revolveFixture(torusProfile()); input(dense).segments = 256; errorCode(() => validateDocument(dense), 'budget_exceeded');
    errorCode(() => compileArray(revolveFixture(), [sid(200)], { axes: [0, 1], counts: [SCENE_REVOLVE_LIMITS.revolves + 1, 1], spacing: [1, 1] }), 'budget_exceeded');
  });
  it('includes revolve and extrusion consumers in named-parameter scope and inherited locks', () => {
    const document = revolveFixture(), sketch = document.scene.sketches[sid(100)]!, parameterId = sid(600);
    document.scene.parameters[parameterId] = { name: 'outer', expression: length(15) };
    for (const id of [sid(1), sid(2), sid(3)]) { const primitive = sketch.primitives[id] as Extract<SketchPrimitive, { type: 'line' }>; if (id !== sid(3)) primitive.end[0] = [{ type: 'parameter', id: parameterId }]; if (id !== sid(1)) primitive.start[0] = [{ type: 'parameter', id: parameterId }]; }
    document.scene.nodes[sid(201)] = extrusion();
    expect(parameterDependents(document, [parameterId])).toEqual([sid(200), sid(201)]); expect(sketchDependents(document, [sid(100)])).toEqual([sid(200), sid(201)]);
    const changed = applyOperations(document, [{ type: 'setParameter', id: parameterId, parameter: { name: 'outer', expression: length(16) } }]); expect(changed.changedIds.sort()).toEqual([sid(200), sid(201)]);
    document.scene.nodes[sid(250)] = { kind: 'group', name: 'Locked', parentId: null, order: 0, visible: true, locked: true, transform: revolve().transform }; input(document).parentId = sid(250);
    unchanged(document, { type: 'setParameter', id: parameterId, parameter: { name: 'outer', expression: length(16) } }, 'node_locked');
    unchanged(document, { type: 'setSketch', id: sid(100), sketch: ringProfile() }, 'node_locked'); unchanged(document, update(input(document), { angle: Math.PI }), 'node_locked');
  });
  it('preserves all three registered old schema digests and rejects new operations in v3', () => {
    const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    expect(digest(sceneSnapshotSchema)).toBe('5bc070cdcc28013fe11822c50a04e1912408853b352c2f36adfdd2a885ba4a4e');
    expect(digest(prototypeSnapshotSchema)).toBe('a9f48f2e7912bce079dcd0986ca52ced6d41ecc6d718980da50c238f47d46269');
    // Frozen S05 dist from merged main7ca2e0e1f087fb65c388628a930532eee1bc6909.
    expect(digest(sketchSnapshotSchema)).toBe('f1ec4127d270d719f2267ca39955c68a77e26a5b53efea6bfaf4b72a0514d353');
    expect(digest(revolveSnapshotSchema)).not.toBe(digest(sketchSnapshotSchema));
    const operation = update(revolve(), { angle: Math.PI }); expect(() => validateRevolveOperations([operation])).not.toThrow(); expect(() => validateSketchOperations([operation])).toThrow();
    expect(() => validateDocument({ ...revolveFixture(), algorithmVersion: 2 })).toThrow(); expect(() => validateDocument({ ...revolveFixture(), version: 3 })).toThrow();
    expect(() => migrateToSketch(revolveFixture())).toThrow();
  });
  it('preserves source identity, retirement, material copy-on-write and geometry under v3 copy migration', () => {
    const source = sketchFixture(), before = encodeSnapshot(source), migrated = migrateToRevolve(source);
    expect(migrated.scene).toEqual(source.scene); expect(encodeSnapshot(source)).toEqual(before);
    expect(evaluateSceneGeometry(migrated)).toEqual(evaluateSceneGeometry(source));
    const document = revolveFixture(), copy = applyOperations(document, [{ type: 'duplicate', ids: [sid(200)] }]).document as RevolveDocument;
    expect(Object.keys(copy.scene.sketches)).toEqual([sid(100)]); expect(Object.values(copy.scene.nodes).every(node => node.kind === 'revolve' && node.sketchId === sid(100))).toBe(true);
    unchanged(copy, { type: 'deleteSketch', id: sid(100) }, 'sketch_in_use');
    const material = applyOperations(copy, [{ type: 'setMaterial', ids: [sid(200)], patch: { baseColor: '#ffffff' } }]); expect(material.changedIds).toEqual([sid(200)]);
    const removed = applyOperations(document, [{ type: 'delete', ids: [sid(200)] }, { type: 'deleteSketch', id: sid(100) }]).document as RevolveDocument;
    unchanged(removed, { type: 'setSketch', id: sid(100), sketch: ringProfile() }, 'identity_reused');
    const invalid = cloneDocument(document) as RevolveDocument; Object.assign(input(invalid), { positions: [0, 0, 0] }); expect(() => validateDocument(invalid)).toThrow();
  });
  it('copies v1/v2/v3 with real Canvas resource reference atoms without altering original saved bytes', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    for (const empty of [createEmptyDocument(), createEmptyPrototypeDocument(), sketchFixture()]) {
      const source = applyOperations(empty, [imported.operation]).document, before = encodeSnapshot(source), copied = migrateToRevolve(source);
      expect(copied.scene.nodes).toEqual(source.scene.nodes); expect(copied.scene.assets).toEqual(source.scene.assets); expect(isResourceFixture(copied.scene.assets[imported.assetId]!.blob)).toBe(true);
      await verifyDocumentAssets(copied, async () => bytes); expect(decodeSnapshot(encodeSnapshot(copied))).toEqual(copied); copied.scene.nodes[imported.instanceId]!.name = 'Copy'; expect(encodeSnapshot(source)).toEqual(before);
    }
  });
});
