import { renderDiagramSvg } from "@societas/prototype-artifacts/light";
import type { DiagramPrototype } from "./model";

export const diagramToSvg = renderDiagramSvg;

function downloadBlob(name: string, blob: Blob): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

export function downloadDiagramSvg(prototype: DiagramPrototype): void {
  downloadBlob(`${prototype.title.replaceAll(/[^a-z0-9]+/gi, "-").toLowerCase() || "diagram"}.svg`, new Blob([diagramToSvg(prototype)], { type: "image/svg+xml" }));
}

export async function downloadDiagramPng(prototype: DiagramPrototype): Promise<void> {
  const svg = diagramToSvg(prototype);
  const image = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Diagram PNG export could not render the SVG source."));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth * 2;
    canvas.height = image.naturalHeight * 2;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("Canvas 2D context is unavailable.");
    context.scale(2, 2);
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value === null ? reject(new Error("PNG encoding failed.")) : resolve(value), "image/png"));
    downloadBlob(`${prototype.title.replaceAll(/[^a-z0-9]+/gi, "-").toLowerCase() || "diagram"}.png`, blob);
  } finally {
    URL.revokeObjectURL(url);
  }
}
