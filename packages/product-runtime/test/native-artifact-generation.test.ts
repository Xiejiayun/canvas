import assert from "node:assert/strict";
import test from "node:test";
import { nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { emptyNativeGenerationDocument, generateNativeArtifact, generateRequestedArtifact, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import type { PrototypeGenerationCheckpoint, PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";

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
  assert.ok(result.progress?.steps.filter(step => step.id !== "native-render").every(step => step.status === "complete"));
  assert.equal(result.progress?.steps.find(step => step.id === "native-render")?.status, "skipped");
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
  assert.ok(result.progress.steps.every(step => step.status === "complete"));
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
