import type { DiagramNode as ArtifactDiagramNode } from "./contracts.js";
import type { DiagramType } from "./diagram-types.js";

export interface DiagramSvgNode {
  id: string; label: string; x: number; y: number; width: number; height: number;
  shape: "rectangle" | "rounded" | "ellipse" | "diamond" | "database" | "lifeline" | "boundary" | "class" | "actor" | "initial" | "final" | "component" | "artifact" | "device" | "package" | "object" | "port" | "topic" | "document" | "start";
  fill: string; stroke: string; color: string;
}

export interface DiagramSvgEdge {
  id: string;
  sourceId: string;
  targetId: string;
  kind: "association" | "flow" | "message" | "dependency";
  label?: string;
  dashed?: boolean;
}

export interface DiagramSvgInput {
  title: string; diagramType: DiagramType; width: number; height: number;
  nodes: DiagramSvgNode[];
  edges: DiagramSvgEdge[];
}

export interface DiagramEdgeRoute {
  path: string;
  label: { x: number; y: number };
}

export interface DiagramActorParts {
  head: { cx: number; cy: number; r: number };
  body: { x1: number; y1: number; x2: number; y2: number };
  arms: { x1: number; y1: number; x2: number; y2: number };
  leftLeg: { x1: number; y1: number; x2: number; y2: number };
  rightLeg: { x1: number; y1: number; x2: number; y2: number };
  strokeWidth: number;
  labelBox: { x: number; y: number; width: number; height: number; baselineY: number; fontSize: number };
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function nodeCenter(node: Pick<DiagramSvgNode, "x" | "y" | "width" | "height">): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

export function diagramPackagePath(node: Pick<DiagramSvgNode, "x" | "y" | "width" | "height">): string {
  const width = Math.max(0, node.width);
  const height = Math.max(0, node.height);
  const tabHeight = Math.min(18, height * 0.35);
  const maxTabSpan = Math.min(84, width * 0.85);
  const slope = maxTabSpan / 6;
  const tabWidth = maxTabSpan - slope;
  const tabY = node.y + tabHeight;
  const tabEndX = node.x + tabWidth + slope;
  return `M ${node.x} ${tabY} V ${node.y} H ${node.x + tabWidth} L ${tabEndX} ${tabY} H ${node.x + width} V ${node.y + height} H ${node.x} Z M ${node.x} ${tabY} H ${tabEndX}`;
}

export function diagramActorParts(node: Pick<DiagramSvgNode, "x" | "y" | "width" | "height">): DiagramActorParts {
  const width = Math.max(0, node.width);
  const height = Math.max(0, node.height);
  const centerX = node.x + width / 2;
  const labelHeight = Math.min(28, height * 0.24);
  const figureSlot = Math.max(0, height - labelHeight);
  const scale = Math.min(1, figureSlot / 132, (width * 0.88) / 60);
  const topPad = Math.min(14, Math.max(0, (figureSlot - 110 * scale) * (14 / 22)));
  const r = 13 * scale;
  const headCy = node.y + topPad + r;
  const neckY = headCy + r;
  const hipY = neckY + 52 * scale;
  const armY = neckY + 19 * scale;
  const armSpan = 30 * scale;
  const legSpan = 27 * scale;
  const footY = hipY + 32 * scale;
  const strokeWidth = Math.min(2, Math.max(1, 2 * scale));
  const fontSize = Math.min(12.5, Math.max(4, labelHeight * (12.5 / 28)));
  const labelY = node.y + height - labelHeight;
  const baselineY = labelY + labelHeight * 0.5;
  return {
    head: { cx: centerX, cy: headCy, r },
    body: { x1: centerX, y1: neckY, x2: centerX, y2: hipY },
    arms: { x1: centerX - armSpan, y1: armY, x2: centerX + armSpan, y2: armY },
    leftLeg: { x1: centerX, y1: hipY, x2: centerX - legSpan, y2: footY },
    rightLeg: { x1: centerX, y1: hipY, x2: centerX + legSpan, y2: footY },
    strokeWidth,
    labelBox: { x: node.x, y: labelY, width, height: labelHeight, baselineY, fontSize },
  };
}

export function isDiagramEdgeDashed(edge: { kind?: string; dashed?: boolean }): boolean {
  return edge.dashed === true || edge.kind === "dependency";
}

export function diagramSequenceMessageY(
  source: Pick<DiagramSvgNode, "y">,
  target: Pick<DiagramSvgNode, "y">,
  index: number,
): number {
  return Math.max(source.y, target.y) + 116 + index * 68;
}

export function diagramSequenceLifelineEndY(
  node: Pick<DiagramSvgNode, "y" | "height">,
  maxMessageY = 0,
): number {
  return Math.max(node.y + node.height, maxMessageY > 0 ? maxMessageY + 36 : 0);
}

function sequenceMaxMessageY(
  prototype: Pick<DiagramSvgInput, "diagramType" | "edges">,
  nodeMap: ReadonlyMap<string, Pick<DiagramSvgNode, "y">>,
): number {
  if (prototype.diagramType !== "sequence") return 0;
  let maxMessageY = 0;
  for (let index = 0; index < prototype.edges.length; index += 1) {
    const edge = prototype.edges[index]!;
    const source = nodeMap.get(edge.sourceId);
    const target = nodeMap.get(edge.targetId);
    if (source === undefined || target === undefined) continue;
    const y = diagramSequenceMessageY(source, target, index);
    if (y > maxMessageY) maxMessageY = y;
  }
  return maxMessageY;
}

function nodeShape(node: DiagramSvgNode, maxSequenceMessageY: number): string {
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
    const headerHeight = Math.min(42, node.height);
    const endY = diagramSequenceLifelineEndY(node, maxSequenceMessageY);
    return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${headerHeight}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><line x1="${center.x}" y1="${node.y + headerHeight}" x2="${center.x}" y2="${endY}" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="7 7"/>`;
  }
  if (node.shape === "database") {
    return `<rect x="${node.x}" y="${node.y + 8}" width="${node.width}" height="${Math.max(0, node.height - 16)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><ellipse cx="${node.x + node.width / 2}" cy="${node.y + 8}" rx="${node.width / 2}" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><ellipse cx="${node.x + node.width / 2}" cy="${node.y + node.height - 8}" rx="${node.width / 2}" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  const center = nodeCenter(node);
  if (node.shape === "actor") {
    const actor = diagramActorParts(node);
    return `<g fill="none" stroke="${stroke}" stroke-width="${actor.strokeWidth}"><circle cx="${actor.head.cx}" cy="${actor.head.cy}" r="${actor.head.r}"/><line x1="${actor.body.x1}" y1="${actor.body.y1}" x2="${actor.body.x2}" y2="${actor.body.y2}"/><line x1="${actor.arms.x1}" y1="${actor.arms.y1}" x2="${actor.arms.x2}" y2="${actor.arms.y2}"/><line x1="${actor.leftLeg.x1}" y1="${actor.leftLeg.y1}" x2="${actor.leftLeg.x2}" y2="${actor.leftLeg.y2}"/><line x1="${actor.rightLeg.x1}" y1="${actor.rightLeg.y1}" x2="${actor.rightLeg.x2}" y2="${actor.rightLeg.y2}"/></g>`;
  }
  if (node.shape === "initial") return `<circle cx="${center.x}" cy="${center.y}" r="${Math.min(node.width, node.height) * .22}" fill="${stroke}"/>`;
  if (node.shape === "final") {
    const radius = Math.min(node.width, node.height);
    return `<circle cx="${center.x}" cy="${center.y}" r="${radius * .25}" fill="none" stroke="${stroke}" stroke-width="2"/><circle cx="${center.x}" cy="${center.y}" r="${radius * .13}" fill="${stroke}"/>`;
  }
  if (node.shape === "class" || node.shape === "object") return `${rect(7)}<line x1="${node.x}" y1="${node.y + Math.min(42, node.height / 2)}" x2="${node.x + node.width}" y2="${node.y + Math.min(42, node.height / 2)}" stroke="${stroke}" stroke-width="1.5"/>`;
  if (node.shape === "component") {
    return `${rect(8)}<g fill="${fill}" stroke="${stroke}" stroke-width="1.5"><rect x="${node.x + node.width - 34}" y="${node.y + 15}" width="18" height="12" rx="2"/><rect x="${node.x + node.width - 39}" y="${node.y + 18}" width="9" height="5" rx="1"/><rect x="${node.x + node.width - 39}" y="${node.y + 26}" width="9" height="5" rx="1"/></g>`;
  }
  if (node.shape === "artifact" || node.shape === "document") {
    const fold = Math.min(18, node.width / 3, node.height / 3);
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.width - fold} L ${node.x + node.width} ${node.y + fold} V ${node.y + node.height} H ${node.x} Z" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><path d="M ${node.x + node.width - fold} ${node.y} V ${node.y + fold} H ${node.x + node.width}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "device") {
    const depth = Math.min(12, node.width / 4, node.height / 4);
    return `<path d="M ${node.x + depth} ${node.y} H ${node.x + node.width} V ${node.y + node.height - depth} L ${node.x + node.width - depth} ${node.y + node.height} H ${node.x} V ${node.y + depth} Z" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><path d="M ${node.x} ${node.y + depth} L ${node.x + depth} ${node.y} M ${node.x + node.width - depth} ${node.y + node.height} L ${node.x + node.width} ${node.y + node.height - depth}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`;
  }
  if (node.shape === "package") return `<path d="${diagramPackagePath(node)}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
  if (node.shape === "port") return rect(3);
  if (node.shape === "topic") return rect(Math.min(28, node.height / 2));
  if (node.shape === "start") return rect(node.height / 2);
  return rect(node.shape === "rounded" ? 8 : 3);
}

export function diagramEdgeAnchors(
  source: Pick<DiagramSvgNode, "x" | "y" | "width" | "height" | "shape">,
  target: Pick<DiagramSvgNode, "x" | "y" | "width" | "height" | "shape">,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const contains = (outer: Pick<DiagramSvgNode, "x" | "y" | "width" | "height" | "shape">, inner: Pick<DiagramSvgNode, "x" | "y" | "width" | "height" | "shape">) => outer.shape === "boundary" && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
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

export function diagramSelfLoopRoute(
  node: Pick<DiagramSvgNode, "x" | "y" | "width" | "height" | "shape">,
  options?: { diagramType?: DiagramType; index?: number },
): DiagramEdgeRoute {
  if (options?.diagramType === "sequence") {
    const y = diagramSequenceMessageY(node, node, options.index ?? 0);
    const x = node.x + node.width / 2;
    const loopWidth = 42;
    const loopHeight = 26;
    return {
      path: `M ${x} ${y} H ${x + loopWidth} V ${y + loopHeight} H ${x}`,
      label: { x: x + loopWidth + 8, y: y - 6 },
    };
  }
  const x = node.x + node.width;
  const y = node.y + node.height / 2;
  const dy = Math.min(12, Math.max(4, node.height * 0.25));
  return {
    path: `M ${x} ${y - dy} C ${x + 56} ${y - 56}, ${x + 56} ${y + 56}, ${x} ${y + dy}`,
    label: { x: x + 44, y: y - 36 },
  };
}

export function diagramEdgeRoute(
  diagramType: DiagramType,
  source: Pick<DiagramSvgNode, "id" | "x" | "y" | "width" | "height" | "shape">,
  target: Pick<DiagramSvgNode, "id" | "x" | "y" | "width" | "height" | "shape">,
  index: number,
): DiagramEdgeRoute {
  if (source.id === target.id) {
    return diagramSelfLoopRoute(source, { diagramType, index });
  }
  if (diagramType === "sequence") {
    const y = diagramSequenceMessageY(source, target, index);
    const startX = source.x + source.width / 2;
    const endX = target.x + target.width / 2;
    return { path: `M ${startX} ${y} L ${endX} ${y}`, label: { x: (startX + endX) / 2, y: y - 10 } };
  }
  const { start, end } = diagramEdgeAnchors(source, target);
  if (diagramType === "brainstorm" || diagramType === "mindmap") {
    const offset = Math.max(70, Math.abs(end.x - start.x) * .45);
    const direction = end.x >= start.x ? 1 : -1;
    return { path: `M ${start.x} ${start.y} C ${start.x + offset * direction} ${start.y}, ${end.x - offset * direction} ${end.y}, ${end.x} ${end.y}`, label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 - 10 } };
  }
  if (diagramType === "communication" || Math.abs(start.x - end.x) < 2 || Math.abs(start.y - end.y) < 2) {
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
  if (node.shape === "actor") {
    const actor = diagramActorParts(node);
    const lineHeight = actor.labelBox.fontSize * 1.15;
    return textElement(lines, center.x, actor.labelBox.baselineY, node.color, { size: actor.labelBox.fontSize, lineHeight });
  }
  if (node.shape === "lifeline") return textElement(lines, center.x, node.y + Math.min(26, node.height * 0.65), node.color, { size: 12.5 });
  if (node.shape === "class" || node.shape === "object") {
    const [title = "", ...details] = lines;
    return `${textElement([title], center.x, node.y + 27, node.color, { weight: 700, size: 12.5 })}${textElement(details, node.x + 12, node.y + 63, node.color, { anchor: "start", weight: 500, size: 11.5, lineHeight: 15 })}`;
  }
  if (node.shape === "package") {
    const tabHeight = Math.min(18, Math.max(0, node.height) * 0.35);
    const bodyHeight = Math.max(12, node.height - tabHeight);
    const bodyCenterY = node.y + tabHeight + bodyHeight / 2;
    const size = Math.min(13.5, Math.max(6, Math.max(8, bodyHeight - 12) / Math.max(1, lines.length) / 1.2));
    const lineHeight = size * 1.2;
    const firstY = bodyCenterY - ((lines.length - 1) * lineHeight) / 2 + size * .35;
    return textElement(lines, center.x, firstY, node.color, { size, lineHeight });
  }
  const size = Math.min(13.5, Math.max(6, (node.height - 16) / Math.max(1, lines.length) / 1.2));
  const lineHeight = size * 1.2;
  const firstY = center.y - ((lines.length - 1) * lineHeight) / 2 + size * .35;
  return textElement(lines, center.x, firstY, node.color, { size, lineHeight });
}

function computeDiagramSvgBounds(
  prototype: DiagramSvgInput,
  nodeMap: ReadonlyMap<string, DiagramSvgNode>,
  maxSequenceMessageY: number,
) {
  let minX = 0;
  let minY = 0;
  let maxX = prototype.width;
  let maxY = prototype.height;

  for (let i = 0; i < prototype.nodes.length; i += 1) {
    const node = prototype.nodes[i]!;
    if (node.x - 24 < minX) minX = node.x - 24;
    if (node.y - 24 < minY) minY = node.y - 24;
    if (node.x + node.width + 72 > maxX) maxX = node.x + node.width + 72;
    const nodeBottom = node.shape === "lifeline"
      ? diagramSequenceLifelineEndY(node, maxSequenceMessageY)
      : node.y + node.height;
    if (nodeBottom + 24 > maxY) maxY = nodeBottom + 24;
  }

  if (maxSequenceMessageY > 0 && maxSequenceMessageY + 60 > maxY) {
    maxY = maxSequenceMessageY + 60;
  }

  for (let index = 0; index < prototype.edges.length; index += 1) {
    const edge = prototype.edges[index]!;
    const source = nodeMap.get(edge.sourceId);
    const target = nodeMap.get(edge.targetId);
    if (source === undefined || target === undefined) continue;
    const route = diagramEdgeRoute(prototype.diagramType, source, target, index);
    if (source.id === target.id) {
      if (prototype.diagramType === "sequence") {
        const loopRight = source.x + source.width / 2 + 66;
        const loopBottom = diagramSequenceMessageY(source, target, index) + 50;
        if (loopRight > maxX) maxX = loopRight;
        if (loopBottom > maxY) maxY = loopBottom;
      } else {
        const loopRight = source.x + source.width + 80;
        const centerY = source.y + source.height / 2;
        if (loopRight > maxX) maxX = loopRight;
        if (centerY - 68 < minY) minY = centerY - 68;
        if (centerY + 68 > maxY) maxY = centerY + 68;
      }
    }
    const lines = (edge.label ?? "").split("\n");
    let maxLineWidth = 0;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      const line = lines[lineIdx]!;
      let width = 0;
      for (const character of line) {
        width += /[\u2e80-\uffff]/u.test(character) ? 12 : 7;
      }
      if (width > maxLineWidth) maxLineWidth = width;
    }
    const halfWidth = maxLineWidth / 2 + 8;
    const labelAnchorStart = source.id === target.id && prototype.diagramType === "sequence";
    const labelLeft = labelAnchorStart ? route.label.x - 8 : route.label.x - halfWidth;
    const labelRight = labelAnchorStart ? route.label.x + maxLineWidth + 16 : route.label.x + halfWidth;
    const labelTop = route.label.y - 20;
    const labelBottom = route.label.y + lines.length * 16 + 24;
    if (labelLeft < minX) minX = labelLeft;
    if (labelTop < minY) minY = labelTop;
    if (labelRight > maxX) maxX = labelRight;
    if (labelBottom > maxY) maxY = labelBottom;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(1, Math.ceil(maxX - minX)),
    height: Math.max(1, Math.ceil(maxY - minY)),
  };
}

export function diagramSvgBounds(prototype: DiagramSvgInput) {
  const nodeMap = new Map(prototype.nodes.map((node) => [node.id, node]));
  const maxSequenceMessageY = sequenceMaxMessageY(prototype, nodeMap);
  return computeDiagramSvgBounds(prototype, nodeMap, maxSequenceMessageY);
}

export function renderDiagramSvg(prototype: DiagramSvgInput): string {
  const nodeMap = new Map(prototype.nodes.map((node) => [node.id, node]));
  const maxSequenceMessageY = sequenceMaxMessageY(prototype, nodeMap);
  const bounds = computeDiagramSvgBounds(prototype, nodeMap, maxSequenceMessageY);
  const edges = prototype.edges.map((edge, index) => {
    const source = nodeMap.get(edge.sourceId);
    const target = nodeMap.get(edge.targetId);
    if (source === undefined || target === undefined) return "";
    const route = diagramEdgeRoute(prototype.diagramType, source, target, index);
    const labelAnchor = source.id === target.id && prototype.diagramType === "sequence" ? "start" : "middle";
    const label = edge.label === undefined ? "" : textElement(edge.label.split("\n"), route.label.x, route.label.y, "#374151", { anchor: labelAnchor, size: 12, weight: 500, halo: true });
    const marker = edge.kind === "association" ? "" : ' marker-end="url(#arrow)"';
    const dashed = isDiagramEdgeDashed(edge as { kind?: string; dashed?: boolean }) ? ' stroke-dasharray="7 5"' : "";
    return `<g><path d="${route.path}" fill="none" stroke="#475569" stroke-width="1.6"${dashed}${marker}/>${label}</g>`;
  }).join("");
  const renderNode = (node: DiagramSvgNode) => `<g data-node-id="${xml(node.id)}"><title>${xml(node.label)}</title>${nodeShape(node, maxSequenceMessageY)}${nodeLabel(node)}</g>`;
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
