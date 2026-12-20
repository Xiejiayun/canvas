import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { chromium } from "playwright";
import postcss from "postcss";

import type { UiPrototypeDocument } from "../src/contracts.js";
import { PrototypeArtifactValidationError } from "../src/light-validation.js";
import { createUiReferencePrototype } from "../src/ui-reference-prototypes.js";
import { generateDemoPrototype } from "../src/generator.js";
import { renderUiPrototypeHtml, UI_PROTOTYPE_CSS, UI_PROTOTYPE_RUNTIME_SOURCE, UI_PROTOTYPE_SCRIPT } from "../src/ui-renderer.js";

const NOW = "2026-09-13T09:00:00.000Z";
const booking = () => createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "booking", now: NOW });

test("shared prototype CSS keeps viewport, motion, print and embedded rules independent of safe-area support", () => {
  const { nodes } = postcss.parse(UI_PROTOTYPE_CSS);
  const atRoot = (name: string, condition: string) => nodes.some(node =>
    node.type === "atrule" && node.name === name && node.params.includes(condition));
  assert.ok(atRoot("supports", "100dvh"));
  assert.ok(atRoot("media", "prefers-reduced-motion"));
  assert.ok(atRoot("media", "print"));
  assert.ok(nodes.some(node => node.type === "rule" && node.selector.includes(".deliverable-embedded")));
});

test("shared HTML safely embeds untrusted copy and metadata without executable interpolation", () => {
  const document = booking();
  document.name = '</script><script>alert("untrusted")</script>';
  const heading = Object.values(document.pages[document.pageOrder[0]!]!.nodes).find(node => node.type === "text")!;
  assert.equal(heading.type, "text");
  if (heading.type === "text") heading.text = '<img src=x onerror="alert(1)">';
  const html = renderUiPrototypeHtml(document, { title: "<untrusted>", sourceRevisionId: '"><img onerror=alert(2)>' });
  assert.match(html, /name="viewport"/u);
  assert.match(html, /viewport-fit=cover, interactive-widget=resizes-content/u);
  assert.match(html, /env\(safe-area-inset-bottom,0px\)/u);
  assert.match(html, /Content-Security-Policy/u);
  assert.match(html, /form-action &#39;none&#39;/u);
  assert.match(html, /<title>&lt;untrusted&gt;<\/title>/u);
  assert.doesNotMatch(html, /<script>alert|<img src=x|<img onerror/u);
  assert.equal((html.match(/<script>/gu) ?? []).length, 1);
  const source = html.match(/<script>([\s\S]*)<\/script>/u)![1]!;
  assert.doesNotThrow(() => new Script(source));
  assert.equal(UI_PROTOTYPE_SCRIPT, UI_PROTOTYPE_RUNTIME_SOURCE.replace("export function mountUiPrototype", "function mountUiPrototype"));
});

test("unresolved images are explicitly labeled as placeholders in HTML and print", () => {
  const document = booking();
  const page = document.pages[document.pageOrder[0]!]!;
  const root = page.nodes[page.rootNodeIds[0]!]!;
  assert.equal(root.type, "container");
  if (root.type !== "container") return;
  root.childIds.push("unresolved-image");
  page.nodes["unresolved-image"] = { id: "unresolved-image", type: "image", parentId: root.id, x: 24, y: 24, width: 200, height: 120, alt: "Studio <interior>", assetId: "unresolved-resource" };
  const printed = renderUiPrototypeHtml(document, { mode: "print", pageIds: [page.id] });
  assert.match(printed, /aria-label="Image placeholder: Studio &lt;interior&gt;"/u);
  assert.match(printed, /<strong>Image placeholder<\/strong><span>Studio &lt;interior&gt;<\/span>/u);
  assert.doesNotMatch(printed, /<img/iu);
  assert.match(renderUiPrototypeHtml(document), /"Image placeholder: " \+ node.alt/u);
});

test("print rendering is script-free, follows the responsive tree, and resolves semantic tokens", () => {
  const document = booking();
  const html = renderUiPrototypeHtml(document, { mode: "print", pageIds: ["booking:schedule"] });
  assert.doesNotMatch(html, /<script/iu);
  assert.match(html, /data-page-count="1"/u);
  assert.match(html, /background:#f7f6f2/u);
  assert.match(html, /<label for="print-booking:schedule-booking:schedule:date">Visit date \(required\)<\/label>/u);
  assert.match(html, /<select[^>]+id="print-booking:schedule-booking:schedule:slot"/u);
  assert.equal((html.match(/data-node-id="booking:schedule:date"/gu) ?? []).length, 1);
  assert.throws(() => renderUiPrototypeHtml(document, { mode: "print", pageIds: ["missing"] }), /selection/u);
  assert.throws(() => renderUiPrototypeHtml(document, { pageIds: ["booking:discover"] }), /print mode/u);
});

test("legacy fixed documents preserve absolute artboard geometry in print", () => {
  const document = generateDemoPrototype({ kind: "web", prototypeId: "legacy", intent: "Legacy UI", now: NOW });
  assert.equal(document.kind, "ui");
  if (document.kind !== "ui") return;
  const html = renderUiPrototypeHtml(document, { mode: "print" });
  const first = document.pages[document.pageOrder[0]!]!;
  assert.match(html, new RegExp(`width:${first.width}px;height:${first.height}px`));
  assert.match(html, /class="deliverable-fixed"/u);
  assert.match(renderUiPrototypeHtml(document), /Actual size/u);
});

function executablePath(): string | undefined {
  return process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
}

function fixedConditionalDocument(): UiPrototypeDocument {
  return {
    schemaVersion: 1,
    kind: "ui",
    prototypeId: "fixed-visibility",
    name: "Fixed Visibility & Form",
    preset: "web",
    defaultViewport: { width: 960, height: 640 },
    pageOrder: ["form-page", "done-page"],
    createdAt: NOW,
    updatedAt: NOW,
    experience: {
      version: 1,
      platform: "web",
      layout: "fixed",
      tokens: { paper: "#ffffff", card: "#f1f5f9", ink: "#0f172a" },
      brief: {
        originalPrompt: "Test fixed container visibility and form actions",
        audience: "Reviewers",
        primaryTask: "Toggle conditional section and submit",
        artDirection: "Clean",
        assumptions: ["Local simulation"],
      },
      flows: [{ name: "Complete form", entryPageId: "form-page", completionPageId: "done-page" }],
      initialState: { showExtra: "no", email: "", extraNote: "" },
    },
    pages: {
      "form-page": {
        id: "form-page",
        name: "Form",
        width: 960,
        height: 640,
        rootNodeIds: ["root"],
        nodes: {
          // Intentionally place child container before parent container in record insertion order and give child a larger area to verify topological ancestor depth sorting!
          "extra-card": {
            id: "extra-card",
            type: "container",
            parentId: "outer-panel",
            layout: "free",
            childIds: ["extra-heading", "extra-input", "email-preview-box"],
            x: 40,
            y: 260,
            width: 500,
            height: 240,
            presentation: { background: "token:card", radius: 12 },
          },
          "outer-panel": {
            id: "outer-panel",
            type: "container",
            parentId: "root",
            layout: "free",
            childIds: ["extra-card"],
            visibleWhen: { key: "showExtra", operator: "equals", value: "yes" },
            x: 40,
            y: 260,
            width: 400,
            height: 200,
            presentation: { background: "token:paper", radius: 16 },
          },
          "email-preview-box": {
            id: "email-preview-box",
            type: "container",
            parentId: "extra-card",
            layout: "free",
            childIds: ["email-preview-badge"],
            visibleWhen: { key: "email", operator: "not-equals", value: "" },
            x: 60,
            y: 430,
            width: 260,
            height: 44,
          },
          "email-preview-badge": {
            id: "email-preview-badge",
            type: "text",
            parentId: "email-preview-box",
            text: "Email entered",
            fontSize: 14,
            x: 72,
            y: 438,
            width: 200,
            height: 24,
          },
          root: {
            id: "root",
            type: "container",
            layout: "free",
            childIds: ["toggle-yes", "toggle-no", "email-input", "outer-panel", "submit-btn"],
            x: 0,
            y: 0,
            width: 960,
            height: 640,
            presentation: { background: "token:paper", color: "token:ink" },
          },
          "toggle-yes": {
            id: "toggle-yes",
            type: "button",
            parentId: "root",
            label: "Show extra",
            action: { type: "set-state", key: "showExtra", value: "yes" },
            x: 40,
            y: 96,
            width: 140,
            height: 44,
          },
          "toggle-no": {
            id: "toggle-no",
            type: "button",
            parentId: "root",
            label: "Hide extra",
            action: { type: "set-state", key: "showExtra", value: "no" },
            x: 200,
            y: 96,
            width: 140,
            height: 44,
          },
          "email-input": {
            id: "email-input",
            type: "input",
            parentId: "root",
            label: "Email",
            placeholder: "you@example.com",
            inputType: "email",
            fieldName: "email",
            formId: "signup",
            required: true,
            x: 40,
            y: 164,
            width: 320,
            height: 72,
          },
          "extra-heading": {
            id: "extra-heading",
            type: "text",
            parentId: "extra-card",
            text: "Extra details section",
            fontSize: 18,
            x: 60,
            y: 280,
            width: 280,
            height: 32,
          },
          "extra-input": {
            id: "extra-input",
            type: "input",
            parentId: "extra-card",
            label: "Extra note",
            placeholder: "Required when visible",
            fieldName: "extraNote",
            formId: "signup",
            required: true,
            x: 60,
            y: 330,
            width: 320,
            height: 72,
          },
          "submit-btn": {
            id: "submit-btn",
            type: "button",
            parentId: "root",
            label: "Submit form",
            action: { type: "submit", formId: "signup", successPageId: "done-page" },
            x: 40,
            y: 540,
            width: 180,
            height: 48,
          },
        },
      },
      "done-page": {
        id: "done-page",
        name: "Done",
        width: 960,
        height: 640,
        state: "success",
        rootNodeIds: ["done-root"],
        nodes: {
          "done-root": {
            id: "done-root",
            type: "container",
            layout: "free",
            childIds: ["done-title", "back-btn"],
            x: 0,
            y: 0,
            width: 960,
            height: 640,
          },
          "done-title": {
            id: "done-title",
            type: "text",
            parentId: "done-root",
            text: "Submission complete",
            fontSize: 28,
            x: 40,
            y: 40,
            width: 360,
            height: 48,
          },
          "back-btn": {
            id: "back-btn",
            type: "button",
            parentId: "done-root",
            label: "Go back",
            action: { type: "back" },
            x: 40,
            y: 120,
            width: 140,
            height: 44,
          },
        },
      },
    },
  };
}

test("ui-renderer uses light validation without pulling heavy HTML AST parsers and propagates fixed ancestor visibleWhen + container depth order in print", async () => {
  const rendererSource = await readFile(new URL("../src/ui-renderer.ts", import.meta.url), "utf8");
  assert.match(rendererSource, /from "\.\/light-validation\.js"/u);
  assert.doesNotMatch(rendererSource, /from "\.\/validation\.js"/u);

  const document = fixedConditionalDocument();
  const invalid = structuredClone(document) as unknown as Record<string, unknown>;
  delete invalid["name"];
  assert.throws(() => renderUiPrototypeHtml(invalid as unknown as UiPrototypeDocument), PrototypeArtifactValidationError);

  const hiddenPrint = renderUiPrototypeHtml(document, { mode: "print", pageIds: ["form-page"] });
  for (const id of ["outer-panel", "extra-card", "extra-heading", "extra-input"]) {
    assert.match(hiddenPrint, new RegExp(`data-node-id="${id}" hidden`, "u"), `${id} must inherit hidden state in fixed print mode`);
  }
  const rootPos = hiddenPrint.indexOf('data-node-id="root"');
  const outerPos = hiddenPrint.indexOf('data-node-id="outer-panel"');
  const extraPos = hiddenPrint.indexOf('data-node-id="extra-card"');
  assert.ok(rootPos !== -1 && outerPos !== -1 && extraPos !== -1);
  assert.ok(rootPos < outerPos && outerPos < extraPos, "Parent containers must render before child containers regardless of insertion order or child size");

  document.experience!.initialState!["showExtra"] = "yes";
  const visiblePrint = renderUiPrototypeHtml(document, { mode: "print", pageIds: ["form-page"] });
  for (const id of ["outer-panel", "extra-card", "extra-heading", "extra-input"]) {
    assert.doesNotMatch(visiblePrint, new RegExp(`data-node-id="${id}" hidden`, "u"), `${id} must be visible when ancestor condition matches`);
  }
});

test("long mobile pages start at the top on navigation and restore a visible trigger on Back", { timeout: 60_000 }, async () => {
  const prototype = createUiReferencePrototype({ scenario: "work-items", preset: "mobile", prototypeId: "review", now: NOW });
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  try {
    const viewport = { width: 320, height: 360 };
    for (const embedded of [false, true]) {
      const page = await browser.newPage({ viewport });
      await page.setContent(renderUiPrototypeHtml(prototype, { embedded }));
      const trigger = page.getByRole("button", { name: "Review accessibility checks", exact: true });
      await trigger.focus();
      assert.ok(await page.evaluate<number>("window.scrollY") > 0);
      await page.keyboard.press("Enter");
      assert.equal(await page.locator("#prototype-page:focus").getAttribute("data-page-id"), "review:accessibility-detail");
      const detail = await page.locator("#prototype-page").boundingBox();
      assert.ok(detail && Math.abs(detail.y) <= 1, "Start at the content, not below a tall review toolbar");
      const heading = await page.getByRole("heading", { name: "Review accessibility checks", exact: true }).boundingBox();
      assert.ok(heading && heading.y >= 0 && heading.y + heading.height <= viewport.height);

      if (!embedded) {
        await page.getByRole("button", { name: "Back", exact: true }).click();
        assert.equal(await page.locator("#prototype-page :focus").textContent(), "Review accessibility checks");
        const restored = await trigger.boundingBox();
        assert.ok(restored && restored.y >= 0 && restored.y + restored.height <= viewport.height);
        await page.keyboard.press("Enter");
        await page.getByRole("button", { name: "Reset prototype", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Back to work queue", exact: true }).click();
      }
      assert.equal(await page.locator("#prototype-page:focus").getAttribute("data-page-id"), "review:queue");
      const queue = await page.locator("#prototype-page").boundingBox();
      assert.ok(queue && Math.abs(queue.y) <= 1);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("correcting a field removes the error from its accessible description but keeps help text", { timeout: 60_000 }, async () => {
  const prototype = createUiReferencePrototype({ scenario: "work-items", preset: "web", prototypeId: "review", now: NOW });
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  try {
    const page = await browser.newPage();
    await page.setContent(renderUiPrototypeHtml(prototype));
    const session = await page.context().newCDPSession(page);
    const description = async (selector: string) => {
      const { root } = await session.send("DOM.getDocument");
      const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      const { nodes } = await session.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
      assert.ok(nodes[0] && !nodes[0].ignored);
      return nodes[0].description?.value ?? "";
    };
    await page.getByRole("button", { name: "Review accessibility checks", exact: true }).click();
    const note = "input[name=accessibilityNote]";
    const decision = "select[name=accessibilityDecision]";
    const help = await description(note);
    assert.match(help, /additional check/u);
    await page.getByRole("button", { name: "Save accessibility review", exact: true }).click();
    assert.match(await description(note), /Accessibility review note is required/u);
    assert.match(await description(decision), /Accessibility decision is required/u);
    await page.locator(note).fill("Reviewed.");
    assert.equal(await page.locator(note).getAttribute("aria-invalid"), "false");
    assert.equal(await description(note), help);
    await page.locator(decision).selectOption("accepted");
    assert.equal(await description(decision), "");
  } finally {
    await browser.close();
  }
});

test("validation errors stay with their field when pages reuse a node id", { timeout: 60_000 }, async () => {
  const prototype = createUiReferencePrototype({ scenario: "work-items", preset: "mobile", prototypeId: "review", now: NOW });
  for (const pageId of ["review:accessibility-detail", "review:handoff-detail"]) {
    const nodes = prototype.pages[pageId]!.nodes;
    const note = nodes[`${pageId}:note`]!;
    const parent = nodes[note.parentId!];
    assert.ok(parent?.type === "container");
    parent.childIds = parent.childIds.map(id => id === note.id ? "note" : id);
    delete nodes[note.id];
    nodes["note"] = { ...note, id: "note" };
  }
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  try {
    const page = await browser.newPage();
    await page.setContent(renderUiPrototypeHtml(prototype));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const review = page.getByLabel("Accessibility review note (required)", { exact: true });
    const handoff = page.getByLabel("Handoff note (required)", { exact: true });
    await button("Review accessibility checks").click();
    await button("Save accessibility review").click();
    assert.equal(await review.getAttribute("aria-invalid"), "true");
    await button("Back to work queue").click();
    await button("Resolve support handoff").click();
    assert.equal(await handoff.getAttribute("aria-invalid"), "false");
    assert.equal(await page.locator(".deliverable-error:visible").count(), 0);
    await handoff.fill("Handoff only.");
    await button("Back to work queue").click();
    await button("Review accessibility checks").click();
    assert.equal(await review.inputValue(), "");
    assert.equal(await review.getAttribute("aria-invalid"), "true");
    assert.equal(await page.locator("#field-note-error").textContent(), "Accessibility review note is required.");
    await button("Reset prototype").click();
    await button("Review accessibility checks").click();
    assert.equal(await review.getAttribute("aria-invalid"), "false");
  } finally {
    await browser.close();
  }
});

test("navigation cancels a pending simulation without losing input or affecting the next form", { timeout: 60_000 }, async () => {
  const prototype = createUiReferencePrototype({ scenario: "work-items", preset: "mobile", prototypeId: "review", now: NOW });
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  try {
    for (const shouldFail of [false, true]) {
      const page = await browser.newPage();
      await page.clock.install();
      await page.setContent(renderUiPrototypeHtml(prototype));
      const screen = page.locator("#prototype-page");
      const feedback = screen.locator(".deliverable-feedback");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const decision = page.getByLabel("Accessibility decision (required)", { exact: true });
      const note = page.getByLabel("Accessibility review note (required)", { exact: true });
      if (shouldFail) await page.getByLabel("Fail next submission").check();
      await button("Review accessibility checks").click();
      await decision.selectOption("accepted");
      await note.fill("Reviewed.");
      await page.clock.pauseAt(new Date(await page.evaluate<number>("Date.now()") + 1000));
      await button("Save accessibility review").click();
      assert.equal(await screen.getAttribute("aria-busy"), "true");
      assert.ok(await decision.isDisabled());
      assert.ok(await note.isDisabled());
      await button("Back to work queue").click();
      await button("Resolve support handoff").click();
      assert.equal(await screen.getAttribute("aria-busy"), "false");
      assert.ok(await button("Confirm support handoff").isEnabled());
      await page.clock.runFor(600);
      assert.equal(await screen.getAttribute("data-page-id"), "review:handoff-detail");
      assert.equal(await feedback.textContent(), "");
      assert.equal(await feedback.getAttribute("data-status"), "normal");

      await button("Back to work queue").click();
      await button("Review accessibility checks").click();
      assert.ok(await decision.isEnabled());
      assert.ok(await note.isEditable());
      assert.equal(await decision.inputValue(), "accepted");
      assert.equal(await note.inputValue(), "Reviewed.");
      await button("Save accessibility review").click();
      await page.clock.runFor(500);
      assert.equal(await screen.getAttribute("data-page-id"), "review:accessibility-result");
      assert.equal(await feedback.getAttribute("data-status"), "success");
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("interactive mountUiPrototype propagates ancestor visibleWhen in fixed layout, orders containers by depth, and validates/submits forms", { timeout: 60_000 }, async () => {
  const document = fixedConditionalDocument();
  const executable = executablePath();
  const browser = await chromium.launch({ headless: true, ...(executable === undefined ? {} : { executablePath: executable }) });
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.install();
    await page.setContent(renderUiPrototypeHtml(document));
    await page.locator('.deliverable-page[data-page-id="form-page"]').waitFor();

    const containerOrder = await page.evaluate<string[]>(`Array.from(document.querySelectorAll('.deliverable-node.container')).map(el => el.dataset.nodeId)`);
    assert.deepEqual(containerOrder, ["root", "outer-panel", "extra-card", "email-preview-box"]);

    const hiddenStates = () => page.evaluate<Record<string, boolean>>(`Object.fromEntries(["outer-panel", "extra-card", "extra-heading", "extra-input", "email-preview-box", "email-preview-badge"].map(id => [id, document.querySelector('[data-node-id="' + id + '"]').hidden]))`);
    assert.deepEqual(await hiddenStates(), {
      "outer-panel": true,
      "extra-card": true,
      "extra-heading": true,
      "extra-input": true,
      "email-preview-box": true,
      "email-preview-badge": true,
    });

    await page.locator('[data-node-id="toggle-yes"]').click();
    assert.deepEqual(await hiddenStates(), {
      "outer-panel": false,
      "extra-card": false,
      "extra-heading": false,
      "extra-input": false,
      "email-preview-box": true,
      "email-preview-badge": true,
    });

    // Typing into email-input triggers refreshVisibility() and reveals email-preview-box + its child email-preview-badge!
    await page.locator("#field-email-input").fill("person@example.com");
    assert.deepEqual(await hiddenStates(), {
      "outer-panel": false,
      "extra-card": false,
      "extra-heading": false,
      "extra-input": false,
      "email-preview-box": false,
      "email-preview-badge": false,
    });

    // When visible, required extra-input blocks submission if empty
    await page.locator('[data-node-id="submit-btn"]').click();
    assert.equal(await page.locator(".deliverable-page").getAttribute("data-page-id"), "form-page");
    assert.match((await page.locator("#field-extra-input-error").textContent()) ?? "", /Extra note is required/u);

    // Hide the ancestor container again -> descendant required input and nested badge are hidden and submission succeeds!
    await page.locator('[data-node-id="toggle-no"]').click();
    assert.deepEqual(await hiddenStates(), {
      "outer-panel": true,
      "extra-card": true,
      "extra-heading": true,
      "extra-input": true,
      "email-preview-box": true,
      "email-preview-badge": true,
    });
    await page.getByLabel("Fail next submission").check();
    await page.clock.pauseAt(new Date(await page.evaluate<number>("Date.now()") + 1000));
    await page.locator('[data-node-id="submit-btn"]').click();
    assert.ok(await page.locator('[data-node-id="toggle-yes"]').isDisabled());
    assert.ok(await page.locator("#field-email-input").isDisabled());
    assert.ok(await page.getByRole("button", { name: "Reset prototype" }).isEnabled());
    await page.clock.runFor(500);
    assert.equal(await page.locator(".deliverable-feedback").getAttribute("data-status"), "error");
    assert.ok(await page.locator('[data-node-id="toggle-yes"]').isEnabled());
    assert.ok(await page.locator("#field-email-input").isEditable());
    await page.locator('[data-node-id="submit-btn"]').click();
    await page.clock.runFor(500);
    await page.locator('.deliverable-page[data-page-id="done-page"]').waitFor();
    assert.match((await page.locator('[data-node-id="done-title"]').textContent()) ?? "", /Submission complete/u);

    // Back action returns to form-page with state preserved
    await page.locator('[data-node-id="back-btn"]').click();
    await page.locator('.deliverable-page[data-page-id="form-page"]').waitFor();
    assert.equal(await page.locator("#field-email-input").inputValue(), "person@example.com");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
