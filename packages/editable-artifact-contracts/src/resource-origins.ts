import type { PosterContent } from "@societas/poster-core";
import { createEmptySpaceDocument, validateDocument, type Environment, type AnySavedView } from "@societas/scene-core";
import type { EditableArtifactRevisionRecord, PosterArtifactDocument } from "./contracts.js";
import { ArtifactValidationError, plainRecord } from "./registry.js";

export interface SceneRenderRecipe {
  renderer: "canvas-scene/1";
  width: number;
  height: number;
  pixelRatio: 1;
  format: "image/png";
  helpers: false;
  transparent: false;
}
/** Recorded client rendering inputs, not an attestation of server-side rasterization. */
export interface SceneRenderResourceOrigin {
  kind: "scene-render";
  source: { artifactId: string; revisionId: string; contentHash: string };
  imageHash: string;
  viewId: string;
  camera: AnySavedView;
  environment: Environment;
  recipe: SceneRenderRecipe;
}
export type PosterResourceOrigins = Record<string, SceneRenderResourceOrigin>;
export const SCENE_RENDER_MAX_DIMENSION = 2048;
export const SCENE_RENDER_MAX_PIXELS = 2048 * 2048;

function exact(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) throw new ArtifactValidationError(path, "has missing or unexpected fields");
}
function text(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || [...value].some(character => character.charCodeAt(0) < 32)) throw new ArtifactValidationError(path, "must be a bounded identity");
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
export function assertSceneRenderRecipe(value: unknown): asserts value is SceneRenderRecipe {
  const recipe = plainRecord(value, "renderRecipe");
  exact(recipe, ["renderer", "width", "height", "pixelRatio", "format", "helpers", "transparent"], "renderRecipe");
  if (recipe["renderer"] !== "canvas-scene/1" || recipe["pixelRatio"] !== 1 || recipe["format"] !== "image/png" || recipe["helpers"] !== false || recipe["transparent"] !== false) throw new ArtifactValidationError("renderRecipe", "requires the supported fixed PNG renderer");
  const width = recipe["width"], height = recipe["height"];
  if (!Number.isInteger(width) || !Number.isInteger(height) || Number(width) < 64 || Number(height) < 64 || Number(width) > SCENE_RENDER_MAX_DIMENSION || Number(height) > SCENE_RENDER_MAX_DIMENSION || Number(width) * Number(height) > SCENE_RENDER_MAX_PIXELS) throw new ArtifactValidationError("renderRecipe", "exceeds the render dimensions or pixel budget");
}
export function assertPosterResourceOrigins(value: unknown, content: PosterContent): asserts value is PosterResourceOrigins {
  const origins = plainRecord(value, "resourceOrigins");
  if (Object.keys(origins).length > 512) throw new ArtifactValidationError("resourceOrigins", "exceeds the resource count budget");
  for (const [assetId, input] of Object.entries(origins)) {
    const path = `resourceOrigins.${assetId}`, origin = plainRecord(input, path);
    exact(origin, ["kind", "source", "imageHash", "viewId", "camera", "environment", "recipe"], path);
    if (origin["kind"] !== "scene-render") throw new ArtifactValidationError(path, "requires a supported origin kind");
    const source = plainRecord(origin["source"], `${path}.source`);
    exact(source, ["artifactId", "revisionId", "contentHash"], `${path}.source`);
    for (const key of ["artifactId", "revisionId", "contentHash"]) text(source[key], `${path}.source.${key}`);
    text(origin["viewId"], `${path}.viewId`);
    assertSceneRenderRecipe(origin["recipe"]);
    const resource = Object.hasOwn(content.resources, assetId) ? content.resources[assetId] : undefined;
    const asset = Object.hasOwn(content.scene.assets, assetId) ? content.scene.assets[assetId] : undefined;
    if (!resource || !asset || resource.mediaType !== "image/png" || origin["imageHash"] !== resource.hash || asset.width !== origin["recipe"].width || asset.height !== origin["recipe"].height) throw new ArtifactValidationError(path, "must bind the exact PNG resource and pixel dimensions");
    const probe = createEmptySpaceDocument();
    probe.scene.views = { default: origin["camera"] as AnySavedView }; probe.scene.environment = origin["environment"] as Environment;
    validateDocument(probe);
  }
}

/** The host binds resolve to the authenticated project; a content hash is never authorization. */
export async function validatePosterResourceOriginSources(document: PosterArtifactDocument, resolve: (source: { artifactId: string; revisionId: string }) => Promise<EditableArtifactRevisionRecord>): Promise<void> {
  if (document.resourceOrigins === undefined) return;
  assertPosterResourceOrigins(document.resourceOrigins, document.content);
  const revisions = new Map<string, EditableArtifactRevisionRecord>();
  for (const origin of Object.values(document.resourceOrigins)) {
    const key = JSON.stringify([origin.source.artifactId, origin.source.revisionId]);
    let revision = revisions.get(key);
    if (!revision) { revision = await resolve({ artifactId: origin.source.artifactId, revisionId: origin.source.revisionId }); revisions.set(key, revision); }
    if (revision.artifactId !== origin.source.artifactId || revision.revisionId !== origin.source.revisionId || revision.contentHash !== origin.source.contentHash || revision.document.kind !== "scene" || revision.document.prototypeId !== origin.source.artifactId) throw new ArtifactValidationError("resourceOrigins.source", "does not match the authorized Scene revision");
    const saved = revision.document.content.scene;
    if (!Object.hasOwn(saved.views, origin.viewId) || canonical(saved.views[origin.viewId]) !== canonical(origin.camera) || canonical(saved.environment) !== canonical(origin.environment)) throw new ArtifactValidationError("resourceOrigins", "camera and environment must match the specified saved Scene view");
  }
}
