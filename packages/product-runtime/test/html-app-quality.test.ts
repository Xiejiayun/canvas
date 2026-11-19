import assert from "node:assert/strict";
import test from "node:test";
import { HTML_VISUAL_REVIEW_GUIDANCE, HtmlAppQualityReview, htmlAppSourceHash } from "../src/html-app-quality.js";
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
  const document = { ...htmlAppDocument(), purpose: "design" as const };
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
  const expect = { selector: "#confirmation", state: "visible" as const };
  const review = new HtmlAppQualityReview(inspector([{ severity: "warning", code: "small-text", message: "Check caption legibility" }], [{ type: "click", selector: "#book", expect, status: "passed" }]));
  for (const width of [1280, 390]) await review.inspect(document, document.entrypoint, width, [{ type: "click", selector: "#book", expect }]);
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
    return { ...result, probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: failing ? "failed" as const : "passed" as const })) };
  } });
  const document = htmlAppDocument();
  const probe = { type: "click" as const, selector: "#book", expect: { selector: "#confirmation", state: "visible" as const } };
  await review.inspect(document, "index.html", 1280, [probe]);
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  assert.throws(() => review.assertReviewed(document), /click #book failed/);
  failing = false;
  await review.inspect(document, "index.html", 1280, [probe]);
  review.assertReviewed(document);
});

test("rendered interactive controls require current primary-flow evidence", async () => {
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), interactiveControls: 1,
      probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: "passed" as const })) };
  } });
  const document = htmlAppDocument();
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  assert.throws(() => review.assertReviewed(document), /test its primary flow/);
  await review.inspect(document, "index.html", 390, [{ type: "click", selector: "#book" }]);
  assert.throws(() => review.assertReviewed(document), /expected outcome/);
  await review.inspect(document, "index.html", 390, [{ type: "fill", selector: "#customer", value: "Alex", expect: { selector: "#customer", state: "value", value: "Alex" } }]);
  assert.throws(() => review.assertReviewed(document), /expected outcome/, "Filling input alone cannot establish a working primary action.");
  await review.inspect(document, "index.html", 390, [{ type: "select", selector: "#assignee", value: "zhou", expect: { selector: "#assignee", state: "value", value: "zhou" } }]);
  assert.throws(() => review.assertReviewed(document), /expected outcome/, "Selecting an option alone cannot establish a saved business result.");
  await review.inspect(document, "index.html", 390, [{ type: "press", selector: "#email", key: "Enter", expect: { selector: "#confirmation", state: "visible" } }]);
  assert.throws(() => review.assertReviewed(document), /pointer click/, "Keyboard press/Enter alone cannot verify pointer submission.");
  await review.inspect(document, "index.html", 390, [{ type: "click", selector: "#book", expect: { selector: "#confirmation", state: "visible" } }]);
  review.assertReviewed(document);
});

test("failed outcome assertions survive screenshot-only rechecks and cannot be hidden by another successful action", async () => {
  let failing = true;
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), interactiveControls: 2, probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector,
      ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: failing && probe.selector === "#book" ? "failed" as const : "passed" as const, message: "Expected confirmation" })) };
  } });
  const document = htmlAppDocument(), probe = { type: "click" as const, selector: "#book", expect: { selector: "#confirmation", state: "visible" as const } };
  await review.inspect(document, "index.html", 390, [probe]);
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  await review.inspect(document, "index.html", 390, [{ type: "press", selector: "#navigation", key: "Enter", expect: { selector: "#details", state: "visible" } }]);
  assert.throws(() => review.assertReviewed(document), /click #book failed/);
  failing = false;
  await review.inspect(document, "index.html", 390, [probe]);
  review.assertReviewed(document);
});

test("an invalid expectation cannot verify a run but can be corrected without changing App source", async () => {
  const review = new HtmlAppQualityReview({ async inspect(input) {
    const probes: HtmlAppInspection["probes"] = (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector,
      ...(probe.expect === undefined ? {} : { expect: probe.expect }),
      ...(probe.expect?.state === "text" && probe.expect.value === "Already visible" ? { status: "failed" as const, failureCode: "invalid_expectation" as const } : { status: "passed" as const }) }));
    return { ...await inspector().inspect(input), interactiveControls: 2, probes,
      findings: probes.some(probe => probe.failureCode) ? [{ severity: "warning", code: "interaction_expectation_invalid", message: "The expectation was already satisfied." }] : [] };
  } });
  const document = htmlAppDocument();
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  await review.inspect(document, "index.html", 390, [
    { type: "click", selector: "#open", expect: { selector: "#form", state: "visible" } },
    { type: "click", selector: "#book", expect: { selector: "#confirmation", state: "text", value: "Already visible" } },
  ]);
  assert.throws(() => review.assertReviewed(document), /expected outcome/, "A partially successful run with an invalid test cannot establish the primary journey.");
  await review.inspect(document, "index.html", 390, [{ type: "click", selector: "#book", expect: { selector: "#confirmation", state: "text", value: "New booking" } }]);
  review.assertReviewed(document);
});

test("an invalid expectation cannot erase a real failure on the same selector in a mixed run", async () => {
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), interactiveControls: 1, probes: (input.probes ?? []).map((probe, index) => ({ type: probe.type, selector: probe.selector,
      ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: "failed" as const, ...(index === 0 ? {} : { failureCode: "invalid_expectation" as const }) })) };
  } });
  const document = htmlAppDocument();
  await review.inspect(document, "index.html", 390, [
    { type: "click", selector: "#book", expect: { selector: "#confirmation", state: "text", value: "New booking" } },
    { type: "click", selector: "#book", expect: { selector: "#confirmation", state: "text", value: "Already visible" } },
  ]);
  for (const width of [1280, 390]) await review.inspect(document, "index.html", width);
  assert.throws(() => review.assertReviewed(document), /click #book failed/);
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

test("a completely static App cannot complete Prototype but static supporting pages remain valid", async () => {
  const document = htmlAppDocument();
  document.files.push({ path: "help.html", content: "<!doctype html><html lang=\"en\"><head><title>Help</title></head><body><h1>Help</h1><p>How booking works.</p></body></html>" });
  const review = new HtmlAppQualityReview({ async inspect(input) {
    return { ...await inspector().inspect(input), probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector,
      ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: "passed" as const })) };
  } });
  for (const page of ["index.html", "help.html"]) for (const width of [1280, 390]) await review.inspect(document, page, width);
  assert.deepEqual(review.missing(document, ["help.html"]), [], "A static supporting page needs only its rendered review.");
  assert.throws(() => review.assertReviewed(document), /completely static App/);
  await review.inspect(document, "index.html", 390, [{ type: "click", selector: "#book", expect: { selector: "#confirmation", state: "visible" } }]);
  review.assertReviewed(document);
});

test("visual review guidance requires pointer click verification, blur-shift checks, 4.5:1 contrast, and mobile bar occlusion checks", () => {
  assert.match(HTML_VISUAL_REVIEW_GUIDANCE, /pointer click/iu);
  assert.match(HTML_VISUAL_REVIEW_GUIDANCE, /blur-induced layout shifts|blur-triggered/iu);
  assert.match(HTML_VISUAL_REVIEW_GUIDANCE, /4\.5:1/u);
  assert.match(HTML_VISUAL_REVIEW_GUIDANCE, /fixed\/sticky bar occlusion/iu);
});

test("low placeholder contrast errors and obscured mobile controls block quality review approval", async () => {
  const document = htmlAppDocument();
  const contrastReview = new HtmlAppQualityReview(inspector(
    [{ severity: "error", code: "low_input_contrast", message: "Input placeholder contrast is approximately 4.30:1; use at least 4.5:1." }],
    [{ type: "click", selector: "#book", expect: { selector: "#confirmation", state: "visible" }, status: "passed" }],
  ));
  for (const width of [1280, 390]) await contrastReview.inspect(document, "index.html", width, [{ type: "click", selector: "#book", expect: { selector: "#confirmation", state: "visible" } }]);
  assert.throws(() => contrastReview.assertReviewed(document), /4\.30:1/);

  const occlusionReview = new HtmlAppQualityReview(inspector(
    [],
    [{ type: "click", selector: "#end-time", expect: { selector: "#end-time", state: "visible" }, status: "failed", message: "Probe target is obscured." }],
  ));
  for (const width of [1280, 390]) await occlusionReview.inspect(document, "index.html", width, [{ type: "click", selector: "#end-time", expect: { selector: "#end-time", state: "visible" } }]);
  assert.throws(() => occlusionReview.assertReviewed(document), /Probe target is obscured/);
});
