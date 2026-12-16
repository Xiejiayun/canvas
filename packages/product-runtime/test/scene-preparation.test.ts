import assert from "node:assert/strict";
import test from "node:test";
import { nativeExportHash } from "@societas/persistence-postgres";
import { box, fixtureResponse, reference, subject, tableBoxes, tableInput, tableOperations, tablePlan, tableProvider, tableSearchReceipt } from "../../../scripts/test-support/scene-modeling.js";
import { OpenAiPrototypeGenerationProvider, type PrototypeGenerationCheckpoint } from "../src/prototype-generation-provider.js";
import { emptyNativeGenerationDocument, generateNativeArtifact, generateRequestedArtifact } from "../src/native-artifact-generation.js";
import { prepareNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";
import { RenderedNativeGenerationReviewer } from "../src/native-generation-review.js";
import { GenerationFailure, type GenerationFailureCode } from "../src/generation-failure.js";
import { inspectedHtmlGenerationProvider } from "../src/html-generation-boundary.js";
import { publicSceneSubject, requestedTolerance, sceneRoute, type SceneDecision, type SceneModelingPlan } from "../src/scene-modeling-plan.js";

const failure = (code: GenerationFailureCode) => (error: unknown) => error instanceof GenerationFailure && error.code === code;
const project = (revision = "r1") => {
  const text = "PRIVATE project drawing, not a search term";
  const counts = { characterCount: text.length, estimatedTokens: 12, truncated: false };
  return { contextRevisionId: revision, text, ...counts, artifactReferences: [], projectMemory: { ...counts, revisionId: revision, revisionNumber: 1, sourceCharacterCount: text.length, excerpt: text } };
};
const structured = (payload: unknown) => Response.json({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] });
const searchReceipt = (...args: Parameters<typeof tableSearchReceipt>) => Response.json(tableSearchReceipt(...args));
const connection = { protocol: "openai-responses" as const, baseUrl: "https://model.example.com/v1", timeoutMs: 10_000, model: "controlled-model" };

test("real Responses request boundary isolates the search, checkpoints observed sources, and repairs double scale before either view", async () => {
  const calls: string[] = [], checkpoints: PrototypeGenerationCheckpoint[] = [], hashes: string[] = [];
  const context = project();
  const provider = new OpenAiPrototypeGenerationProvider({ ...connection, fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const operation = body.text?.format.name ?? "search";
    calls.push(operation);
    if (operation === "search") {
      assert.equal(body.input, subject); assert.equal(body.store, false); assert.equal(body.tool_choice, "required");
      assert.deepEqual(body.tools.map((tool: { type: string }) => tool.type), ["web_search"]);
      assert.ok(!JSON.stringify(body).includes(context.text)); assert.ok(!JSON.stringify(body).includes(tableInput.intent));
      return searchReceipt();
    }
    assert.equal(body.tools, undefined);
    if (operation === "canvas_scene_plan") {
      const input = JSON.parse(body.input);
      assert.equal(input.context, context.text);
      if (input.search === "required") return structured({ decision: { action: "search", subject } });
      assert.equal(checkpoints.at(-1)?.scenePreparation?.search, "complete");
      assert.equal(input.references[0].id, "S1"); assert.equal(input.references[0].excerpt, reference.excerpt);
      return structured({ decision: { action: "build", plan: tablePlan } });
    }
    if (operation === "canvas_native_review") return structured({ approved: true, feedback: "Controlled image review" });
    assert.equal(operation, "canvas_native_edit"); assert.ok(body.input.includes(tablePlan.assumptions[0]));
    assert.deepEqual(checkpoints.at(-1)?.scenePreparation?.plan, tablePlan);
    if (!body.input.includes("Actual measurements")) return structured(fixtureResponse(tableOperations(2)));
    assert.match(body.input, /1100 mm/); assert.match(body.input, /550 mm/);
    return structured(fixtureResponse(tableBoxes().map(part => ({ type: "setTransform", id: part.id, transform: { position: part.node.transform.position, scale: [0.5, 0.5, 0.5] } }))));
  } });
  const reviewer = new RenderedNativeGenerationReviewer({ async render({ job, source }) {
    assert.equal(job.sourceContentHash, nativeExportHash(source.document)); hashes.push(job.sourceContentHash);
    const bytes = Buffer.alloc(24); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); bytes.writeUInt32BE(1024, 16); bytes.writeUInt32BE(768, 20);
    return { bytes, result: { filename: "fixture.png", rendererVersion: "controlled-test", mediaType: "image/png", widthPx: 1024, heightPx: 768, sizeBytes: bytes.length, contentHash: "fixture" }, contentInspection: { totalPixels: 1024 * 768, visiblePixels: 20 } };
  } });
  const wrapped = inspectedHtmlGenerationProvider(provider, undefined);
  const input = { ...tableInput, promptContext: context, reviewer, onCheckpoint: async (value: PrototypeGenerationCheckpoint) => { checkpoints.push(value); } };
  const result = await generateNativeArtifact(wrapped, input);
  assert.deepEqual(calls, ["canvas_scene_plan", "search", "canvas_scene_plan", "canvas_native_edit", "canvas_native_edit", "canvas_native_review", "canvas_native_review"]);
  assert.equal(hashes.length, 2); assert.notEqual(hashes[0], hashes[1]); assert.equal(hashes[0], nativeExportHash(result.document));
  assert.deepEqual(result.progress.sources, [{ title: reference.title, url: reference.url }]);
  assert.doesNotMatch(JSON.stringify(result.progress), /PRIVATE|Assembled width/);
  assert.match(result.progress.steps.find(step => step.id === "scene-geometry")!.label, /X 550 mm，Y 450 mm，Z 550 mm/);
  assert.match(result.progress.steps.find(step => step.id === "scene-plan")!.label, /假设（未核实）/);
  assert.ok(result.progress.steps.every(step => step.status === "complete"));
  await generateNativeArtifact(wrapped, { ...input, resumeCheckpoint: checkpoints.at(-1)! });
  assert.equal(calls.length, 7); assert.equal(hashes.length, 2);
});

test("neither plausible text nor an unrelated citation establishes a search receipt", async () => {
  for (const response of [searchReceipt("failed"), searchReceipt("completed", reference.url, false), searchReceipt("completed", "https://fake.example.com/"),
    structured({ title: "Claimed", url: reference.url, excerpt: reference.excerpt })]) {
    const provider = new OpenAiPrototypeGenerationProvider({ ...connection, fetchImpl: async () => response });
    await assert.rejects(provider.researchScene({ subject, interactiveApproval: true, signal: new AbortController().signal }), failure("generation_web_search_incomplete"));
  }
});

test("explicit official requirements fail closed on Chat Completions without a search tool", async () => {
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ ...connection, protocol: "openai-chat-completions", fetchImpl: async (_url, init) => {
    calls++; const body = JSON.parse(String(init?.body)); assert.equal(body.response_format.json_schema.name, "canvas_scene_plan");
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ decision: { action: "search", subject } }) } }] });
  } });
  await assert.rejects(generateRequestedArtifact(provider, tableInput), failure("generation_scene_evidence_required"));
  assert.equal(calls, 1);
});

test("blocked, declined and cancelled searches never send project details or invent a receipt", async () => {
  const provider = tableProvider({ async researchScene() { throw new Error("must not search"); }, async editNative() { throw new Error("must not edit"); } });
  for (const phrase of ["离线", "不要联网", "禁止搜索", "别上网", "不允许查询", "do not search online", "no web access", "原创"]) {
    const intent = `${phrase}，${tableInput.intent}`;
    assert.equal(sceneRoute(intent)?.search, "offline");
    await assert.rejects(generateNativeArtifact(provider, { ...tableInput, intent }), failure("generation_scene_evidence_required"));
  }
  for (const invalid of ["PRIVATE", "my-client", "https://private.local", "保密项目", "12345678901", "a@example.org", "John\nSmith"]) {
    assert.equal(publicSceneSubject(invalid, invalid === "PRIVATE" ? tableInput.intent : `Search ${invalid}`), false);
  }
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => {
    assert.equal(request.kind, "permission"); assert.match(request.description, /LACK 304.499.08/); return { kind: "cancel" };
  } }), failure("generation_user_input_cancelled"));
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => request.kind === "permission" ? { kind: "permission", approved: false } : { kind: "cancel" } }), failure("generation_user_input_cancelled"));
  const leaking = tableProvider({ async planScene() { return { action: "search", subject: "private drawing" }; }, async researchScene() { throw new Error("must not search"); } });
  await assert.rejects(generateNativeArtifact(leaking, { ...tableInput, promptContext: project() }), failure("generation_scene_plan_invalid"));
});

test("wrong scale is rejected even if screenshots would pass, with one bounded geometry repair", async () => {
  let edits = 0, reviews = 0, searches = 0;
  const provider = tableProvider({ async researchScene() { searches++; return [reference]; }, async editNative(input) {
    if (++edits === 1) return prepareNativeArtifactEditResult(fixtureResponse(tableOperations(2)), input, "fixture");
    assert.ok(input.intent.includes("1100 mm")); return { document: input.document, providerId: "fixture", summary: "Unchanged" };
  } });
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, reviewer: { async review() { reviews++; return { approved: true, feedback: "Not reached" }; } } }), failure("generation_scene_geometry_failed"));
  assert.equal(reviews, 0); assert.equal(edits, 2); assert.equal(searches, 1);
});

test("assembled scale, per-part count, hidden members, contact, penetration and minimum clearance use the pinned plan", async () => {
  for (const defect of ["missing", "hidden", "gap", "penetration", "clearance", "extra", "duplicate"]) {
    const parts = tableBoxes();
    if (defect === "missing") parts.pop();
    if (defect === "hidden") parts[4]!.node.visible = false;
    if (defect === "gap") parts[3]!.node.transform.position[1] = 0.18;
    if (defect === "penetration") parts[3]!.node.transform.position[1] = 0.21;
    if (defect === "duplicate") parts[3]!.node.transform.position = parts[4]!.node.transform.position;
    if (defect === "extra") parts.push(box(5, "Loose fitting", [0.02, 0.02, 0.02], [2, 0, 0]));
    const plan = structuredClone(tablePlan);
    if (defect === "clearance") Object.assign(plan.relations[0]!, { kind: "clearance", gapMm: 1 });
    const provider = tableProvider({ async planScene(input) { return input.search === "complete" ? { action: "build", plan } : { action: "search", subject }; },
      async editNative(input) { return input.intent.includes("Actual measurements") ? { document: input.document, providerId: "fixture", summary: "No change" } : prepareNativeArtifactEditResult(fixtureResponse(parts), input, "fixture"); } });
    await assert.rejects(generateNativeArtifact(provider, tableInput), failure("generation_scene_geometry_failed"), defect);
  }
});

test("a fully dimensioned rotated block uses local axes and user tolerance with exactly one native call", async () => {
  for (const offset of [0.00009, 0.00011]) {
    let edits = 0;
    const provider = tableProvider({ async planScene() { throw new Error("unexpected plan call"); }, async researchScene() { throw new Error("unexpected search"); },
      async editNative(input) {
        edits++; assert.match(input.sceneBrief!, /local/);
        if (edits > 1) return { document: input.document, providerId: "fixture", summary: "Controlled unchanged block" };
        const block = box(0, "Block", [0.04 + offset, 0.02, 0.01], [0, 0, 0]);
        block.node.transform.rotation = [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];
        return prepareNativeArtifactEditResult(fixtureResponse([block]), input, "fixture");
      } });
    const work = generateNativeArtifact(provider, { ...tableInput, intent: "40 × 20 × 10 mm 的方块，旋转 45 度，公差 ±0.1 mm" });
    if (offset > 0.0001) { await assert.rejects(work, failure("generation_scene_geometry_failed")); assert.equal(edits, 2); }
    else { const result = await work; assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.version, 1); assert.equal(edits, 1); assert.deepEqual(result.progress.sources, []); }
  }
});

test("compact, repeated and mixed unit block dimensions take the same measured fast path", async () => {
  for (const sizes of ["40x20x10 mm", "40mmx20mmx10mm", "40 毫米 × 20 毫米 × 10 毫米", "4cm × 20mm × 0.01m"]) {
    let edits = 0;
    const provider = tableProvider({ async planScene() { throw new Error("Unexpected planner"); }, async researchScene() { throw new Error("Unexpected search"); },
      async editNative(input) {
        edits++; assert.ok(input.sceneBrief?.includes(sizes));
        return prepareNativeArtifactEditResult(fixtureResponse([box(0, "Box", [0.04, 0.02, 0.01], [0, 0, 0])]), input, "fixture");
      } });
    const result = await generateNativeArtifact(provider, { ...tableInput, intent: `制作 1 个 ${sizes} 方块，公差 ±0.1 mm。` });
    assert.equal(edits, 1); assert.match(result.progress.steps.find(item => item.id === "scene-geometry")!.label, /X 40 mm，Y 20 mm，Z 10 mm/);
  }
  assert.equal(sceneRoute("2 个 40mm × 20mm × 10mm 的方块")?.local, undefined);
  assert.equal(sceneRoute("按附带的官网规格制作“LACK 304.499.08”")?.search, "optional");
});

test("checkpointing before model planning avoids repeated search after an interruption and binds task, actor, model and project revision", async () => {
  let searches = 0, plans = 0, edits = 0;
  const controller = new AbortController();
  let checkpoint: PrototypeGenerationCheckpoint | undefined;
  const provider = tableProvider({ async researchScene() { searches++; return [reference]; }, async planScene(input) {
    plans++; return input.search === "complete" ? { action: "build", plan: tablePlan } : { action: "search", subject };
  }, async editNative(input) { edits++; return prepareNativeArtifactEditResult(fixtureResponse(tableOperations()), input, "controlled-table"); } });
  const original = { ...tableInput, sceneRunScope: "owner-and-run-one", modelId: "model1", promptContext: project() };
  await assert.rejects(generateNativeArtifact(provider, { ...original, signal: controller.signal, onCheckpoint: async value => {
    checkpoint = value; if (value.scenePreparation?.references.length) controller.abort(new Error("stop after receipt"));
  } }), /stop after receipt/);
  assert.ok(checkpoint!.scenePreparation); assert.equal(checkpoint!.nativeDocument, undefined); assert.deepEqual([searches, plans, edits], [1, 1, 0]);
  await generateNativeArtifact(provider, { ...original, resumeCheckpoint: checkpoint!, onCheckpoint: async value => { checkpoint = value; } });
  assert.deepEqual([searches, plans, edits], [1, 2, 1]);
  await generateNativeArtifact(provider, { ...original, resumeCheckpoint: checkpoint! });
  assert.deepEqual([searches, plans, edits], [1, 2, 1]);
  for (const difference of [{ sceneRunScope: "owner-and-run-two" }, { modelId: "model2" }, { promptContext: project("r2") }, { intent: `${tableInput.intent} Matte.` }]) {
    await generateNativeArtifact(provider, { ...original, ...difference, resumeCheckpoint: checkpoint! });
  }
  assert.deepEqual([searches, plans, edits], [5, 10, 5]);
});

test("plans cannot invent sources, absent quotes, implausible dimensions, missing axes or phantom connections", async () => {
  const mutations: Array<(plan: SceneModelingPlan) => void> = [
    plan => { plan.dimensions[1]!.basis = "S2"; }, plan => { plan.dimensions[1]!.support = "Made up"; }, plan => { plan.dimensions[1]!.value = 900; },
    plan => { plan.dimensions[1]!.unit = "cm"; },
    plan => { plan.dimensions[1]!.value = 550; },
    plan => { plan.dimensions.pop(); }, plan => { plan.relations[0]!.from = "missing"; }, plan => { plan.parts[0]!.count = 100; },
    plan => { plan.parts[0]!.method = "boolean"; }, plan => { plan.dimensions.push(plan.dimensions[0]!); },
  ];
  for (const change of mutations) {
    const plan = structuredClone(tablePlan); change(plan);
    const provider = tableProvider({ async planScene(input) { return input.search === "complete" ? { action: "build", plan } : { action: "search", subject }; },
      async editNative() { throw new Error("must not edit"); } });
    await assert.rejects(generateNativeArtifact(provider, tableInput), failure("generation_scene_plan_invalid"));
  }
});

test("conflicting assembled sizes stop before building; an explicit correction is reused without another search", async () => {
  let searches = 0, questions = 0, edits = 0;
  const alternative = { ...reference, url: "https://catalog.example.com/other", excerpt: "Overall height 650 mm." };
  const provider = tableProvider({ async researchScene() { searches++; return [reference, alternative]; }, async editNative(input) {
    edits++; assert.match(input.sceneBrief!, /采用 450 mm/); return prepareNativeArtifactEditResult(fixtureResponse(tableOperations()), input, "controlled-table");
  } });
  await assert.rejects(generateNativeArtifact(provider, tableInput), failure("generation_scene_evidence_required"));
  for (const answer of ["好的", "宽度采用 550 mm", "高度不要采用 450 mm"]) {
    await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => request.kind === "permission"
      ? { kind: "permission", approved: true } : { kind: "answer", answer, wasFreeform: true } }), failure("generation_scene_evidence_required"));
  }
  assert.equal(edits, 0);
  const result = await generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => {
    if (request.kind === "permission") return { kind: "permission", approved: true };
    questions++; return { kind: "answer", answer: "高度采用 450 mm，另一款不适用。", wasFreeform: true };
  } });
  assert.deepEqual([questions, searches, edits], [1, 5, 1]); assert.equal(result.progress.sources.length, 2);
});

test("complete pinned project measurements and offline constraints take priority over research", async () => {
  const context = project(); context.text = reference.excerpt;
  const plan = structuredClone(tablePlan);
  for (const fact of [...plan.dimensions, ...plan.parts]) fact.basis = "project";
  const result = await generateNativeArtifact(tableProvider({ async researchScene() { throw new Error("No network"); },
    async planScene(input) { assert.equal(input.context, reference.excerpt); assert.equal(input.search, "offline"); return { action: "build", plan }; },
  }), { ...tableInput, intent: "不需要搜索，根据项目资料建模 LACK 304.499.08", promptContext: context });
  assert.deepEqual(result.progress.sources, []); assert.ok(!result.progress.steps.some(step => step.id === "scene-research"));
});

test("a binding change during search cannot publish its sources under another account model", async () => {
  let binding = "first", saved = 0;
  const provider = tableProvider({ sceneRouteKey: () => binding, async researchScene() { binding = "second"; return [reference]; } });
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onCheckpoint: async () => { saved++; } }), failure("generation_model_mismatch"));
  assert.equal(saved, 0);
});

test("changing the account during an approval cannot redirect a search to the new model", async () => {
  let binding = "first", searches = 0;
  const provider = tableProvider({ sceneRouteKey: () => binding, async researchScene() { searches++; return [reference]; } });
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => {
    assert.equal(request.kind, "permission"); binding = "second"; return { kind: "permission", approved: true };
  } }), failure("generation_model_mismatch"));
  assert.equal(searches, 0);
});

test("a large pinned project stays reference data and does not consume the native edit intent limit", async () => {
  const context = project(); context.text = `${context.text}\n${"p".repeat(30_000)}`;
  const provider = tableProvider({ async editNative(input) {
    assert.ok(input.intent.length < 32_000); assert.ok(!input.intent.includes("PRIVATE"));
    assert.ok(input.sceneBrief?.includes(JSON.stringify(context.text)));
    return prepareNativeArtifactEditResult(fixtureResponse(tableOperations()), input, "fixture");
  } });
  await generateNativeArtifact(provider, { ...tableInput, intent: `${tableInput.intent} ${"a".repeat(3_000)}`, promptContext: context });
});

test("a later visual repair cannot bypass measurement or replay the paid research step", async () => {
  let edits = 0, searches = 0, renders = 0;
  const provider = tableProvider({ async researchScene() { searches++; return [reference]; }, async editNative(input) {
    edits++;
    if (edits === 1) return prepareNativeArtifactEditResult(fixtureResponse(tableOperations()), input, "controlled-table");
    if (edits === 2) assert.match(input.intent, /Controlled framing/);
    else assert.match(input.intent, /1100 mm/);
    const scale = edits === 2 ? 2 : 1;
    return prepareNativeArtifactEditResult(fixtureResponse(tableBoxes(scale).map(part => ({ type: "setTransform", id: part.id, transform: { position: part.node.transform.position, scale: [scale, scale, scale] } }))), input, "controlled-table");
  } });
  await generateNativeArtifact(provider, { ...tableInput, reviewer: { async review() {
    renders++; return { approved: renders === 2, feedback: "Controlled framing" };
  } } });
  assert.deepEqual([searches, edits, renders], [1, 3, 2]);
});

test("the structure is an editable private checkpoint before adding details; a resumed build skips completed steps", async () => {
  const plan = structuredClone(tablePlan); plan.parts[1]!.phase = "detail";
  let checkpoint: PrototypeGenerationCheckpoint | undefined, passes = 0;
  const provider = tableProvider({ async planScene(input): Promise<SceneDecision> { return input.search === "complete" ? { action: "build", plan } : { action: "search", subject }; },
    async editNative(input) {
      passes++;
      if (passes === 1) { assert.match(input.sceneBrief!, /ONLY the structure/); return prepareNativeArtifactEditResult(fixtureResponse(tableBoxes().slice(0, 1)), input, "controlled-table"); }
      assert.deepEqual(input.document, checkpoint!.nativeDocument); assert.match(input.intent, /primary structure/);
      return prepareNativeArtifactEditResult(fixtureResponse(tableOperations().slice(1)), input, "controlled-table");
    } });
  await assert.rejects(generateNativeArtifact(provider, { ...tableInput, onCheckpoint: async value => {
    checkpoint = value; if (value.nativeDocument) throw new Error("checkpoint interruption");
  } }), /checkpoint interruption/);
  assert.equal(passes, 1); assert.ok(checkpoint!.scenePreparation!.structureOnly);
  const result = await generateNativeArtifact(provider, { ...tableInput, resumeCheckpoint: checkpoint! });
  assert.equal(passes, 2); assert.equal(result.progress.steps.find(step => step.id === "scene-geometry")?.status, "complete");
});

test("an offline concept makes assumptions visible; direct native and non-physical requests keep the fast path", async () => {
  const plan = structuredClone(tablePlan); plan.purpose = "concept";
  for (const entry of [...plan.parts, ...plan.dimensions]) Object.assign(entry, { basis: "assumption", support: "Illustrative size" });
  plan.assumptions.push("宽深 550 mm、高 450 mm 均为假设");
  const provider = tableProvider({ async planScene(input) { assert.equal(input.search, "offline"); return { action: "build", plan }; }, async researchScene() { throw new Error("No network"); } });
  const result = await generateNativeArtifact(provider, { ...tableInput, intent: "离线设计一张原创小桌子，外观示意" });
  assert.deepEqual(result.progress.sources, []); assert.ok(JSON.stringify(result.progress).includes("均为假设"));
  assert.equal(sceneRoute("a plain green sphere"), undefined); assert.equal(sceneRoute("只改颜色"), undefined);
  const seed = emptyNativeGenerationDocument(tableInput); assert.equal(seed.kind, "scene"); assert.equal(seed.content.version, 1);
});

test("declining network access permits an explicitly clarified illustration, never a verified replica", async () => {
  const plan = structuredClone(tablePlan); plan.purpose = "concept"; plan.assumptions.push("所有成品尺寸都是示意值");
  for (const fact of [...plan.parts, ...plan.dimensions]) Object.assign(fact, { basis: "assumption", support: "示意" });
  for (const approve of [true, false]) {
    const provider = tableProvider({ async researchScene() { throw new Error("Declined access"); }, async planScene(input) {
      if (input.search === "required") return { action: "search", subject };
      assert.equal(input.search, "declined"); assert.ok(input.clarification); return { action: "build", plan };
    } });
    const work = generateNativeArtifact(provider, { ...tableInput, onInteraction: async request => request.kind === "permission"
      ? { kind: "permission", approved: false } : { kind: "answer", answer: approve ? "允许外观示意" : "不允许示意", wasFreeform: true } });
    if (!approve) { await assert.rejects(work, failure("generation_scene_evidence_required")); continue; }
    const result = await work;
    assert.deepEqual(result.progress.sources, []);
    assert.equal(result.progress.steps.find(step => step.id === "scene-research")!.status, "skipped");
    assert.equal(result.progress.warnings?.[0]?.code, "generation_web_search_incomplete");
    assert.match(result.progress.steps.find(step => step.id === "scene-plan")!.label, /所有成品尺寸都是示意值/);
  }
});

test("requestedTolerance prioritizes clarification answers including bare millimeter values", () => {
  assert.equal(requestedTolerance("制作一个支架", "0.5 mm"), 0.0005);
  assert.equal(requestedTolerance("制作一个支架", "±0.25mm"), 0.00025);
  assert.equal(requestedTolerance("公差 ±1 mm 的支架", "公差 ±0.2 mm"), 0.0002);
  assert.equal(requestedTolerance("公差 ±0.4 mm 的支架", "宽度 50 mm"), 0.0004);
});
