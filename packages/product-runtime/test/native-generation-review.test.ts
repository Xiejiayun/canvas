import assert from "node:assert/strict";
import test from "node:test";
import { applyNativeArtifactEditOperations } from "@societas/editable-artifact-contracts";
import { emptyNativeGenerationDocument } from "../src/native-artifact-generation.js";
import { RenderedNativeGenerationReviewer } from "../src/native-generation-review.js";
import { NativeExportRenderError } from "../src/native-export-renderer.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";

const base = { prototypeId: "review", intent: "Poster", now: "2026-11-03T00:00:00.000Z" };
function poster() {
  return nativeGenerationFixture({ ...base, document: emptyNativeGenerationDocument({ ...base, kind: "poster" }), editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
}
function scene() {
  return nativeGenerationFixture({ ...base, document: emptyNativeGenerationDocument({ ...base, kind: "scene" }), editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
}
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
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

test("metadata and page edits on empty initialPosterScene(4) or empty Scene pass review when originalDocument was also empty, while wiping populated content or blank from-scratch generation still fails", async () => {
  const blankRenderer = new RenderedNativeGenerationReviewer({
    async render() {
      return {
        bytes: pngHeader(100, 100),
        result: { filename: "fixture.png", mediaType: "image/png", sizeBytes: 24, contentHash: "fixture", rendererVersion: "unit", widthPx: 100, heightPx: 100 },
        contentInspection: { visiblePixels: 0, totalPixels: 10_000 },
      };
    },
  });

  // (a) Metadata / page rename edit on an empty initialPosterScene(4) page passes review (both with and without model review callback)
  const emptyPosterOriginal = emptyNativeGenerationDocument({ ...base, kind: "poster" });
  const renamedEmptyPoster = applyNativeArtifactEditOperations(
    emptyPosterOriginal,
    [{ type: "renamePage", pageId: "page-1", name: "Native AI Poster 2" }],
    { scope: "page", pageId: "page-1", objectIds: [] },
    base.now,
  );
  const emptyPosterEditResult = await blankRenderer.review(renamedEmptyPoster, undefined, {
    intent: "Rename this Poster page",
    originalDocument: emptyPosterOriginal,
  });
  assert.equal(emptyPosterEditResult.approved, true);
  assert.equal(emptyPosterEditResult.renderApproved, true);
  assert.equal(emptyPosterEditResult.qualityApproved, undefined);

  let modelReviewCalls = 0;
  const emptyPosterWithModelReview = await blankRenderer.review(renamedEmptyPoster, undefined, {
    intent: "Rename this Poster page",
    originalDocument: emptyPosterOriginal,
    async review() {
      modelReviewCalls++;
      return { approved: true, feedback: "Page renamed cleanly." };
    },
  });
  assert.equal(emptyPosterWithModelReview.approved, true);
  assert.equal(emptyPosterWithModelReview.renderApproved, true);
  assert.equal(emptyPosterWithModelReview.qualityApproved, true);
  assert.equal(modelReviewCalls, 1);

  // Multi-page poster where page-1 is populated and page-2 was already empty in originalDocument
  const populatedPoster = poster();
  const multiPageOriginal = applyNativeArtifactEditOperations(
    populatedPoster,
    [{ type: "addPage", pageId: "page-2", name: "Unpopulated back cover", background: "#ffffff" }],
    { scope: "document", pageId: "", objectIds: [] },
    base.now,
  );
  const multiPageEdited = applyNativeArtifactEditOperations(
    multiPageOriginal,
    [{ type: "renamePage", pageId: "page-1", name: "Updated Front Cover" }],
    { scope: "page", pageId: "page-1", objectIds: [] },
    base.now,
  );
  const mixedPageRenderer = new RenderedNativeGenerationReviewer({
    async render({ job }) {
      const visiblePixels = job.kind === "poster" && job.format === "png" && job.options.pageId === "page-1" ? 200 : 0;
      return {
        bytes: pngHeader(100, 100),
        result: { filename: "fixture.png", mediaType: "image/png", sizeBytes: 24, contentHash: "fixture", rendererVersion: "unit", widthPx: 100, heightPx: 100 },
        contentInspection: { visiblePixels, totalPixels: 10_000 },
      };
    },
  });
  const multiPageEditResult = await mixedPageRenderer.review(multiPageEdited, undefined, {
    intent: "Rename front cover",
    originalDocument: multiPageOriginal,
  });
  assert.equal(multiPageEditResult.approved, true);

  // Metadata / view edit on an empty Scene also passes when originalDocument had 0 nodes
  const emptySceneOriginal = emptyNativeGenerationDocument({ ...base, kind: "scene" });
  const editedEmptyScene = applyNativeArtifactEditOperations(
    emptySceneOriginal,
    [{ type: "saveView", id: "default", view: { name: "Overview", projection: "perspective", position: [8, 8, 8], target: [0, 0, 0], fovDegrees: 45 } }],
    { scope: "document", pageId: "", objectIds: [] },
    base.now,
  );
  const emptySceneEditResult = await blankRenderer.review(editedEmptyScene, undefined, {
    intent: "Adjust default view",
    originalDocument: emptySceneOriginal,
  });
  assert.equal(emptySceneEditResult.approved, true);

  // (b) From-scratch generation (originalDocument === undefined) producing < 16 visible pixels still fails
  const fromScratchBlankPoster = await blankRenderer.review(renamedEmptyPoster);
  assert.equal(fromScratchBlankPoster.approved, false);
  assert.match(fromScratchBlankPoster.feedback, /fewer than 16 visible authored pixels/);

  const fromScratchBlankScene = await blankRenderer.review(editedEmptyScene);
  assert.equal(fromScratchBlankScene.approved, false);
  assert.match(fromScratchBlankScene.feedback, /fewer than 16 visible model pixels/);

  // Wiping a populated poster page blank (or rendering < 16 visible pixels when candidate has elements) still fails
  assert.equal(populatedPoster.kind, "poster");
  const wipedPoster = applyNativeArtifactEditOperations(
    populatedPoster,
    [{ type: "deleteElements", elementIds: Object.keys(populatedPoster.content.scene.elements) }],
    { scope: "document", pageId: "", objectIds: [] },
    base.now,
  );
  const wipedPosterResult = await blankRenderer.review(wipedPoster, undefined, {
    intent: "Accidental wipe",
    originalDocument: populatedPoster,
  });
  assert.equal(wipedPosterResult.approved, false);
  assert.match(wipedPosterResult.feedback, /fewer than 16 visible authored pixels/);

  // Adding invisible/off-page elements to an originally empty poster page still fails visiblePixels < 16
  const offPageAddedPoster = applyNativeArtifactEditOperations(
    emptyPosterOriginal,
    [{
      type: "addElement",
      pageId: "page-1",
      elementId: "offscreen",
      element: { type: "shape", name: "Offscreen", transform: [1, 0, 0, 1, 9999, 9999], width: 100, height: 100, opacity: 1, locked: false, hidden: false, blendMode: "normal", kind: "rect", fill: "#ffffff", stroke: "#ffffff", strokeWidth: 0, cornerRadius: 0 },
    }],
    { scope: "page", pageId: "page-1", objectIds: [] },
    base.now,
  );
  const offPageAddedResult = await blankRenderer.review(offPageAddedPoster, undefined, {
    intent: "Add accent shape",
    originalDocument: emptyPosterOriginal,
  });
  assert.equal(offPageAddedResult.approved, false);
  assert.match(offPageAddedResult.feedback, /fewer than 16 visible authored pixels/);

  // Wiping a populated Scene blank still fails visiblePixels < 16
  const populatedScene = scene();
  assert.equal(populatedScene.kind, "scene");
  const wipedScene = applyNativeArtifactEditOperations(
    populatedScene,
    [{ type: "delete", ids: Object.keys(populatedScene.content.scene.nodes) }],
    { scope: "document", pageId: "", objectIds: [] },
    base.now,
  );
  const wipedSceneResult = await blankRenderer.review(wipedScene, undefined, {
    intent: "Accidental scene wipe",
    originalDocument: populatedScene,
  });
  assert.equal(wipedSceneResult.approved, false);
  assert.match(wipedSceneResult.feedback, /fewer than 16 visible model pixels/);

  // Text-overflow / missing-glyph checks still run and fail on any text layers even during edits
  const overflowDuringEdit = await new RenderedNativeGenerationReviewer({
    async render() {
      throw new NativeExportRenderError("poster_text_invalid", "PRIVATE", {
        findings: [{ code: "text-overflow", pageId: "page-1", elementId: "headline", horizontal: false, vertical: true, requiredHeight: 320 }],
      });
    },
  }).review(populatedPoster, undefined, {
    intent: "Tweak headline",
    originalDocument: emptyPosterOriginal,
  });
  assert.equal(overflowDuringEdit.approved, false);
  assert.match(overflowDuringEdit.feedback, /"elementId":"headline"/);
  assert.match(overflowDuringEdit.feedback, /"requiredHeight":320/);
});
