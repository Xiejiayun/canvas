import { createHash, randomUUID } from "node:crypto";
import type { SavedView } from "@societas/scene-core";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { collectArtifactResourceRefs, type NativeArtifactDocument, type NativeExportJob, type NativeExportSelection } from "@societas/editable-artifact-contracts";
import { nativeExportHash, type AuthorizedArtifactResource } from "@societas/persistence-postgres";
import { GenerationFailure } from "./generation-failure.js";
import { NativeExportRenderError, type NativeExportRenderedFile, type NativeExportRenderer } from "./native-export-renderer.js";
import { nativeArtifactReviewPrompt, parseNativeArtifactReviewResult, type NativeArtifactReviewInput, type NativeArtifactReviewResult } from "./native-artifact-review-provider.js";

export const NATIVE_GENERATION_RENDER_POLICY = "native-generation-render/2";
export const NATIVE_GENERATION_QUALITY_POLICY = "native-generation-quality/3";
export interface NativeGenerationReviewResult { approved: boolean; feedback: string; renderApproved?: true; qualityApproved?: boolean }
export type NativeGenerationResourceReader = (resource: ArtifactResourceRef) => Promise<AuthorizedArtifactResource>;
export interface NativeGenerationQualityContext {
  intent: string;
  originalDocument?: NativeArtifactDocument;
  context?: string;
  modelId?: string;
  review?(input: NativeArtifactReviewInput): Promise<NativeArtifactReviewResult>;
  onReviewStart?(): void;
}
export interface NativeGenerationReviewer {
  review(document: NativeArtifactDocument, signal?: AbortSignal, quality?: NativeGenerationQualityContext, readResource?: NativeGenerationResourceReader, sideView?: SavedView): Promise<NativeGenerationReviewResult>;
}

function requiresVisiblePixels(
  document: NativeArtifactDocument,
  selection: Extract<NativeExportSelection, { format: "png" }>,
  originalDocument?: NativeArtifactDocument,
): boolean {
  if (originalDocument === undefined || originalDocument.kind !== document.kind) return true;
  if (document.kind === "poster" && originalDocument.kind === "poster" && selection.kind === "poster") {
    const page = document.content.scene.pages[selection.options.pageId];
    const origPage = originalDocument.content.scene.pages[selection.options.pageId];
    return (page?.childIds.length ?? 0) > 0 || (origPage?.childIds.length ?? 0) > 0;
  }
  if (document.kind === "scene" && originalDocument.kind === "scene") {
    return Object.keys(document.content.scene.nodes).length > 0 || Object.keys(originalDocument.content.scene.nodes).length > 0;
  }
  return true;
}

function posterTextFeedback(details: unknown, document: NativeArtifactDocument, pageId: string): string {
  if (document.kind !== "poster" || !details || typeof details !== "object" || !("findings" in details) || !Array.isArray(details.findings)) return "";
  // Only pinned document identities and known diagnostics may reach the repair
  // prompt. Never forward a renderer's arbitrary message or authored text.
  const findings = details.findings.slice(0, 32).flatMap((finding: unknown) => {
    if (!finding || typeof finding !== "object") return [];
    const item = finding as Record<string, unknown>;
    if (item.pageId !== pageId || typeof item.elementId !== "string"
      || (item.code !== "text-overflow" && item.code !== "missing-glyph")) return [];
    const element = document.content.scene.elements[item.elementId];
    if (element?.type !== "text") return [];
    const rawFontSize = "defaultStyle" in element ? element.defaultStyle.fontSize : element.fontSize;
    const fontSize = typeof rawFontSize === "number" && Number.isFinite(rawFontSize) ? rawFontSize : undefined;
    return [{ pageId, elementId: item.elementId, code: item.code,
      currentWidth: element.width, currentHeight: element.height,
      ...(fontSize === undefined ? {} : { fontSize }),
      ...(typeof item.horizontal === "boolean" ? { horizontal: item.horizontal } : {}),
      ...(typeof item.vertical === "boolean" ? { vertical: item.vertical } : {}),
      ...(typeof item.requiredWidth === "number" && Number.isFinite(item.requiredWidth) && item.requiredWidth > 0 && item.requiredWidth <= 100_000 ? { requiredWidth: item.requiredWidth } : {}),
      ...(typeof item.requiredHeight === "number" && Number.isFinite(item.requiredHeight) && item.requiredHeight > 0 && item.requiredHeight <= 100_000 ? { requiredHeight: item.requiredHeight } : {}) }];
  });
  const trackedRightOverflow = findings.some(finding => {
    const element = document.content.scene.elements[finding.elementId];
    return finding.horizontal && element?.type === "text" && !("defaultStyle" in element) && element.align === "right" && element.letterSpacing < 0;
  });
  const horizontalOverflow = findings.some(finding => finding.horizontal);
  return findings.length ? ` Text findings: ${JSON.stringify(findings)}. horizontal and vertical identify the measured overflow directions. currentWidth/currentHeight show the element's current box; requiredHeight is the measured wrapped height, not a guarantee of horizontal fit. Adjust only the affected frame, font size, tracking or alignment as needed; use an admitted font for missing glyphs.${horizontalOverflow ? " When horizontal is true, widen the text box (staying within page bounds) or reduce fontSize/letterSpacing with comfortable margin so CJK and Latin lines fit without clipping." : ""}${trackedRightOverflow ? " Right-aligned legacy text with negative tracking can put the final glyph past the right edge regardless of frame width or font size. Remove negative tracking or choose an alignment that keeps every glyph in bounds; preserve the text and unrelated styling." : ""}` : "";
}

/** Use the production export path, including actual font loading/text layout.
 * No user-supplied URLs, mutable revisions or output files enter this check. */
export class RenderedNativeGenerationReviewer implements NativeGenerationReviewer {
  constructor(private readonly renderer: NativeExportRenderer) {}
  async review(document: NativeArtifactDocument, signal = new AbortController().signal, quality?: NativeGenerationQualityContext, readResource?: NativeGenerationResourceReader, sideView?: SavedView): Promise<NativeGenerationReviewResult> {
    signal.throwIfAborted();
    const refs = collectArtifactResourceRefs(document).sort((a, b) => a.hash.localeCompare(b.hash));
    const resources: AuthorizedArtifactResource[] = [];
    try {
      for (const ref of refs) {
        signal.throwIfAborted();
        const resource = await readResource?.(ref);
        if (resource === undefined || nativeExportHash(resource.resource) !== nativeExportHash(ref)
          || resource.bytes.length !== ref.sizeBytes || `sha256:${createHash("sha256").update(resource.bytes).digest("hex")}` !== ref.hash) throw new Error("Pinned resource unavailable.");
        resources.push(resource);
      }
    } catch { signal.throwIfAborted(); throw new GenerationFailure("generation_native_render_unavailable"); }
    const selections: Extract<NativeExportSelection, { format: "png" }>[] = document.kind === "poster"
      ? document.content.scene.pageOrder.map(pageId => ({ kind: "poster", format: "png", options: { pageId, scale: 1 } }))
      : [{ kind: "scene", format: "png", options: { viewId: "default", width: 1024, height: 768 } }];
    const resourceManifestHash = nativeExportHash(refs);
    const views = selections.map(selection => ({ selection, source: document, extra: false }));
    if (document.kind === "scene" && sideView) {
      const source = structuredClone(document);
      source.content.scene.views.default = structuredClone(sideView);
      views.push({ selection: selections[0]!, source, extra: true });
    }
    const primaryHash = nativeExportHash(document);
    const defects: string[] = [];
    const renderDefects: string[] = [];
    for (const { selection, source, extra } of views) {
      signal.throwIfAborted();
      const sourceContentHash = extra ? nativeExportHash(source) : primaryHash;
      const sceneView = extra ? "Supplementary Scene silhouette view" : "Default Scene view";
      const job: NativeExportJob = { ...selection, schemaVersion: 1, exportId: randomUUID(), status: "running",
        projectId: "generation-review", artifactId: document.prototypeId, revisionId: sourceContentHash,
        createdAt: document.createdAt, updatedAt: document.updatedAt, sourceContentHash, resourceManifestHash, optionsHash: nativeExportHash(selection) };
      let rendered: NativeExportRenderedFile;
      try {
        rendered = await this.renderer.render({ job, source: { document: source, resources }, signal, inspectContent: true });
        signal.throwIfAborted();
        const inspection = rendered.contentInspection;
        if (inspection === undefined || !Number.isSafeInteger(inspection.visiblePixels) || !Number.isSafeInteger(inspection.totalPixels)
          || inspection.totalPixels !== (rendered.result.widthPx ?? 0) * (rendered.result.heightPx ?? 0)
          || inspection.totalPixels <= 0 || inspection.visiblePixels < 0 || inspection.visiblePixels > inspection.totalPixels) throw new GenerationFailure("generation_native_render_unavailable");
        if (inspection.visiblePixels < 16 && requiresVisiblePixels(source, selection, quality?.originalDocument)) { renderDefects.push(selection.kind === "poster"
          ? `Page ${JSON.stringify(selection.options.pageId)} renders blank or has fewer than 16 visible authored pixels. Put meaningful content inside its page bounds; check transforms, opacity and background-colored layers.`
          : extra ? "The supplementary side view shows fewer than 16 visible pixels. Check product depth, visibility and materials."
          : "The saved default camera shows fewer than 16 visible model pixels. Frame the actual geometry, fix scale/visibility and ensure the model is visible against the background."); continue; }
      } catch (error) {
        signal.throwIfAborted();
        // A completed export rejection is actionable; transport, capacity and
        // provenance failures must preserve the candidate for a later retry.
        if (error instanceof NativeExportRenderError && (error.code === "native_render_failed" || error.code === "poster_text_invalid")) {
          renderDefects.push(selection.kind === "poster"
            ? `Page ${JSON.stringify(selection.options.pageId)}: the real Poster PNG export failed. Check text overflow, unsupported glyphs, transforms and pixel budgets. Preserve the requested copy.${posterTextFeedback(error.details, document, selection.options.pageId)}`
            : `${sceneView}: The real Scene PNG export failed. Check the saved default view, geometry, transforms, materials and rendering budgets.`);
          continue;
        }
        throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_native_render_unavailable");
      }
      if (quality?.review !== undefined && renderDefects.length === 0) {
        signal.throwIfAborted(); quality.onReviewStart?.();
        // Review one complete page/view at a time; retain findings, not image buffers.
        const request: NativeArtifactReviewInput = { document: structuredClone(source), intent: quality.intent,
          ...(quality.originalDocument === undefined ? {} : { originalDocument: structuredClone(quality.originalDocument) }),
          selection: selection.kind === "poster" ? { kind: "poster", pageId: selection.options.pageId } : { kind: "scene", viewId: "default" },
          image: { mediaType: "image/png", base64: Buffer.from(rendered.bytes).toString("base64"), width: rendered.result.widthPx!, height: rendered.result.heightPx! }, signal,
          ...(extra ? { context: `${quality.context ?? ""}\nThis PNG uses a host-generated temporary side camera, not the authored presentation. Inspect the silhouette, occlusion, holes and joints. Do not penalize framing, background or surfaces intentionally invisible from this angle.` }
            : quality.context === undefined ? {} : { context: quality.context }), ...(quality.modelId === undefined ? {} : { modelId: quality.modelId }) };
        try {
          nativeArtifactReviewPrompt(request);
          const result = parseNativeArtifactReviewResult(await quality.review(request));
          signal.throwIfAborted();
          if (!result.approved) defects.push(`${selection.kind === "poster" ? `Page ${JSON.stringify(selection.options.pageId)}` : sceneView}: ${result.feedback.slice(0, 2000)}`);
        } catch (error) {
          signal.throwIfAborted();
          throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_native_quality_unavailable");
        }
      }
    }
    // Inspect every page before spending the single repair attempt. A first-page
    // failure must not hide independent text defects on subsequent pages.
    if (renderDefects.length) return { approved: false, feedback: renderDefects.join("\n").slice(0, 8000) };
    return quality?.review === undefined
      ? { approved: true, renderApproved: true, feedback: "Basic PNG export and visible-content checks passed. Brief accuracy, composition, readability and physical dimensions are not certified." }
      : { approved: defects.length === 0, renderApproved: true, qualityApproved: defects.length === 0,
        feedback: defects.length ? defects.join("\n").slice(0, 8000) : "Every required page/view passed basic rendering and screenshot-informed model review. Human acceptance and physical/factual accuracy remain unverified." };
  }
}
