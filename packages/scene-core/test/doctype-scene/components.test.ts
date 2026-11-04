import { describe, expect, it } from 'vitest';
import { applyOperations, cloneDocument, componentDependents, componentTriangleCount, compileArray, createAssetImport, createEmptyBooleanDocument, createEmptyConstraintDocument, createEmptyDocument, createEmptyPrototypeDocument, createEmptyRevolveDocument, createEmptySketchDocument, decodeSnapshot, encodeSnapshot, evaluateSceneGeometry, identityTransform, measureScene, migrateToBoolean, migrateToComponent, nodeBounds, parameterDependents, resolveComponentParts, SCENE_COMPONENT_LIMITS, SceneError, SceneHistory, sketchDependents, validateDocument, validateComponentOperations, type ComponentDocument, type ComponentInstanceNode, type SceneDocument, type SceneOperation } from '@societas/scene-core';
import { resourceFixture, isResourceFixture } from '../resource-fixture.js';
import { cid, componentFixture, componentIds as ids, componentInstance, componentMm as mm } from './component-fixtures.js';
import { booleanBox, booleanFixture, booleanIds, booleanNode } from './boolean-fixtures.js';
import { constrainedPlateFixture, constraintIds } from './constraint-fixtures.js';
import { point, sid } from './sketch-fixtures.js';
import { revolveFixture } from './revolve-fixtures.js';
import { triangleFixture } from '../glb-fixtures.js';

function edit(document: SceneDocument, operations: SceneOperation[]): ComponentDocument { return applyOperations(document, operations).document as ComponentDocument; }
function width(value: number): SceneOperation { return { type: 'setParameter', id: ids.width, parameter: { name: 'width', expression: mm(value) } }; }
function volumes(document: ComponentDocument): number[] { const evaluation = evaluateSceneGeometry(document); return [ids.first, ids.second].map(id => evaluation.volumes[id]! * 1e9); }
function rejects(document: SceneDocument, operations: SceneOperation[], code: string): void {
  const before = encodeSnapshot(document); let error: unknown;
  try { applyOperations(document, operations); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(SceneError); expect((error as SceneError).code).toBe(code); expect(encodeSnapshot(document)).toEqual(before);
}

describe('source component definitions and instances', () => {
  it('recomputes both 40 × 40 × 30 mm supports, preserving independent transforms and history', () => {
    const source = componentFixture(), history = new SceneHistory(source);
    volumes(source).forEach(volume => expect(volume).toBeCloseTo(19840, 8));
    for (const id of [ids.first, ids.second]) { const bounds = nodeBounds(source, id)!; expect(bounds.max.map((n, axis) => (n - bounds.min[axis]!) * 1000)).toEqual(expect.arrayContaining([expect.closeTo(40, 5), expect.closeTo(40, 5), expect.closeTo(30, 5)])); }
    const changed = history.apply([width(60)]);
    expect(new Set(changed.changedIds)).toEqual(new Set([ids.base, ids.upright, ids.first, ids.second]));
    volumes(changed.document as ComponentDocument).forEach(volume => expect(volume).toBeCloseTo(29760, 8));
    const moved = history.apply([{ type: 'translate', id: ids.second, delta: [0.04, 0, 0], space: 'world' }]);
    expect(moved.changedIds).toEqual([ids.second]); expect(moved.document.scene.nodes[ids.first]).toEqual(source.scene.nodes[ids.first]);
    history.undo(); expect(history.undo()).toEqual(source); expect(history.redo()).toEqual(changed.document);
    expect(decodeSnapshot(encodeSnapshot(moved.document))).toEqual(moved.document);
    expect(JSON.stringify(moved.document)).not.toMatch(/positions|indices|componentParts/);
  });
  it('makes one independent source closure and exposes separately editable copied parameters', () => {
    const source = componentFixture(60), baseline = encodeSnapshot(source);
    let independent = edit(source, [{ type: 'setMaterial', ids: [ids.second], patch: { baseColor: '#FF0000' } }, { type: 'makeComponentIndependent', id: ids.second }]);
    const second = independent.scene.nodes[ids.second] as ComponentInstanceNode;
    expect(second.kind).toBe('component-instance'); expect(second.definitionId).not.toBe(ids.definition);
    expect(second.transform).toEqual(source.scene.nodes[ids.second]!.transform); expect(second.materialOverride).toEqual({ baseColor: '#FF0000' });
    const copied = independent.scene.components[second.definitionId]!.nodeIds;
    expect(copied.every(id => !source.scene.nodes[id])).toBe(true);
    for (const [index, id] of copied.entries()) {
      const node = independent.scene.nodes[id]!; expect(node.transform).toEqual(source.scene.nodes[[ids.base, ids.upright][index]!]!.transform);
      expect(independent.scene.nodes[node.parentId!]!.visible).toBe(false); expect(independent.scene.nodes[node.parentId!]!.transform).toEqual(identityTransform());
    }
    independent = edit(independent, [width(80)]); expect(volumes(independent)[0]).toBeCloseTo(39680, 8); expect(volumes(independent)[1]).toBeCloseTo(29760, 8);
    const [copyId, parameter] = Object.entries(independent.scene.parameters).find(([id]) => id !== ids.width)!;
    independent = edit(independent, [{ type: 'setParameter', id: copyId, parameter: { ...parameter, expression: mm(70) } }]);
    expect(volumes(independent)[0]).toBeCloseTo(39680, 8); expect(volumes(independent)[1]).toBeCloseTo(34720, 8);
    independent = edit(independent, [{ type: 'updateSharedMaterial', materialId: ids.material, patch: { roughness: 0.2 } }]);
    expect(resolveComponentParts(independent, ids.first)[0]!.material.roughness).toBe(0.2); expect(resolveComponentParts(independent, ids.second)[0]!.material.roughness).toBe(0.6);
    expect(parameter.name).toBe('width_copy'); expect(encodeSnapshot(source)).toEqual(baseline);
    expect(decodeSnapshot(encodeSnapshot(independent))).toEqual(independent);
  });
  it('merges, replaces and clears instance materials without changing source material', () => {
    const source = componentFixture();
    let document = edit(source, [{ type: 'setMaterial', ids: [ids.first], patch: { baseColor: '#FF0000' } }, { type: 'setMaterial', ids: [ids.first], patch: { roughness: 0.1 } }]);
    expect(resolveComponentParts(document, ids.first).every(part => part.material.baseColor === '#FF0000' && part.material.roughness === 0.1)).toBe(true);
    expect(document.scene.materials).toEqual(source.scene.materials); expect(resolveComponentParts(document, ids.second)[0]!.material.baseColor).toBe('#777777');
    document = edit(document, [{ type: 'setComponentInstance', id: ids.first, definitionId: ids.definition }]);
    expect((document.scene.nodes[ids.first] as ComponentInstanceNode).materialOverride).toEqual({ baseColor: '#FF0000', roughness: 0.1 });
    document = edit(document, [{ type: 'setComponentInstance', id: ids.first, definitionId: ids.definition, materialOverride: { metalness: 1 } }]);
    expect(resolveComponentParts(document, ids.first)[0]!.material.baseColor).toBe('#777777');
    document = edit(document, [{ type: 'setComponentInstance', id: ids.first, definitionId: ids.definition, materialOverride: null }]);
    expect(document.scene.nodes[ids.first]).not.toHaveProperty('materialOverride');
  });
  it('shares immutable geometry only within one evaluation and never freezes source state', () => {
    const source = componentFixture(), before = evaluateSceneGeometry(source);
    const a = resolveComponentParts(source, ids.first, before), b = resolveComponentParts(source, ids.second, before);
    expect(a).toBe(b); expect(Object.isFrozen(a)).toBe(true); expect(Object.isFrozen(a[0]!.geometry)).toBe(true); expect(Object.isFrozen(a[0]!.transform.position)).toBe(true);
    source.scene.parameters[ids.width]!.expression = mm(80); source.scene.nodes[ids.base]!.transform.position[0] = 0.001;
    const after = resolveComponentParts(source, ids.first); expect(after[0]!.geometry).not.toBe(a[0]!.geometry); expect(after[0]!.geometry).toMatchObject({ width: 0.08 }); expect(a[0]!.geometry).toMatchObject({ width: 0.04 });
  });
  it('ignores source visibility and parent world transforms while applying part and instance TRS', () => {
    const source = componentFixture(), baseline = nodeBounds(source, ids.first), group = cid(200);
    const grouped = edit(source, [{ type: 'group', ids: [ids.base, ids.upright], name: 'Sources', id: group }, { type: 'setTransform', id: group, transform: { position: [3, 4, 5], scale: [2, 3, 4] } }]);
    expect(nodeBounds(grouped, ids.first)).toEqual(baseline);
    grouped.scene.nodes[ids.base]!.visible = true; expect(nodeBounds(grouped, ids.first)).toEqual(baseline);
    const rotated = edit(grouped, [{ type: 'setTransform', id: ids.first, transform: { scale: [2, 3, 4], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] } }]);
    const bounds = nodeBounds(rotated, ids.first)!; expect(bounds.min[0]).toBeCloseTo(-0.12, 7); expect(bounds.max[0]).toBeCloseTo(0, 7); expect(bounds.max[1] - bounds.min[1]).toBeCloseTo(0.08, 7); expect(bounds.max[2] - bounds.min[2]).toBeCloseTo(0.12, 7);
  });
  it('supports sphere and cylinder source solids', () => {
    const source = componentFixture();
    source.scene.nodes[ids.base] = { kind: 'primitive', name: 'Sphere', parentId: null, order: 0, visible: false, locked: false, transform: identityTransform(), geometry: { type: 'sphere', radius: 0.01 }, materialId: ids.material };
    const sphere = source.scene.nodes[ids.base]!;
    if (sphere.kind !== 'primitive') throw new Error('fixture');
    source.scene.nodes[ids.upright] = { ...sphere, geometry: { type: 'cylinder', radiusTop: 0.01, radiusBottom: 0, height: 0.03 } };
    expect(resolveComponentParts(source, ids.first).map(part => part.geometry.type)).toEqual(['sphere', 'cylinder']);
    expect(componentTriangleCount(source, ids.first)).toBe(1056);
    expect(evaluateSceneGeometry(source).volumes[ids.first]).toBeCloseTo(4 / 3 * Math.PI * 0.01 ** 3 + Math.PI * 0.03 * 0.01 ** 2 / 3, 15);
  });
  it('evaluates and independently copies generated revolved geometry without persisting a mesh', () => {
    const source = migrateToComponent(revolveFixture());
    source.scene.components[ids.definition] = { name: 'Ring', nodeIds: [sid(200)] }; source.scene.nodes[ids.first] = componentInstance(); source.scene.nodes[ids.second] = componentInstance();
    const original = evaluateSceneGeometry(source), parts = resolveComponentParts(source, ids.first, original);
    expect(parts[0]!.geometry.type).toBe('mesh'); expect(parts[0]!.geometry).toBe(original.geometries[sid(200)]);
    const copied = edit(source, [{ type: 'makeComponentIndependent', id: ids.second }]);
    expect(evaluateSceneGeometry(copied).volumes[ids.second]).toBeCloseTo(original.volumes[ids.first]!, 15);
    const definition = copied.scene.components[(copied.scene.nodes[ids.second] as ComponentInstanceNode).definitionId]!;
    expect(copied.scene.nodes[definition.nodeIds[0]!]!.kind).toBe('revolve'); expect(JSON.stringify(copied)).not.toMatch(/positions|indices/);
  });
  it('reports part-volume sums, counting overlaps per part and applying source scale only', () => {
    const source = componentFixture(); source.scene.nodes[ids.upright] = structuredClone(source.scene.nodes[ids.base]!);
    source.scene.nodes[ids.upright]!.transform.scale = [2, 3, 4]; source.scene.nodes[ids.first]!.transform.scale = [3, 4, 5];
    expect(evaluateSceneGeometry(source).volumes[ids.first]! * 1e9).toBeCloseTo(40 * 8 * 30 * (1 + 24), 8);
  });
  it('propagates source shape and material changes, including hidden locked instances and no-op edits', () => {
    const source = componentFixture(); source.scene.nodes[ids.second]!.visible = false; source.scene.nodes[ids.second]!.locked = true;
    expect(parameterDependents(source, [ids.width])).toEqual([ids.base, ids.upright, ids.first, ids.second]);
    for (const operation of [width(40), { type: 'translate', id: ids.base, delta: [0, 0, 0], space: 'local' }, { type: 'setMaterial', ids: [ids.base], patch: { baseColor: '#777777' } }, { type: 'updateSharedMaterial', materialId: ids.material, patch: { roughness: 0.6 } }] as SceneOperation[]) rejects(source, [operation], 'node_locked');
    const metadata = applyOperations(source, [{ type: 'updateNode', id: ids.base, patch: { name: 'Source renamed', visible: true } }]); expect(metadata.changedIds).toEqual([ids.base]);
    source.scene.nodes[ids.second]!.locked = false;
    const material = applyOperations(source, [{ type: 'setMaterial', ids: [ids.base], patch: { baseColor: '#FF0000' } }]); expect(new Set(material.changedIds)).toEqual(new Set([ids.base, ids.first, ids.second]));
  });
  it('propagates geometry through Boolean dependencies but stops operand material propagation', () => {
    const source = migrateToComponent(booleanFixture()), b = booleanIds;
    source.scene.nodes[b.inner] = booleanBox('Envelope', [mm(100), mm(100), mm(100)]); source.scene.nodes[b.result] = booleanNode([b.outer, b.inner], 'intersect');
    source.scene.components[ids.definition] = { name: 'Intersection', nodeIds: [b.result] }; source.scene.nodes[ids.first] = componentInstance();
    expect(componentDependents(source, [b.inner])).toEqual([ids.first]); expect(componentDependents(source, [b.inner], { includeBoolean: false })).toEqual([]);
    const before = resolveComponentParts(source, ids.first)[0]!.geometry;
    const shifted = applyOperations(source, [{ type: 'translate', id: b.inner, delta: [0.001, 0, 0], space: 'local' }]);
    expect(resolveComponentParts(shifted.document, ids.first)[0]!.geometry).toEqual(before); expect(new Set(shifted.changedIds)).toEqual(new Set([b.inner, b.result, ids.first]));
    source.scene.nodes[ids.first]!.locked = true;
    rejects(source, [{ type: 'translate', id: b.inner, delta: [0, 0, 0], space: 'local' }], 'node_locked');
    expect(applyOperations(source, [{ type: 'setMaterial', ids: [b.inner], patch: { baseColor: '#FF0000' } }]).changedIds).toEqual([b.inner]);
  });
  it('keeps intermediate source impact when a parameter, transform or material returns to its baseline', () => {
    const source = componentFixture(); source.scene.nodes[ids.second]!.visible = false;
    const parameter = applyOperations(source, [width(60), width(40)]);
    expect(parameter.changed).toBe(false); expect(new Set(parameter.changedIds)).toEqual(new Set([ids.base, ids.upright, ids.first, ids.second]));
    const transformed = applyOperations(source, [{ type: 'setTransform', id: ids.base, transform: { position: [0.01, 0.004, 0] } }, { type: 'setTransform', id: ids.base, transform: { position: [0, 0.004, 0] } }]);
    expect(transformed.changed).toBe(false); expect(new Set(transformed.changedIds)).toEqual(new Set([ids.base, ids.first, ids.second]));
    const translated = applyOperations(source, [{ type: 'translate', id: ids.base, delta: [0.125, 0, 0], space: 'local' }, { type: 'translate', id: ids.base, delta: [-0.125, 0, 0], space: 'local' }]);
    expect(new Set(translated.changedIds)).toEqual(new Set([ids.base, ids.first, ids.second]));
    const material = applyOperations(source, [{ type: 'updateSharedMaterial', materialId: ids.material, patch: { baseColor: '#FF0000' } }, { type: 'updateSharedMaterial', materialId: ids.material, patch: { baseColor: '#777777' } }]);
    expect(material.changed).toBe(false); expect(new Set(material.changedIds)).toEqual(new Set([ids.base, ids.upright, ids.first, ids.second]));
    expect(applyOperations(source, [width(40)]).changedIds).toEqual([ids.base, ids.upright, ids.first, ids.second]);
  });
  it('rejects missing and nested definitions and pins unused sources', () => {
    const source = componentFixture();
    rejects(source, [{ type: 'setComponent', id: ids.definition, component: { name: 'Missing', nodeIds: [cid(999)] } }], 'unsupported_component_source');
    rejects(source, [{ type: 'setComponent', id: ids.definition, component: { name: 'Nested', nodeIds: [ids.first] } }], 'unsupported_component_source');
    rejects(source, [{ type: 'deleteComponent', id: ids.definition }], 'component_in_use');
    rejects(source, [{ type: 'delete', ids: [ids.base] }], 'component_source_in_use');
    const unused = edit(source, [{ type: 'delete', ids: [ids.first, ids.second] }]); rejects(unused, [{ type: 'delete', ids: [ids.base] }], 'component_source_in_use');
    const removed = edit(unused, [{ type: 'deleteComponent', id: ids.definition }]);
    rejects(removed, [{ type: 'setComponent', id: ids.definition, component: source.scene.components[ids.definition]! }], 'identity_reused');
    expect(() => validateComponentOperations([{ type: 'setComponent', id: cid(900), component: { name: 'Repeated', nodeIds: [ids.base, ids.base] } }])).toThrow();
  });
  it('rejects unsupported source kinds, mismatched frames and retired definition identities', () => {
    const source = componentFixture(), group = cid(200), plane = cid(201);
    source.scene.nodes[group] = { kind: 'group', name: 'Group', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() };
    source.scene.nodes[plane] = { kind: 'primitive', name: 'Plane', geometry: { type: 'plane', width: 1, height: 1 }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() };
    for (const id of [group, plane]) rejects(source, [{ type: 'setComponent', id: ids.definition, component: { name: 'Invalid', nodeIds: [id] } }], 'unsupported_component_source');
    const mixed = cloneDocument(source) as ComponentDocument; mixed.scene.nodes[ids.base]!.parentId = group;
    expect(() => validateDocument(mixed)).toThrow(/same parent/);
    const retired = cloneDocument(source) as ComponentDocument; retired.scene.retiredComponentIds.push(ids.definition); expect(() => validateDocument(retired)).toThrow(/retired/);
    rejects(source, [{ type: 'setComponentInstance', id: ids.first, definitionId: cid(999) }], 'missing_component');
  });
  it('creates definitions and instances together and guards independent-copy permissions and budgets', () => {
    const source = componentFixture(), nextDefinition = cid(400), instance = cid(401);
    const changed = edit(source, [{ type: 'setComponent', id: nextDefinition, component: { name: 'Base', nodeIds: [ids.base] } }, { type: 'createNode', id: instance, node: componentInstance(nextDefinition) }]);
    const evaluated = evaluateSceneGeometry(changed); expect(resolveComponentParts(changed, instance, evaluated)[0]!.geometry).toBe(resolveComponentParts(changed, ids.first, evaluated)[0]!.geometry);
    expect(() => applyOperations(source, [{ type: 'makeComponentIndependent', id: ids.first }], { readOnly: true })).toThrow(/read-only/);
    source.scene.nodes[ids.first]!.locked = true; rejects(source, [{ type: 'makeComponentIndependent', id: ids.first }], 'node_locked'); source.scene.nodes[ids.first]!.locked = false;
    for (let index = 1; index < SCENE_COMPONENT_LIMITS.definitions; index++) source.scene.components[cid(500 + index)] = { name: 'Reusable', nodeIds: [ids.base] };
    rejects(source, [{ type: 'makeComponentIndependent', id: ids.first }], 'budget_exceeded');
  });
  it('rejects double transforms and partial source regrouping, allowing one outer-group transform', () => {
    const source = componentFixture(), group = cid(200);
    rejects(source, [{ type: 'translate', id: ids.base, delta: [0.001, 0, 0], space: 'local' }, { type: 'translate', id: ids.first, delta: [0.001, 0, 0], space: 'local' }], 'component_double_transform');
    rejects(source, [{ type: 'group', ids: [ids.base], id: group, name: 'Partial' }], 'component_reparent');
    rejects(source, [{ type: 'duplicate', ids: [ids.base, ids.first], worldOffset: [0.01, 0, 0] }], 'component_double_transform');
    const grouped = edit(source, [{ type: 'group', ids: [ids.base, ids.upright, ids.first, ids.second], id: group, name: 'Assembly' }]);
    const moved = edit(grouped, [{ type: 'translate', id: group, delta: [1, 0, 0], space: 'world' }]);
    expect(nodeBounds(moved, ids.first)!.min[0]).toBeCloseTo(nodeBounds(source, ids.first)!.min[0] + 1, 6); expect(volumes(moved)).toEqual(volumes(source));
    rejects(grouped, [{ type: 'reparent', ids: [ids.base], parentId: null }], 'component_reparent');
  });
  it('duplicates and arrays instances with a shared definition and unchanged source count', () => {
    const source = componentFixture(), array = edit(source, compileArray(source, [ids.first], { axes: [0, 2], counts: [3, 2], spacing: [0.1, 0.1] }));
    expect(Object.keys(array.scene.nodes)).toHaveLength(9); expect(Object.keys(array.scene.components)).toEqual([ids.definition]);
    expect(measureScene(array).triangles).toBe(7 * 24); expect(Object.values(array.scene.nodes).filter(node => node.kind === 'parametric-box')).toHaveLength(2);
  });
  it('counts hidden instance expansion before allocations and triangle work', () => {
    const source = componentFixture();
    for (let index = 0; index < SCENE_COMPONENT_LIMITS.instances; index++) source.scene.nodes[cid(1000 + index)] = { ...componentInstance(), visible: false };
    expect(() => validateDocument(source)).toThrow(/Component instances/);
    const expanded = componentFixture(); expanded.scene.components[ids.definition]!.nodeIds = [];
    for (let index = 0; index < 32; index++) { const id = cid(500 + index); expanded.scene.nodes[id] = { kind: 'primitive', name: 'Part', geometry: { type: 'box', width: 1, height: 1, depth: 1 }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() }; expanded.scene.components[ids.definition]!.nodeIds.push(id); }
    expect(() => compileArray(expanded, [ids.first], { axes: [0, 1], counts: [33, 1], spacing: [1, 0] })).toThrow(/expansion/);
    for (let index = 0; index < 31; index++) expanded.scene.nodes[cid(1000 + index)] = { ...componentInstance(), visible: false };
    expect(() => validateDocument(expanded)).toThrow(/expandedParts/);
    const triangles = componentFixture(); triangles.scene.nodes[ids.base] = { kind: 'primitive', name: 'Sphere', geometry: { type: 'sphere', radius: 1 }, materialId: ids.material, parentId: null, order: 0, visible: false, locked: false, transform: identityTransform() };
    for (let index = 0; index < 210; index++) triangles.scene.nodes[cid(1000 + index)] = { ...componentInstance(), visible: false };
    expect(() => validateDocument(triangles)).toThrow(/triangles/);
  });
  it('clones transitive parameters, sketches, constraints, construction and Boolean closure', () => {
    const source = migrateToComponent(constrainedPlateFixture()), c = constraintIds, b = booleanIds, derived = cid(400);
    // A rectangular constrained extrusion keeps two independent Boolean
    // evaluations inside the kernel budget; circular CSG has separate limits.
    delete source.scene.sketches[c.sketch]!.primitives[sid(5)]; source.scene.sketches[c.sketch]!.holes = [];
    delete source.scene.sketchConstraints[c.sketch]!.constraints[c.midpoint]; delete source.scene.sketchConstraints[c.sketch]!.constraints[c.radius];
    source.scene.parameters[derived] = { name: 'width_driver', expression: mm(80) }; source.scene.parameters[c.width]!.expression = [{ type: 'parameter', id: derived }];
    source.scene.sketchConstraints[c.sketch]!.constructionLines[sid(5000)] = { start: point(0, 0), end: point(0, 10) };
    source.scene.sketchConstraints[c.sketch]!.constraints[sid(5001)] = { type: 'vertical', lineId: sid(5000) };
    source.scene.materials[b.material] = { ...source.scene.materials[c.material]! };
    source.scene.nodes[b.inner] = booleanBox('Envelope', [mm(400), mm(400), mm(400)]);
    source.scene.nodes[b.result] = booleanNode([c.node, b.inner], 'intersect');
    source.scene.components[ids.definition] = { name: 'Constrained plate', nodeIds: [b.result] }; source.scene.nodes[ids.first] = componentInstance(); source.scene.nodes[ids.second] = componentInstance();
    const original = encodeSnapshot(source), expected = evaluateSceneGeometry(source).volumes[ids.first]!;
    let independent = edit(source, [{ type: 'makeComponentIndependent', id: ids.second }]);
    expect(evaluateSceneGeometry(independent).volumes[ids.second]).toBeCloseTo(expected, 14);
    expect(Object.keys(independent.scene.parameters)).toHaveLength(4); expect(Object.keys(independent.scene.sketches)).toHaveLength(2);
    const copySketchId = Object.keys(independent.scene.sketches).find(id => id !== c.sketch)!;
    const system = independent.scene.sketchConstraints[copySketchId]!; expect(Object.keys(system.constructionLines)).toHaveLength(1); expect(system.constructionLines[sid(5000)]).toBeUndefined();
    expect(Object.keys(independent.scene.sketches[copySketchId]!.primitives).some(id => Object.hasOwn(source.scene.sketches[c.sketch]!.primitives, id))).toBe(false);
    expect(sketchDependents(independent, [copySketchId])).toContain(ids.second); expect(sketchDependents(independent, [copySketchId])).not.toContain(ids.first);
    independent = edit(independent, [{ type: 'setParameter', id: derived, parameter: { name: 'width_driver', expression: mm(100) } }]);
    const evaluated = evaluateSceneGeometry(independent); expect(evaluated.volumes[ids.first]).toBeGreaterThan(expected); expect(evaluated.volumes[ids.second]).toBeCloseTo(expected, 14);
    const copiedDriver = Object.entries(independent.scene.parameters).find(([, parameter]) => parameter.name === 'width_driver_copy')!;
    independent = edit(independent, [{ type: 'setParameter', id: copiedDriver[0], parameter: { ...copiedDriver[1], expression: mm(90) } }]);
    expect(evaluateSceneGeometry(independent).volumes[ids.second]).toBeGreaterThan(expected); expect(encodeSnapshot(source)).toEqual(original);
    expect(decodeSnapshot(encodeSnapshot(independent))).toEqual(independent);
  });
  it('migrates v1–v6 preserving genuine Canvas resource reference atoms, identities and the original bytes', async () => {
    const bytes = triangleFixture().bytes, imported = await createAssetImport(bytes, 'triangle'); imported.operation.asset.blob = resourceFixture(imported.operation.asset.sha256, imported.operation.asset.byteLength);
    for (const empty of [createEmptyDocument(), createEmptyPrototypeDocument(), createEmptySketchDocument(), createEmptyRevolveDocument(), createEmptyConstraintDocument(), createEmptyBooleanDocument()]) {
      empty.scene.retiredNodeIds.push(cid(9000));
      if (empty.version !== 1) empty.scene.retiredParameterIds.push(cid(9001));
      if (empty.version !== 1 && empty.version !== 2) empty.scene.retiredSketchIds.push(cid(9002));
      const source = applyOperations(empty, [imported.operation]).document, baseline = encodeSnapshot(source), copy = migrateToComponent(source);
      expect(copy.scene.assets).toEqual(source.scene.assets); expect(copy.scene.retiredNodeIds).toEqual(source.scene.retiredNodeIds); expect(isResourceFixture(copy.scene.assets[imported.assetId]!.blob)).toBe(true);
      expect(decodeSnapshot(encodeSnapshot(copy))).toEqual(copy); expect(copy.scene.components).toEqual({}); copy.scene.nodes[imported.instanceId]!.name = 'Copy'; expect(encodeSnapshot(source)).toEqual(baseline);
    }
    expect(() => migrateToComponent(componentFixture())).toThrow(/already uses/); expect(() => migrateToBoolean(componentFixture())).toThrow();
  });
});
