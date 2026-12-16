import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import postcss from "postcss";
import valueParser from "postcss-value-parser";
import type { HtmlPrototypeDocument } from "./contracts.js";
import { renderHtmlPrototypeHtml } from "./html-renderer.js";
export type { HtmlLiveComputedStyle, HtmlLiveContentState, HtmlLiveEditableElement } from "./html-live-content-bridge.js";

export interface HtmlContentTarget {
  id: string;
  tagName: string;
  text: string;
  styles: { color?: string; backgroundColor?: string; fontSize?: string; textAlign?: string; fontWeight?: string };
}
type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
type Text = DefaultTreeAdapterMap["textNode"];
type StyleName = keyof HtmlContentTarget["styles"];
type LocatedTarget = HtmlContentTarget & { element: Element; start: number; end: number };
const PROPERTIES: Record<StyleName, string> = { color: "color", backgroundColor: "background-color", fontSize: "font-size", textAlign: "text-align", fontWeight: "font-weight" };
const UNSUPPORTED = new Set(["head", "script", "style", "template", "noscript", "svg", "math", "textarea", "select", "option", "title", "iframe", "object", "embed", "xmp", "plaintext", "noembed", "noframes"]);
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const COLOR_NAMES = new Set("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent currentcolor".split(" "));

function isElement(node: Node): node is Element { return "tagName" in node; }
function attribute(element: Element, name: string): string | undefined { return element.attrs.find(item => item.name === name)?.value; }
function escapeText(text: string): string { return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
function escapeAttribute(text: string): string { return escapeText(text).replaceAll('"', "&quot;"); }
function inlineStyles(element: Element): HtmlContentTarget["styles"] {
  const styles: HtmlContentTarget["styles"] = {};
  try {
    const root = postcss.parse(attribute(element, "style") ?? "", { from: undefined, map: false });
    for (const name of Object.keys(PROPERTIES) as StyleName[]) {
      const matches = root.nodes.filter(node => node.type === "decl" && node.prop.toLowerCase() === PROPERTIES[name]);
      const effective = [...matches].reverse().find(node => node.type === "decl" && node.important) ?? matches.at(-1);
      if (effective?.type === "decl") styles[name] = effective.value;
    }
  } catch { /* Text remains editable even when authored inline CSS needs a source correction. */ }
  return styles;
}

function inspect(source: string): { tree: DefaultTreeAdapterMap["document"]; targets: LocatedTarget[] } {
  const tree = parse(source, { sourceCodeLocationInfo: true });
  const targets: LocatedTarget[] = [];
  let elementOrdinal = 0;
  const walk = (node: Node, inBody: boolean, unsupported: boolean): void => {
    if (!isElement(node)) { if ("childNodes" in node) for (const child of node.childNodes) walk(child, inBody, unsupported); return; }
    const ordinal = elementOrdinal++;
    const blocked = unsupported || UNSUPPORTED.has(node.tagName) || node.namespaceURI !== "http://www.w3.org/1999/xhtml";
    const inside = inBody || node.tagName === "body";
    let boundary = 0, hasText = false, insertion = node.sourceCodeLocation?.startTag?.endOffset ?? 0;
    const target = (text: string, start: number, end: number): void => {
      // HTML error recovery can merge foster-parented text from both sides of a
      // table into one node whose source range contains the table itself. Such
      // ranges must stay in Source editing; replacing them would delete markup.
      if (source.slice(start, end).includes("<")) return;
      if (inside && !blocked && node.sourceCodeLocation?.startTag) targets.push({ id: `content-${ordinal}-${boundary}`, tagName: node.tagName, text, styles: inlineStyles(node), element: node, start, end });
    };
    for (const child of node.childNodes) {
      if (child.nodeName === "#text") {
        const text = child as Text;
        if (text.sourceCodeLocation) target(text.value, text.sourceCodeLocation.startOffset, text.sourceCodeLocation.endOffset);
        hasText = true;
      } else {
        if (!hasText) target("", insertion, insertion);
        walk(child, inside, blocked); boundary++; hasText = false;
        insertion = child.sourceCodeLocation?.endOffset ?? insertion;
      }
    }
    // Optional closing tags do not remove the text slot. Its insertion point is
    // still the end of the authored start tag (or the last authored child).
    if (!hasText && node.sourceCodeLocation?.startTag && !VOID_ELEMENTS.has(node.tagName)) target("", insertion, insertion);
  };
  walk(tree, false, false);
  return { tree, targets };
}

/** One authored direct text run per target; nested markup and runtime-only content are never flattened. */
export function getHtmlContentTargets(source: string, retainedTargetId?: string): HtmlContentTarget[] {
  return inspect(source).targets.filter(target => target.text.trim() || target.id === retainedTargetId).map(({ id, tagName, text, styles }) => ({ id, tagName, text, styles }));
}

/** Source identities for the live runtime; authored scripts and interaction attributes stay intact. */
export function instrumentHtmlLiveContent(source: string): string {
  const { tree, targets } = inspect(source);
  const elements = new Map<Element, Array<{ id: string; boundary: number; text: string }>>();
  for (const target of targets) {
    if (!target.text.trim()) continue;
    const slots = elements.get(target.element) ?? [];
    slots.push({ id: target.id, boundary: Number(target.id.split("-").at(-1)), text: target.text });
    elements.set(target.element, slots);
  }
  const walk = (node: Node): void => {
    if (isElement(node)) {
      node.attrs = node.attrs.filter(item => !["data-canvas-live-content", "data-canvas-live-selected", "data-canvas-live-editing", "data-canvas-live-empty", "data-canvas-selected", "data-canvas-content-id"].includes(item.name));
      const slots = elements.get(node);
      if (slots) node.attrs.push({ name: "data-canvas-live-content", value: JSON.stringify(slots) });
    }
    if ("childNodes" in node) for (const child of node.childNodes) walk(child);
  };
  walk(tree);
  return serialize(tree);
}

const COLOR_MIX_SPACES = new Set(["srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020", "lab", "oklab", "xyz", "xyz-d50", "xyz-d65", "hsl", "hwb", "lch", "oklch"]);
const HUE_INTERPOLATIONS = new Set(["shorter", "longer", "increasing", "decreasing"]);

function isCssNumberOrAngleOrPercent(value: string): boolean {
  return /^(?:none|[+-]?(?:\d+\.?\d*|\.\d+)(?:%|deg|rad|grad|turn)?)$/iu.test(value);
}

function isValidModernColorNode(node: valueParser.Node, depth = 0): boolean {
  if (depth > 4) return false;
  if (node.type === "word") {
    return COLOR_NAMES.has(node.value.toLowerCase()) || /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/iu.test(node.value);
  }
  if (node.type !== "function") return false;
  const fn = node.value.toLowerCase();
  const tokens = node.nodes.filter(item => item.type !== "space" && item.type !== "comment");
  if (fn === "var") {
    if (tokens.length === 1) return tokens[0]?.type === "word" && /^--[a-zA-Z0-9_-]+$/u.test(tokens[0].value);
    if (tokens.length === 3 && tokens[0]?.type === "word" && /^--[a-zA-Z0-9_-]+$/u.test(tokens[0].value) && tokens[1]?.type === "div" && tokens[1].value === ",") {
      return isValidModernColorNode(tokens[2]!, depth + 1);
    }
    return false;
  }
  if (fn === "rgb" || fn === "rgba" || fn === "hsl" || fn === "hsla" || fn === "oklch" || fn === "oklab") {
    const raw = valueParser.stringify(node).trim();
    if (fn.startsWith("rgb") || fn.startsWith("hsl")) {
      if (/^(?:rgb|hsl)a?\(\s*[+-]?(?:\d*\.)?\d+(?:deg|rad|grad|turn|%)?(?:\s*[,/]?\s+[+-]?(?:\d*\.)?\d+%?|\s*,\s*[+-]?(?:\d*\.)?\d+%?){2,3}\s*\)$/iu.test(raw)) return true;
    }
    // Channel values may be numbers/percentages/angles/`none` or `var(--token)` with optional `/ alpha`.
    const channels: valueParser.Node[] = [];
    let sawSlash = false;
    for (const token of tokens) {
      if (token.type === "div") {
        if (token.value === "/" && !sawSlash && channels.length === 3) { sawSlash = true; continue; }
        if (token.value === "," && !sawSlash && (fn.startsWith("rgb") || fn.startsWith("hsl"))) continue;
        return false;
      }
      if (token.type === "word" && isCssNumberOrAngleOrPercent(token.value)) { channels.push(token); continue; }
      if (token.type === "function" && token.value.toLowerCase() === "var" && isValidModernColorNode(token, depth + 1)) { channels.push(token); continue; }
      return false;
    }
    return sawSlash ? channels.length === 4 : channels.length === 3 || ((fn.startsWith("rgb") || fn.startsWith("hsl")) && channels.length === 4);
  }
  if (fn === "color-mix") {
    // color-mix(in <colorspace> [<hue> hue], <color> [<pct>], <color> [<pct>])
    const groups: valueParser.Node[][] = [[]];
    for (const token of tokens) {
      if (token.type === "div" && token.value === ",") groups.push([]);
      else groups.at(-1)!.push(token);
    }
    if (groups.length !== 3) return false;
    const spaceGroup = groups[0]!;
    if (spaceGroup.length !== 2 && spaceGroup.length !== 4) return false;
    if (spaceGroup[0]?.type !== "word" || spaceGroup[0].value.toLowerCase() !== "in") return false;
    if (spaceGroup[1]?.type !== "word" || !COLOR_MIX_SPACES.has(spaceGroup[1].value.toLowerCase())) return false;
    if (spaceGroup.length === 4) {
      if (spaceGroup[2]?.type !== "word" || !HUE_INTERPOLATIONS.has(spaceGroup[2].value.toLowerCase())) return false;
      if (spaceGroup[3]?.type !== "word" || spaceGroup[3].value.toLowerCase() !== "hue") return false;
    }
    for (const candidate of [groups[1]!, groups[2]!]) {
      if (candidate.length === 1) {
        if (!isValidModernColorNode(candidate[0]!, depth + 1)) return false;
      } else if (candidate.length === 2) {
        const [first, second] = candidate;
        const pct = (item: valueParser.Node) => item.type === "word" && /^[+-]?(?:\d+\.?\d*|\.\d+)%$/u.test(item.value);
        if (!((isValidModernColorNode(first!, depth + 1) && pct(second!)) || (pct(first!) && isValidModernColorNode(second!, depth + 1)))) return false;
      } else return false;
    }
    return true;
  }
  return false;
}

const COLOR_UNSAFE = /[;{}<>]|url\s*\(|expression\s*\(|javascript:/iu;

function isValidColorValue(value: string): boolean {
  if (!value || value.length > 512 || COLOR_UNSAFE.test(value) || /[\r\n\0\\]/u.test(value)) return false;
  const parsed = valueParser(value);
  const nodes = parsed.nodes.filter(node => node.type !== "space" && node.type !== "comment");
  if (nodes.length !== 1 || parsed.nodes.some(node => node.type === "comment")) return false;
  return isValidModernColorNode(nodes[0]!);
}

function validatedStyle(name: StyleName, raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  let valid = false;
  if (name === "color" || name === "backgroundColor") valid = isValidColorValue(value);
  else if (name === "fontSize") valid = /^(?:\d+(?:\.\d+)?|\.\d+)px$/u.test(value) && Number.parseFloat(value) >= 1 && Number.parseFloat(value) <= 512;
  else if (name === "textAlign") valid = /^(?:left|center|right|justify|start|end)$/u.test(value);
  else if (name === "fontWeight") valid = /^(?:normal|bold|bolder|lighter|[1-9]00)$/u.test(value);
  if (!valid) throw new Error(`Unsupported ${PROPERTIES[name]} value. Use a color, 1–512px font size, standard alignment, or font weight.`);
  return value;
}

/** Patch canonical source ranges only; unrelated markup, scripts, whitespace and entities retain their bytes. */
export function updateHtmlContent(source: string, targetId: string, change: { text?: string; styles?: Partial<HtmlContentTarget["styles"]> }): string {
  const target = inspect(source).targets.find(item => item.id === targetId);
  if (!target) throw new Error("This content is no longer available. Select it again from the current page.");
  const edits: Array<{ start: number; end: number; text: string }> = [];
  if (change.text !== undefined && change.text !== target.text) {
    if (typeof change.text !== "string" || change.text.length > 100_000) throw new Error("Content text must contain at most 100,000 characters.");
    edits.push({ start: target.start, end: target.end, text: escapeText(change.text) });
  }
  if (change.styles !== undefined && Object.keys(change.styles).length) {
    const original = attribute(target.element, "style") ?? "";
    const root = postcss.parse(original, { from: undefined, map: false });
    if (root.nodes.some(node => node.type !== "decl" && node.type !== "comment")) throw new Error("This inline style requires a correction in Source before editing its appearance.");
    for (const [name, raw] of Object.entries(change.styles)) {
      if (!Object.hasOwn(PROPERTIES, name) || typeof raw !== "string") throw new Error("Unsupported content style property.");
      const key = name as StyleName, value = validatedStyle(key, raw);
      const declarations = root.nodes.filter(node => node.type === "decl" && node.prop.toLowerCase() === PROPERTIES[key]);
      const existing = declarations.at(-1);
      for (const declaration of declarations) if (declaration !== existing || !value) declaration.remove();
      if (value && existing?.type === "decl") { existing.value = value; existing.important = true; }
      else if (value) root.append(postcss.decl({ prop: PROPERTIES[key], value, important: true }));
    }
    const style = root.toString();
    const location = target.element.sourceCodeLocation!;
    const current = location.attrs?.["style"];
    const replacement = `style="${escapeAttribute(style)}"`;
    if (style !== original) {
      if (current) edits.push({ start: current.startOffset, end: current.endOffset, text: style ? replacement : "" });
      else if (style) {
        const startTag = location.startTag!;
        let end = startTag.endOffset - 1;
        if (source[end - 1] === "/") end--;
        edits.push({ start: end, end, text: ` ${replacement}` });
      }
    }
  }
  for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return source;
}

/** Static selection preview only. Instrumentation is never written into canonical App files or normal exports. */
export function renderHtmlContentEditorHtml(document: HtmlPrototypeDocument, pagePath: string, channel: string): string {
  if (!document.files.some(file => file.path === pagePath && /\.html?$/iu.test(file.path))) throw new Error("Select an existing HTML page to edit.");
  const files = document.files.map(file => {
    if (!/\.html?$/iu.test(file.path)) return file;
    const { tree, targets } = inspect(file.content);
    const selected = new Map<Element, string>();
    for (const target of targets) if (target.text.trim() && !selected.has(target.element)) selected.set(target.element, target.id);
    const sanitize = (node: Node): void => {
      if (isElement(node)) {
        node.attrs = node.attrs.filter(item => !item.name.startsWith("on") && !["data-canvas-content-id", "contenteditable", "autofocus"].includes(item.name));
        const id = selected.get(node);
        if (id) node.attrs.push({ name: "data-canvas-content-id", value: id });
        if (node.tagName === "template" && "content" in node) sanitize(node.content as Node);
      }
      if ("childNodes" in node) { node.childNodes = node.childNodes.filter(child => !isElement(child) || child.tagName !== "script"); for (const child of node.childNodes) sanitize(child); }
    };
    sanitize(tree);
    return { ...file, content: serialize(tree) };
  });
  return renderHtmlPrototypeHtml({ ...document, entrypoint: pagePath, files }, { contentEditorChannel: channel });
}
