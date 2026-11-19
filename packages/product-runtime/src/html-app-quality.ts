import { createHash, randomUUID } from "node:crypto";
import { renderHtmlPrototypeHtml, type HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import type { HtmlAppInspection, HtmlAppInspector } from "./html-app-inspector.js";
import { HTML_FORM_REVIEW_GUIDANCE } from "./html-app-design.js";

export const HTML_REVIEW_WIDTHS = [1280, 390] as const;

export const HTML_VISUAL_REVIEW_GUIDANCE = `A real isolated browser is available through inspect_canvas_app. Include a review TODO before final submission. Build one complete screen, publish it, and inspect it before extending the design to the remaining screens. Call inspect_canvas_app with artifact.json, an HTML entrypoint, and width 1280 or 390. The tool returns real screenshots, runtime/DOM findings and optional interaction results. Look at the images: assess composition, hierarchy, reading size, whitespace, contrast (>= 4.5:1 for normal text, input values and placeholders), responsive navigation, mobile fixed/sticky bar occlusion of interactive controls, and content density. For prototype purpose, exercise the brief's primary journey and navigation using ordered click/fill/select/press probes. Use fill for editable text inputs or textareas, and select for native single-selects by exact enabled option value (not its label); custom dropdowns use click/press. At least one pointer click on the primary submit or action control must assert a meaningful outcome with expect: {selector, state: "visible" | "hidden" | "text" | "value", value?}; keyboard press (such as Enter) alone does not satisfy pointer verification; text/value compare exact values (text normalizes whitespace). The expectation must be unsatisfied before and satisfied after the action. Verify form opening, validation, saving and affected lists/totals as applicable; a privacy/theme toggle or generic toast cannot substitute for the requested business flow. Filled input alone and dispatched actions without outcome assertions do not verify the journey. ${HTML_FORM_REVIEW_GUIDANCE} For design purpose, compare each page with its planned copy and composition; presentational controls may be static and probes are optional. Fix concrete defects, then inspect again. Before submission every HTML entrypoint must have current desktop (1280px) and mobile (390px) screenshots without blocking findings. Shared source changes invalidate earlier screenshots, so finish shared styles before the final complete review. Validation alone cannot complete visual review. Describe actual observations and repairs in the review TODO result; never claim aesthetics from the absence of DOM errors.`;

export function htmlAppSourceHash(document: HtmlPrototypeDocument): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({
    name: document.name, preset: document.preset, purpose: document.purpose ?? "prototype", entrypoint: document.entrypoint,
    defaultViewport: document.defaultViewport,
    files: [...document.files].sort((a, b) => a.path.localeCompare(b.path)),
  })).digest("hex")}`;
}

export function htmlAppPages(document: HtmlPrototypeDocument): string[] {
  return [document.entrypoint, ...document.files.map(file => file.path).filter(path => /\.html?$/iu.test(path) && path !== document.entrypoint)];
}

function hasVerifiedInteraction(inspection: Pick<HtmlAppInspection, "probes">): boolean {
  return !inspection.probes.some(probe => probe.failureCode === "invalid_expectation")
    && inspection.probes.some(probe => probe.status === "passed" && probe.type === "click" && probe.expect !== undefined);
}

export class HtmlAppReviewUnavailableError extends Error {
  constructor(cause: unknown) {
    super("The App could not be visually inspected. Check the isolated browser runner and try again.", { cause });
    this.name = "HtmlAppReviewUnavailableError";
  }
}

export class HtmlAppQualityReview {
  readonly #inspector: HtmlAppInspector;
  readonly #reviews = new Map<string, { sourceHash: string; runs: Map<string, Pick<HtmlAppInspection, "findings" | "probes" | "interactiveControls">> }>();

  constructor(inspector: HtmlAppInspector) { this.#inspector = inspector; }

  async inspect(document: HtmlPrototypeDocument, entrypoint: string, width: number,
    probes?: Parameters<HtmlAppInspector["inspect"]>[0]["probes"], signal?: AbortSignal): Promise<HtmlAppInspection> {
    if (!htmlAppPages(document).includes(entrypoint)) throw new Error("Inspect an existing HTML entrypoint from this App.");
    if (![320, 390, 768, 1280].includes(width)) throw new Error("Inspection width must be 320, 390, 768 or 1280 pixels.");
    const html = renderHtmlPrototypeHtml({ ...document, entrypoint });
    const htmlContentHash = `sha256:${createHash("sha256").update(html).digest("hex")}`;
    const viewport = { width, height: width <= 390 ? 844 : 800 };
    let inspection: HtmlAppInspection;
    try {
      inspection = await this.#inspector.inspect({
        inspectionId: `quality-${randomUUID()}`, html, htmlContentHash, viewport,
        ...(probes === undefined ? {} : { probes }), ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) { throw new HtmlAppReviewUnavailableError(error); }
    if (inspection.htmlContentHash !== htmlContentHash || inspection.viewport.width !== width || inspection.viewport.height !== viewport.height || inspection.screenshots.length === 0) {
      throw new HtmlAppReviewUnavailableError(new Error("HTML inspection evidence does not match the requested source and viewport."));
    }
    const key = `${entrypoint}:${width}`, sourceHash = htmlAppSourceHash(document);
    const previous = this.#reviews.get(key);
    const runs = previous?.sourceHash === sourceHash ? previous.runs : new Map<string, Pick<HtmlAppInspection, "findings" | "probes" | "interactiveControls">>();
    // An empty-probe screenshot cannot erase a failing interaction on unchanged source.
    runs.set(JSON.stringify(probes ?? []), { findings: inspection.findings, probes: inspection.probes, interactiveControls: inspection.interactiveControls });
    this.#reviews.set(key, { sourceHash, runs });
    return inspection;
  }

  missing(document: HtmlPrototypeDocument, entrypoints: readonly string[] = htmlAppPages(document)): string[] {
    const sourceHash = htmlAppSourceHash(document);
    const missing = entrypoints.flatMap(page => {
      const missing = HTML_REVIEW_WIDTHS.flatMap(width => {
        const record = this.#reviews.get(`${page}:${width}`);
        if (record === undefined || record.sourceHash !== sourceHash) return [`${page} at ${width}px needs a current screenshot`];
        const runs = [...record.runs.values()];
        const errors = runs.flatMap(inspection => inspection.findings.filter(finding => finding.severity === "error"));
        const failedProbes = runs.flatMap(inspection => inspection.probes.filter(probe => probe.status === "failed" && probe.failureCode !== "invalid_expectation"));
        return [...errors.map(finding => `${page} at ${width}px: ${finding.message}`),
          ...failedProbes.map(probe => `${page} at ${width}px: ${probe.type} ${probe.selector} failed${probe.message ? `: ${probe.message}` : ""}`)];
        });
      const current = HTML_REVIEW_WIDTHS.flatMap(width => {
        const record = this.#reviews.get(`${page}:${width}`);
        return record?.sourceHash === sourceHash ? [...record.runs.values()] : [];
      });
      if (document.purpose !== "design" && current.some(inspection => inspection.interactiveControls > 0) && !current.some(hasVerifiedInteraction)) {
        missing.push(`${page} has interactive controls; test its primary flow with a pointer click probe asserting an expected outcome via expect (press/Enter alone does not verify pointer submission)`);
      }
      return [...new Set(missing)];
    });
    const pages = htmlAppPages(document);
    if (document.purpose !== "design" && pages.length === entrypoints.length && pages.every(page => entrypoints.includes(page))
      && ![...this.#reviews.values()].some(record => record.sourceHash === sourceHash && [...record.runs.values()].some(hasVerifiedInteraction))) {
      missing.push("The prototype needs at least one working primary interaction with a pointer click and an expected outcome; a completely static App cannot complete Prototype output");
    }
    return missing;
  }

  assertReviewed(document: HtmlPrototypeDocument): void {
    const missing = this.missing(document);
    if (missing.length > 0) throw new Error(`HTML App needs rendered review before submission. ${missing.slice(0, 12).join("; ")}. Use inspect_canvas_app, repair findings and review the current screenshots.`);
  }
}
