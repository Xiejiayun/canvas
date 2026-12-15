import { builtinFontsForVersion, initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument, createEmptySpaceDocument, evaluateSceneGeometry, resolveNodeGeometry, resolveComponentParts } from "@societas/scene-core";
import { requestsSceneSourceModeling } from "./scene-modeling.js";
import { prepareSceneModeling, sceneBrief, scenePreparationFor } from "./scene-preparation.js";
import { verifySceneGeometry } from "./scene-geometry-verification.js";
import { collectArtifactResourceRefs, readArtifactDocument, type ArtifactResourceBinding, type NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import type { PrototypeVariantLineage } from "@societas/prototype-artifacts";
import type { NativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import type { PrototypeGenerationInput, PrototypeGenerationProvider, PrototypeGenerationProgress } from "./prototype-generation-provider.js";
import { GenerationFailure } from "./generation-failure.js";
import { nativeExportHash } from "@societas/persistence-postgres";
import { addGenerationWarning } from "./generation-warning.js";
import { NATIVE_GENERATION_RENDER_POLICY, NATIVE_GENERATION_QUALITY_POLICY, type NativeGenerationReviewer, type NativeGenerationResourceReader } from "./native-generation-review.js";
import type { SceneGeneratedResource, SceneModelOperationInput } from "./scene-quality-generation.js";
import { rejectedNativeArtifactEdit, type NativeArtifactRejectedEdit } from "./native-artifact-edit-provider.js";

export interface NativeGenerationInput extends Omit<PrototypeGenerationInput, "kind" | "artifactEdit"> {
  kind: NativeGenerationKind;
  reviewer?: NativeGenerationReviewer;
  sceneRunScope?: string;
  /** Immutable, authorized source pinned before inference; never supplied by the model. */
  variantBase?: { revisionId: string; contentHash: string; document: NativeArtifactDocument };
  readResource?: NativeGenerationResourceReader;
  stageResource?: SceneModelOperationInput["stageResource"];
  readResourceBinding?: (binding: ArtifactResourceBinding) => ReturnType<NativeGenerationResourceReader>;
  /** Server-created upload receipts persisted with the private generation checkpoint. */
  generatedResources?: SceneGeneratedResource[];
}

export function nativeGenerationResources(document: NativeArtifactDocument, base?: NativeGenerationInput["variantBase"], generated: readonly SceneGeneratedResource[] = []): ArtifactResourceBinding[] {
  const allowed = new Map(collectArtifactResourceRefs(base?.document ?? document).map(ref => [ref.hash, ref]));
  return collectArtifactResourceRefs(document).map(ref => {
    const staged = generated.find(item => nativeExportHash(item.resource) === nativeExportHash(ref));
    if (staged !== undefined) {
      if (staged.binding.hash !== ref.hash || staged.binding.source.kind !== "upload") throw new Error("Generated resource requires its trusted upload receipt.");
      return structuredClone(staged.binding);
    }
    if (base === undefined || nativeExportHash(allowed.get(ref.hash) ?? null) !== nativeExportHash(ref)) throw new Error("Generation cannot invent resource bindings. Use resources from the pinned native source.");
    return { hash: ref.hash, source: { kind: "revision", artifactId: base.document.prototypeId, revisionId: base.revisionId } };
  });
}

export function nativeGenerationVariant(input: NativeGenerationInput, providerId: string): PrototypeVariantLineage | undefined {
  if (input.variantBase === undefined) return undefined;
  if (!input.modelId) throw new Error("A native variant requires its selected model route.");
  return { branchId: `native-variant:${input.prototypeId}`, baseArtifactRevisionId: input.variantBase.revisionId,
    baseContentHash: input.variantBase.contentHash, modelRoute: { providerId, modelId: input.modelId, displayName: input.modelId } };
}

export { generateRequestedArtifact } from "./requested-artifact-generation.js";

export function emptyNativeGenerationDocument(input: Pick<NativeGenerationInput, "kind" | "prototypeId" | "intent" | "now">): NativeArtifactDocument {
  const base = { schemaVersion: 1 as const, prototypeId: input.prototypeId, name: input.intent.trim().slice(0, 100), createdAt: input.now, updatedAt: input.now };
  if (input.kind === "scene") return { ...base, kind: "scene", content: requestsSceneSourceModeling(input.intent) ? createEmptySpaceDocument() : createEmptyDocument() };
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
export function validateNativeGeneration(value: unknown, input: Pick<NativeGenerationInput, "kind" | "prototypeId" | "variantBase" | "generatedResources">): NativeArtifactDocument {
  const read = readArtifactDocument(value);
  if (read.status !== "supported" || read.document.kind !== input.kind || read.document.prototypeId !== input.prototypeId) throw new Error("Generated artifact must match the requested native kind and identity.");
  const document = read.document as NativeArtifactDocument;
  nativeGenerationResources(document, input.variantBase, input.generatedResources);
  if (document.kind === "scene") {
    const nodes = document.content.scene.nodes;
    const evaluation = document.content.version === 1 ? undefined : evaluateSceneGeometry(document.content);
    const visible = (id: string): boolean => { const node = nodes[id]; return node !== undefined && node.visible && node.transform.scale.every(value => value !== 0) && (node.parentId === null || visible(node.parentId)); };
    if (!Object.entries(nodes).some(([id, node]) => {
      if (!visible(id)) return false;
      const geometry = resolveNodeGeometry(document.content, id, evaluation);
      if (geometry !== null) return geometry.type !== "plane" && (geometry.type !== "mesh" || geometry.indices.length > 0);
      if (node.kind === "component-instance") return resolveComponentParts(document.content, id, evaluation).some(part => part.geometry.type !== "plane" && (part.geometry.type !== "mesh" || part.geometry.indices.length > 0));
      if (node.kind !== "asset-node") return false;
      const instance = nodes[node.instanceId];
      const asset = instance?.kind === "asset-instance" ? document.content.scene.assets[instance.assetId] : undefined;
      return asset?.metadata.nodes.some(source => source.nodeIndex === node.sourceNodeIndex && source.triangleCount > 0) === true;
    })) throw new Error("A 3D scene needs visible geometry, not an empty scene or flat primitives.");
  } else {
    const scene = document.content.scene;
    const visible = (ids: string[]): boolean => ids.some(id => { const element = scene.elements[id]; return element !== undefined && !element.hidden && element.opacity > 0 && element.width > 0 && element.height > 0 && (element.type === "group" ? visible(element.childIds) : element.type !== "text" || element.text.trim().length > 0); });
    if (!scene.pageOrder.some(id => visible(scene.pages[id]!.childIds))) throw new Error("A poster needs visible authored layers on a page.");
  }
  return document;
}

export async function generateNativeArtifact(provider: PrototypeGenerationProvider, input: NativeGenerationInput): Promise<{ document: NativeArtifactDocument; providerId: string; progress: PrototypeGenerationProgress; generatedResources: SceneGeneratedResource[] }> {
  if (provider.editNative === undefined) throw new Error("The selected model does not support native Scene/Poster generation.");
  if (input.referenceImages?.length) throw new Error("Native Scene/Poster generation from attached images is not yet supported. Create from a text brief, then add media in the native editor.");
  const base = input.variantBase;
  if (base !== undefined) {
    const read = readArtifactDocument(base.document);
    if (read.status !== "supported" || read.document.kind !== input.kind || read.document.prototypeId === input.prototypeId
      || nativeExportHash(read.document) !== `sha256:${base.contentHash}`) throw new Error("Native variant source must have the requested kind, exact saved content and a separate identity.");
    nativeGenerationVariant(input, provider.id);
  }
  const seed = base === undefined ? emptyNativeGenerationDocument(input) : { ...structuredClone(base.document), prototypeId: input.prototypeId, createdAt: input.now, updatedAt: input.now };
  let resumed = input.resumeCheckpoint;
  if (resumed !== undefined && (resumed.version !== 1 || resumed.prototypeId !== input.prototypeId)) throw new Error("Native checkpoint identity does not match the request.");
  const preparation = seed.kind === "scene" ? await scenePreparationFor(provider, input, seed.content.version) : undefined;
  if (resumed?.scenePreparation && resumed.scenePreparation.fingerprint !== preparation?.state.fingerprint) resumed = undefined;
  const generatedResources = structuredClone(resumed === undefined && input.resumeCheckpoint?.scenePreparation ? [] : input.generatedResources ?? []);
  const validationInput = { ...input, generatedResources };
  const readResource: NativeGenerationResourceReader = async resource => {
    const staged = generatedResources.find(item => nativeExportHash(item.resource) === nativeExportHash(resource));
    if (staged !== undefined) {
      if (!input.readResourceBinding) throw new Error("The generated native resource is unavailable.");
      return input.readResourceBinding(staged.binding);
    }
    if (!input.readResource) throw new Error("The pinned native resource is unavailable.");
    return input.readResource(resource);
  };
  const stageResource: SceneModelOperationInput["stageResource"] = input.stageResource === undefined ? undefined : async (resource, bytes) => {
    const binding = await input.stageResource!(resource, bytes);
    if (binding.hash !== resource.hash || binding.source.kind !== "upload") throw new Error("Generated resource upload receipt does not match its bytes.");
    const previous = generatedResources.find(item => item.resource.hash === resource.hash);
    if (previous !== undefined && nativeExportHash(previous.resource) !== nativeExportHash(resource)) throw new Error("Generated resource metadata cannot change.");
    if (previous === undefined) generatedResources.push({ resource: structuredClone(resource), binding: structuredClone(binding) });
    else previous.binding = structuredClone(binding);
    return binding;
  };
  let document = resumed?.nativeDocument === undefined ? undefined : validateNativeGeneration(resumed.nativeDocument, validationInput);
  let providerId = resumed?.providerId ?? provider.id;
  let renderCheck = resumed?.nativeRenderCheck;
  let qualityCheck = resumed?.nativeQualityCheck;
  let reviewFailure = resumed?.nativeReviewFailure;
  const wantsQualityReview = provider.reviewNative !== undefined;
  const progress: PrototypeGenerationProgress = { steps: [
    { id: "native-create", label: input.kind === "scene" ? "生成可编辑的三维场景" : "生成可编辑的海报图层", status: "active" },
    { id: "native-validate", label: "校验作品类型与可见内容", status: "pending" },
    { id: "native-render", label: "检查导出、文字和画面可见性", status: "pending" },
    { id: "native-quality", label: "结合实际画面评审需求匹配与视觉质量", status: "pending" },
  ], sources: [] };
  const createStep = progress.steps[0]!, validateStep = progress.steps[1]!, renderStep = progress.steps[2]!, qualityStep = progress.steps[3]!;
  const publish = () => input.onProgress?.(structuredClone(progress));
  const save = async () => {
    const { signal, onProgress, onInteraction, onCheckpoint, resumeCheckpoint, reviewer, readResource: inputReader, stageResource: inputStage, readResourceBinding, ...nativeInput } = input;
    void signal; void onProgress; void onInteraction; void onCheckpoint; void resumeCheckpoint; void reviewer; void inputReader; void inputStage; void readResourceBinding;
    await input.onCheckpoint?.({ version: 1, providerId, prototypeId: input.prototypeId, tasks: [], progress: structuredClone(progress), nativeInput: { ...nativeInput, generatedResources: structuredClone(generatedResources) },
      ...(preparation ? { scenePreparation: structuredClone(preparation.state) } : {}),
      ...(document === undefined ? {} : { nativeDocument: structuredClone(document) }), ...(renderCheck === undefined ? {} : { nativeRenderCheck: { ...renderCheck } }),
      ...(qualityCheck === undefined ? {} : { nativeQualityCheck: { ...qualityCheck } }),
      ...(reviewFailure === undefined ? {} : { nativeReviewFailure: { ...reviewFailure } }) });
  };
  if (preparation) createStep.status = "pending";
  const prepared = preparation ? await prepareSceneModeling(preparation, provider, input, progress, publish, save) : undefined;
  const reviewContext = preparation ? sceneBrief(preparation.state, input, true) : input.promptContext?.text;
  const briefHash = nativeExportHash({ intent: input.intent, context: input.promptContext ?? null, originalDocument: base?.document ?? null,
    ...(preparation ? { fingerprint: preparation.state.fingerprint, sceneBrief: reviewContext } : {}) });
  const renderPolicy = preparation && !preparation.local ? `${NATIVE_GENERATION_RENDER_POLICY}/scene-pair` : NATIVE_GENERATION_RENDER_POLICY;
  if (reviewFailure !== undefined && (document === undefined || reviewFailure.sourceContentHash !== nativeExportHash(document)
    || reviewFailure.briefHash !== briefHash || reviewFailure.policy !== (reviewFailure.stage === "quality" ? NATIVE_GENERATION_QUALITY_POLICY : renderPolicy))) reviewFailure = undefined;
  createStep.status = "active";
  if (preparation?.state.structureOnly) createStep.label = "构建主体和支撑结构";
  if (preparation && !preparation.local) renderStep.label = "从默认相机和辅助侧面检查轮廓与遮挡";
  publish();
  // Rendering can reveal defects before visual review is possible. Its repair
  // must not consume the visual repair budget. Each explicit resume gets the
  // same bounded budget, and reuses a matching rejection instead of rejudging it.
  let validationRepairs = 0, geometryRepairs = 0, renderRepairs = 0, qualityRepairs = 0;
  let rejectedEdit: NativeArtifactRejectedEdit | undefined;
  const repairPrompt = (stage: "render" | "quality", feedback: string) =>
    `The saved candidate failed ${stage === "quality" ? "screenshot-informed visual and brief-matching review" : "basic rendering checks"}: ${feedback.slice(0, 8000)}\nThis is a focused repair of the existing candidate, not another alternative. Repair every reported page while preserving correct facts, unaffected layout, palette, artwork and resource bindings. The original generation request does not require restyling an already-created candidate. Do not claim human acceptance or physical/factual accuracy has been certified.`;
  let correction = reviewFailure === undefined ? "" : repairPrompt(reviewFailure.stage, reviewFailure.feedback);
  if (reviewFailure?.stage === "render") renderRepairs++;
  if (reviewFailure?.stage === "quality") qualityRepairs++;
  for (;;) {
    input.signal?.throwIfAborted();
    await preparation?.assertCurrent();
    if (document === undefined || correction !== "") try {
      const result = await provider.editNative({ document: structuredClone(document ?? seed), originalDocument: base === undefined ? null : structuredClone(base.document), editScope: { scope: "document", pageId: "", objectIds: [] }, now: input.now,
        ...(preparation ? { sceneBrief: sceneBrief(preparation.state, input) } : {}),
        ...(rejectedEdit === undefined ? {} : { rejectedEdit }),
        ...(stageResource === undefined ? {} : { stageResource }), readResource: async resource => (await readResource(resource)).bytes,
        intent: `${input.intent}\n\n${base === undefined ? (input.kind === "scene" ? SCENE_GUIDANCE : POSTER_GUIDANCE) : "Create an alternative of the supplied saved native document. It already has a new independent identity. Preserve its content, pages, layers, imported assets and fonts unless the user's request requires changing them. Apply edits to this document; do not rebuild it from an empty template. You may reuse its existing resource references, but must not invent or replace their bytes or metadata. Keep a useful saved view and readable composition."}\n${preparation ? "" : input.promptContext?.text ?? ""}\n${correction}`,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }), ...(input.signal === undefined ? {} : { signal: input.signal }), ...(input.onInteraction === undefined ? {} : { onInteraction: input.onInteraction }) });
      input.signal?.throwIfAborted();
      await preparation?.assertCurrent();
      createStep.status = "complete"; validateStep.status = "active"; publish();
      const candidate = validateNativeGeneration(result.document, validationInput);
      if (preparation && (candidate.kind !== "scene" || candidate.content.version !== preparation.version)) throw new Error("Keep the original Scene document version.");
      document = candidate;
      rejectedEdit = undefined;
      providerId = result.providerId; renderCheck = undefined; qualityCheck = undefined; reviewFailure = undefined;
    } catch (error) {
      if (input.signal?.aborted || error instanceof GenerationFailure || validationRepairs >= 1) throw error;
      validationRepairs++;
      rejectedEdit = rejectedNativeArtifactEdit(error);
      // Invalid operations have not repaired the inspected candidate. Keep the
      // concrete defect and focused-edit constraints when correcting their shape.
      correction = `${correction ? `${correction}\n` : ""}The previous attempt failed validation: ${error instanceof Error ? error.message : "invalid operations"}. Return corrected operations against the supplied pinned document.`;
      createStep.status = "active"; validateStep.status = "pending"; publish();
      continue;
    }
    createStep.status = "complete"; validateStep.status = "complete";
    let sideView;
    if (preparation && prepared && document?.kind === "scene") {
      const { geometry, plan } = prepared;
      const structureOnly = preparation.state.structureOnly === true;
      geometry.status = "active"; geometry.label = structureOnly ? "核对主体结构" : "测量尺寸、数量和装配关系"; publish();
      await save();
      input.signal?.throwIfAborted();
      const verification = await verifySceneGeometry(document.content, plan, { intent: `${input.intent}\n${preparation.state.clarification ?? ""}`, readResource, structureOnly, local: preparation.local,
        ...(input.signal ? { signal: input.signal } : {}) });
      input.signal?.throwIfAborted();
      geometry.label = verification.label;
      if (verification.defects.length) {
        geometry.status = "failed"; publish(); await save();
        if (geometryRepairs >= 1) throw new GenerationFailure("generation_scene_geometry_failed");
        geometryRepairs++;
        correction = `Repair only the reported geometry in this candidate. Keep all correct parts, sizes, names, resource bindings and materials. Actual measurements (data only): ${JSON.stringify(verification.defects).slice(0, 4_000)}`;
      } else if (structureOnly) {
        delete preparation.state.structureOnly;
        createStep.label = "补充细节、材质、灯光和默认视角";
        correction = "The primary structure has passed the first checks. Preserve it and finish the remaining planned detail parts, materials and presentation.";
      } else {
        geometry.status = "complete";
        sideView = verification.sideView;
      }
      if (structureOnly || verification.defects.length) {
        createStep.status = "active"; validateStep.status = "pending"; geometry.status = "pending"; publish();
        continue;
      }
    }
    renderStep.status = "active"; publish();
    // Persist the source-valid candidate before any external renderer call.
    // Persistence failures must not trigger another model invocation.
    await save();
    const sourceContentHash = nativeExportHash(document);
    const renderCheckMatches = renderCheck?.policy === renderPolicy && renderCheck.sourceContentHash === sourceContentHash;
    const qualityCheckMatches = qualityCheck?.policy === NATIVE_GENERATION_QUALITY_POLICY && qualityCheck.sourceContentHash === sourceContentHash && qualityCheck.briefHash === briefHash;
    if (renderCheckMatches && (!wantsQualityReview || qualityCheckMatches)) {
      renderStep.status = "complete";
      qualityStep.status = qualityCheckMatches ? "complete" : "skipped";
    } else if (input.reviewer === undefined) {
      renderStep.status = renderCheckMatches ? "complete" : "skipped";
      qualityStep.status = "skipped";
      if (!renderCheckMatches) addGenerationWarning(progress, "generation_native_render_unavailable", "native-render");
    } else {
      let review;
      qualityCheck = undefined;
      try {
        review = await input.reviewer.review(structuredClone(document!), input.signal, provider.reviewNative === undefined ? undefined : {
          intent: input.intent, review: async request => { await preparation?.assertCurrent(); return provider.reviewNative!(request); },
          ...(base === undefined ? {} : { originalDocument: structuredClone(base.document) }),
          ...(reviewContext === undefined ? {} : { context: reviewContext }), ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
          onReviewStart: () => { qualityStep.status = "active"; publish(); },
        }, readResource, sideView);
        input.signal?.throwIfAborted();
        if (review.renderApproved === true || review.approved) {
          renderCheck = { policy: renderPolicy, sourceContentHash };
          renderStep.status = "complete";
        }
        if (wantsQualityReview && review.approved && review.qualityApproved !== true) {
          qualityStep.status = "failed";
          throw new GenerationFailure("generation_native_quality_unavailable");
        }
      }
      catch (error) {
        if (renderStep.status !== "complete") renderStep.status = "failed";
        if (qualityStep.status === "active") qualityStep.status = "failed";
        publish();
        await save();
        input.signal?.throwIfAborted();
        throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_native_render_unavailable");
      }
      input.signal?.throwIfAborted();
      if (!review.approved) {
        const qualityFailed = review.renderApproved === true && review.qualityApproved === false;
        if (qualityFailed) qualityStep.status = "failed";
        else { renderCheck = undefined; renderStep.status = "failed"; qualityStep.status = "pending"; }
        reviewFailure = { policy: qualityFailed ? NATIVE_GENERATION_QUALITY_POLICY : renderPolicy,
          sourceContentHash, briefHash, stage: qualityFailed ? "quality" : "render", feedback: review.feedback.slice(0, 8000) };
        publish(); await save();
        const maxRenderRepairs = input.kind === "poster" ? 2 : 1;
        if (qualityFailed ? qualityRepairs >= 2 : renderRepairs >= maxRenderRepairs) throw new GenerationFailure(qualityFailed ? "generation_native_quality_failed" : "generation_native_render_failed");
        if (qualityFailed) qualityRepairs++; else renderRepairs++;
        correction = repairPrompt(reviewFailure.stage, reviewFailure.feedback);
        if (prepared) prepared.geometry.status = "pending";
        createStep.status = "active"; validateStep.status = "pending"; renderStep.status = "pending"; qualityStep.status = "pending"; publish();
        continue;
      }
      reviewFailure = undefined;
      renderCheck = { policy: renderPolicy, sourceContentHash };
      renderStep.status = "complete";
      if (review.qualityApproved === true) {
        qualityCheck = { policy: NATIVE_GENERATION_QUALITY_POLICY, sourceContentHash, briefHash };
        qualityStep.status = "complete";
      } else qualityStep.status = "skipped";
    }
    addGenerationWarning(progress, qualityStep.status === "complete" ? "generation_native_human_review_required" : "generation_native_quality_unverified", "native-quality");
    await preparation?.assertCurrent();
    publish(); await save(); input.signal?.throwIfAborted();
    return { document: document!, providerId, progress, generatedResources };
  }
}
