import { createHash } from 'node:crypto';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { describe, expect, it } from 'vitest';
import { applyOperations, cloneDocument, createAssetImport, createEmptyDocument, createEmptyPrototypeDocument, decodeSnapshot, encodeSnapshot, evaluateLengthExpression, evaluateSceneGeometry, evaluateSketch, identityTransform, migrateToConstraint, migrateToRevolve, migrateToSketch, parameterDependents, revolveSnapshotSchema, SceneConstraintError, SceneError, SceneHistory, SCENE_CONSTRAINT_LIMITS, solveLinearConstraints, solveSketchConstraints, validateConstraintOperations, validateDocument, validateRevolveOperations, verifyDocumentAssets, type ConstraintDocument, type SceneDocument, type SceneOperation, type SketchConstraintSystem, type SketchPrimitive } from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';
import { centeredPlateConstraints, constrainedPlateFixture, constraintIds as ids, pointRef } from './constraint-fixtures.js';
import { length, line, point, rectangle, semicircle, sid, sketchFixture } from './sketch-fixtures.js';
import { revolveFixture } from './revolve-fixtures.js';

const system = (document: ConstraintDocument) => document.scene.sketchConstraints[ids.sketch]!;
const sketch = (document: ConstraintDocument) => document.scene.sketches[ids.sketch]!;
const solve = (document: ConstraintDocument) => solveSketchConstraints(sketch(document), system(document), { [ids.width]: evaluateLengthExpression(document.scene.parameters[ids.width]!.expression, {}) });
const circle = (document: ConstraintDocument) => solve(document).sketch.primitives[sid(5)] as Extract<SketchPrimitive, { type: 'circle' }>;
const numericPoint = (source: ReturnType<typeof point>) => source.map(expression => evaluateLengthExpression(expression, {}));
const emptySystem = (): SketchConstraintSystem => ({ constraints: {}, constructionLines: {}, retiredConstraintIds: [], retiredConstructionIds: [] });
function error(action: () => unknown, code: string): SceneError {
  let caught: unknown; try { action(); } catch (failure) { caught = failure; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code); return caught as SceneError;
}
function unchanged(document: SceneDocument, operation: SceneOperation, code: string): void {
  const before = encodeSnapshot(document); error(() => applyOperations(document, [operation]), code); expect(encodeSnapshot(document)).toEqual(before);
}

describe('Linear sketch source and nearest solution', () => {
  it('moves a real midpoint from 40 to 50 mm while keeping literal seeds and source IDs', () => {
    const source = constrainedPlateFixture(), original = encodeSnapshot(source), history = new SceneHistory(source);
    const result = history.apply([{ type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: length(100) } }]);
    const changed = result.document as ConstraintDocument, solved = solve(changed);
    expect(result.changedIds).toEqual([ids.node]); expect(solved.diagnostics).toMatchObject({ variables: 19, equations: 19, rank: 19, degreesOfFreedom: 0 });
    for (let index = 1; index <= 4; index++) { const current = solved.sketch.primitives[sid(index)] as Extract<SketchPrimitive, { type: 'line' }>, next = solved.sketch.primitives[sid(index === 4 ? 1 : index + 1)] as Extract<SketchPrimitive, { type: 'line' }>; expect(current.end).toEqual(next.start); }
    expect(numericPoint(circle(changed).center)[0]).toBeCloseTo(0.05, 12); expect(numericPoint(circle(changed).center)[1]).toBeCloseTo(0.02, 12);
    expect(sketch(changed)).toEqual(sketch(source)); expect(system(changed)).toEqual(system(source)); expect(encodeSnapshot(source)).toEqual(original);
    const mesh = evaluateSceneGeometry(changed).geometries[ids.node]!;
    expect(mesh.type).toBe('mesh'); if (mesh.type === 'mesh') { expect(mesh.bounds.max[0]).toBeCloseTo(0.1, 12); expect(mesh.analyticVolume).toBeCloseTo((0.1 * 0.04 - Math.PI * 0.005 ** 2) * 0.005, 12); }
    expect(encodeSnapshot(history.undo())).toEqual(original); expect(history.redo()).toEqual(changed); expect(decodeSnapshot(encodeSnapshot(changed))).toEqual(changed);
  });
  it('selects the Euclidean nearest underconstrained solution instead of anchoring a chosen point', () => {
    const document = constrainedPlateFixture(100); delete system(document).constraints[ids.anchor];
    const solved = solve(document), bottom = solved.sketch.primitives[sid(1)] as Extract<SketchPrimitive, { type: 'line' }>;
    expect(solved.diagnostics.degreesOfFreedom).toBe(2); expect(numericPoint(bottom.start)[0]).toBeCloseTo(-0.01, 12); expect(numericPoint(bottom.end)[0]).toBeCloseTo(0.09, 12);
    expect(numericPoint(circle(document).center)[0]).toBeCloseTo(0.04, 12); expect(() => validateDocument(document)).not.toThrow();
  });
  it('retains all unconstrained source coordinates and treats zero/duplicate rows as redundancy', () => {
    const free = solveSketchConstraints(rectangle(), emptySystem()); expect(free.diagnostics).toMatchObject({ rank: 0, degreesOfFreedom: 19, maxResidual: 0 });
    expect(evaluateSketch(free.sketch)).toEqual(evaluateSketch(rectangle()));
    const document = constrainedPlateFixture(); system(document).constraints[sid(2000)] = { type: 'coincident', a: pointRef(1, 'start'), b: pointRef(1, 'start') };
    system(document).constraints[sid(2001)] = structuredClone(system(document).constraints[ids.anchor]!);
    expect(solve(document).diagnostics).toMatchObject({ equations: 23, rank: 19, degreesOfFreedom: 0 });
  });
  it('weights unequal equality classes by their original scalar multiplicity', () => {
    const document = constrainedPlateFixture(100); delete system(document).constraints[ids.anchor];
    (sketch(document).primitives[sid(5)] as Extract<SketchPrimitive, { type: 'circle' }>).center = point(60, 20);
    // Four left x seeds are 0, four right x seeds 80, one circle x seed 60.
    // With right=left+100 and center=left+50, minimize
    // 4*l² + 4*(l+20)² + (l-10)²: l=-70/9 mm, not the class-equal -10/3.
    const solved = solve(document), bottom = solved.sketch.primitives[sid(1)] as Extract<SketchPrimitive, { type: 'line' }>;
    expect(numericPoint(bottom.start)[0]).toBeCloseTo(-70 / 9000, 12); expect(numericPoint(circle(document).center)[0]).toBeCloseTo(0.05 - 70 / 9000, 12);
    expect(() => validateDocument(document)).not.toThrow();
  });
  it('reports the inconsistent constraint IDs and preserves atomic source bytes', () => {
    const document = constrainedPlateFixture(), next = structuredClone(system(document));
    next.constraints[sid(2000)] = { type: 'dimension', from: pointRef(1, 'start'), to: pointRef(1, 'end'), axis: 'x', value: length(100) };
    const failure = error(() => solveSketchConstraints(sketch(document), next, { [ids.width]: 0.08 }), 'constraint_conflict') as SceneConstraintError;
    expect(failure.constraintIds).toEqual(expect.arrayContaining([ids.widthDimension, sid(2000)])); expect(failure.residuals.some(row => Math.abs(row.residual) > row.tolerance)).toBe(true);
    unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: next }, 'constraint_conflict');
  });
  it('uses construction lines and signed equal projections without rendering them as contours', () => {
    const document = constrainedPlateFixture(), graph = system(document), constructionId = sid(2100);
    graph.constructionLines[constructionId] = { start: point(200, 200), end: point(500, 300) };
    graph.constraints[sid(2101)] = { type: 'horizontal', lineId: constructionId };
    graph.constraints[sid(2102)] = { type: 'equal-projection', firstLineId: constructionId, secondLineId: sid(1), axis: 'x' };
    const solved = solve(document), construction = solved.constructionLines[constructionId]!;
    expect(construction.end[0] - construction.start[0]).toBeCloseTo(0.08, 12); expect(construction.end[1]).toBeCloseTo(construction.start[1], 12);
    expect(solved.diagnostics).toMatchObject({ variables: 23, rank: 21, degreesOfFreedom: 2 });
    const mesh = evaluateSceneGeometry(document).geometries[ids.node]!, baseline = evaluateSceneGeometry(constrainedPlateFixture()).geometries[ids.node]!;
    expect(mesh.type).toBe('mesh'); expect(baseline.type).toBe('mesh');
    if (mesh.type === 'mesh' && baseline.type === 'mesh') { expect(mesh.indices).toEqual(baseline.indices); expect(Math.max(...mesh.positions.map((value, index) => Math.abs(value - baseline.positions[index]!)))).toBeLessThan(1e-12); }
    const invalid = cloneDocument(document) as ConstraintDocument; sketch(invalid).outer.push(constructionId); error(() => validateDocument(invalid), 'invalid_contour');
  });
  it('permits untouched arcs but explicitly refuses linked arc endpoints or radii', () => {
    expect(evaluateSketch(solveSketchConstraints(semicircle(), emptySystem()).sketch)).toEqual(evaluateSketch(semicircle()));
    for (const constraint of [{ type: 'horizontal' as const, lineId: sid(1) }, { type: 'radius' as const, circleId: sid(1), value: length(20) }]) {
      const graph = emptySystem(); graph.constraints[sid(2200)] = constraint; error(() => solveSketchConstraints(semicircle(), graph), 'unsupported_constraint');
    }
  });
  it('rejects incompatible point references and unsupported nonlinear constraint tags', () => {
    const document = constrainedPlateFixture(), next = structuredClone(system(document)); next.constraints[ids.midpoint] = { type: 'midpoint', point: pointRef(5, 'start'), start: pointRef(1, 'start'), end: pointRef(2, 'end') };
    unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: next }, 'invalid_constraint_reference');
    const nonlinear = { ...next, constraints: { [sid(2201)]: { type: 'tangent', firstLineId: sid(1), circleId: sid(5) } } };
    expect(() => validateConstraintOperations([{ type: 'setSketchConstraints', sketchId: ids.sketch, system: nonlinear }])).toThrow();
  });
});

describe('Constraint editing, dependencies and stable identity', () => {
  it('preserves the graph on plain setSketch and rejects dangling references', () => {
    const document = constrainedPlateFixture(), next = structuredClone(sketch(document)); next.name = 'Edited seed';
    const result = applyOperations(document, [{ type: 'setSketch', id: ids.sketch, sketch: next }]).document as ConstraintDocument;
    expect(system(result)).toEqual(system(document));
    delete next.primitives[sid(5)]; next.holes = []; unchanged(document, { type: 'setSketch', id: ids.sketch, sketch: next }, 'invalid_constraint_reference');
  });
  it('atomically updates source and graph when removing the hole and its constraints', () => {
    const document = constrainedPlateFixture(), nextSketch = structuredClone(sketch(document)), nextSystem = structuredClone(system(document));
    delete nextSketch.primitives[sid(5)]; nextSketch.holes = []; delete nextSystem.constraints[ids.midpoint]; delete nextSystem.constraints[ids.radius];
    const history = new SceneHistory(document), changed = history.apply([{ type: 'setSketchConstraints', sketchId: ids.sketch, system: nextSystem, sketch: nextSketch }]).document as ConstraintDocument;
    expect(sketch(changed).retiredPrimitiveIds).toContain(sid(5)); expect(system(changed).retiredConstraintIds).toEqual(expect.arrayContaining([ids.midpoint, ids.radius]));
    expect(solve(changed).diagnostics.degreesOfFreedom).toBe(0); expect(history.undo()).toEqual(document);
    unchanged(changed, { type: 'setSketchConstraints', sketchId: ids.sketch, system: system(document), sketch: sketch(document) }, 'identity_reused');
  });
  it('retires construction identities and prevents cross-namespace or constraint-kind reuse', () => {
    const document = constrainedPlateFixture(), next = structuredClone(system(document)); next.constructionLines[sid(2300)] = { start: point(0, 0), end: point(1, 1) };
    const added = applyOperations(document, [{ type: 'setSketchConstraints', sketchId: ids.sketch, system: next }]).document as ConstraintDocument;
    const removed = applyOperations(added, [{ type: 'setSketchConstraints', sketchId: ids.sketch, system: system(document) }]).document as ConstraintDocument;
    expect(system(removed).retiredConstructionIds).toContain(sid(2300)); unchanged(removed, { type: 'setSketchConstraints', sketchId: ids.sketch, system: next }, 'identity_reused');
    const cross = structuredClone(system(document)); cross.retiredConstructionIds.push(sid(1)); unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: cross }, 'identity_reused');
    const changedKind = structuredClone(system(document)); changedKind.constraints[ids.radius] = { type: 'horizontal', lineId: sid(1) }; unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: changedKind }, 'identity_reused');
  });
  it('propagates RHS-only parameters to every shared hidden extrusion/revolve and inherited lock', () => {
    const document = constrainedPlateFixture(); document.scene.nodes[sid(201)] = { ...structuredClone(document.scene.nodes[ids.node]!), visible: false };
    document.scene.nodes[sid(202)] = { ...revolveFixture().scene.nodes[ids.node]!, sketchId: ids.sketch, axis: { origin: [-0.1, 0], direction: [0, 1] }, segments: 8 } as typeof document.scene.nodes[string];
    expect(parameterDependents(document, [ids.width])).toEqual([ids.node, sid(201), sid(202)]); expect(() => validateDocument(document)).not.toThrow();
    const changed = applyOperations(document, [{ type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: length(100) } }]); expect(changed.changedIds).toEqual([ids.node, sid(201), sid(202)]);
    document.scene.nodes[sid(300)] = { kind: 'group', name: 'Locked ancestor', parentId: null, order: 0, visible: true, locked: true, transform: identityTransform() }; document.scene.nodes[sid(201)]!.parentId = sid(300);
    unchanged(document, { type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: length(100) } }, 'node_locked');
    unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: system(document) }, 'node_locked');
  });
  it('includes construction initial coordinates and every constraint expression in parameter dependencies', () => {
    const document = constrainedPlateFixture(), extra = sid(2400); document.scene.parameters[extra] = { name: 'extra', expression: length(10) };
    const ref = [{ type: 'parameter' as const, id: extra }];
    for (const constraint of [{ type: 'fixed' as const, point: pointRef(1, 'start'), position: [ref, length(0)] as ReturnType<typeof point> }, { type: 'coordinate' as const, point: pointRef(1, 'start'), axis: 'x' as const, value: ref }, { type: 'dimension' as const, from: pointRef(1, 'start'), to: pointRef(1, 'end'), axis: 'x' as const, value: ref }, { type: 'radius' as const, circleId: sid(5), value: ref }]) {
      system(document).constraints[sid(2401)] = constraint; expect(parameterDependents(document, [extra])).toEqual([ids.node]); delete system(document).constraints[sid(2401)];
    }
    system(document).constructionLines[sid(2402)] = { start: [ref, length(0)], end: point(0, 10) }; expect(parameterDependents(document, [extra])).toEqual([ids.node]);
    document.scene.nodes[ids.node]!.locked = true; unchanged(document, { type: 'setParameter', id: extra, parameter: { name: 'extra', expression: length(20) } }, 'node_locked');
  });
  it('deletes an unused sketch and its graph together while retaining the retired sketch ID', () => {
    const document = constrainedPlateFixture(), result = applyOperations(document, [{ type: 'delete', ids: [ids.node] }, { type: 'deleteSketch', id: ids.sketch }]).document as ConstraintDocument;
    expect(result.scene.sketchConstraints).toEqual({}); expect(result.scene.retiredSketchIds).toContain(ids.sketch);
    unchanged(result, { type: 'setSketchConstraints', sketchId: ids.sketch, sketch: rectangle(), system: centeredPlateConstraints() }, 'identity_reused');
  });
});

describe('Constraint limits, persistence and compatibility', () => {
  it('rejects per-system and aggregate budgets even without visible consumers', () => {
    const oversized = constrainedPlateFixture(); for (let index = 0; index < 28; index++) system(oversized).constructionLines[sid(3000 + index)] = { start: point(index, 0), end: point(index, 10) };
    error(() => validateDocument(oversized), 'budget_exceeded');
    const aggregate = constrainedPlateFixture(); aggregate.scene.nodes = {};
    for (let index = 1; index < 28; index++) { aggregate.scene.sketches[sid(4000 + index)] = rectangle(); aggregate.scene.sketchConstraints[sid(4000 + index)] = centeredPlateConstraints(); }
    error(() => validateDocument(aggregate), 'budget_exceeded');
    const missing = constrainedPlateFixture(); missing.scene.sketchConstraints[sid(5000)] = emptySystem(); error(() => validateDocument(missing), 'invalid_constraint_reference');
  });
  it('rejects nonpositive derived radius, invalid contour and out-of-range solved coordinates atomically', () => {
    const document = constrainedPlateFixture();
    for (const value of [-1, 0, 50]) { const next = structuredClone(system(document)); next.constraints[ids.radius] = { type: 'radius', circleId: sid(5), value: length(value) }; const before = encodeSnapshot(document); expect(() => applyOperations(document, [{ type: 'setSketchConstraints', sketchId: ids.sketch, system: next }])).toThrow(); expect(encodeSnapshot(document)).toEqual(before); }
    const next = structuredClone(system(document)); next.constraints[ids.widthDimension] = { type: 'dimension', from: pointRef(1, 'start'), to: pointRef(1, 'end'), axis: 'x', value: length(10_001, 'm') }; unchanged(document, { type: 'setSketchConstraints', sketchId: ids.sketch, system: next }, 'invalid_dimension');
  });
  it('counts dense matrix entries independently of aggregate variables and equations', () => {
    const document = constrainedPlateFixture(); document.scene.nodes = {}; document.scene.sketches = {}; document.scene.sketchConstraints = {};
    for (let index = 0; index < 3; index++) {
      const source = rectangle(false); source.primitives = {}; source.outer = [];
      for (let vertex = 0; vertex < 32; vertex++) { const angle = vertex * Math.PI / 16, next = (vertex + 1) * Math.PI / 16; source.primitives[sid(vertex + 1)] = line(50 + 40 * Math.cos(angle), 50 + 40 * Math.sin(angle), 50 + 40 * Math.cos(next), 50 + 40 * Math.sin(next)); source.outer.push(sid(vertex + 1)); }
      const graph = emptySystem(); for (let constraint = 0; constraint < 128; constraint++) graph.constraints[sid(5000 + constraint)] = { type: 'midpoint', point: pointRef(1, 'start'), start: pointRef(2, 'start'), end: pointRef(3, 'start') };
      document.scene.sketches[sid(6000 + index)] = source; document.scene.sketchConstraints[sid(6000 + index)] = graph;
    }
    // 384 variables and 768 equations fit, but 3 × (128 × 256) dense entries do not.
    const failure = error(() => evaluateSceneGeometry(document), 'budget_exceeded'); expect(failure.message).toMatch(/matrixEntries/);
  });
  it('preserves the v4 schema and explicitly copies v1-v4 without introducing a solver graph', () => {
    expect(createHash('sha256').update(JSON.stringify(revolveSnapshotSchema)).digest('hex')).toBe('c76a64dbd7febcc284ca1ba82c47667e4c42dcceedb5856376a3b61f144cfe93');
    for (const source of [createEmptyDocument(), createEmptyPrototypeDocument(), sketchFixture(), revolveFixture()]) {
      const before = encodeSnapshot(source), copied = migrateToConstraint(source); expect(copied.version).toBe(5); expect(copied.scene.sketchConstraints).toEqual({}); expect(copied.scene.nodes).toEqual(source.scene.nodes); expect(encodeSnapshot(source)).toEqual(before); expect(decodeSnapshot(encodeSnapshot(copied))).toEqual(copied);
      if (source.version !== 1) expect(evaluateSceneGeometry(copied).geometries).toEqual(evaluateSceneGeometry(source).geometries);
    }
    expect(() => migrateToRevolve(constrainedPlateFixture())).toThrow(); expect(() => migrateToSketch(constrainedPlateFixture())).toThrow(); expect(() => migrateToConstraint(constrainedPlateFixture())).toThrow();
  });
  it('rejects solved caches in snapshots and constraint operations in earlier formats', () => {
    const document = constrainedPlateFixture(), operation = { type: 'setSketchConstraints', sketchId: ids.sketch, system: system(document) };
    expect(() => validateConstraintOperations([operation])).not.toThrow(); expect(() => validateRevolveOperations([operation])).toThrow();
    expect(() => validateDocument({ ...document, algorithmVersion: 2 })).toThrow();
    Object.assign(system(document), { solution: [0, 0] }); expect(() => validateDocument(document)).toThrow();
  });
  it('preserves actual Canvas resource reference atoms and asset verification across every earlier format copy', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    for (const empty of [createEmptyDocument(), createEmptyPrototypeDocument(), sketchFixture(), revolveFixture()]) {
      const source = applyOperations(empty, [imported.operation]).document, before = encodeSnapshot(source), copied = migrateToConstraint(source);
      expect(copied.scene.assets).toEqual(source.scene.assets); expect(isResourceFixture(copied.scene.assets[imported.assetId]!.blob)).toBe(true); await verifyDocumentAssets(copied, async () => bytes);
      expect(decodeSnapshot(encodeSnapshot(copied))).toEqual(copied); copied.scene.nodes[imported.instanceId]!.name = 'Copy'; expect(encodeSnapshot(source)).toEqual(before);
    }
  });
  it('does not narrow old unconstrained sketches merely by migrating to format 5', () => {
    const source = sketchFixture(rectangle(false)), shape = source.scene.sketches[ids.sketch]!; shape.primitives = {}; shape.outer = [];
    const vertices = Array.from({ length: 40 }, (_, index) => [50 + 40 * Math.cos(index * Math.PI / 20), 50 + 40 * Math.sin(index * Math.PI / 20)]);
    for (let index = 0; index < vertices.length; index++) { const a = vertices[index]!, b = vertices[(index + 1) % vertices.length]!; shape.primitives[sid(index + 1)] = line(a[0]!, a[1]!, b[0]!, b[1]!); shape.outer.push(sid(index + 1)); }
    const copied = migrateToConstraint(source); expect(evaluateSceneGeometry(copied).geometries).toEqual(evaluateSceneGeometry(source).geometries);
    unchanged(copied, { type: 'setSketchConstraints', sketchId: ids.sketch, system: emptySystem() }, 'budget_exceeded');
  });
  it('bounds SVD work without mutating its equations or seeds and validates malformed rows', () => {
    const rows = [{ constraintId: 'a', coefficients: [1, 1], value: 1 }, { constraintId: 'b', coefficients: [1, 2], value: 3 }], source = [4, 5], before = JSON.stringify({ rows, source });
    error(() => solveLinearConstraints(rows, source, { work: SCENE_CONSTRAINT_LIMITS.svdWork - 1 }), 'budget_exceeded'); expect(JSON.stringify({ rows, source })).toBe(before);
    error(() => solveLinearConstraints([{ ...rows[0]!, constraintId: 7 }] as never, source), 'invalid_constraint');
  });
});
