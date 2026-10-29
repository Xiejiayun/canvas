import assert from "node:assert/strict";
import test from "node:test";
import { createUiReferencePrototype, evaluateUiPrototype, renderUiPrototypeHtml, validatePrototypeArtifactDocument, type DiagramPrototypeDocument, type UiPrototypeDocument } from "@societas/prototype-artifacts";
import { PERSISTED_ARTIFACT_EDIT_SCHEMA, validateScopedArtifactEdit } from "../src/scoped-artifact-edit.js";
import { AccountPrototypeSemanticEditProvider } from "../src/account-prototype-semantic-edit-provider.js";

const now = "2026-09-13T12:00:00.000Z";
test("HTML source edits preserve a saved purpose when omitted and accept an explicit switch", () => {
  const document = { schemaVersion: 1 as const, kind: "html" as const, purpose: "design" as const, prototypeId: "design", name: "Design", preset: "web" as const, defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body><h1>Design</h1></body></html>" }], createdAt: now, updatedAt: now };
  const { purpose: _purpose, ...legacy } = document;
  void _purpose;
  const candidate = { ...legacy, name: "Revised Design" };
  const edit = { document, scope: "prototype" as const, semanticObjectIds: [] };
  assert.equal((validateScopedArtifactEdit(edit, candidate, now) as typeof document).purpose, "design");
  assert.equal((validateScopedArtifactEdit(edit, { ...candidate, purpose: "prototype" }, now) as typeof document).purpose, "prototype");
  assert.ok(!Object.hasOwn(validateScopedArtifactEdit({ ...edit, document: legacy }, candidate, now), "purpose"));
});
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

function responsiveDocument(): UiPrototypeDocument {
  const document = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "responsive-edit", now });
  const field = Object.values(document.pages).flatMap((page) => Object.values(page.nodes)).find((value) => value.type === "input");
  Object.assign(field!, { inputType: "select", fieldName: "slot", options: [{ value: "morning", label: "Morning" }] });
  const heading = Object.values(document.pages[document.pageOrder[0]!]!.nodes).find((value) => value.type === "text");
  Object.assign(heading!, { presentation: { background: "#ffffff", color: "#172033", borderColor: "#172033", radius: 4, fontSize: 24, fontFamily: "Arial", fontWeight: 600, lineHeight: 1.5, align: "left" }, visibleWhen: { key: "query", operator: "includes", value: "Community" } });
  document.experience!.initialState = { ...document.experience!.initialState, query: "" };
  document.sourceFiles = [{ path: "README.md", content: "Keep the authored source.\n" }];
  return document;
}

test("canonical edit schema declares persisted responsive UI semantics without creation-key conversion", () => {
  const document = responsiveDocument();
  validatePrototypeArtifactDocument(document);
  const declared = (value: object, raw: unknown, label: string): Record<string, unknown> => {
    const schema = raw as { properties?: Record<string, unknown> } | undefined;
    assert.ok(schema?.properties, `${label} must have an explicit object schema.`);
    for (const key of Object.keys(value)) assert.ok(Object.hasOwn(schema.properties, key), `${label}.${key} is absent from the edit schema.`);
    return schema.properties;
  };
  const root = declared(document, PERSISTED_ARTIFACT_EDIT_SCHEMA, "document");
  const experience = declared(document.experience!, root["experience"], "experience");
  declared(document.experience!.brief, experience["brief"], "brief");
  for (const flow of document.experience!.flows) declared(flow, (experience["flows"] as { items: unknown }).items, "flow");
  const pageSchema = (root["pages"] as { additionalProperties: unknown }).additionalProperties;
  for (const page of Object.values(document.pages)) {
    const pageProperties = declared(page, pageSchema, "page");
    const nodeSchema = (pageProperties["nodes"] as { additionalProperties: unknown }).additionalProperties;
    for (const node of Object.values(page.nodes)) {
      const properties = declared(node, nodeSchema, "node");
      if (node.presentation) declared(node.presentation, properties["presentation"], "presentation");
      if (node.visibleWhen) declared(node.visibleWhen, properties["visibleWhen"], "visibleWhen");
      if (node.type === "input") for (const option of node.options ?? []) declared(option, (properties["options"] as { items: unknown }).items, "option");
      if (node.type === "button" && node.action) {
        const branch = (properties["action"] as { anyOf: Array<{ properties: { type: { const: string } } }> }).anyOf.find((entry) => entry.properties.type.const === node.action!.type);
        declared(node.action, branch, "action");
      }
    }
  }
});

test("responsive canonical selection edits preserve experience, inputs, other pages and sources on tall pages", () => {
  const base = responsiveDocument();
  const pageId = base.pageOrder[0]!;
  const page = base.pages[pageId]!;
  page.height = 8_000;
  page.nodes[page.rootNodeIds[0]!]!.height = 8_000;
  const selected = Object.values(page.nodes).find((node) => node.type === "text")!;
  const next = structuredClone(base);
  const changed = next.pages[pageId]!.nodes[selected.id]!;
  assert.equal(changed.type, "text");
  Object.assign(changed, { text: "A longer responsive heading wraps naturally in the browser", width: 90, height: 10 });
  const edit = { document: base, scope: "selection" as const, pageId, semanticObjectIds: [selected.id] };
  const result = validateScopedArtifactEdit(edit, next, now);
  assert.equal(result.kind, "ui");
  assert.deepEqual(result.experience, base.experience);
  assert.deepEqual(result.sourceFiles, base.sourceFiles);
  assert.deepEqual(result.pages[base.pageOrder[1]!], base.pages[base.pageOrder[1]!]);
  const html = renderUiPrototypeHtml(result, { mode: "print" });
  assert.match(html, /A longer responsive heading wraps naturally/u);
  assert.match(html, /deliverable-responsive/u);
  next.experience!.tokens["ink"] = "#ffffff";
  assert.throws(() => validateScopedArtifactEdit(edit, next, now), /artifact fields outside/u);
});

test("fixed canonical edits measure the effective presentation font size", () => {
  const next = structuredClone(ui);
  const title = next.pages.home!.nodes.title!;
  assert.equal(title.type, "text");
  Object.assign(title, { text: "Compact", width: 350, height: 30, presentation: { fontSize: 64 } });
  const edit = { document: ui, scope: "selection" as const, pageId: "home", semanticObjectIds: ["title"] };
  assert.throws(() => validateScopedArtifactEdit(edit, next, now), /needs at least/u);
  title.height = 90;
  assert.equal(validateScopedArtifactEdit(edit, next, now).kind, "ui");
});

test("switching responsive content to a fixed artboard rechecks untouched text boxes", () => {
  const base = structuredClone(ui);
  base.experience = { version: 1, platform: "web", layout: "responsive", tokens: {}, brief: { originalPrompt: "Read the page", audience: "Readers", primaryTask: "Read the page", artDirection: "Clear typography", assumptions: [] }, flows: [{ name: "Read home", entryPageId: "home", completionPageId: "home" }] };
  Object.assign(base.pages.home!.nodes.title!, { text: "First line\nSecond line", fontSize: 20, height: 10 });
  validatePrototypeArtifactDocument(base);
  assert.equal(evaluateUiPrototype(base).findings.filter((finding) => finding.severity === "error").length, 0);
  const next = structuredClone(base);
  next.experience!.layout = "fixed";
  const edit = { document: base, scope: "prototype" as const, semanticObjectIds: [] };
  assert.throws(() => validateScopedArtifactEdit(edit, next, now), /text node title needs at least/u);
  next.pages.home!.nodes.title!.height = 56;
  const result = validateScopedArtifactEdit(edit, next, now);
  assert.equal(result.kind, "ui");
  assert.equal(result.experience?.layout, "fixed");
  assert.deepEqual(result.pages.details, base.pages.details);
  assert.deepEqual(result.sourceFiles, base.sourceFiles);
});

for (const lineHeight of [undefined, 3]) test(`fixed canonical edits respect ${lineHeight ?? "default"} shared renderer line height`, () => {
  const next = structuredClone(ui);
  const title = next.pages.home!.nodes.title!;
  Object.assign(title, { text: "First line\nSecond line", fontSize: 20, height: lineHeight === undefined ? 53 : 60, ...(lineHeight === undefined ? {} : { presentation: { lineHeight } }) });
  const edit = { document: ui, scope: "selection" as const, pageId: "home", semanticObjectIds: ["title"] };
  assert.throws(() => validateScopedArtifactEdit(edit, next, now), /needs at least/u);
  title.height = lineHeight === undefined ? 56 : 120;
  assert.equal(validateScopedArtifactEdit(edit, next, now).kind, "ui");
});

test("canonical edits reject newly introduced UI quality errors and grandfather existing findings", () => {
  const base = createUiReferencePrototype({ scenario: "booking", preset: "web", prototypeId: "quality-edit", now });
  assert.equal(evaluateUiPrototype(base).findings.filter((finding) => finding.severity === "error").length, 0);
  const pageId = base.pageOrder[0]!;
  const selected = Object.values(base.pages[pageId]!.nodes).find((node) => node.id.endsWith(":wordmark"))!;
  assert.equal(selected.type, "text");
  const next = structuredClone(base);
  next.pages[pageId]!.nodes[selected.id]!.presentation = { ...selected.presentation, color: "#ffffff" };
  assert.ok(evaluateUiPrototype(next).findings.some((finding) => finding.code === "contrast-text" && finding.severity === "error" && finding.nodeId === selected.id));
  assert.throws(() => validateScopedArtifactEdit({ document: base, scope: "selection", pageId, semanticObjectIds: [selected.id] }, next, now), /introduces UI quality failures: contrast-text/u);

  const legacy = structuredClone(next);
  const renamed = next.pages[pageId]!.nodes[selected.id]!;
  assert.equal(renamed.type, "text");
  renamed.text = "Neighbourhood sessions";
  const result = validateScopedArtifactEdit({ document: legacy, scope: "selection", pageId, semanticObjectIds: [selected.id] }, next, now);
  assert.equal(result.kind, "ui");
  assert.deepEqual(result.pages[base.pageOrder[1]!], legacy.pages[base.pageOrder[1]!]);
});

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
