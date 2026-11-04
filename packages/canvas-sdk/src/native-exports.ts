/** Public SDK types are standalone: published clients do not import private workspace packages. */
export type CanvasNativeExportFormat = "png" | "jpeg" | "svg" | "pdf" | "poster" | "glb" | "stl" | "scene";
export type CanvasNativeExportRequest = { schemaVersion: 1; idempotencyKey: string } & (
  | { format: "png"; options: { pageId: string; scale?: 1 | 2 } | { viewId: string; width: number; height: number } }
  | { format: "jpeg"; options: { pageId: string; scale?: 1 | 2; quality?: number } }
  | { format: "svg"; options: { pageId: string } }
  | { format: "pdf"; options: { pageIds: string[]; quality?: number } }
  | { format: "poster" | "glb" | "stl" | "scene"; options: Record<string, never> }
);
export interface CanvasNativeSceneExportDiagnostics {
  kind: "scene-export";
  stage: "initialize" | "load" | "ready" | "camera" | "encode";
  format: "png" | "glb" | "stl";
  widthPx: number;
  heightPx: number;
  viewport: { disposed: boolean; contextLost: boolean; canvasConnected: boolean } | null;
}
export interface CanvasMeshExportReport {
  format: "stl" | "glb"; unit: "mm" | "m"; upAxis: "Z" | "Y";
  triangles: number; certifiedTriangles: number; certifiedMeshes: number;
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  maxVertexDisplacement: number; volumeDelta: number;
  sourceApproximation: { maxChordError: number | null; volumeErrorBound: number | null };
  uncertifiedNodes: { nodeId: string; name: string; reason: string }[];
  limitations: string[]; budget: { work: number; allocations: number };
}
export interface CanvasNativeExportJob {
  schemaVersion: 1;
  exportId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  projectId: string;
  artifactId: string;
  revisionId: string;
  kind: "poster" | "scene";
  format: CanvasNativeExportFormat;
  options: Record<string, string | number | string[]>;
  sourceContentHash: string;
  resourceManifestHash: string;
  optionsHash: string;
  createdAt: string;
  updatedAt: string;
  result?: { filename: string; mediaType: string; sizeBytes: number; contentHash: string; rendererVersion: string; fontSetHash?: string; pageCount?: number; widthPx?: number; heightPx?: number; report?: CanvasMeshExportReport };
  failure?: { code: string; message: string; diagnostics?: CanvasNativeSceneExportDiagnostics };
  downloadUrl?: string;
}
export interface CanvasNativeExportDownload { bytes: Uint8Array; mediaType: string; filename?: string; contentHash?: string }
