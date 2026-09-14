import assert from "node:assert/strict";
import test from "node:test";
import { HtmlAppQualityReview, htmlAppSourceHash } from "../src/html-app-quality.js";
import type { HtmlAppInspector, HtmlAppInspection } from "../src/html-app-inspector.js";
import { htmlAppDocument } from "./fixtures/html-app.js";

function inspector(findings: HtmlAppInspection["findings"] = [], probes: HtmlAppInspection["probes"] = []): HtmlAppInspector {
  return { async inspect(input) {
    assert.match(input.html, /<!doctype html>/);
    return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport,
      screenshots: [{ label: "initial", mediaType: "image/png", base64: "cG5n", bytes: 3, sha256: `sha256:${"1".repeat(64)}`, ...input.viewport }],
      interactiveControls: 0, findings, probes, rendererVersion: "test" };
  } };
}

test("HTML review requires both viewports for every page and invalidates shared source changes", async () => {
  const document = htmlAppDocument();
  document.files.push({ path: "settings.html", content: document.files[0]!.content });
  const review = new HtmlAppQualityReview(inspector());
  assert.equal(review.missing(document).length, 4);
  for (const entry of ["index.html", "settings.html"]) for (const width of [1280, 390]) await review.inspect(document, entry, width);
  review.assertReviewed(document);
  document.files[1]!.content += "\nbody { background: pink }";
  assert.equal(review.missing(document).length, 4);
  assert.throws(() => review.assertReviewed(document), /rendered review/);
});

test("HTML review cannot be passed by errors, failed interactions or mismatched screenshot provenance", async () => {
  const document = htmlAppDocument();
  const review = new HtmlAppQualityReview(inspector([{ severity: "error", code: "overflow", message: "Content overflows" }], [{ type: "click", selector: "#book", status: "failed", message: "not found" }]));
  for (const width of [1280, 390]) await review.inspect(document, document.entrypoint, width);
  assert.throws(() => review.assertReviewed(document), /Content overflows.*click #book failed/);
  const invalid = new HtmlAppQualityReview({ async inspect(input) { return { ...await inspector().inspect(input), htmlContentHash: "wrong" }; } });
  await assert.rejects(invalid.inspect(document, document.entrypoint, 390), /could not be visually inspected/);
});

test("warnings remain reviewable and successful interaction evidence is retained", async () => {
  const document = htmlAppDocument();
  const review = new HtmlAppQualityReview(inspector([{ severity: "warning", code: "small-text", message: "Check caption legibility" }], [{ type: "click", selector: "#book", status: "passed" }]));
  for (const width of [1280, 390]) await review.inspect(document, document.entrypoint, width, [{ type: "click", selector: "#book" }]);
  review.assertReviewed(document);
});

test("review fingerprints ignore file order and timestamps but cover visible metadata and source", () => {
  const document = htmlAppDocument();
  const reordered = { ...document, files: [...document.files].reverse(), updatedAt: "2026-09-15T00:00:00.000Z" };
  assert.equal(htmlAppSourceHash(document), htmlAppSourceHash(reordered));
  assert.notEqual(htmlAppSourceHash(document), htmlAppSourceHash({ ...document, name: "Changed title" }));
});

test("inspection rejects undeclared pages and unsupported viewport sizes before renderer access", async () => {
  const review = new HtmlAppQualityReview({ inspect: async () => { throw new Error("must not run"); } });
  await assert.rejects(review.inspect(htmlAppDocument(), "absent.html", 390), /existing HTML/);
  await assert.rejects(review.inspect(htmlAppDocument(), "index.html", 10000), /width must/);
});

test("a screenshot-only recheck cannot erase a failing probe on unchanged source", async () => {
  let failing = true;
  const review = new HtmlAppQualityReview({ async inspect(input) {
    const result = await inspector().inspect(input);
    return { ...result, probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, status: failing ? "failed" as const : "passed" as const })) };
  } });
  const document = htmlAppDocument();
  await review.inspect(document, "index.html", 1280, [{ type: "click", selector: "#book" }]);
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  assert.throws(() => review.assertReviewed(document), /click #book failed/);
  failing = false;
  await review.inspect(document, "index.html", 1280, [{ type: "click", selector: "#book" }]);
  review.assertReviewed(document);
});

test("rendered interactive controls require current primary-flow evidence", async () => {
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), interactiveControls: 1,
      probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, status: "passed" as const })) };
  } });
  const document = htmlAppDocument();
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  assert.throws(() => review.assertReviewed(document), /test its primary flow/);
  await review.inspect(document, "index.html", 390, [{ type: "click", selector: "#book" }]);
  review.assertReviewed(document);
});

test("design pages accept static controls but still require every viewport and error-free render; switching to prototype requires probes", async () => {
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), interactiveControls: 3 };
  } });
  const document = { ...htmlAppDocument(), purpose: "design" as const };
  await review.inspect(document, "index.html", 1280);
  assert.throws(() => review.assertReviewed(document), /390px needs/);
  await review.inspect(document, "index.html", 390);
  review.assertReviewed(document);
  const prototype = { ...document, purpose: "prototype" as const };
  for (const width of [1280, 390]) await review.inspect(prototype, "index.html", width);
  assert.throws(() => review.assertReviewed(prototype), /test its primary flow/);
  const invalid = new HtmlAppQualityReview(inspector([{ severity: "error", code: "overflow", message: "Design content overflows" }]));
  for (const width of [1280, 390]) await invalid.inspect(document, "index.html", width);
  assert.throws(() => invalid.assertReviewed(document), /Design content overflows/);
});
