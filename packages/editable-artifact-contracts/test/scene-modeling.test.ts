import assert from "node:assert/strict";
import test from "node:test";
import { applyOperations, createEmptyDocument, createEmptySpaceDocument, identityTransform, validateDocument, type ParameterExpression, type SceneOperation, type SpaceDocument } from "@societas/scene-core";
import { ARTIFACT_CLIENT_CAPABILITIES, ArtifactUpgradeRequiredError, assertArtifactClientCanWrite, readArtifactDocument, type SceneArtifactDocument } from "../src/index.js";
import { applyNativeArtifactEditOperations, validateScopedNativeArtifactEdit } from "../src/native-artifact-edits.js";

const now = "2026-11-04T00:00:00.000Z";
const id = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`;
const literal = (value: number): ParameterExpression => [{ type: "literal", value, unit: "mm" }];
function fixture(): SceneArtifactDocument & { content: SpaceDocument } {
  const content = createEmptySpaceDocument();
  content.scene.parameters[id(1)] = { name: "width", expression: literal(40) };
  content.scene.materials[id(2)] = { name: "Steel", type: "standard", baseColor: "#777777", roughness: .5, metalness: .2 };
  for (const nodeId of [id(3), id(4)]) content.scene.nodes[nodeId] = { kind: "parametric-box", name: nodeId, parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(),
    dimensions: { width: [{ type: "parameter", id: id(1) }], height: literal(20), depth: literal(10) }, materialId: id(2) };
  validateDocument(content);
  return { schemaVersion: 1, kind: "scene", prototypeId: "model", name: "Model", createdAt: now, updatedAt: now, content };
}
const selection = (...objectIds: string[]) => ({ scope: "selection" as const, pageId: "", objectIds });
const width = (value: number): SceneOperation => ({ type: "setParameter", id: id(1), parameter: { name: "width", expression: literal(value) } });

test("Scene v10 admission preserves source data and requires explicit client content capabilities", () => {
  const document = fixture(), oldClient = { protocolVersion: 1, documentVersions: { scene: [1] } };
  assert.deepEqual(readArtifactDocument(JSON.parse(JSON.stringify(document))), { status: "supported", document });
  assertArtifactClientCanWrite(oldClient, [{ ...document, content: createEmptyDocument() }]);
  assert.throws(() => assertArtifactClientCanWrite(oldClient, [document]), error => error instanceof ArtifactUpgradeRequiredError && error.kind === "scene-content" && error.schemaVersion === 10);
  assertArtifactClientCanWrite(ARTIFACT_CLIENT_CAPABILITIES, [document]);
  for (const versions of [[10, 10], [0], [1.5], "10"]) assert.throws(() => assertArtifactClientCanWrite({ ...oldClient, sceneContentVersions: versions }, [document]));
  assert.throws(() => assertArtifactClientCanWrite({ ...oldClient, sceneContentVersions: [1, 9] }, [document]), ArtifactUpgradeRequiredError);
});

test("Scene shared source authorization includes hidden consumers and no-op source writes", () => {
  const base = fixture(), before = structuredClone(base); base.content.scene.nodes[id(4)]!.visible = false;
  for (const value of [40, 60]) assert.throws(() => applyNativeArtifactEditOperations(base, [width(value)], selection(id(3)), now), /unselected/);
  const edited = { ...base, content: applyOperations(base.content, [width(60)]).document };
  assert.throws(() => validateScopedNativeArtifactEdit(base, edited, selection(id(3))), /unselected/);
  const all = applyNativeArtifactEditOperations(base, [width(60)], selection(id(3), id(4)), now);
  assert.equal(all.kind, "scene"); if (all.kind !== "scene") throw new Error("Scene edit required");
  assert.equal(all.content.version, 10);
  assert.equal((all.content as SpaceDocument).scene.parameters[id(1)]!.expression[0]!.type, "literal");
  assert.deepEqual(base.content.scene.parameters, before.content.scene.parameters, "rejected and accepted batches keep the immutable baseline");
});

test("selection cannot retarget or recolor shared component sources through hidden nodes", () => {
  const base = fixture();
  base.content.scene.nodes[id(3)]!.visible = false;
  base.content.scene.components[id(5)] = { name: "Bracket", nodeIds: [id(3)] };
  base.content.scene.nodes[id(4)] = { kind: "component-instance", name: "Bracket instance", parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), definitionId: id(5) };
  validateDocument(base.content);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "setMaterial", ids: [id(3)], patch: { baseColor: "#ff0000" } }], selection(id(3)), now), /unselected/);
  assert.throws(() => applyNativeArtifactEditOperations(base, [width(60)], selection(id(3)), now), /unselected/);
  const changed = { ...base, content: applyOperations(base.content, [width(60)]).document };
  assert.throws(() => validateScopedNativeArtifactEdit(base, changed, selection(id(3))), /unselected/);
  const local = applyNativeArtifactEditOperations(base, [{ type: "setMaterial", ids: [id(4)], patch: { baseColor: "#ff0000" } }], selection(id(4)), now);
  assert.equal(local.kind, "scene"); if (local.kind !== "scene") throw new Error("Scene edit required");
  assert.deepEqual(local.content.scene.nodes[id(3)], base.content.scene.nodes[id(3)]);
});

test("joint and frame edits cannot move an unselected assembly and source renames need consumers", () => {
  const base = fixture(); delete base.content.scene.nodes[id(4)];
  base.content.scene.nodes[id(3)]!.visible = false;
  base.content.scene.components[id(5)] = { name: "Bracket", nodeIds: [id(3)] };
  for (const instanceId of [id(6), id(7)]) base.content.scene.nodes[instanceId] = { kind: "component-instance", name: instanceId, parentId: null, order: 0, visible: true, locked: false, transform: identityTransform(), definitionId: id(5) };
  base.content.scene.componentFrames[id(8)] = { name: "Axis", definitionId: id(5), origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  base.content.scene.fixedInstances = [id(6)];
  base.content.scene.joints[id(9)] = { type: "prismatic", name: "Slide", parent: { instanceId: id(6), frameId: id(8) }, child: { instanceId: id(7), frameId: id(8) }, q: 0, min: 0, max: .1 };
  validateDocument(base.content);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "setJointPosition", id: id(9), q: .01 }], selection(id(6)), now), /unselected/);
  const changed = { ...base, content: applyOperations(base.content, [{ type: "setJointPosition", id: id(9), q: .01 }]).document };
  assert.throws(() => validateScopedNativeArtifactEdit(base, changed, selection(id(6))), /unselected/);
  base.content.scene.parameters[id(10)] = { name: "unused", expression: literal(3) };
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "setParameter", id: id(10), parameter: { name: "changed", expression: literal(3) } }], selection(id(3)), now), /unconsumed/);
});

test("model edits cannot unlock, import assets or overwrite spatial view metadata", () => {
  const base = fixture(); base.content.scene.nodes[id(3)]!.locked = true;
  const scope = { scope: "document" as const, pageId: "", objectIds: [] };
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "updateNode", id: id(3), patch: { locked: false } }], scope, now), /Unlock/);
  assert.throws(() => applyNativeArtifactEditOperations(base, [{ type: "setClearanceZone", id: id(4), enabled: true }], scope, now), /editor/);
});
