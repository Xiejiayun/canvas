import assert from "node:assert/strict";
import test from "node:test";
import { emptyNativeGenerationDocument } from "../src/native-artifact-generation.js";
import { RenderedNativeGenerationReviewer } from "../src/native-generation-review.js";
import { NativeExportRenderError } from "../src/native-export-renderer.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";

const base = { prototypeId: "review", intent: "Poster", now: "2026-11-03T00:00:00.000Z" };
function poster() {
  return nativeGenerationFixture({ ...base, document: emptyNativeGenerationDocument({ ...base, kind: "poster" }), editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
}
test("repair feedback accepts only known findings for the pinned document and omits raw renderer errors", async () => {
  const document = poster();
  const result = await new RenderedNativeGenerationReviewer({ async render() {
    throw new NativeExportRenderError("poster_text_invalid", "PRIVATE raw exception", { findings: [
      { code: "text-overflow", pageId: "page-1", elementId: "headline", horizontal: true, vertical: false, requiredHeight: 123, message: "PRIVATE authored copy" },
      { code: "missing-glyph", pageId: "page-1", elementId: "headline", requiredHeight: Infinity, horizontal: "PRIVATE direction", vertical: 1 },
      { code: "unknown PRIVATE", pageId: "page-1", elementId: "headline" },
      { code: "text-overflow", pageId: "PRIVATE unknown-page", elementId: "headline" },
      { code: "text-overflow", pageId: "page-1", elementId: "PRIVATE unknown-element" },
      null,
    ] });
  } }).review(document);
  assert.equal(result.approved, false);
  assert.match(result.feedback, /"elementId":"headline"/);
  assert.match(result.feedback, /"fontSize":96/);
  assert.match(result.feedback, /"currentWidth":\d+/);
  assert.match(result.feedback, /"currentHeight":\d+/);
  assert.match(result.feedback, /"requiredHeight":123/);
  assert.match(result.feedback, /"horizontal":true/); assert.match(result.feedback, /"vertical":false/);
  assert.match(result.feedback, /widen the text box/i);
  assert.match(result.feedback, /missing-glyph/);
  assert.doesNotMatch(result.feedback, /PRIVATE|Infinity/);
});

test("unavailable, integrity, capacity and cancellation failures cannot become repairable text defects", async () => {
  for (const code of ["native_renderer_busy", "native_render_integrity", "artifact_export_unavailable"]) {
    await assert.rejects(new RenderedNativeGenerationReviewer({ async render() { throw new NativeExportRenderError(code, "PRIVATE"); } }).review(poster()), { code: "generation_native_render_unavailable" });
  }
  const controller = new AbortController();
  await assert.rejects(new RenderedNativeGenerationReviewer({ async render() { controller.abort(new Error("cancelled")); throw new NativeExportRenderError("poster_text_invalid", "ignored"); } }).review(poster(), controller.signal), /cancelled/);
});
