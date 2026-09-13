import type { DiagramNode as ArtifactDiagramNode } from "./contracts.js";
import type { DiagramType } from "./diagram-types.js";

export interface DiagramSvgNode {
  id: string; label: string; x: number; y: number; width: number; height: number;
  shape: "rectangle" | "rounded" | "ellipse" | "diamond" | "database" | "lifeline" | "boundary" | "class" | "actor" | "initial" | "final" | "component" | "artifact" | "device" | "package" | "object" | "port" | "topic" | "document" | "start";
  fill: string; stroke: string; color: string;
}

export interface DiagramSvgInput {
  title: string; diagramType: DiagramType; width: number; height: number;
  nodes: DiagramSvgNode[];
  edges: Array<{ id: string; sourceId: string; targetId: string; kind: "association" | "flow" | "message" | "dependency"; label?: string; dashed?: boolean }>;
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function nodeCenter(node: DiagramSvgNode): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function nodeShape(node: DiagramSvgNode): string {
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

export function diagramEdgeAnchors(source: DiagramSvgNode, target: DiagramSvgNode): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const contains = (outer: DiagramSvgNode, inner: DiagramSvgNode) => outer.shape === "boundary" && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
  if (contains(source, target)) {
    const center = nodeCenter(target);
    const choices = [
      { distance: target.x - source.x, start: { x: source.x, y: center.y }, end: { x: target.x, y: center.y } },
      { distance: source.x + source.width - target.x - target.width, start: { x: source.x + source.width, y: center.y }, end: { x: target.x + target.width, y: center.y } },
      { distance: target.y - source.y, start: { x: center.x, y: source.y }, end: { x: center.x, y: target.y } },
      { distance: source.y + source.height - target.y - target.height, start: { x: center.x, y: source.y + source.height }, end: { x: center.x, y: target.y + target.height } },
    ].sort((left, right) => left.distance - right.distance);
    return { start: choices[0]!.start, end: choices[0]!.end };
  }
  if (contains(target, source)) {
    const reverse = diagramEdgeAnchors(target, source);
    return { start: reverse.end, end: reverse.start };
  }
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

function edgeRoute(prototype: DiagramSvgInput, source: DiagramSvgNode, target: DiagramSvgNode, index: number): EdgeRoute {
  if (source.id === target.id) {
    const x = source.x + source.width;
    const y = source.y + source.height / 2;
    return { path: `M ${x} ${y - 12} C ${x + 56} ${y - 56}, ${x + 56} ${y + 56}, ${x} ${y + 12}`, label: { x: x + 44, y: y - 36 } };
  }
  if (prototype.diagramType === "sequence") {
    const y = Math.max(source.y, target.y) + 116 + index * 68;
    const startX = source.x + source.width / 2;
    const endX = target.x + target.width / 2;
    return { path: `M ${startX} ${y} L ${endX} ${y}`, label: { x: (startX + endX) / 2, y: y - 10 } };
  }
  const { start, end } = diagramEdgeAnchors(source, target);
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

function textElement(lines: string[], x: number, y: number, color: string, options: { anchor?: "start" | "middle"; weight?: number; size?: number; lineHeight?: number; halo?: boolean } = {}): string {
  if (lines.length === 0) return "";
  const anchor = options.anchor ?? "middle";
  const lineHeight = options.lineHeight ?? 16;
  const tspans = lines.map((line, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : lineHeight}">${xml(line)}</tspan>`).join("");
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Noto Sans,Noto Sans CJK SC,Microsoft YaHei,WenQuanYi Zen Hei,Arial,sans-serif" font-size="${options.size ?? 13.5}" font-weight="${options.weight ?? 650}" fill="${xml(color)}"${options.halo ? ' paint-order="stroke" stroke="white" stroke-width="4" stroke-linejoin="round"' : ""}>${tspans}</text>`;
}

function wrapLabel(label: string, width: number): string[] {
  const capacity = Math.max(4, width / 7);
  return label.split("\n").flatMap((line) => {
    const lines: string[] = [];
    let current = "";
    let size = 0;
    for (const character of line) {
      const advance = /[\u2e80-\uffff]/u.test(character) ? 2 : 1;
      if (size + advance > capacity && current.length > 0) { lines.push(current); current = ""; size = 0; }
      current += character;
      size += advance;
    }
    return [...lines, current];
  });
}

function nodeLabel(node: DiagramSvgNode): string {
  if (node.shape === "initial" || node.shape === "final" || node.shape === "port") return "";
  const lines = wrapLabel(node.label, node.width - 24);
  const center = nodeCenter(node);
  if (node.shape === "boundary") return textElement(lines, node.x + 16, node.y + 25, node.color, { anchor: "start", size: 11, weight: 700 });
  if (node.shape === "actor") return textElement(lines, center.x, node.y + node.height - 14, node.color, { size: 12.5 });
  if (node.shape === "lifeline") return textElement(lines, center.x, node.y + 26, node.color, { size: 12.5 });
  if (node.shape === "class" || node.shape === "object") {
    const [title = "", ...details] = lines;
    return `${textElement([title], center.x, node.y + 27, node.color, { weight: 700, size: 12.5 })}${textElement(details, node.x + 12, node.y + 63, node.color, { anchor: "start", weight: 500, size: 11.5, lineHeight: 15 })}`;
  }
  const size = Math.min(13.5, Math.max(6, (node.height - 16) / Math.max(1, lines.length) / 1.2));
  const lineHeight = size * 1.2;
  const firstY = center.y - ((lines.length - 1) * lineHeight) / 2 + size * .35;
  return textElement(lines, center.x, firstY, node.color, { size, lineHeight });
}

export function diagramSvgBounds(prototype: DiagramSvgInput) {
  const labels = prototype.edges.flatMap((edge, index) => {
    const source = prototype.nodes.find((node) => node.id === edge.sourceId);
    const target = prototype.nodes.find((node) => node.id === edge.targetId);
    if (source === undefined || target === undefined) return [];
    const route = edgeRoute(prototype, source, target, index);
    const lines = (edge.label ?? "").split("\n");
    const halfWidth = Math.max(...lines.map((line) => [...line].reduce((width, character) => width + (/[\u2e80-\uffff]/u.test(character) ? 12 : 7), 0))) / 2 + 8;
    return [{ x: route.label.x - halfWidth, y: route.label.y - 20, right: route.label.x + halfWidth, bottom: route.label.y + lines.length * 16 + 24 }];
  });
  const minX = Math.min(0, ...prototype.nodes.map((node) => node.x - 24), ...labels.map((label) => label.x));
  const minY = Math.min(0, ...prototype.nodes.map((node) => node.y - 24), ...labels.map((label) => label.y));
  const maxX = Math.max(prototype.width, ...prototype.nodes.map((node) => node.x + node.width + 72), ...labels.map((label) => label.right));
  const maxY = Math.max(prototype.height, ...prototype.nodes.map((node) => node.y + node.height + 24), ...labels.map((label) => label.bottom));
  return { x: minX, y: minY, width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) };
}

export function renderDiagramSvg(prototype: DiagramSvgInput): string {
  const bounds = diagramSvgBounds(prototype);
  const edges = prototype.edges.map((edge, index) => {
    const source = prototype.nodes.find((node) => node.id === edge.sourceId);
    const target = prototype.nodes.find((node) => node.id === edge.targetId);
    if (source === undefined || target === undefined) return "";
    const route = edgeRoute(prototype, source, target, index);
    const label = edge.label === undefined ? "" : textElement(edge.label.split("\n"), route.label.x, route.label.y, "#374151", { size: 12, weight: 500, halo: true });
    const marker = edge.kind === "association" ? "" : 'marker-end="url(#arrow)"';
    return `<g><path d="${route.path}" fill="none" stroke="#475569" stroke-width="1.6" ${edge.dashed === true ? 'stroke-dasharray="7 6"' : ""} ${marker}/>${label}</g>`;
  }).join("");
  const renderNode = (node: DiagramSvgNode) => `<g data-node-id="${xml(node.id)}"><title>${xml(node.label)}</title>${nodeShape(node)}${nodeLabel(node)}</g>`;
  const boundaries = prototype.nodes.filter((node) => node.shape === "boundary").map(renderNode).join("");
  const nodes = prototype.nodes.filter((node) => node.shape !== "boundary").map(renderNode).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}" role="img" aria-label="${xml(prototype.title)}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/></marker></defs><rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="#ffffff"/>${boundaries}${edges}${nodes}</svg>`;
}


export function diagramSvgNodeStyle(type: ArtifactDiagramNode["type"]): { fill: string; stroke: string; color: string } {
  if (type === "boundary") return { fill: "#f8fafc", stroke: "#cbd5e1", color: "#64748b" };
  if (type === "client" || type === "actor" || type === "use-case") return { fill: "#eff6ff", stroke: "#93c5fd", color: "#172033" };
  if (type === "web-app" || type === "lifeline" || type === "communication-lifeline") return { fill: "#f0fdfa", stroke: "#5eead4", color: "#172033" };
  if (type === "api-gateway" || type === "component" || type === "provided-interface" || type === "required-interface") return { fill: "#faf5ff", stroke: "#d8b4fe", color: "#172033" };
  if (type === "service" || type === "action" || type === "state" || type === "deployed-component" || type === "process") return { fill: "#f0fdf4", stroke: "#86efac", color: "#172033" };
  if (type === "database" || type === "object-node") return { fill: "#fff1f2", stroke: "#f9a8d4", color: "#172033" };
  if (type === "cache" || type === "package" || type === "model-package") return { fill: "#fffbeb", stroke: "#fcd34d", color: "#172033" };
  if (type === "queue" || type === "decision" || type === "decision-node" || type === "choice-pseudostate") return { fill: "#fff7ed", stroke: "#fdba74", color: "#172033" };
  if (type === "root-topic") return { fill: "#fff7ed", stroke: "#fb923c", color: "#7c2d12" };
  if (type === "topic" || type === "insight") return { fill: "#eff6ff", stroke: "#93c5fd", color: "#1e3a8a" };
  if (type === "subtopic" || type === "tag") return { fill: "#ffffff", stroke: "#cbd5e1", color: "#334155" };
  if (type === "initial-node" || type === "activity-final" || type === "initial-state" || type === "final-state") return { fill: "#334155", stroke: "#334155", color: "#334155" };
  if (type === "device" || type === "execution-environment" || type === "deployment-artifact" || type === "artifact") return { fill: "#f8fafc", stroke: "#94a3b8", color: "#172033" };
  if (type === "component-port" || type === "composite-port") return { fill: "#ffffff", stroke: "#64748b", color: "#334155" };
  return { fill: "#ffffff", stroke: "#cbd5e1", color: "#172033" };
}

export function diagramSvgNodeShape(type: ArtifactDiagramNode["type"]): DiagramSvgNode["shape"] {
  if (type === "lifeline") return "lifeline";
  if (type === "boundary") return "boundary";
  if (type === "class" || type === "interface" || type === "enumeration" || type === "communication-lifeline") return "class";
  if (type === "actor") return "actor";
  if (type === "initial-node" || type === "initial-state") return "initial";
  if (type === "activity-final" || type === "final-state") return "final";
  if (type === "decision" || type === "decision-node" || type === "merge-node" || type === "choice-pseudostate") return "diamond";
  if (type === "use-case" || type === "provided-interface" || type === "required-interface") return "ellipse";
  if (type === "component") return "component";
  if (type === "artifact" || type === "deployment-artifact") return "artifact";
  if (type === "device") return "device";
  if (type === "package" || type === "model-package") return "package";
  if (type === "object-instance" || type === "anonymous-object") return "object";
  if (type === "component-port" || type === "composite-port") return "port";
  if (type === "root-topic" || type === "topic" || type === "subtopic" || type === "insight" || type === "tag") return "topic";
  if (type === "document") return "document";
  if (type === "start") return "start";
  if (type === "database") return "database";
  if (type === "box") return "rectangle";
  return "rounded";
}

