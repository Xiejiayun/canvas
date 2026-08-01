import { createHash } from "node:crypto";

import {
  validatePrototypeArtifactDocument,
  type PrototypeArtifactRevisionRecord,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";

import { UI_DELIVERABLE_PNPM_LOCK } from "./ui-deliverable-lock.js";

export const UI_DELIVERABLE_BUILDER_VERSION = "canvas-ui-deliverable@1";

export interface UiDeliverableFile {
  bytes: Buffer;
  contentHash: string;
  filename: string;
  mediaType: string;
}

export interface UiDeliverable {
  builderVersion: string;
  sourceContentHash: string;
  html: UiDeliverableFile;
  zip: UiDeliverableFile & { entries: string[] };
}

export interface UiRenderDocument {
  html: string;
  htmlContentHash: string;
  filenameBase: string;
  pageCount: number;
  viewportWidth: number;
}

interface ZipEntry {
  path: string;
  bytes: Buffer;
}

const DELIVERABLE_CSS = `
:root { color: #172033; background: #eef1f7; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-synthesis: none; }
* { box-sizing: border-box; }
html, body, #root { min-width: 100%; min-height: 100%; margin: 0; }
button, input { font: inherit; }
.deliverable-app { min-height: 100vh; background: radial-gradient(circle at 50% -20%, #fff 0, #f5f7fb 36%, #e9edf5 100%); }
.deliverable-toolbar { position: sticky; z-index: 20; top: 0; display: flex; min-height: 64px; align-items: center; justify-content: space-between; gap: 18px; padding: 10px 18px; border-bottom: 1px solid rgb(148 163 184 / 28%); background: rgb(255 255 255 / 88%); backdrop-filter: blur(18px); }
.deliverable-title { display: grid; min-width: 0; gap: 2px; }
.deliverable-title strong { overflow: hidden; color: #111827; font-size: 14px; text-overflow: ellipsis; white-space: nowrap; }
.deliverable-title span { color: #64748b; font-size: 11px; text-transform: capitalize; }
.deliverable-pages { display: flex; max-width: 68vw; gap: 6px; overflow-x: auto; padding: 2px; }
.deliverable-pages { scrollbar-width: none; }
.deliverable-pages::-webkit-scrollbar { display: none; }
.deliverable-pages button { min-height: 34px; padding: 0 13px; border: 1px solid #d9dfeb; border-radius: 999px; color: #566176; background: #fff; cursor: pointer; white-space: nowrap; }
.deliverable-pages button[aria-current="page"] { border-color: #6d5ce7; color: #fff; background: #6d5ce7; box-shadow: 0 6px 16px rgb(91 77 204 / 22%); }
.deliverable-stage { display: grid; min-height: calc(100vh - 64px); place-items: start center; overflow: auto; padding: 24px; }
.deliverable-scale { position: relative; flex: none; }
.deliverable-page { position: relative; overflow: hidden; border-radius: 22px; background: #fff; box-shadow: 0 24px 70px rgb(15 23 42 / 18%), 0 0 0 1px rgb(148 163 184 / 22%); transform-origin: top left; }
.deliverable-node { position: absolute; overflow: hidden; }
.deliverable-node.container { border: 1px solid rgb(148 163 184 / 16%); border-radius: 18px; }
.deliverable-node.container.root { border: 0; border-radius: 0; }
.deliverable-node.text { display: flex; align-items: flex-start; line-height: 1.18; white-space: pre-wrap; }
.deliverable-node.button { display: grid; place-items: center; border: 0; border-radius: 14px; color: #fff; font-weight: 700; background: #6d5ce7; box-shadow: 0 9px 22px rgb(91 77 204 / 24%); cursor: pointer; }
.deliverable-node.button:focus-visible, .deliverable-pages button:focus-visible, .deliverable-node.input:focus-visible { outline: 3px solid #f59e0b; outline-offset: 3px; }
.deliverable-node.input { padding: 0 15px; border: 1px solid #cbd5e1; border-radius: 12px; color: #273247; background: rgb(255 255 255 / 92%); }
.deliverable-node.image { display: grid; place-items: center; padding: 22px; border: 1px solid rgb(99 102 241 / 16%); border-radius: 18px; color: #5b6380; background: linear-gradient(145deg, #e8e7ff, #d9eaf6 52%, #f5e9f0); text-align: center; }
.deliverable-node.image::before { position: absolute; width: 42%; aspect-ratio: 1; border: 1px solid rgb(255 255 255 / 75%); border-radius: 50%; background: rgb(255 255 255 / 20%); content: ""; }
.deliverable-node.image span { z-index: 1; max-width: 75%; font-size: 13px; font-weight: 650; }
@media (max-width: 720px) { .deliverable-toolbar { align-items: flex-start; flex-direction: column; } .deliverable-pages { max-width: calc(100vw - 36px); } .deliverable-stage { min-height: calc(100vh - 104px); padding: 14px; } }
@media (max-width: 400px), (max-height: 320px) { .deliverable-toolbar { min-height: 44px; align-items: center; flex-direction: row; gap: 8px; padding: 6px 8px; } .deliverable-title strong { max-width: 88px; font-size: 9px; } .deliverable-title span { display: none; } .deliverable-pages { max-width: calc(100vw - 112px); gap: 4px; } .deliverable-pages button { min-height: 26px; padding: 0 8px; font-size: 8px; } .deliverable-stage { min-height: calc(100vh - 44px); padding: 8px; } .deliverable-page { border-radius: 10px; } }
@media (prefers-reduced-motion: no-preference) { .deliverable-pages button, .deliverable-node.button { transition: transform 140ms ease, box-shadow 140ms ease; } .deliverable-pages button:hover, .deliverable-node.button:hover { transform: translateY(-1px); } }
`;

const STANDALONE_SCRIPT = `
const stage = document.querySelector(".deliverable-stage");
const title = document.querySelector(".deliverable-title strong");
const subtitle = document.querySelector(".deliverable-title span");
const pages = document.querySelector(".deliverable-pages");
const scaleBox = document.querySelector(".deliverable-scale");
const pageElement = document.querySelector(".deliverable-page");
let activePageId = prototype.pageOrder[0];
function orderedNodes(page) {
  return Object.values(page.nodes).sort((left, right) => {
    const rank = { container: 0, image: 1, input: 2, text: 3, button: 4 };
    const difference = rank[left.type] - rank[right.type];
    if (difference !== 0) return difference;
    if (left.type === "container" && right.type === "container") return right.width * right.height - left.width * left.height;
    return left.id.localeCompare(right.id);
  });
}
function applyBounds(element, node) {
  element.style.left = String(node.x) + "px";
  element.style.top = String(node.y) + "px";
  element.style.width = String(node.width) + "px";
  element.style.height = String(node.height) + "px";
}
function nodeElement(node) {
  let element;
  if (node.type === "button") {
    element = document.createElement("button");
    element.type = "button";
    element.textContent = node.label;
    if (node.navigateToPageId) element.addEventListener("click", () => { activePageId = node.navigateToPageId; render(); });
  } else if (node.type === "input") {
    element = document.createElement("input");
    element.type = "text";
    element.placeholder = node.placeholder;
    element.setAttribute("aria-label", node.placeholder);
  } else if (node.type === "image") {
    element = document.createElement("div");
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", node.alt);
    const label = document.createElement("span");
    label.textContent = node.alt;
    element.append(label);
  } else {
    element = document.createElement("div");
    if (node.type === "text") element.textContent = node.text;
  }
  element.className = "deliverable-node " + node.type + (node.type === "container" && !node.parentId ? " root" : "");
  element.dataset.nodeId = node.id;
  applyBounds(element, node);
  if (node.type === "container" && node.fill) element.style.background = node.fill;
  if (node.type === "text") {
    element.style.fontSize = String(node.fontSize) + "px";
    if (node.color) element.style.color = node.color;
  }
  return element;
}
function fit(page) {
  const compact = window.innerWidth <= 400 || window.innerHeight <= 320;
  const availableWidth = Math.max(80, stage.clientWidth - (compact ? 16 : 48));
  const availableHeight = Math.max(60, window.innerHeight - (compact ? 60 : 112));
  const scale = Math.min(1, availableWidth / page.width, availableHeight / page.height);
  scaleBox.style.width = String(page.width * scale) + "px";
  scaleBox.style.height = String(page.height * scale) + "px";
  pageElement.style.transform = "scale(" + String(scale) + ")";
}
function render() {
  const page = prototype.pages[activePageId] || prototype.pages[prototype.pageOrder[0]];
  activePageId = page.id;
  title.textContent = prototype.name;
  subtitle.textContent = prototype.preset + " prototype · " + page.name;
  pages.replaceChildren(...prototype.pageOrder.map((pageId) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = prototype.pages[pageId].name;
    if (pageId === activePageId) button.setAttribute("aria-current", "page");
    button.addEventListener("click", () => { activePageId = pageId; render(); });
    return button;
  }));
  pageElement.style.width = String(page.width) + "px";
  pageElement.style.height = String(page.height) + "px";
  pageElement.setAttribute("aria-label", page.name);
  pageElement.replaceChildren(...orderedNodes(page).map(nodeElement));
  fit(page);
}
window.addEventListener("resize", () => fit(prototype.pages[activePageId]));
render();
`;

const REACT_MAIN = `import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import prototype from "./prototype";
import "./styles.css";

type NodeBase = { id: string; type: string; parentId?: string; x: number; y: number; width: number; height: number };
type UiNode = NodeBase & { text?: string; label?: string; placeholder?: string; alt?: string; fill?: string; color?: string; fontSize?: number; navigateToPageId?: string };
type UiPage = { id: string; name: string; width: number; height: number; nodes: Record<string, UiNode> };
type UiPrototype = { name: string; preset: string; pageOrder: string[]; pages: Record<string, UiPage> };
const document = prototype as UiPrototype;
const rank: Record<string, number> = { container: 0, image: 1, input: 2, text: 3, button: 4 };

function orderedNodes(page: UiPage): UiNode[] {
  return Object.values(page.nodes).sort((left, right) => {
    const difference = (rank[left.type] ?? 9) - (rank[right.type] ?? 9);
    if (difference !== 0) return difference;
    if (left.type === "container" && right.type === "container") return right.width * right.height - left.width * left.height;
    return left.id.localeCompare(right.id);
  });
}

function nodeStyle(node: UiNode): CSSProperties {
  return {
    left: node.x,
    top: node.y,
    width: node.width,
    height: node.height,
    ...(node.type === "container" && node.fill ? { background: node.fill } : {}),
    ...(node.type === "text" ? { color: node.color, fontSize: node.fontSize } : {}),
  };
}

function PrototypeNode({ node, navigate }: { node: UiNode; navigate(pageId: string): void }) {
  const className = "deliverable-node " + node.type + (node.type === "container" && !node.parentId ? " root" : "");
  if (node.type === "button") return <button type="button" className={className} style={nodeStyle(node)} data-node-id={node.id} onClick={() => node.navigateToPageId && navigate(node.navigateToPageId)}>{node.label}</button>;
  if (node.type === "input") return <input className={className} style={nodeStyle(node)} data-node-id={node.id} aria-label={node.placeholder} placeholder={node.placeholder} />;
  if (node.type === "image") return <div className={className} style={nodeStyle(node)} data-node-id={node.id} role="img" aria-label={node.alt}><span>{node.alt}</span></div>;
  return <div className={className} style={nodeStyle(node)} data-node-id={node.id}>{node.type === "text" ? node.text : null}</div>;
}

function App() {
  const [activePageId, setActivePageId] = useState(document.pageOrder[0]);
  const [scale, setScale] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const page = document.pages[activePageId] ?? document.pages[document.pageOrder[0]];
  const nodes = useMemo(() => orderedNodes(page), [page]);
  useEffect(() => {
    const fit = () => {
      const compact = window.innerWidth <= 400 || window.innerHeight <= 320;
      const width = Math.max(80, (stage.current?.clientWidth ?? window.innerWidth) - (compact ? 16 : 48));
      const height = Math.max(60, window.innerHeight - (compact ? 60 : 112));
      setScale(Math.min(1, width / page.width, height / page.height));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [page]);
  return <div className="deliverable-app">
    <header className="deliverable-toolbar"><div className="deliverable-title"><strong>{document.name}</strong><span>{document.preset} prototype · {page.name}</span></div><nav className="deliverable-pages" aria-label="Prototype pages">{document.pageOrder.map((pageId) => <button type="button" key={pageId} aria-current={pageId === page.id ? "page" : undefined} onClick={() => setActivePageId(pageId)}>{document.pages[pageId].name}</button>)}</nav></header>
    <div className="deliverable-stage" ref={stage}><div className="deliverable-scale" style={{ width: page.width * scale, height: page.height * scale }}><main className="deliverable-page" aria-label={page.name} style={{ width: page.width, height: page.height, transform: "scale(" + String(scale) + ")" }}>{nodes.map((node) => <PrototypeNode key={node.id} node={node} navigate={setActivePageId} />)}</main></div></div>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
`;

function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, sortedJson(nested)]),
  );
}

function stableJson(value: unknown, indentation?: number): string {
  return JSON.stringify(sortedJson(value), undefined, indentation);
}

function scriptJson(value: unknown): string {
  return stableJson(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function slug(value: string): string {
  return value
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gi, "-")
    .replaceAll(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 56) || "canvas-prototype";
}

function digest(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function sourceDigest(value: string): string {
  const raw = value.startsWith("sha256:") ? value.slice(7) : value;
  if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error("UI deliverable source content hash is invalid");
  return `sha256:${raw}`;
}

function standaloneHtml(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord): string {
  const title = escapeHtml(document.name);
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="color-scheme" content="light"><meta name="canvas:builder" content="${escapeHtml(UI_DELIVERABLE_BUILDER_VERSION)}"><meta name="canvas:source-revision" content="${escapeHtml(revision.revisionId)}"><title>${title}</title><style>${DELIVERABLE_CSS}</style></head>
<body><div class="deliverable-app"><header class="deliverable-toolbar"><div class="deliverable-title"><strong>${title}</strong><span></span></div><nav class="deliverable-pages" aria-label="Prototype pages"></nav></header><div class="deliverable-stage"><div class="deliverable-scale"><main class="deliverable-page"></main></div></div></div><script>const prototype=${scriptJson(document)};${STANDALONE_SCRIPT}</script></body></html>
`;
}

function orderedUiNodes(page: UiPrototypeDocument["pages"][string]) {
  const rank = { container: 0, image: 1, input: 2, text: 3, button: 4 } as const;
  return Object.values(page.nodes).sort((left, right) => {
    const difference = rank[left.type] - rank[right.type];
    if (difference !== 0) return difference;
    if (left.type === "container" && right.type === "container") {
      return right.width * right.height - left.width * left.height;
    }
    return left.id.localeCompare(right.id);
  });
}

function staticNodeHtml(node: ReturnType<typeof orderedUiNodes>[number]): string {
  const className = `deliverable-node ${node.type}${node.type === "container" && node.parentId === undefined ? " root" : ""}`;
  const styles = [
    `left:${node.x}px`,
    `top:${node.y}px`,
    `width:${node.width}px`,
    `height:${node.height}px`,
  ];
  if (node.type === "container" && node.fill !== undefined) styles.push(`background:${escapeHtml(node.fill)}`);
  if (node.type === "text") {
    styles.push(`font-size:${node.fontSize}px`);
    if (node.color !== undefined) styles.push(`color:${escapeHtml(node.color)}`);
  }
  const content = node.type === "text"
    ? escapeHtml(node.text)
    : node.type === "button"
      ? escapeHtml(node.label)
      : node.type === "input"
        ? escapeHtml(node.placeholder)
        : node.type === "image"
          ? `<span>${escapeHtml(node.alt)}</span>`
          : "";
  return `<div class="${className}" style="${styles.join(";")}" data-node-id="${escapeHtml(node.id)}">${content}</div>`;
}

function renderDocumentHtml(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord): string {
  const pages = document.pageOrder.map((pageId, index) => {
    const page = document.pages[pageId]!;
    return `<section class="canvas-render-sheet"><header><strong>${escapeHtml(page.name)}</strong><span>${index + 1} / ${document.pageOrder.length}</span></header><div class="deliverable-page canvas-render-page" data-page-id="${escapeHtml(page.id)}" style="width:${page.width}px;height:${page.height}px" aria-label="${escapeHtml(page.name)}">${orderedUiNodes(page).map(staticNodeHtml).join("")}</div></section>`;
  }).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="color-scheme" content="light"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'"><meta name="canvas:builder" content="${escapeHtml(UI_DELIVERABLE_BUILDER_VERSION)}"><meta name="canvas:source-revision" content="${escapeHtml(revision.revisionId)}"><title>${escapeHtml(document.name)}</title><style>${DELIVERABLE_CSS}
.canvas-render-body { width: max-content; margin: 0; color: #172033; background: #e9edf5; }
.canvas-render-document { display: grid; width: max-content; gap: 28px; padding: 32px; }
.canvas-render-sheet { display: grid; width: max-content; gap: 10px; }
.canvas-render-sheet > header { display: flex; align-items: center; justify-content: space-between; color: #4b5870; font-size: 12px; }
.canvas-render-sheet > header span { color: #7a879e; font-size: 10px; }
.canvas-render-page { flex: none; transform: none; }
.canvas-render-page .deliverable-node.button { cursor: default; }
.canvas-render-page .deliverable-node.input { display: flex; align-items: center; }
.canvas-render-page .deliverable-node.input { color: #718096; }
@media (prefers-reduced-motion: no-preference) { .canvas-render-page .deliverable-node { transition: none; } }
</style></head><body class="canvas-render-body"><main class="canvas-render-document" data-page-count="${document.pageOrder.length}">${pages}</main></body></html>
`;
}

function projectFiles(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord): ZipEntry[] {
  const packageName = `canvas-${slug(document.name)}`;
  const metadata = {
    artifactId: revision.artifactId,
    revisionId: revision.revisionId,
    sourceContentHash: sourceDigest(revision.contentHash),
    builderVersion: UI_DELIVERABLE_BUILDER_VERSION,
  };
  const packageJson = {
    name: packageName,
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
    dependencies: { react: "19.2.7", "react-dom": "19.2.7" },
    devDependencies: { vite: "7.2.4" },
  };
  const readme = `# ${document.name}\n\nReproducible React/Vite TypeScript deliverable generated from an immutable Canvas UI Prototype revision.\n\n- Artifact: \`${revision.artifactId}\`\n- Revision: \`${revision.revisionId}\`\n- Source hash: \`${metadata.sourceContentHash}\`\n- Builder: \`${UI_DELIVERABLE_BUILDER_VERSION}\`\n\nRun \`pnpm install --frozen-lockfile\`, then \`pnpm build\` or \`pnpm dev\`.\n`;
  const indexHtml = `<!doctype html>\n<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="color-scheme" content="light"><title>${escapeHtml(document.name)}</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`;
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      useDefineForClassFields: true,
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      allowJs: false,
      skipLibCheck: true,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      strict: true,
      forceConsistentCasingInFileNames: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      resolveJsonModule: true,
      isolatedModules: true,
      noEmit: true,
      jsx: "react-jsx",
    },
    include: ["src"],
  };
  return [
    { path: ".npmrc", bytes: Buffer.from("inject-workspace-packages=true\nstrict-peer-dependencies=true\n") },
    { path: "README.md", bytes: Buffer.from(readme) },
    { path: "canvas-deliverable.json", bytes: Buffer.from(`${stableJson(metadata, 2)}\n`) },
    { path: "index.html", bytes: Buffer.from(indexHtml) },
    { path: "package.json", bytes: Buffer.from(`${stableJson(packageJson, 2)}\n`) },
    { path: "pnpm-lock.yaml", bytes: Buffer.from(UI_DELIVERABLE_PNPM_LOCK) },
    { path: "src/main.tsx", bytes: Buffer.from(REACT_MAIN) },
    { path: "src/prototype.ts", bytes: Buffer.from(`const prototype = ${stableJson(document, 2)};\nexport default prototype;\n`) },
    { path: "src/styles.css", bytes: Buffer.from(`${DELIVERABLE_CSS.trim()}\n`) },
    { path: "tsconfig.json", bytes: Buffer.from(`${stableJson(tsconfig, 2)}\n`) },
  ];
}

function crcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let current = index;
    for (let bit = 0; bit < 8; bit += 1) current = (current & 1) === 1 ? 0xedb88320 ^ (current >>> 1) : current >>> 1;
    table[index] = current >>> 0;
  }
  return table;
}

const CRC_TABLE = crcTable();

function crc32(input: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of input) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

function zipArchive(entries: ZipEntry[]): { bytes: Buffer; entries: string[] } {
  const ordered = [...entries].sort((left, right) => left.path.localeCompare(right.path));
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of ordered) {
    if (!/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/u.test(entry.path)) {
      throw new Error(`UI deliverable ZIP path is unsafe: ${entry.path}`);
    }
    const name = Buffer.from(entry.path, "utf8");
    const checksum = crc32(entry.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.bytes.length, 18);
    local.writeUInt32LE(entry.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.bytes);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.bytes.length, 20);
    central.writeUInt32LE(entry.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0x81a40000, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + entry.bytes.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(ordered.length, 8);
  end.writeUInt16LE(ordered.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return {
    bytes: Buffer.concat([...localParts, centralDirectory, end]),
    entries: ordered.map((entry) => entry.path),
  };
}

export function buildUiDeliverable(revision: PrototypeArtifactRevisionRecord): UiDeliverable {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support HTML and React ZIP deliverables");
  const baseName = slug(revision.document.name);
  const htmlBytes = Buffer.from(standaloneHtml(revision.document, revision));
  const archive = zipArchive(projectFiles(revision.document, revision));
  return {
    builderVersion: UI_DELIVERABLE_BUILDER_VERSION,
    sourceContentHash: sourceDigest(revision.contentHash),
    html: {
      bytes: htmlBytes,
      contentHash: digest(htmlBytes),
      filename: `${baseName}.html`,
      mediaType: "text/html; charset=utf-8",
    },
    zip: {
      bytes: archive.bytes,
      contentHash: digest(archive.bytes),
      filename: `${baseName}-react.zip`,
      mediaType: "application/zip",
      entries: archive.entries,
    },
  };
}

export function buildUiRenderDocument(revision: PrototypeArtifactRevisionRecord): UiRenderDocument {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support rendered deliverables");
  if (revision.document.pageOrder.length > 12) throw new Error("UI render supports at most 12 pages");
  let totalPixels = 0;
  let totalHeight = 64;
  let maximumWidth = 0;
  for (const pageId of revision.document.pageOrder) {
    const page = revision.document.pages[pageId]!;
    if (
      !Number.isSafeInteger(page.width)
      || !Number.isSafeInteger(page.height)
      || page.width < 240
      || page.width > 4_032
      || page.height < 240
      || page.height > 4_096
    ) throw new Error("UI render page dimensions are outside the supported bounds");
    totalPixels += page.width * page.height;
    totalHeight += page.height + 66;
    maximumWidth = Math.max(maximumWidth, page.width);
  }
  if (totalPixels > 100_000_000 || totalHeight > 65_535) throw new Error("UI render exceeds the total document bounds");
  const html = renderDocumentHtml(revision.document, revision);
  const htmlBytes = Buffer.from(html);
  if (htmlBytes.length > 5_000_000) throw new Error("UI render HTML exceeds 5 MB");
  return {
    html,
    htmlContentHash: digest(htmlBytes),
    filenameBase: slug(revision.document.name),
    pageCount: revision.document.pageOrder.length,
    viewportWidth: maximumWidth + 64,
  };
}
