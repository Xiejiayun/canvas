import assert from "node:assert/strict";
import test from "node:test";
import { generateDemoHtmlPrototype, renderHtmlPrototypeHtml, validatePrototypeArtifactDocument, validatePrototypeArtifactRecord, type HtmlPrototypeDocument } from "../src/index.js";
import { prepareHtmlSources } from "../src/html-sources.js";

function fixture(): HtmlPrototypeDocument {
  return {
    schemaVersion: 1, kind: "html", prototypeId: "native-app", name: "Native App", preset: "web", defaultViewport: { width: 1280, height: 900 }, entrypoint: "pages/index.html", createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z",
    files: [
      { path: "pages/index.html", content: '<!doctype html><html><head><link rel="stylesheet" href="../styles/main.css"><script type="module" src="../scripts/app.js"></script></head><body><main><h1>Good design</h1><img src="../assets/mark.svg" alt="Our mark"><button id="add">Add one</button><output>0</output><a href="details.html#summary">Details</a></main></body></html>' },
      { path: "pages/details.html", content: '<!doctype html><html><body><h1 id="summary">Details</h1><a href="index.html">Back</a></body></html>' },
      { path: "styles/main.css", content: '@import "./tokens.css";main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--gap)}h1{background-image:url("../assets/mark.svg")}@media(max-width:600px){main{grid-template-columns:1fr}}' },
      { path: "styles/tokens.css", content: ':root{--gap:23px;color:#20362b}' },
      { path: "scripts/app.js", content: 'import { increment } from "./counter.js";const output=document.querySelector("output");document.querySelector("button").onclick=()=>output.textContent=String(increment());fetch("../data/items.json").then(r=>r.json()).then(data=>document.body.dataset.items=data.length);' },
      { path: "scripts/counter.js", content: 'let count=0;export function increment(){return ++count;}' },
      { path: "assets/mark.svg", content: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="#34765b"/></svg>' },
      { path: "data/items.json", content: '["one","two"]' },
    ],
  };
}

test("HTML purpose is optional for legacy documents and only stores Design or Prototype", () => {
  const legacy = fixture();
  validatePrototypeArtifactDocument(legacy);
  assert.ok(!Object.hasOwn(legacy, "purpose"));
  for (const purpose of ["design", "prototype"] as const) {
    const document = { ...legacy, purpose };
    validatePrototypeArtifactDocument(document);
    assert.equal(document.purpose, purpose);
  }
  for (const purpose of ["auto", "interactive", "", null, 1]) {
    assert.throws(() => validatePrototypeArtifactDocument({ ...legacy, purpose }), /purpose must be design or prototype/u);
  }
});

test("native App retains original multi-file source and renders deterministically without evaluating authored scripts", () => {
  const document = fixture(); const before = structuredClone(document);
  validatePrototypeArtifactDocument(document);
  const result = renderHtmlPrototypeHtml(document);
  assert.equal(renderHtmlPrototypeHtml(document), result);
  assert.deepEqual(document, before);
  assert.ok(result.startsWith("<!doctype html>"));
  assert.ok(result.includes('sandbox="allow-scripts allow-forms"'));
  assert.ok(result.includes("connect-src &#39;none&#39;") || result.includes("connect-src 'none'"));
  const sources = prepareHtmlSources(document);
  assert.ok(sources.pages["pages/index.html"]?.includes('data-canvas-app-target="https://canvas-app.invalid/pages/details.html#summary"'));
  assert.ok(sources.imports["https://canvas-app.invalid/scripts/app.js"]?.startsWith("data:text/javascript"));
  assert.equal(sources.resources["styles/main.css"]?.content, document.files[2]!.content);
});

test("portable source tree rejects traversal, ambiguous paths and missing HTML entrypoint", () => {
  for (const invalid of ["../secret.txt", "/index.html", "C:/data.txt", "assets\\icon.svg", "a/../index.html", "CON.txt", "folder/file. "]) {
    const document = fixture(); document.files.push({ path: invalid, content: "test" });
    assert.throws(() => validatePrototypeArtifactDocument(document), /portable relative file path/u, invalid);
  }
  const duplicate = fixture(); duplicate.files.push({ path: "PAGES/INDEX.HTML", content: "duplicate" });
  assert.throws(() => validatePrototypeArtifactDocument(duplicate), /must be unique/u);
  for (const entrypoint of ["missing.html", "PAGES/index.html", "scripts/app.js"]) {
    const document = fixture(); document.entrypoint = entrypoint;
    assert.throws(() => validatePrototypeArtifactDocument(document), /declared HTML file/u);
  }
});

test("missing HTML, CSS, SVG and JavaScript module dependencies fail before a preview is accepted", () => {
  for (const path of ["pages/details.html", "styles/tokens.css", "assets/mark.svg", "scripts/counter.js", "data/items.json"]) {
    const document = fixture(); document.files = document.files.filter(file => file.path !== path);
    assert.throws(() => validatePrototypeArtifactDocument(document), /missing local file/u, path);
  }
});

test("unsupported build requirements and external resources are diagnosed instead of silently replaced", () => {
  const scripts = ['import React from "react";', 'const x: number = 1;', 'const x = <div />;', 'import("./"+name+".js");', 'fetch("https://example.com/user");'];
  for (const content of scripts) {
    const document = fixture(); document.files.find(file => file.path === "scripts/app.js")!.content = content;
    assert.throws(() => validatePrototypeArtifactDocument(document), /requires a build step|browser JavaScript|literal local file|external resource/u);
  }
  const remoteImage = fixture(); remoteImage.files[0]!.content = '<img src="https://example.com/image.png">';
  assert.throws(() => validatePrototypeArtifactDocument(remoteImage), /external resource/u);
});

test("module cycles remain native imports and CSS cycles do not recurse indefinitely", () => {
  const document = fixture();
  document.files.find(file => file.path === "scripts/counter.js")!.content = 'import "./app.js";export function increment(){return 1;}';
  document.files.find(file => file.path === "styles/tokens.css")!.content = '@import "./main.css";:root{--gap:16px}';
  assert.doesNotThrow(() => renderHtmlPrototypeHtml(document));
});

test("classic scripts retain classic language semantics instead of being forced into module syntax", () => {
  const document = fixture();
  document.files[0]!.content += '<script src="../scripts/classic.js"></script>';
  document.files.push({ path: "scripts/classic.js", content: 'with ({ label: "Classic source" }) { document.body.dataset.label = label; }' });
  assert.doesNotThrow(() => renderHtmlPrototypeHtml(document));
});

test("literal fetch dependencies use each consuming HTML document while module imports use the script path", () => {
  const document = fixture(); document.entrypoint = "index.html";
  document.files = [
    { path: "index.html", content: '<script src="js/classic.js"></script><script type="module" src="js/app.js"></script>' },
    { path: "nested/index.html", content: '<script src="../js/classic.js"></script><script type="module" src="../js/app.js"></script>' },
    { path: "js/classic.js", content: 'fetch("./data.json").then(response=>response.json());' },
    { path: "js/app.js", content: 'import { load } from "./loader.js";load();' },
    { path: "js/loader.js", content: 'export function load(){return fetch("./data.json").then(response=>response.json())}' },
    { path: "data.json", content: '"root data"' },
    { path: "nested/data.json", content: '"nested data"' },
  ];
  assert.doesNotThrow(() => renderHtmlPrototypeHtml(document));
  document.files = document.files.filter(file => file.path !== "nested/data.json");
  document.files.push({ path: "js/data.json", content: '"not the browser fetch base"' });
  assert.throws(() => validatePrototypeArtifactDocument(document), /nested\/index.html: missing local file "nested\/data.json"/u);
  // The shared transitive module must still reject the missing nested resource without a classic script.
  document.files[1]!.content = '<script type="module" src="../js/app.js"></script>';
  assert.throws(() => validatePrototypeArtifactDocument(document), /nested\/index.html: missing local file "nested\/data.json"/u);
});

test("source size and viewport bounds are enforced without trimming source content", () => {
  const document = fixture(); document.files.push({ path: "notes.txt", content: "x".repeat(2 * 1024 * 1024) });
  assert.throws(() => validatePrototypeArtifactDocument(document), /2048 KiB/u);
  const viewport = fixture(); viewport.defaultViewport.width = 100_000;
  assert.throws(() => validatePrototypeArtifactDocument(viewport), /4096 CSS pixels/u);
});

test("HTML artifact records use the same durable kind discriminator", () => {
  assert.doesNotThrow(() => validatePrototypeArtifactRecord({ artifactId: "native-app", projectId: "project", kind: "html", currentRevisionId: "revision", createdBy: "user", createdAt: "2026-09-14T00:00:00.000Z" }));
});

test("deterministic web and mobile development generation creates native browser sources", () => {
  for (const kind of ["web", "mobile"] as const) {
    const document = generateDemoHtmlPrototype({ kind, prototypeId: "demo", intent: "A focused workspace <with details>", now: "2026-09-14T00:00:00.000Z" });
    assert.equal(document.kind, "html"); assert.equal(document.preset, kind);
    assert.ok(document.files.find(file => file.path === "index.html")!.content.includes("&lt;with details&gt;"));
    assert.doesNotThrow(() => renderHtmlPrototypeHtml(document));
  }
});
