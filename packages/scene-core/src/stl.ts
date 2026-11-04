import { MeshExportBudget } from './mesh-export-budget.js';
import { prepareStlMesh } from './mesh-export.js';
import { cross3, subtract3 } from './mesh-validation.js';
import type { MeshExportLimits, MeshExportReport } from './mesh-export-types.js';
import { SCENE_LIMITS, SceneError, type SceneDocument, type Vec3 } from './types.js';

/** A complete validated binary STL; no document edits, repair, or partial output. */
export function exportSceneStl(document: SceneDocument, limits: Partial<MeshExportLimits> = {}): { bytes: Uint8Array; report: MeshExportReport } {
  const budget = new MeshExportBudget(limits), { mesh, report } = prepareStlMesh(document, budget), triangles = mesh.indices.length / 3, size = 84 + 50 * triangles;
  if (!Number.isSafeInteger(triangles) || triangles > SCENE_LIMITS.triangles || size > SCENE_LIMITS.downloadBytes) throw new SceneError('budget_exceeded', 'STL exceeds the triangle or download size limit');
  budget.allocate(size); const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('Scene mesh; millimetres; Z-up; right-handed; STL has no unit metadata'));
  view.setUint32(80, triangles, true);
  const vertex = (index: number): Vec3 => [mesh.positions[index * 3]!, mesh.positions[index * 3 + 1]!, mesh.positions[index * 3 + 2]!];
  for (let i = 0; i < triangles; i++) {
    budget.work(64, 'binary STL serialization'); budget.allocate(16);
    const a = vertex(mesh.indices[i * 3]!), b = vertex(mesh.indices[i * 3 + 1]!), c = vertex(mesh.indices[i * 3 + 2]!);
    const normal = cross3(subtract3(b, a), subtract3(c, a)), length = Math.hypot(...normal), offset = 84 + i * 50;
    if (!Number.isFinite(length) || length <= 0) throw new SceneError('export_precision', 'Final STL triangle has no finite normal');
    for (let axis = 0; axis < 3; axis++) view.setFloat32(offset + axis * 4, normal[axis]! / length, true);
    for (const [j, point] of [a, b, c].entries()) for (let axis = 0; axis < 3; axis++) view.setFloat32(offset + 12 + j * 12 + axis * 4, point[axis]!, true);
    view.setUint16(offset + 48, 0, true);
  }
  return { bytes, report };
}
