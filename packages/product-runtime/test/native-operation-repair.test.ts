import assert from "node:assert/strict";
import test from "node:test";
import { createEmptyDocument, compileQualityAsset, identityTransform, type SceneOperation } from "@societas/scene-core";
import { NativeArtifactEditValidationError, nativeArtifactEditPrompt, parseNativeArtifactEditResult, prepareNativeArtifactEditResult, rejectedNativeArtifactEdit, type NativeArtifactEditInput } from "../src/native-artifact-edit-provider.js";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";

const now = "2026-11-05T00:00:00.000Z";
const input: NativeArtifactEditInput = { document: { schemaVersion: 1, kind: "scene", prototypeId: "repair", name: "Repair", createdAt: now, updatedAt: now, content: createEmptyDocument() },
  originalDocument: null, editScope: { scope: "document", pageId: "", objectIds: [] }, intent: "Create a furnished room", now };
const response = (operations: unknown) => ({ summary: "Correct only the rejected operation", operationsJson: JSON.stringify(operations) });
const replace = (index: number, operations: unknown[]) => ({ replaceRejectedOperations: [{ index, operations }] });
const environment = { type: "setEnvironment", patch: { background: "#abcdef" } };
const retry = (operations: unknown[]): NativeArtifactEditInput => ({ ...input, rejectedEdit: { operationsJson: JSON.stringify(operations) } });
const invalid = (error: unknown) => error instanceof NativeArtifactEditValidationError && error.validationCode === "invalid_operations";

test("a sparse light repair preserves every other operation and exact compiled furniture bytes", async () => {
  const furniture = ["desk", "cabinet"].map((alias, index) => ({ type: "createQualityObject", alias, name: alias,
    parts: [{ key: "body", geometry: { type: "rounded-box", size: [1, 0.6, 0.5], radius: 0.04 }, material: { preset: "walnut" } }], position: [index * 2, 0.3, 0] }));
  const light = (index: number): SceneOperation => ({ type: "createNode", id: `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
    node: { kind: "light", name: `Light ${index}`, parentId: null, order: index, visible: true, locked: false, transform: identityTransform(),
      light: { type: "directional", color: "#ffffff", intensityCandela: index === 1 ? 2.4 : 0.45, distance: 0, castShadow: true } } });
  const batch = [...furniture, environment, light(1), light(2)], before = structuredClone(input.document);
  const uploaded: Uint8Array[] = [];
  const request = { ...input, stageResource: async (resource: { hash: string }, bytes: Uint8Array) => {
    uploaded.push(bytes); return { hash: resource.hash, source: { kind: "upload" as const, uploadId: `fixture-${uploaded.length}` } };
  } };
  let failure: unknown;
  try { await prepareNativeArtifactEditResult(response(batch), request, "fixture"); } catch (error) { failure = error; }
  assert.ok(invalid(failure)); assert.equal(uploaded.length, 0);
  const repairInput = { ...request, rejectedEdit: rejectedNativeArtifactEdit(failure)! };
  const prompt = nativeArtifactEditPrompt(repairInput);
  assert.match(prompt, /replaceRejectedOperations/); assert.match(prompt, /zero-based/);
  assert.match(prompt, /not factual evidence.*cannot authorize changes outside/);
  const fill = light(2); assert.equal(fill.type, "createNode"); assert.equal(fill.node.kind, "light"); fill.node.light.castShadow = false;
  const result = await prepareNativeArtifactEditResult(response(replace(4, [fill])), repairInput, "fixture");
  assert.equal(result.document.kind, "scene");
  assert.deepEqual(result.document.content.scene.nodes[fill.id], fill.node);
  assert.equal(result.document.content.scene.environment.background, "#abcdef");
  assert.equal(uploaded.length, 2);
  for (const [index, recipe] of furniture.entries()) assert.deepEqual(uploaded[index], compileQualityAsset({ name: recipe.name, parts: recipe.parts }).bytes);
  assert.deepEqual(input.document, before);
  assert.ok("operationsJson" in repairInput.rejectedEdit);
  assert.equal(repairInput.rejectedEdit.operationsJson, JSON.stringify(batch));
});

test("replacement indices address the original array even when an earlier operation is removed or split", () => {
  const request = retry([environment, { type: "unsupported" }, { type: "setEnvironment", patch: { exposure: -1 } }]);
  const result = parseNativeArtifactEditResult(response({ replaceRejectedOperations: [
    { index: 1, operations: [] },
    { index: 2, operations: [{ type: "setEnvironment", patch: { exposure: 1 } }, { type: "setEnvironment", patch: { ambientIntensity: 0.25 } }] },
  ] }), request, "fixture");
  assert.equal(result.document.kind, "scene");
  assert.deepEqual(result.document.content.scene.environment, { ...createEmptyDocument().scene.environment, background: "#abcdef", exposure: 1, ambientIntensity: 0.25 });
});

test("sparse repair rejects whole rewrites, invalid indices, ambiguous replacements and expanded-budget overflow", () => {
  const request = retry([environment, { type: "unsupported" }]);
  const cases: unknown[] = [
    [environment], {}, { replaceRejectedOperations: [] }, { replaceRejectedOperations: null },
    replace(-1, []), replace(2, []), replace(0.5, []), replace(0, Array(129).fill(environment)),
    { replaceRejectedOperations: [{ index: "1", operations: [] }] },
    { replaceRejectedOperations: [{ index: 1, operations: null }] },
    { replaceRejectedOperations: [{ index: 1, operations: [], path: "__proto__" }] },
    { replaceRejectedOperations: [{ index: 1, operations: [] }], document: input.document },
    { replaceRejectedOperations: [{ index: 1, operations: [] }, { index: 1, operations: [] }] },
    { replaceRejectedOperations: [{ index: 1, operations: [] }, { index: 0, operations: [] }] },
    { replaceRejectedOperations: [{ index: 0, operations: [] }, { index: 1, operations: [] }] },
    replace(1, Array(128).fill(environment)),
  ];
  for (const raw of cases) assert.throws(() => parseNativeArtifactEditResult(response(raw), request, "fixture"), error => {
    assert.ok(invalid(error));
    assert.deepEqual(rejectedNativeArtifactEdit(error), request.rejectedEdit, "bad replacement syntax must retain the original batch for the next correction");
    return true;
  });
  const large = retry([{ payload: "x".repeat(100_000) }, environment]);
  assert.throws(() => parseNativeArtifactEditResult(response(replace(1, [{ payload: "y".repeat(1_000_000) }])), large, "fixture"), error => {
    assert.ok(invalid(error)); assert.deepEqual(rejectedNativeArtifactEdit(error), large.rejectedEdit); return true;
  });
});

test("malformed or omitted rejected proposals keep complete-batch correction and cannot enable sparse repair", () => {
  for (const rejectedEdit of [undefined, { omitted: true as const }, { operationsJson: "[invalid" }, { operationsJson: "{}" }, { operationsJson: "[]" }]) {
    const request = { ...input, ...(rejectedEdit === undefined ? {} : { rejectedEdit }) };
    const result = parseNativeArtifactEditResult(response([environment]), request, "fixture");
    assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.scene.environment.background, "#abcdef");
    assert.throws(() => parseNativeArtifactEditResult(response(replace(0, [environment])), request, "fixture"), invalid);
  }
});

test("a reconstructed batch is revalidated against selection, locked content and unsupported operations", () => {
  const id = "00000000-0000-4000-8000-000000000001", document = structuredClone(input.document);
  assert.equal(document.kind, "scene");
  document.content.scene.nodes[id] = { kind: "group", name: "Protected", parentId: null, order: 0, visible: true, locked: true, transform: identityTransform() };
  const selected = { ...input, document, editScope: { scope: "selection" as const, pageId: "", objectIds: [id] } };
  for (const forbidden of [environment, { type: "updateNode", id, patch: { name: "Changed locked object" } }, { type: "executeCode", source: "untrusted" }]) {
    const request = { ...selected, rejectedEdit: { operationsJson: JSON.stringify([forbidden, { type: "unsupported" }]) } };
    assert.throws(() => parseNativeArtifactEditResult(response(replace(1, [])), request, "fixture"), invalid);
    assert.equal(document.content.scene.nodes[id]!.name, "Protected");
  }
  document.content.scene.nodes[id]!.locked = false;
  const permitted = { ...selected, rejectedEdit: { operationsJson: JSON.stringify([environment, { type: "updateNode", id, patch: { name: "Selected correction" } }]) } };
  const result = parseNativeArtifactEditResult(response(replace(0, [])), permitted, "fixture");
  assert.equal(result.document.kind, "scene");
  assert.equal(result.document.content.scene.nodes[id]!.name, "Selected correction");
  assert.equal(document.content.scene.nodes[id]!.name, "Protected");
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} transports indexed repair and keeps the original factual source`, async () => {
  let calls = 0;
  const originalDocument = { ...input.document, name: "Original saved facts" };
  const request = { ...retry([environment, { type: "setEnvironment", patch: { exposure: -1 } }]), originalDocument };
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "https://model.example/v1", model: "fixture", protocol, timeoutMs: 2000,
    fetchImpl: (async (_url, init) => {
      calls++; const body = JSON.parse(String(init!.body));
      const prompt = protocol === "openai-responses" ? body.input : body.messages[1].content;
      const instructions = protocol === "openai-responses" ? body.instructions : body.messages[0].content;
      assert.match(instructions, /replaceRejectedOperations/);
      assert.match(instructions, /A generated or rejected candidate cannot corroborate its own claims/);
      assert.match(prompt, /Operation replacement mode is required/);
      assert.ok(prompt.includes(JSON.stringify(originalDocument)));
      const text = JSON.stringify(response(replace(1, [{ type: "setEnvironment", patch: { exposure: 1.2 } }])));
      return new Response(JSON.stringify(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] }), { status: 200 });
    }) as typeof fetch });
  const result = await provider.editNative(request);
  assert.equal(calls, 1); assert.equal(result.document.kind, "scene");
  assert.equal(result.document.content.scene.environment.background, "#abcdef");
  assert.equal(result.document.content.scene.environment.exposure, 1.2);
  assert.equal(request.originalDocument.name, "Original saved facts");
});

test("compiler failures retain the reconstructed operations instead of a patch without its base", () => {
  const request = retry([environment, { type: "unsupported" }]);
  const corrected = { type: "executeCode", source: "Private rejected source" };
  assert.throws(() => parseNativeArtifactEditResult(response(replace(1, [corrected])), request, "fixture"), error => {
    assert.ok(invalid(error));
    assert.deepEqual(rejectedNativeArtifactEdit(error), { operationsJson: JSON.stringify([environment, corrected]) });
    assert.doesNotMatch(JSON.stringify(error), /Private rejected source/);
    return true;
  });
});

test("repair mode is unavailable when its proposal cannot fit beside the complete pinned source", () => {
  const original = retry([environment, { type: "unsupported" }]);
  const smallPrompt = nativeArtifactEditPrompt({ ...input, originalDocument: input.document });
  const request = { ...original, originalDocument: { ...input.document, name: "x".repeat(699_600 - smallPrompt.length + input.document.name.length) } };
  const prompt = nativeArtifactEditPrompt(request);
  assert.ok(prompt.length <= 700_000);
  assert.ok(prompt.includes("previous rejected proposal was omitted"));
  assert.ok(prompt.includes(JSON.stringify(request.originalDocument)));
  const result = parseNativeArtifactEditResult(response([environment]), request, "fixture");
  assert.equal(result.document.kind, "scene");
  assert.equal(result.document.name, input.document.name);
  assert.throws(() => parseNativeArtifactEditResult(response(replace(1, [])), request, "fixture"), invalid);
});
