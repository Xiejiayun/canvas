import { mat4 } from 'gl-matrix';
import { resolveNodeTransform } from './assembly.js';
import { createBooleanBudget, type BooleanBudget } from './boolean-kernel.js';
import { resolveComponentParts } from './components.js';
import { isNodeVisible, validateDocumentGeometry } from './document.js';
import { auditExportMesh, auditGlbPlacement, validateGlbPlacement, type MeshExportAudit } from './mesh-export-audit.js';
import { primitiveExportMesh, type ExportMeshData } from './primitive-export-mesh.js';
import { MeshExportBudget } from './mesh-export-budget.js';
import type { MeshExportBounds, MeshExportLimits, MeshExportReport, PreparedGlbMesh } from './mesh-export-types.js';
import { SCENE_LIMITS, SceneError, type GeneratedGeometry, type Geometry, type SceneDocument, type Transform, type Vec3 } from './types.js';

type SolidShape = Exclude<Geometry, { type: 'plane' }> | GeneratedGeometry;
interface ExportSource { nodeId: string; sourceId: string; partIndex: number | null; shape: SolidShape; mesh: ExportMeshData; world: mat4 }
export interface StlMesh { positions: number[]; indices: number[] }
const matrix = (t: Transform): mat4 => mat4.fromRotationTranslationScale(new Float64Array(16) as unknown as mat4, t.rotation, t.position, t.scale);
const multiply = (a: mat4, b: mat4): mat4 => mat4.multiply(new Float64Array(16) as unknown as mat4, a, b);

function exportBooleanBudget(budget: MeshExportBudget): BooleanBudget {
  const result = createBooleanBudget();
  result.used = new Proxy(result.used, { set(target, property, value: number) {
    const key = property as keyof typeof target;
    if (key === 'work') budget.work(value - target[key], 'Boolean source generation');
    if (key === 'slots') budget.allocate(value - target[key]);
    return Reflect.set(target, property, value);
  } });
  return result;
}
function transform(positions: number[], world: mat4, stl: boolean, budget: MeshExportBudget): number[] {
  budget.allocate(positions.length); const result: number[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    budget.work(24, 'world and unit transformation');
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    const xx = world[0]! * x + world[4]! * y + world[8]! * z + world[12]!;
    const yy = world[1]! * x + world[5]! * y + world[9]! * z + world[13]!;
    const zz = world[2]! * x + world[6]! * y + world[10]! * z + world[14]!;
    // +90° about X is right-handed. A bare Y/Z swap would reverse orientation.
    result.push(...(stl ? [xx * 1000, -zz * 1000, yy * 1000] : [xx, yy, zz]));
  }
  return result;
}
function rounded(positions: number[], budget: MeshExportBudget): number[] { budget.work(positions.length, 'Float32 conversion'); budget.allocate(positions.length); return positions.map(Math.fround); }
function atNode<T>(document: SceneDocument, id: string, action: () => T): T {
  try { return action(); }
  catch (error) { if (error instanceof SceneError) throw new SceneError(error.code, `${document.scene.nodes[id]!.name}: ${error.message}`, `$.scene.nodes.${id}`); throw error; }
}
function extend(bounds: MeshExportBounds | null, next: MeshExportBounds): MeshExportBounds {
  return bounds ? { min: bounds.min.map((value, i) => Math.min(value, next.min[i]!)) as Vec3, max: bounds.max.map((value, i) => Math.max(value, next.max[i]!)) as Vec3 } : { min: [...next.min], max: [...next.max] };
}

function collect(document: SceneDocument, format: 'stl' | 'glb', budget: MeshExportBudget): { sources: ExportSource[]; report: MeshExportReport } {
  // Source validation retains all existing format algorithms and their limits.
  // Prepay the bounded document/hierarchy work before its first evaluation.
  const nodes = Object.keys(document.scene.nodes).length;
  budget.work(nodes * (nodes + 2048), 'document and hierarchy validation'); budget.allocate(nodes * 512);
  const { evaluation } = validateDocumentGeometry(document, exportBooleanBudget(budget));
  const report: MeshExportReport = { format, unit: format === 'stl' ? 'mm' : 'm', upAxis: format === 'stl' ? 'Z' : 'Y', triangles: 0, certifiedTriangles: 0, certifiedMeshes: 0, bounds: null, maxVertexDisplacement: 0, volumeDelta: 0, sourceApproximation: { maxChordError: 0, volumeErrorBound: 0 }, uncertifiedNodes: [], budget: budget.used, limitations: [
    'Bounds and error measurements cover certified Scene meshes only. Source approximation and Float32 conversion are separate errors, not a manufacturing certificate.',
    'Placement uses the same authored/driven local TRS hierarchy for source and output. The Float32 comparison does not certify all TRS arithmetic error.',
    'Source sketch/revolve/constraint generation retains its existing bounded limits; Boolean work and export validation share this export ledger.',
    format === 'stl' ? 'STL has no standard unit or axis metadata. Interpret these coordinates as millimetres, Z-up. Touching or intersecting parts require an explicit Boolean operation or separate export.' : 'GLB uses metres, Y-up. Topology is certified on source and Float32 local meshes with invertible TRS, not on separately rounded world vertices. Each placement has independent world bounds, face and error checks. Plane and external asset meshes remain visual geometry; separate bodies are not certified as a nonintersecting union.',
  ] };
  const sources: ExportSource[] = [], matrices = new Map<string, mat4>(), meshes = new Map<string, ExportMeshData>();
  const world = (id: string): mat4 => {
    const cached = matrices.get(id); if (cached) return cached;
    budget.work(256, 'local TRS placement'); budget.allocate(64);
    const node = document.scene.nodes[id]!, local = matrix(resolveNodeTransform(document, id, evaluation?.assembly));
    const result = node.parentId === null ? local : multiply(world(node.parentId), local); matrices.set(id, result); return result;
  };
  const unsupported = (id: string, reason: string, triangles: number): void => {
    if (format === 'stl') throw new SceneError('unsupported_export', `${document.scene.nodes[id]!.name}: ${reason}`, `$.scene.nodes.${id}`);
    report.uncertifiedNodes.push({ nodeId: id, name: document.scene.nodes[id]!.name, reason }); report.triangles += triangles;
  };
  const add = (nodeId: string, sourceId: string, partIndex: number | null, shape: Geometry | GeneratedGeometry, placement: mat4): void => {
    if (shape.type === 'plane') { unsupported(nodeId, 'A plane is an open surface, not a closed solid', 2); return; }
    let mesh = meshes.get(sourceId);
    if (!mesh) {
      // Primitive sizes are fixed by GEOMETRY_SEGMENTS; generated arrays were
      // already bounded by their source evaluator before reaching this point.
      budget.allocate(shape.type === 'mesh' ? shape.positions.length + shape.indices.length : 16_384);
      if (shape.type !== 'mesh') budget.work(16_384, 'fixed primitive tessellation');
      mesh = shape.type === 'mesh' ? { positions: shape.positions, indices: shape.indices } : primitiveExportMesh(shape); meshes.set(sourceId, mesh);
    }
    budget.work(mesh.indices.length, 'expanded triangle limit');
    report.triangles += mesh.indices.length / 3;
    if (report.triangles > SCENE_LIMITS.triangles) throw new SceneError('budget_exceeded', `Export exceeds ${SCENE_LIMITS.triangles} triangles`);
    sources.push({ nodeId, sourceId, partIndex, shape, mesh, world: placement });
  };
  for (const [id, node] of Object.entries(document.scene.nodes)) {
    budget.work(1, 'visible export traversal');
    if (!isNodeVisible(document, id)) continue;
    // A clearance role removes only this node's own geometry, never its children.
    if (document.version === 10 && document.scene.clearanceZones.includes(id)) continue;
    if (node.kind === 'primitive') atNode(document, id, () => add(id, id, null, node.geometry, world(id)));
    else if (node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') atNode(document, id, () => add(id, id, null, evaluation!.geometries[id]!, world(id)));
    else if (node.kind === 'component-instance') atNode(document, id, () => resolveComponentParts(document, id, evaluation).forEach((part, partIndex) => { budget.work(256, 'component placement'); budget.allocate(64); add(id, part.sourceId, partIndex, part.geometry, multiply(world(id), matrix(part.transform))); }));
    else if (node.kind === 'asset-node') {
      const instance = document.scene.nodes[node.instanceId];
      const triangles = instance?.kind === 'asset-instance' ? document.scene.assets[instance.assetId]!.metadata.nodes.find(metadata => metadata.nodeIndex === node.sourceNodeIndex)!.triangleCount : 0;
      unsupported(id, 'External asset geometry has no Scene solid certificate', triangles);
    }
  }
  if (format === 'stl' && !sources.length) throw new SceneError('empty_export', 'STL requires at least one visible physical solid');
  return { sources, report };
}
function measure(report: MeshExportReport, source: ExportSource, audit: MeshExportAudit): void {
  report.certifiedMeshes++; report.certifiedTriangles += source.mesh.indices.length / 3;
  report.bounds = extend(report.bounds, audit.encoded.bounds); report.maxVertexDisplacement = Math.max(report.maxVertexDisplacement, audit.displacement); report.volumeDelta += audit.volumeDelta;
  if (!Number.isFinite(report.volumeDelta)) throw new SceneError('export_precision', 'Accumulated export volume error is not finite');
  const shape = source.shape, scale = report.unit === 'mm' ? 1000 : 1;
  if (shape.type === 'box') return;
  if (shape.type !== 'mesh' || !('maxChordError' in shape)) { report.sourceApproximation.maxChordError = null; report.sourceApproximation.volumeErrorBound = null; return; }
  // Frobenius norm is a conservative stretch bound even under nested nonuniform TRS.
  const stretch = Math.hypot(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => source.world[i]!));
  const maxChordError = shape.maxChordError * stretch * scale, volumeErrorBound = shape.volumeErrorBound * Math.abs(mat4.determinant(source.world)) * scale ** 3;
  // Unknown bounds from other shapes must not conceal overflow in a known one.
  if (!Number.isFinite(maxChordError) || !Number.isFinite(volumeErrorBound)) throw new SceneError('export_precision', 'Source approximation error bound is not finite');
  if (report.sourceApproximation.maxChordError !== null) report.sourceApproximation.maxChordError = Math.max(report.sourceApproximation.maxChordError, maxChordError);
  if (report.sourceApproximation.volumeErrorBound !== null) {
    report.sourceApproximation.volumeErrorBound += volumeErrorBound;
    if (!Number.isFinite(report.sourceApproximation.volumeErrorBound)) throw new SceneError('export_precision', 'Accumulated source approximation error bound is not finite');
  }
}

/** Prepare canonical local Float32 meshes for the existing Three.js GLB exporter. */
export function prepareSceneGlb(document: SceneDocument, limits: Partial<MeshExportLimits> = {}): { meshes: PreparedGlbMesh[]; report: MeshExportReport } {
  const budget = new MeshExportBudget(limits), { sources, report } = collect(document, 'glb', budget), meshes: PreparedGlbMesh[] = [];
  // Certificates live for this call only and require exact complete source
  // equality. Node identities, shared sketches and Float32 equality are not keys.
  const certificates = new Map<string, { source: ExportMeshData; encoded: number[] }[]>();
  const equal = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < a.length; i++) { budget.work(1, 'local certificate comparison'); if (!Object.is(a[i], b[i])) return false; }
    return true;
  };
  for (const source of sources) atNode(document, source.nodeId, () => {
    validateGlbPlacement(source.world, budget);
    budget.work(1, 'local certificate lookup'); budget.allocate(32);
    const key = `${source.mesh.positions.length}:${source.mesh.indices.length}`, candidates = certificates.get(key) ?? [];
    let certificate = candidates.find(candidate => equal(source.mesh.positions, candidate.source.positions) && equal(source.mesh.indices, candidate.source.indices));
    if (!certificate) {
      const encoded = rounded(source.mesh.positions, budget);
      auditExportMesh(source.mesh.positions, encoded, source.mesh.indices, 'm', budget);
      budget.allocate(32); certificate = { source: source.mesh, encoded }; candidates.push(certificate); certificates.set(key, candidates);
    }
    const original = transform(source.mesh.positions, source.world, false, budget), final = transform(certificate.encoded, source.world, false, budget);
    measure(report, source, auditGlbPlacement(original, final, source.mesh.indices, budget));
    budget.work(certificate.encoded.length + source.mesh.indices.length, 'GLB output copy'); budget.allocate(certificate.encoded.length + source.mesh.indices.length);
    const positions = [...certificate.encoded];
    meshes.push({ nodeId: source.nodeId, sourceId: source.sourceId, partIndex: source.partIndex, geometryType: source.shape.type, positions, indices: [...source.mesh.indices], ...(source.mesh.normals ? { normals: rounded(source.mesh.normals, budget) } : {}) });
  });
  return { meshes, report };
}

/** Internal STL preparation: world doubles -> mm/Z-up -> the final Float32 values. */
export function prepareStlMesh(document: SceneDocument, budget: MeshExportBudget): { mesh: StlMesh; report: MeshExportReport } {
  const { sources, report } = collect(document, 'stl', budget), original: number[] = [], positions: number[] = [], indices: number[] = [];
  for (const source of sources) atNode(document, source.nodeId, () => {
    const before = transform(source.mesh.positions, source.world, true, budget), after = rounded(before, budget);
    measure(report, source, auditExportMesh(before, after, source.mesh.indices, 'mm', budget));
    budget.allocate(before.length * 2 + source.mesh.indices.length); const offset = positions.length / 3;
    for (let i = 0; i < before.length; i++) { budget.work(1, 'STL assembly'); original.push(before[i]!); positions.push(after[i]!); }
    for (const index of source.mesh.indices) { budget.work(1, 'STL indexing'); indices.push(index + offset); }
  });
  // Individually closed parts can still intersect, touch, or be nested inside
  // another solid. Validate the entire boundary, without implicitly unioning it.
  if (sources.length > 1) auditExportMesh(original, positions, indices, 'mm', budget);
  return { mesh: { positions, indices }, report };
}
