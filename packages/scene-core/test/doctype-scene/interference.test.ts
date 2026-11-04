import { describe, expect, it } from 'vitest';
import { analyzeInterference, cloneDocument, createEmptyDocument, identityTransform, validateDocument, type SceneNode, type SceneDocument, type Vec3 } from '@societas/scene-core';
import { assemblyFixture, assemblyIds as ids, aid } from './assembly-fixtures.js';
import { mechanismFixture, mechanismIds } from './mechanism-fixtures.js';
import { InterferenceBudget } from '../../src/interference-budget.js';
import { boxMesh, closestTriangle, createMesh, meshPair, type Bounds } from '../../src/interference-mesh.js';
import { boxSweep, certifyExpression } from '../../src/interference-boxes.js';
import { createBooleanBudget } from '../../src/boolean-kernel.js';
import { validateDocumentGeometry } from '../../src/document.js';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const obstacle = aid(60), material = aid(100);
type PrimitiveNode = Extract<SceneNode, { kind: 'primitive' }>;
function box(name: string, size: Vec3, position: Vec3): PrimitiveNode {
  return { kind: 'primitive', name, parentId: null, order: 0, visible: true, locked: false, materialId: material, geometry: { type: 'box', width: size[0], height: size[1], depth: size[2] }, transform: { ...identityTransform(), position } };
}
function slider(q = 0) {
  const document = assemblyFixture({ q }); document.scene.nodes[obstacle] = box('Obstacle', [0.004, 0.002, 0.006], [0.022, 0.012, 0]); return document;
}
function smallSlider() {
  const document = slider();
  document.scene.nodes[ids.sleeveSource] = box('Moving source', [0.001, 0.001, 0.001], [0, 0, 0]);
  document.scene.nodes[obstacle] = box('Close obstacle', [0.001, 0.001, 0.001], [0.0014000000002, 0, 0]);
  Object.assign(document.scene.joints[ids.joint]!, { min: 0, max: 0.0004, q: 0 });
  return document;
}
function successor(document: ReturnType<typeof smallSlider>, parentOrigin: number, childOrigin: number) {
  const child = aid(62), parentFrame = aid(63), childFrame = aid(64), joint = aid(65);
  document.scene.nodes[child] = { ...structuredClone(document.scene.nodes[ids.sleeve]!), name: 'Successor' };
  document.scene.componentFrames[parentFrame] = { ...structuredClone(document.scene.componentFrames[ids.sleeveFrame]!), name: 'Successor parent frame', origin: [parentOrigin, 0, 0] };
  document.scene.componentFrames[childFrame] = { ...structuredClone(document.scene.componentFrames[ids.sleeveFrame]!), name: 'Successor child frame', origin: [childOrigin, 0, 0] };
  document.scene.joints[joint] = { ...structuredClone(document.scene.joints[ids.joint]!), name: 'Fixed successor coordinate', parent: { instanceId: ids.sleeve, frameId: parentFrame }, child: { instanceId: child, frameId: childFrame }, min: -1, max: 1, q: 0 };
  return child;
}
function boxes(a: PrimitiveNode, b: PrimitiveNode): SceneDocument {
  const document = createEmptyDocument(); document.scene.materials[material] = { name: 'Test', type: 'standard', baseColor: '#777777', roughness: 0.5, metalness: 0 };
  document.scene.nodes[aid(1)] = a; document.scene.nodes[aid(2)] = b; return document;
}
const request = { nodeIds: [ids.rail, ids.sleeve, obstacle], clearance: 0.0001, sweep: { jointId: ids.joint } };
const pair = (report: Awaited<ReturnType<typeof analyzeInterference>>, a: string, b: string) => report.pairs.find(p => p.aId === a && p.bId === b)!;
function mesh(bounds: Bounds, budget: InterferenceBudget) { const data = boxMesh(bounds); return createMesh(data.positions, data.indices, identity, budget); }
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const subtract = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => v - b[i]!) as Vec3;
function convex(points: Vec3[], faces: number[][]) {
  const centroid = points[0]!.map((_, i) => points.reduce((sum, p) => sum + p[i]!, 0) / points.length), indices: number[] = [];
  for (const original of faces) {
    const face = [...original], [a, b, c] = face.map(i => points[i]!), normal = cross(subtract(b!, a!), subtract(c!, a!));
    if (normal.reduce((sum, v, i) => sum + v * (a![i]! - centroid[i]!), 0) < 0) face.reverse();
    for (let i = 1; i < face.length - 1; i++) indices.push(face[0]!, face[i]!, face[i + 1]!);
  }
  return { positions: points.flat(), indices };
}
function rigid(data: { positions: number[]; indices: number[] }, axis: Vec3, angle: number) {
  const unit = axis.map(v => v / Math.hypot(...axis)) as Vec3, c = Math.cos(angle), s = Math.sin(angle), positions: number[] = [];
  for (let i = 0; i < data.positions.length; i += 3) {
    const p = data.positions.slice(i, i + 3) as Vec3, perpendicular = cross(unit, p), dot = unit.reduce((sum, v, j) => sum + v * p[j]!, 0);
    positions.push(...p.map((v, j) => c * v + s * perpendicular[j]! + (1 - c) * dot * unit[j]!));
  }
  return { positions, indices: data.indices };
}
const rotations = [
  { axis: [1, 0, 0] as Vec3, angle: 0 },
  { axis: [1, 2, 3] as Vec3, angle: 0.37 },
  { axis: [-2, 5, 1] as Vec3, angle: 1.13 },
  { axis: [1, -3, 2] as Vec3, angle: 2.71 },
];

describe('read-only interference and certified slider travel', () => {
  it('finds the unsampled Case C interval, real hole clearance and q20 volume without changing input', async () => {
    const document = slider(), before = cloneDocument(document), report = await analyzeInterference(document, request);
    expect(report.limitations).not.toContainEqual(expect.stringContaining('budget_exceeded'));
    const rail = pair(report, ids.rail, ids.sleeve); expect(rail.status).toBe('separated'); expect(rail.distance).toBeCloseTo(0.0002, 12); expect(rail.witness).not.toBeNull();
    expect(rail.clearanceSatisfied).toBe(true); expect(rail.overlapVolume).toBe(0);
    expect(report.sweep).toMatchObject({ method: 'analytic-boxes', status: 'interference' });
    const range = report.sweep!.pairs.find(p => p.aId === ids.sleeve && p.bId === obstacle)!;
    expect(range.penetration).toHaveLength(1); expect(range.penetration[0]!.min).toBeGreaterThan(0.01); expect(range.penetration[0]!.max).toBeLessThan(0.034);
    expect(range.penetration[0]!.min - 0.01).toBeLessThan(1e-10); expect(0.034 - range.penetration[0]!.max).toBeLessThan(1e-10);
    expect(range.penetration[0]).toMatchObject({ includeMin: false, includeMax: false }); expect(range.touching).toHaveLength(2);
    expect(range.unresolved).toHaveLength(2); expect(report.sweep!.unresolved).toEqual(range.unresolved);
    for (const [i, q] of [0.01, 0.034].entries()) { expect(range.unresolved[i]!.min).toBeLessThan(q); expect(range.unresolved[i]!.max).toBeGreaterThan(q); expect(range.unresolved[i]!.max - range.unresolved[i]!.min).toBeLessThan(1e-10); }
    const inside = await analyzeInterference(slider(0.02), { nodeIds: [ids.sleeve, obstacle] });
    expect(inside.pairs[0]).toMatchObject({ status: 'penetrating', distance: 0, clearanceSatisfied: false }); expect(inside.pairs[0]!.overlapVolume! * 1e9).toBeCloseTo(24, 8);
    expect(document).toEqual(before);
  });
  it.each([-0.04, 0, 0.04])('checks q=%s actual meshes without inferring complete safety from samples', async q => {
    const report = await analyzeInterference(slider(q), { nodeIds: [ids.sleeve, obstacle] }); expect(report.pairs[0]!.status).toBe('separated');
  });
  it('distinguishes an exactly represented contact from an indeterminate nominal endpoint', async () => {
    // At nominal q10: .01 + .01 exceeds .022 - .004 / 2 by 3.47e-18 m.
    const nominal = await analyzeInterference(slider(0.01), { nodeIds: [ids.sleeve, obstacle] });
    expect(nominal.pairs[0]).toMatchObject({ status: 'unknown', distance: null, overlapVolume: null, method: 'certified-boxes' });
    expect(nominal.pairs[0]!.reason).toMatch(/positive overlap.*numerical resolution/);
    const exact = await analyzeInterference(slider(0.034), { nodeIds: [ids.sleeve, obstacle] }); expect(exact.pairs[0]).toMatchObject({ status: 'touching', distance: 0, overlapVolume: 0 });
  });
  it('proves clear travel after removing the obstacle and fails a stricter current clearance', async () => {
    const document = slider(); delete document.scene.nodes[obstacle];
    const report = await analyzeInterference(document, { nodeIds: [ids.rail, ids.sleeve], clearance: 0.0003, sweep: { jointId: ids.joint } });
    expect(report.sweep).toMatchObject({ method: 'analytic-boxes', status: 'clear', unresolved: [] }); expect(report.pairs[0]!.clearanceSatisfied).toBe(false);
  });
  it('does not double count overlapping component sources', async () => {
    const document = slider(0.02), duplicate = aid(61); document.scene.nodes[duplicate] = structuredClone(document.scene.nodes[ids.sleeveSource]!);
    document.scene.components[ids.sleeveDefinition]!.nodeIds.push(duplicate);
    const report = await analyzeInterference(document, { nodeIds: [ids.sleeve, obstacle] }); expect(report.pairs[0]!.overlapVolume! * 1e9).toBeCloseTo(24, 8);
  });
  it('applies the Boolean result placement after certifying its local source', async () => {
    const document = slider(); document.scene.nodes[ids.sleeveSource]!.transform.position[0] = 0.02;
    const report = await analyzeInterference(document, { nodeIds: [ids.sleeve, obstacle] });
    expect(report.pairs[0]).toMatchObject({ status: 'penetrating', method: 'certified-boxes' }); expect(report.pairs[0]!.overlapVolume! * 1e9).toBeCloseTo(24, 8);
  });
  it('counts current pose and all 33 allowed samples without an off-by-one exhaustion', async () => {
    const document = mechanismFixture(); document.scene.nodes[mechanismIds.base]!.transform.position = [10, 0, 0];
    // Both selected source boxes are static; the existing revolute joint still selects the sampling path.
    const report = await analyzeInterference(document, { nodeIds: [mechanismIds.baseSource, mechanismIds.lidSource], sweep: { jointId: mechanismIds.joint, samples: 33 } });
    expect(report.budget.poses).toBe(34); expect(report.sweep!.samples).toHaveLength(33); expect(report.sweep!.status).not.toBe('clear');
    expect(report.limitations).not.toContainEqual(expect.stringContaining('budget_exceeded'));
  });
  it('charges temporary storage across all pairs instead of resetting each pair', async () => {
    const document = boxes(box('A', [1, 1, 1], [0, 0, 0]), box('B', [1, 1, 1], [2, 0, 0]));
    const single = await analyzeInterference(document, { nodeIds: [aid(1), aid(2)] });
    document.scene.nodes[aid(3)] = box('C', [1, 1, 1], [4, 0, 0]);
    const capped = await analyzeInterference(document, { nodeIds: [aid(1), aid(2), aid(3)] }, { limits: { allocations: single.budget.allocations } });
    expect(capped.pairs.some(value => value.status === 'unknown')).toBe(true); expect(capped.limitations).toContainEqual(expect.stringMatching(/shared allocations limit/));
  });
  it.each([-1e-14, 1e-14])('does not upgrade a fixed-axis numerical offset %s to clear travel', async offset => {
    const document = slider(); document.scene.nodes[obstacle] = box('Near fixed face', [0.004, 0.002, 0.006], [0, 0.013 + offset, 0]);
    document.scene.components[ids.sleeveDefinition]!.nodeIds = [ids.sleeveOuter];
    for (const selected of [ids.sleeve, ids.sleeveOuter]) {
      const report = await analyzeInterference(document, { nodeIds: [selected, obstacle], sweep: { jointId: ids.joint } });
      expect(report.pairs[0]!.status).toBe('unknown'); expect(report.sweep!.status).toBe('unknown');
      expect(report.sweep!.unresolved).toEqual([{ min: -0.04, max: 0.04, includeMin: true, includeMax: true }]);
    }
  });
  it('uses the existing trusted validator with an optional shared Boolean budget', () => {
    const document = slider(), before = cloneDocument(document), budget = createBooleanBudget();
    expect(validateDocument(document)).toBe(document);
    expect(validateDocumentGeometry(document, budget).evaluation!.geometries[ids.sleeveSource]!.type).toBe('mesh');
    expect(budget.used.work).toBeGreaterThan(0); expect(document).toEqual(before);
    expect(() => validateDocumentGeometry(document, createBooleanBudget({ work: 1 }))).toThrow(/budget/i);
    const invalid = slider(); invalid.scene.nodes[ids.sleeveSource]!.transform.scale = [0, 1, 1];
    expect(() => validateDocumentGeometry(invalid, createBooleanBudget())).toThrow();
  });
  it.each(['frames', 'source', 'ancestor', 'successor'] as const)('rejects continuous false-clear from %s cancellation while retaining the actual penetrating endpoint', async path => {
    const document = smallSlider(); let moving = ids.sleeve;
    if (path === 'frames') {
      document.scene.componentFrames[ids.railFrame]!.origin[0] = 10000;
      document.scene.componentFrames[ids.sleeveFrame]!.origin[0] = 10000;
    } else if (path === 'source' || path === 'ancestor') {
      document.scene.nodes[ids.sleeveSource]!.transform.position[0] = -10000;
      if (path === 'source') document.scene.nodes[ids.rail]!.transform.position[0] = 10000;
      else {
        const group = aid(61);
        document.scene.nodes[group] = { kind: 'group', name: 'Translated fixed root', parentId: null, order: 0, visible: true, locked: false, transform: { ...identityTransform(), position: [10000, 0, 0] } };
        document.scene.nodes[ids.rail]!.parentId = group;
      }
    } else moving = successor(document, 10000, 10000);
    validateDocument(document);
    const request = { nodeIds: [moving, obstacle], sweep: { jointId: ids.joint } }, result = await analyzeInterference(document, request);
    expect(result.pairs[0]!.status).toBe('separated');
    const end = structuredClone(document); end.scene.joints[ids.joint]!.q = 0.0004;
    const endpoint = await analyzeInterference(end, { nodeIds: request.nodeIds });
    // The true evaluated coordinate is (10000+.0004)-10000, which exceeds
    // .0004 by 8.09e-13 m and crosses the nominal 2e-13 m terminal gap.
    expect(endpoint.pairs[0]).toMatchObject({ status: 'penetrating', distance: 0, clearanceSatisfied: false });
    expect(result.sweep).toMatchObject({ status: 'unknown', unresolved: [{ min: 0, max: 0.0004, includeMin: true, includeMax: true }] });
    expect(result.sweep!.reason).toMatch(/continuous assembly precision.*intermediate transform roundoff/i);
  });
  it('does not prove contact safe when two moving bodies have equal nominal velocity but different rounding paths', async () => {
    const document = smallSlider(), child = successor(document, 0.001, 0);
    const result = await analyzeInterference(document, { nodeIds: [ids.sleeve, child], sweep: { jointId: ids.joint } });
    expect(result.pairs[0]).toMatchObject({ status: 'touching', distance: 0 });
    expect(result.sweep).toMatchObject({ method: 'analytic-boxes', status: 'unknown', unresolved: [{ min: 0, max: 0.0004, includeMin: true, includeMax: true }] });
    expect(result.sweep!.pairs[0]!.penetration).toEqual([]);
    expect(result.limitations).not.toContainEqual(expect.stringContaining('budget_exceeded'));
  });
  it('keeps budget exhaustion and cancellation unknown with the entire range unresolved', async () => {
    for (const control of [{ limits: { work: 1 } }, { shouldStop: () => true }]) {
      const report = await analyzeInterference(slider(), request, control);
      expect(report.pairs.every(p => p.status === 'unknown')).toBe(true); expect(report.sweep!.status).toBe('unknown'); expect(report.sweep!.unresolved).toEqual([{ min: -0.04, max: 0.04, includeMin: true, includeMax: true }]);
    }
  });
  it('captures source/request before asynchronous fingerprinting and invalidates identity on changed input', async () => {
    const document = slider(), options = structuredClone(request), pending = analyzeInterference(document, options);
    document.scene.joints[ids.joint]!.q = 0.02; options.clearance = 10;
    const report = await pending, changed = await analyzeInterference(document, request);
    expect(pair(report, ids.sleeve, obstacle).status).toBe('separated'); expect(report.clearance).toBe(0.0001); expect(changed.inputFingerprint).not.toBe(report.inputFingerprint);
  });
  it('rejects invalid requests and marks unsupported geometry explicitly', async () => {
    const document = slider(); document.scene.nodes[obstacle] = { ...box('Sphere', [1, 1, 1], [0, 0, 0]), geometry: { type: 'sphere', radius: 1 } };
    expect((await analyzeInterference(document, { nodeIds: [ids.sleeve, obstacle] })).pairs[0]).toMatchObject({ status: 'unknown', method: 'unsupported', distance: null });
    await expect(analyzeInterference(document, { nodeIds: [ids.sleeve, ids.sleeve] })).rejects.toThrow(/distinct/);
    await expect(analyzeInterference(document, { ...request, clearance: -1 })).rejects.toThrow(/Clearance/);
    await expect(analyzeInterference(document, { ...request, sweep: { jointId: ids.joint, max: 1 } })).rejects.toThrow(/range/);
  });
});

describe('actual closed-mesh narrow phase', () => {
  it('does not certify clearance from a near-parallel public box edge minimum', async () => {
    const gap = 1e-8, halfTwist = 5e-9, sx = Math.sin(Math.PI / 8), cx = Math.cos(Math.PI / 8), sz = Math.sin(halfTwist), cz = Math.cos(halfTwist), center = Math.SQRT2 * 0.1;
    const a = box('Lower', [1, 0.2, 0.2], [0, 0, -center]), b = box('Upper', [1, 0.2, 0.2], [0, 0, center + gap]);
    a.transform.rotation = [sx, 0, 0, cx]; b.transform.rotation = [sx * cz, sx * sz, cx * sz, cx * cz];
    const report = await analyzeInterference(boxes(a, b), { nodeIds: [aid(1), aid(2)], clearance: 1.05e-8 });
    // Both solids lie outside the open slab 0<z<gap and their middle edges attain
    // that gap. The former endpoint-only minimum overstated it by 11.8%.
    expect(report.pairs[0]).toMatchObject({ status: 'unknown', method: 'closed-mesh', distance: null, witness: null, clearanceSatisfied: null });
  });
  it.each(rotations)('keeps ill-conditioned edge proximity unresolved after rigid rotation $angle', ({ axis, angle }) => {
    const lowerPoints: Vec3[] = [[-0.5, 0, 0], [-0.5, -0.1, -0.1], [-0.5, 0.1, -0.1], [0.5, 0, 0], [0.5, -0.1, -0.1], [0.5, 0.1, -0.1]];
    const faces = [[0, 1, 2], [3, 4, 5], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]], twist = 1e-8;
    const upperPoints = lowerPoints.map(([x, y, z]) => [x * Math.cos(twist) - y * Math.sin(twist), x * Math.sin(twist) + y * Math.cos(twist), -z + 1e-8] as Vec3);
    const first = rigid(convex(lowerPoints, faces), axis, angle), second = rigid(convex(upperPoints, faces), axis, angle), budget = new InterferenceBudget();
    const a = createMesh(first.positions, first.indices, identity, budget), b = createMesh(second.positions, second.indices, identity, budget);
    expect(meshPair(a, b, budget)).toMatchObject({ status: 'unknown', distance: null, witness: null });
  });
  it('detects an inscribed tetrahedron with every vertex and edge on outer face triangulations', () => {
    const points = Array.from({ length: 8 }, (_, i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1] as Vec3);
    const outer = convex(points, [[4, 6, 2, 0], [1, 3, 7, 5], [1, 5, 4, 0], [2, 6, 7, 3], [2, 3, 1, 0], [4, 5, 7, 6]]);
    const tetra = convex([[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]], [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]]), budget = new InterferenceBudget();
    // Convex containment proves intersection volume 8/3, despite all vertices
    // being on the cube boundary and all edge crossings being nonproper.
    expect(meshPair(createMesh(outer.positions, outer.indices, identity, budget), createMesh(tetra.positions, tetra.indices, identity, budget), budget)).toMatchObject({ status: 'penetrating', distance: 0 });
  });
  it('projects onto a thin triangle without a cancelled Gram determinant', () => {
    expect(closestTriangle([0, 2.5e-9, 1e-8], [[-0.5, 0, 0], [0.5, 0, 0], [0.5, 1e-8, 0]])).toEqual([0, 2.5e-9, 0]);
  });
  it('does not turn a rounded off-plane projection into exact touching', () => {
    const faces = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]];
    const a = convex([[0, 0, 0], [2, -1, -1], [0, 1, -1], [-1, -1, -1]], faces);
    const b = convex([[0.25, 1e-18, -0.25], [0.25, 1, -0.25], [1.25, 0, -0.25], [0.25, 0, 0.75]], faces), budget = new InterferenceBudget();
    // A lies in x+y+z<=0; each represented B vertex has exact x+y+z>0.
    // The tiny positive gap disappears in floating dot products, not in geometry.
    expect(meshPair(createMesh(a.positions, a.indices, identity, budget), createMesh(b.positions, b.indices, identity, budget), budget)).toMatchObject({ status: 'unknown', distance: null, witness: null });
  });
  it.each(rotations)('never asserts the false thin-face clearance after rigid rotation $angle', ({ axis, angle }) => {
    const first = rigid(boxMesh({ min: [-0.5, 0, -0.1], max: [0.5, 1e-8, 0] }), axis, angle);
    const second = rigid(convex([[0, 2.5e-9, 1e-8], [-0.25, -0.25, 0.1], [0.25, -0.25, 0.1], [0, 0.25, 0.1]], [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]]), axis, angle);
    const budget = new InterferenceBudget();
    try {
      const a = createMesh(first.positions, first.indices, identity, budget), b = createMesh(second.positions, second.indices, identity, budget);
      expect(meshPair(a, b, budget)).toMatchObject({ status: 'unknown', distance: null, witness: null });
    } catch (error) {
      // Some non-axis rotations fall outside the existing closed-mesh validator's
      // precision domain. Rejection is safe; a positive clearance is not.
      expect(error).toMatchObject({ code: 'invalid_boolean_mesh' });
    }
  });
  it.each(([ [1, 0, 0], [1, 1, 0], [1, 1, 1] ] as Vec3[]).map(position => ({ position })))('retains exactly represented face/edge/point contact at $position', async ({ position }) => {
    const report = await analyzeInterference(boxes(box('A', [1, 1, 1], [0, 0, 0]), box('B', [1, 1, 1], position)), { nodeIds: [aid(1), aid(2)] });
    expect(report.pairs[0]).toMatchObject({ status: 'touching', distance: 0, overlapVolume: 0 });
  });
  it.each([-1e-12, 1e-12])('keeps a sub-resolution signed offset %s unknown instead of reporting contact', async offset => {
    const report = await analyzeInterference(boxes(box('A', [1, 1, 1], [0, 0, 0]), box('B', [1, 1, 1], [1 + offset, 0, 0])), { nodeIds: [aid(1), aid(2)] });
    expect(report.pairs[0]).toMatchObject({ status: 'unknown', distance: null, overlapVolume: null, witness: null });
    expect(report.pairs[0]!.reason).toContain(offset > 0 ? 'positive gap' : 'positive overlap');
  });
  it.each([-1e-7, 1e-7])('preserves a resolvable signed offset %s', async offset => {
    const report = await analyzeInterference(boxes(box('A', [1, 1, 1], [0, 0, 0]), box('B', [1, 1, 1], [1 + offset, 0, 0])), { nodeIds: [aid(1), aid(2)] });
    expect(report.pairs[0]!.status).toBe(offset > 0 ? 'separated' : 'penetrating');
    expect(offset > 0 ? report.pairs[0]!.distance : report.pairs[0]!.overlapVolume).toBeCloseTo(Math.abs(offset), 14);
  });
  it('detects complete containment despite positive boundary separation', () => {
    const budget = new InterferenceBudget(), a = mesh({ min: [-2, -2, -2], max: [2, 2, 2] }, budget), b = mesh({ min: [-1, -1, -1], max: [1, 1, 1] }, budget);
    expect(meshPair(a, b, budget)).toMatchObject({ status: 'penetrating', distance: 0 });
  });
  it('detects crossed bars whose vertices all lie outside the other solid', () => {
    const budget = new InterferenceBudget(), a = mesh({ min: [-2, -0.25, -0.25], max: [2, 0.25, 0.25] }, budget), b = mesh({ min: [-0.25, -2, -0.2], max: [0.25, 2, 0.2] }, budget);
    expect(meshPair(a, b, budget).status).toBe('penetrating');
  });
  it('never classifies transverse shared-diagonal crossings as mere touching', () => {
    const budget = new InterferenceBudget(), a = mesh({ min: [-2, -0.25, -0.25], max: [2, 0.25, 0.25] }, budget), b = mesh({ min: [-0.25, -2, -0.25], max: [0.25, 2, 0.25] }, budget);
    expect(['penetrating', 'unknown']).toContain(meshPair(a, b, budget).status);
  });
  it('measures a diagonal Euclidean gap with points on the surfaces', async () => {
    const report = await analyzeInterference(boxes(box('A', [1, 1, 1], [0, 0, 0]), box('B', [1, 1, 1], [2, 3, 0])), { nodeIds: [aid(1), aid(2)] });
    expect(report.pairs[0]!.distance).toBeCloseTo(Math.sqrt(5), 12);
    const witness = report.pairs[0]!.witness!; expect(Math.hypot(...witness.a.map((v, i) => v - witness.b[i]!))).toBeCloseTo(Math.sqrt(5), 12);
  });
  it('does not use overlapping AABBs as proof of mesh interference', async () => {
    const a = box('A', [2, 0.1, 0.1], [0, 0, 0]), b = box('B', [2, 0.1, 0.1], [0, 0.3, 0]);
    a.transform.rotation = b.transform.rotation = [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];
    const report = await analyzeInterference(boxes(a, b), { nodeIds: [aid(1), aid(2)] }); expect(report.pairs[0]).toMatchObject({ status: 'separated', method: 'closed-mesh' }); expect(report.pairs[0]!.distance).toBeCloseTo(0.3 / Math.sqrt(2) - 0.1, 12);
  });
  it('does not certify a tiny cross-axis rotation lost in large translated corner coordinates', async () => {
    const a = box('A', [1, 1, 1], [1e6, 1e6, 1e6]), b = box('B', [1, 1, 1], [1e6 + 2, 1e6, 1e6]);
    a.transform.rotation = b.transform.rotation = [0, 0, 1e-16, 1];
    const report = await analyzeInterference(boxes(a, b), { nodeIds: [aid(1), aid(2)] });
    expect(report.pairs[0]).toMatchObject({ status: 'separated', method: 'closed-mesh' });
  });
  it('leaves near contacts unknown rather than inventing positive clearance', () => {
    const budget = new InterferenceBudget(), a = mesh({ min: [0, 0, 0], max: [1, 1, 1] }, budget), b = mesh({ min: [1 + 1e-12, 0, 0], max: [2, 1, 1] }, budget);
    expect(meshPair(a, b, budget).status).toBe('unknown');
  });
});

describe('orthogonal source certificate', () => {
  it('preserves thin, clipped and disconnected analytic intervals', () => {
    const moving = [{ min: [-1, -1, -1], max: [1, 1, 1] }] as Bounds[], stationary = [{ min: [2, -1, -1], max: [3, 1, 1] }, { min: [6, -1, -1], max: [6.001, 1, 1] }] as Bounds[];
    const result = boxSweep(moving, stationary, [1, 0, 0], 2, 10, 0, new InterferenceBudget());
    expect(result.penetration).toEqual([{ min: 2, max: 4, includeMin: true, includeMax: false }, { min: 5, max: 7.001, includeMin: false, includeMax: false }]);
    expect(result.touching.map(value => value.min)).toEqual([4, 5, 7.001]);
    expect(boxSweep(moving, stationary, [0, 0, 0], 0, 1, 0, new InterferenceBudget())).toEqual({ penetration: [], touching: [], unresolved: [], boundaryResolution: 0 });
    const contact = boxSweep(moving, [{ min: [1, -1, -1], max: [2, 1, 1] }], [0, 0, 0], -2, 2, 0, new InterferenceBudget());
    expect(contact).toEqual({ penetration: [], touching: [{ min: -2, max: 2, includeMin: true, includeMax: true }], unresolved: [], boundaryResolution: 0 });
  });
  it('does not assert a near-tangent sub-resolution interval as resolved travel', () => {
    const a: Bounds[] = [{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], b: Bounds[] = [{ min: [1.5, -0.5 + 1e-11, -0.5], max: [2.5, 0.5 + 1e-11, 0.5] }];
    const result = boxSweep(a, b, [1, 1, 0], 0, 2, 0, new InterferenceBudget(), 1e-10);
    expect(result.penetration).toEqual([]); expect(result.unresolved).toEqual([{ min: 0, max: 2, includeMin: true, includeMax: true }]);
  });
  it('intersects uncertainty envelopes from all axes with unequal speeds', () => {
    const a: Bounds[] = [{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], b: Bounds[] = [{ min: [1.5, 0.50099999995, -0.5], max: [10.5, 1.5, 0.5] }];
    const result = boxSweep(a, b, [1, 0.001, 0], 0, 2, 0, new InterferenceBudget(), 1e-7);
    expect(result.penetration).toHaveLength(1);
    // The Y bound is nominally looser than X but has a 1000x larger q uncertainty.
    const requiredInterior = (b[0]!.min[1] - a[0]!.max[1] + 1e-7) / 0.001;
    expect(result.penetration[0]!.min).toBeGreaterThanOrEqual(requiredInterior);
    expect(result.unresolved.some(interval => interval.min <= 1 && interval.max >= requiredInterior)).toBe(true);
  });
  it('rejects an equal-volume equal-bounds decomposition with the wrong cavity', () => {
    const budget = new InterferenceBudget(), outer: Bounds = { min: [-2, -2, -2], max: [2, 2, 2] }, hole: Bounds = { min: [-1, -1, -1], max: [1, 1, 1] }, a = boxMesh(outer), b = boxMesh(hole);
    const positions = [...a.positions, ...b.positions], indices = [...a.indices, ...b.indices.map((_, i) => b.indices[i - i % 3 + (i % 3 === 0 ? 0 : 3 - i % 3)]! + 8)];
    const actual = createMesh(positions, indices, identity, budget);
    const correct = certifyExpression({ operation: 'subtract', a: { box: outer }, b: { box: hole } }, actual, budget);
    expect(correct.reduce((v, cell) => v + cell.max.reduce((n, value, i) => n * (value - cell.min[i]!), 1), 0)).toBe(56);
    expect(() => certifyExpression({ operation: 'subtract', a: { box: outer }, b: { box: { min: [-0.5, -1, -1], max: [1.5, 1, 1] } } }, actual, budget)).toThrow(/disagrees/);
  });
});
