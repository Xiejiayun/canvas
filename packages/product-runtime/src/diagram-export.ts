import { createHash } from "node:crypto";

import { diagramSvgBounds, diagramSvgNodeShape, diagramSvgNodeStyle, renderDiagramSvg, type DiagramPrototypeDocument, type DiagramSvgInput } from "@societas/prototype-artifacts";
import type { DiagramRenderDocument, UiDeliverableRenderer } from "./ui-deliverable-renderer.js";

export const DIAGRAM_SVG_BUILDER_VERSION = "canvas-diagram-svg@1";
export const DIAGRAM_JSON_BUILDER_VERSION = "canvas-diagram-json@1";

export function diagramExportFilename(title: string, extension: "svg" | "png" | "json"): string {
  const sanitized = title
    .trim()
    .replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
    .replaceAll(/^[.-]+|[.-]+$/gu, "")
    .slice(0, 80);
  return `${sanitized || "diagram"}.${extension}`;
}

function diagramSvgInput(document: DiagramPrototypeDocument): DiagramSvgInput {
  return {
    title: document.name, diagramType: document.diagramType, width: 960, height: 620,
    nodes: document.nodeOrder.flatMap((id) => {
      const node = document.nodes[id];
      return node === undefined ? [] : [{ ...node, shape: diagramSvgNodeShape(node.type), ...diagramSvgNodeStyle(node.type) }];
    }),
    edges: document.edgeOrder.flatMap((id) => {
      const edge = document.edges[id];
      return edge === undefined ? [] : [{
        id: edge.id,
        sourceId: edge.sourceNodeId,
        targetId: edge.targetNodeId,
        kind: edge.kind,
        dashed: edge.kind === "dependency",
        ...(edge.label === undefined ? {} : { label: edge.label }),
      }];
    }),
  };
}

export function diagramToSvg(document: DiagramPrototypeDocument): string {
  return renderDiagramSvg(diagramSvgInput(document));
}

export function buildDiagramRenderDocument(document: DiagramPrototypeDocument): DiagramRenderDocument {
  const input = diagramSvgInput(document);
  const bounds = diagramSvgBounds(input);
  const scale = Math.min(1, 4096 / bounds.width, 4096 / bounds.height);
  const width = Math.max(1, Math.floor(bounds.width * scale));
  const height = Math.max(1, Math.floor(bounds.height * scale));
  const svg = renderDiagramSvg(input);
  return {
    svg,
    svgContentHash: `sha256:${createHash("sha256").update(svg).digest("hex")}`,
    widthPx: width,
    heightPx: height,
  };
}

export async function diagramToPng(document: DiagramPrototypeDocument, renderer: UiDeliverableRenderer, signal?: AbortSignal): Promise<Buffer> {
  const renderDocument = buildDiagramRenderDocument(document);
  if (renderer.renderDiagram === undefined) throw new Error("Native Diagram PNG rendering is unavailable.");
  const rendered = await renderer.renderDiagram({ renderId: `diagram:${document.prototypeId}:${renderDocument.svgContentHash}`, document: renderDocument, ...(signal === undefined ? {} : { signal }) });
  return rendered.bytes;
}
