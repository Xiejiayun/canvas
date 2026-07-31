import type { DiagramNode, DiagramPrototype } from "./model";

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function nodeCenter(node: DiagramNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function nodeShape(node: DiagramNode): string {
  const fill = xml(node.fill);
  const stroke = xml(node.stroke);
  const rect = (radius: number) => `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  if (node.shape === "boundary") {
    return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="16" fill="${fill}" stroke="${stroke}" stroke-width="1.5" stroke-dasharray="6 4"/>`;
  }
  if (node.shape === "ellipse") {
    return `<ellipse cx="${node.x + node.width / 2}" cy="${node.y + node.height / 2}" rx="${node.width / 2}" ry="${node.height / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "diamond") {
    const center = nodeCenter(node);
    return `<polygon points="${center.x},${node.y} ${node.x + node.width},${center.y} ${center.x},${node.y + node.height} ${node.x},${center.y}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "lifeline") {
    const center = nodeCenter(node);
    return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="42" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><line x1="${center.x}" y1="${node.y + 42}" x2="${center.x}" y2="${node.y + node.height}" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="7 7"/>`;
  }
  if (node.shape === "database") {
    return `<rect x="${node.x}" y="${node.y + 8}" width="${node.width}" height="${node.height - 16}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><ellipse cx="${node.x + node.width / 2}" cy="${node.y + 8}" rx="${node.width / 2}" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><ellipse cx="${node.x + node.width / 2}" cy="${node.y + node.height - 8}" rx="${node.width / 2}" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  const center = nodeCenter(node);
  if (node.shape === "actor") {
    return `<g fill="none" stroke="${stroke}" stroke-width="2"><circle cx="${center.x}" cy="${node.y + 27}" r="13"/><line x1="${center.x}" y1="${node.y + 40}" x2="${center.x}" y2="${node.y + 92}"/><line x1="${center.x - 30}" y1="${node.y + 59}" x2="${center.x + 30}" y2="${node.y + 59}"/><line x1="${center.x}" y1="${node.y + 92}" x2="${center.x - 27}" y2="${node.y + 124}"/><line x1="${center.x}" y1="${node.y + 92}" x2="${center.x + 27}" y2="${node.y + 124}"/></g>`;
  }
  if (node.shape === "initial") return `<circle cx="${center.x}" cy="${center.y}" r="${Math.min(node.width, node.height) * .22}" fill="${stroke}"/>`;
  if (node.shape === "final") {
    const radius = Math.min(node.width, node.height);
    return `<circle cx="${center.x}" cy="${center.y}" r="${radius * .25}" fill="none" stroke="${stroke}" stroke-width="2"/><circle cx="${center.x}" cy="${center.y}" r="${radius * .13}" fill="${stroke}"/>`;
  }
  if (node.shape === "class" || node.shape === "object") return `${rect(7)}<line x1="${node.x}" y1="${node.y + 42}" x2="${node.x + node.width}" y2="${node.y + 42}" stroke="${stroke}" stroke-width="1.5"/>`;
  if (node.shape === "component") {
    return `${rect(8)}<g fill="${fill}" stroke="${stroke}" stroke-width="1.5"><rect x="${node.x + node.width - 34}" y="${node.y + 15}" width="18" height="12" rx="2"/><rect x="${node.x + node.width - 39}" y="${node.y + 18}" width="9" height="5" rx="1"/><rect x="${node.x + node.width - 39}" y="${node.y + 26}" width="9" height="5" rx="1"/></g>`;
  }
  if (node.shape === "artifact" || node.shape === "document") {
    const fold = 18;
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.width - fold} L ${node.x + node.width} ${node.y + fold} V ${node.y + node.height} H ${node.x} Z" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><path d="M ${node.x + node.width - fold} ${node.y} V ${node.y + fold} H ${node.x + node.width}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "device") {
    return `<path d="M ${node.x + 12} ${node.y} H ${node.x + node.width} V ${node.y + node.height - 12} L ${node.x + node.width - 12} ${node.y + node.height} H ${node.x} V ${node.y + 12} Z" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><path d="M ${node.x} ${node.y + 12} L ${node.x + 12} ${node.y} M ${node.x + node.width - 12} ${node.y + node.height} L ${node.x + node.width} ${node.y + node.height - 12}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "package") return `<path d="M ${node.x} ${node.y + 18} H ${node.x + 70} L ${node.x + 84} ${node.y + 34} H ${node.x + node.width} V ${node.y + node.height} H ${node.x} Z M ${node.x} ${node.y + 18} V ${node.y}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  if (node.shape === "port") return rect(3);
  if (node.shape === "topic") return rect(Math.min(28, node.height / 2));
  if (node.shape === "start") return rect(node.height / 2);
  return rect(node.shape === "rounded" ? 8 : 3);
}

interface EdgeRoute {
  path: string;
  label: { x: number; y: number };
}

function diagramAnchors(source: DiagramNode, target: DiagramNode): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const sourceCenter = nodeCenter(source);
  const targetCenter = nodeCenter(target);
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return {
      start: { x: dx >= 0 ? source.x + source.width : source.x, y: sourceCenter.y },
      end: { x: dx >= 0 ? target.x : target.x + target.width, y: targetCenter.y },
    };
  }
  return {
    start: { x: sourceCenter.x, y: dy >= 0 ? source.y + source.height : source.y },
    end: { x: targetCenter.x, y: dy >= 0 ? target.y : target.y + target.height },
  };
}

function edgeRoute(prototype: DiagramPrototype, source: DiagramNode, target: DiagramNode, index: number): EdgeRoute {
  if (prototype.diagramType === "sequence") {
    const y = Math.max(source.y, target.y) + 116 + index * 68;
    const startX = source.x + source.width / 2;
    const endX = target.x + target.width / 2;
    return { path: `M ${startX} ${y} L ${endX} ${y}`, label: { x: (startX + endX) / 2, y: y - 10 } };
  }
  const { start, end } = diagramAnchors(source, target);
  if (prototype.diagramType === "brainstorm" || prototype.diagramType === "mindmap") {
    const offset = Math.max(70, Math.abs(end.x - start.x) * .45);
    const direction = end.x >= start.x ? 1 : -1;
    return { path: `M ${start.x} ${start.y} C ${start.x + offset * direction} ${start.y}, ${end.x - offset * direction} ${end.y}, ${end.x} ${end.y}`, label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 - 10 } };
  }
  if (prototype.diagramType === "communication" || Math.abs(start.x - end.x) < 2 || Math.abs(start.y - end.y) < 2) {
    return { path: `M ${start.x} ${start.y} L ${end.x} ${end.y}`, label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 - 10 } };
  }
  const middleX = (start.x + end.x) / 2;
  return { path: `M ${start.x} ${start.y} H ${middleX} V ${end.y} H ${end.x}`, label: { x: middleX, y: (start.y + end.y) / 2 - 10 } };
}

function textElement(lines: string[], x: number, y: number, color: string, options: { anchor?: "start" | "middle"; weight?: number; size?: number; lineHeight?: number } = {}): string {
  if (lines.length === 0) return "";
  const anchor = options.anchor ?? "middle";
  const lineHeight = options.lineHeight ?? 16;
  const tspans = lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : lineHeight}">${xml(line)}</tspan>`).join("");
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Helvetica Neue,Helvetica,Arial,PingFang SC,Microsoft YaHei,sans-serif" font-size="${options.size ?? 13.5}" font-weight="${options.weight ?? 650}" fill="${xml(color)}">${tspans}</text>`;
}

function nodeLabel(node: DiagramNode): string {
  if (node.shape === "initial" || node.shape === "final" || node.shape === "port") return "";
  const lines = node.label.split("\n");
  const center = nodeCenter(node);
  if (node.shape === "boundary") return textElement(lines, node.x + 16, node.y + 25, node.color, { anchor: "start", size: 11, weight: 700 });
  if (node.shape === "actor") return textElement(lines, center.x, node.y + node.height - 14, node.color, { size: 12.5 });
  if (node.shape === "lifeline") return textElement(lines, center.x, node.y + 26, node.color, { size: 12.5 });
  if (node.shape === "class" || node.shape === "object") {
    const [title = "", ...details] = lines;
    return `${textElement([title], center.x, node.y + 27, node.color, { weight: 700, size: 12.5 })}${textElement(details, node.x + 12, node.y + 63, node.color, { anchor: "start", weight: 500, size: 11.5, lineHeight: 15 })}`;
  }
  const firstY = center.y - ((lines.length - 1) * 16) / 2 + 5;
  return textElement(lines, center.x, firstY, node.color);
}

export function diagramToSvg(prototype: DiagramPrototype): string {
  const edges = prototype.edges.map((edge, index) => {
    const source = prototype.nodes.find((node) => node.id === edge.sourceId);
    const target = prototype.nodes.find((node) => node.id === edge.targetId);
    if (source === undefined || target === undefined) return "";
    const route = edgeRoute(prototype, source, target, index);
    const label = edge.label === undefined ? "" : textElement([edge.label], route.label.x, route.label.y, "#374151", { size: 12, weight: 500 });
    const marker = edge.kind === "association" ? "" : 'marker-end="url(#arrow)"';
    return `<g><path d="${route.path}" fill="none" stroke="#475569" stroke-width="1.6" ${edge.dashed === true ? 'stroke-dasharray="7 6"' : ""} ${marker}/>${label}</g>`;
  }).join("");
  const nodes = prototype.nodes.map((node) => {
    return `<g data-node-id="${xml(node.id)}">${nodeShape(node)}${nodeLabel(node)}</g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${prototype.width}" height="${prototype.height}" viewBox="0 0 ${prototype.width} ${prototype.height}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker></defs><rect width="100%" height="100%" fill="#ffffff"/>${edges}${nodes}</svg>`;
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
