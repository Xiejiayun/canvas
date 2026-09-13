import { createHash } from "node:crypto";

import { diagramSvgBounds, diagramSvgNodeShape, diagramSvgNodeStyle, renderDiagramSvg, type DiagramPrototypeDocument, type DiagramSvgInput } from "@societas/prototype-artifacts";
import type { UiDeliverableRenderer } from "./ui-deliverable-renderer.js";
import type { UiRenderDocument } from "./ui-deliverable.js";

function diagramSvgInput(document: DiagramPrototypeDocument): DiagramSvgInput {
  return {
    title: document.name, diagramType: document.diagramType, width: 960, height: 620,
    nodes: document.nodeOrder.flatMap((id) => {
      const node = document.nodes[id];
      return node === undefined ? [] : [{ ...node, shape: diagramSvgNodeShape(node.type), ...diagramSvgNodeStyle(node.type) }];
    }),
    edges: document.edgeOrder.flatMap((id) => {
      const edge = document.edges[id];
      return edge === undefined ? [] : [{ id: edge.id, sourceId: edge.sourceNodeId, targetId: edge.targetNodeId, kind: edge.kind, ...(edge.label === undefined ? {} : { label: edge.label }) }];
    }),
  };
}

export function diagramToSvg(document: DiagramPrototypeDocument): string {
  return renderDiagramSvg(diagramSvgInput(document));
}

export function buildDiagramRenderDocument(document: DiagramPrototypeDocument): UiRenderDocument {
  const input = diagramSvgInput(document);
  const bounds = diagramSvgBounds(input);
  const scale = Math.min(1, 4096 / bounds.width, 4096 / bounds.height);
  const width = Math.max(1, Math.floor(bounds.width * scale));
  const height = Math.max(1, Math.floor(bounds.height * scale));
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'"><style>html,body{margin:0;background:white}.canvas-render-document,.canvas-render-page{width:${width}px;height:${height}px}.canvas-render-page svg{display:block;width:100%;height:100%}</style></head><body><main class="canvas-render-document"><div class="canvas-render-page">${renderDiagramSvg(input)}</div></main></body></html>`;
  return {
    html,
    htmlContentHash: `sha256:${createHash("sha256").update(html).digest("hex")}`,
    filenameBase: document.name.replaceAll(/[^a-z0-9_-]+/gi, "-").replaceAll(/^-|-$/g, "") || "diagram",
    pageCount: 1,
    viewportWidth: Math.max(320, width),
  };
}

export async function diagramToPng(document: DiagramPrototypeDocument, renderer: UiDeliverableRenderer, signal?: AbortSignal): Promise<Buffer> {
  const renderDocument = buildDiagramRenderDocument(document);
  const rendered = await renderer.render({ renderId: `diagram:${document.prototypeId}:${renderDocument.htmlContentHash}`, format: "png", document: renderDocument, ...(signal === undefined ? {} : { signal }) });
  return rendered.bytes;
}
