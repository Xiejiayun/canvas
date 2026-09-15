import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { MAX_HTML_APP_BYTES, MAX_HTML_APP_FILES, type GeneratedSourceFile, type HtmlPrototypeDocument, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { materializeHtmlDesignAssets } from "../src/html-design-assets.js";
import { HTML_DESIGN_MEDIA_CATALOG, HTML_DESIGN_MEDIA_GUIDANCE } from "../src/html-design-media.js";
import { HTML_DESIGN_MEDIA_ASSETS, HTML_DESIGN_MEDIA_LICENSES } from "../src/html-design-media-data.js";
import { buildUiDeliverable } from "../src/ui-deliverable.js";

const avatar = "canvas-assets/avatars/notionists-01.svg";
const alternate = "canvas-assets/avatars/notionists-02.svg";
const illustration = "canvas-assets/illustrations/open-peeps/sitting-relaxed.svg";
function document(files: GeneratedSourceFile[]): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "commercial-media", name: "Team space", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files, createdAt: "2026-09-15", updatedAt: "2026-09-15" };
}
function index(content: string): GeneratedSourceFile[] { return [{ path: "index.html", content: "<!doctype html>" + content }]; }

test("media stays optional and model reference catalogs contain metadata rather than SVG bodies", () => {
  const files = index("<h1>A text-led app</h1>");
  assert.deepEqual(materializeHtmlDesignAssets(files), files);
  assert.equal(materializeHtmlDesignAssets(files)[0], files[0]);
  for (const path of Object.keys(HTML_DESIGN_MEDIA_ASSETS)) assert.ok(HTML_DESIGN_MEDIA_CATALOG.includes(path));
  assert.doesNotMatch(HTML_DESIGN_MEDIA_CATALOG + HTML_DESIGN_MEDIA_GUIDANCE, /<svg|<path|base64,[a-z0-9+/]{50}/iu);
  assert.match(HTML_DESIGN_MEDIA_GUIDANCE, /Supplied user images and references take priority/u);
  assert.match(HTML_DESIGN_MEDIA_GUIDANCE, /initials-01\.svg = Initials MC \(Maya Chen\)/u);
  assert.match(HTML_DESIGN_MEDIA_GUIDANCE, /initials-08\.svg = Initials IW \(Iris Wu\)/u);
});

test("nested HTML, CSS, and literal JavaScript states materialize only chosen original SVGs and notices", () => {
  const source = [
    { path: "index.html", content: '<!doctype html><link rel="stylesheet" href="styles/app.css"><a href="pages/team.html">Team</a>' },
    { path: "pages/team.html", content: '<!doctype html><img src="../' + avatar + '" alt="Team member"><script src="../app.js"></script>' },
    { path: "styles/app.css", content: 'body{background-image:url("../' + illustration + '")}' },
    { path: "app.js", content: 'const images = ["' + avatar + '", "./' + alternate + '?v=1", "/' + alternate + '#avatar"];' },
  ];
  const before = structuredClone(source);
  const files = materializeHtmlDesignAssets(source);
  assert.deepEqual(source, before);
  assert.deepEqual(files.slice(0, source.length), source);
  assert.deepEqual(files.slice(source.length).map(file => file.path).sort(), [avatar, alternate, illustration, ...Object.values(HTML_DESIGN_MEDIA_LICENSES).map(notice => notice.path)].sort());
  for (const path of [avatar, alternate, illustration]) {
    const file = files.find(file => file.path === path)!;
    assert.equal(file.content, HTML_DESIGN_MEDIA_ASSETS[path as keyof typeof HTML_DESIGN_MEDIA_ASSETS]!.svg);
    assert.ok(file.content.length > 500);
  }
  assert.ok(!files.some(file => file.path === "canvas-assets/LICENSES.txt"), "media alone does not package unrelated font or icon notices");
  validatePrototypeArtifactDocument(document(files));
  assert.deepEqual(materializeHtmlDesignAssets(files), files);
});

test("old Apps receive new family notices while their original license and custom assets stay byte-identical", () => {
  const legacy = { path: "canvas-assets/LICENSES.txt", content: "Existing font and icon license snapshot.\n" };
  const custom = { path: avatar, content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30"><circle cx="15" cy="15" r="10" fill="#52674b"/></svg>' };
  const source = [...index('<img src="' + avatar + '" alt="Member"><img src="' + illustration + '" alt="">'), legacy, custom];
  const files = materializeHtmlDesignAssets(source);
  assert.equal(files.find(file => file.path === legacy.path), legacy);
  assert.equal(files.find(file => file.path === avatar), custom);
  for (const notice of Object.values(HTML_DESIGN_MEDIA_LICENSES)) assert.equal(files.find(file => file.path === notice.path)?.content, notice.content);
  assert.deepEqual(materializeHtmlDesignAssets(files), files, "no-op editing keeps existing media and notices");
  validatePrototypeArtifactDocument(document(files));
});

test("a single avatar family never copies the illustration collection or its license", () => {
  const files = materializeHtmlDesignAssets(index('<img src="' + avatar + '" alt=""><img src="' + avatar + '" alt="">'));
  assert.equal(files.length, 3);
  assert.equal(files.filter(file => file.path === avatar).length, 1);
  assert.equal(files.find(file => file.path === HTML_DESIGN_MEDIA_LICENSES.dicebear.path)?.content, HTML_DESIGN_MEDIA_LICENSES.dicebear.content);
  assert.ok(!files.some(file => file.path === HTML_DESIGN_MEDIA_LICENSES["open-peeps"].path));
  assert.ok(files.reduce((total, file) => total + Buffer.byteLength(file.content), 0) < 64 * 1024);
});

test("unknown media paths fail clearly and network or partial resource names are not imported", () => {
  for (const path of ["canvas-assets/avatars/notionists-99.svg", "canvas-assets/illustrations/open-peeps/not-a-person.svg", "canvas-assets/illustrations/unknown.svg"]) {
    assert.throws(() => materializeHtmlDesignAssets(index('<img src="' + path + '">')), /Unknown portable media asset/u);
  }
  const source = index('<p>canvas-assets/avatars/notionists-01.svg.bak</p><img src="https://example.com/' + avatar + '"><img src="//example.com/' + illustration + '">');
  assert.deepEqual(materializeHtmlDesignAssets(source), source);
});

test("existing custom avatars and illustrations remain valid without claiming a catalog license", () => {
  const path = "canvas-assets/avatars/my-avatar.svg";
  const source = [...index('<img src="' + path + '" alt="Custom">'), { path, content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>' }];
  assert.deepEqual(materializeHtmlDesignAssets(source), source);
  validatePrototypeArtifactDocument(document(source));
});

test("external JavaScript image sinks resolve against the HTML page, including nested page entrypoints", () => {
  for (const page of ["index.html", "pages/team.html"]) {
    const reference = page === "index.html" ? avatar : "../" + avatar;
    const source = [
      { path: page, content: '<!doctype html><img id="person" alt="Member"><script src="' + (page === "index.html" ? "" : "../") + 'scripts/deep/app.js"></script>' },
      { path: "scripts/deep/app.js", content: 'document.querySelector("#person").src="' + reference + '";' },
    ];
    const files = materializeHtmlDesignAssets(source);
    assert.equal(files.find(file => file.path === avatar)?.content, HTML_DESIGN_MEDIA_ASSETS[avatar]!.svg);
  }
});

test("host-managed family licenses cannot be removed or replaced while authored SVG bytes are retained", () => {
  const original = materializeHtmlDesignAssets(index('<img src="' + avatar + '" alt="Member">'));
  const licensePath = HTML_DESIGN_MEDIA_LICENSES.dicebear.path;
  const corrupted = original.map(file => file.path === licensePath ? { ...file, content: "License removed." } : file);
  assert.deepEqual(materializeHtmlDesignAssets(corrupted), original);
  const missing = original.filter(file => file.path !== licensePath);
  assert.deepEqual(materializeHtmlDesignAssets(missing), original);
  const retained = original.filter(file => file.path !== "index.html");
  const unused = materializeHtmlDesignAssets([...index("<h1>Media retained during editing</h1>"), ...retained.filter(file => file.path !== licensePath)]);
  assert.equal(unused.find(file => file.path === licensePath)?.content, HTML_DESIGN_MEDIA_LICENSES.dicebear.content);
  assert.equal(unused.find(file => file.path === avatar)?.content, HTML_DESIGN_MEDIA_ASSETS[avatar]!.svg);
});

test("an unrelated root page does not claim custom nested media, even when its basename matches the catalog", () => {
  for (const name of ["my-avatar", "notionists-01"]) {
    const customPath = "pages/canvas-assets/avatars/" + name + ".svg";
    const source = [
      { path: "index.html", content: '<!doctype html><a href="pages/team.html">Team</a>' },
      { path: "pages/team.html", content: '<!doctype html><img id="person" alt="Custom"><script src="scripts/app.js"></script>' },
      { path: "pages/scripts/app.js", content: 'document.querySelector("#person").src="canvas-assets/avatars/' + name + '.svg";' },
      { path: customPath, content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>' },
    ];
    assert.deepEqual(materializeHtmlDesignAssets(source), source);
  }
});

test("module-relative media and document-relative media use their actual URL bases", () => {
  const source = [
    { path: "pages/team.html", content: '<!doctype html><img id="person" alt="Member"><script type="module" src="scripts/app.js"></script>' },
    { path: "pages/scripts/app.js", content: 'import "./avatar.js";' },
    { path: "pages/scripts/avatar.js", content: 'document.querySelector("#person").src=new URL("../../' + avatar + '",import.meta.url).href;' },
  ];
  const files = materializeHtmlDesignAssets(source);
  assert.equal(files.find(file => file.path === avatar)?.content, HTML_DESIGN_MEDIA_ASSETS[avatar]!.svg);
  assert.equal(files.length, 5);
});

test("valid hash characters in source directories retain their document URL semantics", () => {
  for (const name of ["my-avatar", "notionists-01"]) {
    const source = [
      { path: "pages#team/index.html", content: '<!doctype html><img id="person" alt="Member"><script src="app.js"></script>' },
      { path: "pages#team/app.js", content: 'document.querySelector("#person").src="canvas-assets/avatars/' + name + '.svg";' },
      { path: "pages#team/canvas-assets/avatars/" + name + ".svg", content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>' },
    ];
    assert.deepEqual(materializeHtmlDesignAssets(source), source);
    validatePrototypeArtifactDocument({ ...document(source), entrypoint: "pages#team/index.html" });
  }
});

test("media, icons and their notices share the canonical file/byte budgets without mutating failed input", () => {
  const full = [...index('<img src="' + avatar + '">'), ...Array.from({ length: MAX_HTML_APP_FILES - 1 }, (_, i) => ({ path: "note-" + i + ".txt", content: "" }))];
  const before = structuredClone(full);
  assert.throws(() => materializeHtmlDesignAssets(full), /exceeds 64 source files/u);
  assert.deepEqual(full, before);
  const oversized = [...index('<img src="' + illustration + '"><img src="canvas-assets/icons/search.svg">'), { path: "notes.txt", content: "x".repeat(MAX_HTML_APP_BYTES - 100) }];
  assert.throws(() => materializeHtmlDesignAssets(oversized), /exceeds 2048 KiB/u);
  assert.equal(oversized.length, 2);
});

test("source ZIP retains selected media and notices exactly, while HTML export embeds them", () => {
  const files = materializeHtmlDesignAssets(index('<img src="' + avatar + '" alt="Member"><img src="' + illustration + '" alt="">'));
  const app = document(files);
  const deliverable = buildUiDeliverable({ artifactId: app.prototypeId, projectId: "media-project", revisionId: "media-rev", revisionNumber: 1, status: "draft", createdAt: app.createdAt, createdBy: "asset-test", contentHash: createHash("sha256").update(JSON.stringify(app)).digest("hex"), document: app });
  const zip = deliverable.zip.bytes, entries = new Map<string, string>();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const size = zip.readUInt32LE(offset + 18), nameLength = zip.readUInt16LE(offset + 26), extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8"), start = offset + 30 + nameLength + extraLength;
    entries.set(name, zip.subarray(start, start + size).toString("utf8")); offset = start + size;
  }
  assert.equal(entries.size, files.length);
  for (const file of files) assert.equal(entries.get(file.path), file.content);
  assert.ok(deliverable.html.bytes.length > Buffer.byteLength(files[0]!.content));
  assert.match(deliverable.html.bytes.toString("utf8"), /data:image\/svg\+xml/u);
});
