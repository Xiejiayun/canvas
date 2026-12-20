import type { UiNode, UiPage, UiPrototypeDocument } from "./contracts.js";
import { validatePrototypeArtifactDocumentLight } from "./light-validation.js";
import { UI_PROTOTYPE_CSS } from "./ui-renderer-css.js";
import { UI_PROTOTYPE_SCRIPT } from "./ui-renderer-runtime.js";
import { resolveUiPresentation } from "./ui-presentation.js";

export { UI_PROTOTYPE_CSS } from "./ui-renderer-css.js";
export { UI_PROTOTYPE_SCRIPT, UI_PROTOTYPE_RUNTIME_SOURCE } from "./ui-renderer-runtime.js";

export interface UiPrototypeHtmlOptions {
  title?: string;
  builderVersion?: string;
  sourceRevisionId?: string;
  mode?: "interactive" | "print";
  pageIds?: string[];
  /** Render only the app surface without preview controls. */
  embedded?: boolean;
  initialPageId?: string;
  syncPreviewScreen?: boolean;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, nested]) => [key, sortedJson(nested)]));
}

function scriptJson(value: unknown): string {
  return JSON.stringify(sortedJson(value)).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function nodeVisibilityRule(document: UiPrototypeDocument, node: UiNode): boolean {
  const rule = node.visibleWhen;
  if (rule === undefined) return true;
  const value = document.experience?.initialState?.[rule.key] ?? "";
  if (rule.operator === "includes") return rule.value.toLocaleLowerCase().includes(value.toLocaleLowerCase());
  return rule.operator === "equals" ? value === rule.value : value !== rule.value;
}

function initialVisibility(document: UiPrototypeDocument, page: UiPage, node: UiNode): boolean {
  const seen = new Set<string>();
  for (let current: UiNode | undefined = node; current !== undefined; current = current.parentId === undefined ? undefined : page.nodes[current.parentId]) {
    if (seen.has(current.id)) return false;
    seen.add(current.id);
    if (!nodeVisibilityRule(document, current)) return false;
  }
  return true;
}

function ancestorDepth(page: UiPage, node: UiNode): number {
  let depth = 0;
  const seen = new Set<string>([node.id]);
  for (let parentId = node.parentId; parentId !== undefined; parentId = page.nodes[parentId]?.parentId) {
    if (seen.has(parentId)) break;
    seen.add(parentId);
    depth += 1;
  }
  return depth;
}

function staticNode(document: UiPrototypeDocument, page: UiPage, node: UiNode): string {
  const responsive = document.experience?.layout === "responsive";
  const resolve = (value: string): string => value.startsWith("token:") ? String(document.experience!.tokens[value.slice(6)]) : value;
  const styles = responsive
    ? [`--node-basis:${Math.min(node.width, 400)}px`, `--node-grow:${node.width}`]
    : [`left:${node.x}px`, `top:${node.y}px`, `width:${node.width}px`, `height:${node.height}px`];
  if (node.type === "container") {
    styles.push(`--node-gap:${node.gap ?? 16}px`, `--node-padding:${node.padding ?? (node.parentId ? 0 : 24)}px`);
    if (node.fill !== undefined) styles.push(`background:${resolve(node.fill)}`);
  }
  if (node.type === "text") {
    styles.push(`font-size:${node.fontSize / 16}rem`);
    if (node.color !== undefined) styles.push(`color:${resolve(node.color)}`);
  }
  if (node.type === "image") styles.push(`--image-height:${Math.min(node.height, 360)}px`);
  const cssProperties = { background: "background", color: "color", borderColor: "border-color", radius: "border-radius", fontSize: "font-size", fontFamily: "font-family", fontWeight: "font-weight", lineHeight: "line-height", align: "text-align" };
  const presentationStyles: string[] = [];
  for (const [name, value] of Object.entries(resolveUiPresentation(node.presentation, document.experience))) {
    const property = cssProperties[name as keyof typeof cssProperties];
    if (property !== undefined) presentationStyles.push(`${property}:${name === "fontSize" ? `${Number(value) / 16}rem` : `${value}${name === "radius" ? "px" : ""}`}`);
  }
  if (node.presentation?.borderColor) presentationStyles.push("border-style:solid", "border-width:1px");
  if (node.type !== "input") styles.push(...presentationStyles);
  const className = `deliverable-node ${node.type}${node.type === "container" ? ` ${node.layout}${node.parentId === undefined ? " root" : ""}` : ""}`;
  const attributes = `class="${className}" style="${escapeHtml(styles.join(";"))}" data-node-id="${escapeHtml(node.id)}"${initialVisibility(document, page, node) ? "" : " hidden"}`;
  if (node.type === "button") return `<button type="button" ${attributes}>${escapeHtml(node.label)}</button>`;
  if (node.type === "input") {
    const id = `print-${page.id}-${node.id}`;
    const value = document.experience?.initialState?.[node.fieldName ?? node.id] ?? "";
    const controlAttributes = `id="${escapeHtml(id)}" class="deliverable-control" style="${escapeHtml(presentationStyles.join(";"))}"`;
    const placeholderOption = node.options?.some(option => option.value === "") ? "" : `<option value="">${escapeHtml(node.placeholder)}</option>`;
    const control = node.inputType === "select"
      ? `<select ${controlAttributes}>${placeholderOption}${(node.options ?? []).map(option => `<option value="${escapeHtml(option.value)}"${value === option.value ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}</select>`
      : `<input ${controlAttributes} type="${node.inputType ?? "text"}" value="${escapeHtml(value)}" placeholder="${escapeHtml(node.placeholder)}">`;
    return `<div ${attributes}><label for="${escapeHtml(id)}">${escapeHtml(node.label ?? node.placeholder)}${node.required ? " (required)" : ""}</label>${control}${node.helpText ? `<span class="deliverable-help">${escapeHtml(node.helpText)}</span>` : ""}</div>`;
  }
  if (node.type === "image") return `<div ${attributes} role="img" aria-label="Image placeholder: ${escapeHtml(node.alt)}"><strong>Image placeholder</strong><span>${escapeHtml(node.alt)}</span></div>`;
  if (node.type === "text") return `<p ${attributes}>${escapeHtml(node.text)}</p>`;
  return `<div ${attributes}>${responsive ? node.childIds.map(id => staticNode(document, page, page.nodes[id]!)).join("") : ""}</div>`;
}

function printPages(document: UiPrototypeDocument, pageIds: string[]): string {
  const responsive = document.experience?.layout === "responsive";
  const rank = { container: 0, image: 1, input: 2, text: 3, button: 4 };
  return `<main class="canvas-render-document" data-page-count="${pageIds.length}">${pageIds.map((pageId, index) => {
    const page = document.pages[pageId]!;
    const nodes = responsive
      ? page.rootNodeIds.map(id => page.nodes[id]!)
      : Object.values(page.nodes).sort((left, right) => rank[left.type] - rank[right.type] || (left.type === "container" && right.type === "container" ? ancestorDepth(page, left) - ancestorDepth(page, right) || right.width * right.height - left.width * left.height || left.id.localeCompare(right.id) : left.id.localeCompare(right.id)));
    return `<section class="canvas-render-sheet"><header><strong>${escapeHtml(page.name)}</strong><span>${index + 1} / ${pageIds.length}</span></header><div class="${responsive ? "deliverable-responsive" : "deliverable-fixed"}"><div class="deliverable-page canvas-render-page" data-page-id="${escapeHtml(page.id)}" style="width:${page.width}px;${responsive ? `min-height:${page.height}px` : `height:${page.height}px`}" aria-label="${escapeHtml(page.name)}">${nodes.map(node => staticNode(document, page, node)).join("")}</div></div></section>`;
  }).join("")}</main>`;
}

/** Render validated data only; callers cannot supply executable scripts or HTML. */
export function renderUiPrototypeHtml(document: UiPrototypeDocument, options: UiPrototypeHtmlOptions = {}): string {
  validatePrototypeArtifactDocumentLight(document);
  if (document.kind !== "ui") throw new Error("UI renderer requires a UI prototype document");
  const print = options.mode === "print";
  const pageIds = options.pageIds ?? document.pageOrder;
  if (pageIds.length === 0 || pageIds.some(id => document.pages[id] === undefined) || new Set(pageIds).size !== pageIds.length) throw new Error("UI renderer page selection is invalid");
  if (!print && options.pageIds !== undefined) throw new Error("Page selection is only supported in print mode");
  if (options.initialPageId !== undefined && document.pages[options.initialPageId] === undefined) throw new Error("UI renderer initial page is invalid");
  const title = escapeHtml(options.title ?? document.name);
  const metadata = [options.builderVersion === undefined ? "" : `<meta name="canvas:builder" content="${escapeHtml(options.builderVersion)}">`, options.sourceRevisionId === undefined ? "" : `<meta name="canvas:source-revision" content="${escapeHtml(options.sourceRevisionId)}">`].join("");
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; base-uri 'none'; form-action 'none'${print ? "" : "; script-src 'unsafe-inline'"}`;
  const runtimeOptions = { embedded: options.embedded ?? false, initialPageId: options.initialPageId, syncPreviewScreen: options.syncPreviewScreen };
  const content = print ? printPages(document, pageIds) : `<div id="prototype-root"></div><script>(()=>{const prototype=${scriptJson(document)};${UI_PROTOTYPE_SCRIPT}\nmountUiPrototype(document.getElementById("prototype-root"),prototype,${scriptJson(runtimeOptions)});})();</script>`;
  return `<!doctype html>\n<html lang="${escapeHtml(document.experience?.language ?? "en")}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content"><meta name="color-scheme" content="light"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">${metadata}<title>${title}</title><style>${UI_PROTOTYPE_CSS}</style></head><body${print ? ' class="canvas-render-body"' : ""}>${content}</body></html>\n`;
}
