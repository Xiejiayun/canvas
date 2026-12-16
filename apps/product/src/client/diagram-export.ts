import { diagramSvgBounds, renderDiagramSvg } from "@societas/prototype-artifacts/light";
import type { DiagramPrototype } from "./model";

export const diagramToSvg = renderDiagramSvg;

const MAX_DIAGRAM_PNG_DIMENSION = 4_096;
const OBJECT_URL_REVOKE_DELAY_MS = 1_000;

export function diagramExportFilename(title: string, extension: "svg" | "png"): string {
  const sanitized = title
    .trim()
    .replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
    .replaceAll(/^[.-]+|[.-]+$/gu, "")
    .slice(0, 80);
  return `${sanitized || "diagram"}.${extension}`;
}

export function diagramPngDimensions(naturalWidth: number, naturalHeight: number, scale = 2): { width: number; height: number; scale: number } {
  const sourceWidth = Math.max(1, naturalWidth);
  const sourceHeight = Math.max(1, naturalHeight);
  const effectiveScale = Math.min(scale, MAX_DIAGRAM_PNG_DIMENSION / sourceWidth, MAX_DIAGRAM_PNG_DIMENSION / sourceHeight);
  return {
    width: Math.max(1, Math.min(MAX_DIAGRAM_PNG_DIMENSION, Math.round(sourceWidth * effectiveScale))),
    height: Math.max(1, Math.min(MAX_DIAGRAM_PNG_DIMENSION, Math.round(sourceHeight * effectiveScale))),
    scale: effectiveScale,
  };
}

function downloadBlob(name: string, blob: Blob): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_REVOKE_DELAY_MS);
}

export function downloadDiagramSvg(prototype: DiagramPrototype): void {
  downloadBlob(diagramExportFilename(prototype.title, "svg"), new Blob([diagramToSvg(prototype)], { type: "image/svg+xml" }));
}

export async function downloadDiagramPng(prototype: DiagramPrototype): Promise<void> {
  const svg = diagramToSvg(prototype);
  const bounds = diagramSvgBounds(prototype);
  const image = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Diagram PNG export could not render the SVG source."));
      image.src = url;
    });
    const sourceWidth = image.naturalWidth > 0 ? image.naturalWidth : bounds.width;
    const sourceHeight = image.naturalHeight > 0 ? image.naturalHeight : bounds.height;
    const { width, height } = diagramPngDimensions(sourceWidth, sourceHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("Canvas 2D context is unavailable.");
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value === null ? reject(new Error("PNG encoding failed.")) : resolve(value), "image/png"));
    downloadBlob(diagramExportFilename(prototype.title, "png"), blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}
