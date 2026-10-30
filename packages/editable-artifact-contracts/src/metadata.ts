import type { ArtifactClientCapabilities, ArtifactKind } from "./contracts.js";

/** Lightweight browser entry point: importing metadata never loads domain engines. */
export const ARTIFACT_METADATA = Object.freeze({
  ui: { label: "App", boardElementType: "ui", schemaVersion: 1 },
  html: { label: "App", boardElementType: "ui", schemaVersion: 1 },
  diagram: { label: "Diagram", boardElementType: "diagram", schemaVersion: 1 },
  blank: { label: "Blank", boardElementType: "ui", schemaVersion: 1 },
  poster: { label: "Poster", boardElementType: "poster", schemaVersion: 1 },
  scene: { label: "Scene", boardElementType: "model3d", schemaVersion: 1 },
} as const);

export const ARTIFACT_KINDS = Object.freeze(Object.keys(ARTIFACT_METADATA) as ArtifactKind[]);
export const ARTIFACT_CLIENT_CAPABILITIES: ArtifactClientCapabilities = Object.freeze({
  protocolVersion: 1,
  documentVersions: Object.freeze(Object.fromEntries(ARTIFACT_KINDS.map(kind => [kind, Object.freeze([1])]))),
});

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && Object.hasOwn(ARTIFACT_METADATA, value);
}
