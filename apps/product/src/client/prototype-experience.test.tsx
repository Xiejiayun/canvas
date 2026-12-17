import { createUiReferencePrototype, validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { IntentEntry } from "./App";
import { createBlankPrototype, createMobilePrototype } from "./model";
import { PrototypeDesignReview } from "./PrototypeDesignReview";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { nodeTemplate } from "./workspace-shell-helpers";
import { artifactDocument, prototypeFromRevision } from "../shared/artifact-projection";
import { createDesktopProductAdapter, createHttpProductAdapter, createLlmProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import type { CanvasDesktopBridge } from "./desktop-runtime";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

const NOW = "2026-09-13T10:00:00.000Z";

describe("Web and Mobile prototype experience", () => {
  it.each(["web", "mobile"] as const)("preserves responsive %s actions, state and source files through a canonical scoped model edit", async (preset) => {
    const document = createUiReferencePrototype({ scenario: "booking", preset, prototypeId: "responsive-edit", now: NOW });
    document.sourceFiles = [{ path: "src/booking.tsx", content: "export const booking = 'preserved';" }];
    const prototype = prototypeFromRevisionResponse({ revisionId: "development:responsive-edit", revisionNumber: 1, status: "draft", document });
    const pageId = document.pageOrder.find((id) => id.endsWith(":contact"))!;
    const field = Object.values(document.pages[pageId]!.nodes).find((node) => node.type === "input" && node.fieldName === "bookingEmail")!;
    const edited = structuredClone(document);
    const editedField = edited.pages[pageId]!.nodes[field.id]!;
    if (editedField.type !== "input") throw new Error("Expected input");
    editedField.label = "Verified email";
    let sent: unknown;
    const bridge = { models: { generatePrototype: async (input: unknown) => { sent = input; return { document: edited, providerId: "github-copilot" }; } } } as unknown as CanvasDesktopBridge;
    const { prototype: result } = await createDesktopProductAdapter(bridge).generate({ prompt: "Rename only the email field label", scope: "selection", placeholderId: "progress-only", anchor: { x: 900, y: 0 }, currentPrototype: prototype, pageId, selectedNodeIds: [field.id] });
    expect(sent).toEqual({ intent: "Rename only the email field label", prototypeId: document.prototypeId, artifactKind: preset, artifactEdit: { document, scope: "selection", pageId, semanticObjectIds: [field.id] } });
    expect(result.id).toBe(prototype.id);
    expect(prototypeDocumentForContext(result)).toEqual(edited);
  });

  for (const scenario of ["booking", "work-items"] as const) for (const preset of ["web", "mobile"] as const) {
    it(`preserves the complete ${scenario} ${preset} artifact through the client`, () => {
      const document = createUiReferencePrototype({ scenario, preset, prototypeId: "experience", now: NOW });
      const prototype = prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "draft", document });
      expect(prototypeDocumentForContext(prototype)).toEqual(document);
    });
  }

  it("edits a form label without losing actions, tokens, flows or undo history", () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "experience", now: NOW });
    const prototype = prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "draft", document });
    if (prototype.kind !== "mobile") throw new Error("Expected Mobile");
    const contact = prototype.pages.find((page) => page.id.endsWith(":contact"))!;
    const field = contact.nodes.find((node) => node.fieldName === "bookingEmail")!;
    const initial = createInitialWorkspaceState({ projectId: "project-1", projectName: "Booking", intent: "Book a visit", prototypes: [prototype], conversations: [] });
    const edited = workspaceReducer(initial, { type: "updateNode", prototypeId: prototype.id, pageId: contact.id, nodeId: field.id, fields: { inputLabel: "Contact email", required: true } });
    const expected = structuredClone(document);
    const expectedField = expected.pages[contact.id]!.nodes[field.id]!;
    if (expectedField.type !== "input") throw new Error("Expected field");
    expectedField.label = "Contact email";
    expectedField.required = true;
    expect(prototypeDocumentForContext(edited.prototypes[0]!)).toEqual(expected);
    expect(edited.pendingSavePrototypeIds).toContain(prototype.id);
    expect(prototypeDocumentForContext(workspaceReducer(edited, { type: "undo" }).prototypes[0]!)).toEqual(document);
  });

  it("opens a local reference without requiring or calling a model", async () => {
    let calls = 0;
    const adapter = createLlmProductAdapter({ now: () => NOW, fetch: async () => { calls++; throw new Error("No model should be called for a reference"); } });
    const snapshot = await adapter.createWorkspace({ intent: "Mobile booking example", preset: "mobile", referenceScenario: "booking", placeholderId: "example", anchor: { x: 0, y: 0 } });
    expect(calls).toBe(0);
    const document = prototypeDocumentForContext(snapshot.prototypes[0]!);
    expect(document.kind === "ui" && document.experience?.layout).toBe("responsive");
    expect(snapshot.conversations[1]?.text).toContain("reference example");
    const pending = workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "example", anchor: { x: 0, y: 0 }, kind: "mobile" });
    const loaded = workspaceReducer(pending, { type: "workspaceLoaded", placeholderId: "example", snapshot });
    expect(loaded.syncStatus).toBe("local");
  });

  it("creates a durable reference without requiring model progress and preserves its experience", async () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "http-example", now: NOW });
    const adapter = createHttpProductAdapter({ projectId: "project-1", fetch: async (url, options) => {
      expect(url).toBe("/api/projects/project-1/generations");
      expect(new Headers(options?.headers).get("accept")).toBe("application/x-ndjson");
      expect(JSON.parse(String(options?.body))).toMatchObject({ kind: "web", referenceScenario: "booking" });
      return new Response(JSON.stringify({
        boardId: "board-1", boardRevision: 2, contextRevisionId: "context-1",
        drafts: [{
          generationId: "generation-1",
          revision: { revisionId: "revision-1", revisionNumber: 1, status: "draft", document },
          placement: { elementId: "element-1", transform: { x: 0, y: 0 } },
        }],
      }), { status: 201, headers: { "content-type": "application/json" } });
    } });
    const snapshot = await adapter.createWorkspace({ intent: "Booking reference", preset: "web", referenceScenario: "booking", placeholderId: "request-1", anchor: { x: 0, y: 0 } });
    expect(prototypeDocumentForContext(snapshot.prototypes[0]!)).toEqual(document);
    expect(snapshot.prototypes[0]?.generationSteps).toBeUndefined();
  });

  it("declares the supported UI semantics on both durable save and Keep", async () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "http-example", now: NOW });
    const revision = { revisionId: "revision-1", revisionNumber: 1, status: "draft", document };
    const prototype = prototypeFromRevisionResponse(revision);
    const requests: Array<Record<string, unknown>> = [];
    const adapter = createHttpProductAdapter({ projectId: "project-1", fetch: async (url, options) => {
      requests.push(JSON.parse(String(options?.body)) as Record<string, unknown>);
      return { ok: true, status: 200, json: async () => ({ draft: { ...revision, status: url.endsWith("/keep") ? "kept" : "draft" }, boardId: "board-1", boardRevision: 2, contextRevisionId: "context-1" }) };
    } });
    await adapter.saveDraft(prototype);
    await adapter.keep(prototype);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request["uiExperienceVersion"]).toBe(1);
      expect(request["document"]).toEqual(document);
    }
  });

  it("keeps duplicated roots owned and replaces a submit action when connecting a page", () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "editing", now: NOW });
    const prototype = prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "draft", document });
    if (prototype.kind !== "web") throw new Error("Expected Web");
    const page = prototype.pages.find((item) => item.id.endsWith(":contact"))!;
    const rootId = page.rootNodeIds![0]!;
    const base = createInitialWorkspaceState({ projectId: "project-1", projectName: "Booking", intent: "Book", prototypes: [prototype], conversations: [] });
    const selectedRoot = workspaceReducer(base, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: rootId, additive: false });
    const duplicated = workspaceReducer(selectedRoot, { type: "duplicateSelection", idSuffix: "copy" });
    const copyDocument = prototypeDocumentForContext(duplicated.prototypes[0]!);
    if (copyDocument.kind !== "ui") throw new Error("Expected UI");
    expect(copyDocument.pages[page.id]!.rootNodeIds).toHaveLength(2);
    expect(copyDocument.experience).toEqual(document.experience);
    const submit = page.nodes.find((node) => node.action?.type === "submit")!;
    const selectedSubmit = workspaceReducer(base, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: submit.id, additive: false });
    const selectedBoth = workspaceReducer(selectedSubmit, { type: "selectNode", prototypeId: prototype.id, pageId: page.id, nodeId: rootId, additive: true });
    expect(workspaceReducer(selectedBoth, { type: "connectSelection", edgeId: "same-page" })).toBe(selectedBoth);
    const destination = prototype.pages.find((item) => item.id.endsWith(":success"))!;
    const crossPage = workspaceReducer(selectedSubmit, { type: "selectNode", prototypeId: prototype.id, pageId: destination.id, nodeId: destination.rootNodeIds![0]!, additive: true });
    const connected = workspaceReducer(crossPage, { type: "connectSelection", edgeId: "connection" });
    const linked = prototypeDocumentForContext(connected.prototypes[0]!);
    if (linked.kind !== "ui") throw new Error("Expected UI");
    expect(linked.pages[page.id]!.nodes[submit.id]).toMatchObject({ navigateToPageId: destination.id });
    expect(linked.pages[page.id]!.nodes[submit.id]).not.toHaveProperty("action");
  });

  it("keeps reference examples off the home page and reports the limits of automated design review", () => {
    const initial = createInitialWorkspaceState();
    const home = renderToStaticMarkup(<IntentEntry state={initial} dispatch={() => undefined} onCreate={() => undefined} onOpenSession={() => undefined} />);
    expect(home).not.toContain("Explore an app prototype");
    for (const scenario of ["Service booking", "Work items"]) for (const platform of ["Web", "Mobile"]) expect(home).not.toContain(`Open ${scenario} ${platform} example`);
    const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "review", now: NOW });
    const prototype = prototypeFromRevisionResponse({ revisionId: "revision-1", revisionNumber: 1, status: "draft", document });
    if (prototype.kind !== "web") throw new Error("Expected Web");
    const review = renderToStaticMarkup(<PrototypeDesignReview prototype={prototype} readOnly={false} onClose={() => undefined} onPreview={() => undefined} onSelect={() => undefined} onUpdateNode={() => undefined} onUpdateExperience={() => undefined} onDeviceFrame={() => undefined} />);
    expect(review).toContain("No errors in the checked rules");
    expect(review).toContain("do not certify WCAG AA compliance");
    expect(review).toContain("Browser simulation");
    expect(review).toContain(document.experience!.brief.primaryTask);
    expect(review).not.toContain("iPhone frames");
    expect(review).toContain('maxLength="2000"');
  });

  it("losslessly persists and restores authored Blank surface nodes and custom dimensions", () => {
    const blank = createBlankPrototype("blank-surface", "Workshop notes", { x: 40, y: 80 }, { width: 920, height: 640 });
    blank.nodes = [
      {
        id: "card-shape",
        kind: "shape",
        label: "Background card",
        x: 24,
        y: 24,
        width: 420,
        height: 260,
        fill: "#eaf1ec",
        color: "#161c18",
        borderRadius: 16,
      },
      {
        id: "heading-text",
        kind: "text",
        label: "Heading",
        text: "Sprint Goals",
        parentId: "card-shape",
        x: 48,
        y: 48,
        width: 320,
        height: 40,
        fill: "transparent",
        color: "#161c18",
        fontSize: 24,
      },
      {
        id: "cta-button",
        kind: "component",
        controlType: "button",
        label: "Action",
        text: "Reset notes",
        targetPageId: "nonexistent-page",
        x: 48,
        y: 120,
        width: 160,
        height: 44,
        fill: "#1f3a2e",
        color: "#ffffff",
      },
    ];

    const serialized = artifactDocument(blank, NOW);
    expect(() => validatePrototypeArtifactDocument(serialized)).not.toThrow();
    expect(serialized.kind).toBe("blank");
    if (serialized.kind !== "blank") throw new Error("Expected blank document");
    expect(serialized.width).toBe(920);
    expect(serialized.height).toBe(640);
    expect(serialized.nodeOrder).toEqual(["card-shape", "heading-text", "cta-button"]);

    const restored = prototypeFromRevision({ revisionId: "blank-r1", revisionNumber: 1, status: "draft", document: serialized }, { elementId: "blank-el", transform: { x: 40, y: 80 } });
    expect(restored.kind).toBe("blank");
    if (restored.kind !== "blank") throw new Error("Expected restored blank prototype");
    expect(restored.width).toBe(920);
    expect(restored.height).toBe(640);
    expect(restored.nodes.map((node) => node.id)).toEqual(["card-shape", "heading-text", "cta-button"]);
    expect(restored.nodes.find((node) => node.id === "heading-text")?.text).toBe("Sprint Goals");
    expect(restored.nodes.find((node) => node.id === "cta-button")?.targetPageId).toBeUndefined();
  });

  it("preserves editable Blank shapes and their text across save/reload and offsets newly inserted nodes", () => {
    const blank = createBlankPrototype("blank-shapes", "Shape board", { x: 0, y: 0 });
    let state = createInitialWorkspaceState({ projectId: "project-1", projectName: "Shapes", intent: "Sketch", prototypes: [blank], conversations: [] });
    const firstText = nodeTemplate("text", 0);
    state = workspaceReducer(state, { type: "addNode", node: firstText });
    const secondShape = nodeTemplate("shape", 1);
    state = workspaceReducer(state, { type: "addNode", node: secondShape });
    const thirdImage = nodeTemplate("image", 2);
    state = workspaceReducer(state, { type: "addNode", node: thirdImage });

    // Consecutive inserted nodes are staggered rather than stacked on identical (72, 92)
    expect({ x: firstText.x, y: firstText.y }).toEqual({ x: 72, y: 92 });
    expect(secondShape.x).toBeGreaterThan(firstText.x);
    expect(secondShape.y).toBeGreaterThan(firstText.y);
    expect(thirdImage.x).toBeGreaterThan(secondShape.x);
    expect(thirdImage.y).toBeGreaterThan(secondShape.y);

    // Edit the Blank shape's label text and colors
    state = workspaceReducer(state, {
      type: "updateNode",
      prototypeId: blank.id,
      nodeId: secondShape.id,
      fields: { text: "Payment Gateway Box", fill: "#dbeafe", color: "#1e3a8a" },
    });

    const editedBlank = state.prototypes[0]!;
    const serialized = artifactDocument(editedBlank, NOW);
    expect(() => validatePrototypeArtifactDocument(serialized)).not.toThrow();

    const reloaded = prototypeFromRevision({ revisionId: "blank-shapes-r2", revisionNumber: 2, status: "draft", document: serialized }, { elementId: blank.id, transform: { x: 0, y: 0 } });
    if (reloaded.kind !== "blank") throw new Error("Expected blank prototype");
    const restoredShape = reloaded.nodes.find((node) => node.id === secondShape.id);
    expect(restoredShape).toMatchObject({
      id: secondShape.id,
      kind: "shape",
      text: "Payment Gateway Box",
      fill: "#dbeafe",
      color: "#1e3a8a",
      x: secondShape.x,
      y: secondShape.y,
      width: secondShape.width,
      height: secondShape.height,
      borderRadius: 14,
    });

    // Rendered on InfiniteCanvas with the restored shape selected -> remains contenteditable!
    const reloadedState = workspaceReducer(
      createInitialWorkspaceState({ projectId: "project-1", projectName: "Shapes", intent: "Sketch", prototypes: [reloaded], conversations: [] }),
      { type: "selectNode", prototypeId: reloaded.id, nodeId: secondShape.id, additive: false },
    );
    const markup = renderToStaticMarkup(
      <InfiniteCanvas
        state={reloadedState}
        dispatch={() => undefined}
        onToggleFrame={() => undefined}
        onBookmarkFrame={() => undefined}
        onMoveFrame={() => undefined}
      />,
    );
    expect(markup).toContain("Payment Gateway Box");
    expect(markup).toContain("ui-node nodrag shape selected");
    expect(markup).toContain('contentEditable="true"');
  });

  it("sorts UI containers topologically by ancestor depth so outer containers never occlude nested child cards", () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "mobile", prototypeId: "z-order", now: NOW });
    const firstPageId = document.pageOrder[0]!;
    const rawPage = document.pages[firstPageId]!;
    const reorderedNodes: typeof rawPage.nodes = {};
    // Insert child containers and leaf nodes BEFORE root container in page.nodes
    const entries = Object.entries(rawPage.nodes).reverse();
    for (const [id, node] of entries) {
      reorderedNodes[id] = node;
    }
    rawPage.nodes = reorderedNodes;

    const prototype = prototypeFromRevisionResponse({ revisionId: "r-zorder", revisionNumber: 1, status: "draft", document });
    if (prototype.kind !== "mobile") throw new Error("Expected mobile prototype");
    const page = prototype.pages[0]!;
    const indexById = new Map(page.nodes.map((node, index) => [node.id, index]));

    for (const node of page.nodes) {
      if (node.kind === "container" && node.parentId !== undefined) {
        const parentIndex = indexById.get(node.parentId);
        const childIndex = indexById.get(node.id);
        expect(parentIndex).toBeDefined();
        expect(childIndex).toBeDefined();
        expect(parentIndex!).toBeLessThan(childIndex!);
      }
      if (node.kind !== "container") {
        for (const container of page.nodes.filter((item) => item.kind === "container")) {
          expect(indexById.get(container.id)!).toBeLessThan(indexById.get(node.id)!);
        }
      }
    }
  });

  it("sanitizes empty and whitespace-only strings during serialization so cleared fields still validate", () => {
    const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "sanitize", now: NOW });
    const prototype = prototypeFromRevisionResponse({ revisionId: "r-sanitize", revisionNumber: 1, status: "draft", document });
    if (prototype.kind !== "web") throw new Error("Expected web prototype");
    const contactPage = prototype.pages.find((page) => page.id.endsWith(":contact"))!;
    const textNode = contactPage.nodes.find((node) => node.kind === "text")!;
    const inputNode = contactPage.nodes.find((node) => node.controlType === "input")!;
    textNode.text = "   ";
    textNode.label = "";
    inputNode.text = "";
    inputNode.inputLabel = "   ";
    inputNode.helpText = "   ";
    prototype.experience!.brief.audience = "   ";
    prototype.experience!.brief.primaryTask = "";
    prototype.experience!.brief.artDirection = "  ";

    const serialized = prototypeDocumentForContext(prototype);
    expect(() => validatePrototypeArtifactDocument(serialized)).not.toThrow();
    if (serialized.kind !== "ui") throw new Error("Expected UI document");
    const serializedPage = serialized.pages[contactPage.id]!;
    expect(serializedPage.nodes[textNode.id]).toMatchObject({ type: "text", text: "Text" });
    expect(serializedPage.nodes[inputNode.id]).not.toHaveProperty("label");
    expect(serializedPage.nodes[inputNode.id]).not.toHaveProperty("helpText");
    expect(serialized.experience?.brief.audience.length).toBeGreaterThan(0);
    expect(serialized.experience?.brief.primaryTask.length).toBeGreaterThan(0);
    expect(serialized.experience?.brief.artDirection.length).toBeGreaterThan(0);
  });

  it("renders presentation controls, helpText, select options, and mobile-only device frames in PrototypeDesignReview", () => {
    const mobile = createMobilePrototype("mobile-review", "Mobile review", { x: 0, y: 0 });
    const page = mobile.pages[0]!;
    const selectInput = {
      id: "plan-select",
      kind: "component" as const,
      controlType: "input" as const,
      inputType: "select" as const,
      label: "Choose plan",
      inputLabel: "Plan",
      helpText: "Select billing tier",
      options: [{ value: "starter", label: "Starter" }, { value: "pro", label: "Pro" }],
      x: 24,
      y: 220,
      width: 320,
      height: 76,
      fill: "#ffffff",
      color: "#161c18",
    };
    page.nodes.push(selectInput);

    const markup = renderToStaticMarkup(
      <PrototypeDesignReview
        prototype={mobile}
        node={selectInput}
        readOnly={false}
        onClose={() => undefined}
        onPreview={() => undefined}
        onSelect={() => undefined}
        onUpdateNode={() => undefined}
        onUpdateExperience={() => undefined}
        onDeviceFrame={() => undefined}
      />,
    );

    expect(markup).toContain("iPhone frames");
    expect(markup).toContain("Help text");
    expect(markup).toContain("Select billing tier");
    expect(markup).toContain("Select options");
    expect(markup).toContain("starter: Starter");
    expect(markup).toContain("Text color");
    expect(markup).toContain("Background");
    expect(markup).toContain("Font size");
    expect(markup).toContain("Font weight");
    expect(markup).toContain("Alignment");
  });
});
