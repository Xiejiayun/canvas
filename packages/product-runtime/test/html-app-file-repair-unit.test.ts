import assert from "node:assert/strict";
import test from "node:test";
import { applyHtmlAppFileRepair, htmlAppFileRepairSchema } from "../src/html-app-file-repair.js";
import { buildDocument } from "../src/prototype-generation-provider.js";
import { htmlAppSourceHash } from "../src/html-app-quality.js";
import { UI_UX_PRO_MAX_LICENSE_PATH } from "../src/ui-ux-pro-max.js";
import { htmlAppResponse } from "./fixtures/html-app.js";
import { generationImageAssetPath, type PrototypeGenerationImage } from "../src/generation-images.js";

const input = { kind: "web" as const, prototypeId: "file-repair", intent: "A booking prototype", now: "2026-11-03T00:00:00.000Z" };
function fixture() {
  const base = buildDocument(htmlAppResponse(), input);
  if (base.kind !== "html") throw new Error("Expected HTML");
  const repair = { name: base.name, preset: base.preset, defaultViewport: base.defaultViewport, entrypoint: base.entrypoint,
    baseSourceHash: htmlAppSourceHash(base), files: [{ path: "styles.css", content: `${base.files[1]!.content}\nh1 { font-size: 3rem; }` }], deletedPaths: [] as string[] };
  return { base, repair };
}

function validate(candidate: ReturnType<typeof applyHtmlAppFileRepair>) {
  const document = buildDocument({ name: candidate.name, preset: candidate.preset, defaultViewport: candidate.defaultViewport, entrypoint: candidate.entrypoint, files: candidate.files }, input);
  if (document.kind !== "html") throw new Error("Expected HTML");
  return document;
}

test("file repair retains untouched bytes, source identity and independent copies", () => {
  const { base, repair } = fixture(), before = structuredClone(base);
  const next = applyHtmlAppFileRepair(base, repair);
  assert.deepEqual(base, before);
  assert.deepEqual(next.files.filter(file => file.path !== "styles.css"), base.files.filter(file => file.path !== "styles.css"));
  next.files[0]!.content = "changed only in the copy";
  assert.deepEqual(base, before);
  assert.equal(next.prototypeId, base.prototypeId); assert.equal(next.createdAt, base.createdAt);
  assert.deepEqual(htmlAppFileRepairSchema(base).properties.baseSourceHash.enum, [htmlAppSourceHash(base)]);
});

test("explicit rename replaces the entrypoint and deletes only the named old source", () => {
  const { base, repair } = fixture();
  const next = applyHtmlAppFileRepair(base, { ...repair, entrypoint: "booking.html", files: [{ ...base.files[0]!, path: "booking.html" }], deletedPaths: ["index.html"] });
  assert.equal(next.entrypoint, "booking.html"); assert.ok(!next.files.some(file => file.path === "index.html"));
  const validated = buildDocument({ name: next.name, preset: next.preset, defaultViewport: next.defaultViewport, entrypoint: next.entrypoint, files: next.files }, input);
  assert.equal(validated.kind, "html");
});

for (const [label, change] of [
  ["stale hash", { baseSourceHash: `sha256:${"0".repeat(64)}` }],
  ["unexpected identity", { prototypeId: "other" }],
  ["changed preset", { preset: "mobile" }],
  ["duplicate replacement", { files: [{ path: "styles.css", content: "body{}" }, { path: "styles.css", content: "html{}" }] }],
  ["duplicate deletion", { deletedPaths: ["app.js", "app.js"] }],
  ["replace and delete", { deletedPaths: ["styles.css"] }],
  ["unknown deletion", { deletedPaths: ["missing.js"] }],
  ["path traversal", { files: [{ path: "../outside.css", content: "body{}" }] }],
  ["license rewrite", { files: [{ path: UI_UX_PRO_MAX_LICENSE_PATH, content: "changed" }] }],
  ["license deletion", { deletedPaths: [UI_UX_PRO_MAX_LICENSE_PATH] }],
  ["file size limit", { files: [{ path: "styles.css", content: "x".repeat(2 * 1024 * 1024 + 1) }] }],
] as const) test(`rejects ${label} without changing the saved source`, () => {
  const { base, repair } = fixture(), before = structuredClone(base);
  assert.throws(() => validate(applyHtmlAppFileRepair(base, { ...repair, ...change })));
  assert.deepEqual(base, before);
});

test("a source change invalidates the earlier repair hash and all broken dependencies still fail normal validation", () => {
  const { base, repair } = fixture();
  const next = validate(applyHtmlAppFileRepair(base, repair));
  assert.throws(() => applyHtmlAppFileRepair(next, repair), /source hash/);
  const broken = applyHtmlAppFileRepair(base, { ...repair, files: [], deletedPaths: ["app.js"] });
  assert.throws(() => buildDocument({ name: broken.name, preset: broken.preset, defaultViewport: broken.defaultViewport, entrypoint: broken.entrypoint, files: broken.files }, input), /app\.js|resource|resolve/i);
});

test("new managed assets are materialized before canonical dependency validation", () => {
  const { base, repair } = fixture();
  const before = structuredClone(base);
  const next = validate(applyHtmlAppFileRepair(base, { ...repair, files: [{ path: "styles.css", content: `${repair.files[0]!.content}\n#book::before { content: ''; width: 20px; height: 20px; background: currentColor; mask: url('canvas-assets/icons/search.svg') center/contain; }` }] }));
  assert.ok(next.files.some(file => file.path === "canvas-assets/icons/search.svg"));
  assert.ok(next.files.some(file => file.path === "canvas-assets/LICENSES.txt"));
  assert.deepEqual(next.files.find(file => file.path === "app.js"), base.files.find(file => file.path === "app.js"));
  assert.ok(!base.files.some(file => file.path === "canvas-assets/icons/search.svg"));
  assert.deepEqual(base, before);
  assert.throws(() => applyHtmlAppFileRepair(next, { ...repair, baseSourceHash: htmlAppSourceHash(next), deletedPaths: ["canvas-assets/icons/search.svg"] }), /managed assets/);
});

test("reconstructed repairs still enforce the existing whole-App edit boundary", () => {
  const { base, repair } = fixture();
  const candidate = applyHtmlAppFileRepair(base, repair);
  assert.equal(buildDocument(candidate, { ...input, artifactEdit: { document: base, scope: "prototype", semanticObjectIds: [] } }).kind, "html");
  for (const scope of ["page", "selection"] as const) assert.throws(() => buildDocument(candidate, { ...input, artifactEdit: { document: base, scope, pageId: "index.html", semanticObjectIds: [] } }), /whole-App/);
});

test("a repair can introduce an authorized supplied image before dependency validation", () => {
  const { base, repair } = fixture();
  const image: PrototypeGenerationImage = { revisionId: "photo-1", name: "Portrait", role: "asset", mediaType: "image/png", width: 1, height: 1,
    base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
  const path = generationImageAssetPath(image);
  const candidate = applyHtmlAppFileRepair(base, { ...repair, files: [{ ...base.files[0]!, content: base.files[0]!.content.replace("</main>", `<img src="${path}" alt="A supplied portrait"></main>`) }] });
  const source = { name: candidate.name, preset: candidate.preset, defaultViewport: candidate.defaultViewport, entrypoint: candidate.entrypoint, files: candidate.files };
  for (const editing of [false, true]) {
    const document = buildDocument(editing ? candidate : source, { ...input, referenceImages: [image], ...(editing ? { artifactEdit: { document: base, scope: "prototype" as const, semanticObjectIds: [] } } : {}) });
    assert.ok(document.kind === "html" && document.files.find(file => file.path === path)?.content.includes(image.base64));
  }
  assert.throws(() => buildDocument(source, { ...input, referenceImages: [{ ...image, role: "reference" }] }), /missing local file/);
});
