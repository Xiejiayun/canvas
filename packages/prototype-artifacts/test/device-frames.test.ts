import assert from "node:assert/strict";
import test from "node:test";
import { DEVICE_FRAMES, generateDemoPrototype, getDeviceFrame, validatePrototypeArtifactDocument, type HtmlPrototypeDocument } from "../src/index.js";

test("device catalog distinguishes models with the same logical viewport", () => {
  assert.equal(new Set(DEVICE_FRAMES.map((frame) => frame.id)).size, DEVICE_FRAMES.length);
  assert.deepEqual(DEVICE_FRAMES.filter((frame) => frame.width === 390 && frame.height === 844).map((frame) => frame.id), [
    "iphone-17e", "iphone-16e", "iphone-14", "iphone-13", "iphone-13-pro", "iphone-12", "iphone-12-pro",
  ]);
  assert.equal(getDeviceFrame("iphone-se-3")?.cutout, "home-button");
  assert.equal(getDeviceFrame("iphone-12-mini")?.width, 375);
  assert.equal(getDeviceFrame("iphone-air")?.height, 912);
  assert.equal(getDeviceFrame(undefined), undefined);
  assert.equal(getDeviceFrame("390x844"), undefined);
});

test("UI and HTML documents preserve explicit device IDs and accept legacy documents", () => {
  const ui = generateDemoPrototype({ kind: "mobile", prototypeId: "device-ui", intent: "Library", now: "2026-09-15T00:00:00Z" });
  assert.equal(ui.kind, "ui");
  const html: HtmlPrototypeDocument = {
    schemaVersion: 1, kind: "html", prototypeId: "device-html", name: "Library", preset: "mobile",
    defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html",
    files: [{ path: "index.html", content: "<!doctype html><html><body><h1>Library</h1></body></html>" }],
    createdAt: "2026-09-15T00:00:00Z", updatedAt: "2026-09-15T00:00:00Z",
  };
  for (const document of [ui, html]) {
    validatePrototypeArtifactDocument(document);
    assert.ok(!Object.hasOwn(document, "deviceFrame"));
    const framed = { ...document, deviceFrame: "iphone-13" };
    validatePrototypeArtifactDocument(framed);
    const reloaded = JSON.parse(JSON.stringify(framed));
    validatePrototypeArtifactDocument(reloaded);
    assert.ok(reloaded.kind === "ui" || reloaded.kind === "html");
    assert.equal(reloaded.deviceFrame, "iphone-13");
    for (const unknown of ["iphone-future", "", null, 13, { id: "iphone-13" }]) {
      assert.throws(() => validatePrototypeArtifactDocument({ ...document, deviceFrame: unknown }), /document.deviceFrame/u);
    }
    assert.throws(() => validatePrototypeArtifactDocument({ ...document, deviceFrame: "iphone-se-3" }), /document.defaultViewport.*must match/u);
    assert.throws(() => validatePrototypeArtifactDocument({ ...framed, defaultViewport: { width: 844, height: 390 } }), /document.defaultViewport.*must match/u);
  }
  const mismatchedPage = structuredClone(ui);
  mismatchedPage.deviceFrame = "iphone-13";
  mismatchedPage.pages[mismatchedPage.pageOrder[0]!]!.width = 440;
  assert.throws(() => validatePrototypeArtifactDocument(mismatchedPage), /document.pages.*must match/u);
});
