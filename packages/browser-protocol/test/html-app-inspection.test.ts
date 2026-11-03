import assert from "node:assert/strict";
import test from "node:test";

import { parseHtmlAppInspection, parseHtmlAppInspectionRequest } from "../src/index.js";

const html = Buffer.from("<!doctype html><html></html>");
const request = { schemaVersion: 1, inspectionId: "inspect", htmlBase64: html.toString("base64"), htmlBytes: html.length, htmlContentHash: `sha256:${"a".repeat(64)}`,
  viewport: { width: 390, height: 844 }, probes: [{ type: "click", selector: "#book" }], maxOutputBytes: 5_000_000 };

test("HTML inspection protocol limits source, viewports and controlled probes", () => {
  assert.deepEqual(parseHtmlAppInspectionRequest(request), request);
  for (const probes of [[{ type: "evaluate", selector: "body", code: "fetch('https://example.com')" }], [{ type: "click", selector: "body", url: "https://example.com" }],
    [{ type: "press", selector: "body", key: "Control+L" }], Array.from({ length: 9 }, () => ({ type: "click", selector: "body" }))]) {
    assert.throws(() => parseHtmlAppInspectionRequest({ ...request, probes }));
  }
  assert.throws(() => parseHtmlAppInspectionRequest({ ...request, viewport: { width: 5000, height: 5000 } }));
  assert.throws(() => parseHtmlAppInspectionRequest({ ...request, htmlBytes: html.length + 1 }));
});

test("HTML inspection accepts bounded outcome assertions and rejects executable or ambiguous expectation shapes", () => {
  for (const expect of [{ selector: "#form", state: "visible" }, { selector: "#form", state: "hidden" }, { selector: "#total", state: "text", value: "25" }, { selector: "#amount", state: "value", value: "25" }]) {
    const value = { ...request, probes: [{ type: "click", selector: "#book", expect }] };
    assert.deepEqual(parseHtmlAppInspectionRequest(value), value);
  }
  for (const expect of [{ selector: "#form", state: "visible", value: "unused" }, { selector: "#total", state: "text" }, { selector: "#total", state: "text", value: "A".repeat(1001) },
    { selector: "#form", state: "evaluate", value: "fetch('https://example.com')" }, { selector: "#form", state: "visible", script: "true" }, { selector: "", state: "visible" }]) {
    assert.throws(() => parseHtmlAppInspectionRequest({ ...request, probes: [{ type: "click", selector: "#book", expect }] }));
  }
});

test("native-select probes accept exact bounded option values without executable fields", () => {
  for (const value of ["zhou", "", "a'\";not-code"]) {
    const probes = [{ type: "select", selector: "#assignee", value, expect: { selector: "#assignee", state: "value", value } }];
    assert.deepEqual(parseHtmlAppInspectionRequest({ ...request, probes }).probes, probes);
  }
  for (const probe of [{ type: "select", selector: "#assignee" }, { type: "select", selector: "#assignee", value: ["zhou"] },
    { type: "select", selector: "#assignee", value: "x".repeat(1001) }, { type: "select", selector: "#assignee", value: "zhou", script: "true" }]) {
    assert.throws(() => parseHtmlAppInspectionRequest({ ...request, probes: [probe] }));
  }
});

test("HTML inspection binds every ordered interaction screenshot and permits proportional image scaling", () => {
  const png = Buffer.alloc(24), digest = `sha256:${"a".repeat(64)}`;
  const screenshot = { mediaType: "image/png", bytes: png.length, base64: png.toString("base64"), sha256: digest, width: 312, height: 675 };
  const inspection = { schemaVersion: 1, inspectionId: "states", htmlContentHash: digest, viewport: { width: 390, height: 844 }, interactiveControls: 2, findings: [],
    screenshots: ["initial", "after-probe-1", "after-probes"].map(label => ({ ...screenshot, label })),
    probes: [{ type: "click", selector: "#start", status: "passed", expect: { selector: "#form", state: "visible" } }, { type: "click", selector: "#finish", status: "passed" }], rendererVersion: "fixture" };
  assert.equal(parseHtmlAppInspection(inspection).screenshots.length, 3);
  assert.equal(parseHtmlAppInspection({ ...inspection, probes: [{ ...inspection.probes[0], type: "select" }, inspection.probes[1]] }).probes[0]!.type, "select");
  assert.deepEqual(parseHtmlAppInspection(inspection).probes[0]!.expect, { selector: "#form", state: "visible" });
  const invalidExpectation = { ...inspection, probes: [{ ...inspection.probes[0], status: "failed", failureCode: "invalid_expectation" }, inspection.probes[1]] };
  assert.equal(parseHtmlAppInspection(invalidExpectation).probes[0]!.failureCode, "invalid_expectation");
  assert.throws(() => parseHtmlAppInspection({ ...inspection, probes: [{ ...inspection.probes[0], failureCode: "invalid_expectation" }, inspection.probes[1]] }), /failureCode/);
  assert.throws(() => parseHtmlAppInspection({ ...inspection, screenshots: [inspection.screenshots[0], inspection.screenshots[2]] }), /every probe/u);
  assert.throws(() => parseHtmlAppInspection({ ...inspection, screenshots: inspection.screenshots.map((image, index) => ({ ...image, label: index === 1 ? "after-probe-7" : image.label })) }), /ordered/u);
  assert.throws(() => parseHtmlAppInspection({ ...inspection, screenshots: inspection.screenshots.map(image => ({ ...image, height: 300 })) }), /proportional/u);
});
