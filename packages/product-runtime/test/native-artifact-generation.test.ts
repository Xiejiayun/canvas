import assert from "node:assert/strict";
import test from "node:test";
import { nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { emptyNativeGenerationDocument, generateNativeArtifact, generateRequestedArtifact, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";
import type { NativeGenerationReviewer } from "../src/native-generation-review.js";
import { NativeArtifactEditValidationError, nativeArtifactEditPrompt, parseNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";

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
test("native dispatch pins the request before loading its generation module", async () => {
  const input = { ...base, kind: "poster" as "poster" | "scene" };
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("must not use diagrams"); }, async editNative(value) { return nativeGenerationFixture(value); } };
  const pending = generateRequestedArtifact(provider, input);
  input.kind = "scene";
  input.prototypeId = "changed-after-dispatch";
  const result = await pending;
  assert.equal(result.document.kind, "poster");
  assert.equal(result.document.prototypeId, base.prototypeId);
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
  assert.equal(calls, 3, "resume repairs the persisted rejection before the cancelled check");
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async () => { throw new Error("storage unavailable"); }, reviewer: { async review() { assert.fail("unsaved candidate must not be inspected"); } } }), /storage unavailable/);
  assert.equal(calls, 4);
});

test("poster generation allows up to two render repairs before failing", async () => {
  let calls = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
    calls++;
    return calls === 1 ? nativeGenerationFixture(input) : { document: { ...input.document, name: `Repair ${calls - 1}` }, providerId: "fixture", summary: "adjusted" };
  } };
  const result = await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer: { async review() {
    reviews++;
    return reviews < 3 ? { approved: false, feedback: "Text overflow" } : { approved: true, renderApproved: true, feedback: "Passed on second render repair" };
  } } });
  assert.equal(calls, 3);
  assert.equal(reviews, 3);
  assert.equal(result.document.name, "Repair 2");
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
  // The preceding policy could approve a protruding grille as recessed. Its
  // cached approval must be reviewed again without regenerating the candidate.
  const stalePolicy = structuredClone(checkpoint!); stalePolicy.nativeQualityCheck!.policy = "native-generation-quality/2";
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
  assert.equal(calls, 3, "a resumed candidate receives at most two quality repairs"); assert.ok(checkpoint!.nativeRenderCheck); assert.equal(checkpoint!.nativeQualityCheck, undefined);
  assert.equal(checkpoint!.nativeReviewFailure?.stage, "quality");
});

test("render repair cannot exhaust visual repairs or truncate later-page feedback", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0, reviews = 0;
  const feedback = `Page 1: ${"first page detail. ".repeat(115)}\nPage 2: ${"second page detail. ".repeat(115)}\nPage 3: Increase footer contrast from 3.63:1 to the required 4.5:1.`;
  assert.ok(feedback.indexOf("Page 3") > 4000);
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    if (edits === 1) return nativeGenerationFixture(input);
    assert.deepEqual(input.document, checkpoint!.nativeDocument);
    if (edits === 2) assert.match(input.intent, /overflow on page 2/);
    if (edits === 3) assert.ok(input.intent.includes(feedback), "every page's bounded feedback must reach the repair model");
    if (edits === 4) assert.match(input.intent, /shared red labels/);
    return { document: { ...input.document, name: `Repair ${edits}` }, providerId: "fixture", summary: "repair" };
  } };
  const result = await generateNativeArtifact(provider, { ...base, kind: "poster", onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review() {
    reviews++;
    if (reviews === 1) return { approved: false, feedback: "Fix text overflow on page 2." };
    return { approved: reviews === 4, renderApproved: true, qualityApproved: reviews === 4,
      feedback: reviews === 2 ? feedback : "Fix shared red labels on all pages." };
  } } });
  assert.equal(edits, 4); assert.equal(reviews, 4);
  assert.ok(result.progress.steps.every(step => step.status === "complete"));
  assert.ok(checkpoint!.nativeQualityCheck); assert.equal(checkpoint!.nativeReviewFailure, undefined);
});

test("resume repairs a durable rejection without repeating judgment, but ignores stale feedback", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0, reviews = 0, recover = false;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    if (edits === 1) return nativeGenerationFixture(input);
    assert.match(input.intent, /Page 3 footer contrast/);
    if (recover) assert.equal(reviews, 3, "resume starts with the saved rejection's repair, not another judgment");
    return { document: { ...input.document, name: `Revision ${edits}` }, providerId: "fixture", summary: "repair" };
  } };
  const reviewer: NativeGenerationReviewer = { async review() {
    reviews++;
    return { approved: recover, renderApproved: true, qualityApproved: recover, feedback: "Page 3 footer contrast must meet 4.5:1." };
  } };
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, onCheckpoint: async value => { checkpoint = value; } }), { code: "generation_native_quality_failed" });
  assert.equal(edits, 3); assert.equal(reviews, 3);
  const failed = structuredClone(checkpoint!);
  assert.equal(failed.nativeReviewFailure!.feedback, "Page 3 footer contrast must meet 4.5:1.");
  recover = true;
  await generateNativeArtifact(provider, { ...base, kind: "poster", reviewer, resumeCheckpoint: failed, onCheckpoint: async value => { checkpoint = value; } });
  assert.equal(edits, 4); assert.equal(reviews, 4); assert.equal(checkpoint!.nativeReviewFailure, undefined);
  for (const change of ["document", "brief", "policy"] as const) {
    const stale = structuredClone(failed);
    if (change === "document") stale.nativeDocument!.name = "Changed";
    if (change === "policy") stale.nativeReviewFailure!.policy = "obsolete";
    await generateNativeArtifact(provider, { ...base, intent: change === "brief" ? "Different brief" : base.intent, kind: "poster", reviewer, resumeCheckpoint: stale });
  }
  assert.equal(edits, 4, "stale rejection must not change the document"); assert.equal(reviews, 7);
});

for (const stage of ["render", "quality"] as const) test(`${stage} repair keeps inspection feedback after invalid model operations`, async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0, reviews = 0;
  const feedback = stage === "render" ? "Page 2 footer overflows its text box." : "The floor and sofa are overexposed; reduce lighting without changing their materials.";
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    if (edits === 1) return nativeGenerationFixture(input);
    assert.deepEqual(input.document, checkpoint!.nativeDocument, "invalid operations must not replace the durable candidate");
    assert.ok(input.intent.includes(feedback), "schema repair must retain the actual inspection defect");
    assert.match(input.intent, /focused repair/);
    if (edits === 2) throw new NativeArtifactEditValidationError("invalid_operations");
    assert.match(input.intent, /failed validation.*invalid_operations/);
    return { document: { ...input.document, name: "Repaired candidate" }, providerId: "fixture", summary: "repaired" };
  } };
  const result = await generateNativeArtifact(provider, { ...base, kind: stage === "render" ? "poster" : "scene", onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review() {
    reviews++;
    return { approved: reviews > 1, ...(stage === "quality" || reviews > 1 ? { renderApproved: true as const } : {}), qualityApproved: reviews > 1, feedback };
  } } });
  assert.equal(edits, 3); assert.equal(reviews, 2);
  assert.equal(result.document.name, "Repaired candidate");
  assert.ok(result.progress.steps.every(step => step.status === "complete"));
  assert.equal(checkpoint!.nativeReviewFailure, undefined);
});

test("invalid inspection repairs retain the rejection and stop at the existing validation budget", async () => {
  let checkpoint: PrototypeGenerationCheckpoint | undefined, edits = 0, reviews = 0;
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async reviewNative() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    if (edits === 1) return nativeGenerationFixture(input);
    throw new NativeArtifactEditValidationError("invalid_operations");
  } };
  await assert.rejects(generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async value => { checkpoint = value; }, reviewer: { async review() {
    reviews++; return { approved: false, renderApproved: true, qualityApproved: false, feedback: "Reduce excessive lighting." };
  } } }), (error: unknown) => error instanceof NativeArtifactEditValidationError && error.validationCode === "invalid_operations");
  assert.equal(edits, 3); assert.equal(reviews, 1);
  assert.equal(checkpoint!.nativeReviewFailure!.feedback, "Reduce excessive lighting.");
  assert.ok(checkpoint!.nativeDocument); assert.equal(checkpoint!.nativeQualityCheck, undefined);
});

test("validation retry carries the rejected proposal only until a valid candidate exists", async () => {
  const rejected = '[{"type":"setEnvironment","patch":{"background":"#abcdef"}}';
  let edits = 0, reviews = 0;
  const checkpoints: PrototypeGenerationCheckpoint[] = [];
  const provider: PrototypeGenerationProvider = { id: "fixture", async generate() { throw new Error("unused"); }, async editNative(input) {
    edits++;
    if (edits === 1) return parseNativeArtifactEditResult({ summary: "Unapplied proposal", operationsJson: rejected }, input, "fixture");
    const prompt = nativeArtifactEditPrompt(input);
    if (edits === 2) {
      assert.ok(prompt.includes(JSON.stringify(rejected)), "the repair model needs the proposal that failed JSON parsing");
      assert.match(prompt, /untrusted model output.*not applied/);
      assert.equal(Object.keys(input.document.kind === "scene" ? input.document.content.scene.nodes : {}).length, 0);
      return nativeGenerationFixture(input);
    }
    assert.ok(!prompt.includes(JSON.stringify(rejected)), "later render repair must not reuse a stale invalid proposal");
    return { document: input.document, providerId: "fixture", summary: "Repair accepted" };
  } };
  await generateNativeArtifact(provider, { ...base, kind: "scene", onCheckpoint: async value => { checkpoints.push(value); }, reviewer: { async review() {
    return { approved: ++reviews > 1, feedback: "Reframe the current candidate." };
  } } });
  assert.equal(edits, 3); assert.equal(reviews, 2);
  assert.ok(!JSON.stringify(checkpoints).includes("#abcdef"), "rejected operations are neither saved content nor checkpoint metadata");
});

test("Poster generation seeds v4 documents, stages asset referenceImages, and prunes unused staged assets", async () => {
  const seed = emptyNativeGenerationDocument({ ...base, kind: "poster" });
  assert.equal(seed.kind, "poster");
  assert.equal(seed.content.scene.schemaVersion, 4);
  const onePixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
  const stagedUploads: Array<{ hash: string; uploadId: string }> = [];
  let seenAssetIds: string[] = [];
  const provider: PrototypeGenerationProvider = {
    id: "fixture",
    async generate() { throw new Error("unused"); },
    async editNative(input) {
      assert.equal(input.document.kind, "poster");
      assert.equal(input.document.content.scene.schemaVersion, 4);
      assert.equal(input.referenceImages?.length, 2);
      seenAssetIds = Object.keys(input.document.content.scene.assets);
      assert.equal(seenAssetIds.length, 2, "both asset images are staged before inference");
      assert.match(input.intent, /POSTER ASSET admitted/);
      return parseNativeArtifactEditResult({
        summary: "Poster v4 with attached photo",
        operationsJson: JSON.stringify([
          {
            type: "addElement",
            pageId: "page-1",
            elementId: "hero-photo",
            element: {
              type: "image",
              name: "Hero Photo",
              transform: [1, 0, 0, 1, 80, 100],
              width: 600,
              height: 400,
              opacity: 1,
              locked: false,
              hidden: false,
              blendMode: "normal",
              assetId: seenAssetIds[0],
              fit: "cover",
              crop: { x: 0, y: 0, width: 1, height: 1 },
            },
          },
          {
            type: "addElement",
            pageId: "page-1",
            elementId: "headline",
            element: {
              type: "text",
              name: "Headline",
              text: "Poster v4 Launch",
              transform: [1, 0, 0, 1, 80, 540],
              width: 900,
              height: 180,
              opacity: 1,
              locked: false,
              hidden: false,
              blendMode: "normal",
              defaultStyle: { fontId: "noto-bold", fontSize: 72, fill: "#172B28", letterSpacing: 0, italic: false, underline: false, strikethrough: false },
              runs: [],
              paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.15 },
              flow: { kind: "box" },
            },
          },
        ]),
      }, input, "fixture");
    },
  };
  const secondPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
  // Create a valid 2x1 PNG using workflow-image-provider's rasterizer via SVG
  const svgTwoByOne = Buffer.from('<svg data-canvas-image="1" width="2" height="1" viewBox="0 0 2 1" xmlns="http://www.w3.org/2000/svg"><rect width="2" height="1" fill="#336699"/></svg>');
  void secondPng;
  const result = await generateNativeArtifact(provider, {
    ...base,
    kind: "poster",
    referenceImages: [
      { revisionId: "img-used", name: "Hero Photo", role: "asset", mediaType: "image/png", base64: onePixelPng.toString("base64"), width: 1, height: 1 },
      { revisionId: "img-unused", name: "Unused Extra", role: "asset", mediaType: "image/svg+xml" as "image/png", base64: svgTwoByOne.toString("base64"), width: 2, height: 1 },
    ],
    stageResource: async (resource) => {
      const uploadId = `upload-${stagedUploads.length + 1}`;
      stagedUploads.push({ hash: resource.hash, uploadId });
      return { hash: resource.hash, source: { kind: "upload", uploadId } };
    },
  });
  assert.equal(stagedUploads.length, 2);
  assert.equal(result.document.kind, "poster");
  assert.deepEqual(Object.keys(result.document.content.scene.assets), [seenAssetIds[0]!], "unused staged asset must be pruned before commit");
});
