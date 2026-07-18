import { diagramToSvg } from "./diagram-export";
import type { Prototype, UiNode } from "./model";

function html(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function nodeHtml(node: UiNode): string {
  const style = `left:${node.x}px;top:${node.y}px;width:${node.width}px;height:${node.height}px;background:${node.fill};color:${node.color};border-radius:${node.borderRadius ?? 10}px`;
  const content = node.kind === "image" ? `<span class="image-mark">Image</span>` : html(node.text ?? node.label);
  if (node.targetPageId !== undefined) return `<button class="node ${node.kind}" style="${style}" onclick="showPage('${html(node.targetPageId)}')">${content}</button>`;
  return `<div class="node ${node.kind}" style="${style}">${content}</div>`;
}

export function prototypePreviewHtml(prototype: Prototype): string {
  if (prototype.kind === "diagram") {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#efeee9;display:grid;place-items:center;min-height:100%;font-family:Inter,Arial,sans-serif}svg{max-width:96vw;max-height:94vh;box-shadow:0 24px 70px #17202b22;border-radius:18px}</style></head><body>${diagramToSvg(prototype)}</body></html>`;
  }
  if (prototype.kind === "blank") {
    return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:48px;background:#f7f6f2;font-family:Inter,Arial,sans-serif}.board{position:relative;width:${prototype.width}px;height:${prototype.height}px;background:white;border-radius:20px;overflow:hidden}.node{position:absolute;display:grid;place-items:center;border:1px solid #d8d8d2}</style></head><body><div class="board">${prototype.nodes.map(nodeHtml).join("")}</div></body></html>`;
  }
  const firstPageId = prototype.pages[0]?.id ?? "";
  const pages = prototype.pages.map((page, index) => `<section id="${html(page.id)}" class="page${index === 0 ? " active" : ""}" style="width:${page.width}px;height:${page.height}px;background:${page.background}">${page.nodes.map(nodeHtml).join("")}</section>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#eae9e4;font-family:Inter,Arial,sans-serif}body{display:grid;place-items:center;padding:32px}.page{display:none;position:relative;overflow:hidden;border-radius:24px;box-shadow:0 25px 90px #18202d2b}.page.active{display:block}.node{position:absolute;border:1px solid #d7d7d0;padding:10px;text-align:left;font:600 14px/1.35 Inter,Arial,sans-serif}.node.container{font-size:18px}.node.icon,.node.image{display:grid;place-items:center}.image-mark{opacity:.55}button.node{cursor:pointer}</style></head><body>${pages}<script>function showPage(id){document.querySelectorAll('.page').forEach(function(page){page.classList.toggle('active',page.id===id)});}showPage('${html(firstPageId)}');</script></body></html>`;
}
