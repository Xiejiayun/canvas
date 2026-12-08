/**
 * Browser-safe lightweight entry point for @societas/editable-artifact-contracts.
 * NEVER imports @societas/poster-core, @societas/scene-core, or @societas/prototype-artifacts runtime code.
 */
export type * from "./contracts.js";
export type * from "./artifact-library.js";
export type {
  PlacementMutationTarget,
  PlacementSource,
  NewPlacement,
  PlacementPatch,
  PlacementMutation,
  PlacementMutationResult,
  ArtifactPlacementMutation,
  ArtifactPlacementMutationResult,
} from "./placement-mutations.js";
export type {
  NativeArtifactEditScope,
  NativeArtifactCandidatePayload,
} from "./native-artifact-edits.js";
export type {
  SceneRenderRecipe,
  SceneRenderResourceOrigin,
  PosterResourceOrigins,
} from "./resource-origins.js";

export * from "./metadata.js";
export { ArtifactValidationError, plainRecord } from "./validation-primitives.js";
export { assertJson, assertNativeEnvelope, readBrowserArtifactDocument } from "./envelope-read.js";
export { parseNativeArtifactEditScope, validateNativeEditScopeForDocument } from "./edit-scope.js";
export {
  ARTIFACT_RESOURCE_MAX_BYTES,
  ARTIFACT_RESOURCE_MEDIA_TYPES,
  parseArtifactResourceContext,
  parseArtifactResourceBindings,
  parseArtifactResourceUpload,
  collectNativeResourceRefs,
  type NativeArtifactDocument,
  type ArtifactResourceContext,
  type ArtifactResourceBinding,
  type ArtifactResourceUpload,
  type ArtifactResourceUploadResult,
  type ArtifactDraftCheckpoint,
  type ArtifactDraftCheckpointResult,
  type ArtifactDraftRead,
} from "./resource-bindings.js";
export * from "./native-exports.js";
export * from "./saved-user-review.js";
export * from "./app-user-review.js";
export * from "./native-user-review.js";
