import { parse as parseJavaScript } from "acorn";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import postcss from "postcss";
import valueParser from "postcss-value-parser";
import type { HtmlPrototypeDocument } from "./contracts.js";

type HtmlNode = DefaultTreeAdapterMap["node"];
type HtmlElement = DefaultTreeAdapterMap["element"];
export interface PreparedHtmlSources { pages: Record<string, string>; resources: Record<string, { content: string; type: string; url?: string; prepared?: string }>; imports: Record<string, string> }
const SOURCE_ORIGIN = "https://canvas-app.invalid/";
const PREPARED_SOURCES_CACHE = new WeakMap<HtmlPrototypeDocument, { signature: string; value: PreparedHtmlSources }>();

function filesSignature(files: readonly { path: string; content: string }[]): string {
  return files.map(file => `${file.path.length}:${file.path}=${file.content.length}:${file.content}`).join("\0");
}

function attachLazyUrl(item: { content: string; type: string; prepared?: string }): { content: string; type: string; url?: string; prepared?: string } {
  const clone: { content: string; type: string; url?: string; prepared?: string } = { ...item };
  if (clone.type === "text/css" || clone.type === "image/svg+xml" || clone.type === "text/javascript") {
    let cachedUrl: string | undefined;
    Object.defineProperty(clone, "url", {
      enumerable: false,
      configurable: true,
      get() {
        cachedUrl ??= data(clone.prepared ?? clone.content, clone.type);
        return cachedUrl;
      },
      set(next: string | undefined) {
        cachedUrl = next;
      },
    });
  }
  return clone;
}

function clonePreparedSources(value: PreparedHtmlSources): PreparedHtmlSources {
  return {
    pages: { ...value.pages },
    resources: Object.fromEntries(Object.entries(value.resources).map(([path, item]) => [path, attachLazyUrl(item)])),
    imports: { ...value.imports },
  };
}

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
  const signature = filesSignature(document.files);
  const cached = PREPARED_SOURCES_CACHE.get(document);
  if (cached?.signature === signature) return clonePreparedSources(cached.value);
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
    const collectPatternNames = (pattern: AstNode | undefined, names: Set<string>): void => {
      if (!pattern) return;
      if (pattern.type === "Identifier" && typeof pattern.name === "string") names.add(pattern.name);
      else if (pattern.type === "AssignmentPattern") collectPatternNames(pattern.left as AstNode | undefined, names);
      else if (pattern.type === "RestElement") collectPatternNames(pattern.argument as AstNode | undefined, names);
      else if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) for (const item of pattern.elements) collectPatternNames(item as AstNode | undefined, names);
      else if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties as AstNode[]) collectPatternNames((prop.type === "RestElement" ? prop.argument : prop.value) as AstNode | undefined, names);
      }
    };
    const scopeDeclarations = (root: AstNode, isFunctionRoot: boolean): Set<string> => {
      const names = new Set<string>();
      if (isFunctionRoot) {
        if ((root.type === "FunctionExpression" || root.type === "FunctionDeclaration") && typeof (root.id as { name?: string } | undefined)?.name === "string") names.add((root.id as { name: string }).name);
        if (Array.isArray(root.params)) for (const param of root.params) collectPatternNames(param as AstNode, names);
      } else if (root.type === "CatchClause") collectPatternNames(root.param as AstNode | undefined, names);
      const walkHoisted = (current: AstNode): void => {
        if (current !== root && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "StaticBlock"].includes(current.type)) return;
        if (current.type === "VariableDeclaration" && current.kind === "var" && Array.isArray(current.declarations)) {
          for (const decl of current.declarations as AstNode[]) collectPatternNames(decl.id as AstNode | undefined, names);
        }
        if (current === root || !["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement"].includes(current.type)) {
          const statements = current === root && Array.isArray(root.body) ? root.body as AstNode[]
            : current === root && (root.body as AstNode | undefined)?.type === "BlockStatement" ? ((root.body as AstNode).body as AstNode[])
            : undefined;
          if (statements) {
            for (const stmt of statements) {
              if ((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && typeof (stmt.id as { name?: string } | undefined)?.name === "string") names.add((stmt.id as { name: string }).name);
              else if (stmt.type === "VariableDeclaration" && stmt.kind !== "var" && Array.isArray(stmt.declarations)) {
                for (const decl of stmt.declarations as AstNode[]) collectPatternNames(decl.id as AstNode | undefined, names);
              } else if (stmt.type === "ImportDeclaration" && Array.isArray(stmt.specifiers)) {
                for (const spec of stmt.specifiers as AstNode[]) collectPatternNames(spec.local as AstNode | undefined, names);
              } else if (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") {
                const decl = stmt.declaration as AstNode | undefined;
                if (decl && (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") && typeof (decl.id as { name?: string } | undefined)?.name === "string") names.add((decl.id as { name: string }).name);
                else if (decl?.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
                  for (const item of decl.declarations as AstNode[]) collectPatternNames(item.id as AstNode | undefined, names);
                }
              }
            }
          }
        }
        for (const child of Object.values(current)) {
          if (Array.isArray(child)) { for (const item of child) if (item && typeof item === "object" && typeof item.type === "string") walkHoisted(item as AstNode); }
          else if (child && typeof child === "object" && "type" in child && typeof child.type === "string") walkHoisted(child as AstNode);
        }
      };
      if (isFunctionRoot || root.type === "Program" || root.type === "StaticBlock") walkHoisted(root);
      else if (["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement"].includes(root.type)) {
        const statements = root.type === "BlockStatement" ? root.body as AstNode[] : root.type === "SwitchStatement" ? (root.cases as AstNode[]).flatMap(item => item.consequent as AstNode[]) : [root.init, root.left].filter(Boolean) as AstNode[];
        for (const stmt of statements) {
          if ((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && typeof (stmt.id as { name?: string } | undefined)?.name === "string") names.add((stmt.id as { name: string }).name);
          else if (stmt.type === "VariableDeclaration" && stmt.kind !== "var" && Array.isArray(stmt.declarations)) {
            for (const decl of stmt.declarations as AstNode[]) collectPatternNames(decl.id as AstNode | undefined, names);
          }
        }
      }
      return names;
    };
    const propertyName = (member: AstNode): string | undefined => {
      if (!member.computed && (member.property as AstNode | undefined)?.type === "Identifier") return (member.property as { name?: string }).name;
      if (member.computed && (member.property as AstNode | undefined)?.type === "Literal" && typeof (member.property as { value?: unknown }).value === "string") return (member.property as { value: string }).value;
      return undefined;
    };
    const isGlobalFetchCallee = (callee: AstNode | undefined, shadowed: ReadonlySet<string>): boolean => {
      if (!callee) return false;
      const target = callee.type === "ChainExpression" ? callee.expression as AstNode | undefined : callee;
      if (!target) return false;
      if (target.type === "Identifier" && target.name === "fetch") return !shadowed.has("fetch");
      if (target.type === "MemberExpression" && propertyName(target) === "fetch") {
        const obj = target.object as AstNode | undefined;
        if (obj?.type === "Identifier" && (obj.name === "window" || obj.name === "globalThis" || obj.name === "self")) return !shadowed.has(obj.name);
      }
      return false;
    };
    const literalString = (expr: AstNode | undefined): string | undefined => {
      if (!expr) return undefined;
      if (expr.type === "Literal" && typeof expr.value === "string") return expr.value;
      if (expr.type === "TemplateLiteral" && Array.isArray(expr.expressions) && expr.expressions.length === 0) {
        const quasis = expr.quasis as Array<{ value?: { cooked?: string | null } }> | undefined;
        return quasis?.[0]?.value?.cooked ?? undefined;
      }
      return undefined;
    };
    const visit = (node: AstNode, shadowed: ReadonlySet<string>): void => {
      let nextShadowed = shadowed;
      const isFn = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type);
      if (isFn || ["Program", "BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "CatchClause", "StaticBlock"].includes(node.type)) {
        const declared = scopeDeclarations(node, isFn);
        if (declared.size > 0) nextShadowed = new Set([...shadowed, ...declared]);
      }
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
      const metaMember = node.type === "ChainExpression" && (node.expression as AstNode | undefined)?.type === "MemberExpression" ? node.expression as AstNode : node.type === "MemberExpression" ? node : undefined;
      const metaObj = metaMember ? metaMember.object as AstNode | undefined : undefined;
      if (metaMember && metaObj?.type === "MetaProperty" && (metaObj.meta as { name?: string } | undefined)?.name === "import" && (metaObj.property as { name?: string } | undefined)?.name === "meta" && propertyName(metaMember) === "url") {
        edits.push({ start: node.start, end: node.end, text: JSON.stringify(virtual(from)) });
        return;
      }
      if (node.type === "CallExpression" && isGlobalFetchCallee(node.callee as AstNode | undefined, nextShadowed)) {
        const argument = (node.arguments as AstNode[] | undefined)?.[0];
        const fetched = literalString(argument);
        // Window.fetch resolves against the consuming document, including inside external modules.
        if (fetched !== undefined && documentPath !== undefined) local(fetched, documentPath);
      }
      for (const [key, child] of Object.entries(node)) {
        if (isFn && key === "id") continue;
        if (Array.isArray(child)) { for (const item of child) if (item && typeof item === "object" && typeof item.type === "string") visit(item as AstNode, nextShadowed); }
        else if (child && typeof child === "object" && "type" in child && typeof child.type === "string") visit(child as AstNode, nextShadowed);
      }
    };
    visit(tree, new Set());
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
      const start = position;
      if (/^data:/iu.test(value.slice(position, position + 5))) {
        while (position < value.length && !/\s/u.test(value[position]!)) position++;
      } else {
        while (position < value.length && !/[\s,]/u.test(value[position]!)) position++;
      }
      const url = value.slice(start, position);
      let trimmed = url;
      while (trimmed.endsWith(",")) { trimmed = trimmed.slice(0, -1); position--; }
      let descriptor = "";
      if (position < value.length && /\s/u.test(value[position]!)) {
        const descriptorStart = position;
        let parens = 0;
        while (position < value.length && (parens > 0 || value[position] !== ",")) {
          if (value[position] === "(") parens++;
          else if (value[position] === ")" && parens > 0) parens--;
          position++;
        }
        descriptor = value.slice(descriptorStart, position);
      }
      if (trimmed) candidates.push(resource(trimmed, from) + descriptor);
      if (value[position] === ",") position++;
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
    if (item.type === "text/css") {
      const prepared = cssFile(path);
      if (prepared !== item.content) item.prepared = prepared;
    } else if (item.type === "text/javascript") {
      // Dynamic script elements use the same portable import and import.meta.url
      // preparation as static scripts. Keep content canonical for fetch and ZIPs.
      const prepared = javascript(item.content, path, "auto");
      if (prepared !== item.content) item.prepared = prepared;
    }
  }
  const output: PreparedHtmlSources = { pages, resources, imports };
  PREPARED_SOURCES_CACHE.set(document, { signature, value: output });
  return clonePreparedSources(output);
}

/** Inserts trusted bootstrap after the real `<head>` start tag, ignoring HTML comments. */
export function prependHtmlHead(html: string, content: string): string {
  const tree = parse(html, { sourceCodeLocationInfo: true });
  let headElement: HtmlElement | undefined;
  walk(tree, node => {
    if (!headElement && node.tagName === "head" && node.namespaceURI === "http://www.w3.org/1999/xhtml") headElement = node;
  });
  const startTagEnd = headElement?.sourceCodeLocation?.startTag?.endOffset;
  if (startTagEnd !== undefined) return html.slice(0, startTagEnd) + content + html.slice(startTagEnd);
  let inserted = false;
  const fallback = html.replace(/<!--[\s\S]*?-->|(<head(?:\s[^>]*)?>)/giu, (match, head: string | undefined) => {
    if (head && !inserted) { inserted = true; return head + content; }
    return match;
  });
  if (inserted) return fallback;
  const htmlTagEnd = (tree.childNodes.find(node => isElement(node) && node.tagName === "html") as HtmlElement | undefined)?.sourceCodeLocation?.startTag?.endOffset;
  if (htmlTagEnd !== undefined) return html.slice(0, htmlTagEnd) + `<head>${content}</head>` + html.slice(htmlTagEnd);
  const doctypeEnd = tree.childNodes.find(node => node.nodeName === "#documentType")?.sourceCodeLocation?.endOffset;
  if (doctypeEnd !== undefined) return html.slice(0, doctypeEnd) + `<head>${content}</head>` + html.slice(doctypeEnd);
  return `<head>${content}</head>` + html;
}
