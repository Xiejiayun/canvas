import { parse as parseJavaScript } from "acorn";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import postcss from "postcss";
import valueParser from "postcss-value-parser";
import type { HtmlPrototypeDocument } from "./contracts.js";

type HtmlNode = DefaultTreeAdapterMap["node"];
type HtmlElement = DefaultTreeAdapterMap["element"];
export interface PreparedHtmlSources { pages: Record<string, string>; resources: Record<string, { content: string; type: string; url?: string }>; imports: Record<string, string> }
const SOURCE_ORIGIN = "https://canvas-app.invalid/";

function error(path: string, message: string): never { throw new Error(`HTML App ${path}: ${message}`); }
function mime(path: string): string {
  const extension = path.split(".").at(-1)?.toLowerCase();
  return ({ html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", json: "application/json", txt: "text/plain", csv: "text/csv", xml: "application/xml", webmanifest: "application/manifest+json" } as Record<string, string>)[extension ?? ""] ?? "text/plain";
}
function data(content: string, type: string): string { return `data:${type};charset=utf-8,${encodeURIComponent(content)}`; }
function cssUrl(value: string): string {
  return value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/giu, (_match, hex: string | undefined, character: string) => {
    if (!hex) return /[\r\n\f]/u.test(character) ? "" : character;
    const point = Number.parseInt(hex, 16);
    return String.fromCodePoint(point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? 0xfffd : point);
  });
}
function virtual(path: string): string { return SOURCE_ORIGIN + path.split("/").map(encodeURIComponent).join("/"); }
function isElement(node: HtmlNode): node is HtmlElement { return "tagName" in node; }
function walk(node: HtmlNode, visit: (node: HtmlElement) => void): void {
  if (isElement(node)) visit(node);
  if ("childNodes" in node) for (const child of node.childNodes) walk(child, visit);
  if (isElement(node) && node.tagName === "template" && "content" in node) walk(node.content as HtmlNode, visit);
}
function attribute(node: HtmlElement, name: string): string | undefined { return node.attrs.find(item => item.name === name)?.value; }
function setAttribute(node: HtmlElement, name: string, value: string): void {
  const existing = node.attrs.find(item => item.name === name);
  if (existing) existing.value = value; else node.attrs.push({ name, value });
}
function textContent(node: HtmlElement): string { return node.childNodes.map(child => child.nodeName === "#text" ? (child as DefaultTreeAdapterMap["textNode"]).value : "").join(""); }
function setText(node: HtmlElement, text: string): void { node.childNodes = [{ nodeName: "#text", value: text, parentNode: node }]; }

/** Resolve only declared portable files; no workstation paths or network fetches are used. */
export function prepareHtmlSources(document: HtmlPrototypeDocument): PreparedHtmlSources {
  const files = new Map(document.files.map(file => [file.path, file.content]));
  const resources: PreparedHtmlSources["resources"] = Object.fromEntries(document.files.map(file => [file.path, { content: file.content, type: mime(file.path) }]));
  function local(reference: string, from: string): { path: string; suffix: string } | undefined {
    const raw = reference.trim();
    if (!raw || raw.startsWith("#") || /^data:/iu.test(raw)) return undefined;
    if (/^[a-z][a-z\d+.-]*:/iu.test(raw) || raw.startsWith("//") || raw.includes("\\")) error(from, `external resource ${JSON.stringify(raw)} is unavailable offline; use a declared local file or an embedded data URL`);
    let url: URL;
    try { url = new URL(raw, virtual(from)); } catch { return error(from, `invalid local reference ${JSON.stringify(raw)}`); }
    let path: string;
    try { path = decodeURIComponent(url.pathname.slice(1)); } catch { return error(from, `invalid encoded path ${JSON.stringify(raw)}`); }
    if (path.endsWith("/")) path += "index.html";
    if (!files.has(path)) error(from, `missing local file ${JSON.stringify(path)} referenced by ${JSON.stringify(raw)}`);
    return { path, suffix: url.search + url.hash };
  }
  const cssCache = new Map<string, string>();
  const cssActive = new Set<string>();
  function resource(reference: string, from: string): string {
    const target = local(reference, from);
    if (!target) return reference;
    if (/\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|webm|ogg|wav)$/iu.test(target.path)) error(from, `binary asset ${target.path} cannot be represented by UTF-8 source content; embed it as a data URL instead`);
    if (/\.css$/iu.test(target.path)) return data(cssFile(target.path), "text/css") + target.suffix.replace(/^\?[^#]*/u, "");
    return data(files.get(target.path)!, mime(target.path)) + target.suffix.replace(/^\?[^#]*/u, "");
  }
  function cssValue(value: string, from: string): string {
    const parsed = valueParser(value);
    parsed.walk(node => {
      if (node.type !== "function") return;
      if (/^(?:-webkit-)?image-set$/iu.test(node.value)) {
        let candidate = true;
        for (const child of node.nodes) {
          if (child.type === "div" && child.value === ",") candidate = true;
          else if (child.type !== "space" && child.type !== "comment") {
            if (candidate && child.type === "string") child.value = resource(cssUrl(child.value), from);
            candidate = false;
          }
        }
      }
      if (node.value.toLowerCase() !== "url") return;
      const url = node.nodes.length === 1 && node.nodes[0]?.type === "string" ? node.nodes[0].value : valueParser.stringify(node.nodes).trim();
      if (url) node.nodes = [{ type: "string", quote: '"', value: resource(cssUrl(url), from), sourceIndex: 0, sourceEndIndex: 0 }];
      return false;
    });
    return parsed.toString();
  }
  function css(source: string, from: string): string {
    // Authored source maps must never read files from the rendering host.
    const root = postcss.parse(source, { from, map: false });
    root.walkDecls(declaration => { declaration.value = cssValue(declaration.value, from); });
    root.walkAtRules(rule => {
      if (rule.name.toLowerCase() !== "import") { rule.params = cssValue(rule.params, from); return; }
      const params = valueParser(rule.params);
      const first = params.nodes.find(node => node.type !== "space" && node.type !== "comment");
      if (first?.type === "string") first.value = resource(cssUrl(first.value), from);
      else if (first?.type === "function" && first.value.toLowerCase() === "url") rule.params = cssValue(rule.params, from);
      else error(from, "CSS @import needs a literal local URL or embedded stylesheet");
      if (first?.type === "string") rule.params = params.toString();
    });
    return root.toString();
  }
  function cssFile(path: string): string {
    const cached = cssCache.get(path); if (cached !== undefined) return cached;
    // Native CSS ignores cyclic imports. Preserve that behavior without recursive bundle growth.
    if (cssActive.has(path)) return "";
    cssActive.add(path); const result = css(files.get(path)!, path); cssActive.delete(path); cssCache.set(path, result); return result;
  }
  function javascript(source: string, from: string, module: boolean | "auto", documentPath?: string): string {
    type AstNode = { type: string; start: number; end: number; value?: unknown; source?: AstNode; [key: string]: unknown };
    let tree: AstNode;
    try {
      try { tree = parseJavaScript(source, { ecmaVersion: "latest", sourceType: module ? "module" : "script", allowHashBang: true }) as unknown as AstNode; }
      catch (cause) {
        if (module !== "auto") throw cause;
        // A dynamically attached script chooses classic/module mode at runtime.
        // Preparing imports must not reject classic-only syntax such as with().
        tree = parseJavaScript(source, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true }) as unknown as AstNode;
      }
    }
    catch (cause) { return error(from, `invalid browser JavaScript: ${cause instanceof Error ? cause.message : String(cause)}. TypeScript, JSX, npm packages and build steps must be compiled before submission.`); }
    const edits: { start: number; end: number; text: string }[] = [];
    const visit = (node: AstNode): void => {
      if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type) && node.source) {
        const specifier = node.source;
        if (typeof specifier.value !== "string") error(from, "dynamic import requires a literal local file specifier in this portable runtime");
        const ref = specifier.value as string;
        if (!ref.startsWith(".") && !ref.startsWith("/") && !ref.startsWith("data:")) error(from, `bare module import ${JSON.stringify(ref)} requires a build step; provide browser JavaScript with relative local imports`);
        const target = local(ref, from);
        if (target && !/\.(?:m?js)$/iu.test(target.path)) error(from, `module ${target.path} must be browser JavaScript (.js or .mjs)`);
        if (target?.suffix) error(from, "query/fragment module variants require separate declared JavaScript files");
        if (target) { moduleFile(target.path, documentPath); edits.push({ start: specifier.start, end: specifier.end, text: JSON.stringify(virtual(target.path)) }); }
      }
      if (node.type === "MemberExpression" && (node.object as AstNode | undefined)?.type === "MetaProperty" && (node.property as { name?: string } | undefined)?.name === "url") edits.push({ start: node.start, end: node.end, text: JSON.stringify(virtual(from)) });
      if (node.type === "CallExpression" && (node.callee as { name?: string } | undefined)?.name === "fetch") {
        const argument = (node.arguments as AstNode[] | undefined)?.[0];
        // Window.fetch resolves against the consuming document, including inside external modules.
        if (typeof argument?.value === "string" && documentPath !== undefined) local(argument.value, documentPath);
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) { for (const item of child) if (item && typeof item === "object" && typeof item.type === "string") visit(item as AstNode); }
        else if (child && typeof child === "object" && "type" in child && typeof child.type === "string") visit(child as AstNode);
      }
    };
    visit(tree);
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    return source;
  }
  const imports: Record<string, string> = {};
  const validatedModules = new Set<string>();
  function moduleFile(path: string, documentPath?: string): string | undefined {
    const validationKey = `${documentPath ?? ""}\0${path}`;
    if (!validatedModules.has(validationKey)) {
      // Mark before walking imports so cycles terminate; shared modules still validate for every page.
      validatedModules.add(validationKey);
      const source = javascript(files.get(path)!, path, true, documentPath);
      imports[virtual(path)] ??= data(source, "text/javascript");
    }
    return imports[virtual(path)];
  }
  function srcset(value: string, from: string): string {
    const candidates: string[] = []; let position = 0;
    while (position < value.length) {
      while (/[\s,]/u.test(value[position] ?? "") && position < value.length) position++;
      if (position >= value.length) break;
      const start = position; while (position < value.length && !/\s/u.test(value[position]!)) position++;
      const url = value.slice(start, position); const trimmed = url.replace(/,+$/u, "");
      let descriptor = "";
      if (trimmed === url) { const descriptorStart = position; while (position < value.length && value[position] !== ",") position++; descriptor = value.slice(descriptorStart, position); }
      candidates.push(resource(trimmed, from) + descriptor); position++;
    }
    return candidates.join(", ");
  }
  const pages: Record<string, string> = {};
  for (const file of document.files) {
    if (!/\.html?$/iu.test(file.path)) continue;
    const tree = parse(file.content);
    walk(tree, node => {
      const tag = node.tagName;
      if (tag === "base") error(file.path, "a base element changes source resolution; use paths relative to the declared HTML file");
      if (tag === "meta" && attribute(node, "http-equiv")?.toLowerCase() === "refresh") error(file.path, "meta refresh navigation is unavailable; use local page links or client-side interactions");
      if (tag === "iframe" || tag === "object" || tag === "embed") error(file.path, "nested browsing/plugin content is unavailable in the isolated offline App; compose the page with HTML or inline SVG");
      if (tag === "script") {
        const type = attribute(node, "type")?.toLowerCase() ?? "";
        if (type === "importmap") error(file.path, "authored import maps are unavailable; use relative imports between declared JavaScript files");
        if (!["", "module", "text/javascript", "application/javascript"].includes(type)) return;
        const source = attribute(node, "src");
        if (source) {
          const target = local(source, file.path);
          if (target) {
            if (!/\.(?:m?js)$/iu.test(target.path)) error(file.path, `script ${target.path} must be browser JavaScript (.js or .mjs)`);
            setAttribute(node, "src", type === "module" ? moduleFile(target.path, file.path)! : data(javascript(files.get(target.path)!, target.path, false, file.path), "text/javascript"));
            node.attrs = node.attrs.filter(item => !["integrity", "crossorigin"].includes(item.name));
          }
        } else setText(node, javascript(textContent(node), file.path, type === "module", file.path));
      }
      if (tag === "style") setText(node, css(textContent(node), file.path));
      for (const attr of [...node.attrs]) {
        if (attr.name === "style") attr.value = cssValue(attr.value, file.path);
        else if (attr.name === "srcset" || attr.name === "imagesrcset") attr.value = srcset(attr.value, file.path);
        else if ((attr.name === "href" || attr.name === "action") && ["a", "area", "form"].includes(tag)) {
          if (!attr.value || attr.value.startsWith("#")) continue;
          if (/^[a-z][a-z\d+.-]*:/iu.test(attr.value) || attr.value.startsWith("//")) { setAttribute(node, "data-canvas-external-link", "true"); continue; }
          const target = local(attr.value, file.path);
          if (target && /\.html?$/iu.test(target.path)) { attr.value = virtual(target.path) + target.suffix; setAttribute(node, "data-canvas-app-target", attr.value); }
          else if (target && tag !== "form") attr.value = resource(attr.value, file.path);
          else error(file.path, "local form actions must reference a declared HTML page");
        } else if (["src", "poster", "href"].includes(attr.name) && tag !== "script" && !["a", "area", "form"].includes(tag)) {
          if (tag === "use" && attr.value && !attr.value.startsWith("#")) error(file.path, "external SVG use references must be inlined into the page; normal SVG images and inline symbols are supported");
          attr.value = resource(attr.value, file.path);
          if (tag === "link") node.attrs = node.attrs.filter(item => !["integrity", "crossorigin"].includes(item.name));
        }
      }
    });
    pages[file.path] = serialize(tree);
  }
  for (const [path, item] of Object.entries(resources)) {
    if (item.type === "text/css") item.url = data(cssFile(path), item.type);
    else if (item.type === "image/svg+xml") item.url = data(item.content, item.type);
    // Dynamic script elements use the same portable import and import.meta.url
    // preparation as static scripts. Keep content canonical for fetch and ZIPs.
    else if (item.type === "text/javascript") item.url = data(javascript(item.content, path, "auto"), item.type);
  }
  return { pages, resources, imports };
}

/** Inserts trusted bootstrap after the head start, before any authored script can run. */
export function prependHtmlHead(html: string, content: string): string {
  return html.replace(/<head(?:\s[^>]*)?>/iu, match => match + content);
}
