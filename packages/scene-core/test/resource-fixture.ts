import type { ArtifactResourceRef } from "@societas/blob-store-contracts";

/** Offline storage descriptor fixture; it does not grant any real resource access. */
export function resourceFixture(rawHash: string, sizeBytes: number): ArtifactResourceRef {
  return { kind: "canvas-resource", hash: `sha256:${rawHash}`, mediaType: "model/gltf-binary", sizeBytes };
}
