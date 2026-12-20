import { renderHtmlPrototypeHtml, renderUiPrototypeHtml } from "@societas/prototype-artifacts";
import { prototypeDocumentForContext } from "./product-adapter";
import { diagramToSvg } from "./diagram-export";
import type { Prototype, UiNode } from "./model";

function html(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:";

function nodeHtml(node: UiNode): string {
  const style = `left:${node.x}px;top:${node.y}px;width:${node.width}px;height:${node.height}px;background:${html(node.fill)};color:${html(node.color)};border-radius:${node.borderRadius ?? 10}px;font-size:${node.fontSize ?? 14}px`;
  const content = node.kind === "image" ? `<span class="image-mark" aria-hidden="true">◇</span><span class="image-alt">${html(node.alt ?? node.label)}</span>` : node.kind === "container" ? "" : html(node.text ?? node.label);
  return `<div class="node ${node.kind}${node.kind === "container" && node.parentId === undefined ? " root" : ""}" style="${style}">${content}</div>`;
}

export function prototypePreviewHtml(prototype: Prototype, mobilePreview?: { embedded: boolean; initialPageId?: string }): string {
  if (prototype.kind === "diagram") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><style>html,body{margin:0;background:#efeee9;display:grid;place-items:center;min-height:100%;font-family:Inter,Arial,sans-serif}svg{max-width:96vw;max-height:94vh;box-shadow:0 24px 70px #17202b22;border-radius:18px}</style></head><body>${diagramToSvg(prototype)}</body></html>`;
  }
  if (prototype.kind === "blank") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#f7f6f2;font-family:Inter,Arial,sans-serif}.board{position:absolute;left:50%;top:50%;width:${prototype.width}px;height:${prototype.height}px;background:white;border-radius:20px;overflow:hidden;transform-origin:center}.node{position:absolute;display:grid;place-items:center;border:1px solid #d8d8d2}</style></head><body><div class="board">${prototype.nodes.map(nodeHtml).join("")}</div><script>function fit(){var board=document.querySelector('.board');var scale=Math.min((innerWidth-64)/board.offsetWidth,(innerHeight-64)/board.offsetHeight,1);board.style.transform='translate(-50%,-50%) scale('+scale+')';}addEventListener('resize',fit);fit();</script></body></html>`;
  }
  const document = prototypeDocumentForContext(prototype);
  if (document.kind === "html") return renderHtmlPrototypeHtml(document);
  if (document.kind !== "ui") throw new Error("Expected a UI prototype.");
  const selected = mobilePreview?.initialPageId ?? (prototype.kind === "mobile" || prototype.kind === "web" ? prototype.activePageId : undefined);
  return renderUiPrototypeHtml(document, {
    sourceRevisionId: prototype.artifactRevisionId,
    initialPageId: selected !== undefined && document.pages[selected] !== undefined ? selected : undefined,
    ...(mobilePreview === undefined ? {} : { embedded: mobilePreview.embedded, syncPreviewScreen: true }),
  });
}
