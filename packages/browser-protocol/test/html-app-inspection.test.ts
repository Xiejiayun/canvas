import assert from "node:assert/strict";
import test from "node:test";
import { Script } from "node:vm";

import { inspectHtmlApp, INSPECTION_DOM_SCRIPT, INSPECTION_READY_SCRIPT } from "../src/html-app-inspection.js";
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

function pngFixture(width: number, height: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function inspectFixture(original: Buffer, resize: (expression: string) => Promise<unknown>) {
  const input = parseHtmlAppInspectionRequest({ ...request, viewport: { width: 1024, height: 1026 }, probes: [], maxOutputBytes: 100_000 });
  return inspectHtmlApp(input, "fixture", {
    async evaluate<T>(expression: string): Promise<T> {
      if (expression === INSPECTION_READY_SCRIPT) return true as T;
      if (expression === INSPECTION_DOM_SCRIPT) return { findings: [], interactiveControls: 0 } as T;
      return await resize(expression) as T;
    },
    screenshot: async () => original,
    probe: async () => assert.fail("No probes expected"),
    runtimeErrors: () => [],
  });
}

test("inspection sends and decodes a large frame once and counts base64 padding at the byte limit", async () => {
  const original = pngFixture(1024, 1026, 100_003);
  const sizes: number[][] = [];
  let transfers = 0, decodes = 0, closes = 0;
  const bitmap = { close() { closes++; } };
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (image: unknown) => assert.equal(image, bitmap) }),
    toDataURL() {
      sizes.push([this.width, this.height]);
      return `data:image/png;base64,${pngFixture(this.width, this.height, 100_003 - sizes.length).toString("base64")}`;
    },
  };
  const result = await inspectFixture(original, async expression => {
    transfers++;
    return new Script(expression).runInNewContext({
      atob, Blob, document: { createElement: () => canvas },
      async createImageBitmap(source: Blob) {
        decodes++;
        assert.deepEqual(Buffer.from(await source.arrayBuffer()), original);
        return bitmap;
      },
    });
  });
  assert.deepEqual(sizes, [[768, 770], [576, 577], [432, 433]]);
  assert.equal(parseHtmlAppInspection(result).screenshots[0]!.bytes, 100_000);
  assert.deepEqual({ transfers, decodes, closes }, { transfers: 1, decodes: 1, closes: 1 });
});

test("inspection skips small frames and rejects resized bytes outside the allowed dimensions or budget", async () => {
  const original = pngFixture(1024, 1026, 100_000);
  const result = await inspectFixture(original, async () => assert.fail("No resize expected"));
  assert.equal(result.screenshots[0]!.base64, original.toString("base64"));
  for (const invalid of [pngFixture(768, 771, 100_000), pngFixture(768, 770, 100_001), Buffer.alloc(100)]) {
    await assert.rejects(inspectFixture(pngFixture(1024, 1026, 100_003), async () => invalid.toString("base64")), /invalid resized screenshot/);
  }
});
