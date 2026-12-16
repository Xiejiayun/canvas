import type {
  DiagramEdge,
  DiagramNode,
  GeneratedSourceFile,
  HtmlPrototypeDocument,
  PrototypeArtifactDocument,
  UiNode,
  UiPage,
  UiExperience,
} from "./contracts.js";
import { isDiagramNodeType, isDiagramType } from "./diagram-types.js";
import { getDeviceFrame, type DeviceFrame } from "./device-frames.js";

export class PrototypeArtifactValidationError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "PrototypeArtifactValidationError";
    this.path = path;
  }
}

export const MAX_HTML_APP_FILES = 64;
export const MAX_HTML_APP_BYTES = 2 * 1024 * 1024;

export function parseHtmlAppPurpose(value: unknown): "design" | "prototype" | undefined {
  if (value === undefined || value === "design" || value === "prototype") return value;
  throw new TypeError("HTML App purpose must be design or prototype; omit it for automatic selection.");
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

function stringArray(value: Record<string, unknown>, key: string, path: string): string[] {
  const field = value[key];
  if (!Array.isArray(field) || field.some((item) => typeof item !== "string" || item.length === 0)) {
    fail(`${path}.${key}`, "must be an array of non-empty strings");
  }
  if (new Set(field).size !== field.length) fail(`${path}.${key}`, "must not contain duplicates");
  return field;
}

function boundedString(field: unknown, path: string, maximum = 1024, allowEmpty = false): string {
  if (typeof field !== "string" || (!allowEmpty && field.length === 0) || field.length > maximum
    || Array.from(field).some(character => character.charCodeAt(0) < 0x20 && character !== "\t" && character !== "\n" && character !== "\r")) {
    fail(path, `must be ${allowEmpty ? "a" : "a non-empty"} string of at most ${maximum} characters without control characters`);
  }
  return field;
}

function stateKey(field: unknown, path: string): string {
  const key = boundedString(field, path, 256);
  if (["__proto__", "constructor", "prototype"].includes(key)) fail(path, "is a reserved key");
  return key;
}

function boundedMap(input: unknown, path: string, tokens: boolean): void {
  const values = object(input, path);
  if (Object.keys(values).length > 256) fail(path, "must contain at most 256 entries");
  for (const [key, value] of Object.entries(values)) {
    stateKey(key, `${path}.${key}`);
    if (tokens && typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) > 1_000_000) fail(`${path}.${key}`, "must be a finite number between -1000000 and 1000000");
    } else boundedString(value, `${path}.${key}`, tokens ? 1024 : 4096, true);
  }
}

function validateExperience(input: unknown, path: string): asserts input is UiExperience {
  const value = object(input, path);
  closed(value, ["version", "platform", "layout", "language", "designSystemRevisionId", "tokens", "brief", "flows", "initialState"], path);
  if (value["version"] !== 1) fail(`${path}.version`, "must be 1");
  if (!["web", "mobile-web", "ios", "android"].includes(string(value, "platform", path))) fail(`${path}.platform`, "is unsupported");
  if (!["fixed", "responsive"].includes(string(value, "layout", path))) fail(`${path}.layout`, "is unsupported");
  if (value["language"] !== undefined) {
    const language = boundedString(value["language"], `${path}.language`, 64);
    if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/iu.test(language)) fail(`${path}.language`, "must be a language tag");
  }
  if (value["designSystemRevisionId"] !== undefined) boundedString(value["designSystemRevisionId"], `${path}.designSystemRevisionId`, 256);
  boundedMap(value["tokens"], `${path}.tokens`, true);
  if (value["initialState"] !== undefined) boundedMap(value["initialState"], `${path}.initialState`, false);
  const brief = object(value["brief"], `${path}.brief`);
  closed(brief, ["originalPrompt", "audience", "primaryTask", "artDirection", "assumptions"], `${path}.brief`);
  boundedString(brief["originalPrompt"], `${path}.brief.originalPrompt`, 20000);
  for (const key of ["audience", "primaryTask", "artDirection"]) boundedString(brief[key], `${path}.brief.${key}`, 2000);
  const assumptions = brief["assumptions"];
  if (!Array.isArray(assumptions) || assumptions.length > 32) fail(`${path}.brief.assumptions`, "must be an array with at most 32 entries");
  assumptions.forEach((assumption, index) => boundedString(assumption, `${path}.brief.assumptions.${index}`, 2000));
  const flows = value["flows"];
  if (!Array.isArray(flows) || flows.length === 0 || flows.length > 32) fail(`${path}.flows`, "must contain between 1 and 32 flows");
  flows.forEach((inputFlow, index) => {
    const flowPath = `${path}.flows.${index}`;
    const flow = object(inputFlow, flowPath);
    closed(flow, ["name", "entryPageId", "completionPageId"], flowPath);
    boundedString(flow["name"], `${flowPath}.name`, 256);
    boundedString(flow["entryPageId"], `${flowPath}.entryPageId`, 512);
    boundedString(flow["completionPageId"], `${flowPath}.completionPageId`, 512);
  });
}

function colorValue(input: string, path: string): void {
  const hex = /^#(?:[a-f\d]{3}|[a-f\d]{4}|[a-f\d]{6}|[a-f\d]{8})$/iu;
  const named = /^(?:transparent|black|white|red|green|blue|gray|grey|yellow|orange|purple|navy|teal|pink|brown|cyan|magenta|lime|olive|silver|maroon|aqua|fuchsia)$/iu;
  const functional = /^(?:rgba?|hsla?)\([\d.%,+\-\s/]+\)$/iu;
  if (!hex.test(input) && !named.test(input) && !functional.test(input)) fail(path, "must be a safe CSS color");
}

function presentationString(input: unknown, path: string, experience: UiExperience | undefined, font = false): void {
  let value = boundedString(input, path, 256);
  if (value.startsWith("token:")) {
    const key = value.slice(6);
    if (experience === undefined || !Object.hasOwn(experience.tokens, key)) fail(path, `references missing token ${key}`);
    value = boundedString(experience.tokens[key], path, 256);
    if (value.startsWith("token:")) fail(path, "token aliases are not supported; tokens must be resolved");
  }
  if (font) {
    if (!/^[a-z\d ,"'_-]+$/iu.test(value) || value.trim().length === 0) fail(path, "must be a safe font family list");
  } else colorValue(value, path);
}

function validatePresentation(input: unknown, path: string, experience: UiExperience | undefined): void {
  const value = object(input, path);
  closed(value, ["background", "color", "borderColor", "radius", "fontSize", "fontFamily", "fontWeight", "lineHeight", "align"], path);
  for (const key of ["background", "color", "borderColor"]) {
    if (value[key] !== undefined) presentationString(value[key], `${path}.${key}`, experience);
  }
  if (value["fontFamily"] !== undefined) presentationString(value["fontFamily"], `${path}.fontFamily`, experience, true);
  for (const [key, min, max] of [["radius", 0, 1000], ["fontSize", 1, 256], ["fontWeight", 1, 1000], ["lineHeight", 0.5, 4]] as const) {
    if (value[key] !== undefined) {
      const numeric = number(value, key, path);
      if (numeric < min || numeric > max) fail(`${path}.${key}`, `must be between ${min} and ${max}`);
    }
  }
  if (value["align"] !== undefined && !["left", "center", "right"].includes(String(value["align"]))) fail(`${path}.align`, "is unsupported");
}

function validateVisibility(input: unknown, path: string): void {
  const value = object(input, path);
  closed(value, ["key", "operator", "value"], path);
  stateKey(value["key"], `${path}.key`);
  if (!["equals", "not-equals", "includes"].includes(String(value["operator"]))) fail(`${path}.operator`, "is unsupported");
  boundedString(value["value"], `${path}.value`, 4096, true);
}

function validateAction(input: unknown, path: string): void {
  const value = object(input, path);
  const type = string(value, "type", path);
  if (type === "back") closed(value, ["type"], path);
  else if (type === "reset") {
    closed(value, ["type", "formId"], path);
    if (value["formId"] !== undefined) boundedString(value["formId"], `${path}.formId`, 512);
  } else if (type === "set-state") {
    closed(value, ["type", "key", "value"], path);
    stateKey(value["key"], `${path}.key`);
    boundedString(value["value"], `${path}.value`, 4096, true);
  } else if (type === "submit") {
    closed(value, ["type", "formId", "successPageId"], path);
    boundedString(value["formId"], `${path}.formId`, 512);
    boundedString(value["successPageId"], `${path}.successPageId`, 512);
  } else fail(`${path}.type`, "is unsupported");
}

function validateNode(input: unknown, path: string, experience: UiExperience | undefined): asserts input is UiNode {
  const value = object(input, path);
  const type = string(value, "type", path);
  const common = ["id", "type", "parentId", "x", "y", "width", "height", "presentation", "visibleWhen"];
  string(value, "id", path);
  optionalString(value, "parentId", path);
  number(value, "x", path);
  number(value, "y", path);
  nonNegative(value, "width", path);
  nonNegative(value, "height", path);
  if (value["presentation"] !== undefined) validatePresentation(value["presentation"], `${path}.presentation`, experience);
  if (value["visibleWhen"] !== undefined) validateVisibility(value["visibleWhen"], `${path}.visibleWhen`);
  if (type === "container") {
    closed(value, [...common, "layout", "childIds", "fill", "gap", "padding"], path);
    const layout = string(value, "layout", path);
    if (layout !== "free" && layout !== "horizontal" && layout !== "vertical") fail(`${path}.layout`, "is unsupported");
    stringArray(value, "childIds", path);
    optionalString(value, "fill", path);
    if (value["fill"] !== undefined) presentationString(value["fill"], `${path}.fill`, experience);
    if (value["gap"] !== undefined) nonNegative(value, "gap", path);
    if (value["padding"] !== undefined) nonNegative(value, "padding", path);
    return;
  }
  if (type === "text") {
    closed(value, [...common, "text", "fontSize", "color"], path);
    string(value, "text", path);
    positive(value, "fontSize", path);
    optionalString(value, "color", path);
    if (value["color"] !== undefined) presentationString(value["color"], `${path}.color`, experience);
    return;
  }
  if (type === "button") {
    closed(value, [...common, "label", "navigateToPageId", "action"], path);
    string(value, "label", path);
    optionalString(value, "navigateToPageId", path);
    if (value["action"] !== undefined) {
      if (value["navigateToPageId"] !== undefined) fail(`${path}.action`, "is mutually exclusive with navigateToPageId");
      validateAction(value["action"], `${path}.action`);
    }
    return;
  }
  if (type === "input") {
    closed(value, [...common, "placeholder", "label", "inputType", "fieldName", "formId", "required", "helpText", "options"], path);
    string(value, "placeholder", path);
    for (const key of ["label", "helpText"]) if (value[key] !== undefined) boundedString(value[key], `${path}.${key}`, 2000);
    if (value["formId"] !== undefined) boundedString(value["formId"], `${path}.formId`, 512);
    if (value["fieldName"] !== undefined) stateKey(value["fieldName"], `${path}.fieldName`);
    if (value["required"] !== undefined && typeof value["required"] !== "boolean") fail(`${path}.required`, "must be a boolean");
    if (value["inputType"] !== undefined && !["text", "email", "tel", "date", "number", "search", "select"].includes(String(value["inputType"]))) fail(`${path}.inputType`, "is unsupported");
    if (value["inputType"] === "select" || value["options"] !== undefined) {
      if (value["inputType"] !== "select") fail(`${path}.options`, "is only supported for select inputs");
      const options = value["options"];
      if (!Array.isArray(options) || options.length === 0 || options.length > 100) fail(`${path}.options`, "must contain between 1 and 100 options");
      const seen = new Set<string>();
      options.forEach((inputOption, index) => {
        const optionPath = `${path}.options.${index}`;
        const option = object(inputOption, optionPath);
        closed(option, ["value", "label"], optionPath);
        const optionValue = boundedString(option["value"], `${optionPath}.value`, 256, true);
        boundedString(option["label"], `${optionPath}.label`, 256);
        if (seen.has(optionValue)) fail(`${optionPath}.value`, "must be unique within the select");
        seen.add(optionValue);
      });
    }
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

function validatePage(input: unknown, path: string, experience: UiExperience | undefined): asserts input is UiPage {
  const value = object(input, path);
  closed(value, ["id", "name", "width", "height", "rootNodeIds", "nodes", "state"], path);
  const pageId = string(value, "id", path);
  string(value, "name", path);
  positive(value, "width", path);
  positive(value, "height", path);
  if (value["state"] !== undefined && !["normal", "loading", "empty", "error", "success"].includes(String(value["state"]))) fail(`${path}.state`, "is unsupported");
  const rootNodeIds = stringArray(value, "rootNodeIds", path);
  const nodes = object(value["nodes"], `${path}.nodes`);
  for (const [nodeId, node] of Object.entries(nodes)) {
    validateNode(node, `${path}.nodes.${nodeId}`, experience);
    if (node.id !== nodeId) fail(`${path}.nodes.${nodeId}.id`, "must match its record key");
    if (node.parentId !== undefined && !Object.hasOwn(nodes, node.parentId)) fail(`${path}.nodes.${nodeId}.parentId`, "must reference a node in the page");
    if (node.type === "container") {
      for (const childId of node.childIds) {
        const child = nodes[childId] as UiNode | undefined;
        if (!Object.hasOwn(nodes, childId) || child === undefined || child.parentId !== nodeId) fail(`${path}.nodes.${nodeId}.childIds`, "must reference direct children");
      }
    }
    if (node.type === "button" && node.navigateToPageId === pageId) fail(`${path}.nodes.${nodeId}.navigateToPageId`, "must not self-navigate");
  }
  for (const rootId of rootNodeIds) {
    const root = nodes[rootId] as UiNode | undefined;
    if (!Object.hasOwn(nodes, rootId) || root === undefined || root.parentId !== undefined) fail(`${path}.rootNodeIds`, "must reference root nodes");
  }
  const rootSet = new Set(rootNodeIds);
  for (const [nodeId, node] of Object.entries(nodes) as [string, UiNode][]) {
    if (node.parentId === undefined) {
      if (!rootSet.has(nodeId)) fail(`${path}.rootNodeIds`, `must include root node ${nodeId}`);
    } else {
      const parent = nodes[node.parentId] as UiNode | undefined;
      if (parent?.type !== "container" || !parent.childIds.includes(nodeId)) fail(`${path}.nodes.${nodeId}.parentId`, "must reference a container that owns this child");
    }
  }
  const visited = new Set<string>();
  const pending = [...rootNodeIds];
  while (pending.length > 0) {
    const nodeId = pending.pop()!;
    if (visited.has(nodeId)) fail(`${path}.nodes.${nodeId}`, "contains a cycle or duplicate ownership");
    visited.add(nodeId);
    const node = nodes[nodeId] as UiNode;
    if (node.type === "container") pending.push(...node.childIds);
  }
  if (visited.size !== Object.keys(nodes).length) fail(`${path}.nodes`, "contains a detached parent cycle; every node must be reachable from a root");
}

function validateDeviceFrame(input: Record<string, unknown>, path: string): DeviceFrame | undefined {
  const id = optionalString(input, "deviceFrame", path);
  if (id === undefined) return undefined;
  const frame = getDeviceFrame(id);
  if (frame === undefined) fail(`${path}.deviceFrame`, "must reference a supported device frame");
  const viewport = object(input["defaultViewport"], `${path}.defaultViewport`);
  if (viewport["width"] !== frame.width || viewport["height"] !== frame.height) fail(`${path}.defaultViewport`, "must match the selected device frame's portrait viewport");
  return frame;
}

function validateUi(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "preset", "defaultViewport", "deviceFrame", "pageOrder", "pages", "createdAt", "updatedAt", "experience", "sourceFiles"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "ui") fail(path, "must be a UI prototype v1");
  string(input, "prototypeId", path);
  string(input, "name", path);
  const preset = string(input, "preset", path);
  if (preset !== "mobile" && preset !== "web") fail(`${path}.preset`, "is unsupported");
  const deviceFrame = validateDeviceFrame(input, path);
  if (input["experience"] !== undefined) validateExperience(input["experience"], `${path}.experience`);
  const experience = input["experience"] as UiExperience | undefined;
  const viewport = object(input["defaultViewport"], `${path}.defaultViewport`);
  closed(viewport, ["width", "height"], `${path}.defaultViewport`);
  positive(viewport, "width", `${path}.defaultViewport`);
  positive(viewport, "height", `${path}.defaultViewport`);
  const pageOrder = stringArray(input, "pageOrder", path);
  const pages = object(input["pages"], `${path}.pages`);
  if (Object.keys(pages).length === 0) fail(`${path}.pages`, "must not be empty");
  for (const [pageId, page] of Object.entries(pages)) {
    validatePage(page, `${path}.pages.${pageId}`, experience);
    if (page.id !== pageId) fail(`${path}.pages.${pageId}.id`, "must match its record key");
    if (deviceFrame !== undefined) {
      if (experience?.layout === "responsive") {
        if (page.width !== deviceFrame.width || page.height < deviceFrame.height || page.height > 8000) {
          fail(`${path}.pages.${pageId}`, "must match the selected device frame width and have height between the device frame height and 8000 CSS pixels");
        }
      } else if (page.width !== deviceFrame.width || page.height !== deviceFrame.height) {
        fail(`${path}.pages.${pageId}`, "must match the selected device frame's portrait viewport");
      }
    }
  }
  if (pageOrder.length !== Object.keys(pages).length || pageOrder.some((id) => !Object.hasOwn(pages, id))) fail(`${path}.pageOrder`, "must enumerate every page exactly once");
  const stateKeys = new Set(Object.keys(experience?.initialState ?? {}));
  const formIds = new Set<string>();
  for (const page of Object.values(pages) as UiPage[]) {
    for (const node of Object.values(page.nodes)) {
      if (node.type === "input") {
        stateKeys.add(node.fieldName ?? node.id);
        if (node.formId !== undefined) formIds.add(node.formId);
      }
    }
  }
  for (const page of Object.values(pages) as UiPage[]) {
    for (const node of Object.values(page.nodes)) {
      const nodePath = `${path}.pages.${page.id}.nodes.${node.id}`;
      if (node.type === "button" && node.navigateToPageId !== undefined && !Object.hasOwn(pages, node.navigateToPageId)) {
        fail(`${nodePath}.navigateToPageId`, "must reference a page in the prototype");
      }
      if (node.visibleWhen !== undefined && !stateKeys.has(node.visibleWhen.key)) fail(`${nodePath}.visibleWhen.key`, "must reference initialState or an input field");
      if (node.type === "button" && node.action !== undefined) {
        const action = node.action;
        if (action.type === "set-state" && !stateKeys.has(action.key)) fail(`${nodePath}.action.key`, "must reference initialState or an input field");
        if ((action.type === "submit" || action.type === "reset") && action.formId !== undefined && !formIds.has(action.formId)) fail(`${nodePath}.action.formId`, "must reference a form with input controls");
        if (action.type === "submit" && !Object.hasOwn(pages, action.successPageId)) fail(`${nodePath}.action.successPageId`, "must reference a page in the prototype");
      }
    }
  }
  for (const [index, flow] of (experience?.flows ?? []).entries()) {
    for (const key of ["entryPageId", "completionPageId"] as const) {
      if (!Object.hasOwn(pages, flow[key])) fail(`${path}.experience.flows.${index}.${key}`, "must reference a page in the prototype");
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
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "diagramType", "nodeOrder", "nodes", "edgeOrder", "edges", "createdAt", "updatedAt", "sourceFiles"], path);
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

const MAX_BLANK_NODES = 256;
const MAX_BLANK_DIMENSION = 10_000;

function validateBlank(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "width", "height", "nodeOrder", "nodes", "createdAt", "updatedAt", "sourceFiles"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "blank") fail(path, "must be a Blank prototype v1");
  string(input, "prototypeId", path);
  string(input, "name", path);
  for (const key of ["width", "height"] as const) {
    if (input[key] !== undefined) {
      const size = positive(input, key, path);
      if (size > MAX_BLANK_DIMENSION) fail(`${path}.${key}`, `must be at most ${MAX_BLANK_DIMENSION}`);
    }
  }
  const hasNodes = input["nodes"] !== undefined;
  const hasNodeOrder = input["nodeOrder"] !== undefined;
  if (hasNodes || hasNodeOrder) {
    const nodes = hasNodes ? object(input["nodes"], `${path}.nodes`) : {};
    const nodeEntries = Object.entries(nodes);
    if (nodeEntries.length > MAX_BLANK_NODES) fail(`${path}.nodes`, `must contain at most ${MAX_BLANK_NODES} nodes`);
    const nodeOrder = hasNodeOrder ? stringArray(input, "nodeOrder", path) : undefined;
    if (nodeOrder !== undefined && nodeOrder.length > MAX_BLANK_NODES) fail(`${path}.nodeOrder`, `must contain at most ${MAX_BLANK_NODES} nodes`);
    if (hasNodes && hasNodeOrder && (nodeOrder!.length !== nodeEntries.length || nodeOrder!.some((id) => !Object.hasOwn(nodes, id)))) {
      fail(`${path}.nodeOrder`, "must enumerate every node exactly once");
    }
    if (!hasNodes && nodeOrder !== undefined && nodeOrder.length > 0) {
      fail(`${path}.nodeOrder`, "must enumerate every node exactly once");
    }
    const stateKeys = new Set<string>();
    const formIds = new Set<string>();
    for (const [nodeId, node] of nodeEntries) {
      validateNode(node, `${path}.nodes.${nodeId}`, undefined);
      if (node.id !== nodeId) fail(`${path}.nodes.${nodeId}.id`, "must match its record key");
      if (Math.abs(node.x) > MAX_BLANK_DIMENSION || Math.abs(node.y) > MAX_BLANK_DIMENSION || node.width > MAX_BLANK_DIMENSION || node.height > MAX_BLANK_DIMENSION) {
        fail(`${path}.nodes.${nodeId}`, `bounds must stay within ${MAX_BLANK_DIMENSION} CSS pixels`);
      }
      if (node.type === "input") {
        stateKeys.add(node.fieldName ?? node.id);
        if (node.formId !== undefined) formIds.add(node.formId);
      }
    }
    for (const [nodeId, node] of nodeEntries as [string, UiNode][]) {
      const nodePath = `${path}.nodes.${nodeId}`;
      if (node.parentId !== undefined) {
        if (!Object.hasOwn(nodes, node.parentId)) fail(`${nodePath}.parentId`, "must reference a node in the blank surface");
        const parent = nodes[node.parentId] as UiNode;
        if (parent.type !== "container" || !parent.childIds.includes(nodeId)) {
          fail(`${nodePath}.parentId`, "must reference a container that owns this child");
        }
      }
      if (node.type === "container") {
        for (const childId of node.childIds) {
          const child = nodes[childId] as UiNode | undefined;
          if (!Object.hasOwn(nodes, childId) || child === undefined || child.parentId !== nodeId) {
            fail(`${nodePath}.childIds`, "must reference direct children");
          }
        }
      }
      if (node.type === "button" && node.navigateToPageId !== undefined) {
        fail(`${nodePath}.navigateToPageId`, "is not supported on single-surface blank documents");
      }
      if (node.visibleWhen !== undefined && !stateKeys.has(node.visibleWhen.key)) {
        fail(`${nodePath}.visibleWhen.key`, "must reference an input field");
      }
      if (node.type === "button" && node.action !== undefined) {
        const action = node.action;
        if (action.type === "submit") fail(`${nodePath}.action.type`, "submit page navigation is not supported on single-surface blank documents");
        if (action.type === "set-state" && !stateKeys.has(action.key)) fail(`${nodePath}.action.key`, "must reference an input field");
        if (action.type === "reset" && action.formId !== undefined && !formIds.has(action.formId)) fail(`${nodePath}.action.formId`, "must reference a form with input controls");
      }
    }
    const roots = (nodeEntries as [string, UiNode][]).filter(([, node]) => node.parentId === undefined).map(([id]) => id);
    const visited = new Set<string>();
    const pending = [...roots];
    while (pending.length > 0) {
      const nodeId = pending.pop()!;
      if (visited.has(nodeId)) fail(`${path}.nodes.${nodeId}`, "contains a cycle or duplicate ownership");
      visited.add(nodeId);
      const node = nodes[nodeId] as UiNode;
      if (node.type === "container") pending.push(...node.childIds);
    }
    if (visited.size !== nodeEntries.length) fail(`${path}.nodes`, "contains a detached parent cycle; every node must be reachable from a root");
  }
  string(input, "createdAt", path);
  string(input, "updatedAt", path);
}

function validateSourceTree(input: unknown, location: string, maximumFiles: number, maximumBytes: number): asserts input is GeneratedSourceFile[] {
  if (!Array.isArray(input) || input.length > maximumFiles) fail(location, `must contain at most ${maximumFiles} files`);
  const paths = new Set<string>();
  let bytes = 0;
  for (const [index, item] of input.entries()) {
    const label = `${location}[${index}]`;
    const file = object(item, label);
    closed(file, ["path", "content"], label);
    const path = string(file, "path", label);
    if (path.length > 240 || /[\\:<>"|?*]/u.test(path) || [...path].some((character) => character.charCodeAt(0) < 32) || path.startsWith("/")
      || path.split("/").some((part) => !part || part === "." || part === ".." || /[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) fail(`${label}.path`, "must be a portable relative file path");
    if (paths.has(path.toLowerCase())) fail(`${label}.path`, "must be unique");
    paths.add(path.toLowerCase());
    if (typeof file["content"] !== "string" || file["content"].includes("\0")) fail(`${label}.content`, "must be text without NUL characters");
    bytes += new TextEncoder().encode(file["content"]).byteLength;
    if (bytes > maximumBytes) fail(location, `must total at most ${maximumBytes / 1024} KiB`);
  }
}

export function validateGeneratedSourceFiles(input: unknown): asserts input is GeneratedSourceFile[] {
  validateSourceTree(input, "document.sourceFiles", 32, 512 * 1024);
}

function validateHtmlEnvelope(input: Record<string, unknown>, path: string): void {
  closed(input, ["schemaVersion", "kind", "prototypeId", "name", "preset", "purpose", "defaultViewport", "deviceFrame", "entrypoint", "files", "createdAt", "updatedAt", "sourceFiles"], path);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "html") fail(path, "must be an HTML prototype v1");
  for (const key of ["prototypeId", "name", "createdAt", "updatedAt"]) string(input, key, path);
  if (!["web", "mobile"].includes(string(input, "preset", path))) fail(`${path}.preset`, "must be web or mobile");
  parseHtmlAppPurpose(input["purpose"]);
  validateDeviceFrame(input, path);
  const viewport = object(input["defaultViewport"], `${path}.defaultViewport`);
  closed(viewport, ["width", "height"], `${path}.defaultViewport`);
  for (const key of ["width", "height"]) {
    const size = positive(viewport, key, `${path}.defaultViewport`);
    if (!Number.isInteger(size) || size < 240 || size > 4096) fail(`${path}.defaultViewport.${key}`, "must be an integer between 240 and 4096 CSS pixels");
  }
  validateSourceTree(input["files"], `${path}.files`, MAX_HTML_APP_FILES, MAX_HTML_APP_BYTES);
  const entrypoint = string(input, "entrypoint", path);
  if (!/\.html?$/iu.test(entrypoint) || !(input["files"] as GeneratedSourceFile[]).some(file => file.path === entrypoint)) fail(`${path}.entrypoint`, "must exactly reference a declared HTML file");
}

/**
 * Browser-safe structural validator for PrototypeArtifactDocument.
 * Performs 100% identical validation to `validatePrototypeArtifactDocument` for `ui`, `diagram`,
 * `blank`, and the `html` document envelope & portable source tree, WITHOUT importing `acorn`,
 * `parse5`, `postcss`, or `postcss-value-parser` (full AST/HTML source graph checks run server-side
 * and inside `renderHtmlPrototypeHtml`).
 */
export function validatePrototypeArtifactDocumentLight(input: unknown): asserts input is PrototypeArtifactDocument {
  const value = object(input, "document");
  if (value["kind"] === "ui") validateUi(value, "document");
  else if (value["kind"] === "html") validateHtmlEnvelope(value, "document");
  else if (value["kind"] === "diagram") validateDiagram(value, "document");
  else if (value["kind"] === "blank") validateBlank(value, "document");
  else fail("document.kind", "is unsupported");
  if (value["sourceFiles"] !== undefined) validateGeneratedSourceFiles(value["sourceFiles"]);
}

export type { HtmlPrototypeDocument };
