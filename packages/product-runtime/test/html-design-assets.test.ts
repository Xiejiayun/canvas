import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { MAX_HTML_APP_BYTES, MAX_HTML_APP_FILES, type GeneratedSourceFile, type HtmlPrototypeDocument, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { buildUiDeliverable } from "../src/ui-deliverable.js";
import { materializeHtmlDesignAssets } from "../src/html-design-assets.js";

function document(files: GeneratedSourceFile[]): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "portable-assets", name: "Portable assets", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files, createdAt: "2026-09-14T00:00:00Z", updatedAt: "2026-09-14T00:00:00Z" };
}

test("optional assets preserve authored source and do not impose a default theme", () => {
  const files = [{ path: "index.html", content: "<!doctype html><h1>A deliberate system-font design</h1>" }];
  assert.deepEqual(materializeHtmlDesignAssets(files), files);
  assert.equal(materializeHtmlDesignAssets(files)[0], files[0]);
});

test("nested CSS imports materialize licensed original WOFF2 fonts without rewriting authored files", () => {
  const source = [
    { path: "index.html", content: '<!doctype html><link rel="stylesheet" href="styles/app.css"><h1>Portable type</h1>' },
    { path: "styles/app.css", content: '@import "../canvas-assets/typography.css";h1{font-family:"Newsreader Variable",serif}' },
  ];
  const files = materializeHtmlDesignAssets(source);
  assert.deepEqual(files.slice(0, source.length), source);
  assert.equal(source.length, 2);
  assert.deepEqual(files.slice(2).map(file => file.path), ["canvas-assets/typography.css", "canvas-assets/LICENSES.txt"]);
  const css = files.find(file => file.path.endsWith("typography.css"))!.content;
  const fontHashes = [...css.matchAll(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/gu)].map(match => {
    const bytes = Buffer.from(match[1]!, "base64");
    assert.equal(bytes.toString("ascii", 0, 4), "wOF2");
    return createHash("sha256").update(bytes).digest("hex");
  });
  assert.deepEqual(fontHashes, ["3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62", "62981321d9a3cc7a61a73792729043703fd6112da86e8ec848bb57f088578757"]);
  assert.match(css, /SIL OPEN FONT LICENSE Version 1\.1/u);
  assert.doesNotMatch(css, /(?:body|:root|h1)\s*\{/u);
  assert.ok(Buffer.byteLength(css) < 160 * 1024);
  validatePrototypeArtifactDocument(document(files));
  assert.deepEqual(materializeHtmlDesignAssets(files), files, "repeated save and inspection must not duplicate resources");
});

test("only requested icons are materialized, with portable outline geometry and full redistribution notices", () => {
  const files = materializeHtmlDesignAssets([{ path: "index.html", content: '<!doctype html><img src="canvas-assets/icons/search.svg" alt="Search"><style>.next{mask:url(canvas-assets/icons/arrow-right.svg)}</style>' }]);
  assert.deepEqual(files.map(file => file.path), ["index.html", "canvas-assets/icons/search.svg", "canvas-assets/icons/arrow-right.svg", "canvas-assets/LICENSES.txt"]);
  assert.match(files[1]!.content, /viewBox="0 0 24 24"/u);
  assert.match(files[1]!.content, /stroke="currentColor"/u);
  assert.match(files[1]!.content, /ISC License/u);
  assert.match(files[1]!.content, /The MIT License/u);
  assert.doesNotMatch(files[1]!.content, /<(?:script|image|foreignObject)\b/u);
  validatePrototypeArtifactDocument(document(files));
});

test("sprite fragments and query strings resolve to one materialized source", () => {
  const files = materializeHtmlDesignAssets([{ path: "index.html", content: '<!doctype html><svg><use href="./canvas-assets/icons.svg#search"/></svg><svg><use href="/canvas-assets/icons.svg?v=1#arrow-right"/></svg>' }]);
  assert.equal(files.filter(file => file.path === "canvas-assets/icons.svg").length, 1);
  assert.match(files.find(file => file.path === "canvas-assets/icons.svg")!.content, /<symbol id="search"/u);
});

test("domain icons and literal alternate states are packaged once without copying the catalog", () => {
  const source = [
    { path: "index.html", content: '<!doctype html><link rel="stylesheet" href="styles/app.css"><button aria-label="Save appointment"><span class="icon" aria-hidden="true"></span></button><script src="app.js"></script>' },
    { path: "styles/app.css", content: '.icon{background:currentColor;mask:url("../canvas-assets/icons/stethoscope.svg") center/contain no-repeat}' },
    { path: "app.js", content: 'const states = ["canvas-assets/icons/bookmark.svg", "canvas-assets/icons/bookmark-check.svg"];document.querySelector("button").onclick=()=>{document.querySelector(".icon").style.maskImage=`url("${states[1]}")`};' },
    { path: "appointments.html", content: '<!doctype html><img src="canvas-assets/icons/stethoscope.svg" alt=""><img src="canvas-assets/icons/calendar-check.svg" alt="">' },
  ];
  const files = materializeHtmlDesignAssets(source);
  assert.deepEqual(files.slice(0, source.length), source);
  assert.deepEqual(files.slice(source.length).map(file => file.path).sort(), [
    "canvas-assets/LICENSES.txt", "canvas-assets/icons/bookmark-check.svg", "canvas-assets/icons/bookmark.svg",
    "canvas-assets/icons/calendar-check.svg", "canvas-assets/icons/stethoscope.svg",
  ]);
  assert.ok(files.reduce((bytes, file) => bytes + Buffer.byteLength(file.content), 0) < 32 * 1024, "a few icons must not carry the full catalog or font binaries");
  validatePrototypeArtifactDocument(document(files));
  assert.deepEqual(materializeHtmlDesignAssets(files), files, "edits must preserve the same source and icon bytes");
});

test("existing asset and license source is preserved exactly during edits", () => {
  const files = [
    { path: "index.html", content: '<!doctype html><link rel="stylesheet" href="canvas-assets/typography.css"><img src="canvas-assets/icons/search.svg" alt="">' },
    { path: "canvas-assets/typography.css", content: "/* deliberately authored typography */" },
    { path: "canvas-assets/icons/search.svg", content: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
    { path: "canvas-assets/LICENSES.txt", content: "Existing license notices." },
  ];
  assert.deepEqual(materializeHtmlDesignAssets(files), files);
});

test("network paths and partial filenames do not materialize local assets", () => {
  const files = [{ path: "index.html", content: '<!doctype html><p>canvas-assets/typography.css.bak</p><img src="https://example.com/canvas-assets/icons/search.svg">' }];
  assert.deepEqual(materializeHtmlDesignAssets(files), files);
  assert.throws(() => materializeHtmlDesignAssets([{ path: "index.html", content: '<img src="canvas-assets/icons/nonexistent.svg">' }]), /Unknown portable icon/u);
});

test("materialized fonts, icons and license files count toward both canonical source limits", () => {
  const fileLimit = [{ path: "index.html", content: '<img src="canvas-assets/icons/search.svg">' }, ...Array.from({ length: MAX_HTML_APP_FILES - 1 }, (_, index) => ({ path: `notes-${index}.txt`, content: "" }))];
  assert.throws(() => materializeHtmlDesignAssets(fileLimit), /exceeds 64 source files/u);
  const byteLimit = [{ path: "index.html", content: '<link rel="stylesheet" href="canvas-assets/typography.css">' }, { path: "notes.txt", content: "x".repeat(MAX_HTML_APP_BYTES - 100) }];
  assert.throws(() => materializeHtmlDesignAssets(byteLimit), /exceeds 2048 KiB/u);
  assert.equal(byteLimit.length, 2, "failed materialization must not mutate source");
});

test("source ZIP exports retain the exact generated asset and license bytes", () => {
  const files = materializeHtmlDesignAssets([{ path: "index.html", content: '<!doctype html><link rel="stylesheet" href="canvas-assets/typography.css"><h1>Archive integrity</h1><img src="canvas-assets/icons/search.svg" alt="">' }]);
  const app = document(files);
  const deliverable = buildUiDeliverable({ artifactId: app.prototypeId, projectId: "project-assets", revisionId: "rev-assets", revisionNumber: 1, status: "draft", createdAt: app.createdAt, createdBy: "asset-test", contentHash: createHash("sha256").update(JSON.stringify(app)).digest("hex"), document: app });
  const zip = deliverable.zip.bytes;
  let offset = 0;
  const entries = new Map<string, string>();
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26), extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    entries.set(name, zip.subarray(start, start + size).toString("utf8")); offset = start + size;
  }
  assert.equal(entries.size, files.length);
  for (const file of files) assert.equal(entries.get(file.path), file.content);
});

test("subdirectory JS modules referencing root-relative canvas-assets materialize icons at root", () => {
  const source = [
    { path: "index.html", content: '<!doctype html><html><body><div id="app"></div><script type="module" src="src/main.js"></script></body></html>' },
    { path: "src/main.js", content: 'import { iconPath } from "./icons.mjs"; document.getElementById("app").innerHTML = `<img src="${iconPath}" alt="Search">`;' },
    { path: "src/icons.mjs", content: 'export const iconPath = "canvas-assets/icons/search.svg";' },
  ];
  const files = materializeHtmlDesignAssets(source);
  assert.ok(files.some(file => file.path === "canvas-assets/icons/search.svg"));
  assert.ok(files.some(file => file.path === "canvas-assets/LICENSES.txt"));
  validatePrototypeArtifactDocument(document(files));
});
