import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { encodeSceneValue } from '../../src/codec.js';
import {
  applyOperations, compileAlignment, compileArray, compileDistribution, createAssetImport, createEmptyDocument,
  createEmptyPrototypeDocument, decodeSnapshot, encodeSnapshot, evaluatePrototype, formatParameterExpression, identityTransform,
  measureScene, migrateLegacyToPrototype, nodeBounds, parameterDependents, parseParameterExpression, resolveNodeGeometry,
  SCENE_PARAMETER_LIMITS, sceneLocationSchema, sceneSnapshotSchema, SceneError, SceneHistory, snapshotFromValue,
  validateDocument, validateOperations, validatePrototypeOperations, validateSchema, verifyDocumentAssets,
  type LengthParameter, type ParameterExpression, type ParametricBoxNode, type PrototypeDocument, type SceneDocument, type SceneOperation,
} from '@societas/scene-core';
import { triangleFixture } from '../glb-fixtures.js';

const id = (number: number): string => `60000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const widthId = id(1), heightId = id(2), depthId = id(3), boxId = id(101), materialId = id(901), parentId = id(902);
const literal = (value: number, unit: 'mm' | 'cm' | 'm' | 'scalar' = 'mm'): ParameterExpression => [{ type: 'literal', value, unit }];
const reference = (parameterId: string): ParameterExpression => [{ type: 'parameter', id: parameterId }];
const parameter = (name: string, value: number): LengthParameter => ({ name, expression: literal(value) });
function box(): ParametricBoxNode {
  return { kind: 'parametric-box', name: '参数箱体', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), materialId,
    dimensions: { width: reference(widthId), height: reference(heightId), depth: reference(depthId) } };
}
function fixture(): PrototypeDocument {
  const document = createEmptyPrototypeDocument();
  document.scene.parameters = { [widthId]: parameter('width', 120), [heightId]: parameter('height', 32), [depthId]: parameter('depth', 80) };
  document.scene.materials[materialId] = { name: 'Grey', type: 'standard', baseColor: '#777777', roughness: 0.6, metalness: 0 };
  document.scene.nodes[boxId] = box();
  validateDocument(document); return document;
}
function asPrototype(document: SceneDocument): PrototypeDocument { expect(document.version).toBe(2); return document as PrototypeDocument; }
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown; try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SceneError); expect((caught as SceneError).code).toBe(code);
}
function unchangedOnFailure(document: PrototypeDocument, operations: SceneOperation[], code: string): void {
  const before = encodeSnapshot(document); expectCode(() => applyOperations(document, operations), code); expect(encodeSnapshot(document)).toEqual(before);
}
function setWidth(value: number): SceneOperation { return { type: 'setParameter', id: widthId, parameter: parameter('width', value) }; }

describe('Source-only versioned prototype parameters', () => {
  it('updates 120→140 mm, keeps source bindings and identities, saves CBOR and undoes/redoes one edit', () => {
    const document = fixture(), before = encodeSnapshot(document), history = new SceneHistory(document);
    document.scene.nodes[boxId]!.transform.scale = [2, 3, 4];
    expect(evaluatePrototype(document).volumes[boxId]! * 1e9).toBeCloseTo(307200, 8);
    const result = history.apply([setWidth(140)]), after = asPrototype(result.document), evaluation = evaluatePrototype(after);
    expect(evaluation.geometries[boxId]).toEqual({ type: 'box', width: 0.14, height: 0.032, depth: 0.08 });
    expect(evaluation.volumes[boxId]! * 1e9).toBeCloseTo(358400, 8);
    expect(after.scene.nodes[boxId]).toEqual(document.scene.nodes[boxId]);
    expect(Object.keys(after.scene.parameters)).toEqual(Object.keys(document.scene.parameters)); expect(result.changedIds).toEqual([boxId]);
    expect(decodeSnapshot(encodeSnapshot(after))).toEqual(after);
    expect(JSON.stringify(after)).not.toContain('"geometry"'); expect(JSON.stringify(after)).not.toContain('"volumes"');
    expect(history.undo()).toEqual(document); expect(history.canUndo).toBe(false); expect(history.redo()).toEqual(after);
    // The local volume intentionally ignores node/ancestor scale.
    expect(evaluatePrototype(asPrototype(history.current)).volumes[boxId]).toBe(evaluation.volumes[boxId]);
    document.scene.nodes[boxId]!.transform.scale = [1, 1, 1]; expect(encodeSnapshot(document)).toEqual(before);
  });
  it('renames by stable UUID, updates expression presentation, and rejects duplicate names', () => {
    const document = fixture(), binding = box().dimensions.width;
    const renamed = asPrototype(applyOperations(document, [{ type: 'setParameter', id: widthId, parameter: parameter('Width', 120) }]).document);
    expect(formatParameterExpression(binding, renamed.scene.parameters)).toBe('Width');
    expect(parseParameterExpression('Width', renamed.scene.parameters)).toEqual(binding);
    expectCode(() => parseParameterExpression('width', renamed.scene.parameters), 'missing_parameter');
    expect(renamed.scene.nodes[boxId]).toEqual(document.scene.nodes[boxId]);
    unchangedOnFailure(document, [{ type: 'setParameter', id: widthId, parameter: parameter('height', 120) }], 'duplicate_parameter_name');
  });
  it('validates every source, including unused parameters and hidden box dimensions', () => {
    const document = fixture(); document.scene.nodes[boxId]!.visible = false;
    document.scene.parameters[id(50)] = { name: 'unused', expression: literal(2, 'scalar') };
    expectCode(() => validateDocument(document), 'unit_mismatch'); delete document.scene.parameters[id(50)];
    (document.scene.nodes[boxId] as ParametricBoxNode).dimensions.width = literal(0);
    expectCode(() => validateDocument(document), 'invalid_dimension');
  });
  it('allows finite signed length parameters but bounds each consumed dimension', () => {
    const document = fixture(); document.scene.parameters[id(50)] = parameter('signed', -20);
    expect(evaluatePrototype(document).parameters[id(50)]).toBe(-0.02);
    for (const value of [SCENE_PARAMETER_LIMITS.minDimension, SCENE_PARAMETER_LIMITS.maxDimension]) {
      (document.scene.nodes[boxId] as ParametricBoxNode).dimensions.width = literal(value, 'm'); expect(() => validateDocument(document)).not.toThrow();
    }
    for (const value of [0, -1, 0.000009, 10001]) {
      (document.scene.nodes[boxId] as ParametricBoxNode).dimensions.width = literal(value, 'm'); expectCode(() => validateDocument(document), 'invalid_dimension');
    }
  });
  it('rejects derived fields, unknown versions and unknown algorithms', () => {
    const document = fixture();
    for (const candidate of [{ ...document, version: 3 }, { ...document, algorithmVersion: 2 }, { ...document, volumes: {} }]) expect(() => validateDocument(candidate)).toThrow();
    const candidate = fixture(); Object.assign(candidate.scene.nodes[boxId]!, { geometry: { type: 'box', width: 1, height: 1, depth: 1 } });
    expect(() => validateDocument(candidate)).toThrow();
  });
});

describe('Bounded arithmetic and dimension analysis', () => {
  it.each([
    ['width + 2cm', 0.14], ['width / 2 + 10mm', 0.07], ['2 * width', 0.24], ['width / width * 80mm', 0.08],
    ['-(-width)', 0.12], ['+.12m', 0.12], ['3.2e1mm', 0.032], ['120mm / 2 / 3', 0.02], ['2 * (width + 1cm)', 0.26],
  ])('evaluates and round-trips %s with SI units', (text, expected) => {
    const document = fixture(), expression = parseParameterExpression(text, document.scene.parameters);
    document.scene.parameters[id(50)] = { name: 'derived', expression };
    expect(evaluatePrototype(document).parameters[id(50)]).toBeCloseTo(expected, 12);
    expect(parseParameterExpression(formatParameterExpression(expression, document.scene.parameters), document.scene.parameters)).toEqual(expression);
  });
  it('topologically evaluates parameters even when stable UUID order precedes dependencies', () => {
    const document = fixture();
    document.scene.parameters[widthId]!.expression = reference(id(99)); document.scene.parameters[id(99)] = { name: 'later', expression: reference(id(98)) };
    document.scene.parameters[id(98)] = parameter('latest', 125);
    expect(evaluatePrototype(document).geometries[boxId]!.width).toBe(0.125);
  });
  it.each(['width + 1', 'width * height', '1 / width', 'width / height'])('rejects invalid length expression %s', text => {
    const document = fixture(); document.scene.parameters[id(50)] = { name: 'invalid', expression: parseParameterExpression(text, document.scene.parameters) };
    expectCode(() => evaluatePrototype(document), 'unit_mismatch');
  });
  it('rejects division by zero, arithmetic overflow and missing references', () => {
    const document = fixture();
    document.scene.parameters[id(50)] = { name: 'invalid', expression: parseParameterExpression('width / 0', document.scene.parameters) };
    expectCode(() => evaluatePrototype(document), 'division_by_zero');
    document.scene.parameters[id(50)]!.expression = parseParameterExpression('1e308m * 2', document.scene.parameters);
    expectCode(() => evaluatePrototype(document), 'non_finite_parameter');
    document.scene.parameters[id(50)]!.expression = reference(id(999)); expectCode(() => evaluatePrototype(document), 'missing_parameter');
    document.scene.parameters[id(50)]!.expression = literal(Infinity); expectCode(() => evaluatePrototype(document), 'invalid_document');
  });
  it('rejects self cycles and multi-parameter cycles atomically', () => {
    const document = fixture();
    unchangedOnFailure(document, [{ type: 'setParameter', id: widthId, parameter: { name: 'width', expression: reference(widthId) } }], 'parameter_cycle');
    document.scene.parameters[id(50)] = { name: 'dependent', expression: reference(widthId) };
    unchangedOnFailure(document, [{ type: 'setParameter', id: widthId, parameter: { name: 'width', expression: reference(id(50)) } }], 'parameter_cycle');
  });
  it.each(['', 'width()', 'Math.random()', 'globalThis.x=1', '1in', '1km', '(width', 'width)', 'width height', '2width', '2(width)', 'unknown', '1e999m'])('rejects non-grammar input %s', text => {
    expect(() => parseParameterExpression(text, fixture().scene.parameters)).toThrow(SceneError);
  });
  it('rejects excessive text and nesting before unbounded parsing', () => {
    expectCode(() => parseParameterExpression(' '.repeat(8193), {}), 'budget_exceeded');
    expectCode(() => parseParameterExpression('('.repeat(100) + '1mm' + ')'.repeat(100), {}), 'budget_exceeded');
  });
  it.each(['A space', '1first', '宽度', 'a-b', '', 'a'.repeat(65)])('rejects invalid parameter name %s', name => {
    const document = fixture(); document.scene.parameters[widthId]!.name = name; expect(() => validateDocument(document)).toThrow(SceneError);
  });
  it('rejects malformed, shared, unused and sparse expression terms', () => {
    const invalid: ParameterExpression[] = [
      [...literal(1), { type: 'add', left: 0, right: 1 }],
      [...literal(1), { type: 'add', left: 0, right: 2 }],
      [...literal(1), { type: 'add', left: 0, right: 0 }],
      [...literal(1), ...literal(2)],
      Object.assign(Array<ParameterExpression[number]>(3), { 0: { type: 'literal', value: 1, unit: 'm' }, 2: { type: 'add', left: 0, right: 1 } }) as ParameterExpression,
    ];
    for (const expression of invalid) {
      const document = fixture(); document.scene.parameters[widthId]!.expression = expression;
      expectCode(() => evaluatePrototype(document), 'invalid_expression'); expect(() => formatParameterExpression(expression, document.scene.parameters)).toThrow(SceneError);
    }
  });
});

describe('Atomic operations, shared bindings and locks', () => {
  it('enforces read-only edits and leaves source bytes untouched after a later invalid edit', () => {
    const document = fixture(); expectCode(() => applyOperations(document, [setWidth(140)], { readOnly: true }), 'read_only');
    unchangedOnFailure(document, [setWidth(140), { type: 'setParameter', id: heightId, parameter: parameter('height', 0) }], 'invalid_dimension');
    unchangedOnFailure(document, [{ type: 'setGeometry', id: boxId, geometry: { type: 'box', width: 1, height: 1, depth: 1 } }], 'wrong_node_kind');
  });
  it.each(['direct', 'ancestor', 'descendant'] as const)('protects %s locks when editing transitive parameter sources, even when hidden or geometry stays equal', mode => {
    const document = fixture();
    document.scene.parameters[id(50)] = { name: 'indirect', expression: reference(widthId) };
    (document.scene.nodes[boxId] as ParametricBoxNode).dimensions.width = reference(id(50)); document.scene.nodes[boxId]!.visible = false;
    if (mode === 'direct') document.scene.nodes[boxId]!.locked = true;
    else {
      document.scene.nodes[parentId] = { kind: 'group', name: 'locked', parentId: mode === 'descendant' ? boxId : null, order: 0, visible: true, locked: true, transform: identityTransform() };
      if (mode === 'ancestor') document.scene.nodes[boxId]!.parentId = parentId;
    }
    expect(parameterDependents(document, [widthId])).toEqual([boxId]);
    unchangedOnFailure(document, [setWidth(140)], 'node_locked');
    unchangedOnFailure(document, [{ type: 'setParameter', id: widthId, parameter: { name: 'width', expression: literal(12, 'cm') } }], 'node_locked');
    unchangedOnFailure(document, [{ type: 'deleteParameter', id: widthId }], 'node_locked');
  });
  it('blocks deletion of referenced parameters, retires unused ones and rejects identity reuse', () => {
    const document = fixture(); unchangedOnFailure(document, [{ type: 'deleteParameter', id: widthId }], 'missing_parameter');
    document.scene.parameters[id(50)] = parameter('unused', 1);
    const deleted = asPrototype(applyOperations(document, [{ type: 'deleteParameter', id: id(50) }]).document);
    expect(deleted.scene.retiredParameterIds).toEqual([id(50)]);
    unchangedOnFailure(deleted, [{ type: 'setParameter', id: id(50), parameter: parameter('unused', 1) }], 'identity_reused');
    deleted.scene.parameters[id(50)] = parameter('unused', 1); expectCode(() => validateDocument(deleted), 'retired_identity');
  });
  it('duplicates shared sources, updates every consumer and keeps generic transforms and material operations usable', () => {
    const document = fixture(), duplicated = asPrototype(applyOperations(document, [{ type: 'duplicate', ids: [boxId], worldOffset: [0.2, 0, 0] }]).document);
    const copyId = Object.keys(duplicated.scene.nodes).find(key => key !== boxId)!;
    expect((duplicated.scene.nodes[copyId] as ParametricBoxNode).dimensions).toEqual(box().dimensions);
    expect(duplicated.scene.parameters).toEqual(document.scene.parameters);
    const update = applyOperations(duplicated, [setWidth(140)]), after = asPrototype(update.document);
    expect(update.changedIds.sort()).toEqual([boxId, copyId].sort());
    expect(evaluatePrototype(after).geometries[copyId]).toEqual(evaluatePrototype(after).geometries[boxId]);
    const blue = asPrototype(applyOperations(after, [{ type: 'setMaterial', ids: [copyId], patch: { baseColor: '#2563EB' } }, { type: 'translate', id: boxId, delta: [0.02, 0, 0], space: 'world' }]).document);
    const copy = blue.scene.nodes[copyId] as ParametricBoxNode;
    expect(copy.materialId).not.toBe(materialId); expect(blue.scene.materials[copy.materialId]!.baseColor).toBe('#2563EB');
    expect(blue.scene.materials[materialId]).toEqual(document.scene.materials[materialId]);
    const shared = applyOperations(duplicated, [{ type: 'updateSharedMaterial', materialId, patch: { roughness: 0.2 } }]);
    expect(shared.changedIds.sort()).toEqual([boxId, copyId].sort());
    const deleted = applyOperations(blue, [{ type: 'delete', ids: [copyId] }]).document;
    expect(deleted.scene.materials[copy.materialId]).toBeUndefined(); expect(deleted.scene.materials[materialId]).toBeDefined();
    expect(asPrototype(deleted).scene.parameters).toEqual(after.scene.parameters);
  });
  it('edits box bindings through the parameter operation and applies world bounds to layout and triangle budgets', () => {
    const document = fixture(), dimensions = { ...box().dimensions, width: literal(200) };
    const changed = asPrototype(applyOperations(document, [{ type: 'setParametricBox', id: boxId, dimensions }]).document);
    expect(resolveNodeGeometry(changed, boxId)).toEqual({ type: 'box', width: 0.2, height: 0.032, depth: 0.08 });
    const bounds = nodeBounds(changed, boxId)!;
    for (const [axis, half] of [0.1, 0.016, 0.04].entries()) { expect(bounds.min[axis]).toBeCloseTo(-half, 7); expect(bounds.max[axis]).toBeCloseTo(half, 7); }
    const duplicated = applyOperations(changed, compileArray(changed, [boxId], { axes: [0, 2], counts: [3, 1], spacing: [0.3, 0] })).document;
    const ids = Object.keys(duplicated.scene.nodes); expect(measureScene(duplicated).triangles).toBe(36);
    const distributed = applyOperations(duplicated, compileDistribution(duplicated, ids, 0, 0.05)).document;
    expect(distributed.scene.nodes[ids[1]!]!.transform.position[0]).toBeCloseTo(0.25, 6);
    const aligned = applyOperations(distributed, compileAlignment(distributed, ids, 0, 'center')).document;
    for (const node of Object.values(aligned.scene.nodes)) expect(node.transform.position[0]).toBeCloseTo(0, 6);
  });
});

describe('Legacy schema and explicit copy migration', () => {
  it('preserves both registered v1 schemas byte-for-byte', () => {
    const digest = (schema: unknown): string => createHash('sha256').update(JSON.stringify(schema)).digest('hex');
    expect(digest(sceneSnapshotSchema)).toBe('5bc070cdcc28013fe11822c50a04e1912408853b352c2f36adfdd2a885ba4a4e');
    expect(digest(sceneLocationSchema)).toBe('df60c14fda869d28210429a9c258cf4c4d14db32332ff71c203b13464ae4a5d1');
  });
  it('keeps v1 editable and rejects v2 fields, nodes and operations in the old contract', () => {
    const legacy = createEmptyDocument();
    expect(applyOperations(legacy, [{ type: 'setEnvironment', patch: { exposure: 2 } }]).document.version).toBe(1);
    expect(() => applyOperations(legacy, [setWidth(140)])).toThrow();
    expect(() => validateOperations([{ type: 'createNode', id: boxId, node: box() }])).toThrow();
    expect(() => validatePrototypeOperations([{ type: 'createNode', id: boxId, node: box() }, setWidth(140)])).not.toThrow();
    const candidate = { ...legacy, scene: { ...legacy.scene, parameters: {} } }; expect(() => validateDocument(candidate)).toThrow();
    const nodes = { ...legacy.scene.nodes, [boxId]: box() }; expect(() => validateDocument({ ...legacy, scene: { ...legacy.scene, nodes } })).toThrow();
  });
  it('copies legacy nodes, material, GLB metadata and real Canvas resource reference identities without changing source bytes', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle');
    imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    const legacy = applyOperations(createEmptyDocument(), [imported.operation]).document, before = encodeSnapshot(legacy);
    const migrated = migrateLegacyToPrototype(legacy);
    expect(migrated.scene.nodes).toEqual(legacy.scene.nodes); expect(migrated.scene.materials).toEqual(legacy.scene.materials); expect(migrated.scene.assets).toEqual(legacy.scene.assets);
    expect(migrated.scene.parameters).toEqual({}); expect(isResourceFixture(migrated.scene.assets[imported.assetId]!.blob)).toBe(true);
    expect(migrated.scene.assets[imported.assetId]!.blob!.hash).toBe(`sha256:${imported.operation.asset.sha256}`);
    expect(encodeSnapshot(legacy)).toEqual(before); expect(decodeSnapshot(encodeSnapshot(migrated))).toEqual(migrated);
    await verifyDocumentAssets(migrated, async () => bytes);
    migrated.scene.nodes[imported.instanceId]!.name = 'copy'; expect(encodeSnapshot(legacy)).toEqual(before);
    expectCode(() => migrateLegacyToPrototype(migrated), 'unsupported_format');
  });
  it('retains pending asset semantics during migration and rejects persistence until real upload', async () => {
    const imported = await createAssetImport(triangleFixture().bytes, 'triangle');
    const migrated = migrateLegacyToPrototype(applyOperations(createEmptyDocument(), [imported.operation]).document);
    expect(migrated.scene.assets[imported.assetId]!.blob).toBeNull(); expect(validateDocument(migrated)).toBe(migrated);
    expectCode(() => encodeSnapshot(migrated), 'pending_asset');
    expect(() => snapshotFromValue(migrated)).toThrow();
    expect(() => decodeSnapshot(encodeSceneValue(migrated))).toThrow();
  });
});

function sumExpression(termCount: number): ParameterExpression {
  const expression = literal(1); let root = 0;
  while (expression.length < termCount) { const right = expression.push(...literal(1)) - 1; root = expression.push({ type: 'add', left: root, right }) - 1; }
  return expression;
}
describe('Prototype resource budgets', () => {
  it('admits 128 parameters, rejects a 129th, and admits dependency depth 32 but rejects 33', () => {
    const document = createEmptyPrototypeDocument();
    for (let index = 1; index <= 128; index++) document.scene.parameters[id(index)] = parameter(`p${index}`, 1);
    expect(Object.keys(evaluatePrototype(document).parameters)).toHaveLength(128);
    document.scene.parameters[id(129)] = parameter('extra', 1); expectCode(() => evaluatePrototype(document), 'invalid_document');
    delete document.scene.parameters[id(129)];
    for (let index = 2; index <= 32; index++) document.scene.parameters[id(index)]!.expression = reference(id(index - 1));
    expect(evaluatePrototype(document).parameters[id(32)]).toBe(0.001);
    document.scene.parameters[id(33)]!.expression = reference(id(32)); expectCode(() => evaluatePrototype(document), 'budget_exceeded');
  });
  it('admits a 63-term tree and rejects 65 terms or depth beyond 32', () => {
    const document = fixture(); document.scene.parameters[widthId]!.expression = sumExpression(63);
    expect(evaluatePrototype(document).parameters[widthId]).toBeCloseTo(0.032, 12);
    const text = formatParameterExpression(document.scene.parameters[widthId]!.expression, document.scene.parameters);
    expect(parseParameterExpression(text, document.scene.parameters)).toEqual(document.scene.parameters[widthId]!.expression);
    // Negative leaf spelling adds a unary parser frame but no AST depth.
    document.scene.parameters[widthId]!.expression[0] = { type: 'literal', value: -1, unit: 'mm' };
    expect(parseParameterExpression(formatParameterExpression(document.scene.parameters[widthId]!.expression, document.scene.parameters), document.scene.parameters)).toEqual(document.scene.parameters[widthId]!.expression);
    document.scene.parameters[widthId]!.expression = sumExpression(65); expectCode(() => evaluatePrototype(document), 'invalid_document');
    expectCode(() => parseParameterExpression(Array(33).fill('1mm').join('+'), {}), 'budget_exceeded');
  });
  it('admits 64 hidden boxes and rejects duplicates/arrays before allocating UUIDs', () => {
    const document = fixture(); document.scene.nodes = {};
    for (let index = 101; index <= 164; index++) document.scene.nodes[id(index)] = { ...box(), visible: false };
    expect(Object.keys(evaluatePrototype(document).geometries)).toHaveLength(64); expect(measureScene(document).triangles).toBe(0);
    const before = encodeSnapshot(document), uuid = vi.spyOn(crypto, 'randomUUID');
    try {
      expectCode(() => applyOperations(document, [{ type: 'duplicate', ids: [boxId] }]), 'budget_exceeded');
      expectCode(() => compileArray(document, [boxId], { axes: [0, 1], counts: [2, 1], spacing: [1, 0] }), 'budget_exceeded');
      expect(uuid).not.toHaveBeenCalled(); expect(encodeSnapshot(document)).toEqual(before);
    } finally { uuid.mockRestore(); }
    document.scene.nodes[id(165)] = box(); expectCode(() => evaluatePrototype(document), 'budget_exceeded');
  });
  it('admits exactly 2048 evaluation steps and rejects 2050, including unused parameters and hidden box dimensions', () => {
    const document = fixture(); document.scene.parameters = {}; document.scene.nodes = {};
    // 128 parameters plus 64×3 dimensions give 320 odd-length expression trees.
    const lengths = Array<number>(320).fill(1); let additions = (2048 - 320) / 2;
    for (let index = 0; additions > 0; index = (index + 1) % lengths.length) { lengths[index]! += 2; additions--; }
    const expressions = lengths.map(sumExpression);
    for (let index = 1; index <= 128; index++) document.scene.parameters[id(index)] = { name: `p${index}`, expression: expressions.shift()! };
    for (let index = 201; index <= 264; index++) document.scene.nodes[id(index)] = { ...box(), visible: false, dimensions: { width: expressions.shift()!, height: expressions.shift()!, depth: expressions.shift()! } };
    const count = Object.values(document.scene.parameters).reduce((total, item) => total + item.expression.length, 0) + Object.values(document.scene.nodes).reduce((total, node) => total + Object.values((node as ParametricBoxNode).dimensions).reduce((sum, expression) => sum + expression.length, 0), 0);
    expect(count).toBe(2048); expect(SCENE_PARAMETER_LIMITS.steps).toBe(2048); expect(Object.keys(evaluatePrototype(document).geometries)).toHaveLength(64);
    expect(() => validateDocument(document)).not.toThrow();
    unchangedOnFailure(document, [{ type: 'setParameter', id: id(1), parameter: { name: 'p1', expression: sumExpression(document.scene.parameters[id(1)]!.expression.length + 2) } }], 'budget_exceeded');
    const first = document.scene.nodes[id(201)] as ParametricBoxNode;
    first.dimensions.width = sumExpression(first.dimensions.width.length + 2); expectCode(() => evaluatePrototype(document), 'budget_exceeded');
  });
  it('continues to enforce the CBOR snapshot byte budget for v2', () => {
    const document = fixture();
    // Legal material names occupy the existing map budget without fake assets.
    for (let index = 1000; index < 2800; index++) document.scene.materials[id(index)] = { name: '界'.repeat(256), type: 'standard', baseColor: '#FFFFFF', roughness: 0.5, metalness: 0 };
    expect(encodeSceneValue(document).byteLength).toBeGreaterThan(1024 * 1024);
    expectCode(() => validateDocument(document), 'budget_exceeded');
  });
});

describe('Tagged schema matching remains exact', () => {
  const tagged = { type: 'object', required: ['type'], properties: { type: { const: 'literal' } } };
  it('rejects overlapping oneOf variants while preserving anyOf and untagged schemas', () => {
    expect(() => validateSchema({ type: 'literal' }, { oneOf: [tagged, tagged] })).toThrow();
    expect(() => validateSchema({ type: 'literal' }, { anyOf: [tagged, tagged] })).not.toThrow();
    expect(() => validateSchema({ type: 'literal' }, { oneOf: [tagged, { type: 'object' }] })).toThrow();
    expect(() => validateSchema('text', { oneOf: [{ type: 'number' }, { type: 'string' }] })).not.toThrow();
    expect(() => validateSchema({ type: 'unknown' }, { oneOf: [tagged] })).toThrow();
    expect(() => validateSchema({}, { oneOf: [tagged] })).toThrow();
  });
});
