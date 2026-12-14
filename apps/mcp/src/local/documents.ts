import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CanvasApiError, type CanvasArtifactExport, type CanvasArtifactExportFormat, type CanvasNativeExportDownload, type CanvasResourceRef } from "@societas/canvas-sdk";
import { validateEditableArtifactDocument, type EditableArtifactDocument, type EditableArtifactRevisionRecord } from "@societas/editable-artifact-contracts";
import { exportNativePoster, hydratePosterContent, initialPosterScene } from "@societas/poster-core";
import { createNodePosterFontValidator } from "@societas/poster-core/node";
import { buildUiDeliverable, buildUiDocument, buildUiPresentation, buildUiWorkbook, diagramToSvg } from "@societas/product-runtime/offline-exports";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { createEmptySpaceDocument, exportNative, exportSceneStl } from "@societas/scene-core";

const runtimeDirectory = fileURLToPath(new URL("./poster-text-runtime/", import.meta.url));
export const admission = { validateFontSources: createNodePosterFontValidator(existsSync(runtimeDirectory) ? { runtimeDirectory } : {}) };

export function digest(bytes: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function starterDocument(kind: string, name: string, prototypeId: string): EditableArtifactDocument {
  const now = new Date().toISOString();
  const base = { schemaVersion: 1 as const, prototypeId, name, createdAt: now, updatedAt: now };
  let document: EditableArtifactDocument;
  switch (kind) {
    case "blank": document = { ...base, kind }; break;
    case "poster": document = { ...base, kind, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } }; break;
    case "scene": document = { ...base, kind, content: createEmptySpaceDocument() }; break;
    case "diagram": document = { ...base, kind, diagramType: "flowchart", nodeOrder: [], nodes: {}, edgeOrder: [], edges: {} }; break;
    case "html": document = { ...base, kind, preset: "web", purpose: "prototype", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html",
      files: [{ path: "index.html", content: '<!doctype html><html><head><meta charset="utf-8"><title>Canvas</title></head><body><main></main></body></html>' }] }; break;
    case "ui": document = { ...generateDemoPrototype({ kind: "web", intent: name, prototypeId, now }), name }; break;
    default: throw new CanvasApiError(400, "invalid_document_kind", "Select a supported Canvas document kind.");
  }
  validateEditableArtifactDocument(document);
  return document;
}

function file(bytes: Uint8Array, filename: string, mediaType: string): CanvasNativeExportDownload {
  return { bytes, mediaType, filename, contentHash: digest(bytes) };
}

export function exportArtifact(revision: EditableArtifactRevisionRecord, format: CanvasArtifactExportFormat): CanvasArtifactExport {
  const { document } = revision;
  try {
    if (document.kind === "diagram" && format === "svg") {
      return { kind: "binary", format, ...file(Buffer.from(diagramToSvg(document)), "diagram.svg", "image/svg+xml") };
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
