import { describe, expect, it } from 'vitest';
import { applyOperations, createAssetImport, createEmptyDocument, createEmptySpaceDocument, encodeSnapshot, exportSceneStl, identityTransform, prepareSceneGlb, SceneError, MESH_EXPORT_LIMITS, type Geometry, type SceneDocument, type SceneNode, type Vec3 } from '@societas/scene-core';
import { auditExportMesh } from '../../src/mesh-export-audit.js';
import { MeshExportBudget } from '../../src/mesh-export-budget.js';
import { enclosureFixture } from './boolean-fixtures.js';
import { assemblyFixture, assemblyIds } from './assembly-fixtures.js';
import { mechanismFixture, mechanismIds, radians } from './mechanism-fixtures.js';
import { componentFixture, componentIds } from './component-fixtures.js';
import { triangleFixture } from '../glb-fixtures.js';
import { sketchFixture, extrusion, length, rectangle, sid } from './sketch-fixtures.js';

const id = (n: number): string => `ae000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type Primitive = Extract<SceneNode, { kind: 'primitive' }>;
const cube: Geometry = { type: 'box', width: 0.01, height: 0.02, depth: 0.03 };
function node(geometry: Geometry = cube, position: Vec3 = [0, 0, 0]): Primitive { return { kind: 'primitive', name: 'Physical solid', materialId: id(100), parentId: null, order: 0, visible: true, locked: false, geometry, transform: { ...identityTransform(), position } }; }
function scene(...nodes: SceneNode[]): SceneDocument {
  const document = createEmptyDocument(); document.scene.materials[id(100)] = { name: 'Matte', type: 'standard', baseColor: '#2563EB', roughness: 0.6, metalness: 0.2 };
  nodes.forEach((value, i) => { document.scene.nodes[id(i + 1)] = value; }); return document;
}
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => v - b[i]!) as Vec3;
const dot = (a: Vec3, b: Vec3): number => a.reduce((sum, v, i) => sum + v * b[i]!, 0);
function vector(actual: Vec3, expected: Vec3, digits = 7): void { actual.forEach((value, axis) => expect(value).toBeCloseTo(expected[axis]!, digits)); }
function decoded(bytes: Uint8Array) {
  // Independent byte reader, including face normals, record size and reserved bytes.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), count = view.getUint32(80, true), triangles: [Vec3, Vec3, Vec3][] = [];
  expect(bytes.byteLength).toBe(84 + count * 50);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]; let volume = 0;
  let origin: Vec3 | undefined;
  for (let i = 0; i < count; i++) {
    const offset = 84 + 50 * i, read = (at: number): Vec3 => [0, 1, 2].map(axis => view.getFloat32(at + 4 * axis, true)) as Vec3;
    const normal = read(offset), triangle = [read(offset + 12), read(offset + 24), read(offset + 36)] as [Vec3, Vec3, Vec3], [a, b, c] = triangle;
    const actual = cross(minus(b, a), minus(c, a)), length = Math.hypot(...actual);
    expect(length).toBeGreaterThan(0); vector(normal, actual.map(value => value / length) as Vec3, 6);
    expect(view.getUint16(offset + 48, true)).toBe(0); triangles.push(triangle); origin ??= a;
    volume += dot(minus(a, origin), cross(minus(b, origin), minus(c, origin))) / 6;
    for (const point of triangle) for (let axis = 0; axis < 3; axis++) { min[axis] = Math.min(min[axis]!, point[axis]!); max[axis] = Math.max(max[axis]!, point[axis]!); }
  }
  return { count, min, max, volume, triangles };
}
function inside(point: Vec3, triangles: [Vec3, Vec3, Vec3][]): boolean {
  // Solid-angle containment from final file coordinates; no Scene evaluator.
  let angle = 0;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.map(vertex => minus(vertex, point)) as [Vec3, Vec3, Vec3];
    const aa = Math.hypot(...a), bb = Math.hypot(...b), cc = Math.hypot(...c);
    angle += 2 * Math.atan2(dot(a, cross(b, c)), aa * bb * cc + dot(a, b) * cc + dot(b, c) * aa + dot(c, a) * bb);
  }
  return Math.abs(angle) > 2 * Math.PI;
}

describe('canonical binary STL and GLB mesh preparation', () => {
  it('writes right-handed mm/Z-up faces and preserves its source and buffers', () => {
    const document = scene(node()), before = encodeSnapshot(document), first = exportSceneStl(document), model = decoded(first.bytes);
    expect(model.count).toBe(12); vector(model.min, [-5, -15, -10]); vector(model.max, [5, 15, 10]); expect(model.volume).toBeCloseTo(6000, 8);
    expect(first.report).toMatchObject({ format: 'stl', unit: 'mm', upAxis: 'Z', triangles: 12, certifiedTriangles: 12, certifiedMeshes: 1, uncertifiedNodes: [], sourceApproximation: { maxChordError: 0, volumeErrorBound: 0 } });
    expect(first.report.bounds).toEqual({ min: model.min, max: model.max }); expect(first.bytes).toEqual(exportSceneStl(document).bytes);
    first.bytes.fill(0); expect(decoded(exportSceneStl(document).bytes).volume).toBeCloseTo(6000, 8); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([120, 140])('exports actual Case B at %s mm with independently checked walls, floor and opening', width => {
    const document = enclosureFixture(width), before = encodeSnapshot(document), { bytes, report } = exportSceneStl(document), model = decoded(bytes);
    vector(model.min, [-width / 2, -40, 0]); vector(model.max, [width / 2, 40, 32]);
    expect(model.volume).toBeCloseTo(width * 80 * 32 - (width - 5) * 75 * 29 - 20 * 8 * 2.5, 3);
    for (const p of [[0, 0, 1.5], [width / 2 - 1.25, 0, 16], [11, 38.75, 14], [-11, 38.75, 14], [0, 38.75, 9], [0, 38.75, 19]] as Vec3[]) expect(inside(p, model.triangles)).toBe(true);
    for (const p of [[0, 0, 5], [0, 38.75, 14], [-9, 38.75, 11], [9, 38.75, 17], [0, 0, 33]] as Vec3[]) expect(inside(p, model.triangles)).toBe(false);
    const glb = prepareSceneGlb(document); expect(glb.meshes).toHaveLength(1); vector(glb.report.bounds!.min, [-width / 2000, 0, -0.04]); vector(glb.report.bounds!.max, [width / 2000, 0.032, 0.04]);
    expect(report.sourceApproximation).toEqual({ maxChordError: null, volumeErrorBound: null }); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each<Geometry>([
    { type: 'sphere', radius: 0.01 }, { type: 'cylinder', radiusTop: 0.01, radiusBottom: 0.01, height: 0.02 },
    { type: 'cylinder', radiusTop: 0, radiusBottom: 0.01, height: 0.02 }, { type: 'cylinder', radiusTop: 0.01, radiusBottom: 0, height: 0.02 },
    { type: 'cylinder', radiusTop: 0.005, radiusBottom: 0.01, height: 0.02 },
  ])('certifies canonical curved primitive %j with finite outward normals', shape => {
    const document = scene(node(shape)), prepared = prepareSceneGlb(document), mesh = prepared.meshes[0]!, stl = decoded(exportSceneStl(document).bytes);
    expect(mesh.positions.every(v => Math.fround(v) === v)).toBe(true); expect(mesh.normals).toHaveLength(mesh.positions.length);
    for (let i = 0; i < mesh.normals!.length; i += 3) expect(Math.hypot(...mesh.normals!.slice(i, i + 3))).toBeCloseTo(1, 6);
    expect(stl.volume).toBeGreaterThan(0); expect(mesh.indices.length / 3).toBe(stl.count);
    const analytic = shape.type === 'sphere' ? 4 * Math.PI * 10 ** 3 / 3 : shape.type === 'cylinder' ? Math.PI * (shape.radiusTop ** 2 + shape.radiusTop * shape.radiusBottom + shape.radiusBottom ** 2) * shape.height * 1e9 / 3 : 0;
    expect(stl.volume).toBeLessThan(analytic); expect(stl.volume).toBeGreaterThan(analytic * 0.98);
    expect(prepared.report.sourceApproximation).toEqual({ maxChordError: null, volumeErrorBound: null });
  });
  it('keeps curve caps flat and side normals sloped rather than flattening every face', () => {
    const mesh = prepareSceneGlb(scene(node({ type: 'cylinder', radiusTop: 0.005, radiusBottom: 0.01, height: 0.02 }))).meshes[0]!;
    const first = mesh.normals!.slice(0, 3); expect(first[1]).toBeCloseTo(0.25 / Math.hypot(1, 0.25), 6);
    expect(mesh.normals!.slice(64 * 3, 64 * 3 + 3)).toEqual([0, 1, 0]);
    expect(mesh.positions.slice(0, 3)).toEqual(mesh.positions.slice(65 * 3, 65 * 3 + 3));
  });
  it('applies nested nonuniform TRS before STL quantization, preserving handedness', () => {
    const child = node(); child.parentId = id(2); child.transform.position = [0.01, 0.02, 0.03]; child.transform.scale = [2, 3, 4];
    const group: SceneNode = { kind: 'group', name: 'Parent', parentId: null, order: 0, visible: true, locked: false, transform: { position: [1, 2, 3], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 1, 1] } };
    const document = scene(child, group), model = decoded(exportSceneStl(document).bytes);
    vector(model.min, [950, -3090, 2000], 3); vector(model.max, [1010, -2970, 2040], 3); expect(model.volume).toBeCloseTo(6000 * 48, 3);
    vector(prepareSceneGlb(document).report.bounds!.min, [0.95, 2, 2.97], 6);
  });
  it('retains authored children of an excluded clearance region and hidden subtree semantics', () => {
    const document = createEmptySpaceDocument(); document.scene.materials = scene().scene.materials;
    document.scene.nodes[id(1)] = node(cube, [2, 3, 4]); document.scene.clearanceZones = [id(1)];
    document.scene.nodes[id(2)] = { ...node(cube, [1, 2, 3]), parentId: id(1) };
    const prepared = prepareSceneGlb(document); expect(prepared.meshes.map(m => m.nodeId)).toEqual([id(2)]); vector(prepared.report.bounds!.min, [2.995, 4.99, 6.985]);
    const model = decoded(exportSceneStl(document).bytes); vector(model.min, [2995, -7015, 4990], 3);
    document.scene.nodes[id(1)]!.visible = false; expect(prepareSceneGlb(document).meshes).toEqual([]); expect(() => exportSceneStl(document)).toThrow(/at least one/);
  });
  it('returns stable component source/part mapping without exposing hidden definitions', () => {
    const document = componentFixture(), before = encodeSnapshot(document), prepared = prepareSceneGlb(document);
    expect(prepared.meshes.map(m => [m.nodeId, m.sourceId, m.partIndex])).toEqual([
      [componentIds.first, componentIds.base, 0], [componentIds.first, componentIds.upright, 1],
      [componentIds.second, componentIds.base, 0], [componentIds.second, componentIds.upright, 1],
    ]);
    prepared.meshes[0]!.positions.fill(123); expect(prepareSceneGlb(document).meshes[0]!.positions).not.toContain(123); expect(encodeSnapshot(document)).toEqual(before);
    // The two parts touch; their component relationship is not an implicit union.
    expect(() => exportSceneStl(document)).toThrow(SceneError);
  });
  it.each([-0.04, 0, 0.04])('exports the actual driven slider pose q=%s with its hollow sleeve', q => {
    const document = assemblyFixture({ q }), before = encodeSnapshot(document), prepared = prepareSceneGlb(document), model = decoded(exportSceneStl(document).bytes);
    expect(prepared.meshes.map(m => m.nodeId)).toEqual([assemblyIds.rail, assemblyIds.sleeve]);
    expect(model.volume).toBeCloseTo(120 * 10 * 10 + 20 * (14 * 14 - 10.4 * 10.4), 2);
    const sleeve = model.triangles.slice(12).flat();
    expect(Math.min(...sleeve.map(p => p[0]))).toBeCloseTo(q * 1000 - 10, 4); expect(Math.max(...sleeve.map(p => p[0]))).toBeCloseTo(q * 1000 + 10, 4);
    vector(model.min, [-60, -7, -2], 4); vector(model.max, [60, 7, 12], 4); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('exports the driven hinge using actual local TRS while leaving the stored pose unchanged', () => {
    const document = mechanismFixture({ q: radians(90) }), before = encodeSnapshot(document);
    document.scene.nodes[mechanismIds.base]!.visible = false;
    const prepared = prepareSceneGlb(document); expect(prepared.meshes).toHaveLength(1);
    vector(prepared.report.bounds!.min, [-0.02, 0, -0.001]); vector(prepared.report.bounds!.max, [0.02, 0.1, 0.001]);
    document.scene.nodes[mechanismIds.base]!.visible = true; expect(encodeSnapshot(document)).toEqual(before);
  });
  it('preserves open visual planes/assets in GLB and refuses to omit them from STL', async () => {
    let document = scene(node({ type: 'plane', width: 1, height: 2 }));
    const imported = await createAssetImport(triangleFixture().bytes, 'Open triangle'); document = applyOperations(document, [imported.operation]).document;
    // Export is also valid for a local pending asset; saving it still requires Canvas resource reference upload.
    const before = structuredClone(document), prepared = prepareSceneGlb(document);
    expect(prepared.meshes).toEqual([]); expect(prepared.report.triangles).toBe(3); expect(prepared.report.uncertifiedNodes).toHaveLength(2); expect(prepared.report.bounds).toBeNull();
    expect(() => exportSceneStl(document)).toThrow(/open surface/); document.scene.nodes[id(1)]!.visible = false;
    expect(() => exportSceneStl(document)).toThrow(/External asset/); document.scene.nodes[id(1)]!.visible = true; expect(document).toEqual(before);
  });
  it('rejects STL Float32 collapse at a large origin without imposing world Float32 on GLB', () => {
    const document = scene(node({ type: 'box', width: 1e-5, height: 1e-5, depth: 1e-5 }, [1000, 0, 0])), before = encodeSnapshot(document);
    expect(() => exportSceneStl(document)).toThrow(SceneError); expect(prepareSceneGlb(document).meshes).toHaveLength(1); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([0, 0.005, 0.01])('rejects duplicated, intersecting or touching STL parts at x=%s but retains separate GLB objects', x => {
    const box: Geometry = { type: 'box', width: 0.01, height: 0.01, depth: 0.01 }, document = scene(node(box), node(box, [x, 0, 0])), before = encodeSnapshot(document);
    expect(() => exportSceneStl(document)).toThrow(SceneError); expect(prepareSceneGlb(document).meshes).toHaveLength(2); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('rejects shells hidden inside a solid and gaps that collapse only after final STL quantization', () => {
    expect(() => exportSceneStl(scene(node({ type: 'box', width: 1, height: 1, depth: 1 }), node()))).toThrow(SceneError);
    const tiny: Geometry = { type: 'box', width: 0.001, height: 0.001, depth: 0.001 }, document = scene(node(tiny, [1000, 0, 0]), node(tiny, [1000.0010000001, 0, 0]));
    expect(prepareSceneGlb(document).meshes).toHaveLength(2); expect(() => exportSceneStl(document)).toThrow(SceneError);
  });
  it('rejects empty/invalid sources, oversized work and illegal overrides without source mutation', () => {
    expect(() => exportSceneStl(createEmptyDocument())).toThrow(/at least one/); expect(prepareSceneGlb(createEmptyDocument()).report.bounds).toBeNull();
    const document = scene(node()), before = encodeSnapshot(document);
    for (const run of [exportSceneStl, prepareSceneGlb]) {
      expect(() => run(document, { work: 100 })).toThrow(/budget|limit/i); expect(() => run(document, { allocations: 0 })).toThrow(/limit/);
      expect(() => run(document, { work: MESH_EXPORT_LIMITS.work + 1 })).toThrow(/Invalid/);
    }
    expect(encodeSnapshot(document)).toEqual(before);
    const invalid = structuredClone(document); (invalid.scene.nodes[id(1)] as Primitive).geometry = { type: 'box', width: NaN, height: 1, depth: 1 }; expect(() => exportSceneStl(invalid)).toThrow(SceneError);
  });
  it('bounds actual expanded mesh exports before binary output is allocated', () => {
    const document = scene(...Array.from({ length: 209 }, (_, i) => node({ type: 'sphere', radius: 0.001 }, [i * 0.01, 0, 0]))), before = structuredClone(document);
    expect(() => exportSceneStl(document)).toThrow(/triangle|limit/i); expect(document).toEqual(before);
  });
  it('charges shared work on cached local meshes and every placement', () => {
    const document = scene(...Array.from({ length: 16 }, (_, i) => node({ type: 'sphere', radius: 0.01 }, [i * 0.03, 0, 0]))), before = encodeSnapshot(document);
    const prepared = prepareSceneGlb(document); expect(prepared.meshes).toHaveLength(16);
    expect(() => prepareSceneGlb(document, { work: prepared.report.budget.work - 1 })).toThrow(/shared work limit/); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('still rejects distinct costly meshes at the shared work limit without changing their source', () => {
    const document = scene(...Array.from({ length: 16 }, (_, i) => node({ type: 'sphere', radius: 0.01 + i * 0.0001 }, [i * 0.03, 0, 0]))), before = encodeSnapshot(document);
    expect(() => prepareSceneGlb(document)).toThrow(/shared work limit/); expect(encodeSnapshot(document)).toEqual(before);
  });
  it('exports all 20 shared-sketch plates with complete local certificates under the unchanged budget', () => {
    const document = sketchFixture(); document.scene.nodes = {};
    document.scene.parameters[sid(500)] = { name: 'Depth', expression: length(10) };
    for (let i = 0; i < 20; i++) document.scene.nodes[sid(200 + i)] = {
      ...extrusion(), name: `extrusion-${i}`, order: i, height: [{ type: 'parameter', id: sid(500) }],
      transform: { ...identityTransform(), position: [(i % 4) * 0.1, Math.floor(i / 4) * 0.06, 0] },
    };
    const before = encodeSnapshot(document), prepared = prepareSceneGlb(document);
    expect(prepared.report).toMatchObject({ certifiedMeshes: 20, certifiedTriangles: 20_800, triangles: 20_800, uncertifiedNodes: [] });
    expect(prepared.meshes).toHaveLength(20); expect(prepared.report.budget.work).toBeLessThan(MESH_EXPORT_LIMITS.work);
    expect(prepared.report.budget.allocations).toBeLessThan(MESH_EXPORT_LIMITS.allocations);
    vector(prepared.report.bounds!.min, [0, 0, 0]); vector(prepared.report.bounds!.max, [0.38, 0.28, 0.01]);
    prepared.meshes[0]!.positions.fill(123); expect(prepared.meshes[1]!.positions).not.toContain(123); expect(encodeSnapshot(document)).toEqual(before);
  });
  it.each([false, true])('rejects a known source-error overflow even after an unknown bound: %s', precedingUnknown => {
    const document = sketchFixture(rectangle(false));
    if (precedingUnknown) document.scene.nodes = { [sid(300)]: { ...node({ type: 'sphere', radius: 0.01 }), materialId: sid(900) }, ...document.scene.nodes };
    // Every authored scale is a finite safe integer. The actual world mesh and
    // its volume remain finite, but its 1e103 scale determinant overflows.
    for (let i = 0; i < 7; i++) {
      const scale = i < 6 ? 1e15 : 1e13;
      document.scene.nodes[sid(1000 + i)] = { kind: 'group', name: `Scale ${i}`, parentId: i ? sid(999 + i) : null, order: i, visible: true, locked: false, transform: { ...identityTransform(), scale: [scale, scale, scale] } };
    }
    document.scene.nodes[sid(200)]!.parentId = sid(1006);
    const before = encodeSnapshot(document);
    expect(() => prepareSceneGlb(document)).toThrow(expect.objectContaining({ code: 'export_precision', message: expect.stringContaining('Source approximation error bound is not finite') }));
    expect(encodeSnapshot(document)).toEqual(before);
  });
});

describe('final mesh audit failure boundaries', () => {
  const mesh = () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] });
  it.each(['missing', 'duplicate', 'flipped', 'nonfinite', 'collapsed', 'index'] as const)('rejects %s final data instead of returning a certificate', kind => {
    const source = mesh(), output = structuredClone(source);
    if (kind === 'missing') output.indices.splice(0, 3);
    if (kind === 'duplicate') output.indices.push(...output.indices.slice(0, 3));
    if (kind === 'flipped') [output.indices[1], output.indices[2]] = [output.indices[2]!, output.indices[1]!];
    if (kind === 'nonfinite') output.positions[0] = NaN;
    if (kind === 'collapsed') output.positions.splice(3, 3, 0, 0, 0);
    if (kind === 'index') output.indices[0] = 100;
    const before = structuredClone(output);
    expect(() => auditExportMesh(source.positions, output.positions, output.indices, 'mm', new MeshExportBudget())).toThrow(SceneError); expect(output).toEqual(before);
  });
  it('rejects excessive displacement even when both endpoint meshes remain valid', () => {
    const source = mesh(), shifted = source.positions.map((value, i) => value + (i % 3 === 0 ? 0.01 : 0));
    expect(() => auditExportMesh(source.positions, shifted, source.indices, 'm', new MeshExportBudget())).toThrow(/Float32 error/);
  });
  it('checks encoded self-intersections rather than relying on edge incidence or signed volume', () => {
    const positions = [1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
    const indices = [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 1, 0, 5, 2, 1, 5, 3, 2, 5, 0, 3, 5];
    expect(auditExportMesh(positions, positions, indices, 'm', new MeshExportBudget()).volumeDelta).toBe(0);
    const encoded = [...positions]; encoded.splice(15, 3, 2, 0, 0.5);
    expect(() => auditExportMesh(positions, encoded, indices, 'm', new MeshExportBudget())).toThrow(/common vertex|intersect|cross/);
  });
});
