import { diagramSvgNodeShape as diagramNodeShape, diagramSvgNodeStyle as canvasLightDiagramNodeStyle, isDiagramEdgeDashed, resolveUiPresentation, validatePrototypeArtifactDocumentLight,
  type PrototypeArtifactDocument, type HtmlPrototypeDocument, type UiExperience, type UiPage as ArtifactUiPage } from "@societas/prototype-artifacts/light";
import type { NativeArtifactDocument, ArtifactDocumentRead } from "@societas/editable-artifact-contracts/browser";
import { isLegacyPrototype } from "../client/model";
import type { Prototype, UiNode, DiagramNode, DiagramEdge, DiagramType } from "../client/model";

export type ArtifactDocument = { sourceFiles?: import("@societas/prototype-artifacts").GeneratedSourceFile[] } & (
  | NativeArtifactDocument
  | { kind: "unsupported"; prototypeId: string; name: string; createdAt?: string; updatedAt?: string; envelope: Extract<ArtifactDocumentRead, { status: "unsupported" }> }
  | HtmlPrototypeDocument
  | { kind: "ui"; prototypeId: string; name: string; preset: "mobile" | "web"; experience?: UiExperience; deviceFrame?: string; defaultViewport: { width: number; height: number }; pageOrder: string[]; pages: Record<string, { id: string; name: string; width: number; height: number; state?: ArtifactUiPage["state"]; rootNodeIds?: string[]; nodes: Record<string, Record<string, unknown>> }>; createdAt?: string; updatedAt?: string }
  | { kind: "diagram"; prototypeId: string; name: string; diagramType: DiagramType; nodeOrder: string[]; nodes: Record<string, Record<string, unknown>>; edgeOrder: string[]; edges: Record<string, Record<string, unknown>>; createdAt?: string; updatedAt?: string }
  | { kind: "blank"; prototypeId: string; name: string; width?: number; height?: number; nodeOrder?: string[]; nodes?: Record<string, Record<string, unknown>>; createdAt?: string; updatedAt?: string });

export interface RevisionPayload {
  revisionId: string;
  revisionNumber: number;
  restoredFromRevisionId?: string;
  status: "draft" | "kept";
  document: ArtifactDocument;
  variant?: {
    branchId: string;
    baseArtifactRevisionId: string;
    baseContentHash: string;
    modelRoute: { providerId: string; modelId: string; displayName: string };
  };
}
export interface PlacementPayload { elementId?: string; elementRevision?: number; artifactHeadRevisionId?: string; parentId?: string; transform?: { x?: number; y?: number }; width?: number; height?: number; locked?: boolean; bookmarked?: boolean; revision?: RevisionPayload }
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Product API returned a malformed response.");
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Product API returned a malformed string.");
  return value;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  const first = value.charCodeAt(0);
  if (first > 32 && first < 0x85) return value;
  return value.trim().length > 0 ? value : undefined;
}

function ancestorDepth(nodesById: ReadonlyMap<string, { id: string; parentId?: string }>, node: { id: string; parentId?: string }): number {
  let depth = 0;
  const seen = new Set<string>([node.id]);
  let parentId = node.parentId;
  while (parentId !== undefined) {
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const parent = nodesById.get(parentId);
    if (parent === undefined) break;
    depth += 1;
    parentId = parent.parentId;
  }
  return depth;
}

function sortUiNodes(nodes: UiNode[]): UiNode[] {
  if (nodes.length <= 1) return nodes;
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const depths = new Map(nodes.map((node) => [node.id, ancestorDepth(nodesById, node)]));
  const originalIndex = new Map(nodes.map((node, index) => [node.id, index]));
  return nodes.slice().sort((left, right) => {
    const leftContainer = left.kind === "container" ? 0 : 1;
    const rightContainer = right.kind === "container" ? 0 : 1;
    if (leftContainer !== rightContainer) return leftContainer - rightContainer;
    const depthDiff = (depths.get(left.id) ?? 0) - (depths.get(right.id) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    if (left.kind === "container" && right.kind === "container") {
      const areaDiff = right.width * right.height - left.width * left.height;
      if (areaDiff !== 0) return areaDiff;
    }
    return (originalIndex.get(left.id) ?? 0) - (originalIndex.get(right.id) ?? 0);
  });
}

const EMPTY_STRING_ARRAY: readonly string[] = [];

function buildChildrenByParent(nodes: readonly UiNode[]): Map<string, string[]> {
  const childrenByParent = new Map<string, string[]>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    if (node.parentId === undefined) continue;
    let bucket = childrenByParent.get(node.parentId);
    if (bucket === undefined) {
      bucket = [];
      childrenByParent.set(node.parentId, bucket);
    }
    bucket.push(node.id);
  }
  return childrenByParent;
}

function resolveValidChildIds(
  node: UiNode,
  childrenByParent: ReadonlyMap<string, readonly string[]>,
  nodesById: ReadonlyMap<string, UiNode>,
): string[] {
  const direct = childrenByParent.get(node.id) ?? EMPTY_STRING_ARRAY;
  if (node.childIds === undefined) {
    return direct.length === 0 ? [] : direct.slice();
  }
  if (direct.length === 0) return [];
  const valid: string[] = [];
  for (let i = 0; i < node.childIds.length; i += 1) {
    const childId = node.childIds[i]!;
    if (nodesById.get(childId)?.parentId === node.id) {
      valid.push(childId);
    }
  }
  return valid;
}

function serializeUiNode(
  node: UiNode,
  childrenByParent: ReadonlyMap<string, readonly string[]>,
  nodesById: ReadonlyMap<string, UiNode>,
  parentId: string | undefined,
  singleSurface: boolean,
  responsive: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: node.id,
    x: singleSurface ? Math.max(-10_000, Math.min(10_000, node.x)) : node.x,
    y: singleSurface ? Math.max(-10_000, Math.min(10_000, node.y)) : node.y,
    width: singleSurface ? Math.max(0, Math.min(10_000, node.width)) : Math.max(0, node.width),
    height: singleSurface ? Math.max(0, Math.min(10_000, node.height)) : Math.max(0, node.height),
  };
  if (parentId !== undefined) out["parentId"] = parentId;
  if (node.presentation !== undefined) out["presentation"] = { ...node.presentation };
  if (node.visibleWhen !== undefined) out["visibleWhen"] = { ...node.visibleWhen };

  if (node.kind === "shape" && singleSurface) {
    const childIds = resolveValidChildIds(node, childrenByParent, nodesById);
    if (childIds.length === 0) {
      out["presentation"] = {
        background: nonEmpty(node.fill) ?? "#e8e3f8",
        color: nonEmpty(node.color) ?? "#1f2430",
        radius: node.borderRadius ?? node.presentation?.radius ?? 14,
        align: node.presentation?.align ?? ("center" as const),
        ...node.presentation,
      };
      out["type"] = "text";
      out["text"] = nonEmpty(node.text) ?? nonEmpty(node.label) ?? "Editable shape";
      out["fontSize"] = node.fontSize && node.fontSize > 0 ? node.fontSize : 16;
      if (node.colorAuthored !== false) out["color"] = nonEmpty(node.color) ?? "#1f2430";
      return out;
    }
  }
  if (node.kind === "container" || node.kind === "shape") {
    if (node.kind === "shape") {
      out["presentation"] = {
        background: nonEmpty(node.fill) ?? "#e8e3f8",
        color: nonEmpty(node.color) ?? "#1f2430",
        ...(node.borderRadius === undefined ? {} : { radius: node.borderRadius }),
        ...node.presentation,
      };
    }
    out["type"] = "container";
    out["layout"] = node.layout ?? (responsive ? "vertical" : "free");
    out["childIds"] = resolveValidChildIds(node, childrenByParent, nodesById);
    if (node.fillAuthored !== false) out["fill"] = nonEmpty(node.fill) ?? "#ffffff";
    if (node.gap !== undefined) out["gap"] = node.gap;
    if (node.padding !== undefined) out["padding"] = node.padding;
    return out;
  }
  if (node.kind === "text") {
    out["type"] = "text";
    out["text"] = nonEmpty(node.text) ?? nonEmpty(node.label) ?? "Text";
    out["fontSize"] = node.fontSize && node.fontSize > 0 ? node.fontSize : 17;
    if (node.colorAuthored !== false) out["color"] = nonEmpty(node.color) ?? "#1f2933";
    return out;
  }
  if (node.kind === "image") {
    out["type"] = "image";
    out["alt"] = nonEmpty(node.alt) ?? nonEmpty(node.label) ?? "Image";
    if (nonEmpty(node.assetId) !== undefined) out["assetId"] = node.assetId;
    return out;
  }
  if (node.controlType === "input") {
    const label = nonEmpty(node.inputLabel)?.slice(0, 2000);
    const helpText = nonEmpty(node.helpText)?.slice(0, 2000);
    const fieldName = nonEmpty(node.fieldName);
    const formId = nonEmpty(node.formId);
    const inputType = node.inputType;
    out["type"] = "input";
    out["placeholder"] = nonEmpty(node.text) ?? nonEmpty(node.label) ?? "Input";
    if (label !== undefined) out["label"] = label;
    if (inputType !== undefined) out["inputType"] = inputType;
    if (fieldName !== undefined) out["fieldName"] = fieldName;
    if (formId !== undefined) out["formId"] = formId;
    if (node.required !== undefined) out["required"] = node.required;
    if (helpText !== undefined) out["helpText"] = helpText;
    if (inputType === "select") {
      const seen = new Set<string>();
      const sanitized = (node.options ?? []).flatMap((option, index) => {
        const optLabel = nonEmpty(option.label)?.slice(0, 256);
        if (optLabel === undefined) return [];
        let optValue = (option.value ?? "").slice(0, 256);
        if (seen.has(optValue)) optValue = `${optValue.slice(0, 240)}-${index + 1}`;
        seen.add(optValue);
        return [{ value: optValue, label: optLabel }];
      }).slice(0, 100);
      out["options"] = sanitized.length > 0 ? sanitized : [{ value: "option-1", label: "Option 1" }];
    }
    return out;
  }
  const navigateToPageId = singleSurface ? undefined : nonEmpty(node.targetPageId);
  const action = singleSurface && node.action?.type === "submit"
    ? undefined
    : node.action === undefined
      ? undefined
      : { ...node.action };
  out["type"] = "button";
  out["label"] = nonEmpty(node.text) ?? nonEmpty(node.label) ?? "Button";
  if (action !== undefined) out["action"] = action;
  else if (navigateToPageId !== undefined) out["navigateToPageId"] = navigateToPageId;
  return out;
}

function uiNodeFromArtifact(value: Record<string, unknown>, experience?: UiExperience, options?: { singleSurface?: boolean }): UiNode {
  const type = string(value["type"]);
  const layout = value["layout"];
  const presentation = value["presentation"] as UiNode["presentation"];
  const resolved = resolveUiPresentation(presentation, experience);
  const blankShape = options?.singleSurface === true
    && type === "text"
    && typeof presentation?.background === "string"
    && nonEmpty(presentation.background) !== undefined
    && presentation.background !== "transparent";
  const kind = blankShape ? "shape" : type === "text" ? "text" : type === "image" ? "image" : type === "container" ? "container" : "component";
  const alt = type === "image" ? string(value["alt"]) : undefined;
  const text = type === "text" ? string(value["text"]) : type === "button" ? string(value["label"]) : type === "input" ? String(value["placeholder"] ?? "Input") : undefined;
  const controlType = type === "button" || type === "input" ? type : undefined;
  const fill = typeof value["fill"] === "string"
    ? value["fill"]
    : blankShape
      ? resolved.background!
      : type === "text" || (type === "container" && experience !== undefined)
        ? "transparent"
        : type === "button"
          ? "#6b5ce7"
          : type === "input"
            ? "#f8fafc"
            : type === "image"
              ? "#e9edf6"
              : "#ffffff";
  const color = typeof value["color"] === "string" ? value["color"] : resolved.color ?? (type === "button" ? "#ffffff" : "#1f2933");
  return {
    id: string(value["id"]), kind, label: text ?? alt ?? type, x: number(value["x"]), y: number(value["y"]),
    width: number(value["width"], 120), height: number(value["height"], 48), fill, color, ...(text === undefined ? {} : { text }),
    ...(type === "container" ? { fillAuthored: typeof value["fill"] === "string" } : {}),
    ...(type === "text" ? { colorAuthored: typeof value["color"] === "string" } : {}),
    ...(presentation === undefined ? {} : { presentation: structuredClone(presentation) }),
    ...(value["visibleWhen"] === undefined ? {} : { visibleWhen: structuredClone(value["visibleWhen"]) as UiNode["visibleWhen"] }),
    ...(type !== "button" || value["action"] === undefined ? {} : { action: structuredClone(value["action"]) as UiNode["action"] }),
    ...(type !== "input" ? {} : {
      ...(typeof value["label"] === "string" ? { inputLabel: value["label"] } : {}),
      ...(value["inputType"] === undefined ? {} : { inputType: value["inputType"] as UiNode["inputType"] }),
      ...(typeof value["fieldName"] === "string" ? { fieldName: value["fieldName"] } : {}),
      ...(typeof value["formId"] === "string" ? { formId: value["formId"] } : {}),
      ...(typeof value["required"] === "boolean" ? { required: value["required"] } : {}),
      ...(typeof value["helpText"] === "string" ? { helpText: value["helpText"] } : {}),
      ...(Array.isArray(value["options"]) ? { options: structuredClone(value["options"]) as UiNode["options"] } : {}),
    }),
    ...(type === "text" ? { fontSize: number(value["fontSize"], 16) } : {}),
    ...(controlType === undefined ? {} : { controlType }),
    ...(typeof value["parentId"] === "string" ? { parentId: value["parentId"] } : {}),
    ...(Array.isArray(value["childIds"]) ? { childIds: value["childIds"].map(string) } : {}),
    ...(layout === "free" || layout === "horizontal" || layout === "vertical" ? { layout } : {}),
    ...(typeof value["gap"] === "number" ? { gap: value["gap"] } : {}),
    ...(typeof value["padding"] === "number" ? { padding: value["padding"] } : {}),
    ...(alt === undefined ? {} : { alt }),
    ...(typeof value["assetId"] === "string" ? { assetId: value["assetId"] } : {}),
    ...(typeof value["navigateToPageId"] === "string" ? { targetPageId: value["navigateToPageId"] } : {}), borderRadius: resolved.radius ?? (blankShape || type === "button" ? 14 : type === "input" ? 12 : type === "container" || type === "image" ? 18 : 4),
  };
}

export function prototypeFromRevision(input: RevisionPayload, placed: PlacementPayload = {}, generationId?: string): Prototype {
  const document = input.document;
  const x = placed.transform?.x ?? 0;
  const y = placed.transform?.y ?? 0;
  const base = {
    id: placed.elementId ?? document.prototypeId,
    artifactId: document.prototypeId,
    ...(placed.elementRevision === undefined ? {} : { elementRevision: placed.elementRevision }),
    ...(placed.artifactHeadRevisionId === undefined ? {} : { artifactHeadRevisionId: placed.artifactHeadRevisionId }),
    ...(document.sourceFiles === undefined ? {} : { sourceFiles: structuredClone(document.sourceFiles) }),
    ...(placed.elementId === undefined ? {} : { boardElementId: placed.elementId }),
    artifactRevisionId: input.revisionId,
    ...(document.createdAt === undefined ? {} : { artifactCreatedAt: document.createdAt }),
    ...(document.updatedAt === undefined ? {} : { artifactUpdatedAt: document.updatedAt }),
    ...(generationId === undefined ? {} : { generationId }),
    ...(input.variant === undefined ? {} : {
      variantOf: input.variant.baseArtifactRevisionId,
      variantBranchId: input.variant.branchId,
      variantBaseRevisionId: input.variant.baseArtifactRevisionId,
      variantModelRoute: structuredClone(input.variant.modelRoute),
    }),
    title: document.name,
    status: input.status,
    x,
    y,
    version: input.revisionNumber,
    locked: placed.locked === true,
    ...(placed.parentId === undefined ? {} : { frameId: placed.parentId }),
    ...(placed.bookmarked === true ? { bookmarked: true } : {}),
  } as const;
  if (document.kind === "poster") return { ...base, kind: "poster", width: placed.width || 720, height: placed.height || 480, document: structuredClone(document) };
  if (document.kind === "scene") return { ...base, kind: "scene", width: placed.width || 720, height: placed.height || 480, document: structuredClone(document) };
  if (document.kind === "unsupported") return { ...base, kind: "unsupported", width: placed.width || 720, height: placed.height || 480, document: structuredClone(document.envelope) };
  if (document.kind === "html") {
    validatePrototypeArtifactDocumentLight(document);
    return { ...base, kind: document.preset, ...(document.deviceFrame === undefined ? {} : { deviceFrame: document.deviceFrame }), html: { entrypoint: document.entrypoint, files: structuredClone(document.files), ...(document.purpose === undefined ? {} : { purpose: document.purpose }) }, defaultViewport: { ...document.defaultViewport }, activePageId: document.entrypoint,
      pages: [{ id: document.entrypoint, name: document.name, ...document.defaultViewport, background: "#ffffff", nodes: [] }] };
  }
  if (document.kind === "ui") {
    const pages = document.pageOrder.map((pageId) => {
      const page = document.pages[pageId];
      if (page === undefined) throw new Error("Product API returned a missing UI page.");
      const nodes = sortUiNodes(Object.values(page.nodes).map((node) => uiNodeFromArtifact(node, document.experience)));
      return { id: page.id, name: page.name, width: page.width, height: page.height, ...(page.state === undefined ? {} : { state: page.state }), background: "#f8fafc", rootNodeIds: page.rootNodeIds ?? nodes.filter((node) => node.parentId === undefined).map((node) => node.id), nodes };
    });
    return { ...base, kind: document.preset, pages, activePageId: pages[0]?.id ?? "", defaultViewport: { ...document.defaultViewport }, ...(document.deviceFrame === undefined ? {} : { deviceFrame: document.deviceFrame }), ...(document.experience === undefined ? {} : { experience: structuredClone(document.experience) }) };
  }
  if (document.kind === "diagram") {
    const nodes = document.nodeOrder.map((nodeId) => {
      const node = object(document.nodes[nodeId]);
      const type = string(node["type"]) as DiagramNode["semanticType"];
      return { id: string(node["id"]), semanticType: type, label: string(node["label"]), x: number(node["x"]), y: number(node["y"]), width: number(node["width"], 160), height: number(node["height"], 80), shape: diagramNodeShape(type), ...canvasLightDiagramNodeStyle(type) } as const;
    });
    const edges = document.edgeOrder.map((edgeId) => {
      const edge = object(document.edges[edgeId]);
      const value = edge["kind"];
      const kind: DiagramEdge["kind"] = value === "association" || value === "flow" || value === "message" || value === "dependency" ? value : "dependency";
      return {
        id: string(edge["id"]),
        sourceId: string(edge["sourceNodeId"]),
        targetId: string(edge["targetNodeId"]),
        kind,
        dashed: isDiagramEdgeDashed({ kind }),
        ...(typeof edge["label"] === "string" ? { label: edge["label"] } : {}),
      };
    });
    return { ...base, kind: "diagram", diagramType: document.diagramType, width: placed.width || 960, height: placed.height || 620, nodes, edges };
  }
  const blankNodesRecord = document.nodes ?? {};
  const blankNodeOrder = document.nodeOrder ?? Object.keys(blankNodesRecord);
  const rawBlankNodes = blankNodeOrder.flatMap((nodeId) => {
    const raw = blankNodesRecord[nodeId];
    return raw === undefined ? [] : [uiNodeFromArtifact(object(raw), undefined, { singleSurface: true })];
  });
  const blankNodes = document.nodeOrder !== undefined ? rawBlankNodes : sortUiNodes(rawBlankNodes);
  const blankWidth = (typeof document.width === "number" && Number.isFinite(document.width) && document.width > 0 ? document.width : undefined) ?? placed.width ?? 720;
  const blankHeight = (typeof document.height === "number" && Number.isFinite(document.height) && document.height > 0 ? document.height : undefined) ?? placed.height ?? 480;
  return { ...base, kind: "blank", width: blankWidth || 720, height: blankHeight || 480, nodes: blankNodes };
}

/** Used by both first delivery and recovery; geometry must not change after restart. */
export function prototypeFromGeneratedDocument(document: ArtifactDocument, prototypeId: string, anchor: { x: number; y: number }): Prototype {
  const placement = document.kind === "diagram"
    ? Object.values(document.nodes).reduce<{ transform: { x: number; y: number }; width: number; height: number }>(
      (size, node) => ({ ...size, width: Math.max(size.width, number(node["x"]) + number(node["width"]) + 80), height: Math.max(size.height, number(node["y"]) + number(node["height"]) + 80) }),
      { transform: anchor, width: 960, height: 620 },
    ) : { transform: anchor };
  return prototypeFromRevision({ revisionId: `development:${prototypeId}`, revisionNumber: 1, status: "draft", document }, placement);
}


export function artifactDocument(prototype: Prototype, timestamp: string): ArtifactDocument & { schemaVersion: 1; createdAt: string; updatedAt: string } {
  if (!isLegacyPrototype(prototype)) throw new Error("Native and unsupported documents cannot be serialized through the legacy save protocol.");
  const createdAt = prototype.artifactCreatedAt ?? timestamp;
  const updatedAt = prototype.artifactUpdatedAt ?? createdAt;
  const sourceFiles = prototype.sourceFiles === undefined ? {} : { sourceFiles: structuredClone(prototype.sourceFiles) };
  if (prototype.kind === "mobile" || prototype.kind === "web") {
    const deviceFrame = prototype.deviceFrame === undefined ? {} : { deviceFrame: prototype.deviceFrame };
    if (prototype.html !== undefined) return { ...sourceFiles, ...deviceFrame, schemaVersion: 1, kind: "html", prototypeId: prototype.artifactId, name: nonEmpty(prototype.title) ?? "Untitled App", preset: prototype.kind, defaultViewport: prototype.defaultViewport ?? { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 }, entrypoint: prototype.html.entrypoint, files: structuredClone(prototype.html.files), ...(prototype.html.purpose === undefined ? {} : { purpose: prototype.html.purpose }), createdAt, updatedAt };
    const pages: Record<string, { id: string; name: string; width: number; height: number; state?: ArtifactUiPage["state"]; rootNodeIds?: string[]; nodes: Record<string, Record<string, unknown>> }> = {};
    const responsive = prototype.experience?.layout === "responsive";
    for (let pIdx = 0; pIdx < prototype.pages.length; pIdx += 1) {
      const page = prototype.pages[pIdx]!;
      const nodesById = new Map<string, UiNode>();
      for (let i = 0; i < page.nodes.length; i += 1) {
        const node = page.nodes[i]!;
        nodesById.set(node.id, node);
      }
      const childrenByParent = buildChildrenByParent(page.nodes);
      const rootIds = page.rootNodeIds !== undefined
        ? page.rootNodeIds.filter((rootId) => nodesById.has(rootId))
        : page.nodes.filter((node) => node.parentId === undefined).map((node) => node.id);
      const rootIdSet = new Set(rootIds);
      const containerRoot = page.nodes.find((node) => rootIdSet.has(node.id) && (node.kind === "container" || node.kind === "shape"))
        ?? page.nodes.find((node) => node.kind === "container" || node.kind === "shape");
      const effectiveRootIds = rootIds.length > 0
        ? rootIds.slice()
        : containerRoot === undefined
          ? page.nodes.map((node) => node.id)
          : [containerRoot.id];
      const effectiveRootSet = new Set(effectiveRootIds);
      const nodes: Record<string, Record<string, unknown>> = {};
      const containerRootDirectChildren: string[] = [];
      for (let i = 0; i < page.nodes.length; i += 1) {
        const node = page.nodes[i]!;
        let parentId = node.parentId;
        if (parentId !== undefined) {
          const parent = nodesById.get(parentId);
          if (parent === undefined || (parent.kind !== "container" && parent.kind !== "shape")) {
            parentId = undefined;
          }
        }
        if (parentId === undefined && !effectiveRootSet.has(node.id)) {
          if (containerRoot !== undefined && containerRoot.id !== node.id) {
            parentId = containerRoot.id;
          } else {
            effectiveRootIds.push(node.id);
            effectiveRootSet.add(node.id);
          }
        }
        if (containerRoot !== undefined && parentId === containerRoot.id) {
          containerRootDirectChildren.push(node.id);
        }
        nodes[node.id] = serializeUiNode(node, childrenByParent, nodesById, parentId, false, responsive);
      }
      if (containerRoot !== undefined && nodes[containerRoot.id]?.["type"] === "container") {
        const containerRecord = nodes[containerRoot.id]!;
        const existingChildIds = Array.isArray(containerRecord["childIds"]) ? (containerRecord["childIds"] as string[]) : [];
        if (containerRootDirectChildren.length > 0) {
          const mergedSet = new Set(existingChildIds);
          for (let i = 0; i < containerRootDirectChildren.length; i += 1) {
            mergedSet.add(containerRootDirectChildren[i]!);
          }
          containerRecord["childIds"] = [...mergedSet];
        }
      }
      pages[page.id] = { id: page.id, name: nonEmpty(page.name) ?? "Screen", width: page.width, height: page.height, ...(page.state === undefined ? {} : { state: page.state }), rootNodeIds: effectiveRootIds, nodes };
    }
    const experience = prototype.experience === undefined
      ? undefined
      : {
          ...structuredClone(prototype.experience),
          brief: {
            ...structuredClone(prototype.experience.brief),
            originalPrompt: (nonEmpty(prototype.experience.brief.originalPrompt) ?? "Interactive UI prototype").slice(0, 20_000),
            audience: (nonEmpty(prototype.experience.brief.audience) ?? "Target users").slice(0, 2000),
            primaryTask: (nonEmpty(prototype.experience.brief.primaryTask) ?? "Complete the primary task").slice(0, 2000),
            artDirection: (nonEmpty(prototype.experience.brief.artDirection) ?? "Clean and clear interface").slice(0, 2000),
            assumptions: prototype.experience.brief.assumptions
              .map((item) => nonEmpty(item)?.slice(0, 2000))
              .filter((item): item is string => item !== undefined)
              .slice(0, 32),
          },
        };
    return { ...sourceFiles, ...deviceFrame, schemaVersion: 1, kind: "ui", prototypeId: prototype.artifactId, name: nonEmpty(prototype.title) ?? "Untitled prototype", preset: prototype.kind, ...(experience === undefined ? {} : { experience }), defaultViewport: prototype.defaultViewport ?? { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 }, pageOrder: prototype.pages.map((page) => page.id), pages, createdAt, updatedAt };
  }
  if (prototype.kind === "diagram") {
    const nodes = Object.fromEntries(prototype.nodes.map((node) => [node.id, { id: node.id, type: node.semanticType, label: nonEmpty(node.label) ?? "Node", x: node.x, y: node.y, width: node.width, height: node.height }]));
    const edges = Object.fromEntries(prototype.edges.map((edge) => {
      const label = nonEmpty(edge.label);
      return [edge.id, { id: edge.id, sourceNodeId: edge.sourceId, targetNodeId: edge.targetId, kind: edge.kind, ...(label === undefined ? {} : { label }) }];
    }));
    return { ...sourceFiles, schemaVersion: 1, kind: "diagram", prototypeId: prototype.artifactId, name: nonEmpty(prototype.title) ?? "Untitled diagram", diagramType: prototype.diagramType, nodeOrder: prototype.nodes.map((node) => node.id), nodes, edgeOrder: prototype.edges.map((edge) => edge.id), edges, createdAt, updatedAt };
  }
  const hasAuthoredBlankNodes = prototype.nodes.length > 0;
  const hasCustomBlankDimensions = prototype.width > 0 && prototype.height > 0 && (prototype.width !== 720 || prototype.height !== 480);
  if (!hasAuthoredBlankNodes && !hasCustomBlankDimensions) {
    return { ...sourceFiles, schemaVersion: 1, kind: "blank", prototypeId: prototype.artifactId, name: nonEmpty(prototype.title) ?? "Blank canvas", createdAt, updatedAt };
  }
  const blankNodesById = new Map<string, UiNode>();
  for (let i = 0; i < prototype.nodes.length; i += 1) {
    const node = prototype.nodes[i]!;
    blankNodesById.set(node.id, node);
  }
  const blankChildrenByParent = buildChildrenByParent(prototype.nodes);
  const validContainerIds = new Set<string>();
  for (let i = 0; i < prototype.nodes.length; i += 1) {
    const node = prototype.nodes[i]!;
    if (node.kind === "container" || (node.kind === "shape" && blankChildrenByParent.has(node.id))) {
      validContainerIds.add(node.id);
    }
  }
  const blankNodes: Record<string, Record<string, unknown>> = {};
  const directChildrenByContainer = new Map<string, string[]>();
  for (let i = 0; i < prototype.nodes.length; i += 1) {
    const node = prototype.nodes[i]!;
    const parentId = node.parentId !== undefined && validContainerIds.has(node.parentId) ? node.parentId : undefined;
    if (parentId !== undefined) {
      let bucket = directChildrenByContainer.get(parentId);
      if (bucket === undefined) {
        bucket = [];
        directChildrenByContainer.set(parentId, bucket);
      }
      bucket.push(node.id);
    }
    blankNodes[node.id] = serializeUiNode(node, blankChildrenByParent, blankNodesById, parentId, true, false);
  }
  for (const containerId of validContainerIds) {
    const record = blankNodes[containerId];
    if (record?.["type"] === "container") {
      const directChildren = directChildrenByContainer.get(containerId) ?? EMPTY_STRING_ARRAY;
      const existingChildIds = Array.isArray(record["childIds"])
        ? (record["childIds"] as string[]).filter((id) => blankNodes[id]?.["parentId"] === containerId)
        : [];
      const merged = new Set(existingChildIds);
      for (let i = 0; i < directChildren.length; i += 1) {
        merged.add(directChildren[i]!);
      }
      record["childIds"] = [...merged];
    }
  }
  const clampedWidth = Math.max(1, Math.min(10_000, prototype.width || 720));
  const clampedHeight = Math.max(1, Math.min(10_000, prototype.height || 480));
  return {
    ...sourceFiles,
    schemaVersion: 1,
    kind: "blank",
    prototypeId: prototype.artifactId,
    name: nonEmpty(prototype.title) ?? "Blank canvas",
    width: clampedWidth,
    height: clampedHeight,
    ...(hasAuthoredBlankNodes ? { nodeOrder: prototype.nodes.map((node) => node.id), nodes: blankNodes } : {}),
    createdAt,
    updatedAt,
  };
}

export function prototypeDocumentForContext(prototype: Prototype): PrototypeArtifactDocument {
  const fallbackTimestamp = "1970-01-01T00:00:00.000Z";
  const document = artifactDocument(
    prototype,
    prototype.artifactUpdatedAt ?? prototype.artifactCreatedAt ?? fallbackTimestamp,
  );
  validatePrototypeArtifactDocumentLight(document);
  return document;
}
