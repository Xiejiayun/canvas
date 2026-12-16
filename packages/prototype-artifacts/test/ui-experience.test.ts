import assert from "node:assert/strict";
import test from "node:test";
import type { BlankPrototypeDocument, UiContainerNode, UiNode, UiPrototypeDocument } from "../src/contracts.js";
import { getDeviceFrame } from "../src/device-frames.js";
import { generateDemoPrototype } from "../src/generator.js";
import { PrototypeArtifactValidationError, validatePrototypeArtifactDocumentLight } from "../src/light-validation.js";
import { resolveUiPresentation } from "../src/ui-presentation.js";
import { createUiReferencePrototype } from "../src/ui-reference-prototypes.js";
import { evaluateUiPrototype } from "../src/ui-quality.js";
import { validatePrototypeArtifactDocument } from "../src/validation.js";

const NOW = "2026-09-13T00:00:00.000Z";
const reference = (): UiPrototypeDocument => createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "reference", now: NOW });

function firstNode(document: UiPrototypeDocument, type: UiNode["type"]): UiNode {
  const node = Object.values(document.pages).flatMap((page) => Object.values(page.nodes)).find((node) => node.type === type);
  assert.ok(node);
  return node;
}

test("both responsive reference experiences preserve their complete editable artifact through JSON", () => {
  for (const scenario of ["booking", "work-items"] as const) {
    for (const preset of ["web", "mobile"] as const) {
      const options = { scenario, preset, prototypeId: `reference-${scenario}-${preset}`, now: NOW };
      const document = createUiReferencePrototype(options);
      assert.deepEqual(document, createUiReferencePrototype(options));
      const roundTrip: unknown = JSON.parse(JSON.stringify(document));
      validatePrototypeArtifactDocument(roundTrip);
      assert.deepEqual(roundTrip, document);
      assert.equal(document.experience?.layout, "responsive");
      assert.equal(document.experience?.platform, preset === "web" ? "web" : "mobile-web");
      assert.equal(document.pageOrder.length, scenario === "booking" ? 6 : 10);
      const nodes = Object.values(document.pages).flatMap((page) => Object.values(page.nodes));
      assert.ok(nodes.some((node) => node.type === "button" && node.action?.type === "submit"));
      assert.ok(nodes.some((node) => node.type === "button" && (node.action?.type === "back" || node.navigateToPageId === document.pageOrder[0])));
      assert.ok(nodes.filter((node) => node.type === "input").every((node) => node.label && node.fieldName && node.formId));
      assert.ok(nodes.filter((node) => node.type === "button" || node.type === "input").every((node) => node.width >= 44 && node.height >= 44));
      assert.ok(nodes.every((node) => node.type !== "image"));
      assert.ok(Object.values(document.pages).some((page) => page.state === "empty"));
      assert.ok(Object.values(document.pages).some((page) => page.state === "success"));
    }
  }
});

test("experience briefs preserve XML whitespace and Unicode but reject other C0 controls", () => {
  const document = reference();
  document.experience!.brief.originalPrompt = "文字😀\t\n\r";
  assert.doesNotThrow(() => validatePrototypeArtifactDocument(document));
  for (let code = 0; code < 32; code += 1) {
    if ([9, 10, 13].includes(code)) continue;
    document.experience!.brief.originalPrompt = `before${String.fromCharCode(code)}after`;
    assert.throws(() => validatePrototypeArtifactDocument(document), /control characters/);
  }
});

test("booking retains a single form spanning time and contact pages with recovery routes", () => {
  const document = reference();
  const scheduled = Object.values(document.pages["reference:schedule"]!.nodes).filter((node) => node.type === "input");
  const contact = Object.values(document.pages["reference:contact"]!.nodes).filter((node) => node.type === "input");
  assert.deepEqual(scheduled.map((node) => node.fieldName), ["bookingDate", "bookingSlot"]);
  assert.ok([...scheduled, ...contact].every((node) => node.formId === "booking"));
  const confirmation = document.pages["reference:contact"]!.nodes["reference:contact:confirm"];
  assert.equal(confirmation?.type, "button");
  assert.deepEqual(confirmation.action, { type: "submit", formId: "booking", successPageId: "reference:success" });
  const recovery = document.pages["reference:unavailable"]!.nodes["reference:unavailable:another-day"];
  assert.equal(recovery?.type, "button");
  assert.equal(recovery.navigateToPageId, "reference:schedule");
});

test("all four reference experiences pass the declared flow, contrast, labels and target checks", () => {
  for (const scenario of ["booking", "work-items"] as const) for (const preset of ["web", "mobile"] as const) {
    const document = createUiReferencePrototype({ scenario, preset, prototypeId: "reference", now: NOW });
    const report = evaluateUiPrototype(document);
    assert.deepEqual(report.findings.filter((finding) => finding.severity === "error"), [], `${scenario} / ${preset}`);
    assert.equal(report.renderStatus, "not-evaluated");
  }
});

test("work queue declares real searchable content, retained filter state, and explicit exception pages", () => {
  const document = createUiReferencePrototype({ scenario: "work-items", preset: "mobile", prototypeId: "work", now: NOW });
  const nodes = Object.values(document.pages["work:queue"]!.nodes);
  const queries = nodes.filter((node) => node.visibleWhen?.operator === "includes");
  assert.equal(queries.length, 3);
  assert.ok(queries.every((node) => node.visibleWhen!.key === "search" && node.visibleWhen!.value.length > 50));
  assert.equal(document.experience?.initialState?.["filter"], "all");
  assert.deepEqual(new Set(Object.values(document.pages).map((page) => page.state)), new Set(["normal", "success", "loading", "empty", "error"]));
});

test("each work item opens its own task, form, and completion flow without shared review fields", () => {
  const document = createUiReferencePrototype({ scenario: "work-items", preset: "web", prototypeId: "work", now: NOW });
  const cases = [
    { key: "launch", title: "Review launch checklist", detail: "detail", result: "result", form: "work-review", fields: ["reviewDecision", "reviewNote"] },
    { key: "access", title: "Review accessibility checks", detail: "accessibility-detail", result: "accessibility-result", form: "accessibility-review", fields: ["accessibilityDecision", "accessibilityNote"] },
    { key: "handoff", title: "Resolve support handoff", detail: "handoff-detail", result: "handoff-result", form: "support-handoff", fields: ["handoffOwner", "handoffNote"] },
  ];
  for (const item of cases) {
    const button = document.pages["work:queue"]!.nodes[`work:queue:${item.key}-open`];
    assert.equal(button?.type, "button"); assert.equal(button.label, item.title); assert.equal(button.navigateToPageId, `work:${item.detail}`);
    const detail = document.pages[`work:${item.detail}`]!; assert.equal(detail.name, item.title);
    const fields = Object.values(detail.nodes).filter((node) => node.type === "input");
    assert.deepEqual(fields.map((field) => field.fieldName), item.fields); assert.ok(fields.every((field) => field.formId === item.form));
    assert.ok(Object.values(detail.nodes).some((node) => node.type === "button" && node.action?.type === "submit" && node.action.formId === item.form && node.action.successPageId === `work:${item.result}`));
    const result = document.pages[`work:${item.result}`]!; assert.equal(result.state, "success");
    assert.ok(Object.values(result.nodes).some((node) => node.type === "text" && node.text.includes(item.title)));
    assert.ok(document.experience!.flows.some((flow) => flow.entryPageId === "work:queue" && flow.completionPageId === result.id));
  }
  assert.equal(new Set(cases.flatMap((item) => item.fields)).size, 6);
});

test("legacy documents retain exactly their original fixed geometry and fields", () => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "legacy", intent: "Existing design", now: NOW });
  const before = JSON.stringify(document);
  validatePrototypeArtifactDocument(document);
  assert.equal(JSON.stringify(document), before);
  assert.equal(document.kind, "ui");
  assert.equal(document.experience, undefined);
  const restored: unknown = JSON.parse(before);
  validatePrototypeArtifactDocument(restored);
  assert.deepEqual(restored, document);
});

test("detached parent cycles and incomplete or duplicate ownership are rejected", () => {
  const document = reference();
  const page = document.pages[document.pageOrder[0]!]!;
  const container: UiContainerNode = { id: "cycle-a", type: "container", parentId: "cycle-b", childIds: ["cycle-b"], layout: "vertical", x: 0, y: 0, width: 10, height: 10 };
  page.nodes["cycle-a"] = container;
  page.nodes["cycle-b"] = { ...container, id: "cycle-b", parentId: "cycle-a", childIds: ["cycle-a"] };
  assert.throws(() => validatePrototypeArtifactDocument(document), /cycle|root|parent/i);

  const missingRoot = reference();
  missingRoot.pages[missingRoot.pageOrder[0]!]!.rootNodeIds = [];
  assert.throws(() => validatePrototypeArtifactDocument(missingRoot), /root/i);

  const duplicateChild = reference();
  const root = firstNode(duplicateChild, "container") as UiContainerNode;
  root.childIds.push(root.childIds[0]!);
  assert.throws(() => validatePrototypeArtifactDocument(duplicateChild), /duplicates/i);

  const parentMismatch = reference();
  const firstPage = parentMismatch.pages[parentMismatch.pageOrder[0]!]!;
  const child = Object.values(firstPage.nodes).find((node) => node.parentId !== undefined)!;
  const parent = firstPage.nodes[child.parentId!] as UiContainerNode;
  parent.childIds = parent.childIds.filter((id) => id !== child.id);
  assert.throws(() => validatePrototypeArtifactDocument(parentMismatch), /owns this child/i);
});

test("normal navigation cycles remain supported independently of the node ownership graph", () => {
  const document = reference();
  const button = document.pages["reference:success"]!.nodes["reference:success:review-details"];
  assert.equal(button?.type, "button");
  button.navigateToPageId = "reference:discover";
  validatePrototypeArtifactDocument(document);
});

test("actions reject dangling form, destination, state keys, and ambiguous navigation", () => {
  for (const action of [
    { type: "submit", formId: "missing", successPageId: "reference:success" },
    { type: "submit", formId: "booking", successPageId: "missing" },
    { type: "set-state", key: "missing", value: "x" },
    { type: "reset", formId: "missing" },
    { type: "eval", code: "alert(1)" },
    { type: "back", script: "alert(1)" },
  ]) {
    const document = reference();
    const button = firstNode(document, "button");
    assert.equal(button.type, "button");
    delete button.navigateToPageId;
    Object.assign(button, { action });
    assert.throws(() => validatePrototypeArtifactDocument(document), /action/);
  }
  const ambiguous = reference();
  Object.assign(firstNode(ambiguous, "button"), { action: { type: "back" } });
  assert.throws(() => validatePrototypeArtifactDocument(ambiguous), /mutually exclusive/);
});

test("flow and visibility references cannot silently point outside the artifact", () => {
  const flow = reference();
  flow.experience!.flows[0]!.completionPageId = "missing";
  assert.throws(() => validatePrototypeArtifactDocument(flow), /completionPageId/);
  const visibility = reference();
  firstNode(visibility, "text").visibleWhen = { key: "missing", operator: "equals", value: "shown" };
  assert.throws(() => validatePrototypeArtifactDocument(visibility), /visibleWhen.key/);
  const inheritedPage = reference();
  inheritedPage.pageOrder[0] = "toString";
  assert.throws(() => validatePrototypeArtifactDocument(inheritedPage), /pageOrder/);
  const inheritedDestination = reference();
  const button = firstNode(inheritedDestination, "button");
  assert.equal(button.type, "button");
  button.navigateToPageId = "constructor";
  assert.throws(() => validatePrototypeArtifactDocument(inheritedDestination), /navigateToPageId/);
});

test("presentation rejects CSS injection, missing tokens, unsafe fonts and unbounded numeric styles", () => {
  const invalidStyles = [
    { color: "red;display:none" }, { background: "url(https://example.invalid/track)" },
    { color: "var(--untrusted)" }, { color: "token:missing" }, { fontFamily: "system-ui; color: red" },
    { background: "</style><script>alert(1)</script>" }, { radius: -1 }, { fontSize: Infinity },
    { lineHeight: 20 }, { fontWeight: 1001 },
  ];
  for (const presentation of invalidStyles) {
    const document = reference();
    Object.assign(firstNode(document, "text"), { presentation });
    assert.throws(() => validatePrototypeArtifactDocument(document), /presentation/);
  }
  const numericColor = reference();
  numericColor.experience!.tokens["text"] = 123;
  assert.throws(() => validatePrototypeArtifactDocument(numericColor), /presentation/);
  const alias = reference();
  alias.experience!.tokens["text"] = "token:accent";
  assert.throws(() => validatePrototypeArtifactDocument(alias), /aliases/);
});

test("new semantics are closed and bounded, including state values and select options", () => {
  const badExperience = reference();
  Object.assign(badExperience.experience!, { script: "alert(1)" });
  assert.throws(() => validatePrototypeArtifactDocument(badExperience), /not allowed/);
  const tooLong = reference();
  tooLong.experience!.initialState!["bookingName"] = "x".repeat(4097);
  assert.throws(() => validatePrototypeArtifactDocument(tooLong), /4096/);
  const statePollution = reference();
  statePollution.experience!.initialState = JSON.parse('{"__proto__":"x"}') as Record<string, string>;
  assert.throws(() => validatePrototypeArtifactDocument(statePollution), /reserved/);
  const badSelect = reference();
  const select = badSelect.pages["reference:schedule"]!.nodes["reference:schedule:slot"];
  assert.equal(select?.type, "input");
  select.options!.push({ ...select.options![0]! });
  assert.throws(() => validatePrototypeArtifactDocument(badSelect), /unique/);
});

test("the original prompt preserves the existing 20000-character request boundary without truncation", () => {
  const document = reference();
  const originalPrompt = "x".repeat(20_000);
  document.experience!.brief.originalPrompt = originalPrompt;
  validatePrototypeArtifactDocument(document);
  assert.equal(document.experience!.brief.originalPrompt, originalPrompt);
  const restored = JSON.parse(JSON.stringify(document)) as UiPrototypeDocument;
  validatePrototypeArtifactDocument(restored);
  assert.equal(restored.experience!.brief.originalPrompt, originalPrompt);
  document.experience!.brief.originalPrompt += "x";
  assert.throws(() => validatePrototypeArtifactDocument(document), /originalPrompt.*20000/);
});

test("new flow and form references preserve IDs derived from an accepted 320-character prototype ID", () => {
  const prototypeId = "p".repeat(320);
  const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId, now: NOW });
  const formId = `${prototypeId}:form:booking`;
  for (const page of Object.values(document.pages)) for (const node of Object.values(page.nodes)) {
    if (node.type === "input" && node.formId === "booking") node.formId = formId;
    if (node.type === "button" && node.action?.type === "submit") node.action.formId = formId;
  }
  const reset = document.pages[`${prototypeId}:success`]!.nodes[`${prototypeId}:success:start-again`];
  assert.equal(reset?.type, "button"); reset.action = { type: "reset", formId };
  validatePrototypeArtifactDocument(document);
  const restored = JSON.parse(JSON.stringify(document)) as UiPrototypeDocument;
  validatePrototypeArtifactDocument(restored); assert.deepEqual(restored, document);
  assert.equal(document.experience!.flows[0]!.entryPageId, `${prototypeId}:discover`);
  assert.equal(document.experience!.flows[0]!.completionPageId, `${prototypeId}:success`);
  const field = firstNode(document, "input"); assert.equal(field.type, "input");
  field.formId = "f".repeat(513);
  assert.throws(() => validatePrototypeArtifactDocument(document), /formId.*512/);
});

test("token projection is browser-safe, explicit, immutable, and rejects unresolved values", () => {
  const document = reference();
  const presentation = { color: "token:text", fontFamily: "token:font", radius: 12, fontSize: 22 };
  assert.deepEqual(resolveUiPresentation(presentation, document.experience), { color: "#17252b", fontFamily: "Inter, system-ui, sans-serif", radius: 12, fontSize: 22 });
  assert.equal(presentation.color, "token:text");
  assert.deepEqual(resolveUiPresentation(undefined), {});
  assert.throws(() => resolveUiPresentation({ color: "token:missing" }, document.experience), /resolved string/);
});

test("BlankPrototypeDocument preserves legacy empty documents and validates optional authored nodes", () => {
  const legacy: BlankPrototypeDocument = {
    schemaVersion: 1,
    kind: "blank",
    prototypeId: "blank-legacy",
    name: "Scratchpad",
    createdAt: NOW,
    updatedAt: NOW,
  };
  validatePrototypeArtifactDocument(legacy);
  validatePrototypeArtifactDocumentLight(legacy);

  const authored: BlankPrototypeDocument = {
    ...legacy,
    prototypeId: "blank-authored",
    width: 960,
    height: 640,
    nodeOrder: ["card", "title", "field", "cta", "photo"],
    nodes: {
      card: {
        id: "card",
        type: "container",
        layout: "free",
        childIds: ["title"],
        fill: "#f8fafc",
        x: 40,
        y: 40,
        width: 360,
        height: 220,
        presentation: { background: "#f8fafc", borderColor: "#cbd5e1", radius: 16 },
      },
      title: {
        id: "title",
        type: "text",
        parentId: "card",
        text: "Authored note",
        fontSize: 20,
        color: "#0f172a",
        x: 64,
        y: 64,
        width: 240,
        height: 48,
      },
      field: {
        id: "field",
        type: "input",
        placeholder: "Filter notes",
        label: "Filter",
        fieldName: "filter",
        formId: "scratch",
        x: 440,
        y: 40,
        width: 240,
        height: 52,
      },
      cta: {
        id: "cta",
        type: "button",
        label: "Clear filter",
        action: { type: "reset", formId: "scratch" },
        visibleWhen: { key: "filter", operator: "not-equals", value: "" },
        x: 440,
        y: 112,
        width: 160,
        height: 48,
      },
      photo: {
        id: "photo",
        type: "image",
        alt: "Reference sketch",
        assetId: "asset-1",
        x: 440,
        y: 180,
        width: 240,
        height: 160,
      },
    },
  };
  validatePrototypeArtifactDocument(authored);
  validatePrototypeArtifactDocumentLight(authored);
  const roundTrip: unknown = JSON.parse(JSON.stringify(authored));
  validatePrototypeArtifactDocument(roundTrip);
  assert.deepEqual(roundTrip, authored);

  for (const invalid of [
    { ...authored, width: 0 },
    { ...authored, height: 10_001 },
    { ...authored, nodeOrder: ["card", "title", "field", "cta"] },
    { ...legacy, nodeOrder: ["missing"] },
    { ...authored, nodes: { ...authored.nodes, title: { ...authored.nodes!.title!, id: "wrong-id" } } },
    { ...authored, nodes: { ...authored.nodes, cta: { ...authored.nodes!.cta!, navigateToPageId: "page-2", action: undefined } } },
    { ...authored, nodes: { ...authored.nodes, cta: { ...authored.nodes!.cta!, action: { type: "submit", formId: "scratch", successPageId: "done" } } } },
    { ...authored, nodes: { ...authored.nodes, title: { ...authored.nodes!.title!, x: 20_000 } } },
  ]) {
    assert.throws(() => validatePrototypeArtifactDocument(invalid), PrototypeArtifactValidationError);
    assert.throws(() => validatePrototypeArtifactDocumentLight(invalid), PrototypeArtifactValidationError);
  }
});

test("responsive UI pages with deviceFrame allow tall scrollable heights up to 8000px while fixed pages require exact viewport height", () => {
  const frame = getDeviceFrame("iphone-13")!;
  const responsive = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "tall-mobile", now: NOW });
  responsive.deviceFrame = frame.id;
  responsive.defaultViewport = { width: frame.width, height: frame.height };
  for (const page of Object.values(responsive.pages)) {
    page.width = frame.width;
    page.height = Math.max(page.height, frame.height);
  }
  responsive.pages["tall-mobile:discover"]!.height = 2400;
  responsive.pages["tall-mobile:detail"]!.height = 8000;
  validatePrototypeArtifactDocument(responsive);
  validatePrototypeArtifactDocumentLight(responsive);

  for (const badHeight of [frame.height - 1, 8001]) {
    const invalid = structuredClone(responsive);
    invalid.pages["tall-mobile:discover"]!.height = badHeight;
    assert.throws(() => validatePrototypeArtifactDocument(invalid), /document\.pages\.tall-mobile:discover/);
    assert.throws(() => validatePrototypeArtifactDocumentLight(invalid), /document\.pages\.tall-mobile:discover/);
  }

  const badWidth = structuredClone(responsive);
  badWidth.pages["tall-mobile:discover"]!.width = frame.width + 10;
  assert.throws(() => validatePrototypeArtifactDocument(badWidth), /document\.pages\.tall-mobile:discover/);

  const fixed = generateDemoPrototype({ kind: "mobile", prototypeId: "fixed-framed", intent: "Mobile", now: NOW });
  assert.equal(fixed.kind, "ui");
  fixed.deviceFrame = frame.id;
  fixed.defaultViewport = { width: frame.width, height: frame.height };
  for (const page of Object.values(fixed.pages)) {
    page.width = frame.width;
    page.height = frame.height;
  }
  validatePrototypeArtifactDocument(fixed);
  fixed.pages[fixed.pageOrder[0]!]!.height = frame.height + 100;
  assert.throws(() => validatePrototypeArtifactDocument(fixed), /portrait viewport/);
  assert.throws(() => validatePrototypeArtifactDocumentLight(fixed), /portrait viewport/);
});
