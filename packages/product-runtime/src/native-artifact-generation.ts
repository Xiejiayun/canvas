import { builtinFontsForVersion, initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { collectArtifactResourceRefs, readArtifactDocument, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import { isNativeGenerationKind, type NativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import type { PrototypeGenerationInput, PrototypeGenerationProvider, PrototypeGenerationProgress } from "./prototype-generation-provider.js";
import { GenerationFailure } from "./generation-failure.js";
import { nativeExportHash } from "@societas/persistence-postgres";
import { addGenerationWarning } from "./generation-warning.js";
import { NATIVE_GENERATION_RENDER_POLICY, NATIVE_GENERATION_QUALITY_POLICY, type NativeGenerationReviewer } from "./native-generation-review.js";

export interface NativeGenerationInput extends Omit<PrototypeGenerationInput, "kind" | "artifactEdit"> {
  kind: NativeGenerationKind;
  reviewer?: NativeGenerationReviewer;
}

export async function generateRequestedArtifact(provider: PrototypeGenerationProvider, input: Omit<PrototypeGenerationInput, "kind"> & { kind: PrototypeGenerationInput["kind"] | NativeGenerationKind }) {
  if (isNativeGenerationKind(input.kind)) {
    if (input.artifactEdit !== undefined) throw new TypeError("Native documents use their native editing workflow.");
    return generateNativeArtifact(provider, { ...input, kind: input.kind });
  }
  return provider.generate({ ...input, kind: input.kind });
}

export function emptyNativeGenerationDocument(input: Pick<NativeGenerationInput, "kind" | "prototypeId" | "intent" | "now">): NativeArtifactDocument {
  const base = { schemaVersion: 1 as const, prototypeId: input.prototypeId, name: input.intent.trim().slice(0, 100), createdAt: input.now, updatedAt: input.now };
  if (input.kind === "scene") return { ...base, kind: "scene", content: createEmptyDocument() };
  const scene = initialPosterScene(3);
  scene.fonts = structuredClone(builtinFontsForVersion(3));
  return { ...base, kind: "poster", content: { format: "canvas-poster/1", scene, resources: {} } };
}

const SCENE_GUIDANCE = `Create the requested real editable 3D scene, using meter units with Y up. For a floor plan, use actual wall, floor, door-opening and furniture geometry with sensible dimensions, room adjacency and circulation; honor the requested area. Use a cutaway/dollhouse presentation so interiors are visible. Do not substitute labeled boxes arranged as a diagram. Set a saved default perspective view framing the complete model, with useful lighting and materials. No CAD or construction certification is implied.
Example createNode operation (adapt all dimensions, names and coordinates to the request): {"type":"createNode","id":"11111111-1111-4111-8111-111111111111","node":{"kind":"primitive","name":"Wall","parentId":null,"order":0,"visible":true,"locked":false,"transform":{"position":[0,1.4,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"geometry":{"type":"box","width":5,"height":2.8,"depth":0.18},"materialId":"33333333-3333-4333-8333-333333333333"},"material":{"name":"Plaster","type":"standard","baseColor":"#E8E2D9","roughness":0.8,"metalness":0}}
Node and material IDs must be valid UUIDs (like the example), not names. Reuse a materialId without repeating material when it already exists. Groups have kind group and the same base fields, without geometry/materialId. saveView example: {"type":"saveView","id":"default","view":{"name":"Overview","projection":"perspective","position":[18,20,22],"target":[0,0,0],"fovDegrees":45}}. Fit the camera to the actual bounds.`;
const POSTER_GUIDANCE = `Create a finished editable poster with deliberate typography, hierarchy, composition, colors, and vector artwork matching the user's brief. Use the user's language. Author actual text and shape/path layers, not a diagram, a screenshot, or placeholder copy. Resize page-1 when the user requests a format. Fonts are the admitted built-in fonts in the document; do not invent media or resource references. Check text/background color pairs against the pinned accessibility policy on every page, including small labels and footers. When repairing a shared palette, fix every affected use across the requested pages while preserving the composition.
Example text operation: {"type":"addElement","pageId":"page-1","elementId":"headline","element":{"type":"text","name":"Headline","text":"Use actual requested copy","transform":[1,0,0,1,80,100],"width":920,"height":220,"opacity":1,"locked":false,"hidden":false,"fontId":"noto-bold","fontSize":96,"fill":"#172B28","lineHeight":1.15,"letterSpacing":0,"align":"left","verticalAlign":"top"}}
Example shape operation: {"type":"addElement","pageId":"page-1","elementId":"accent","element":{"type":"shape","name":"Accent","transform":[1,0,0,1,80,400],"width":240,"height":240,"opacity":1,"locked":false,"hidden":false,"kind":"ellipse","fill":"#E6A34A","stroke":"#E6A34A","strokeWidth":0,"cornerRadius":0}}. Add layers in intended back-to-front order. Use only supported shape kinds rect, ellipse, line, triangle, diamond, star, arrow.`;

/** Validate both the native envelope and visible content; a renamed blank document is not a deliverable. */
export function validateNativeGeneration(value: unknown, input: Pick<NativeGenerationInput, "kind" | "prototypeId">): NativeArtifactDocument {
  const read = readArtifactDocument(value);
  if (read.status !== "supported" || read.document.kind !== input.kind || read.document.prototypeId !== input.prototypeId) throw new Error("Generated artifact must match the requested native kind and identity.");
  const document = read.document as NativeArtifactDocument;
  if (collectArtifactResourceRefs(document).length !== 0) throw new Error("Generation cannot invent resource bindings. Use admitted native resources through the editor.");
  if (document.kind === "scene") {
    const nodes = document.content.scene.nodes;
    const visible = (id: string): boolean => { const node = nodes[id]; return node !== undefined && node.visible && node.transform.scale.every(value => value !== 0) && (node.parentId === null || visible(node.parentId)); };
    if (!Object.entries(nodes).some(([id, node]) => node.kind === "primitive" && node.geometry.type !== "plane" && visible(id))) throw new Error("A 3D scene needs visible volumetric geometry, not an empty scene or flat planes.");
  } else {
    const scene = document.content.scene;
    const visible = (ids: string[]): boolean => ids.some(id => { const element = scene.elements[id]; return element !== undefined && !element.hidden && element.opacity > 0 && element.width > 0 && element.height > 0 && (element.type === "group" ? visible(element.childIds) : element.type !== "text" || element.text.trim().length > 0); });
    if (!scene.pageOrder.some(id => visible(scene.pages[id]!.childIds))) throw new Error("A poster needs visible authored layers on a page.");
  }
  return document;
}

export async function generateNativeArtifact(provider: PrototypeGenerationProvider, input: NativeGenerationInput): Promise<{ document: NativeArtifactDocument; providerId: string; progress: PrototypeGenerationProgress }> {
  if (provider.editNative === undefined) throw new Error("The selected model does not support native Scene/Poster generation.");
  if (input.referenceImages?.length) throw new Error("Native Scene/Poster generation from attached images is not yet supported. Create from a text brief, then add media in the native editor.");
  const seed = emptyNativeGenerationDocument(input);
  const resumed = input.resumeCheckpoint;
  if (resumed !== undefined && (resumed.version !== 1 || resumed.prototypeId !== input.prototypeId)) throw new Error("Native checkpoint identity does not match the request.");
  let document = resumed?.nativeDocument === undefined ? undefined : validateNativeGeneration(resumed.nativeDocument, input);
  let providerId = resumed?.providerId ?? provider.id;
  let renderCheck = resumed?.nativeRenderCheck;
  let qualityCheck = resumed?.nativeQualityCheck;
  let reviewFailure = resumed?.nativeReviewFailure;
  const briefHash = nativeExportHash({ intent: input.intent, context: input.promptContext ?? null });
  if (reviewFailure !== undefined && (document === undefined || reviewFailure.sourceContentHash !== nativeExportHash(document)
    || reviewFailure.briefHash !== briefHash || reviewFailure.policy !== (reviewFailure.stage === "quality" ? NATIVE_GENERATION_QUALITY_POLICY : NATIVE_GENERATION_RENDER_POLICY))) reviewFailure = undefined;
  const wantsQualityReview = provider.reviewNative !== undefined;
  const progress: PrototypeGenerationProgress = { steps: [
    { id: "native-create", label: input.kind === "scene" ? "生成可编辑的三维场景" : "生成可编辑的海报图层", status: "active" },
    { id: "native-validate", label: "校验作品类型与可见内容", status: "pending" },
    { id: "native-render", label: "检查导出、文字和画面可见性", status: "pending" },
    { id: "native-quality", label: "结合实际画面评审需求匹配与视觉质量", status: "pending" },
  ], sources: [] };
  const publish = () => input.onProgress?.(structuredClone(progress));
  const save = async () => {
    const { signal, onProgress, onInteraction, onCheckpoint, resumeCheckpoint, reviewer, ...nativeInput } = input;
    void signal; void onProgress; void onInteraction; void onCheckpoint; void resumeCheckpoint; void reviewer;
    await input.onCheckpoint?.({ version: 1, providerId, prototypeId: input.prototypeId, tasks: [], progress: structuredClone(progress), nativeInput,
      ...(document === undefined ? {} : { nativeDocument: structuredClone(document) }), ...(renderCheck === undefined ? {} : { nativeRenderCheck: { ...renderCheck } }),
      ...(qualityCheck === undefined ? {} : { nativeQualityCheck: { ...qualityCheck } }),
      ...(reviewFailure === undefined ? {} : { nativeReviewFailure: { ...reviewFailure } }) });
  };
  publish();
  // Rendering can reveal defects before visual review is possible. Its repair
  // must not consume the visual repair budget. Each explicit resume gets the
  // same bounded budget, and reuses a matching rejection instead of rejudging it.
  let validationRepairs = 0, renderRepairs = 0, qualityRepairs = 0;
  const repairPrompt = (stage: "render" | "quality", feedback: string) =>
    `The saved candidate failed ${stage === "quality" ? "screenshot-informed visual and brief-matching review" : "basic rendering checks"}: ${feedback.slice(0, 8000)}\nRepair every reported page in the supplied document while preserving valid content and the user's brief. Do not claim human acceptance or physical/factual accuracy has been certified.`;
  let correction = reviewFailure === undefined ? "" : repairPrompt(reviewFailure.stage, reviewFailure.feedback);
  if (reviewFailure?.stage === "render") renderRepairs++;
  if (reviewFailure?.stage === "quality") qualityRepairs++;
  for (;;) {
    input.signal?.throwIfAborted();
    if (document === undefined || correction !== "") try {
      const result = await provider.editNative({ document: structuredClone(document ?? seed), editScope: { scope: "document", pageId: "", objectIds: [] }, now: input.now,
        intent: `${input.intent}\n\n${input.kind === "scene" ? SCENE_GUIDANCE : POSTER_GUIDANCE}\n${input.promptContext?.text ?? ""}\n${correction}`,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }), ...(input.signal === undefined ? {} : { signal: input.signal }), ...(input.onInteraction === undefined ? {} : { onInteraction: input.onInteraction }) });
      input.signal?.throwIfAborted();
      progress.steps[0]!.status = "complete"; progress.steps[1]!.status = "active"; publish();
      document = validateNativeGeneration(result.document, input);
      providerId = result.providerId; renderCheck = undefined; qualityCheck = undefined; reviewFailure = undefined;
    } catch (error) {
      if (input.signal?.aborted || error instanceof GenerationFailure || validationRepairs >= 1) throw error;
      validationRepairs++;
      correction = `The previous attempt failed validation: ${error instanceof Error ? error.message : "invalid operations"}. Return corrected operations against the supplied pinned document.`;
      progress.steps[0]!.status = "active"; progress.steps[1]!.status = "pending"; publish();
      continue;
    }
    progress.steps[0]!.status = "complete"; progress.steps[1]!.status = "complete";
    progress.steps[2]!.status = "active"; publish();
    // Persist the source-valid candidate before any external renderer call.
    // Persistence failures must not trigger another model invocation.
    await save();
    const sourceContentHash = nativeExportHash(document);
    const renderCheckMatches = renderCheck?.policy === NATIVE_GENERATION_RENDER_POLICY && renderCheck.sourceContentHash === sourceContentHash;
    const qualityCheckMatches = qualityCheck?.policy === NATIVE_GENERATION_QUALITY_POLICY && qualityCheck.sourceContentHash === sourceContentHash && qualityCheck.briefHash === briefHash;
    if (renderCheckMatches && (!wantsQualityReview || qualityCheckMatches)) {
      progress.steps[2]!.status = "complete";
      progress.steps[3]!.status = qualityCheckMatches ? "complete" : "skipped";
    } else if (input.reviewer === undefined) {
      progress.steps[2]!.status = renderCheckMatches ? "complete" : "skipped";
      progress.steps[3]!.status = "skipped";
      if (!renderCheckMatches) addGenerationWarning(progress, "generation_native_render_unavailable", "native-render");
    } else {
      let review;
      qualityCheck = undefined;
      try {
        review = await input.reviewer.review(structuredClone(document!), input.signal, provider.reviewNative === undefined ? undefined : {
          intent: input.intent, review: provider.reviewNative.bind(provider),
          ...(input.promptContext === undefined ? {} : { context: input.promptContext.text }), ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
          onReviewStart: () => { progress.steps[3]!.status = "active"; publish(); },
        });
        input.signal?.throwIfAborted();
        if (review.renderApproved === true || review.approved) {
          renderCheck = { policy: NATIVE_GENERATION_RENDER_POLICY, sourceContentHash };
          progress.steps[2]!.status = "complete";
        }
        if (wantsQualityReview && review.approved && review.qualityApproved !== true) {
          progress.steps[3]!.status = "failed";
          throw new GenerationFailure("generation_native_quality_unavailable");
        }
      }
      catch (error) {
        if (progress.steps[2]!.status !== "complete") progress.steps[2]!.status = "failed";
        if (progress.steps[3]!.status === "active") progress.steps[3]!.status = "failed";
        publish();
        await save();
        input.signal?.throwIfAborted();
        throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_native_render_unavailable");
      }
      input.signal?.throwIfAborted();
      if (!review.approved) {
        const qualityFailed = review.renderApproved === true && review.qualityApproved === false;
        if (qualityFailed) progress.steps[3]!.status = "failed";
        else { renderCheck = undefined; progress.steps[2]!.status = "failed"; progress.steps[3]!.status = "pending"; }
        reviewFailure = { policy: qualityFailed ? NATIVE_GENERATION_QUALITY_POLICY : NATIVE_GENERATION_RENDER_POLICY,
          sourceContentHash, briefHash, stage: qualityFailed ? "quality" : "render", feedback: review.feedback.slice(0, 8000) };
        publish(); await save();
        if (qualityFailed ? qualityRepairs >= 2 : renderRepairs >= 1) throw new GenerationFailure(qualityFailed ? "generation_native_quality_failed" : "generation_native_render_failed");
        if (qualityFailed) qualityRepairs++; else renderRepairs++;
        correction = repairPrompt(reviewFailure.stage, reviewFailure.feedback);
        progress.steps[0]!.status = "active"; progress.steps[1]!.status = "pending"; progress.steps[2]!.status = "pending"; progress.steps[3]!.status = "pending"; publish();
        continue;
      }
      reviewFailure = undefined;
      renderCheck = { policy: NATIVE_GENERATION_RENDER_POLICY, sourceContentHash };
      progress.steps[2]!.status = "complete";
      if (review.qualityApproved === true) {
        qualityCheck = { policy: NATIVE_GENERATION_QUALITY_POLICY, sourceContentHash, briefHash };
        progress.steps[3]!.status = "complete";
      } else progress.steps[3]!.status = "skipped";
    }
    addGenerationWarning(progress, progress.steps[3]!.status === "complete" ? "generation_native_human_review_required" : "generation_native_quality_unverified", "native-quality");
    publish(); await save(); input.signal?.throwIfAborted();
    return { document: document!, providerId, progress };
  }
}
