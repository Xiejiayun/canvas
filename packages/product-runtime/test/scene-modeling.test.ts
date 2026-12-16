import assert from "node:assert/strict";
import test from "node:test";
import { createEmptySpaceDocument, identityTransform, type SceneOperation } from "@societas/scene-core";
import { emptyNativeGenerationDocument, generateNativeArtifact, validateNativeGeneration } from "../src/native-artifact-generation.js";
import { nativeArtifactEditPrompt, parseNativeArtifactEditResult, prepareNativeArtifactEditResult } from "../src/native-artifact-edit-provider.js";
import { requestsSceneSourceModeling } from "../src/scene-modeling.js";
import { nativeKindForIntent } from "@societas/editable-artifact-contracts/metadata";

const now = "2026-11-04T00:00:00.000Z";
const id = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`;
const base = { kind: "scene" as const, prototypeId: "model", intent: "Create a parametric CAD bracket", now };
const scope = { scope: "document" as const, pageId: "", objectIds: [] };
const operations: SceneOperation[] = [
  { type: "setParameter", id: id(1), parameter: { name: "width", expression: [{ type: "literal", value: 40, unit: "mm" }] } },
  { type: "createNode", id: id(2), node: { kind: "parametric-box", name: "Bracket", parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(),
    dimensions: { width: [{ type: "parameter", id: id(1) }], height: [{ type: "literal", value: 20, unit: "mm" }], depth: [{ type: "literal", value: 10, unit: "mm" }] }, materialId: id(3) },
    material: { name: "Steel", type: "standard", baseColor: "#777777", roughness: .4, metalness: .7 } },
];

test("CAD generation chooses v10 before inference while simple scenes keep v1", () => {
  for (const intent of ["参数化建模支架", "Create a CAD bracket", "3D floor plan", "旋转体与布尔运算", "Add an assembly joint", "Create a 3D living room interior", "Design a modern office workstation room", "Architectural building cutout"]) assert.equal(requestsSceneSourceModeling(intent), true);
  for (const intent of ["Simple sphere", "Create a scene with two boxes"]) assert.equal(requestsSceneSourceModeling(intent), false);
  const advanced = emptyNativeGenerationDocument(base); assert.equal(advanced.kind, "scene"); assert.equal(advanced.content.version, 10);
  const legacy = emptyNativeGenerationDocument({ ...base, intent: "Simple sphere" }); assert.equal(legacy.kind, "scene"); assert.equal(legacy.content.version, 1);
  const prompt = nativeArtifactEditPrompt({ document: advanced, editScope: scope, intent: base.intent, now });
  assert.match(prompt, /"const":"setParameter"/); assert.match(prompt, /"const":"setRevoluteJoint"/); assert.doesNotMatch(prompt, /"const":"importAsset"/);
  assert.doesNotMatch(prompt, /"const":"setClearanceZone"/);
  assert.doesNotMatch(nativeArtifactEditPrompt({ document: legacy, editScope: scope, intent: "Recolor", now }), /"const":"setParameter"/);
});

test("native intent routing recognizes engineering models without taking ordinary sketches or Apps", () => {
  for (const intent of ["参数化支架", "机械装配", "空间建模", "Create a parametric bracket", "Create a mechanical assembly", "Create a mechanism model", "3D floor plan"]) assert.equal(nativeKindForIntent(intent), "scene");
  for (const intent of ["Draw a sketch", "画一张概念草图", "Design a parametric model dashboard", "Build a CAD website", "Explain assembly instructions"]) assert.equal(nativeKindForIntent(intent), undefined);
  assert.equal(nativeKindForIntent("Create a 3D poster"), "poster");
});

test("profile authoring produces editable sources without uploads or a format change to existing scenes", async () => {
  const intent = "Create a hollow tube", advanced = emptyNativeGenerationDocument({ ...base, intent });
  assert.equal(advanced.kind, "scene"); assert.equal(advanced.content.version, 10);
  const input = { document: advanced, editScope: scope, intent, now };
  assert.match(nativeArtifactEditPrompt(input), /createProfileSolid/);
  const recipe = { type: "createProfileSolid", alias: "tube", name: "Tube", height: 0.6, profile: { type: "ring", radius: 0.3, boreRadius: 0.2 } };
  const raw = { summary: "Open tube", operationsJson: JSON.stringify([recipe, { type: "setMaterial", ids: ["$tube"], patch: { baseColor: "#223344" } }]) };
  const result = await prepareNativeArtifactEditResult(raw, input, "controlled-fixture");
  assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.version, 10);
  const content = result.document.content, node = Object.values(content.scene.nodes)[0]!;
  assert.equal(node.kind, "extrusion"); assert.equal(content.scene.sketches[node.sketchId]!.holes.length, 1);
  assert.equal(content.scene.materials[node.materialId]!.baseColor, "#223344"); assert.deepEqual(result.generatedResources, []);
  assert.deepEqual(validateNativeGeneration(result.document, base), result.document);
  const legacy = { ...input, document: emptyNativeGenerationDocument({ ...base, intent: "A sphere" }) };
  assert.doesNotMatch(nativeArtifactEditPrompt(legacy), /createProfileSolid/);
  await assert.rejects(prepareNativeArtifactEditResult(raw, legacy, "controlled-fixture"));
});

test("native generation and validation accept editable parametric and component geometry", async () => {
  const result = await generateNativeArtifact({ id: "controlled-fixture", async generate() { throw new Error("must use native operations"); }, async editNative(input) {
    assert.equal(input.document.kind, "scene"); assert.equal(input.document.content.version, 10);
    return parseNativeArtifactEditResult({ summary: "Created a parametric bracket", operationsJson: JSON.stringify(operations) }, input, "controlled-fixture");
  } }, base);
  assert.equal(result.document.kind, "scene"); assert.equal(result.document.content.version, 10);
  assert.deepEqual(validateNativeGeneration(result.document, base), result.document);
  const content = createEmptySpaceDocument();
  Object.assign(content.scene, result.document.content.scene);
  content.scene.nodes[id(2)]!.visible = false;
  content.scene.components[id(4)] = { name: "Bracket", nodeIds: [id(2)] };
  content.scene.nodes[id(5)] = { kind: "component-instance", name: "Instance", parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), definitionId: id(4) };
  const composed = { ...result.document, content };
  assert.deepEqual(validateNativeGeneration(composed, base), composed);
  content.scene.nodes[id(5)]!.visible = false;
  assert.throws(() => validateNativeGeneration(composed, base), /visible geometry/);
});
