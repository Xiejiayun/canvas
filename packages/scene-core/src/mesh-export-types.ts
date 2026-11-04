import type { Vec3 } from './types.js';

export interface MeshExportLimits { work: number; allocations: number }
export interface MeshExportBounds { min: Vec3; max: Vec3 }
export interface UncertifiedExportNode { nodeId: string; name: string; reason: string }
export interface MeshExportReport {
  format: 'stl' | 'glb'; unit: 'mm' | 'm'; upAxis: 'Z' | 'Y';
  triangles: number; certifiedTriangles: number; certifiedMeshes: number;
  /** Bounds and error measurements cover certified meshes only, in unit / unit³. */
  bounds: MeshExportBounds | null; maxVertexDisplacement: number; volumeDelta: number;
  /** Separate from Float32 error; null means that no analytic bound is available. */
  sourceApproximation: { maxChordError: number | null; volumeErrorBound: number | null };
  uncertifiedNodes: UncertifiedExportNode[]; limitations: string[]; budget: MeshExportLimits;
}
export interface PreparedGlbMesh {
  nodeId: string; sourceId: string; partIndex: number | null;
  geometryType: 'box' | 'sphere' | 'cylinder' | 'mesh';
  /** Final local Float32 values. Preserve the existing scene/part TRS hierarchy. */
  positions: number[]; indices: number[];
  /** Smooth curved surfaces and flat cylinder caps; other meshes use face normals. */
  normals?: number[];
}
