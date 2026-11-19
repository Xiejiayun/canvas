import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { HTML_APP_INSPECTION_KEYS, parseHtmlAppInspectionExpectation, type HtmlAppInspectionExpectation } from "@societas/browser-protocol";
import { HtmlAppQualityReview, HtmlAppReviewUnavailableError, htmlAppPages, HTML_REVIEW_WIDTHS } from "./html-app-quality.js";
import type { HtmlAppInspection, HtmlAppInspector, HtmlAppInspectionProbe } from "./html-app-inspector.js";
import { GenerationFailure } from "./generation-failure.js";
import { HTML_APP_REVIEW_GUIDANCE, formatHtmlAppDesignBrief, type HtmlAppDesignBrief, type HtmlAppPlannedPage } from "./html-app-design.js";

export type HtmlReviewImage = HtmlAppInspection["screenshots"][number] & { entrypoint: string; viewport: { width: number; height: number } };
export type HtmlReviewRequest = (prompt: string, schema: Record<string, unknown>, images: HtmlReviewImage[]) => Promise<string>;

/** Limits include the encoded image data sent to the model, rather than only decoded PNG bytes. */
export const HTML_REVIEW_IMAGE_BUDGET_BYTES = 12 * 1024 * 1024;
export const HTML_REFINEMENT_IMAGE_BUDGET_BYTES = 8 * 1024 * 1024;
type InspectionKey = Extract<HtmlAppInspectionProbe, { type: "press" }>["key"];
const INSPECTION_KEYS: readonly string[] = HTML_APP_INSPECTION_KEYS;
const MAX_INTERACTION_BATCHES = 2;

const REVIEW_SCHEMA = {
  type: "object", additionalProperties: false, required: ["approved", "feedback", "probes"],
  properties: {
    approved: { type: "boolean" }, feedback: { type: "string", minLength: 1, maxLength: 8000 },
    probes: { type: "array", maxItems: 8, items: {
      type: "object", additionalProperties: false, required: ["entrypoint", "width", "type", "selector", "value", "key", "expect"],
      properties: { entrypoint: { type: "string" }, width: { type: "integer", enum: [1280, 390] },
        type: { type: "string", enum: ["click", "fill", "select", "press"] }, selector: { type: "string", minLength: 1, maxLength: 500 },
        value: { type: ["string", "null"] }, key: { type: ["string", "null"], enum: [...INSPECTION_KEYS, null] },
        expect: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["selector", "state", "value"], properties: {
          selector: { type: "string", minLength: 1, maxLength: 300 }, state: { type: "string", enum: ["visible", "hidden", "text", "value"] },
          value: { type: ["string", "null"], maxLength: 1000, description: "Exact expected text/value; null for visible/hidden. Must become true after the action, not already be true beforehand." },
        } }] } },
    } },
  },
};

interface ModelReview {
  approved: boolean; feedback: string;
  probes: Array<{ entrypoint: string; width: number; type: "click" | "fill" | "select" | "press"; selector: string; value: string | null; key: string | null; expect?: HtmlAppInspectionExpectation | null }>;
}

function readReview(text: string): ModelReview {
  const result = JSON.parse(text) as ModelReview;
  if (result === null || typeof result !== "object" || typeof result.approved !== "boolean" || typeof result.feedback !== "string" || !result.feedback.trim() || result.feedback.length > 8000 || !Array.isArray(result.probes) || result.probes.length > 8) throw new Error("The model returned an invalid visual review.");
  for (const probe of result.probes) {
    if (!probe || typeof probe.entrypoint !== "string" || ![1280, 390].includes(probe.width) || !["click", "fill", "select", "press"].includes(probe.type) || typeof probe.selector !== "string" || !probe.selector || probe.selector.length > 500
      || (probe.type === "fill" && (typeof probe.value !== "string" || probe.value.length > 4000)) || (probe.type === "select" && (typeof probe.value !== "string" || probe.value.length > 1000)) || (probe.type === "press" && (typeof probe.key !== "string" || !INSPECTION_KEYS.includes(probe.key)))) throw new Error("The model returned invalid interaction probes.");
    if (probe.expect !== undefined && probe.expect !== null) {
      const { value, ...expectation } = probe.expect as unknown as Record<string, unknown>;
      probe.expect = parseHtmlAppInspectionExpectation({ ...expectation, ...(value === null || value === undefined ? {} : { value }) });
    }
  }
  return result;
}

function imagePayloadBytes(image: HtmlReviewImage): number {
  return Buffer.byteLength(image.base64, "utf8") + Buffer.byteLength(`data:${image.mediaType};base64,`, "utf8");
}

function hasBlockingInspection(inspection: HtmlAppInspection): boolean {
  return inspection.findings.some(finding => finding.severity === "error")
    || inspection.probes.some(probe => probe.status === "failed" && probe.failureCode !== "invalid_expectation");
}

async function requestReview(request: HtmlReviewRequest, prompt: string, images: HtmlReviewImage[], signal?: AbortSignal, allowProbes = true): Promise<ModelReview> {
  signal?.throwIfAborted();
  const bytes = images.reduce((total, image) => total + imagePayloadBytes(image), 0);
  if (bytes > HTML_REVIEW_IMAGE_BUDGET_BYTES) {
    const error = new HtmlAppReviewUnavailableError(new Error(`Visual review image payload exceeds the ${HTML_REVIEW_IMAGE_BUDGET_BYTES / 1024 / 1024} MiB limit (${bytes} encoded bytes).`));
    error.message = `Visual review image payload exceeds the ${HTML_REVIEW_IMAGE_BUDGET_BYTES / 1024 / 1024} MiB limit.`;
    throw error;
  }
  let text: string;
  const schema = allowProbes ? REVIEW_SCHEMA : { ...REVIEW_SCHEMA, properties: { ...REVIEW_SCHEMA.properties, probes: { ...REVIEW_SCHEMA.properties.probes, maxItems: 0 } } };
  try { text = await request(prompt, schema, images); }
  catch (error) {
    if (error instanceof GenerationFailure || signal?.aborted) throw error;
    // A disconnected review request cannot be fixed by regenerating valid App source.
    throw new HtmlAppReviewUnavailableError(error);
  }
  signal?.throwIfAborted();
  try {
    const result = readReview(text);
    if (!allowProbes && result.probes.length > 0) throw new Error("The visual review must finish with probes: []; no further interaction batch is available.");
    return result;
  } catch (error) {
    // Invalid reviewer output is not evidence that the App source needs repair.
    throw new HtmlAppReviewUnavailableError(error);
  }
}

/** Review one page at a time; retain only a bounded representative image for each failed page. */
export async function reviewHtmlAppWithModel(document: HtmlPrototypeDocument, inspector: HtmlAppInspector, request: HtmlReviewRequest, signal?: AbortSignal, design?: { userIntent: string; designBrief?: HtmlAppDesignBrief; pagePlan?: HtmlAppPlannedPage[] }): Promise<{ approved: boolean; feedback: string; images: HtmlReviewImage[] }> {
  const feedback: string[] = [];
  const refinementImages: HtmlReviewImage[] = [];
  let refinementBytes = 0, approved = true;
  const requireInteractions = (document.purpose ?? design?.designBrief?.purpose ?? "prototype") === "prototype";
  const purposeReview = requireInteractions
    ? "This is an interactive prototype. Propose a short ordered critical-state test of the brief's primary journey and navigation using actual CSS selectors from the source: click, fill, select and press only. Use fill for editable text inputs and textareas; use select for a native single-select with value equal to an enabled option value (not its label). Use click/press for custom dropdowns. Budget at most eight actions per batch. First reach successful completion with valid input and assert the resulting summary/list/total; prioritize this before optional invalid-input cases. Include at least one pointer click on the primary submit or action button with expect describing a meaningful outcome that is false before and true after the action (press/Enter alone does not verify pointer submission or catch blur-induced layout shifts that displace the submit button and swallow the first click); use state visible/hidden with value null, or text/value with an exact expected string. Input filling, an unrelated privacy/theme toggle or a generic toast does not establish that the main workflow works. Inspect saving and affected lists/totals as applicable. Check placeholder and input-control contrast (>= 4.5:1), blur-triggered click-target shifts, and mobile (390px) fixed/sticky bar occlusion of interactive controls or drawer/dialog focus leaks; flag any defect before approving. Each viewport and each new batch starts from a fresh page; include all setup actions again, never assume earlier input persists. At most one follow-up batch can correct an invalid probe or cover a missing critical state on this unchanged source. Missing test coverage is not an App defect: request the missing probes instead of asking for a source rewrite. Return an empty probes array when review is complete or concrete source defects require repair."
    : "This is a page-design deliverable. Review each page's actual copy, required content, visual hierarchy, composition, placeholder/control contrast (>= 4.5:1), mobile fixed/sticky bar occlusion, and responsive presentation. Static presentational controls are valid. Do not reject it for absent click handlers, simulated confirmations, validation logic or other prototype behavior. Return probes: []; no interaction execution is required.";
  const directions = `${HTML_APP_REVIEW_GUIDANCE}\n${design === undefined ? "" : `Original user intent: ${design.userIntent}\n${design.designBrief === undefined ? "" : `${formatHtmlAppDesignBrief(design.designBrief)}\n`}`}Compare the chosen direction and primary task with the actual screenshots. Support each defect with its page, viewport and relevant visual state and give a focused repair. Do not change the user's style merely because another theme is familiar. Approve only a complete result with no blocking runtime/DOM findings. ${purposeReview} The layout viewport is separate from screenshot pixel dimensions: screenshots may be proportionally reduced to fit the image budget.`;

  const review = new HtmlAppQualityReview(inspector);
  for (const entrypoint of design?.pagePlan?.map(page => page.entrypoint) ?? htmlAppPages(document)) {
    signal?.throwIfAborted();
    // Keep image inputs scoped to one page; the evidence map retains only
    // source-linked findings and probe outcomes, never accumulated image bytes.
    const inspections: HtmlAppInspection[] = [];
    for (const width of HTML_REVIEW_WIDTHS) {
      signal?.throwIfAborted();
      inspections.push(await review.inspect(document, entrypoint, width, undefined, signal));
    }
    let hasBlockingFindings = inspections.some(hasBlockingInspection);
    const images = () => inspections.flatMap(result => result.screenshots.map(screenshot => ({ ...screenshot, entrypoint, viewport: result.viewport })));
    const findings = () => JSON.stringify(inspections.map(result => ({ entrypoint, viewport: result.viewport, interactiveControls: result.interactiveControls, findings: result.findings, probes: result.probes })));
    const contentBrief = design?.pagePlan?.find(page => page.entrypoint === entrypoint)?.contentBrief;
    const pageDirections = `${directions}\nCurrent page: ${JSON.stringify(entrypoint)}. Review only this page at the supplied desktop and mobile widths. Keep its design consistent with the complete App source. ${requireInteractions ? "Every probe must use this exact entrypoint; " : ""}the other pages receive separate complete reviews.${contentBrief === undefined ? "" : `\nThis page's content brief: ${JSON.stringify(contentBrief)}\nVerify that its goal, every required content item and its intended composition are actually present; a repeated shell or placeholder is incomplete.`}`;
    let judgement = await requestReview(request, `${pageDirections}\nRendered findings: ${findings()}`, images(), signal, requireInteractions);
    let batches = 0;
    while (judgement.probes.length > 0) {
      batches++;
      const groups = new Map<number, ModelReview["probes"]>();
      for (const probe of judgement.probes) {
        if (probe.entrypoint !== entrypoint) throw new HtmlAppReviewUnavailableError(new Error("The visual review requested a probe for a different App page. Review only the current page."));
        groups.set(probe.width, [...(groups.get(probe.width) ?? []), probe]);
      }
      for (const [width, probes] of groups) {
        signal?.throwIfAborted();
        const actions = probes.map(probe => ({ ...(probe.type === "click" ? { type: "click" as const, selector: probe.selector }
          : probe.type === "fill" || probe.type === "select" ? { type: probe.type, selector: probe.selector, value: probe.value! }
            : { type: "press" as const, selector: probe.selector, key: probe.key as InspectionKey }), ...(probe.expect == null ? {} : { expect: probe.expect }) }));
        const result = await review.inspect(document, entrypoint, width, actions, signal);
        hasBlockingFindings ||= hasBlockingInspection(result);
        inspections[inspections.findIndex(item => item.viewport.width === width)] = result;
      }
      const allowFollowUp = batches < MAX_INTERACTION_BATCHES && !hasBlockingFindings;
      const nextStep = allowFollowUp
        ? "If a critical result/edit state is untested or an expectation was invalid, request one fresh, complete follow-up batch on the SAME source. Otherwise return probes: [] and give your assessment."
        : hasBlockingFindings
          ? "A blocking browser finding or real interaction failure needs source repair. Return probes: [] and assess the failure; another batch cannot establish approval by hiding it."
          : "The interaction budget is exhausted. Return probes: [] in this final assessment. Do not claim unobserved states passed.";
      // Replace only the latest images to bound payloads. The quality review keeps
      // all source-matched failures; a later successful batch cannot erase them.
      judgement = await requestReview(request, `${pageDirections}\nThe requested interactions have now run (batch ${batches} of ${MAX_INTERACTION_BATCHES}). Inspect every supplied state image, including intermediate after-probe-N screenshots, not just the first and last. Check the critical states against the brief and verify that derived lists, counts and details stay consistent. ${nextStep} Do not mistake a dispatched click for the expected business outcome.\nRendered findings: ${findings()}\nOutstanding checks from all batches on this source: ${JSON.stringify(review.missing(document, [entrypoint]))}`, images(), signal, allowFollowUp);
    }
    const remaining = review.missing(document, [entrypoint]);
    const pageApproved = judgement.approved && remaining.length === 0;
    approved &&= pageApproved;
    feedback.push(`${entrypoint}: ${judgement.feedback}`, ...remaining);
    if (!pageApproved) {
      // Prefer the screen containing a failed action or DOM finding, then an
      // after-action screen. At most one representative is retained per page.
      const candidates = [...inspections].sort((a, b) => {
        const failed = (result: HtmlAppInspection) => Number(result.findings.some(finding => finding.severity === "error") || result.probes.some(probe => probe.status === "failed"));
        return failed(b) - failed(a);
      }).flatMap(result => [...result.screenshots].reverse().map(screenshot => ({ ...screenshot, entrypoint, viewport: result.viewport })));
      const representative = candidates.find(image => refinementBytes + imagePayloadBytes(image) <= HTML_REFINEMENT_IMAGE_BUDGET_BYTES);
      if (representative !== undefined) {
        refinementImages.push(representative); refinementBytes += imagePayloadBytes(representative);
      } else {
        feedback.push(`${entrypoint}: its screenshots were reviewed; no image is attached for refinement because it would exceed the ${HTML_REFINEMENT_IMAGE_BUDGET_BYTES / 1024 / 1024} MiB image budget. Apply the textual findings above.`);
      }
    }
  }
  const remaining = review.missing(document);
  if (remaining.length > 0) {
    approved = false;
    feedback.push(...remaining.filter(item => !feedback.includes(item)));
  }
  return { approved, feedback: feedback.join("\n"), images: refinementImages };
}
