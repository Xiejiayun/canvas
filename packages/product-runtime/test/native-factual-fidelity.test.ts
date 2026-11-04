import assert from "node:assert/strict";
import test from "node:test";
import { applyNativeArtifactEditOperations } from "@societas/editable-artifact-contracts";
import { placementContentHash } from "@societas/persistence-postgres";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import { emptyNativeGenerationDocument, generateNativeArtifact } from "../src/native-artifact-generation.js";
import { nativeArtifactEditPrompt, parseNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";
import type { NativeGenerationReviewer } from "../src/native-generation-review.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

const base = { kind: "poster" as const, prototypeId: "factual-variant", intent: "Keep the event facts and change the palette", modelId: "selected-model", now: "2026-11-04T00:00:00.000Z" };
function poster() {
  const document = nativeGenerationFixture({ ...base, document: emptyNativeGenerationDocument({ ...base, prototypeId: "original" }), editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
  assert.equal(document.kind, "poster");
  return applyNativeArtifactEditOperations(document, [{ type: "updateText", elementId: "headline", text: "11月13日 19:30 · 免费入场 · 限额60人" }], { scope: "document", pageId: "", objectIds: [] }, base.now);
}

test("generation repairs never promote a rejected candidate into an original factual source", async () => {
  let edits = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    assert.equal(input.originalDocument, null);
    assert.match(nativeArtifactEditPrompt(input), /not evidence for its own factual claims/);
    return edits === 1 ? nativeGenerationFixture(input) : { document: input.document, providerId: "fixture", summary: "Controlled repair" };
  } };
  await generateNativeArtifact(provider, { ...base, reviewer: { async review(_document, _signal, quality) {
    reviews++; assert.equal(quality!.originalDocument, undefined);
    return { approved: reviews > 1, renderApproved: true, qualityApproved: reviews > 1, feedback: "Remove the unsupported entry rule." };
  } } });
  assert.equal(edits, 2); assert.equal(reviews, 2);
});

test("variant repair and restart preserve independent original facts; changed sources invalidate approvals and rejections", async () => {
  const original = poster(), variantBase = { document: original, revisionId: "source-r1", contentHash: placementContentHash(original) };
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0, reviews = 0, accepts = false;
  const capture = async (value: PrototypeGenerationCheckpoint) => { checkpoint = structuredClone(value); };
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++; assert.deepEqual(input.originalDocument, original);
    assert.notEqual(input.document.prototypeId, original.prototypeId);
    if (edits > 1) assert.match(input.intent, /unsupported entry rule/);
    input.originalDocument!.name = "Provider mutation must not change the saved reference";
    return { document: { ...input.document, name: `Candidate ${edits}` }, providerId: "fixture", summary: "Controlled alternative" };
  } };
  let expectedOriginal = original;
  const reviewer: NativeGenerationReviewer = { async review(document, _signal, quality) {
    reviews++; assert.deepEqual(document, checkpoint!.nativeDocument);
    assert.deepEqual(quality!.originalDocument, expectedOriginal);
    assert.notEqual(quality!.originalDocument!.name, document.name);
    return { approved: accepts, renderApproved: true, qualityApproved: accepts, feedback: "Remove unsupported entry rule on page-1." };
  } };
  await assert.rejects(generateNativeArtifact(provider, { ...base, variantBase, reviewer, onCheckpoint: capture }), { code: "generation_native_quality_failed" });
  const failed = structuredClone(checkpoint!);
  assert.deepEqual(failed.nativeInput!.variantBase!.document, original);
  assert.equal(edits, 3); assert.equal(reviews, 3);
  accepts = true;
  await generateNativeArtifact(provider, { ...failed.nativeInput!, resumeCheckpoint: failed, reviewer, onCheckpoint: capture });
  assert.equal(edits, 4); assert.equal(reviews, 4);
  const approved = structuredClone(checkpoint!);
  await generateNativeArtifact(provider, { ...approved.nativeInput!, resumeCheckpoint: approved, reviewer });
  assert.equal(reviews, 4, "exact source and policy approval remains reusable");
  const legacy = structuredClone(approved); legacy.nativeQualityCheck!.policy = "native-generation-quality/1";
  await generateNativeArtifact(provider, { ...legacy.nativeInput!, resumeCheckpoint: legacy, reviewer });
  assert.equal(reviews, 5); assert.equal(edits, 4, "old policy reviews the saved candidate without regeneration");
  expectedOriginal = applyNativeArtifactEditOperations(original, [{ type: "updateText", elementId: "headline", text: "11月13日 20:00 · 免费入场 · 限额60人" }], { scope: "document", pageId: "", objectIds: [] }, base.now);
  const changedSource = { document: expectedOriginal, revisionId: "source-r2", contentHash: placementContentHash(expectedOriginal) };
  for (const saved of [approved, failed]) {
    await generateNativeArtifact(provider, { ...base, variantBase: changedSource, resumeCheckpoint: saved, reviewer, onCheckpoint: capture });
  }
  assert.equal(reviews, 7); assert.equal(edits, 4, "changed factual source discards stale rejection instead of applying its repair");
  assert.notEqual(checkpoint!.nativeQualityCheck!.briefHash, approved.nativeQualityCheck!.briefHash);
});

test("a selected fact correction uses domain operations and preserves all other content", () => {
  const document = poster();
  const request = { document, intent: "Change 19:30 to 20:00; retain all other text and artwork", now: base.now,
    editScope: { scope: "selection" as const, pageId: "page-1", objectIds: ["headline"] } };
  const response = { summary: "Corrected time", operationsJson: JSON.stringify([{ type: "updateText", elementId: "headline", text: "11月13日 20:00 · 免费入场 · 限额60人" }]) };
  const changed = parseNativeArtifactEditResult(response, request, "fixture").document;
  assert.ok(changed.kind === "poster" && document.kind === "poster");
  assert.deepEqual(changed.content.scene.elements.artwork, document.content.scene.elements.artwork);
  assert.deepEqual(changed.content.scene.pageOrder, document.content.scene.pageOrder);
  assert.deepEqual(changed.content.resources, document.content.resources);
  assert.equal(changed.content.scene.elements.headline!.type, "text");
  assert.throws(() => parseNativeArtifactEditResult({ ...response, operationsJson: JSON.stringify([{ type: "setBackground", pageId: "page-1", background: "#ffffff" }]) }, request, "fixture"));
});
