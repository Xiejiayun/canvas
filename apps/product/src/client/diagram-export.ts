import type { DiagramNode, DiagramPrototype } from "./model";

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function nodeCenter(node: DiagramNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function nodeShape(node: DiagramNode): string {
  if (node.shape === "ellipse") {
    return `<ellipse cx="${node.x + node.width / 2}" cy="${node.y + node.height / 2}" rx="${node.width / 2}" ry="${node.height / 2}" fill="${xml(node.fill)}" stroke="#586271" stroke-width="2"/>`;
  }
  if (node.shape === "diamond") {
    const center = nodeCenter(node);
    return `<polygon points="${center.x},${node.y} ${node.x + node.width},${center.y} ${center.x},${node.y + node.height} ${node.x},${center.y}" fill="${xml(node.fill)}" stroke="#586271" stroke-width="2"/>`;
  }
  if (node.shape === "lifeline") {
    const center = nodeCenter(node);
    return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="42" rx="12" fill="${xml(node.fill)}" stroke="#586271" stroke-width="2"/><line x1="${center.x}" y1="${node.y + 42}" x2="${center.x}" y2="${node.y + node.height}" stroke="#8a94a2" stroke-width="2" stroke-dasharray="7 7"/>`;
  }
  return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.shape === "rounded" ? 16 : 3}" fill="${xml(node.fill)}" stroke="#586271" stroke-width="2"/>`;
}

export function diagramToSvg(prototype: DiagramPrototype): string {
  const edges = prototype.edges.map((edge) => {
    const source = prototype.nodes.find((node) => node.id === edge.sourceId);
    const target = prototype.nodes.find((node) => node.id === edge.targetId);
    if (source === undefined || target === undefined) return "";
    const start = nodeCenter(source);
    const end = nodeCenter(target);
    const label = edge.label === undefined ? "" : `<text x="${(start.x + end.x) / 2}" y="${(start.y + end.y) / 2 - 8}" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="12" fill="#596273">${xml(edge.label)}</text>`;
    return `<g><line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}" stroke="#6d7684" stroke-width="2" ${edge.dashed === true ? 'stroke-dasharray="7 6"' : ""} marker-end="url(#arrow)"/>${label}</g>`;
  }).join("");
  const nodes = prototype.nodes.map((node) => {
    const center = nodeCenter(node);
    return `<g data-node-id="${xml(node.id)}">${nodeShape(node)}<text x="${center.x}" y="${node.shape === "lifeline" ? node.y + 27 : center.y + 5}" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="14" font-weight="600" fill="${xml(node.color)}">${xml(node.label)}</text></g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${prototype.width}" height="${prototype.height}" viewBox="0 0 ${prototype.width} ${prototype.height}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#6d7684"/></marker></defs><rect width="100%" height="100%" fill="#fbfaf7"/>${edges}${nodes}</svg>`;
}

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
    canvas.width = prototype.width * 2;
    canvas.height = prototype.height * 2;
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
