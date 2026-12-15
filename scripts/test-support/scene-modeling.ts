import { prepareNativeArtifactEditResult } from "../../packages/product-runtime/src/native-artifact-edit-provider.js";
import type { NativeGenerationInput } from "../../packages/product-runtime/src/native-artifact-generation.js";
import type { PrototypeGenerationProvider } from "../../packages/product-runtime/src/prototype-generation-provider.js";
import type { SceneModelingPlan } from "../../packages/product-runtime/src/scene-modeling-plan.js";

export const subject = "LACK 304.499.08";
export const reference = { title: "Controlled table specification", url: "https://catalog.example.com/table", excerpt: "One top and four legs. Assembled width 550 mm, height 450 mm, depth 550 mm." };
export const tableSearchReceipt = (status = "completed", url = reference.url, withCall = true) => ({ status: "completed", output: [
  ...(withCall ? [{ type: "web_search_call", status, action: { sources: [{ type: "url", url: reference.url }] } }] : []),
  { type: "message", role: "assistant", content: [{ type: "output_text", text: `${reference.excerpt} [1]`, annotations: [{ type: "url_citation", start_index: reference.excerpt.length + 1, end_index: reference.excerpt.length + 4, url, title: reference.title }] }] },
] });
export const tableInput: NativeGenerationInput = {
  kind: "scene", prototypeId: "research-table", now: "2026-12-15T01:00:00.000Z", intent: `先查官网，按实际尺寸制作“${subject}”白色边桌。`,
  stageResource: async () => { throw new Error("No uploads expected for boxes"); },
};
export const tablePlan: SceneModelingPlan = {
  purpose: "replica", appearance: "White matte table",
  parts: ["Top", "Leg"].map((name, index) => ({ name, count: index ? 4 : 1, phase: "structure", method: "primitive", placement: index ? "under the four corners" : "horizontal",
    material: "white", basis: "S1", support: "One top and four legs." })),
  dimensions: (["x", "y", "z"] as const).map((axis, index) => ({ part: "", frame: "", axis, value: index === 1 ? 450 : 550, unit: "mm", basis: "S1", support: reference.excerpt })),
  relations: [{ from: "Leg", to: "Top", kind: "touch", gapMm: 0, basis: "assumption", support: "legs support the top" }],
  assumptions: ["桌板厚度及腿宽暂取 50 mm，四腿接触面板"],
};
const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
export function box(index: number, name: string, size: number[], position: number[]) {
  return { type: "createNode", id: id(index), node: { kind: "primitive", name, parentId: null, order: index, visible: true, locked: false,
    transform: { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, materialId: id(10), geometry: { type: "box", width: size[0], height: size[1], depth: size[2] } },
    ...(index === 0 ? { material: { type: "standard", name: "White", baseColor: "#f4f3ef", roughness: 0.62, metalness: 0 } } : {}) };
}
export function tableBoxes(scale = 1) {
  const scaled = (values: number[]) => values.map(number => scale * number / 1_000);
  const parts = [box(0, "Top", scaled([550, 50, 550]), scaled([0, 425, 0]))];
  for (const side of [-1, 1]) for (const end of [-1, 1]) parts.push(box(parts.length, "Leg", scaled([50, 400, 50]), scaled([side * 246, 200, end * 246])));
  return parts;
}
export const tableOperations = (scale = 1) => [...tableBoxes(scale), { type: "createProductStage", objectIds: tableBoxes().map(item => item.id) }];
export const fixtureResponse = (operations: unknown[]) => ({ summary: "Controlled Scene test result", operationsJson: JSON.stringify(operations) });
export function tableProvider(overrides: Partial<PrototypeGenerationProvider> = {}): PrototypeGenerationProvider {
  return { id: "controlled-table", async generate() { throw new Error("Unexpected general artifact generation"); },
    async planScene(input) { return input.search === "complete" ? { action: "build", plan: tablePlan } : { action: "search", subject }; },
    async researchScene() { return [reference]; },
    async editNative(input) { return prepareNativeArtifactEditResult(fixtureResponse(tableOperations()), input, "controlled-table"); }, ...overrides };
}
