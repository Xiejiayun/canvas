import assert from "node:assert/strict";
import test from "node:test";
import { createUiReferencePrototype } from "@societas/prototype-artifacts";
import { AerialPrototypeGenerationProvider, OpenAiPrototypeGenerationProvider, HTML_APP_SCHEMA, buildDocument, prototypeGenerationRequest, prototypeGenerationSchema, deterministicPrototypeGenerationProvider, type PrototypeGenerationCheckpoint } from "../src/prototype-generation-provider.js";
import { AccountPrototypeSemanticEditProvider } from "../src/account-prototype-semantic-edit-provider.js";
import { HTML_ARTIFACT_EDIT_SCHEMA } from "../src/scoped-artifact-edit.js";
import { generationFailureDetails } from "../src/generation-failure.js";
import { htmlAppResponse, htmlAppDocument } from "./fixtures/html-app.js";
import { htmlInspectorFixture } from "./fixtures/html-inspector.js";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "./fixtures/html-design.js";
import { HTML_APP_DESIGN_SCHEMA } from "../src/html-app-design.js";
import { materializeUiUxProMaxLicense } from "../src/ui-ux-pro-max.js";

const input = { kind: "web" as const, prototypeId: "native-app", intent: "Build a distinctive community booking App", now: "2026-09-14T00:00:00.000Z" };
function response(protocol: string, value: unknown) {
  const content = JSON.stringify(value);
  return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: content }] }] } : { choices: [{ message: { content } }] });
}

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  test(`${protocol} bounds only the preview title while preserving the canonical App name`, async () => {
    for (const name of ["Long name ".repeat(150), "   "]) {
      const updates: PrototypeGenerationCheckpoint["progress"][] = [];
      const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
        fetchImpl: async (_url, init) => response(protocol, isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : { ...htmlAppResponse(), name }),
      });
      const result = await provider.generate({ ...input, onProgress: update => updates.push(update) });
      assert.equal(result.document.name, name);
      const preview = updates.find(update => update.pagePreview !== undefined);
      assert.equal(preview?.pages?.[0]?.title, name.trim().slice(0, 1000) || "App draft");
      assert.equal(preview?.pagePreview?.document.name, name);
    }
  });

  test(`${protocol} never publishes a candidate before its checkpoint commits`, async () => {
    let prepared!: () => void, rejectSave!: (error: Error) => void;
    const candidatePrepared = new Promise<void>(resolve => { prepared = resolve; });
    const saving = new Promise<void>((_resolve, reject) => { rejectSave = reject; });
    const updates: PrototypeGenerationCheckpoint["progress"][] = [];
    let inspected = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(() => { inspected++; }),
      fetchImpl: async (_url, init) => response(protocol, isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : htmlAppResponse()),
    });
    const pending = provider.generate({ ...input, onProgress: update => updates.push(update), onCheckpoint: async checkpoint => {
      if (checkpoint.document !== undefined) { prepared(); await saving; }
    } });
    await candidatePrepared;
    assert.ok(updates.every(update => update.pagePreview === undefined));
    const rejected = assert.rejects(pending);
    rejectSave(new Error("Candidate checkpoint failed"));
    await rejected;
    assert.equal(inspected, 0);
    assert.ok(updates.every(update => update.pagePreview === undefined && update.pages === undefined), "Failed saves cannot advertise a new preview or its page metadata.");
  });

  test(`${protocol} resumes a valid candidate through fresh rendered review without regenerating source`, async () => {
    let saved: PrototypeGenerationCheckpoint | undefined;
    let calls = 0;
    const controller = new AbortController();
    const first = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(() => assert.fail("The first run stops before review")),
      fetchImpl: async (_url, init) => { calls++; return response(protocol, isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : htmlAppResponse()); },
    });
    await assert.rejects(first.generate({ ...input, signal: controller.signal, onCheckpoint: async checkpoint => {
      saved = structuredClone(checkpoint);
      if (checkpoint.document !== undefined) controller.abort();
    } }), error => generationFailureDetails(error).code === "generation_cancelled");
    assert.equal(calls, 2);
    assert.ok(saved?.document);
    assert.equal(saved.completedDocument, undefined);
    const widths: number[] = [];
    const inspector = htmlInspectorFixture(request => widths.push(request.viewport.width));
    let reviews = 0;
    const second = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: inspector,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        assert.equal(format.name, "canvas_html_visual_review", "Resumption must reuse the saved design and source");
        return response(protocol, { approved: true, feedback: "Desktop and mobile content and the local booking confirmation are complete.", probes: ++reviews === 1
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] });
      },
    });
    const candidate = structuredClone(saved.document);
    const result = await second.generate({ ...input, resumeCheckpoint: saved, onCheckpoint: async checkpoint => { saved = checkpoint; } });
    assert.deepEqual(widths, [1280, 390, 390]);
    assert.equal(reviews, 2);
    assert.deepEqual(result.document, candidate);
    assert.deepEqual(saved?.completedDocument, candidate);
    const replay = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async () => { assert.fail("A saved final result must not be regenerated"); },
    });
    assert.deepEqual((await replay.generate({ ...input, resumeCheckpoint: saved! })).document, candidate);
  });

  test(`${protocol} clears resolved planning and review warnings when resuming an unfinished checkpoint`, async () => {
    const document = buildDocument(htmlAppResponse(), { ...input, purpose: "prototype" });
    const progress: PrototypeGenerationCheckpoint["progress"] = { steps: [
      { id: "design", label: "Choose the design", status: "skipped" },
      { id: "compose", label: "Build the App", status: "complete" },
      { id: "review", label: "Review the App", status: "skipped" },
    ], sources: [], warnings: [
      { code: "generation_plan_invalid", message: "Planning was unavailable.", stepId: "design" },
      { code: "generation_visual_review_unavailable", message: "Review was unavailable.", stepId: "review" },
      { code: "generation_visual_review_failed", message: "Review found issues.", stepId: "review" },
      { code: "generation_web_search_incomplete", message: "Online information was not verified." },
    ] };
    let saved: PrototypeGenerationCheckpoint = { version: 1, providerId: protocol, prototypeId: input.prototypeId, tasks: [], progress, document };
    let planningCalls = 0, reviews = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        if (isHtmlDesignRequest(body)) { planningCalls++; return response(protocol, htmlDesignBriefFixture()); }
        assert.equal(format.name, "canvas_html_visual_review", "Resume must retain the valid saved artifact.");
        return response(protocol, { approved: true, feedback: "Both viewports and booking are complete.", probes: ++reviews === 1
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] });
      },
    });
    const result = await provider.generate({ ...input, resumeCheckpoint: saved, onCheckpoint: async checkpoint => { saved = checkpoint; } });
    assert.equal(planningCalls, 1); assert.equal(reviews, 2);
    assert.ok(result.progress?.steps.every(step => step.status === "complete"));
    assert.deepEqual(result.progress?.warnings?.map(warning => warning.code), ["generation_web_search_incomplete"]);
    assert.deepEqual(saved.progress.warnings, result.progress?.warnings);
    assert.deepEqual(saved.completedDocument, document);
  });

  test(`${protocol} separates design output from source instructions and preserves explicit style during a narrow edit`, async () => {
    const original = htmlAppDocument(input.prototypeId, input.now);
    original.files[1]!.content = original.files[1]!.content.replace("#4338ca", "#111111").replace("color: #172033; background: #fff", "color: #111111; background: #ffe600").replace("gap: 1.5rem", "gap: .5rem");
    const candidate = structuredClone(original);
    candidate.files[0]!.content = candidate.files[0]!.content.replace("Time for something new", "Book a local class");
    const brief = htmlDesignBriefFixture({ visualDirection: "Preserve the user's dense black-and-yellow industrial style, existing sans-serif hierarchy and square controls; change only the requested heading text." });
    const phases: string[] = [], progress: import("../src/prototype-generation-provider.js").PrototypeGenerationProgress[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        const instructions = protocol === "openai-responses" ? body.instructions : body.messages[0].content;
        phases.push(format.name);
        if (isHtmlDesignRequest(body)) {
          assert.deepEqual(format.schema, HTML_APP_DESIGN_SCHEMA);
          assert.match(instructions, /Return only the short design brief/);
          assert.doesNotMatch(instructions, /Return the requested source-file artifact/);
          assert.match(instructions, /^sailboat$/mu, "models without file tools must also see icons outside the common shortlist during planning");
          assert.match(JSON.stringify(body), /Preserve the existing visual identity/);
          return response(protocol, brief);
        }
        assert.match(JSON.stringify(body), /dense black-and-yellow industrial style/);
        assert.match(instructions, /Return the requested source-file artifact/);
        assert.doesNotMatch(instructions, /^sailboat$/mu, "source generation should use the selected brief without repeating the full catalog");
        return response(protocol, candidate);
      },
    });
    const result = await provider.generate({ ...input, intent: "Keep my dense black-and-yellow industrial style. Change only the heading to Book a local class.", artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] }, onProgress: update => progress.push(update) });
    assert.deepEqual(phases, ["canvas_html_design_brief", "canvas_html_app"]);
    assert.deepEqual(result.designBrief, brief);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("HTML required");
    assert.deepEqual(result.document.files.slice(1), original.files.slice(1));
    assert.equal(progress[0]?.steps[0]?.id, "design");
    assert.deepEqual(result.progress?.steps.map(step => step.status), ["complete", "complete", "skipped"]);
    assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
  });

  test(`${protocol} continues from the original request when design planning cannot produce a valid brief`, async () => {
    let calls = 0;
    let saved: PrototypeGenerationCheckpoint | undefined;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        calls++;
        const body = JSON.parse(String(init?.body));
        if (isHtmlDesignRequest(body)) return response(protocol, { visualDirection: "Make it polished" });
        assert.match(JSON.stringify(body), /Build a distinctive community booking App/);
        assert.match(JSON.stringify(body), /planning step could not be completed/);
        return response(protocol, htmlAppResponse());
      },
    });
    const result = await provider.generate({ ...input, onCheckpoint: async checkpoint => { saved = checkpoint; } });
    assert.equal(result.document.kind, "html");
    assert.equal(result.document.kind === "html" && result.document.purpose, "prototype");
    assert.equal(result.designBrief, undefined);
    assert.equal(result.progress?.steps.find(step => step.id === "design")?.status, "skipped");
    assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_plan_invalid" && warning.stepId === "design"));
    assert.deepEqual(saved?.completedDocument, result.document);
    assert.deepEqual(saved?.progress.warnings, result.progress?.warnings);
    assert.equal(calls, 3);
  });

  test(`${protocol} honors cancellation after design without starting source generation`, async () => {
    const controller = new AbortController();
    let calls = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => { calls++; assert.ok(isHtmlDesignRequest(JSON.parse(String(init?.body)))); return response(protocol, htmlDesignBriefFixture()); },
    });
    await assert.rejects(provider.generate({ ...input, signal: controller.signal, onProgress(progress) {
      if (progress.steps.find(step => step.id === "design")?.status === "complete") controller.abort(new Error("private cancellation"));
    } }), error => generationFailureDetails(error).code === "generation_cancelled");
    assert.equal(calls, 1);
  });

  test(`${protocol} still performs rendered review when the planning service is unavailable`, async () => {
    let planningCalls = 0, reviewCalls = 0;
    const widths: number[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(request => widths.push(request.viewport.width)),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        if (isHtmlDesignRequest(body)) { planningCalls++; return new Response("temporarily unavailable", { status: 503 }); }
        if (format.name !== "canvas_html_visual_review") return response(protocol, htmlAppResponse());
        assert.match(JSON.stringify(body), /Original user intent: Build a distinctive community booking App/);
        return response(protocol, { approved: true, feedback: "Both widths and the primary booking interaction are complete.", probes: ++reviewCalls === 1
          ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] : [] });
      },
    });
    const result = await provider.generate(input);
    assert.equal(planningCalls, 2); assert.equal(reviewCalls, 2);
    assert.deepEqual(widths, [1280, 390, 390]);
    assert.equal(result.designBrief, undefined);
    assert.deepEqual(result.progress?.steps.map(step => step.status), ["skipped", "complete", "complete"]);
    assert.deepEqual(result.progress?.warnings?.map(warning => warning.code), ["generation_plan_invalid"]);
  });

  test(`${protocol} creates native source for both presets and includes full source references`, async () => {
    for (const preset of ["web", "mobile"] as const) {
      const source = htmlAppResponse(preset);
      const requests: Record<string, unknown>[] = [];
      const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), `http://model.test/v1/${protocol === "openai-responses" ? "responses" : "chat/completions"}`);
          assert.equal(new Headers(init?.headers).has("authorization"), false);
          requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return response(protocol, isHtmlDesignRequest(requests.at(-1)!) ? htmlDesignBriefFixture() : source);
        },
      });
      const reference = htmlAppDocument("design-reference");
      const result = await provider.generate({ ...input, kind: preset, referenceDocuments: [{ name: "Existing brand", document: reference }] });
      assert.equal(requests.length, 2);
      assert.ok(isHtmlDesignRequest(requests[0]!));
      assert.deepEqual(result.designBrief, htmlDesignBriefFixture());
      const request = requests[1]!;
      const format = protocol === "openai-responses" ? (request["text"] as { format: Record<string, unknown> }).format : (request["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
      assert.deepEqual(format["schema"], HTML_APP_SCHEMA);
      assert.equal(format["strict"], true);
      assert.equal(format["name"], "canvas_html_app");
      const prompt = protocol === "openai-responses" ? String(request["input"]) : (request["messages"] as { content: string }[])[1]!.content;
      assert.match(prompt, /native HTML\/CSS\/JavaScript/);
      assert.ok(prompt.includes(JSON.stringify(reference.files[2]!.content)));
      assert.match(prompt, /design-reference/);
      assert.equal(result.document.kind, "html");
      if (result.document.kind !== "html") throw new Error("Expected native App");
      assert.deepEqual(result.document.files, materializeUiUxProMaxLicense(source.files));
      assert.equal(result.document.entrypoint, source.entrypoint);
      assert.deepEqual(result.document.defaultViewport, source.defaultViewport);
      assert.equal(result.document.prototypeId, input.prototypeId);
    }
  });

  test(`${protocol} repairs unresolved local dependencies within the bounded loop`, async () => {
    const source = htmlAppResponse();
    const invalid = { ...source, files: source.files.filter((file) => file.path !== "styles.css") };
    const requests: string[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => { requests.push(String(init?.body)); return response(protocol, isHtmlDesignRequest(JSON.parse(requests.at(-1)!)) ? htmlDesignBriefFixture() : requests.length === 2 ? invalid : source); },
    });
    const result = await provider.generate(input);
    assert.equal(result.document.kind, "html");
    assert.equal(requests.length, 3);
    assert.match(requests[2]!, /styles.css/);
    assert.match(requests[2]!, /Validation error/);
    assert.match(requests[2]!, /Chosen App design brief/);
  });

  test(`${protocol} edits canonical HTML files with exact input, identity and sidecar preservation`, async () => {
    const original = { ...htmlAppDocument(input.prototypeId, input.now), sourceFiles: [{ path: "notes.md", content: "Keep this note exactly.\n" }] };
    const candidate = structuredClone(original);
    candidate.files[1]!.content += "\nbutton { border-radius: 12px; }\n";
    const invalid = { ...candidate, prototypeId: "renamed" };
    const requests: Record<string, unknown>[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => { requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>); return response(protocol, isHtmlDesignRequest(requests.at(-1)!) ? htmlDesignBriefFixture() : requests.length === 2 ? invalid : candidate); },
    });
    const result = await new AccountPrototypeSemanticEditProvider(provider).edit({ document: original, scope: "prototype", semanticObjectIds: [], intent: "Round the booking button", now: input.now });
    assert.equal(requests.length, 3);
    assert.ok(isHtmlDesignRequest(requests[0]!));
    assert.match(JSON.stringify(requests[0]), /Preserve the existing visual identity/);
    const request = requests[1]!;
    const format = protocol === "openai-responses" ? (request["text"] as { format: Record<string, unknown> }).format : (request["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
    assert.equal(format["strict"], false);
    assert.deepEqual(format["schema"], HTML_ARTIFACT_EDIT_SCHEMA);
    assert.doesNotMatch(JSON.stringify(format["schema"]), /"nodes"|"pageOrder"/);
    assert.equal(result.document.kind, "html");
    if (result.document.kind !== "html") throw new Error("Expected native App");
    assert.deepEqual(result.document.files, candidate.files);
    assert.deepEqual(result.document.sourceFiles, original.sourceFiles);
    assert.equal(result.document.createdAt, original.createdAt);
    const prompt = prototypeGenerationRequest({ ...input, artifactEdit: { document: original, scope: "prototype", semanticObjectIds: [] } });
    assert.ok(prompt.includes(JSON.stringify(original.files[2]!.content)));
  });

  test(`${protocol} preserves existing node UI representation when editing`, async () => {
    const original = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "existing-ui", now: input.now });
    const candidate = structuredClone(original); candidate.name += " revised";
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000, fetchImpl: async () => response(protocol, candidate) });
    const result = await new AccountPrototypeSemanticEditProvider(provider).edit({ document: original, scope: "prototype", semanticObjectIds: [], intent: "Rename the App", now: input.now });
    assert.equal(result.document.kind, "ui");
    if (result.document.kind !== "ui") throw new Error("Expected legacy UI");
    assert.deepEqual(result.document.pages, original.pages);
    assert.deepEqual(result.document.experience, original.experience);
  });
}

test("native generation fails closed on old node graphs instead of returning a legacy template", async () => {
  assert.deepEqual(prototypeGenerationSchema(input), HTML_APP_SCHEMA);
  assert.throws(() => buildDocument({ name: "Legacy", preset: "web", pages: [] }, input), /HTML|node graph/);
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000, fetchImpl: async (_url, init) => { if (isHtmlDesignRequest(JSON.parse(String(init?.body)))) return response("openai-responses", htmlDesignBriefFixture()); calls++; return response("openai-responses", { name: "Legacy", preset: "web", pages: [] }); } });
  await assert.rejects(provider.generate(input), { code: "generation_artifact_invalid" });
  assert.equal(calls, 2);
});

test("deterministic new Web and Mobile creation also uses native HTML", async () => {
  for (const kind of ["web", "mobile"] as const) assert.equal((await deterministicPrototypeGenerationProvider.generate({ ...input, kind })).document.kind, "html");
});

test("OpenAI generation outlives saved timeouts and honors cancellation without leaking its reason", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  context.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("Generation timed out")), milliseconds);
    return controller.signal;
  });
  const controller = new AbortController();
  let requested!: () => void;
  const waiting = new Promise<void>((resolve) => { requested = resolve; });
  let requestSignal: AbortSignal | null | undefined;
  const provider = new OpenAiPrototypeGenerationProvider({
    baseUrl: "https://openai.example.test/v1", model: "test-model", protocol: "openai-responses", timeoutMs: 180_000,
    fetchImpl: async (_url, init) => {
      requestSignal = init?.signal;
      requested();
      return new Promise<Response>((_resolve, reject) => { requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true }); });
    },
  });
  let settled = false;
  const generation = provider.generate({ kind: "web", prototypeId: "long-generation", intent: "Create a dispatch application", now: "2026-09-14T00:00:00.000Z", signal: controller.signal });
  void generation.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(generation, (error: unknown) => {
    const failure = generationFailureDetails(error);
    assert.equal(failure.code, "generation_cancelled");
    assert.equal(failure.diagnostic?.timeoutMs, undefined);
    assert.doesNotMatch(JSON.stringify(failure), /private-cancellation-reason/);
    return true;
  });
  await waiting;
  context.mock.timers.tick(360_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(requestSignal, controller.signal);
  controller.abort(new Error("private-cancellation-reason"));
  await rejected;
});


test("Aerial provider fails closed on an upstream error", async () => {
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  await assert.rejects(() => provider.generate({
    kind: "architecture",
    prototypeId: "prototype-2",
    intent: "Design a reliable API",
    now: "2026-07-19T00:00:00.000Z",
  }), (error: unknown) => {
    const details = generationFailureDetails(error);
    assert.equal(details.code, "generation_upstream_rejected");
    assert.equal(details.diagnostic?.httpStatus, 503);
    assert.equal(details.diagnostic?.stage, "request");
    assert.equal(details.diagnostic?.attempt, 1);
    return true;
  });
});


test("Aerial provider lets the LLM choose a supported Diagram type in generic Diagram mode", async () => {
  const diagram = {
    name: "Checkout Controller Internal Structure",
    diagramType: "composite-structure",
    nodeOrderKeys: ["controller", "order", "payment"],
    nodes: [
      { key: "controller", type: "service", label: "CheckoutController", x: 80, y: 80, width: 200, height: 90 },
      { key: "order", type: "box", label: "order: OrderPart", x: 360, y: 80, width: 180, height: 90 },
      { key: "payment", type: "box", label: "payment: PaymentPart", x: 360, y: 260, width: 180, height: 90 },
    ],
    edgeOrderKeys: ["order-port", "payment-port"],
    edges: [
      { key: "order-port", sourceNodeKey: "controller", targetNodeKey: "order", kind: "association", label: "delegates" },
      { key: "payment-port", sourceNodeKey: "controller", targetNodeKey: "payment", kind: "association", label: "pay port" },
    ],
  };
  let requestedSchema: Record<string, unknown> | undefined;
  const provider = new AerialPrototypeGenerationProvider({
    baseUrl: "http://127.0.0.1:18181/v1",
    apiKeyFile: "key-file",
    model: "gpt-5.6-sol",
    timeoutMs: 5_000,
    fetchImpl: (async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { text?: { format?: { schema?: Record<string, unknown> } } };
      requestedSchema = body.text?.format?.schema;
      return new Response(JSON.stringify({ output: [{ content: [{ type: "output_text", text: JSON.stringify(diagram) }] }] }), { status: 200 });
    }) as typeof fetch,
    readApiKey: async () => "test-api-key",
  });

  const result = await provider.generate({ kind: "diagram", prototypeId: "prototype-composite", intent: "Model checkout internals", now: "2026-07-22T00:00:00.000Z" });

  assert.equal(result.document.kind, "diagram");
  if (result.document.kind !== "diagram") throw new Error("expected Diagram document");
  assert.equal(result.document.diagramType, "composite-structure");
  const properties = requestedSchema?.["properties"] as Record<string, { enum?: string[] }>;
  assert.ok(properties["diagramType"]?.enum?.includes("communication"));
  assert.ok(properties["diagramType"]?.enum?.includes("composite-structure"));
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) test(`${protocol} sends rendered images to review, repairs rejected design and checks primary interactions`, async () => {
  const original = htmlAppResponse();
  const refined = structuredClone(original); refined.files[1]!.content += "\nh1 { font-size: clamp(2rem, 4vw, 3.5rem); }";
  let artifacts = 0, reviews = 0, designs = 0;
  const observedProbes: string[] = [];
  const updates: PrototypeGenerationCheckpoint["progress"][] = [];
  let saved: PrototypeGenerationCheckpoint | undefined;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
    htmlAppInspector: htmlInspectorFixture(value => {
      const preview = updates.filter(update => update.pagePreview !== undefined).at(-1);
      assert.ok(preview?.pagePreview, "The saved candidate must already be visible when review starts.");
      assert.deepEqual(preview.pagePreview.document, saved?.document);
      assert.equal(saved?.completedDocument, undefined);
      assert.ok(preview.steps.some(step => step.status !== "complete"));
      observedProbes.push(...(value.probes ?? []).map(probe => probe.selector));
    }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const format = protocol === "openai-responses" ? (body["text"] as { format: Record<string, unknown> }).format : (body["response_format"] as { json_schema: Record<string, unknown> }).json_schema;
      if (isHtmlDesignRequest(body)) { designs++; return response(protocol, htmlDesignBriefFixture()); }
      if (format["name"] !== "canvas_html_visual_review") {
        if (++artifacts === 1) return response(protocol, original);
        const schema = format["schema"] as { properties: { baseSourceHash: { enum: string[] } } };
        return response(protocol, { ...refined, baseSourceHash: schema.properties.baseSourceHash.enum[0], files: [refined.files[1]], deletedPaths: [] });
      }
      reviews += 1;
      const content = protocol === "openai-responses" ? (body["input"] as Array<{ content: unknown[] }>)[0]!.content : (body["messages"] as Array<{ content: unknown[] }>)[1]!.content;
      assert.match(JSON.stringify(content), /data:image\/png;base64,cG5n/);
      assert.match(JSON.stringify(content), protocol === "openai-responses" ? /input_image/ : /image_url/);
      assert.match(JSON.stringify(content), /Chosen App design brief/);
      assert.match(JSON.stringify(content), /layout viewport 390x844px; screenshot 390x844px/);
      if (reviews === 1) return response(protocol, { approved: false, feedback: "Increase the heading scale and hierarchy.", probes: [] });
      if (reviews === 2) return response(protocol, { approved: true, feedback: "The refined hierarchy is clear; exercise booking.", probes: [{ entrypoint: "index.html", width: 390, type: "click", selector: "#book", value: null, key: null, expect: { selector: "#status", state: "text", value: "Booking confirmed locally" } }] });
      return response(protocol, { approved: true, feedback: "Both widths and the visible local booking confirmation are acceptable.", probes: [] });
    },
  });
  const result = await provider.generate({ ...input, onCheckpoint: async checkpoint => { saved = structuredClone(checkpoint); }, onProgress: update => updates.push(update) });
  assert.equal(artifacts, 2); assert.equal(reviews, 3);
  assert.equal(designs, 1, "Visual repairs retain the chosen direction instead of re-planning the whole product.");
  assert.deepEqual(observedProbes, ["#book"]);
  assert.deepEqual(result.document.kind === "html" ? result.document.files : undefined, materializeUiUxProMaxLicense(refined.files));
  assert.ok(result.progress?.steps.every(step => step.status === "complete"));
  const previews = updates.filter(update => update.pagePreview !== undefined);
  assert.equal(previews.length, 2, "Only candidate changes resend source; review status updates must stay small.");
  assert.deepEqual(previews.map(update => update.pages?.[0]?.scope), ["entrypoint", "entrypoint"]);
  assert.notDeepEqual(previews[0]?.pagePreview?.document, previews[1]?.pagePreview?.document);
  assert.deepEqual(saved?.progress.pagePreview?.document, result.document);
  assert.equal(result.progress?.pagePreview, undefined);
});

test("renderer outages preserve the valid draft with an explicit review warning and no source regeneration", async () => {
  let calls = 0;
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000,
    htmlAppInspector: { inspect: async () => { throw new Error("HTTP 503"); } },
    fetchImpl: async (_url, init) => { if (isHtmlDesignRequest(JSON.parse(String(init?.body)))) return response("openai-responses", htmlDesignBriefFixture()); calls += 1; return response("openai-responses", htmlAppResponse()); },
  });
  const result = await provider.generate(input);
  assert.equal(result.document.kind, "html");
  assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
  assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
  assert.equal(calls, 1);
});

for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
  for (const phase of ["review", "refinement"] as const) for (const status of [401, 403]) test(`${protocol} preserves ${phase} authentication failure ${status} after creating a valid candidate`, async () => {
    let artifacts = 0;
    let saved: PrototypeGenerationCheckpoint | undefined;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture());
        if (format.name === "canvas_html_visual_review") return phase === "review" ? new Response("private authentication failure", { status })
          : response(protocol, { approved: false, feedback: "Improve the heading hierarchy.", probes: [] });
        if (++artifacts > 1) return new Response("private authentication failure", { status });
        return response(protocol, htmlAppResponse());
      },
    });
    await assert.rejects(provider.generate({ ...input, onCheckpoint: async checkpoint => { saved = checkpoint; } }), error => {
      const failure = generationFailureDetails(error);
      return failure.code === "generation_upstream_rejected" && failure.diagnostic?.httpStatus === status;
    });
    assert.ok(saved?.document);
    assert.equal(saved.completedDocument, undefined);
    assert.equal(artifacts, phase === "review" ? 1 : 2);
  });

  for (const reviewResult of ["invalid-json", "upstream-unavailable"] as const) test(`${protocol} retains the generated artifact when review is ${reviewResult}`, async () => {
    let artifacts = 0;
    let saved: PrototypeGenerationCheckpoint | undefined;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture());
        if (format.name === "canvas_html_visual_review") return reviewResult === "invalid-json" ? response(protocol, { privateError: "credential must not be retained" }) : new Response("private provider failure", { status: 503 });
        artifacts++; return response(protocol, htmlAppResponse());
      },
    });
    const result = await provider.generate({ ...input, onCheckpoint: async checkpoint => { saved = checkpoint; } });
    assert.equal(artifacts, 1);
    assert.deepEqual(result.document, buildDocument(htmlAppResponse(), { ...input, purpose: "prototype" }));
    assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
    assert.equal(result.progress?.warnings?.[0]?.code, "generation_visual_review_unavailable");
    assert.doesNotMatch(JSON.stringify(result.progress?.warnings), /private|credential/);
    assert.deepEqual(saved?.completedDocument, result.document);
  });

  test(`${protocol} returns the previous valid draft if optional visual repairs produce invalid artifacts`, async () => {
    let artifacts = 0;
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      htmlAppInspector: htmlInspectorFixture(),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)), format = protocol === "openai-responses" ? body.text.format : body.response_format.json_schema;
        if (isHtmlDesignRequest(body)) return response(protocol, htmlDesignBriefFixture());
        if (format.name === "canvas_html_visual_review") return response(protocol, { approved: false, feedback: "The heading hierarchy needs improvement.", probes: [] });
        return response(protocol, ++artifacts === 1 ? htmlAppResponse() : { files: [] });
      },
    });
    const result = await provider.generate(input);
    assert.equal(artifacts, 4);
    assert.deepEqual(result.document, buildDocument(htmlAppResponse(), { ...input, purpose: "prototype" }));
    assert.ok(result.progress?.warnings?.some(warning => warning.code === "generation_visual_review_failed"));
    assert.equal(result.progress?.steps.find(step => step.id === "review")?.status, "skipped");
  });

  test(`${protocol} ignores progress observer failures while preserving durable checkpoint failures`, async () => {
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000,
      fetchImpl: async (_url, init) => response(protocol, isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : htmlAppResponse()),
    });
    const result = await provider.generate({ ...input, onProgress() { throw new Error("Disconnected observer"); } });
    assert.equal(result.document.kind, "html");
    await assert.rejects(provider.generate({ ...input, onCheckpoint: async () => { throw new Error("Save failed"); } }));
  });

  test(`${protocol} sets redirect: error on every OpenAiPrototypeGenerationProvider transport request`, async () => {
    const redirects: Array<RequestRedirect | undefined> = [];
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: "http://model.test/v1",
      model: "test",
      protocol,
      timeoutMs: 1000,
      fetchImpl: async (_url, init) => {
        redirects.push(init?.redirect);
        return response(protocol, isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : htmlAppResponse());
      },
    });
    await provider.generate(input);
    assert.ok(redirects.length >= 2);
    assert.ok(redirects.every((value) => value === "error"));
  });
}

test("OpenAiPrototypeGenerationProvider rejects HTTP redirects instead of following them (SSRF protection)", async () => {
  const { createServer } = await import("node:http");
  let requests = 0;
  const server = createServer((_request, reply) => {
    requests += 1;
    reply.writeHead(307, { location: "http://169.254.169.254/latest/meta-data/" });
    reply.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      model: "test-model",
      protocol: "openai-responses",
      timeoutMs: 2_000,
    });
    await assert.rejects(provider.generate({ kind: "diagram", prototypeId: "ssrf-redirect", intent: "Redirect test", now: input.now }));
    assert.equal(requests, 1, "provider must not follow 307 redirect");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("OpenAiPrototypeGenerationProvider with requirePublicAddress blocks private IPs at connect time", async () => {
  const { createServer } = await import("node:http");
  let requests = 0;
  const server = createServer((_request, reply) => {
    requests += 1;
    reply.writeHead(200, { "content-type": "application/json" });
    reply.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const provider = new OpenAiPrototypeGenerationProvider({
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      model: "test-model",
      protocol: "openai-responses",
      timeoutMs: 2_000,
      requirePublicAddress: true,
    });
    await assert.rejects(provider.generate({ kind: "diagram", prototypeId: "ssrf-private", intent: "Private IP test", now: input.now }));
    assert.equal(requests, 0, "private loopback target must be rejected before connect");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("OpenAiPrototypeGenerationProvider enforces timeoutMs on editNative and reviewNative with generation_provider_timeout", async () => {
  const { emptyNativeGenerationDocument } = await import("../src/native-artifact-generation.js");
  const seed = emptyNativeGenerationDocument({ kind: "scene", prototypeId: "timeout-scene", intent: "Simple sphere", now: input.now });
  const provider = new OpenAiPrototypeGenerationProvider({
    baseUrl: "http://model.test/v1",
    model: "test-model",
    protocol: "openai-responses",
    timeoutMs: 40,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }),
  });
  await assert.rejects(
    provider.editNative({ document: seed, editScope: { scope: "document", pageId: "", objectIds: [] }, intent: "Add a sphere", now: input.now }),
    error => generationFailureDetails(error).code === "generation_provider_timeout",
  );
  const onePixelPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
  await assert.rejects(
    provider.reviewNative({
      document: seed,
      intent: "Add a sphere",
      selection: { kind: "scene", viewId: "default" },
      image: { mediaType: "image/png", base64: onePixelPng.toString("base64"), width: 1, height: 1 },
    }),
    error => generationFailureDetails(error).code === "generation_provider_timeout",
  );
});
