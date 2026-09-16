import { createUiReferencePrototype } from "@societas/prototype-artifacts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { IntentEntry } from "./App";
import { PrototypeDesignReview } from "./PrototypeDesignReview";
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
    const review = renderToStaticMarkup(<PrototypeDesignReview prototype={prototype} readOnly={false} onClose={() => undefined} onPreview={() => undefined} onSelect={() => undefined} onUpdateNode={() => undefined} onUpdateExperience={() => undefined} />);
    expect(review).toContain("No errors in the checked rules");
    expect(review).toContain("do not certify WCAG AA compliance");
    expect(review).toContain("Browser simulation");
    expect(review).toContain(document.experience!.brief.primaryTask);
  });
});
