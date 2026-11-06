import { applyOperations, compileQualityAsset, createAssetImport, createEmptyDocument, parseGlb } from "@societas/scene-core";
import { validateEditableArtifactDocument } from "@societas/editable-artifact-contracts";
import type { NativeArtifactEditInput } from "../../src/native-artifact-edit-provider.js";

export async function sceneAppearanceFixture(textured = true) {
  const compiled = compileQualityAsset({ name: "Preserved speaker", parts: [
    { key: "fabric", geometry: { type: "rounded-box", size: [.1, .2, .01], radius: .002 }, material: { preset: textured ? "linen" : "plastic", baseColor: "#303332", roughness: .96 } },
    { key: "rim", geometry: { type: "rounded-box", size: [.12, .22, .02], radius: .003 }, material: { preset: "plastic", baseColor: "#ab8640", roughness: .25, metalness: .8 } },
  ] });
  // Keep a multi-primitive mesh so one node cannot be mistaken for one material.
  const { json, binary } = parseGlb(compiled.bytes);
  const meshes = json["meshes"] as { primitives: { material: number }[] }[];
  meshes[0]!.primitives.push({ ...meshes[0]!.primitives[0]!, material: 1 });
  const encoded = new TextEncoder().encode(JSON.stringify(json)), jsonLength = Math.ceil(encoded.length / 4) * 4;
  const bytes = new Uint8Array(28 + jsonLength + binary.length), header = new DataView(bytes.buffer);
  header.setUint32(0, 0x46546c67, true); header.setUint32(4, 2, true); header.setUint32(8, bytes.length, true);
  header.setUint32(12, jsonLength, true); header.setUint32(16, 0x4e4f534a, true);
  bytes.fill(32, 20, 20 + jsonLength); bytes.set(encoded, 20);
  header.setUint32(20 + jsonLength, binary.length, true); header.setUint32(24 + jsonLength, 0x004e4942, true); bytes.set(binary, 28 + jsonLength);
  const imported = await createAssetImport(bytes, "Preserved speaker");
  const resource = { kind: "canvas-resource" as const, hash: `sha256:${imported.operation.asset.sha256}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
  imported.operation.asset.blob = resource;
  const now = "2026-11-05T00:00:00.000Z";
  const document = { schemaVersion: 1 as const, kind: "scene" as const, prototypeId: "appearance", name: "Appearance", createdAt: now, updatedAt: now,
    content: applyOperations(createEmptyDocument(), [imported.operation]).document };
  validateEditableArtifactDocument(document);
  const nodeId = Object.entries(document.content.scene.nodes).find(([, node]) => node.kind === "asset-node" && node.sourceNodeIndex === 1)![0];
  const input: NativeArtifactEditInput = { document, intent: "Move the grille behind its rim and preserve the existing palette", now, editScope: { scope: "document", pageId: "", objectIds: [] }, readResource: async () => bytes };
  return { input, document, bytes, resource, assetId: imported.assetId, nodeId };
}
