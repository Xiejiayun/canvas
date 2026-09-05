import { diagramToSvg } from "./diagram-export";
import type { Prototype, UiNode } from "./model";

function html(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function scriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:";

function nodeHtml(node: UiNode): string {
  const style = `left:${node.x}px;top:${node.y}px;width:${node.width}px;height:${node.height}px;background:${node.fill};color:${node.color};border-radius:${node.borderRadius ?? 10}px`;
  const content = node.kind === "image" ? `<span class="image-mark" aria-hidden="true">◇</span><span class="image-alt">${html(node.alt ?? node.label)}</span>` : node.kind === "container" ? "" : html(node.text ?? node.label);
  if (node.targetPageId !== undefined) return `<button class="node ${node.kind}" style="${style}" onclick="showPage(${html(scriptString(node.targetPageId))})">${content}</button>`;
  return `<div class="node ${node.kind}" style="${style}">${content}</div>`;
}

export function prototypePreviewHtml(prototype: Prototype): string {
  if (prototype.kind === "diagram") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><style>html,body{margin:0;background:#efeee9;display:grid;place-items:center;min-height:100%;font-family:Inter,Arial,sans-serif}svg{max-width:96vw;max-height:94vh;box-shadow:0 24px 70px #17202b22;border-radius:18px}</style></head><body>${diagramToSvg(prototype)}</body></html>`;
  }
  if (prototype.kind === "blank") {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#f7f6f2;font-family:Inter,Arial,sans-serif}.board{position:absolute;left:50%;top:50%;width:${prototype.width}px;height:${prototype.height}px;background:white;border-radius:20px;overflow:hidden;transform-origin:center}.node{position:absolute;display:grid;place-items:center;border:1px solid #d8d8d2}</style></head><body><div class="board">${prototype.nodes.map(nodeHtml).join("")}</div><script>function fit(){var board=document.querySelector('.board');var scale=Math.min((innerWidth-64)/board.offsetWidth,(innerHeight-64)/board.offsetHeight,1);board.style.transform='translate(-50%,-50%) scale('+scale+')';}addEventListener('resize',fit);fit();</script></body></html>`;
  }
  const firstPageId = prototype.pages[0]?.id ?? "";
  const pages = prototype.pages.map((page, index) => `<section id="${html(page.id)}" class="page${index === 0 ? " active" : ""}" style="width:${page.width}px;height:${page.height}px;background:${page.background}">${page.nodes.map(nodeHtml).join("")}</section>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}"><style>*{box-sizing:border-box}html,body{width:100%;height:100%;margin:0;overflow:hidden;background:#eae9e4;font-family:Inter,Arial,sans-serif}.page{display:none;position:absolute;left:50%;top:50%;overflow:hidden;border-radius:24px;box-shadow:0 25px 90px #18202d2b;transform-origin:center}.page.active{display:block}.node{position:absolute;border:1px solid #d7d7d0;padding:10px;text-align:left;font:600 14px/1.35 Inter,Arial,sans-serif}.node.container{font-size:18px}.node.icon,.node.image{display:grid;place-items:center}.node.image{align-content:center;gap:8px;border-color:#94a3b861!important;background-color:#e8edf3!important;background-image:radial-gradient(circle at 72% 24%,#ffffffb8 0 7%,transparent 8%),linear-gradient(145deg,transparent 52%,#64748b26 53% 70%,transparent 71%),linear-gradient(35deg,#47556924 0 38%,transparent 39%)!important;color:#526173!important;text-align:center}.image-mark{display:grid;width:34px;height:34px;place-items:center;border:1px solid #64748b38;border-radius:10px;background:#ffffffa3;font-size:22px}.image-alt{display:-webkit-box;max-width:82%;overflow:hidden;font-weight:500;-webkit-box-orient:vertical;-webkit-line-clamp:2}button.node{cursor:pointer}</style></head><body>${pages}<script>function fitPage(){var page=document.querySelector('.page.active');if(!page)return;var scale=Math.min((innerWidth-64)/page.offsetWidth,(innerHeight-64)/page.offsetHeight,1);page.style.transform='translate(-50%,-50%) scale('+scale+')';}function showPage(id){document.querySelectorAll('.page').forEach(function(page){page.classList.toggle('active',page.id===id)});requestAnimationFrame(fitPage);}addEventListener('resize',fitPage);showPage(${scriptString(firstPageId)});</script></body></html>`;
}
