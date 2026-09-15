import assert from "node:assert/strict";
import test from "node:test";
import { generateDemoPrototype, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { HTML_ARTIFACT_EDIT_SCHEMA, PERSISTED_ARTIFACT_EDIT_SCHEMA, validateScopedArtifactEdit } from "../src/scoped-artifact-edit.js";

const now = "2026-09-15T00:00:00Z";

function html(): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "framed", name: "Library", preset: "mobile", deviceFrame: "iphone-13", defaultViewport: { width: 390, height: 844 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body><h1>Library</h1></body></html>" }], createdAt: now, updatedAt: now };
}

test("AI edits retain omitted frame identity for UI and HTML content changes at the selected viewport", () => {
  const ui = generateDemoPrototype({ kind: "mobile", prototypeId: "framed-ui", intent: "Library", now });
  assert.equal(ui.kind, "ui");
  ui.deviceFrame = "iphone-13";
  for (const document of [ui, html()]) {
    const candidate = { ...structuredClone(document), name: "Updated library" };
    delete candidate.deviceFrame;
    const next = validateScopedArtifactEdit({ document, scope: "prototype", semanticObjectIds: [] }, candidate, now);
    assert.equal(next.kind === "ui" || next.kind === "html" ? next.deviceFrame : undefined, "iphone-13");
    assert.equal(next.name, "Updated library");
    assert.equal(candidate.deviceFrame, undefined);
  }
});

test("AI edits with a new viewport do not restore an omitted frame and accept explicit replacement", () => {
  const document = html();
  const candidate = { ...document, name: "Wider library", defaultViewport: { width: 800, height: 900 } };
  delete candidate.deviceFrame;
  const next = validateScopedArtifactEdit({ document, scope: "prototype", semanticObjectIds: [] }, candidate, now);
  assert.equal(next.kind, "html");
  assert.equal(next.deviceFrame, undefined);
  const copiedFrame = validateScopedArtifactEdit({ document, scope: "prototype", semanticObjectIds: [] }, { ...candidate, deviceFrame: document.deviceFrame }, now);
  assert.equal(copiedFrame.kind, "html");
  assert.equal(copiedFrame.deviceFrame, undefined);
  const replacement = validateScopedArtifactEdit({ document, scope: "prototype", semanticObjectIds: [] }, { ...candidate, deviceFrame: "iphone-air", defaultViewport: { width: 420, height: 912 } }, now);
  assert.equal(replacement.kind, "html");
  assert.equal(replacement.deviceFrame, "iphone-air");
  assert.throws(() => validateScopedArtifactEdit({ document, scope: "prototype", semanticObjectIds: [] }, { ...candidate, deviceFrame: "iphone-air" }, now), /document.defaultViewport.*must match/u);
});

test("both AI edit output schemas allow known model IDs", () => {
  for (const schema of [HTML_ARTIFACT_EDIT_SCHEMA, PERSISTED_ARTIFACT_EDIT_SCHEMA]) {
    assert.ok((schema.properties.deviceFrame as { enum: string[] }).enum.includes("iphone-16-pro"));
    assert.ok(!(schema.required as readonly string[]).includes("deviceFrame"));
  }
});
