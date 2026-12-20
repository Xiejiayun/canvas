import { createHash } from "node:crypto";

import { MAX_RENDER_HTML_BYTES } from "@societas/browser-protocol";
import {
  validatePrototypeArtifactDocument,
  renderUiPrototypeHtml,
  renderHtmlPrototypeHtml,
  UI_PROTOTYPE_CSS,
  UI_PROTOTYPE_RUNTIME_SOURCE,
  type PrototypeArtifactRevisionRecord,
  type HtmlPrototypeDocument,
  type UiPrototypeDocument,
} from "@societas/prototype-artifacts";

import { UI_DELIVERABLE_PNPM_LOCK } from "./ui-deliverable-lock.js";
import { deterministicZip } from "./deterministic-zip.js";

export const UI_DELIVERABLE_BUILDER_VERSION = "canvas-ui-deliverable@3";
export const HTML_APP_DELIVERABLE_BUILDER_VERSION = "canvas-html-app@1";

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
  viewportHeight?: number;
  renderMode?: "html-app";
}

interface ZipEntry {
  path: string;
  bytes: Buffer;
}

const REACT_MAIN = `import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { mountUiPrototype } from "./runtime.js";
import prototype from "./prototype";
import "./styles.css";

function App() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => host.current ? mountUiPrototype(host.current, prototype) : undefined, []);
  return <div ref={host} />;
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
  return renderUiPrototypeHtml(document, { builderVersion: UI_DELIVERABLE_BUILDER_VERSION, sourceRevisionId: revision.revisionId });
}

function renderDocumentHtml(document: UiPrototypeDocument, revision: PrototypeArtifactRevisionRecord): string {
  return renderUiPrototypeHtml(document, { mode: "print", builderVersion: UI_DELIVERABLE_BUILDER_VERSION, sourceRevisionId: revision.revisionId });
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
    packageManager: "pnpm@10.33.0",
    scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
    dependencies: { react: "19.2.7", "react-dom": "19.2.7" },
    devDependencies: { vite: "7.2.4" },
  };
  const readme = `# ${document.name}\n\nReproducible React/Vite TypeScript deliverable generated from an immutable Canvas UI Prototype revision.\n\n- Artifact: \`${revision.artifactId}\`\n- Revision: \`${revision.revisionId}\`\n- Source hash: \`${metadata.sourceContentHash}\`\n- Builder: \`${UI_DELIVERABLE_BUILDER_VERSION}\`\n\nUse \`${packageJson.packageManager}\` with the included \`.npmrc\`. Run \`pnpm install --frozen-lockfile\`, then \`pnpm build\` or \`pnpm dev\`.\n\nAll interactions are local browser simulations. Form submissions do not contact a service. The review toolbar can simulate one failed submission; entered values remain available for retry. The typed source artifact and shared browser runtime are included under \`src/\`; the project has no Canvas workspace dependency.\n`;
  const indexHtml = `<!doctype html>\n<html lang="${escapeHtml(document.experience?.language ?? "en")}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content"><meta name="color-scheme" content="light"><meta name="canvas:builder" content="${escapeHtml(UI_DELIVERABLE_BUILDER_VERSION)}"><meta name="canvas:source-revision" content="${escapeHtml(revision.revisionId)}"><title>${escapeHtml(document.name)}</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n`;
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      useDefineForClassFields: true,
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      allowJs: true,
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
    { path: "src/prototype.ts", bytes: Buffer.from(`const prototype = ${stableJson(document, 2)} as const;\nexport type UiPrototypeDocument = typeof prototype;\nexport default prototype;\n`) },
    { path: "src/runtime.js", bytes: Buffer.from(UI_PROTOTYPE_RUNTIME_SOURCE) },
    { path: "src/runtime.d.ts", bytes: Buffer.from('import type { UiPrototypeDocument } from "./prototype";\nexport declare function mountUiPrototype(root: HTMLElement, prototype: UiPrototypeDocument): () => void;\n') },
    { path: "src/styles.css", bytes: Buffer.from(`${UI_PROTOTYPE_CSS.trim()}\n`) },
    { path: "tsconfig.json", bytes: Buffer.from(`${stableJson(tsconfig, 2)}\n`) },
  ];
}

export function buildUiDeliverable(revision: PrototypeArtifactRevisionRecord): UiDeliverable {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind === "html") {
    const htmlBytes = Buffer.from(renderHtmlPrototypeHtml(revision.document));
    const archive = deterministicZip(revision.document.files.map(file => ({ path: file.path, bytes: Buffer.from(file.content) })));
    const baseName = slug(revision.document.name);
    return {
      builderVersion: HTML_APP_DELIVERABLE_BUILDER_VERSION,
      sourceContentHash: sourceDigest(revision.contentHash),
      html: { bytes: htmlBytes, contentHash: digest(htmlBytes), filename: `${baseName}.html`, mediaType: "text/html; charset=utf-8" },
      zip: { bytes: archive.bytes, contentHash: digest(archive.bytes), filename: `${baseName}-source.zip`, mediaType: "application/zip", entries: archive.entries },
    };
  }
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support HTML and React ZIP deliverables");
  const baseName = slug(revision.document.name);
  const htmlBytes = Buffer.from(standaloneHtml(revision.document, revision));
  const archive = deterministicZip(projectFiles(revision.document, revision));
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

function designHtmlPages(document: HtmlPrototypeDocument): string[] {
  if (document.purpose !== "design") return [document.entrypoint];
  const pages = document.files
    .filter(file => /\.html?$/iu.test(file.path))
    .map(file => file.path)
    .sort((left, right) => left === document.entrypoint ? -1 : right === document.entrypoint ? 1 : left.localeCompare(right));
  return pages.length > 0 ? pages.slice(0, 12) : [document.entrypoint];
}

export function buildUiRenderDocument(revision: PrototypeArtifactRevisionRecord): UiRenderDocument {
  validatePrototypeArtifactDocument(revision.document);
  if (revision.document.kind === "html") {
    const pages = designHtmlPages(revision.document);
    let html = renderHtmlPrototypeHtml(revision.document);
    if (pages.length > 1) {
      const json = JSON.stringify(pages)
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
        .replaceAll("&", "\\u0026")
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029");
      const closeBody = html.lastIndexOf("</body>");
      const tag = `<script id="canvas-html-design-pages" type="application/json">${json}</script></body>`;
      html = closeBody >= 0 ? `${html.slice(0, closeBody)}${tag}${html.slice(closeBody + "</body>".length)}` : `${html}${tag}`;
    }
    if (Buffer.byteLength(html) > MAX_RENDER_HTML_BYTES) throw new Error("HTML App render document exceeds 16 MiB");
    return {
      html, htmlContentHash: digest(Buffer.from(html)), filenameBase: slug(revision.document.name), pageCount: pages.length,
      viewportWidth: revision.document.defaultViewport.width, viewportHeight: revision.document.defaultViewport.height,
      renderMode: "html-app",
    };
  }
  if (revision.document.kind !== "ui") throw new Error("Only UI Prototype revisions support rendered deliverables");
  if (revision.document.pageOrder.length > 12) throw new Error("UI render supports at most 12 pages");
  const maxPageHeight = revision.document.experience?.layout === "responsive" ? 8_000 : 4_096;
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
      || page.height > maxPageHeight
    ) throw new Error("UI render page dimensions are outside the supported bounds");
    totalPixels += page.width * page.height;
    totalHeight += page.height + 66;
    maximumWidth = Math.max(maximumWidth, page.width);
  }
  if (totalPixels > 100_000_000 || totalHeight > 65_535) throw new Error("UI render exceeds the total document bounds");
  const html = renderDocumentHtml(revision.document, revision);
  const htmlBytes = Buffer.from(html);
  if (htmlBytes.length > MAX_RENDER_HTML_BYTES) throw new Error("UI render HTML exceeds 16 MiB");
  return {
    html,
    htmlContentHash: digest(htmlBytes),
    filenameBase: slug(revision.document.name),
    pageCount: revision.document.pageOrder.length,
    viewportWidth: maximumWidth + 64,
  };
}
