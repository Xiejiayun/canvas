import { applyNativeArtifactEditOperations } from "../../packages/editable-artifact-contracts/src/index.js";
import type { NativeArtifactEditInput, NativeArtifactEditResult } from "../../packages/product-runtime/src/native-artifact-edit-provider.js";
import type { SceneModelingPlan } from "../../packages/product-runtime/src/scene-modeling-plan.js";

export const floorPlanFixture: SceneModelingPlan = {
  purpose: "concept", appearance: "Controlled open floor plan with oak floor and plaster wall",
  parts: [
    { name: "200m² floor", count: 1, phase: "structure", method: "primitive", placement: "20 × 0.2 × 10 m, top at Y=0", material: "Oak", basis: "assumption", support: "Rectangular plan" },
    { name: "Wall", count: 1, phase: "structure", method: "primitive", placement: "20 × 2.8 × 0.2 m centered on the rear edge", material: "Plaster", basis: "assumption", support: "Cutaway wall" },
  ],
  dimensions: (["x", "y", "z"] as const).map((axis, index) => ({ part: "", frame: "", axis, value: [20, 3, 10.1][index]!, unit: "m", basis: "assumption", support: "Includes the slab and rear overhang" })),
  relations: [{ from: "Wall", to: "200m² floor", kind: "touch", gapMm: 0, basis: "assumption", support: "Wall stands on slab" }],
  assumptions: ["示意户型：20 × 10 m 楼板，板厚 0.2 m，后墙高 2.8 m，向外伸出 0.1 m"],
};

/** Controlled model fixture; exercises the real native operation validators. */
export function nativeGenerationFixture(input: NativeArtifactEditInput): NativeArtifactEditResult {
  return { document: applyNativeArtifactEditOperations(input.document, nativeGenerationOperations(input.document.kind), input.editScope, input.now), providerId: "native-generation-fixture", summary: "Created native content with a controlled model." };
}
export function nativeGenerationOperations(kind: "scene" | "poster"): unknown[] {
  const headlineText = "秋日艺术展";
  const headlineStyle = { fontId: "noto-bold", fontSize: 96, fill: "#FFF3D6", letterSpacing: 0, italic: false, underline: false, strikethrough: false };
  return kind === "scene" ? [
    { type: "createNode", id: "44444444-4444-4444-8444-444444444444", node: { kind: "primitive", name: "200m² floor", parentId: null, order: 0, visible: true, locked: false,
      transform: { position: [0, -0.1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, geometry: { type: "box", width: 20, height: 0.2, depth: 10 }, materialId: "22222222-2222-4222-8222-222222222222" },
      material: { name: "Oak", type: "standard", baseColor: "#B59675", roughness: 0.8, metalness: 0 } },
    { type: "createNode", id: "11111111-1111-4111-8111-111111111111", node: { kind: "primitive", name: "Wall", parentId: null, order: 1, visible: true, locked: false,
      transform: { position: [0, 1.4, -5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, geometry: { type: "box", width: 20, height: 2.8, depth: 0.2 }, materialId: "33333333-3333-4333-8333-333333333333" },
      material: { name: "Plaster", type: "standard", baseColor: "#E8E2D9", roughness: 0.8, metalness: 0 } },
    { type: "saveView", id: "default", view: { name: "Overview", projection: "perspective", position: [18, 20, 22], target: [0, 0, 0], fovDegrees: 45 } },
  ] : [
    { type: "setBackground", pageId: "page-1", background: "#102C29" },
    { type: "addElement", pageId: "page-1", elementId: "headline", element: { type: "text", name: "Headline", text: headlineText, transform: [1, 0, 0, 1, 80, 120], width: 920, height: 240, opacity: 1, locked: false, hidden: false, blendMode: "normal",
      defaultStyle: headlineStyle, runs: [{ start: 0, end: headlineText.length, style: headlineStyle }], paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.15 }, flow: { kind: "box" } } },
    { type: "addElement", pageId: "page-1", elementId: "artwork", element: { type: "shape", name: "Artwork", transform: [1, 0, 0, 1, 180, 500], width: 720, height: 720, opacity: 1, locked: false, hidden: false, blendMode: "normal",
      kind: "ellipse", fill: "#DE9A4A", stroke: "#DE9A4A", strokeWidth: 0, cornerRadius: 0 } },
  ];
}
