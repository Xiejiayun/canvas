import type {
  BlankPrototypeDocument,
  DiagramEdge,
  DiagramNode,
  DiagramPrototypeDocument,
  PrototypeArtifactDocument,
  PrototypeArtifactRecord,
  PrototypeArtifactRevisionRecord,
  UiNode,
  UiPage,
  UiPrototypeDocument,
} from "./contracts.js";
import { isDiagramNodeType, isDiagramType } from "./diagram-types.js";

export class PrototypeArtifactValidationError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "PrototypeArtifactValidationError";
    this.path = path;
  }
}

function fail(path: string, message: string): never {
  throw new PrototypeArtifactValidationError(path, message);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(path, "must be an object");
  }
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, keys: readonly string[], path: string): void {
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${path}.${key}`, "is not allowed");
  }
}

function string(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) fail(`${path}.${key}`, "must be a non-empty string");
  return field;
}

function optionalString(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== "string" || field.length === 0) fail(`${path}.${key}`, "must be a non-empty string");
  return field;
}

function number(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) fail(`${path}.${key}`, "must be a finite number");
  return field;
}

function nonNegative(value: Record<string, unknown>, key: string, path: string): number {
  const field = number(value, key, path);
  if (field < 0) fail(`${path}.${key}`, "must be non-negative");
  return field;
}

function positive(value: Record<string, unknown>, key: string, path: string): number {
  const field = number(value, key, path);
  if (field <= 0) fail(`${path}.${key}`, "must be positive");
  return field;
}

function integer(value: Record<string, unknown>, key: string, path: string): number {
  const field = number(value, key, path);
  if (!Number.isSafeInteger(field) || field < 1) fail(`${path}.${key}`, "must be a positive safe integer");
  return field;
}

function stringArray(value: Record<string, unknown>, key: string, path: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0)) {
    fail(`${path}.${key}`, "must be an array of non-empty strings");
  }
  if (new Set(field).size !== field.length) fail(`${path}.${key}`, "must not contain duplicates");
  return field;
}

function validateNode(input: unknown, path: string): asserts input is UiNode {
  const value = object(input, path);
  const type = string(value, "type", path);
  const common = ["id", "type", "parentId", "x", "y", "width", "height"];
  string(value, "id", path);
  optionalString(value, "parentId", path);
  number(value, "x", path);
  number(value, "y", path);
  nonNegative(value, "width", path);
  nonNegative(value, "height", path);
  if (type === "container") {
    closed(value, [...common, "layout", "childIds", "fill", "gap", "padding"], path);
    const layout = string(value, "layout", path);
    if (layout !== "free" && layout !== "horizontal" && layout !== "vertical") fail(`${path}.layout`, "is unsupported");
    stringArray(value, "childIds", path);
    optionalString(value, "fill", path);
    if (value["gap"] !== undefined) nonNegative(value, "gap", path);
    if (value["padding"] !== undefined) nonNegative(value, "padding", path);
    return;
  }
  if (type === "text") {
    closed(value, [...common, "text", "fontSize", "color"], path);
    string(value, "text", path);
    positive(value, "fontSize", path);
    optionalString(value, "color", path);
    return;
  }
  if (type === "button") {
    closed(value, [...common, "label", "navigateToPageId"], path);
    string(value, "label", path);
    optionalString(value, "navigateToPageId", path);
    return;
  }
  if (type === "input") {
    closed(value, [...common, "placeholder"], path);
    string(value, "placeholder", path);
    return;
  }
  if (type === "image") {
    closed(value, [...common, "alt", "assetId"], path);
    string(value, "alt", path);
    optionalString(value, "assetId", path);
    return;
  }
  fail(`${path}.type`, "is unsupported");
}

function validatePage(input: unknown, path: string): asserts input is UiPage {
  const value = object(input, path);
  closed(value, ["id", "name", "width", "height", "rootNodeIds", "nodes"], path);
  const pageId = string(value, "id", path);
  string(value, "name", path);
  positive(value, "width", path);
  positive(value, "height", path);
  const rootNodeIds = stringArray(value, "rootNodeIds", path);
  const nodes = object(value["nodes"], `${path}.nodes`);
  for (const [nodeId, node] of Object.entries(nodes)) {
    validateNode(node, `${path}.nodes.${nodeId}`);
    if (node.id !== nodeId) fail(`${path}.nodes.${nodeId}.id`, "must match its record key");
    if (node.parentId !== undefined && nodes[node.parentId] === undefined) fail(`${path}.nodes.${nodeId}.parentId`, "must reference a node in the page");
    if (node.type === "container") {
      for (const childId of node.childIds) {
        const child = nodes[childId] as UiNode | undefined;
        if (child === undefined || child.parentId !== nodeId) fail(`${path}.nodes.${nodeId}.childIds`, "must reference direct children");
      }
    }
    if (node.type === "button" && node.navigateToPageId === pageId) fail(`${path}.nodes.${nodeId}.navigateToPageId`, "must not self-navigate");
  }
  for (const rootId of rootNodeIds) {
    const root = nodes[rootId] as UiNode | undefined;
    if (root === undefined || root.parentId !== undefined) fail(`${path}.rootNodeIds`, "must reference root nodes");
  }
}

function validateUi(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "preset", "defaultViewport", "pageOrder", "pages", "createdAt", "updatedAt"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "ui") fail(path, "must be a UI prototype v1");
  string(input, "prototypeId", path);
  string(input, "name", path);
  const preset = string(input, "preset", path);
  if (preset !== "mobile" && preset !== "web") fail(`${path}.preset`, "is unsupported");
  const viewport = object(input["defaultViewport"], `${path}.defaultViewport`);
  closed(viewport, ["width", "height"], `${path}.defaultViewport`);
  positive(viewport, "width", `${path}.defaultViewport`);
  positive(viewport, "height", `${path}.defaultViewport`);
  const pageOrder = stringArray(input, "pageOrder", path);
  const pages = object(input["pages"], `${path}.pages`);
  if (Object.keys(pages).length === 0) fail(`${path}.pages`, "must not be empty");
  for (const [pageId, page] of Object.entries(pages)) {
    validatePage(page, `${path}.pages.${pageId}`);
    if (page.id !== pageId) fail(`${path}.pages.${pageId}.id`, "must match its record key");
  }
  if (pageOrder.length !== Object.keys(pages).length || pageOrder.some((id) => pages[id] === undefined)) fail(`${path}.pageOrder`, "must enumerate every page exactly once");
  for (const page of Object.values(pages) as UiPage[]) {
    for (const node of Object.values(page.nodes)) {
      if (node.type === "button" && node.navigateToPageId !== undefined && pages[node.navigateToPageId] === undefined) {
        fail(`${path}.pages.${page.id}.nodes.${node.id}.navigateToPageId`, "must reference a page in the prototype");
      }
    }
  }
  string(input, "createdAt", path);
  string(input, "updatedAt", path);
}

function validateDiagramNode(input: unknown, path: string): asserts input is DiagramNode {
  const value = object(input, path);
  closed(value, ["id", "type", "label", "x", "y", "width", "height"], path);
  string(value, "id", path);
  const type = string(value, "type", path);
  if (!isDiagramNodeType(type)) fail(`${path}.type`, "is unsupported");
  string(value, "label", path);
  number(value, "x", path);
  number(value, "y", path);
  positive(value, "width", path);
  positive(value, "height", path);
}

function validateDiagramEdge(input: unknown, path: string): asserts input is DiagramEdge {
  const value = object(input, path);
  closed(value, ["id", "sourceNodeId", "targetNodeId", "kind", "label"], path);
  string(value, "id", path);
  string(value, "sourceNodeId", path);
  string(value, "targetNodeId", path);
  const kind = string(value, "kind", path);
  if (!["association", "flow", "message", "dependency"].includes(kind)) fail(`${path}.kind`, "is unsupported");
  optionalString(value, "label", path);
}

function validateDiagram(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "diagramType", "nodeOrder", "nodes", "edgeOrder", "edges", "createdAt", "updatedAt"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "diagram") fail(path, "must be a Diagram prototype v1");
  string(input, "prototypeId", path);
  string(input, "name", path);
  const diagramType = string(input, "diagramType", path);
  if (!isDiagramType(diagramType)) fail(`${path}.diagramType`, "is unsupported");
  const nodeOrder = stringArray(input, "nodeOrder", path);
  const nodes = object(input["nodes"], `${path}.nodes`);
  for (const [nodeId, node] of Object.entries(nodes)) {
    validateDiagramNode(node, `${path}.nodes.${nodeId}`);
    if (node.id !== nodeId) fail(`${path}.nodes.${nodeId}.id`, "must match its record key");
  }
  if (nodeOrder.length !== Object.keys(nodes).length || nodeOrder.some((id) => nodes[id] === undefined)) fail(`${path}.nodeOrder`, "must enumerate every node exactly once");
  const edgeOrder = stringArray(input, "edgeOrder", path);
  const edges = object(input["edges"], `${path}.edges`);
  for (const [edgeId, edge] of Object.entries(edges)) {
    validateDiagramEdge(edge, `${path}.edges.${edgeId}`);
    if (edge.id !== edgeId) fail(`${path}.edges.${edgeId}.id`, "must match its record key");
    if (nodes[edge.sourceNodeId] === undefined || nodes[edge.targetNodeId] === undefined) fail(`${path}.edges.${edgeId}`, "must connect nodes in this diagram");
  }
  if (edgeOrder.length !== Object.keys(edges).length || edgeOrder.some((id) => edges[id] === undefined)) fail(`${path}.edgeOrder`, "must enumerate every edge exactly once");
  if (diagramType === "sequence" && Object.values(nodes).some((node) => (node as DiagramNode).type !== "lifeline")) fail(`${path}.nodes`, "sequence diagrams require lifeline nodes");
  if (diagramType === "sequence" && Object.values(edges).some((edge) => (edge as DiagramEdge).kind !== "message")) fail(`${path}.edges`, "sequence diagrams require message edges");
  string(input, "createdAt", path);
  string(input, "updatedAt", path);
}

function validateBlank(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "createdAt", "updatedAt"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "blank") fail(path, "must be a Blank prototype v1");
  string(input, "prototypeId", path);
  string(input, "name", path);
  string(input, "createdAt", path);
  string(input, "updatedAt", path);
}

export function validatePrototypeArtifactDocument(input: unknown): asserts input is PrototypeArtifactDocument {
  const value = object(input, "document");
  if (value["kind"] === "ui") validateUi(value, "document");
  else if (value["kind"] === "diagram") validateDiagram(value, "document");
  else if (value["kind"] === "blank") validateBlank(value, "document");
  else fail("document.kind", "is unsupported");
}

export function validatePrototypeArtifactRecord(input: unknown): asserts input is PrototypeArtifactRecord {
  const value = object(input, "artifact");
  closed(value, ["artifactId", "projectId", "kind", "currentRevisionId", "createdBy", "createdAt", "deletedAt"], "artifact");
  string(value, "artifactId", "artifact");
  string(value, "projectId", "artifact");
  const kind = string(value, "kind", "artifact");
  if (kind !== "ui" && kind !== "diagram" && kind !== "blank") fail("artifact.kind", "is unsupported");
  string(value, "currentRevisionId", "artifact");
  string(value, "createdBy", "artifact");
  string(value, "createdAt", "artifact");
  optionalString(value, "deletedAt", "artifact");
}

export function validatePrototypeArtifactRevisionRecord(input: unknown): asserts input is PrototypeArtifactRevisionRecord {
  const value = object(input, "revision");
  closed(value, ["revisionId", "artifactId", "projectId", "revisionNumber", "parentRevisionId", "restoredFromRevisionId", "variant", "status", "document", "contentHash", "createdBy", "createdAt"], "revision");
  const revisionId = string(value, "revisionId", "revision");
  string(value, "artifactId", "revision");
  string(value, "projectId", "revision");
  integer(value, "revisionNumber", "revision");
  const parentRevisionId = optionalString(value, "parentRevisionId", "revision");
  const restoredFromRevisionId = optionalString(value, "restoredFromRevisionId", "revision");
  if (value["variant"] !== undefined) {
    const variant = object(value["variant"], "revision.variant");
    closed(variant, ["branchId", "baseArtifactRevisionId", "baseContentHash", "modelRoute"], "revision.variant");
    string(variant, "branchId", "revision.variant");
    string(variant, "baseArtifactRevisionId", "revision.variant");
    string(variant, "baseContentHash", "revision.variant");
    const route = object(variant["modelRoute"], "revision.variant.modelRoute");
    closed(route, ["providerId", "modelId", "displayName"], "revision.variant.modelRoute");
    string(route, "providerId", "revision.variant.modelRoute");
    string(route, "modelId", "revision.variant.modelRoute");
    string(route, "displayName", "revision.variant.modelRoute");
  }
  const status = string(value, "status", "revision");
  if (status !== "draft" && status !== "kept") fail("revision.status", "is unsupported");
  if (restoredFromRevisionId !== undefined) {
    if (parentRevisionId === undefined) fail("revision.parentRevisionId", "is required for a restored revision");
    if (restoredFromRevisionId === revisionId || restoredFromRevisionId === parentRevisionId) {
      fail("revision.restoredFromRevisionId", "must reference an older non-parent revision");
    }
    if (status !== "kept") fail("revision.status", "restored revisions must be kept");
  }
  validatePrototypeArtifactDocument(value["document"]);
  string(value, "contentHash", "revision");
  string(value, "createdBy", "revision");
  string(value, "createdAt", "revision");
  const document = value["document"] as PrototypeArtifactDocument;
  if (document.prototypeId !== value["artifactId"]) fail("revision.document.prototypeId", "must match artifactId");
}
