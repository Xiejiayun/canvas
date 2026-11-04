import type { ArtifactResourceRef } from "@societas/blob-store-contracts";

/** Offline storage descriptor fixture; it does not grant any real resource access. */
export function resourceFixture(rawHash: string, sizeBytes: number): ArtifactResourceRef {
  return { kind: "canvas-resource", hash: `sha256:${rawHash}`, mediaType: "model/gltf-binary", sizeBytes };
}

/** Checks the adapted descriptor in offline fixtures; it does not authorize reads. */
export function isResourceFixture(value: unknown): value is ArtifactResourceRef {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "canvas-resource" && "hash" in value && typeof value.hash === "string" && /^sha256:[0-9a-f]{64}$/.test(value.hash) && "mediaType" in value && value.mediaType === "model/gltf-binary" && "sizeBytes" in value && Number.isSafeInteger(value.sizeBytes);
}
