import assert from "node:assert/strict";
import test from "node:test";
import { nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { emptyNativeGenerationDocument, generateNativeArtifact, generateRequestedArtifact, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";
import type { NativeGenerationReviewer } from "../src/native-generation-review.js";

const base = { prototypeId: "generated-native", intent: "用户要求", now: "2026-11-02T00:00:00.000Z" };
test("routes Chinese and English native deliverables without stealing Apps or diagrams", () => {
  for (const prompt of ["创建一张3D的户型图，200平", "设计三维场景", "Create a 3D floor plan", "Create a scene with furniture"]) assert.equal(nativeKindForIntent(prompt), "scene");
  for (const prompt of ["设计艺术展海报", "Create an event poster", "3D风格的海报", "Create a flyer"]) assert.equal(nativeKindForIntent(prompt), "poster");
  for (const prompt of ["设计海报编辑网站", "Create a 3D model viewer app", "画系统架构图", "创建手机应用界面"]) assert.equal(nativeKindForIntent(prompt), undefined);
});
for (const kind of ["scene", "poster"] as const) test(`${kind} creates real editable content with valid native operations`, async () => {
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("must not use diagrams"); }, async editNative(input) { return nativeGenerationFixture(input); } };
  const result = await generateRequestedArtifact(provider, { ...base, kind });
  assert.equal(result.document.kind, kind);
  assert.equal(result.document.prototypeId, base.prototypeId);
  assert.ok(result.progress?.steps.filter(step => step.id !== "native-render" && step.id !== "native-quality").every(step => step.status === "complete"));
  assert.equal(result.progress?.steps.find(step => step.id === "native-render")?.status, "skipped");
  assert.equal(result.progress?.steps.find(step => step.id === "native-quality")?.status, "skipped");
  assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_native_render_unavailable"));
  assert.deepEqual(validateNativeGeneration(result.document, { kind, prototypeId: base.prototypeId }), result.document);
});
test("empty, invisible and wrong-kind output cannot report success", async () => {
  for (const kind of ["scene", "poster"] as const) {
    const seed = emptyNativeGenerationDocument({ ...base, kind });
    assert.throws(() => validateNativeGeneration(seed, { kind, prototypeId: base.prototypeId }), /needs/);
    assert.throws(() => validateNativeGeneration(generateDemoPrototype({ ...base, kind: "diagram" }), { kind, prototypeId: base.prototypeId }), /native kind/);
    let attempts = 0;
    await assert.rejects(generateNativeArtifact({ id: "fixture", async generate() { throw new Error("unused"); }, async editNative() { attempts++; return { document: seed, providerId: "fixture", summary: "done" }; } }, { ...base, kind }), /needs/);
    assert.equal(attempts, 2);
    const good = nativeGenerationFixture({ document: seed, intent: base.intent, now: base.now, editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
    if (good.kind === "scene") Object.values(good.content.scene.nodes).forEach(node => { node.visible = false; });
    else Object.values(good.content.scene.elements).forEach(element => { element.hidden = true; });
    assert.throws(() => validateNativeGeneration(good, { kind, prototypeId: base.prototypeId }), /needs/);
  }
});
test("cancelled native generation never returns a completed artifact", async () => {
  const controller = new AbortController();
  await assert.rejects(generateNativeArtifact({ id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) { controller.abort(new Error("cancelled")); return nativeGenerationFixture(input); } }, { ...base, kind: "scene", signal: controller.signal }), /cancelled/);
});

test("render rejection repairs the saved candidate once and never certifies semantic quality", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, calls = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
    calls++;
    if (calls === 1) return nativeGenerationFixture(input);
    assert.deepEqual(input.document, checkpoint!.nativeDocument, "repair must start from the saved candidate");
    assert.match(input.intent, /Camera is outside/);
    return { document: { ...input.document, name: "Repaired view" }, providerId: "fixture", summary: "repaired" };
  } };
  const result = await generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review(document) {
    reviews++; assert.deepEqual(document, checkpoint!.nativeDocument, "candidate must be durable before rendering");
    return { approved: reviews > 1, feedback: "Camera is outside the scene." };
  } } });
  assert.equal(calls, 2); assert.equal(reviews, 2); assert.equal(result.document.name, "Repaired view");
  assert.ok(result.progress.steps.filter(step => step.id !== "native-quality").every(step => step.status === "complete"));
  assert.equal(result.progress.steps.find(step => step.id === "native-quality")?.status, "skipped");
  assert.ok(result.progress.warnings?.some(warning => warning.code === "generation_native_quality_unverified"));
  assert.ok(checkpoint!.nativeRenderCheck);
});

test("renderer outage preserves exact candidate and resume checks it without re-inference", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, calls = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) { calls++; return nativeGenerationFixture(input); } };
  const capture = async (value: PrototypeGenerationCheckpoint) => { checkpoint = value; };
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "poster", onCheckpoint: capture, reviewer: { async review() { throw new Error("unavailable"); } } }),
    (error: unknown) => error instanceof GenerationFailure && error.code === "generation_native_render_unavailable");
  const original = structuredClone(checkpoint!.nativeDocument);
  assert.equal(calls, 1); assert.equal(checkpoint!.nativeRenderCheck, undefined);
  const reviewer = { async review() { reviews++; return { approved: true, feedback: "rendered" }; } };
  const resumed = await generateNativeArtifact(provider, { ...base, kind: "poster", resumeCheckpoint: checkpoint!, onCheckpoint: capture, reviewer });
  assert.deepEqual(resumed.document, original); assert.equal(calls, 1); assert.equal(reviews, 1);
  await generateNativeArtifact(provider, { ...base, kind: "poster", resumeCheckpoint: checkpoint!, reviewer });
  assert.equal(reviews, 1, "matching policy and source evidence can be reused after commit failure");
  const changed = structuredClone(checkpoint!); changed.nativeDocument!.name = "Changed after check";
  await generateNativeArtifact(provider, { ...base, kind: "poster", resumeCheckpoint: changed, reviewer });
  assert.equal(reviews, 2, "changed document must not reuse stale inspection evidence");
});

test("failed inspection retains repairable work; cancellation and failed persistence cannot commit or regenerate", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, calls = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
    calls++;
    return input.document.kind === "scene" && Object.keys(input.document.content.scene.nodes).length ? { document: input.document, providerId: "fixture", summary: "unchanged" } : nativeGenerationFixture(input);
  } };
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review() { return { approved: false, feedback: "Blank" }; } } }),
    (error: unknown) => error instanceof GenerationFailure && error.code === "generation_native_render_failed");
  assert.equal(calls, 2); assert.ok(checkpoint!.nativeDocument); assert.equal(checkpoint!.nativeRenderCheck, undefined);
  const controller = new AbortController();
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", resumeCheckpoint: checkpoint!, signal: controller.signal, reviewer: { async review() { controller.abort(new Error("cancelled check")); return { approved: true, feedback: "ignored" }; } } }), /cancelled check/);
  assert.equal(calls, 2);
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async () => { throw new Error("storage unavailable"); }, reviewer: { async review() { assert.fail("unsaved candidate must not be inspected"); } } }), /storage unavailable/);
  assert.equal(calls, 3);
});

test("quality repair preserves the candidate and cached approval binds both document and original brief", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, calls = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("reviewer fixture supplies the judgment"); }, async editNative(input) {
    calls++;
    if (calls === 1) return nativeGenerationFixture(input);
    assert.deepEqual(input.document, checkpoint!.nativeDocument); assert.match(input.intent, /wrong event date/);
    return { document: { ...input.document, name: "Corrected event date" }, providerId: "fixture", summary: "corrected" };
  } };
  const reviewer: NativeGenerationReviewer = { async review(document, _signal, quality) {
    reviews++; assert.deepEqual(document, checkpoint!.nativeDocument); assert.ok(quality); quality.onReviewStart?.();
    if (reviews === 1) assert.equal(quality.intent, base.intent);
    return { approved: reviews > 1, renderApproved: true, qualityApproved: reviews > 1, feedback: "The visible headline has the wrong event date." };
  } };
  const result = await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, onCheckpoint: async value => { checkpoint = value; } });
  assert.equal(calls, 2); assert.equal(reviews, 2); assert.equal(result.document.name, "Corrected event date");
  assert.ok(result.progress.steps.every(step => step.status === "complete")); assert.ok(checkpoint!.nativeQualityCheck);
  assert.ok(result.progress.warnings?.some(warning => warning.code === "generation_native_human_review_required"));
  assert.ok(!result.progress.warnings?.some(warning => warning.code === "generation_native_quality_unverified"));
  await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, resumeCheckpoint: checkpoint! });
  assert.equal(reviews, 2, "matching quality evidence may be reused after a final storage failure");
  const oldRenderOnly = structuredClone(checkpoint!); delete oldRenderOnly.nativeQualityCheck;
  await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, resumeCheckpoint: oldRenderOnly });
  assert.equal(reviews, 3, "a basic render receipt is not a quality review");
  await generateNativeArtifact(provider, { ...base, intent: "A different event date is required", kind: "poster", reviewer, resumeCheckpoint: checkpoint! });
  assert.equal(reviews, 4, "a changed brief must be reviewed again");
  const stalePolicy = structuredClone(checkpoint!); stalePolicy.nativeQualityCheck!.policy = "obsolete";
  await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, resumeCheckpoint: stalePolicy });
  assert.equal(reviews, 5); assert.equal(calls, 2, "review retry must not regenerate an existing candidate");
});

test("quality outage or missing quality evidence preserves the draft instead of certifying only its render", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, calls = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    calls++;
    return calls === 1 ? nativeGenerationFixture(input) : { document: input.document, providerId: "fixture", summary: "controlled unrepaired candidate" };
  } };
  for (const outage of [true, false]) {
    await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", ...(checkpoint === undefined ? {} : { resumeCheckpoint: checkpoint }),
      onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review(_document, _signal, quality) {
        quality!.onReviewStart?.();
        if (outage) throw new GenerationFailure("generation_native_quality_unavailable");
        return { approved: true, renderApproved: true, feedback: "Basic PNG only" };
      } } }), (error: unknown) => error instanceof GenerationFailure && error.code === "generation_native_quality_unavailable");
    assert.ok(checkpoint!.nativeDocument); assert.equal(checkpoint!.nativeQualityCheck, undefined); assert.equal(calls, 1);
  }
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", resumeCheckpoint: checkpoint!, onCheckpoint: async value => { checkpoint = value; },
    reviewer: { async review() { return { approved: false, renderApproved: true, qualityApproved: false, feedback: "The view still clips the requested geometry." }; } } }),
  (error: unknown) => error instanceof GenerationFailure && error.code === "generation_native_quality_failed");
  assert.equal(calls, 2, "a resumed candidate receives only one repair"); assert.ok(checkpoint!.nativeRenderCheck); assert.equal(checkpoint!.nativeQualityCheck, undefined);
});
