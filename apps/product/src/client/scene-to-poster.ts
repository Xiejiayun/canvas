import { builtinFontsForVersion, createPosterPage, elementBaseV4, fullCrop, initialPosterScene, materializePosterContent } from "@societas/poster-core";
import { assertSceneRenderRecipe, validateEditableArtifactDocument, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type EditableArtifactRevisionRecord, type NewPlacement, type PosterArtifactDocument, type SceneRenderRecipe } from "@societas/editable-artifact-contracts";
import { nextClientId } from "./client-id";
import type { NativeArtifactPort } from "./native-artifact-api";
import { withNativeRenderTurn } from "./native-thumbnail-cache";

export interface SceneToPosterOptions {
  source: EditableArtifactRevisionRecord;
  placement: NewPlacement;
  port: NativeArtifactPort;
  viewId?: string;
  width?: number;
  height?: number;
  signal?: AbortSignal;
}
export interface SceneToPosterAttempt { run(): Promise<ArtifactPlacementMutationResult> }
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

/** One UI attempt owns its fixed source, raster bytes and mutation identity across transport retries. */
export function createSceneToPosterAttempt(options: SceneToPosterOptions): SceneToPosterAttempt {
  const source = structuredClone(options.source), placement = structuredClone(options.placement);
  validateEditableArtifactDocument(source.document);
  if (source.document.kind !== "scene" || source.document.prototypeId !== source.artifactId) throw new Error("请选择一个已保存的 Scene 版本。");
  const scene = source.document, viewId = options.viewId ?? "default";
  if (!Object.hasOwn(scene.content.scene.views, viewId)) throw new Error("指定的已保存视角不存在。");
  const recipe: SceneRenderRecipe = { renderer: "canvas-scene/1", width: options.width ?? 1600, height: options.height ?? 1200, pixelRatio: 1, format: "image/png", helpers: false, transparent: false };
  assertSceneRenderRecipe(recipe);
  const artifactId = nextClientId("poster"), uploadId = nextClientId("scene-png"), mutationId = nextClientId("scene-to-poster"), assetId = "scene-render", layerId = "scene-image";
  const timestamp = new Date().toISOString();
  let prepared: { bytes: Uint8Array; document: PosterArtifactDocument; mutation: Extract<ArtifactPlacementMutation, { operation: "create" }> } | undefined;
  let staged = false, receipt: ArtifactPlacementMutationResult | undefined, pending: Promise<ArtifactPlacementMutationResult> | undefined;
  async function run(): Promise<ArtifactPlacementMutationResult> {
    if (receipt) return receipt;
    options.signal?.throwIfAborted();
    if (!prepared) {
      const bytes = await withNativeRenderTurn(async () => {
        options.signal?.throwIfAborted();
        const { renderSceneSnapshot } = await import("@societas/scene-editor/snapshot");
        return renderSceneSnapshot(scene.content, resource => options.port.read(resource, { kind: "revision", artifactId: source.artifactId, revisionId: source.revisionId }), { width: recipe.width, height: recipe.height, viewId, ...(options.signal === undefined ? {} : { signal: options.signal }) });
      });
      options.signal?.throwIfAborted();
      const poster = initialPosterScene(4);
      poster.fonts = structuredClone(builtinFontsForVersion(4));
      poster.pageSize = { width: recipe.width, height: recipe.height };
      poster.pages["page-1"] = createPosterPage(4, { name: scene.name, background: scene.content.scene.environment.background, size: poster.pageSize, childIds: [layerId] });
      poster.elements[layerId] = { ...elementBaseV4(scene.name, recipe.width, recipe.height), type: "image", assetId, fit: "contain", crop: fullCrop() };
      poster.assets[assetId] = { mediaType: "image/png", width: recipe.width, height: recipe.height, byteLength: bytes.length };
      // Prepare bytes and references before network effects so any stage/mutation retry is exact.
      const content = await materializePosterContent(poster, { [assetId]: bytes }, async request => ({ kind: "canvas-resource", hash: `sha256:${request.sha256}`, mediaType: "image/png", sizeBytes: request.bytes.length }));
      const resource = content.resources[assetId]!;
      const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: artifactId, name: `${scene.name} · 海报`, createdAt: timestamp, updatedAt: timestamp, content,
        resourceOrigins: { [assetId]: { kind: "scene-render", source: { artifactId: source.artifactId, revisionId: source.revisionId, contentHash: source.contentHash }, imageHash: resource.hash, viewId,
          camera: structuredClone(scene.content.scene.views[viewId]!), environment: structuredClone(scene.content.scene.environment), recipe: { ...recipe } } } };
      validateEditableArtifactDocument(document);
      prepared = { bytes: new Uint8Array(bytes), document, mutation: { operation: "create", mutationId, clientTimestamp: timestamp, document, placement,
        resources: [{ hash: resource.hash, source: { kind: "upload", uploadId } }] } };
    }
    const resource = prepared.document.content.resources[assetId]!;
    if (!staged) {
      await options.port.stage(resource, new Uint8Array(prepared.bytes), uploadId); staged = true;
    }
    options.signal?.throwIfAborted();
    // Replay the original mutation even if its temporary upload has since expired:
    // an already accepted receipt remains authoritative and does not need re-upload.
    const result = await options.port.mutate(structuredClone(prepared.mutation));
    const revision = result.revision, element = result.placement;
    if (!revision || revision.projectId !== source.projectId || revision.artifactId !== artifactId || revision.document.kind !== "poster" || !element || !("artifactId" in element) || !("artifactRevisionId" in element) || element.id !== placement.placementId || element.artifactId !== artifactId || element.artifactRevisionId !== revision.revisionId) throw new Error("场景转海报回执与本次资源或实例不一致。");
    validateEditableArtifactDocument(revision.document);
    if (revision.document.content.resources[assetId]?.hash !== resource.hash || canonical(revision.document.resourceOrigins) !== canonical(prepared.document.resourceOrigins)) throw new Error("保存的海报缺少对应 PNG 或场景来源记录。");
    receipt = result; return receipt;
  }
  return { run() { return pending ??= run().finally(() => { pending = undefined; }); } };
}
