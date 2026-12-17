import type { NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { parseGlb, SCENE_LIMITS, verifyAssetBytes, type SceneAsset } from "@societas/scene-core";
import { GenerationFailure, generationErrorMetadata, type GenerationFailureDiagnostic } from "./generation-failure.js";
import type { SceneModelOperationInput } from "./scene-quality-generation.js";

export const MAX_SCENE_APPEARANCE_CONTEXT = 32_000;
interface AppearanceInput {
  document: NativeArtifactDocument;
  originalDocument?: NativeArtifactDocument | null;
  readResource?: SceneModelOperationInput["readResource"];
  signal?: AbortSignal;
  diagnosticProvider?: GenerationFailureDiagnostic["provider"];
}
interface GlbMaterial {
  pbrMetallicRoughness?: {
    baseColorFactor?: number[]; roughnessFactor?: number; metallicFactor?: number;
    baseColorTexture?: unknown; metallicRoughnessTexture?: unknown;
  };
  normalTexture?: unknown;
}
const srgbHex = (linear: number[]): string => "#" + linear.slice(0, 3).map(value =>
  Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0")).join("");

function readWithAbort(operation: () => Promise<Uint8Array>, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal === undefined) return operation();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    // The host reader need not support cancellation. Observe its eventual result
    // without keeping the model request or its cancellation listener alive.
    void Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); }).then(
      bytes => { signal.removeEventListener("abort", abort); resolve(bytes); },
      error => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}

/** Only called after the resource bytes and all imported metadata have been verified. */
function materialFacts(asset: SceneAsset, bytes: Uint8Array) {
  const { json } = parseGlb(bytes);
  const meshes = (json["meshes"] ?? []) as { primitives: { material?: number }[] }[];
  const materials = (json["materials"] ?? []) as GlbMaterial[];
  const nodes = asset.metadata.nodes.filter(node => node.meshIndex !== undefined).map(node => ({
    sourceNodeIndex: node.nodeIndex,
    primitiveMaterials: meshes[node.meshIndex!]!.primitives.map(primitive => primitive.material ?? null),
  }));
  const used = [...new Set(nodes.flatMap(node => node.primitiveMaterials))];
  return { nodes, materials: used.map(index => {
    const material = index === null ? {} : materials[index]!, pbr = material.pbrMetallicRoughness ?? {};
    const baseColorFactor = pbr.baseColorFactor ?? [1, 1, 1, 1];
    return { index, baseColorFactor, baseColorSrgb: srgbHex(baseColorFactor),
      roughness: pbr.roughnessFactor ?? 1, metalness: pbr.metallicFactor ?? 1,
      textures: { baseColor: pbr.baseColorTexture !== undefined, metallicRoughness: pbr.metallicRoughnessTexture !== undefined, normal: material.normalTexture !== undefined } };
  }) };
}

/** Resource access is supplied by the host; a content hash alone grants no read permission. */
export async function nativeSceneAppearanceContext(input: AppearanceInput): Promise<string> {
  if (input.document.kind !== "scene") return "";
  const sources = [{ role: "pinned", document: input.document },
    ...(input.originalDocument?.kind === "scene" ? [{ role: "original", document: input.originalDocument }] : [])];
  if (sources.every(source => Object.keys(source.document.content.scene.assets).length === 0)) return "";
  const records: object[] = [], cache = new Map<string, Uint8Array>();
  let bytesRead = 0, omittedAssets = 0, contextFull = false;
  for (const { role, document } of sources) for (const [assetId, asset] of Object.entries(document.content.scene.assets)) {
    input.signal?.throwIfAborted();
    let record: object;
    if (asset.blob === null || input.readResource === undefined) {
      record = { role, assetId, status: asset.blob === null ? "not-stored" : "authorized-reader-unavailable" };
    } else {
      try {
        if (asset.blob.hash !== `sha256:${asset.sha256}` || asset.blob.sizeBytes !== asset.byteLength || asset.blob.mediaType !== "model/gltf-binary") throw new Error("Asset binding differs");
        let bytes = cache.get(asset.sha256);
        if (bytes === undefined) {
          if (contextFull || bytesRead + asset.byteLength > 2 * SCENE_LIMITS.assetBytes) {
            omittedAssets++;
            continue;
          }
          bytesRead += asset.byteLength;
          const resource = structuredClone(asset.blob), reader = input.readResource;
          const read = await readWithAbort(() => reader(resource), input.signal);
          input.signal?.throwIfAborted();
          if (read.byteLength !== asset.byteLength) throw new Error("Asset length differs");
          bytes = Uint8Array.from(read); cache.set(asset.sha256, bytes);
        }
        await verifyAssetBytes(asset, bytes);
        input.signal?.throwIfAborted();
        if (contextFull) {
          omittedAssets++;
          continue;
        }
        record = { role, assetId, sha256: asset.sha256, status: "verified", ...materialFacts(asset, bytes) };
      } catch (error) {
        input.signal?.throwIfAborted();
        if (error instanceof GenerationFailure) throw error;
        throw new GenerationFailure("generation_native_resource_unavailable", {
          provider: input.diagnosticProvider ?? "openai-compatible",
          stage: "request",
          operation: "native_appearance_read",
          ...generationErrorMetadata(error),
        });
      }
    }
    // Omit whole records explicitly instead of truncating JSON or inventing defaults
    // for a material that was not read. Reserve space for the envelope and count.
    if (!contextFull && JSON.stringify([...records, record]).length <= MAX_SCENE_APPEARANCE_CONTEXT - 128) records.push(record);
    else { contextFull = true; omittedAssets++; }
  }
  return JSON.stringify({ assets: records, omittedAssets });
}
