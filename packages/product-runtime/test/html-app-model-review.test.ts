import assert from "node:assert/strict";
import test from "node:test";
import { reviewHtmlAppWithModel, HTML_REVIEW_IMAGE_BUDGET_BYTES, HTML_REFINEMENT_IMAGE_BUDGET_BYTES, type HtmlReviewImage } from "../src/html-app-model-review.js";
import { HtmlAppReviewUnavailableError } from "../src/html-app-quality.js";
import type { HtmlAppInspector } from "../src/html-app-inspector.js";
import { OpenAiPrototypeGenerationProvider } from "../src/prototype-generation-provider.js";
import { GenerationFailure } from "../src/generation-failure.js";
import { htmlAppDocument, htmlAppResponse } from "./fixtures/html-app.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";

function multiPageDocument(count = 3, purpose: "design" | "prototype" = "design") {
  const document = { ...htmlAppDocument(), purpose };
  for (let index = 1; index < count; index++) document.files.push({ path: `page-${index}.html`, content: document.files[0]!.content });
  return document;
}

function inspector(options: { image?: string; probeImage?: string; interactive?: boolean; observe?: (input: Parameters<HtmlAppInspector["inspect"]>[0]) => void } = {}): HtmlAppInspector {
  return { async inspect(input) {
    options.observe?.(input);
    const labels: HtmlReviewImage["label"][] = ["initial", ...(input.probes ?? []).map((_probe, index) => index === input.probes!.length - 1 ? "after-probes" as const : `after-probe-${index + 1}` as HtmlReviewImage["label"])];
    return {
      schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport,
      screenshots: labels.map(label => ({ label, mediaType: "image/png", base64: input.probes?.length ? options.probeImage ?? options.image ?? "cG5n" : options.image ?? "cG5n",
        // This fixture deliberately understates decoded size: payload budgeting must use actual encoded data.
        bytes: 3, sha256: `sha256:${"1".repeat(64)}`, ...input.viewport })),
      interactiveControls: options.interactive ? 1 : 0, findings: [],
      probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: "passed" })), rendererVersion: "unit-fixture",
    };
  } };
}

function payloadBytes(images: HtmlReviewImage[]): number {
  return images.reduce((sum, image) => sum + Buffer.byteLength(image.base64) + Buffer.byteLength(`data:${image.mediaType};base64,`), 0);
}

const approved = (feedback = "The page is complete.") => JSON.stringify({ approved: true, feedback, probes: [] });

test("visual review evaluates the chosen direction and task while identifying scaled screenshots by layout viewport", async () => {
  const brief = htmlDesignBriefFixture({ audience: "Experienced dispatchers processing many exceptions per shift.", visualDirection: "Dense monochrome operations table with amber exception markers; prioritize scan speed and keyboard work." });
  const base = inspector();
  const result = await reviewHtmlAppWithModel(multiPageDocument(1), { async inspect(input) {
    const result = await base.inspect(input);
    result.screenshots = result.screenshots.map(image => ({ ...image, width: Math.round(image.width * .8), height: Math.round(image.height * .8) }));
    return result;
  } }, async (prompt, _schema, images) => {
    assert.match(prompt, /Dense monochrome operations table/);
    assert.match(prompt, /Original user intent: Keep a dense dispatcher workflow/);
    assert.match(prompt, /do not score it against a preferred house theme/);
    assert.deepEqual(images.map(image => image.viewport.width), [1280, 390]);
    assert.deepEqual(images.map(image => image.width), [1024, 312]);
    return approved("The dense hierarchy supports dispatch scanning and preserves the requested amber markers.");
  }, undefined, { userIntent: "Keep a dense dispatcher workflow", designBrief: brief });
  assert.equal(result.approved, true);
});

test("every page is reviewed at both widths before the next page is rendered", async () => {
  const document = multiPageDocument();
  let inspections = 0;
  const reviewed: string[] = [];
  const result = await reviewHtmlAppWithModel(document, inspector({ observe: () => inspections++ }), async (prompt, _schema, images) => {
    assert.equal(inspections, 2 * (reviewed.length + 1), "Rendering must stay within one page instead of collecting the entire App");
    assert.deepEqual(images.map(image => image.width), [1280, 390]);
    assert.equal(new Set(images.map(image => image.entrypoint)).size, 1);
    const entrypoint = images[0]!.entrypoint;
    assert.ok(prompt.includes(`Current page: ${JSON.stringify(entrypoint)}`));
    reviewed.push(entrypoint);
    return approved(`Reviewed ${entrypoint}.`);
  });
  assert.deepEqual(reviewed, ["index.html", "page-1.html", "page-2.html"]);
  assert.equal(result.approved, true);
  assert.deepEqual(result.images, [], "Approved page images must not accumulate in the refinement result");
  for (const page of reviewed) assert.ok(result.feedback.includes(`Reviewed ${page}.`));
});

test("each page gets its own primary-flow probes and final before/after assessment", async () => {
  const document = multiPageDocument(2, "prototype");
  const requests: Array<{ page: string; labels: string[] }> = [];
  const probedWidths: number[] = [];
  const result = await reviewHtmlAppWithModel(document, inspector({ interactive: true, observe: input => { if (input.probes?.length) probedWidths.push(input.viewport.width); } }), async (_prompt, _schema, images) => {
    assert.equal(new Set(images.map(image => image.entrypoint)).size, 1);
    const page = images[0]!.entrypoint, labels = images.map(image => image.label);
    requests.push({ page, labels });
    if (!labels.includes("after-probes")) return JSON.stringify({ approved: true, feedback: "Exercise booking.", probes: [{ entrypoint: page, width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#confirmation", state: "visible", value: null } }] });
    return approved("The local confirmation is visible after the action.");
  });
  assert.deepEqual(requests.map(request => request.page), ["index.html", "index.html", "page-1.html", "page-1.html"]);
  assert.deepEqual(requests[1]!.labels, ["initial", "initial", "after-probes"]);
  assert.deepEqual(probedWidths, [390, 390]);
  assert.equal(result.approved, true);
});

test("one rejected page prevents approval without skipping reviews of subsequent pages", async () => {
  const reviewed: string[] = [];
  const result = await reviewHtmlAppWithModel(multiPageDocument(), inspector(), async (_prompt, _schema, images) => {
    const page = images[0]!.entrypoint; reviewed.push(page);
    return JSON.stringify({ approved: page !== "page-1.html", feedback: `Specific feedback for ${page}`, probes: [] });
  });
  assert.deepEqual(reviewed, ["index.html", "page-1.html", "page-2.html"]);
  assert.equal(result.approved, false);
  assert.deepEqual(result.images.map(image => image.entrypoint), ["page-1.html"]);
  assert.match(result.feedback, /Specific feedback for page-1\.html/u);
});

test("all failed-page feedback survives when only some representative images fit the refinement budget", async () => {
  const document = multiPageDocument(8), image = "A".repeat(2 * 1024 * 1024);
  const reviewed: string[] = [];
  const result = await reviewHtmlAppWithModel(document, inspector({ image }), async (_prompt, _schema, images) => {
    assert.ok(payloadBytes(images) <= HTML_REVIEW_IMAGE_BUDGET_BYTES);
    const page = images[0]!.entrypoint; reviewed.push(page);
    return JSON.stringify({ approved: false, feedback: `Repair the unique layout defect on ${page}.`, probes: [] });
  });
  assert.equal(reviewed.length, 8);
  assert.equal(result.approved, false);
  assert.ok(result.images.length > 0 && result.images.length < reviewed.length);
  assert.equal(new Set(result.images.map(image => image.entrypoint)).size, result.images.length);
  assert.ok(payloadBytes(result.images) <= HTML_REFINEMENT_IMAGE_BUDGET_BYTES);
  for (const page of reviewed) assert.ok(result.feedback.includes(`Repair the unique layout defect on ${page}.`));
  assert.match(result.feedback, /no image is attached for refinement/u);
});

test("a mobile interaction failure supplies its after-action image as the page representative", async () => {
  const base = inspector({ interactive: true });
  const result = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), { async inspect(input) {
    const result = await base.inspect(input);
    if (input.probes?.length) result.probes = result.probes.map(probe => ({ ...probe, status: "failed" }));
    return result;
  } }, async (_prompt, _schema, images) => images.some(image => image.label === "after-probes") ? approved("The screenshot looks good.")
    : JSON.stringify({ approved: true, feedback: "Check the mobile primary action.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#confirmation", state: "visible", value: null } }] }));
  assert.equal(result.approved, false, "A model approval cannot hide a failed browser action");
  assert.equal(result.images[0]?.width, 390);
  assert.equal(result.images[0]?.label, "after-probes");
  assert.match(result.feedback, /click #book failed/u);
});

test("cross-page probes cannot skip the current page's independent review", async () => {
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(2, "prototype"), inspector(), async () => JSON.stringify({ approved: true, feedback: "Probe another page.", probes: [{ entrypoint: "page-1.html", width: 390, type: "click", selector: "#book", value: null, key: null }] })), error => error instanceof HtmlAppReviewUnavailableError && error.cause instanceof Error && /different App page/u.test(error.cause.message));
});

test("model review forwards native option values and still requires the saved primary result", async () => {
  const actions: unknown[] = [];
  const result = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), inspector({ interactive: true, observe: input => { if (input.probes?.length) actions.push(input.probes); } }), async (prompt, schema, images) => {
    assert.match(prompt, /native single-select.*enabled option value/);
    const types = (schema.properties as { probes: { items: { properties: { type: { enum: string[] } } } } }).probes.items.properties.type.enum;
    assert.ok(types.includes("select"));
    return images.some(image => image.label === "after-probes") ? approved("The reassigned task appears under the new owner after saving.") : JSON.stringify({ approved: false, feedback: "Verify reassignment and saving.", probes: [
      { entrypoint: "index.html", width: 390, type: "select", selector: "#assignee", value: "zhou", key: null, expect: { selector: "#assignee", state: "value", value: "zhou" } },
      { entrypoint: "index.html", width: 390, type: "click", selector: "#save", value: null, key: null, expect: { selector: "#zhou-task", state: "visible", value: null } },
    ] });
  });
  assert.deepEqual(actions, [[
    { type: "select", selector: "#assignee", value: "zhou", expect: { selector: "#assignee", state: "value", value: "zhou" } },
    { type: "click", selector: "#save", expect: { selector: "#zhou-task", state: "visible" } },
  ]]);
  assert.equal(result.approved, true);
  for (const value of [null, "x".repeat(1001)]) await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), inspector(), async () => JSON.stringify({ approved: false, feedback: "Invalid selection", probes: [
    { entrypoint: "index.html", width: 390, type: "select", selector: "#assignee", value, key: null, expect: null },
  ] })), HtmlAppReviewUnavailableError);
});

const bookingProbe = (selector: string) => JSON.stringify({ approved: false, feedback: "The result still needs a rendered check on this source.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector, value: null, key: null,
  expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] });

test("an incomplete primary-flow review can request one follow-up without regenerating the App", async () => {
  let generations = 0, reviews = 0;
  const hashes: string[] = [];
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000,
    htmlAppInspector: inspector({ interactive: true, observe: input => hashes.push(input.htmlContentHash) }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      let response: string;
      if (isHtmlDesignRequest(body)) response = JSON.stringify(htmlDesignBriefFixture());
      else if (body.text?.format?.name === "canvas_html_visual_review") {
        reviews++;
        if (reviews === 3) assert.equal(body.text.format.schema.properties.probes.maxItems, 0, "The final review must disallow more actions");
        response = reviews < 3 ? bookingProbe(reviews === 1 ? "#open" : "#book") : approved("The complete booking result is verified.");
      } else { generations++; response = JSON.stringify(htmlAppResponse()); }
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: response }] }] }), { status: 200 });
    },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "follow-up-review", intent: "Make a complete booking App", now: "2026-09-14" });
  assert.equal(generations, 1);
  assert.equal(reviews, 3);
  assert.equal(hashes.length, 4, "Two initial viewports plus two independent interaction batches");
  assert.equal(new Set(hashes).size, 1, "All review evidence must match the unchanged source");
  assert.deepEqual(result.progress?.warnings ?? [], []);
  assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "complete");
});

for (const invalidExpectation of [true, false]) {
  test(`a follow-up ${invalidExpectation ? "corrects an invalid expectation" : "cannot erase a real interaction failure"} on unchanged source`, async () => {
    let batches = 0, requests = 0;
    const base = inspector({ interactive: true });
    const result = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), { async inspect(input) {
      const result = await base.inspect(input);
      if (input.probes?.length && ++batches === 1) {
        result.probes = result.probes.map(probe => ({ ...probe, status: "failed", ...(invalidExpectation ? { failureCode: "invalid_expectation" as const } : {}), message: invalidExpectation ? "Already true before action" : "Booking did not save" }));
        result.findings = [{ severity: invalidExpectation ? "warning" : "error", code: invalidExpectation ? "interaction_expectation_invalid" : "interaction_failed", message: invalidExpectation ? "Already true before action" : "Booking did not save" }];
      }
      return result;
    } }, async (prompt, schema) => {
      requests++;
      if (requests === 2 && !invalidExpectation) {
        assert.equal((schema.properties as { probes: { maxItems: number } }).probes.maxItems, 0, "A real failure cannot be hidden by repeating even the same batch");
        assert.match(prompt, /Booking did not save/);
        return approved("The reviewer overlooked the failure.");
      }
      if (requests === 2) assert.match(prompt, /fresh, complete follow-up batch on the SAME source/);
      if (requests === 3) {
        assert.equal((schema.properties as { probes: { maxItems: number } }).probes.maxItems, 0);
        if (!invalidExpectation) assert.match(prompt, /Booking did not save/);
        return approved("The last action worked.");
      }
      return bookingProbe(requests === 1 ? "#open" : "#book");
    });
    assert.equal(batches, invalidExpectation ? 2 : 1);
    assert.equal(result.approved, invalidExpectation);
    if (!invalidExpectation) assert.match(result.feedback, /Booking did not save/);
  });
}

test("a reviewer that exceeds the follow-up budget stops without another source generation", async () => {
  let generations = 0, reviews = 0, batches = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000,
    htmlAppInspector: inspector({ interactive: true, observe: input => { if (input.probes?.length) batches++; } }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      let response: string;
      if (isHtmlDesignRequest(body)) response = JSON.stringify(htmlDesignBriefFixture());
      else if (body.text?.format?.name === "canvas_html_visual_review") { reviews++; response = bookingProbe("#book"); }
      else { generations++; response = JSON.stringify(htmlAppResponse()); }
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: response }] }] }), { status: 200 });
    },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "bounded-follow-up", intent: "Make a complete booking App", now: "2026-09-14" });
  assert.equal(generations, 1);
  assert.equal(reviews, 3);
  assert.equal(batches, 2);
  assert.equal(result.document.kind, "html");
  assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
  assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
});

test("malformed reviewer output is unavailable evidence, not a reason to rewrite valid source", async () => {
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(1), inspector(), async () => "not JSON"), HtmlAppReviewUnavailableError);
});

test("model approval cannot turn action-only probes into verified prototype outcomes", async () => {
  const result = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), inspector({ interactive: true }), async (prompt, schema, images) => {
    assert.match(prompt, /primary journey and navigation/);
    const properties = (schema.properties as { probes: { items: { required: string[] } } }).probes.items;
    assert.ok(properties.required.includes("expect"));
    return images.some(image => image.label === "after-probes") ? approved("The button was clicked.")
      : JSON.stringify({ approved: true, feedback: "Exercise booking.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: null }] });
  });
  assert.equal(result.approved, false);
  assert.match(result.feedback, /expected outcome/);
});

test("whole-App review rejects entirely static Prototypes while allowing static supporting pages", async () => {
  const document = multiPageDocument(2, "prototype");
  const staticResult = await reviewHtmlAppWithModel(document, inspector(), async () => approved());
  assert.equal(staticResult.approved, false);
  assert.match(staticResult.feedback, /completely static App/);
  const interactiveResult = await reviewHtmlAppWithModel(document, inspector(), async (_prompt, _schema, images) => {
    if (images[0]!.entrypoint === "index.html" && !images.some(image => image.label === "after-probes")) {
      return JSON.stringify({ approved: true, feedback: "Exercise the primary booking outcome.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null,
        expect: { selector: "#confirmation", state: "visible", value: null } }] });
    }
    return approved();
  });
  assert.equal(interactiveResult.approved, true);
});

test("oversized initial image payload fails explicitly before calling the model reviewer", async () => {
  let calls = 0, inspections = 0;
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(2), inspector({ image: "A".repeat(7 * 1024 * 1024), observe: () => inspections++ }), async () => { calls++; return approved(); }), error => error instanceof HtmlAppReviewUnavailableError && /12 MiB/u.test(error.message));
  assert.equal(calls, 0);
  assert.equal(inspections, 2, "The failure must not start rendering other pages");
});

test("the before/after review has the same encoded-image budget", async () => {
  let calls = 0;
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), inspector({ image: "A".repeat(4 * 1024 * 1024), probeImage: "A".repeat(5 * 1024 * 1024) }), async () => {
    calls++;
    return JSON.stringify({ approved: true, feedback: "Check booking.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null }] });
  }), error => error instanceof HtmlAppReviewUnavailableError && /12 MiB/u.test(error.message));
  assert.equal(calls, 1, "Oversized after-action images must not reach a second model request");
});

test("review transport failures are terminal while existing provider failure codes are preserved", async () => {
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(), inspector(), async () => { throw new TypeError("fetch failed"); }), HtmlAppReviewUnavailableError);
  const failure = new GenerationFailure("generation_upstream_rejected");
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(), inspector(), async () => { throw failure; }), error => error === failure);
});

test("cancellation between viewport inspections stops before more rendering or model requests", async () => {
  const controller = new AbortController(), reason = new Error("cancelled by caller");
  let inspections = 0, requests = 0;
  await assert.rejects(reviewHtmlAppWithModel(multiPageDocument(), inspector({ observe: () => { inspections++; controller.abort(reason); } }), async () => { requests++; return approved(); }, controller.signal), error => error === reason);
  assert.equal(inspections, 1);
  assert.equal(requests, 0);
});

test("image capacity failure preserves the draft without spending model calls regenerating valid App source", async () => {
  let generations = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000,
    htmlAppInspector: inspector({ image: "A".repeat(7 * 1024 * 1024) }),
    fetchImpl: async (_url, init) => { const planning = isHtmlDesignRequest(JSON.parse(String(init?.body))); if (!planning) generations++; return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(planning ? htmlDesignBriefFixture() : htmlAppResponse()) }] }] }), { status: 200 }); },
  });
  const result = await provider.generate({ kind: "web", prototypeId: "bounded-review", intent: "Make a complete App", now: "2026-09-14" });
  assert.equal(result.document.kind, "html");
  assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
  assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
  assert.equal(generations, 1);
});

test("prototype model review rejects press-only Enter verification and prompts for pointer click, blur-shift, contrast and mobile bar occlusion checks", async () => {
  let capturedPrompt = "";
  const result = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), inspector({ interactive: true }), async (prompt, _schema, images) => {
    if (!capturedPrompt) capturedPrompt = prompt;
    return images.some(image => image.label === "after-probes")
      ? approved("Submitted via Enter key.")
      : JSON.stringify({
        approved: false,
        feedback: "Submit via Enter.",
        probes: [
          { entrypoint: "index.html", width: 1280, type: "fill", selector: "#email", value: "bad", key: null, expect: null },
          { entrypoint: "index.html", width: 1280, type: "press", selector: "#email", value: null, key: "Enter", expect: { selector: "#error", state: "visible", value: null } },
        ],
      });
  });
  assert.match(capturedPrompt, /pointer click/iu);
  assert.match(capturedPrompt, /blur-induced layout shifts/iu);
  assert.match(capturedPrompt, /4\.5:1/u);
  assert.match(capturedPrompt, /fixed\/sticky bar occlusion|fixed or sticky headers, bottom action bars/iu);
  assert.equal(result.approved, false, "Press-only Enter probes must not satisfy prototype pointer-click verification");
  assert.match(result.feedback, /pointer click/iu);
});

test("model approval cannot bypass low placeholder contrast errors or mobile fixed-bar probe occlusion", async () => {
  const base = inspector({ interactive: true });
  const contrastResult = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), { async inspect(input) {
    const result = await base.inspect(input);
    result.findings = [{ severity: "error", code: "low_input_contrast", message: "Input placeholder contrast is approximately 4.30:1; use at least 4.5:1." }];
    return result;
  } }, async (_prompt, _schema, images) => images.some(image => image.label === "after-probes")
    ? approved("Looks readable.")
    : JSON.stringify({ approved: true, feedback: "Check submit.", probes: [{ entrypoint: "index.html", width: 1280, type: "click", selector: "#submit", value: null, key: null, expect: { selector: "#summary", state: "visible", value: null } }] }));
  assert.equal(contrastResult.approved, false);
  assert.match(contrastResult.feedback, /4\.30:1/);

  const occlusionResult = await reviewHtmlAppWithModel(multiPageDocument(1, "prototype"), { async inspect(input) {
    const result = await base.inspect(input);
    if (input.probes?.length) result.probes = result.probes.map(probe => ({ ...probe, status: "failed", message: "Probe target is obscured." }));
    return result;
  } }, async (_prompt, _schema, images) => images.some(image => image.label === "after-probes")
    ? approved("Mobile controls look fine.")
    : JSON.stringify({ approved: true, feedback: "Check mobile bottom control.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#end-time", value: null, key: null, expect: { selector: "#end-time", state: "visible", value: null } }] }));
  assert.equal(occlusionResult.approved, false);
  assert.match(occlusionResult.feedback, /Probe target is obscured/);
});
