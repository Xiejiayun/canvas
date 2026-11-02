import assert from "node:assert/strict";
import test from "node:test";
import { nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { emptyNativeGenerationDocument, generateNativeArtifact, generateRequestedArtifact, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../scripts/test-support/native-generation.js";
import type { PrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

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
  assert.ok(result.progress?.steps.every(step => step.status === "complete"));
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
