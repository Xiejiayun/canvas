import { CanvasApiError } from "@societas/canvas-sdk";
import { validateEditableArtifactDocument, type EditableArtifactDocument } from "@societas/editable-artifact-contracts";
import { builtinFontsForVersion, initialPosterScene } from "@societas/poster-core";
import { createUiReferencePrototype } from "@societas/prototype-artifacts";
import { createEmptySpaceDocument } from "@societas/scene-core";

export const STARTER_DOCUMENT_KINDS = ["blank", "diagram", "ui", "html", "poster", "scene"] as const;
export type StarterDocumentKind = typeof STARTER_DOCUMENT_KINDS[number];

export function defaultDocumentSize(kind: StarterDocumentKind): { width: number; height: number } {
  switch (kind) {
    case "poster":
      return { width: 540, height: 720 };
    case "scene":
      return { width: 960, height: 640 };
    case "diagram":
      return { width: 960, height: 620 };
    case "html":
      return { width: 1280, height: 800 };
    case "ui":
      return { width: 1440, height: 900 };
    case "blank":
      return { width: 720, height: 480 };
  }
}

export function starterDocument(kind: string, name: string, prototypeId: string, timestamp?: string): EditableArtifactDocument {
  const now = timestamp ?? new Date().toISOString();
  const base = { schemaVersion: 1 as const, prototypeId, name, createdAt: now, updatedAt: now };
  let document: EditableArtifactDocument;
  switch (kind) {
    case "blank":
      document = { ...base, kind };
      break;
    case "poster": {
      const scene = initialPosterScene(4);
      scene.fonts = structuredClone(builtinFontsForVersion(4));
      document = { ...base, kind, content: { format: "canvas-poster/1", scene, resources: {} } };
      break;
    }
    case "scene":
      document = { ...base, kind, content: createEmptySpaceDocument() };
      break;
    case "diagram":
      document = { ...base, kind, diagramType: "flowchart", nodeOrder: [], nodes: {}, edgeOrder: [], edges: {} };
      break;
    case "html":
      document = {
        ...base,
        kind,
        preset: "web",
        purpose: "prototype",
        defaultViewport: { width: 1280, height: 800 },
        entrypoint: "index.html",
        files: [{ path: "index.html", content: '<!doctype html><html><head><meta charset="utf-8"><title>Canvas</title></head><body><main></main></body></html>' }],
      };
      break;
    case "ui":
      document = { ...createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId, now }), name };
      break;
    default:
      throw new CanvasApiError(400, "invalid_document_kind", "Select a supported Canvas document kind.");
  }
  validateEditableArtifactDocument(document);
  return document;
}
