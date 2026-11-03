import assert from "node:assert/strict";
import test from "node:test";

import { OpenAiPrototypeGenerationProvider, buildDocument } from "../src/prototype-generation-provider.js";
import { HTML_APP_PAGE_PLAN_SCHEMA } from "../src/html-app-design.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { htmlAppDocument } from "./fixtures/html-app.js";

const input = { kind: "web" as const, prototypeId: "purpose-pages", intent: "Design two complete museum exhibition pages, with finished copy and composition; no working booking flow is needed.", now: "2026-09-14T00:00:00.000Z" };
const pages = [
  { id: "overview", title: "Exhibition overview", entrypoint: "index.html", contentBrief: { goal: "Introduce the museum's Material Futures exhibition.", requiredContent: ["Material Futures exhibition title", "Dates: 12 October to 8 December", "A clear visual ticket button"], composition: "A strong type-led exhibition title followed by a concise date panel and supporting copy." } },
  { id: "visit", title: "Plan your visit", entrypoint: "visit.html", contentBrief: { goal: "Explain visiting hours and access information.", requiredContent: ["Tuesday to Sunday, 10:00 to 18:00", "Step-free entrance on Gallery Street"], composition: "Readable practical information grouped into opening hours and access, with generous paragraph spacing." } },
];
const source = { name: "Material Futures", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [
  { path: "index.html", content: '<!doctype html><html lang="en"><head><title>Material Futures</title></head><body><h1>Material Futures</h1><p>12 October to 8 December</p><button>Get tickets</button></body></html>' },
  { path: "visit.html", content: '<!doctype html><html lang="en"><head><title>Plan your visit</title></head><body><h1>Plan your visit</h1><p>Tuesday to Sunday, 10:00 to 18:00</p><p>Step-free entrance on Gallery Street</p><button>Book a visit</button></body></html>' },
] };
function response(protocol: string, value: unknown) {
  const text = JSON.stringify(value);
  return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text }] }] } : { choices: [{ message: { content: text } }] });
}
function format(body: Record<string, unknown>, protocol: string) {
  return protocol === "openai-responses" ? (body["text"] as { format: Record<string, unknown> }).format : (body["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
}

test("materializing the legacy prototype default cannot mask a no-op edit, while an explicit design switch is effective", () => {
  const original = htmlAppDocument(input.prototypeId, input.now);
  const editing = { ...input, artifactEdit: { document: original, scope: "prototype" as const, semanticObjectIds: [] } };
  assert.throws(() => buildDocument(original, { ...editing, purpose: "prototype" }), /no effective changes/u);
  assert.throws(() => buildDocument(original, editing), /no effective changes/u);
  const switched = buildDocument(original, { ...editing, purpose: "design" });
  assert.equal(switched.kind === "html" && switched.purpose, "design");
  assert.deepEqual(switched.kind === "html" && switched.files, original.files);
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} locks a new App to prototype when automatic output receives a design request`, async () => {
    const intent = "设计一款 iOS 记账App，工业风，有些赛博朋克的感觉";
    let designCalls = 0, sourceCalls = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        assert.ok(JSON.stringify(body).includes(intent));
        if (isHtmlDesignRequest(body)) {
          designCalls++;
          return response(protocol, htmlDesignBriefFixture({ purpose: designCalls === 1 ? "design" : "prototype" }));
        }
        assert.equal(designCalls, 2, "The model must correct a static design classification before authoring source.");
        assert.equal(format(body, protocol)["name"], "canvas_html_app");
        sourceCalls++;
        return response(protocol, { ...source, preset: "mobile", defaultViewport: { width: 390, height: 844 } });
      },
    });
    const result = await provider.generate({ ...input, kind: "mobile", intent });
    assert.equal(result.document.kind === "html" && result.document.purpose, "prototype");
    assert.equal(result.designBrief?.purpose, "prototype");
    assert.equal(result.pagePlan, undefined);
    assert.equal(designCalls, 2); assert.equal(sourceCalls, 1);
  });

  test(`${protocol} honors explicit page design, plans full page content and reviews static controls visually`, async () => {
    const phases: string[] = [], inspected: Array<{ width: number; probes: unknown }> = [], reviewPrompts: string[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(value => inspected.push({ width: value.viewport.width, probes: value.probes })),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
        phases.push(String(schema["name"]));
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture({ purpose: "design", primaryTask: "Understand the exhibition and plan a visit from complete page content." }));
        if (schema["name"] === "canvas_html_page_plan") { assert.deepEqual(schema["schema"], HTML_APP_PAGE_PLAN_SCHEMA); return response(protocol, { pages }); }
        if (schema["name"] === "canvas_html_app") {
          assert.match(JSON.stringify(body), /Page content plan/);
          assert.match(JSON.stringify(body), /Presentational controls may remain static/);
          return response(protocol, source);
        }
        assert.equal(schema["name"], "canvas_html_visual_review");
        assert.equal((schema["schema"] as { properties: { probes: { maxItems: number } } }).properties.probes.maxItems, 0);
        const prompt = JSON.stringify(body); reviewPrompts.push(prompt);
        assert.match(prompt, /Static presentational controls are valid/);
        return response(protocol, { approved: true, feedback: "This page has complete copy and deliberate composition matching its content brief.", probes: [] });
      },
    });
    const result = await provider.generate({ ...input, purpose: "design" });
    assert.equal(result.document.kind, "html");
    assert.equal(result.document.kind === "html" && result.document.purpose, "design");
    assert.equal(result.designBrief?.purpose, "design"); assert.deepEqual(result.pagePlan, pages);
    assert.deepEqual(phases, ["canvas_html_design_brief", "canvas_html_page_plan", "canvas_html_app", "canvas_html_visual_review", "canvas_html_visual_review"]);
    assert.deepEqual(inspected.map(item => item.width), [1280, 390, 1280, 390]);
    assert.ok(inspected.every(item => item.probes === undefined));
    assert.ok(reviewPrompts[0]!.includes(pages[0]!.contentBrief.goal));
    assert.ok(reviewPrompts[1]!.includes(pages[1]!.contentBrief.goal));
  });

  for (const scenario of [
    { id: "explicit-switch", existing: "design" as const, explicit: "prototype" as const, expected: "prototype" as const },
    { id: "existing-design", existing: "design" as const, explicit: undefined, expected: "design" as const },
    { id: "legacy-prototype", existing: undefined, explicit: undefined, expected: "prototype" as const },
    { id: "explicit-design", existing: undefined, explicit: "design" as const, expected: "design" as const },
  ]) test(`${protocol} preserves purpose priority for ${scenario.id}`, async () => {
    const original = { ...htmlAppDocument(input.prototypeId, input.now), ...(scenario.existing === undefined ? {} : { purpose: scenario.existing }) };
    const candidate = structuredClone(original);
    candidate.files[0]!.content = candidate.files[0]!.content.replace("Time for something new", "Choose your next local class");
    if (scenario.expected === "prototype") candidate.purpose = "design";
    let designCalls = 0, sourceCalls = 0, pageCalls = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
        if (isHtmlDesignRequest(body)) {
          designCalls++;
          return response(protocol, htmlDesignBriefFixture({ purpose: designCalls === 1 ? scenario.expected === "design" ? "prototype" : "design" : scenario.expected }));
        }
        assert.equal(designCalls, 2, "A model cannot override the selected or inherited purpose.");
        if (schema["name"] === "canvas_html_page_plan") { pageCalls++; return response(protocol, { pages: [pages[0]] }); }
        sourceCalls++; return response(protocol, candidate);
      },
    });
    const result = await provider.generate({ ...input, intent: "Make the heading clearer without changing the existing visual style.", ...(scenario.explicit === undefined ? {} : { purpose: scenario.explicit }), artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
    assert.equal(result.document.kind === "html" && result.document.purpose, scenario.expected);
    assert.equal(result.designBrief?.purpose, scenario.expected);
    assert.equal(sourceCalls, 1); assert.equal(pageCalls, scenario.expected === "design" ? 1 : 0);
  });

  test(`${protocol} preserves valid HTML and warns when retries cannot match the auxiliary page plan`, async () => {
    for (const files of [source.files.slice(0,1), [...source.files, { path: "unplanned.html", content: source.files[0]!.content }]]) {
      let sourceCalls = 0;
      const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
          if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture({ purpose: "design" }));
          if (schema["name"] === "canvas_html_page_plan") return response(protocol, { pages });
          sourceCalls++; return response(protocol, { ...source, files });
        },
      });
      const result = await provider.generate({ ...input, purpose: "design" });
      assert.equal(result.document.kind, "html");
      assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_task_incomplete" && warning.stepId === "compose"));
      assert.equal(sourceCalls, 2);
    }
  });

  test(`${protocol} completes a saved page design by repairing only its missing planned page`, async () => {
    const phases: string[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000, htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
        phases.push(String(schema["name"]));
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture({ purpose: "design" }));
        if (schema["name"] === "canvas_html_page_plan") return response(protocol, { pages });
        if (schema["name"] === "canvas_html_app") return response(protocol, { ...source, files: source.files.slice(0, 1) });
        if (schema["name"] === "canvas_html_file_repair") {
          const repairSchema = schema["schema"] as { properties: { baseSourceHash: { enum: string[] } } };
          return response(protocol, { ...source, files: source.files.slice(1), baseSourceHash: repairSchema.properties.baseSourceHash.enum[0], deletedPaths: [] });
        }
        return response(protocol, { approved: true, feedback: "Controlled review: both planned pages contain the required copy.", probes: [] });
      },
    });
    const result = await provider.generate({ ...input, purpose: "design" });
    assert.deepEqual(phases, ["canvas_html_design_brief", "canvas_html_page_plan", "canvas_html_app", "canvas_html_file_repair", "canvas_html_visual_review", "canvas_html_visual_review"]);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("Expected HTML");
    assert.equal(result.document.purpose, "design");
    for (const file of source.files) assert.deepEqual(result.document.files.find(candidate => candidate.path === file.path), file);
    assert.deepEqual(result.pagePlan, pages);
    assert.deepEqual(result.progress?.warnings ?? [], []);
  });

  test(`${protocol} keeps the chosen design purpose and original page requirements when page planning is unavailable`, async () => {
    let pageCalls = 0, sourceCalls = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture({ purpose: "design" }));
        if (schema["name"] === "canvas_html_page_plan") { pageCalls++; return response(protocol, { pages: [] }); }
        assert.ok(JSON.stringify(body).includes(input.intent));
        assert.match(JSON.stringify(body), /planning step could not be completed/);
        sourceCalls++; return response(protocol, source);
      },
    });
    const result = await provider.generate({ ...input, purpose: "design" });
    assert.equal(result.document.kind === "html" && result.document.purpose, "design");
    assert.equal(result.pagePlan, undefined);
    assert.equal(result.progress?.steps.find(step => step.id === "design")?.status, "skipped");
    assert.equal(pageCalls, 2); assert.equal(sourceCalls, 1);
  });

  test(`${protocol} does not claim review passed when prototype controls were never exercised`, async () => {
    let pagePlans = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000, htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>, schema = format(body, protocol);
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture());
        if (schema["name"] === "canvas_html_page_plan") pagePlans++;
        return response(protocol, schema["name"] === "canvas_html_visual_review" ? { approved: true, feedback: "The composition is complete.", probes: [] } : source);
      },
    });
    const result = await provider.generate({ ...input, purpose: "prototype" });
    assert.equal(result.document.kind, "html");
    assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
    assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_failed"));
    assert.equal(pagePlans, 0);
  });
}
