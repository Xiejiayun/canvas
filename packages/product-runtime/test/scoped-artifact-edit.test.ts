import assert from "node:assert/strict";
import test from "node:test";
import type { DiagramPrototypeDocument, UiPrototypeDocument } from "@societas/prototype-artifacts";
import { validateScopedArtifactEdit } from "../src/scoped-artifact-edit.js";
import { AccountPrototypeSemanticEditProvider } from "../src/account-prototype-semantic-edit-provider.js";

const now = "2026-09-13T12:00:00.000Z";
const diagram: DiagramPrototypeDocument = {
  schemaVersion: 1, kind: "diagram", prototypeId: "diagram", name: "Existing architecture", diagramType: "architecture", createdAt: now, updatedAt: now,
  nodeOrder: ["api", "db"], nodes: { api: { id: "api", type: "service", label: "API", x: 0, y: 0, width: 180, height: 90 }, db: { id: "db", type: "database", label: "Database", x: 300, y: 0, width: 180, height: 90 } },
  edgeOrder: ["query"], edges: { query: { id: "query", sourceNodeId: "api", targetNodeId: "db", kind: "flow", label: "SQL" } },
  sourceFiles: [{ path: "notes/readme.md", content: "Retain this source exactly.\n" }],
};
const ui: UiPrototypeDocument = {
  schemaVersion: 1, kind: "ui", prototypeId: "ui", name: "Existing UI", preset: "web", createdAt: now, updatedAt: now, defaultViewport: { width: 400, height: 300 }, pageOrder: ["home", "details"],
  pages: {
    home: { id: "home", name: "Home", width: 400, height: 300, rootNodeIds: ["title"], nodes: { title: { id: "title", type: "text", text: "Home title", fontSize: 16, x: 20, y: 20, width: 200, height: 50 } } },
    details: { id: "details", name: "Details", width: 400, height: 300, rootNodeIds: ["description"], nodes: { description: { id: "description", type: "text", text: "Details", fontSize: 16, x: 20, y: 20, width: 200, height: 50 } } },
  }, sourceFiles: [{ path: "style.css", content: "body { color: black; }" }],
};

test("selection edit changes the requested label and retains IDs, connections and source files", () => {
  const next = structuredClone(diagram);
  next.nodes.api!.label = "Renamed API";
  delete next.sourceFiles;
  const result = validateScopedArtifactEdit({ document: diagram, scope: "selection", semanticObjectIds: ["api"] }, next, now);
  assert.equal(result.kind, "diagram");
  assert.equal(result.nodes.api!.label, "Renamed API");
  assert.deepEqual(result.nodes.db, diagram.nodes.db);
  assert.deepEqual(result.edges, diagram.edges);
  assert.deepEqual(result.sourceFiles, diagram.sourceFiles);
  assert.equal(diagram.nodes.api!.label, "API");
});

test("prototype edit can add and remove graph objects without reindexing retained IDs", () => {
  const next = structuredClone(diagram);
  next.nodes.cache = { ...next.nodes.db!, id: "cache", type: "cache", label: "Cache", x: 600 };
  next.nodeOrder.push("cache");
  next.edges.cached = { id: "cached", sourceNodeId: "api", targetNodeId: "cache", kind: "dependency" };
  next.edgeOrder.push("cached");
  const result = validateScopedArtifactEdit({ document: diagram, scope: "prototype", semanticObjectIds: [] }, next, now);
  assert.equal(result.kind, "diagram");
  assert.deepEqual(result.nodes.api, diagram.nodes.api);
  assert.deepEqual(result.nodeOrder, ["api", "db", "cache"]);
  delete next.nodes.db;
  delete next.edges.query;
  next.nodeOrder = ["api", "cache"];
  next.edgeOrder = ["cached"];
  assert.equal(validateScopedArtifactEdit({ document: diagram, scope: "prototype", semanticObjectIds: [] }, next, now).kind, "diagram");
});

test("page edit preserves every other page and source file", () => {
  const next = structuredClone(ui);
  next.pages.home!.name = "Overview";
  const allowed = validateScopedArtifactEdit({ document: ui, scope: "page", pageId: "home", semanticObjectIds: [] }, next, now);
  assert.equal(allowed.kind, "ui");
  assert.deepEqual(allowed.pages.details, ui.pages.details);
  next.pages.details!.name = "Outside";
  assert.throws(() => validateScopedArtifactEdit({ document: ui, scope: "page", pageId: "home", semanticObjectIds: [] }, next, now), /outside the edit scope/u);
});

test("selection rejects unselected content, identity, source-file and no-op changes", () => {
  const edit = { document: diagram, scope: "selection" as const, semanticObjectIds: ["api"] };
  const next = structuredClone(diagram);
  next.nodes.db!.label = "Outside";
  assert.throws(() => validateScopedArtifactEdit(edit, next, now), /outside the selection/u);
  assert.throws(() => validateScopedArtifactEdit(edit, { ...diagram, prototypeId: "replacement" }, now), /artifact identity/u);
  assert.throws(() => validateScopedArtifactEdit(edit, { ...diagram, sourceFiles: [] }, now), /source files/u);
  assert.throws(() => validateScopedArtifactEdit(edit, diagram, now), /no effective changes/u);
});

test("prototype edit rejects rekeying an existing node without changing its content", () => {
  const next = structuredClone(diagram);
  next.nodes.rekeyed = { ...next.nodes.api!, id: "rekeyed" };
  delete next.nodes.api;
  next.nodeOrder[0] = "rekeyed";
  next.edges.query!.sourceNodeId = "rekeyed";
  assert.throws(() => validateScopedArtifactEdit({ document: diagram, scope: "prototype", semanticObjectIds: [] }, next, now), /rekey existing object/u);
});

test("account edit adapter reuses generation tools and passes pinned document plus callbacks", async () => {
  const signal = new AbortController().signal;
  const onProgress = () => undefined;
  const onInteraction = async () => ({ kind: "answer" as const, answer: "Reviewed", wasFreeform: true });
  const adapter = new AccountPrototypeSemanticEditProvider({ id: "account", async generate(input) {
    assert.equal(input.artifactEdit?.document, diagram);
    assert.equal(input.artifactEdit?.scope, "selection");
    assert.deepEqual(input.artifactEdit?.semanticObjectIds, ["api"]);
    assert.equal(input.signal, signal);
    assert.equal(input.onProgress, onProgress);
    assert.equal(input.onInteraction, onInteraction);
    assert.equal(input.modelId, "gpt-5.4-mini");
    const next = structuredClone(diagram);
    next.nodes.api!.label = "Requested rename";
    return { document: next, providerId: "github-copilot" };
  } });
  const result = await adapter.edit({ document: diagram, scope: "selection", semanticObjectIds: ["api"], intent: "Rename the API", now, modelId: "gpt-5.4-mini", signal, onProgress, onInteraction });
  assert.equal(result.providerId, "github-copilot");
  assert.deepEqual(result.previewRefs, ["api"]);
});

test("edited text must fit, without forcing unrelated legacy content to change", () => {
  const base = structuredClone(ui);
  base.pages.details!.nodes.description!.height = 1;
  const next = structuredClone(base);
  const title = next.pages.home!.nodes.title!;
  assert.equal(title.type, "text");
  title.text = "A much longer heading which wraps onto several lines";
  title.width = 80;
  title.height = 10;
  assert.throws(() => validateScopedArtifactEdit({ document: base, scope: "selection", pageId: "home", semanticObjectIds: ["title"] }, next, now), /needs at least/u);
  title.width = 350;
  title.height = 80;
  const result = validateScopedArtifactEdit({ document: base, scope: "selection", pageId: "home", semanticObjectIds: ["title"] }, next, now);
  assert.equal(result.kind, "ui");
  assert.equal(result.pages.details!.nodes.description!.height, 1);
});

test("moving a selected container cannot strand an unchanged child outside it", () => {
  const base = structuredClone(ui);
  const page = base.pages.home!;
  page.width = 800;
  page.nodes.card = { id: "card", type: "container", x: 100, y: 10, width: 300, height: 150, layout: "free", childIds: ["title"] };
  page.nodes.title!.x = 120;
  page.nodes.title!.parentId = "card";
  page.rootNodeIds = ["card"];
  const next = structuredClone(base);
  next.pages.home!.nodes.card!.x = 450;
  assert.throws(() => validateScopedArtifactEdit({ document: base, scope: "selection", pageId: "home", semanticObjectIds: ["card"] }, next, now), /title must stay inside parent card/u);
});

test("shrinking a page cannot clip unchanged existing nodes", () => {
  const next = structuredClone(ui);
  next.pages.home!.width = 100;
  assert.throws(() => validateScopedArtifactEdit({ document: ui, scope: "page", pageId: "home", semanticObjectIds: [] }, next, now), /title must stay inside its page/u);
});
