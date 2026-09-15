import { parse as parseJavaScript } from "acorn";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { GeneratedSourceFile } from "./contracts.js";

type AstNode = { type: string; [key: string]: unknown };
type ScriptMode = "script" | "module" | "auto";
type HtmlNode = DefaultTreeAdapterMap["node"];
const SOURCE_ORIGIN = "https://canvas-app.invalid/";

function isNode(value: unknown): value is AstNode {
  return value !== null && typeof value === "object" && "type" in value && typeof value.type === "string";
}

function literal(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && (node.expressions as unknown[]).length === 0) {
    const value = (node.quasis as Array<{ value: { cooked: string | null } }>)[0]?.value.cooked;
    return value ?? undefined;
  }
  return undefined;
}

function isImportMetaUrl(node: unknown): boolean {
  if (!isNode(node) || node.type !== "MemberExpression" || !isNode(node.object) || node.object.type !== "MetaProperty") return false;
  const { meta, property } = node.object;
  return isNode(meta) && meta.name === "import" && isNode(property) && property.name === "meta"
    && (node.computed ? literal(node.property) === "url" : isNode(node.property) && node.property.name === "url");
}

function isLocal(reference: string): boolean {
  return reference.trim().length > 0 && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/iu.test(reference.trim()) && !reference.includes("\\");
}

/** Collect static strings with browser URL bases, without executing or rewriting authored source. */
export function collectHtmlScriptReferences(files: readonly GeneratedSourceFile[]): Array<{ reference: string; basePath: string }> {
  const sources = new Map(files.map(file => [file.path, file.content]));
  const references = new Map<string, { reference: string; basePath: string }>();
  const visited = new Set<string>();
  const trees = new Map<string, AstNode | undefined>();

  function localScript(reference: string, from: string): string | undefined {
    if (!isLocal(reference)) return undefined;
    try {
      const base = new URL(from.split("/").map(encodeURIComponent).join("/"), SOURCE_ORIGIN);
      const url = new URL(reference, base);
      const path = decodeURIComponent(url.pathname.slice(1));
      return url.origin === base.origin && !url.username && !url.password && /\.m?js$/iu.test(path) && sources.has(path) ? path : undefined;
    } catch { return undefined; }
  }

  function scriptTree(source: string, mode: ScriptMode): AstNode | undefined {
    const key = mode + "\0" + source;
    if (trees.has(key)) return trees.get(key);
    let tree: AstNode | undefined;
    for (const sourceType of mode === "auto" ? ["module", "script"] as const : [mode]) {
      try { tree = parseJavaScript(source, { ecmaVersion: "latest", sourceType, allowHashBang: true }) as unknown as AstNode; break; }
      catch { /* The existing source validator reports syntax errors. */ }
    }
    trees.set(key, tree);
    return tree;
  }

  function follow(reference: string, basePath: string, documentPath: string, mode: ScriptMode): void {
    const path = localScript(reference, basePath);
    if (path === undefined) return;
    const key = documentPath + "\0" + path + "\0" + mode;
    if (visited.has(key)) return;
    visited.add(key);
    collect(sources.get(path)!, path, documentPath, mode);
  }

  function remember(reference: string, basePath: string, documentPath: string): void {
    if (!isLocal(reference)) return;
    references.set(basePath + "\0" + reference, { reference, basePath });
    // A declared browser JS filename can also be assigned to a dynamic script.
    // Conservatively follow such literals only within this consuming document.
    follow(reference, basePath, documentPath, "auto");
  }

  function collect(source: string, declaringPath: string, documentPath: string, mode: ScriptMode): void {
    const tree = scriptTree(source, mode);
    if (tree === undefined) return;
    function visit(node: AstNode): void {
      if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type) && node.source) {
        const reference = literal(node.source);
        if (reference !== undefined && /^(?:\.|\/)/u.test(reference)) follow(reference, declaringPath, documentPath, "module");
        if (node.type !== "ExportNamedDeclaration") return;
        // An export-from specifier is a module URL, never a document URL.
      }
      const arguments_ = node.arguments as unknown[] | undefined;
      const moduleUrl = node.type === "NewExpression" && isNode(node.callee) && node.callee.type === "Identifier" && node.callee.name === "URL"
        && isImportMetaUrl(arguments_?.[1]) ? literal(arguments_?.[0]) : undefined;
      if (moduleUrl !== undefined) remember(moduleUrl, declaringPath, documentPath);
      const value = literal(node);
      if (value !== undefined) { remember(value, documentPath, documentPath); return; }
      for (const [key, child] of Object.entries(node)) {
        if (key === "source" && ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"].includes(node.type)) continue;
        if (Array.isArray(child)) {
          for (const item of child) if (isNode(item) && !(moduleUrl !== undefined && item === arguments_?.[0])) visit(item);
        } else if (isNode(child)) visit(child);
      }
    }
    visit(tree);
  }

  for (const file of files) {
    if (!/\.html?$/iu.test(file.path)) continue;
    function visit(node: HtmlNode): void {
      if ("tagName" in node && node.tagName === "script") {
        const attribute = (name: string) => node.attrs.find(item => item.name === name)?.value;
        const type = attribute("type")?.trim().toLowerCase() ?? "";
        if (["", "module", "text/javascript", "application/javascript"].includes(type)) {
          const mode = type === "module" ? "module" : "script";
          const src = attribute("src");
          if (src !== undefined) follow(src, file.path, file.path, mode);
          else collect(node.childNodes.map(child => child.nodeName === "#text" ? (child as DefaultTreeAdapterMap["textNode"]).value : "").join(""), file.path, file.path, mode);
        }
      }
      if ("childNodes" in node) for (const child of node.childNodes) visit(child);
      if ("tagName" in node && node.tagName === "template" && "content" in node) visit(node.content as HtmlNode);
    }
    visit(parse(file.content));
  }
  return [...references.values()];
}
