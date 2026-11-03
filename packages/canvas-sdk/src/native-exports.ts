/** Public SDK types are standalone: published clients do not import private workspace packages. */
export type CanvasNativeExportFormat = "png" | "jpeg" | "svg" | "pdf" | "poster" | "glb" | "scene";
export type CanvasNativeExportRequest = { schemaVersion: 1; idempotencyKey: string } & (
  | { format: "png"; options: { pageId: string; scale?: 1 | 2 } | { viewId: string; width: number; height: number } }
  | { format: "jpeg"; options: { pageId: string; scale?: 1 | 2; quality?: number } }
  | { format: "svg"; options: { pageId: string } }
  | { format: "pdf"; options: { pageIds: string[]; quality?: number } }
  | { format: "poster" | "glb" | "scene"; options: Record<string, never> }
);
export interface CanvasNativeSceneExportDiagnostics {
  kind: "scene-export";
  stage: "initialize" | "load" | "ready" | "camera" | "encode";
  format: "png" | "glb";
  widthPx: number;
  heightPx: number;
  viewport: { disposed: boolean; contextLost: boolean; canvasConnected: boolean } | null;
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
  result?: { filename: string; mediaType: string; sizeBytes: number; contentHash: string; rendererVersion: string; fontSetHash?: string; pageCount?: number; widthPx?: number; heightPx?: number };
  failure?: { code: string; message: string; diagnostics?: CanvasNativeSceneExportDiagnostics };
  downloadUrl?: string;
}
export interface CanvasNativeExportDownload { bytes: Uint8Array; mediaType: string; filename?: string; contentHash?: string }
