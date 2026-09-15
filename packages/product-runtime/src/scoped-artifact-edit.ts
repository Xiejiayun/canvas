import { isDeepStrictEqual } from "node:util";
import { DEVICE_FRAMES, evaluateUiPrototype, getDeviceFrame, renderHtmlPrototypeHtml, validatePrototypeArtifactDocument, type PrototypeArtifactDocument } from "@societas/prototype-artifacts";
import type { PrototypeGenerationInput } from "./prototype-generation-provider.js";
import { minimumGeneratedTextHeight } from "./generated-text-fit.js";

type ArtifactEdit = NonNullable<PrototypeGenerationInput["artifactEdit"]>;
const text = { type: "string" } as const;
const number = { type: "number" } as const;
const ids = { type: "array", items: text } as const;
const closedObject = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", additionalProperties: false, properties, required });
const presentation = closedObject({
  background: text, color: text, borderColor: text, radius: number, fontSize: number,
  fontFamily: text, fontWeight: number, lineHeight: number, align: { enum: ["left", "center", "right"] },
});
const visibleWhen = closedObject({ key: text, operator: { enum: ["equals", "not-equals", "includes"] }, value: text }, ["key", "operator", "value"]);
const action = { anyOf: [
  closedObject({ type: { const: "back" } }, ["type"]),
  closedObject({ type: { const: "reset" }, formId: text }, ["type"]),
  closedObject({ type: { const: "set-state" }, key: text, value: text }, ["type", "key", "value"]),
  closedObject({ type: { const: "submit" }, formId: text, successPageId: text }, ["type", "formId", "successPageId"]),
] };
const experience = closedObject({
  version: { const: 1 }, platform: { enum: ["web", "mobile-web", "ios", "android"] }, layout: { enum: ["fixed", "responsive"] },
  language: text, designSystemRevisionId: text,
  tokens: { type: "object", additionalProperties: { type: ["string", "number"] } },
  brief: closedObject({ originalPrompt: text, audience: text, primaryTask: text, artDirection: text, assumptions: ids }, ["originalPrompt", "audience", "primaryTask", "artDirection", "assumptions"]),
  flows: { type: "array", items: closedObject({ name: text, entryPageId: text, completionPageId: text }, ["name", "entryPageId", "completionPageId"]) },
  initialState: { type: "object", additionalProperties: text },
}, ["version", "platform", "layout", "tokens", "brief", "flows"]);
const node = {
  type: "object", additionalProperties: false,
  properties: {
    id: text, type: text, x: number, y: number, width: number, height: number, parentId: text,
    layout: text, childIds: ids, fill: text, gap: number, padding: number, text, fontSize: number, color: text,
    label: text, navigateToPageId: text, placeholder: text, alt: text, assetId: text, presentation, visibleWhen, action,
    inputType: { enum: ["text", "email", "tel", "date", "number", "search", "select"] }, fieldName: text, formId: text,
    required: { type: "boolean" }, helpText: text, options: { type: "array", items: closedObject({ value: text, label: text }, ["value", "label"]) },
  },
  required: ["id", "type", "x", "y", "width", "height"],
} as const;
const nodeMap = { type: "object", additionalProperties: node } as const;
const sourceFiles = { type: "array", items: { type: "object", additionalProperties: false, properties: { path: text, content: text }, required: ["path", "content"] } } as const;
const deviceFrame = { type: "string", enum: DEVICE_FRAMES.map((frame) => frame.id) } as const;

export const HTML_ARTIFACT_EDIT_SCHEMA = closedObject({
  schemaVersion: { const: 1 }, kind: { const: "html" }, prototypeId: text, name: text, createdAt: text, updatedAt: text,
  preset: { enum: ["web", "mobile"] }, entrypoint: text, files: sourceFiles, sourceFiles,
  purpose: { enum: ["design", "prototype"] }, deviceFrame,
  defaultViewport: closedObject({ width: number, height: number }, ["width", "height"]),
}, ["schemaVersion", "kind", "prototypeId", "name", "preset", "entrypoint", "files", "defaultViewport", "createdAt", "updatedAt"]);

/** Canonical persisted IDs are submitted verbatim; the document validator enforces the kind-specific contract. */
export const PERSISTED_ARTIFACT_EDIT_SCHEMA = {
  type: "object", additionalProperties: false,
  properties: {
    schemaVersion: { const: 1 }, kind: { enum: ["ui", "diagram"] }, prototypeId: text, name: text, createdAt: text, updatedAt: text,
    sourceFiles,
    preset: { enum: ["mobile", "web"] }, experience, deviceFrame,
    defaultViewport: { type: "object", additionalProperties: false, properties: { width: number, height: number }, required: ["width", "height"] },
    pageOrder: ids,
    pages: { type: "object", additionalProperties: { type: "object", additionalProperties: false, properties: { id: text, name: text, width: number, height: number, rootNodeIds: ids, nodes: nodeMap, state: { enum: ["normal", "loading", "empty", "error", "success"] } }, required: ["id", "name", "width", "height", "rootNodeIds", "nodes"] } },
    diagramType: text, nodeOrder: ids, nodes: nodeMap, edgeOrder: ids,
    edges: { type: "object", additionalProperties: { type: "object", additionalProperties: false, properties: { id: text, sourceNodeId: text, targetNodeId: text, kind: text, label: text }, required: ["id", "sourceNodeId", "targetNodeId", "kind"] } },
  },
  required: ["schemaVersion", "kind", "prototypeId", "name", "createdAt", "updatedAt"],
} as const;

function unchanged(actual: unknown, expected: unknown, label: string) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`Scoped edit cannot change ${label}.`);
}

function omitted(value: object, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function preserveRetainedIds(before: Record<string, { id: string }>, after: Record<string, { id: string }>) {
  for (const [id, value] of Object.entries(before)) {
    if (after[id] !== undefined) unchanged(after[id].id, id, `object identity ${id}`);
    else if (Object.values(after).some((candidate) => isDeepStrictEqual(omitted(candidate, ["id"]), omitted(value, ["id"])))) {
      throw new Error(`Scoped edit cannot rekey existing object ${id}. Preserve its ID.`);
    }
  }
}

export function artifactEditRequest(edit: ArtifactEdit): string {
  if (edit.document.kind === "html") return "Edit the existing native HTML App in artifact.json. Return its complete canonical HTML document, including every file, the entrypoint and defaultViewport. Keep kind html, prototypeId and createdAt unchanged. Edit HTML/CSS/JavaScript source directly and preserve unaffected files byte-for-byte. Do not convert the App into a UI node graph. Only whole-App source editing is supported; there are no editable node IDs or page-scoped objects. Preserve sourceFiles sidecars unless explicitly requested. In the file workspace, edit canonical App source under app/; those files replace the document files when validated and submitted.";
  return `Edit the existing persisted Canvas document in artifact.json. Return its complete canonical document using the same prototypeId and existing object IDs; do not convert it to the creation schema or reindex its IDs.\nScope: ${edit.scope}\nPage ID: ${edit.pageId ?? "none"}\nSelected object IDs: ${JSON.stringify(edit.semanticObjectIds)}\n${edit.scope === "prototype" ? "You may add or remove pages, nodes, and edges as needed for the user's request. Preserve retained object IDs and unaffected content." : "Only change the declared page or selected objects. Preserve every object, page, connection, field and source file outside that scope exactly."}\nPreserve sourceFiles unless explicitly asked to edit them. The application will preserve omitted source files and set updatedAt. Validate and submit the complete edited artifact; the application validates the result before presenting it to the user.`;
}

export function validateScopedArtifactEdit(edit: ArtifactEdit, candidate: unknown, now: string): PrototypeArtifactDocument {
  validatePrototypeArtifactDocument(edit.document);
  if (edit.document.kind === "blank") throw new Error("Blank artifacts do not support semantic edits.");
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) throw new Error("An edited Canvas document is required.");
  const normalized = structuredClone(candidate) as Record<string, unknown>;
  if (edit.document.kind === "html" || edit.document.kind === "ui") {
    const frameId = normalized["deviceFrame"] === undefined ? edit.document.deviceFrame : normalized["deviceFrame"];
    const frame = typeof frameId === "string" ? getDeviceFrame(frameId) : undefined;
    if (frame !== undefined) {
      if (isDeepStrictEqual(normalized["defaultViewport"], { width: frame.width, height: frame.height })) normalized["deviceFrame"] = frame.id;
      else if (normalized["deviceFrame"] === edit.document.deviceFrame) delete normalized["deviceFrame"];
    }
  }
  if (normalized["purpose"] === undefined && edit.document.kind === "html" && edit.document.purpose !== undefined) normalized["purpose"] = edit.document.purpose;
  if (normalized["sourceFiles"] === undefined && edit.document.sourceFiles !== undefined) normalized["sourceFiles"] = structuredClone(edit.document.sourceFiles);
  normalized["updatedAt"] = now;
  validatePrototypeArtifactDocument(normalized);
  const next = normalized;
  const base = edit.document;
  unchanged(next.kind, base.kind, "artifact kind");
  unchanged(next.prototypeId, base.prototypeId, "artifact identity");
  unchanged(next.createdAt, base.createdAt, "artifact creation time");
  const selected = new Set(edit.semanticObjectIds);
  if (selected.size !== edit.semanticObjectIds.length) throw new Error("Scoped edit selection contains duplicate IDs.");
  if (base.kind === "html" && next.kind === "html") {
    if (edit.scope !== "prototype" || edit.pageId !== undefined || selected.size > 0) throw new Error("HTML Apps support whole-App source edits, not page or node selection scopes.");
    unchanged(next.preset, base.preset, "App preset");
    renderHtmlPrototypeHtml(next);
  }
  if (edit.scope !== "prototype") {
    unchanged(next.sourceFiles, base.sourceFiles, "source files outside the edit scope");
    unchanged(omitted(next, ["updatedAt", "pages", "nodes", "edges"]), omitted(base, ["updatedAt", "pages", "nodes", "edges"]), "artifact fields outside the edit scope");
  }
  if (base.kind === "ui" && next.kind === "ui") {
    const layoutProblems: string[] = [];
    const becameFixed = base.experience?.layout === "responsive" && next.experience?.layout !== "responsive";
    for (const [pageId, page] of Object.entries(next.pages)) for (const value of Object.values(page.nodes)) {
      const previousPage = base.pages[pageId];
      const nodeChanged = !isDeepStrictEqual(value, previousPage?.nodes[value.id]);
      const bounds = (node: { x: number; y: number; width: number; height: number } | undefined) => node === undefined ? undefined : [node.x, node.y, node.width, node.height];
      const parent = value.parentId === undefined ? undefined : page.nodes[value.parentId];
      const previousParent = value.parentId === undefined ? undefined : previousPage?.nodes[value.parentId];
      const geometryAffected = becameFixed || nodeChanged || page.width !== previousPage?.width || page.height !== previousPage?.height || !isDeepStrictEqual(bounds(parent), bounds(previousParent));
      if (!geometryAffected) continue;
      if (value.x < 0 || value.y < 0 || value.x + value.width > page.width || value.y + value.height > page.height) layoutProblems.push(`Changed node ${value.id} must stay inside its page.`);
      if (parent !== undefined && (value.x < parent.x || value.y < parent.y || value.x + value.width > parent.x + parent.width || value.y + value.height > parent.y + parent.height)) layoutProblems.push(`Changed node ${value.id} must stay inside parent ${parent.id} using page-absolute coordinates.`);
      // Responsive text takes its height from browser flow; authored boxes only constrain fixed artboards.
      if ((nodeChanged || becameFixed) && value.type === "text" && next.experience?.layout !== "responsive") {
        const minimumHeight = minimumGeneratedTextHeight(value.text, value.presentation?.fontSize ?? value.fontSize, value.width, value.presentation?.lineHeight);
        if (value.height + 1 < minimumHeight) layoutProblems.push(`Changed text node ${value.id} needs at least ${minimumHeight}px height at its current width and font size.`);
      }
    }
    if (layoutProblems.length > 0) throw new Error(`Scoped edit layout needs repair: ${layoutProblems.join(" ")}`);
    if (edit.scope !== "prototype" && (edit.pageId === undefined || base.pages[edit.pageId] === undefined)) throw new Error("Scoped UI edit requires an existing page ID.");
    if (edit.scope !== "prototype") unchanged(Object.keys(next.pages).sort(), Object.keys(base.pages).sort(), "page identities");
    for (const [pageId, page] of Object.entries(base.pages)) {
      const updated = next.pages[pageId];
      if (edit.scope !== "prototype" && pageId !== edit.pageId) { unchanged(updated, page, `page ${pageId} outside the edit scope`); continue; }
      if (updated === undefined) continue;
      unchanged(updated.id, page.id, `page identity ${pageId}`);
      preserveRetainedIds(page.nodes, updated.nodes);
      if (edit.scope === "selection") {
        if (selected.size === 0 || [...selected].some((id) => page.nodes[id] === undefined)) throw new Error("Scoped edit requires existing selected objects.");
        unchanged(omitted(updated, ["nodes"]), omitted(page, ["nodes"]), "page fields outside the selected objects");
        unchanged(Object.keys(updated.nodes).sort(), Object.keys(page.nodes).sort(), "selected page object identities");
        for (const [id, value] of Object.entries(page.nodes)) if (!selected.has(id)) unchanged(updated.nodes[id], value, `object ${id} outside the selection`);
      }
    }
    const qualityKey = (finding: { code: string; pageId?: string; nodeId?: string }) => `${finding.code}:${finding.pageId ?? ""}:${finding.nodeId ?? ""}`;
    const existing = new Set(evaluateUiPrototype(base).findings.filter((finding) => finding.severity === "error").map(qualityKey));
    const introduced = evaluateUiPrototype(next).findings.filter((finding) => finding.severity === "error" && !existing.has(qualityKey(finding)));
    if (introduced.length > 0) throw new Error(`Scoped edit introduces UI quality failures: ${introduced.slice(0, 12).map((finding) => `${finding.code} ${finding.nodeId ?? finding.pageId ?? ""}: ${finding.message}`).join("; ")}`);
  } else if (base.kind === "diagram" && next.kind === "diagram") {
    if (edit.scope === "page") throw new Error("Diagram edits do not have page scope.");
    preserveRetainedIds(base.nodes, next.nodes);
    preserveRetainedIds(base.edges, next.edges);
    if (edit.scope === "selection") {
      if (selected.size === 0 || [...selected].some((id) => base.nodes[id] === undefined)) throw new Error("Scoped edit requires existing selected objects.");
      unchanged(Object.keys(next.nodes).sort(), Object.keys(base.nodes).sort(), "diagram object identities");
      for (const [id, value] of Object.entries(base.nodes)) if (!selected.has(id)) unchanged(next.nodes[id], value, `object ${id} outside the selection`);
      for (const id of new Set([...Object.keys(base.edges), ...Object.keys(next.edges)])) {
        const before = base.edges[id], after = next.edges[id];
        if ((before !== undefined && (!selected.has(before.sourceNodeId) || !selected.has(before.targetNodeId))) || (after !== undefined && (!selected.has(after.sourceNodeId) || !selected.has(after.targetNodeId)))) unchanged(after, before, `connection ${id} outside the selection`);
      }
    }
  }
  if (isDeepStrictEqual(omitted(next, ["updatedAt"]), omitted(base, ["updatedAt"]))) throw new Error("Scoped edit produced no effective changes.");
  return next;
}
