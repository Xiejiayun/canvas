import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CanvasApiError, type CanvasArtifactExport, type CanvasArtifactExportFormat, type CanvasNativeExportDownload, type CanvasResourceRef } from "@societas/canvas-sdk";
import type { EditableArtifactDocument, EditableArtifactRevisionRecord } from "@societas/editable-artifact-contracts";
import { exportNativePoster, hydratePosterContent } from "@societas/poster-core";
import { createNodePosterFontValidator } from "@societas/poster-core/node";
import { buildUiDeliverable, buildUiDocument, buildUiPresentation, buildUiWorkbook, diagramExportFilename, diagramToSvg } from "@societas/product-runtime/offline-exports";
import { exportNative, exportSceneStl } from "@societas/scene-core";
import { starterDocument } from "../starter-documents.js";

export { starterDocument };

const runtimeDirectory = fileURLToPath(new URL("./poster-text-runtime/", import.meta.url));
export const admission = { validateFontSources: createNodePosterFontValidator(existsSync(runtimeDirectory) ? { runtimeDirectory } : {}) };

export function digest(bytes: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function file(bytes: Uint8Array, filename: string, mediaType: string): CanvasNativeExportDownload {
  return { bytes, mediaType, filename, contentHash: digest(bytes) };
}

export function exportArtifact(revision: EditableArtifactRevisionRecord, format: CanvasArtifactExportFormat): CanvasArtifactExport {
  const { document } = revision;
  try {
    if (document.kind === "diagram" && format === "svg") {
      return { kind: "binary", format, ...file(Buffer.from(diagramToSvg(document)), diagramExportFilename(document.name, "svg"), "image/svg+xml") };
    }
    if ((document.kind === "html" || document.kind === "ui") && (format === "html" || format === "zip")) {
      return { kind: "binary", format, ...buildUiDeliverable({ ...revision, document })[format] };
    }
    if (document.kind === "ui" && (format === "pptx" || format === "docx" || format === "xlsx")) {
      const build = { pptx: buildUiPresentation, docx: buildUiDocument, xlsx: buildUiWorkbook }[format];
      return { kind: "binary", format, ...build({ ...revision, document }) };
    }
  } catch {
    throw new CanvasApiError(422, "artifact_not_exportable", "The document could not be built safely. Check source file paths and document limits.");
  }
  throw new CanvasApiError(422, "artifact_not_exportable", "Unsupported offline format for this document. Use export_native_source for Poster and Scene.");
}

export async function exportSource(document: EditableArtifactDocument, format: string, read: (ref: CanvasResourceRef) => Promise<Uint8Array>): Promise<CanvasNativeExportDownload> {
  if (document.kind === "poster" && format === "poster") {
    const { scene, assets } = await hydratePosterContent(document.content, read, admission);
    return file(await exportNativePoster(scene, assets, admission), "design.poster", "application/json");
  }
  if (document.kind === "scene" && format === "scene") {
    const bytes = await exportNative(document.content, async hash => {
      const ref = Object.values(document.content.scene.assets).find(asset => asset.sha256 === hash)?.blob;
      if (!ref) throw new CanvasApiError(404, "resource_not_found", "The pinned Scene asset is missing.");
      return read(ref);
    });
    return file(bytes, "model.scene.zip", "application/zip");
  }
  if (document.kind === "scene" && format === "stl") {
    try { return file(exportSceneStl(document.content).bytes, "model.stl", "model/stl"); }
    catch { throw new CanvasApiError(422, "scene_not_exportable", "STL export requires eligible certified solids within the mesh budget."); }
  }
  throw new CanvasApiError(422, "invalid_native_format", "The native format does not match this document.");
}
