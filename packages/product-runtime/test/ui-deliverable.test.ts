import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";

import {
  generateDemoPrototype,
  createUiReferencePrototype,
  renderUiPrototypeHtml,
  UI_PROTOTYPE_CSS,
  UI_PROTOTYPE_RUNTIME_SOURCE,
  type PrototypeArtifactRevisionRecord,
  type HtmlPrototypeDocument,
} from "@societas/prototype-artifacts";

import { buildUiDeliverable, buildUiRenderDocument, UI_DELIVERABLE_BUILDER_VERSION } from "../src/index.js";

const run = promisify(execFile);
const NOW = "2026-08-01T03:00:00.000Z";

function htmlRevision(): PrototypeArtifactRevisionRecord {
  const document: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "html-app", name: "Native studio", preset: "web",
    defaultViewport: { width: 1440, height: 900 }, entrypoint: "index.html",
    files: [
      { path: "index.html", content: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><main><h1>Native studio</h1><img src="mark.svg" alt="Studio"><button id="book">Book a visit</button><output id="status"></output></main><script src="app.js"></script></body></html>' },
      { path: "styles.css", content: 'main{display:grid;grid-template-columns:1fr 1fr;gap:32px;background:#112233;color:white}@media(max-width:600px){main{grid-template-columns:1fr}}' },
      { path: "app.js", content: 'document.querySelector("#book").onclick=()=>{document.querySelector("#status").textContent="Visit booked"};' },
      { path: "mark.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#f90"/></svg>' },
    ], createdAt: NOW, updatedAt: NOW,
  };
  return { ...revision(), artifactId: document.prototypeId, document, contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex") };
}

test("HTML App deliverables preserve canonical source files and share a deterministic preview", () => {
  const source = htmlRevision();
  assert.equal(source.document.kind, "html");
  const deliverable = buildUiDeliverable(source);
  assert.deepEqual(deliverable, buildUiDeliverable(source));
  assert.equal(deliverable.zip.filename, "native-studio-source.zip");
  const entries = archiveEntries(deliverable.zip.bytes);
  assert.equal(entries.size, source.document.files.length);
  for (const file of source.document.files) assert.equal(entries.get(file.path)?.toString("utf8"), file.content);
  assert.equal(deliverable.sourceContentHash, `sha256:${source.contentHash}`);
  assert.match(deliverable.html.bytes.toString("utf8"), /^<!doctype html>/iu);
  assert.doesNotMatch(deliverable.html.bytes.toString("utf8"), /mountUiPrototype/u);
});

test("HTML App screenshot requests preserve native viewport and source provenance", () => {
  const source = htmlRevision();
  const rendered = buildUiRenderDocument(source);
  assert.equal(rendered.renderMode, "html-app");
  assert.equal(rendered.pageCount, 1);
  assert.equal(rendered.viewportWidth, 1440);
  assert.equal(rendered.viewportHeight, 900);
  assert.equal(rendered.html, buildUiDeliverable(source).html.bytes.toString("utf8"));
  assert.equal(rendered.htmlContentHash, `sha256:${createHash("sha256").update(rendered.html).digest("hex")}`);
});

test("multi-page design HTML Apps embed ordered design pages for full-app rendering while prototypes stay single-entry", () => {
  const designSource = htmlRevision();
  assert.equal(designSource.document.kind, "html");
  designSource.document.purpose = "design";
  designSource.document.files.push(
    { path: "pricing.html", content: "<!doctype html><html><body><h1>Pricing</h1></body></html>" },
    { path: "about.html", content: "<!doctype html><html><body><h1>About</h1></body></html>" },
  );
  const renderedDesign = buildUiRenderDocument(designSource);
  assert.equal(renderedDesign.renderMode, "html-app");
  assert.equal(renderedDesign.pageCount, 3);
  assert.match(renderedDesign.html, /id="canvas-html-design-pages"/u);
  assert.match(renderedDesign.html, /\["index\.html","about\.html","pricing\.html"\]/u);

  const protoSource = structuredClone(designSource);
  assert.equal(protoSource.document.kind, "html");
  protoSource.document.purpose = "prototype";
  const renderedProto = buildUiRenderDocument(protoSource);
  assert.equal(renderedProto.pageCount, 1);
  assert.doesNotMatch(renderedProto.html, /id="canvas-html-design-pages"/u);
});

test("HTML App ZIP preserves portable Unicode and space-containing source paths", () => {
  const source = htmlRevision();
  assert.equal(source.document.kind, "html");
  source.document.files.push({ path: "资料/说明 文档.txt", content: "原始内容，不应重命名。\n" });
  const archive = archiveEntries(buildUiDeliverable(source).zip.bytes);
  assert.equal(archive.get("资料/说明 文档.txt")?.toString("utf8"), "原始内容，不应重命名。\n");
});

function revision(kind: "web" | "diagram" = "web"): PrototypeArtifactRevisionRecord {
  const document = generateDemoPrototype({ kind, prototypeId: "prototype-1", intent: "Incident command workspace", now: NOW });
  return {
    revisionId: "revision-1",
    artifactId: "artifact-1",
    projectId: "project-1",
    revisionNumber: 1,
    status: "kept",
    document,
    contentHash: createHash("sha256").update(JSON.stringify(document)).digest("hex"),
    createdBy: "human-1",
    createdAt: NOW,
  };
}

function archiveEntries(bytes: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 8), 0, "entries use deterministic store mode");
    assert.equal(bytes.readUInt16LE(offset + 10), 0, "entries use a fixed time");
    assert.equal(bytes.readUInt16LE(offset + 12), 0x0021, "entries use 1980-01-01");
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = bytes.subarray(nameStart, nameStart + nameLength).toString("utf8");
    entries.set(name, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50, "ZIP has a central directory");
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50, "ZIP has an end record");
  assert.equal(bytes.readUInt16LE(bytes.length - 12), entries.size);
  return entries;
}

test("UI deliverables rebuild byte-identically with valid self-contained HTML and ZIP entries", () => {
  const first = buildUiDeliverable(revision());
  const second = buildUiDeliverable(revision());
  assert.deepEqual(first, second);
  assert.equal(first.builderVersion, UI_DELIVERABLE_BUILDER_VERSION);
  assert.match(first.sourceContentHash, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(first.html.contentHash, `sha256:${createHash("sha256").update(first.html.bytes).digest("hex")}`);
  assert.equal(first.zip.contentHash, `sha256:${createHash("sha256").update(first.zip.bytes).digest("hex")}`);

  const html = first.html.bytes.toString("utf8");
  assert.match(html, /^<!doctype html>/u);
  assert.match(html, /const prototype=/u);
  assert.doesNotMatch(html, /https?:\/\//u);
  assert.doesNotMatch(html, /<script[^>]+src=/u);

  const entries = archiveEntries(first.zip.bytes);
  assert.deepEqual([...entries.keys()], first.zip.entries);
  assert.deepEqual([...entries.keys()], [
    ".npmrc",
    "canvas-deliverable.json",
    "index.html",
    "package.json",
    "pnpm-lock.yaml",
    "README.md",
    "src/main.tsx",
    "src/prototype.ts",
    "src/runtime.d.ts",
    "src/runtime.js",
    "src/styles.css",
    "tsconfig.json",
  ]);
  assert.equal(entries.get("pnpm-lock.yaml")?.length, 17_066);
  assert.equal(entries.get("src/runtime.js")!.toString("utf8"), UI_PROTOTYPE_RUNTIME_SOURCE);
  assert.equal(entries.get("src/styles.css")!.toString("utf8"), `${UI_PROTOTYPE_CSS.trim()}\n`);
  assert.match(entries.get("src/main.tsx")!.toString("utf8"), /mountUiPrototype\(host.current, prototype\)/u);
  assert.doesNotMatch(entries.get("src/main.tsx")!.toString("utf8"), /nodeStyle|orderedNodes/u);
  assert.equal(createHash("sha256").update(entries.get("pnpm-lock.yaml")!).digest("hex"), "fcce13ea9ba13b87339dba5403b4930d87438ebdaa3d88d8505118d9a381bdec");
  assert.deepEqual(JSON.parse(entries.get("package.json")!.toString("utf8")), {
    dependencies: { react: "19.2.7", "react-dom": "19.2.7" },
    devDependencies: { vite: "7.2.4" },
    name: "canvas-incident-command-workspace",
    packageManager: "pnpm@10.33.0",
    private: true,
    scripts: { build: "vite build", dev: "vite", preview: "vite preview" },
    type: "module",
    version: "1.0.0",
  });
  assert.match(entries.get("README.md")!.toString("utf8"), /pnpm@10\.33\.0.*pnpm install --frozen-lockfile/u);
});

test("generated React/Vite TypeScript project builds with its pinned dependency versions", { timeout: 120_000 }, async () => {
  const source = revision();
  source.document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "mobile-booking", now: NOW });
  const deliverable = buildUiDeliverable(source);
  const entries = archiveEntries(deliverable.zip.bytes);
  const directory = await realpath(await mkdtemp(join(tmpdir(), "canvas-ui-deliverable-")));
  try {
    for (const [path, bytes] of entries) {
      const target = join(directory, ...path.split("/"));
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, bytes);
    }
    const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const repositoryDependencies = join(repositoryRoot, "node_modules");
    const productDependencies = join(repositoryRoot, "apps", "product", "node_modules");
    await symlink(productDependencies, join(directory, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    await run(process.execPath, [join(repositoryDependencies, "vite", "bin", "vite.js"), "build"], { cwd: directory });
    await access(join(directory, "dist", "index.html"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("responsive exports preserve complete experience semantics and use the shared preview renderer", () => {
  const source = revision();
  source.document = createUiReferencePrototype({ scenario: "work-items", preset: "web", prototypeId: "work", now: NOW });
  const deliverable = buildUiDeliverable(source);
  assert.equal(deliverable.html.bytes.toString("utf8"), renderUiPrototypeHtml(source.document, { builderVersion: UI_DELIVERABLE_BUILDER_VERSION, sourceRevisionId: source.revisionId }));
  const entries = archiveEntries(deliverable.zip.bytes);
  assert.match(entries.get("src/prototype.ts")!.toString("utf8"), /"work-review"/u);
  assert.match(entries.get("src/prototype.ts")!.toString("utf8"), /"visibleWhen"/u);
  const printed = buildUiRenderDocument(source);
  assert.equal(printed.pageCount, source.document.pageOrder.length);
  assert.deepEqual([...printed.html.matchAll(/class="deliverable-page canvas-render-page" data-page-id="([^"]+)"/gu)].map(match => match[1]), source.document.pageOrder);
  assert.doesNotMatch(printed.html, /<script/iu);
  assert.match(printed.html, /deliverable-responsive/u);
});

test("UI render document contains every page without scripts or external resources", () => {
  const rendered = buildUiRenderDocument(revision());
  assert.equal(rendered.pageCount, 3);
  assert.equal(rendered.viewportWidth, 1_504);
  assert.match(rendered.htmlContentHash, /^sha256:[a-f0-9]{64}$/u);
  assert.equal((rendered.html.match(/class="deliverable-page canvas-render-page"/gu) ?? []).length, 3);
  assert.match(rendered.html, /Content-Security-Policy/u);
  assert.doesNotMatch(rendered.html, /<script/iu);
  assert.doesNotMatch(rendered.html, /https?:\/\//u);
});

test("UI deliverable builder fails closed for non-UI revisions", () => {
  assert.throws(() => buildUiDeliverable(revision("diagram")), /Only UI Prototype revisions/u);
  assert.throws(() => buildUiRenderDocument(revision("diagram")), /Only UI Prototype revisions/u);
});


test("exported React entry mounts through the browser document rather than the artifact object", () => {
  const source = archiveEntries(buildUiDeliverable(revision()).zip.bytes).get("src/main.tsx")!.toString("utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const root = { id: "root" };
  let mounted: unknown;
  new Script(compiled).runInNewContext({
    exports: {},
    document: { getElementById(id: string) { assert.equal(id, "root"); return root; } },
    require(name: string) {
      if (name === "react-dom/client") return { createRoot(element: unknown) { mounted = element; return { render() {} }; } };
      if (name === "react/jsx-runtime") return { jsx: (component: unknown) => ({ component }), jsxs: (component: unknown) => ({ component }) };
      if (name === "./prototype") return { default: revision().document };
      if (name === "react" || name === "./styles.css" || name === "./runtime.js") return {};
      throw new Error(`Unexpected generated import: ${name}`);
    },
  });
  assert.equal(mounted, root);
});
