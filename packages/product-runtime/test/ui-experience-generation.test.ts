import assert from "node:assert/strict";
import test from "node:test";
import { createUiReferencePrototype, evaluateUiPrototype, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { MAX_GENERATED_UI_NODES_PER_PAGE, OpenAiPrototypeGenerationProvider, UI_SCHEMA, buildDocument } from "../src/prototype-generation-provider.js";
import { generatedExperienceFixture, referenceProviderResponse } from "./fixtures/ui-experience.js";

const input = { kind: "web" as const, prototypeId: "new-ui", intent: "  Book a local community session. Keep a calm editorial style.  ", now: "2026-09-13T00:00:00.000Z" };

test("new provider semantics preserve the actual prompt and convert flow, form and action page references", () => {
  const document = buildDocument(generatedExperienceFixture(), input);
  assert.equal(document.kind, "ui");
  if (document.kind !== "ui") return;
  assert.equal(document.experience?.brief.originalPrompt, input.intent);
  assert.equal(document.experience?.layout, "responsive");
  assert.match(document.experience!.brief.assumptions.join("\n"), /generated locally/);
  assert.equal(document.experience?.designSystemRevisionId, undefined);
  assert.deepEqual(document.experience?.flows, [{ name: "Book a session", entryPageId: "new-ui:page:1", completionPageId: "new-ui:page:3" }]);
  const submit = document.pages["new-ui:page:2"]?.nodes["new-ui:page:2:node:4"];
  assert.equal(submit?.type, "button");
  assert.deepEqual(submit?.type === "button" ? submit.action : undefined, { type: "submit", formId: "new-ui:form:1", successPageId: "new-ui:page:3" });
  const field = document.pages["new-ui:page:2"]?.nodes["new-ui:page:2:node:3"];
  assert.equal(field?.type === "input" ? field.formId : undefined, "new-ui:form:1");
  const roundTrip: unknown = JSON.parse(JSON.stringify(document));
  validatePrototypeArtifactDocument(roundTrip);
  assert.deepEqual(roundTrip, document);
  const report = evaluateUiPrototype(document);
  assert.equal(report.automatedStatus, "passed");
  assert.equal(report.renderStatus, "not-evaluated");
  assert.equal(report.capabilities.realNetworkActions, false);
});

test("the strict generation schema closes every nested object and requires every field", () => {
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const schema = value as Record<string, unknown>;
    if (schema["type"] === "object") {
      assert.equal(schema["additionalProperties"], false);
      assert.deepEqual([...(schema["required"] as string[])].sort(), Object.keys(schema["properties"] as object).sort());
    }
    Object.values(schema).forEach(visit);
  };
  visit(UI_SCHEMA);
});

test("select fields, visibility predicates and local state actions remain declarative and lossless", () => {
  const fixture = generatedExperienceFixture();
  const inputNode = fixture.pages[1]!.nodes[2]! as Record<string, unknown>;
  Object.assign(inputNode, { inputType: "select", fieldName: "slot", label: "Session time", options: [{ value: "morning", label: "Morning" }, { value: "afternoon", label: "Afternoon" }] });
  const firstAction = fixture.pages[0]!.nodes[3]! as Record<string, unknown>;
  firstAction["visibleWhen"] = { key: "query", operator: "includes", value: "Community sessions" };
  const stateAction = fixture.pages[1]!.nodes[5]! as Record<string, unknown>;
  stateAction["action"] = { type: "set-state", key: "query", value: "community" };
  const document = buildDocument(fixture, input);
  if (document.kind !== "ui") throw new Error("expected UI");
  const selected = document.pages["new-ui:page:2"]!.nodes["new-ui:page:2:node:3"];
  assert.deepEqual(selected?.type === "input" ? selected.options : undefined, inputNode["options"]);
  assert.deepEqual(document.pages["new-ui:page:1"]!.nodes["new-ui:page:1:node:4"]?.visibleWhen, firstAction["visibleWhen"]);
  assert.ok(evaluateUiPrototype(document).capabilities.interactions.includes("set-state"));
  fixture.experience.platform = "mobile-web";
  assert.throws(() => buildDocument(fixture, input), /platform must match/);
});

test("invented resources and token drift fail closed while a supplied immutable resource is retained", () => {
  const fixture = generatedExperienceFixture();
  const forged = structuredClone(fixture) as unknown as { experience: { designSystemRevisionId: string | null } };
  forged.experience.designSystemRevisionId = "invented-resource";
  assert.throws(() => buildDocument(forged, input), /supplied resolved project resource/);
  const context = {
    contextRevisionId: "context", projectMemory: { revisionId: "context", revisionNumber: 1, excerpt: "", characterCount: 0, sourceCharacterCount: 0, estimatedTokens: 0, truncated: false }, artifactReferences: [], text: "Pinned project resource", characterCount: 23, estimatedTokens: 6, truncated: false,
    resolvedDesignSystem: { revisionId: "design-7", tokens: { accent: "#4338ca", spacing: 24 }, omittedTokenNames: [] },
  };
  const document = buildDocument(fixture, { ...input, promptContext: context });
  assert.equal(document.kind === "ui" ? document.experience?.designSystemRevisionId : undefined, "design-7");
  assert.equal(document.kind === "ui" ? document.experience?.tokens["spacing"] : undefined, 24);
  fixture.experience.tokens.find((token) => token.name === "accent")!.value = "#ff0000";
  assert.throws(() => buildDocument(fixture, { ...input, promptContext: context }), /drifts from the pinned design system/);
});

test("both OpenAI protocols repair actionable quality failures within the existing bounded loop", async () => {
  for (const protocol of ["openai-responses", "openai-chat-completions"] as const) {
    const fixture = generatedExperienceFixture();
    const invalid = structuredClone(fixture);
    const field = invalid.pages[1]!.nodes[2]! as Record<string, unknown>;
    field["label"] = undefined;
    const requests: Record<string, unknown>[] = [];
    const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol, timeoutMs: 1000, fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const content = JSON.stringify(requests.length === 1 ? invalid : fixture);
      return Response.json(protocol === "openai-responses" ? { output: [{ content: [{ type: "output_text", text: content }] }] } : { choices: [{ message: { content } }] });
    } });
    const result = await provider.generate(input);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1]), /accessible-label/);
    assert.match(JSON.stringify(requests[0]), /browser simulations/);
    assert.equal(result.document.kind === "ui" ? result.document.experience?.brief.originalPrompt : undefined, input.intent);
  }
});

test("repeated UI quality failure never falls back to a template or loops indefinitely", async () => {
  const fixture = generatedExperienceFixture();
  const button = fixture.pages[0]!.nodes[3]! as Record<string, unknown>;
  button["navigateToPageKey"] = null;
  let calls = 0;
  let repairRequest = "";
  const provider = new OpenAiPrototypeGenerationProvider({ baseUrl: "http://model.test/v1", model: "test", protocol: "openai-responses", timeoutMs: 1000, fetchImpl: async (_url, options) => { calls++; if (calls === 2) repairRequest = String(options?.body); return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(fixture) }] }] }); } });
  await assert.rejects(provider.generate(input), { code: "generation_artifact_invalid" });
  assert.match(repairRequest, /action-target|flow-unreachable/);
  assert.equal(calls, 2);
});

test("provider graph conversion rejects arbitrary executable or silently discarded UI fields", () => {
  const fixture = generatedExperienceFixture();
  (fixture.pages[0]!.nodes[3]! as Record<string, unknown>)["onClick"] = "fetch('/write')";
  assert.throws(() => buildDocument(fixture, input), /onClick is not allowed/);
});

test("new UI generation requires an experience and responsive layout while honoring an explicit fixed artboard request", () => {
  const fixture = generatedExperienceFixture();
  const { experience, ...legacyResponse } = fixture;
  assert.ok(experience);
  assert.throws(() => buildDocument(legacyResponse, input), /experience is required for new UI generation/);
  fixture.experience.layout = "fixed";
  assert.throws(() => buildDocument(fixture, input), /must use responsive layout/);
  const fixed = buildDocument(fixture, { ...input, intent: "Create an explicitly fixed artboard for this review." });
  assert.equal(fixed.kind === "ui" ? fixed.experience?.layout : undefined, "fixed");
  fixture.experience.layout = "responsive";
  (fixture.pages[0]!.nodes[1]! as Record<string, unknown>)["presentation"] = { fontSize: 200 };
  assert.throws(() => buildDocument(fixture, input), /readable 12-80px/);
  (fixture.pages[0]!.nodes[1]! as Record<string, unknown>)["presentation"] = null;
  fixture.experience.flows = [];
  assert.throws(() => buildDocument(fixture, input), /flows/);
});

test("generation accepts the full reference complexity and scrolling page height without changing device viewport", () => {
  for (const scenario of ["booking", "work-items"] as const) for (const preset of ["web", "mobile"] as const) {
    const reference = createUiReferencePrototype({ scenario, preset, prototypeId: "reference", now: input.now });
    const response = referenceProviderResponse(reference);
    assert.ok(response.pages.some((page) => page.nodes.length > 18));
    const document = buildDocument(response, { ...input, kind: preset, intent: reference.experience!.brief.originalPrompt });
    if (document.kind !== "ui") throw new Error("expected UI");
    assert.deepEqual(document.defaultViewport, reference.defaultViewport);
    assert.deepEqual(document.pageOrder.map((pageId) => Object.keys(document.pages[pageId]!.nodes).length), response.pages.map((page) => page.nodes.length));
    assert.equal(evaluateUiPrototype(document).automatedStatus, "passed");
    assert.equal(UI_SCHEMA.properties.pages.items.properties.nodes.maxItems, MAX_GENERATED_UI_NODES_PER_PAGE);
  }
});

test("generation rejects pages over 64 nodes and keeps the original fixed-artboard height limits", () => {
  const fixture = generatedExperienceFixture();
  while (fixture.pages[0]!.nodes.length <= MAX_GENERATED_UI_NODES_PER_PAGE) fixture.pages[0]!.nodes.push({ ...fixture.pages[0]!.nodes[1]!, key: `extra-${fixture.pages[0]!.nodes.length}` });
  assert.throws(() => buildDocument(fixture, input), /4-64 entries/);
  const reference = referenceProviderResponse(createUiReferencePrototype({ scenario: "work-items", preset: "web", prototypeId: "reference", now: input.now }));
  reference.experience.layout = "fixed";
  assert.throws(() => buildDocument(reference, { ...input, intent: "Create a fixed artboard" }), /dimensions must be between 960x640 and 1600x1200/);
  reference.experience.layout = "responsive";
  reference.pages[0]!.height = 8001;
  assert.throws(() => buildDocument(reference, input), /height is too large/);
});

test("generation preserves the existing account API's maximum intent and prototype identity", () => {
  const prompt = "A".repeat(20_000);
  const prototypeId = "p".repeat(320);
  const document = buildDocument(generatedExperienceFixture(), { ...input, prototypeId, intent: prompt });
  if (document.kind !== "ui") throw new Error("expected UI");
  assert.equal(document.prototypeId, prototypeId);
  assert.equal(document.experience?.brief.originalPrompt, prompt);
  assert.ok(document.experience!.flows.every((flow) => flow.entryPageId.length > 320 && flow.completionPageId.length > 320));
  validatePrototypeArtifactDocument(document);
});
