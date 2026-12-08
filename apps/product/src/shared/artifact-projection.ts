import { diagramSvgNodeShape as diagramNodeShape, diagramSvgNodeStyle as canvasLightDiagramNodeStyle, resolveUiPresentation, validatePrototypeArtifactDocumentLight,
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
  | { kind: "blank"; prototypeId: string; name: string; createdAt?: string; updatedAt?: string });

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

function uiNodeFromArtifact(value: Record<string, unknown>, experience?: UiExperience): UiNode {
  const type = string(value["type"]);
  const layout = value["layout"];
  const kind = type === "text" ? "text" : type === "image" ? "image" : type === "container" ? "container" : "component";
  const alt = type === "image" ? string(value["alt"]) : undefined;
  const text = type === "text" ? string(value["text"]) : type === "button" ? string(value["label"]) : type === "input" ? String(value["placeholder"] ?? "Input") : undefined;
  const controlType = type === "button" || type === "input" ? type : undefined;
  const fill = typeof value["fill"] === "string" ? value["fill"] : type === "text" || (type === "container" && experience !== undefined) ? "transparent" : type === "button" ? "#6b5ce7" : type === "input" ? "#f8fafc" : type === "image" ? "#e9edf6" : "#ffffff";
  const color = typeof value["color"] === "string" ? value["color"] : type === "button" ? "#ffffff" : "#1f2933";
  const presentation = value["presentation"] as UiNode["presentation"];
  const resolved = resolveUiPresentation(presentation, experience);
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
    ...(typeof value["navigateToPageId"] === "string" ? { targetPageId: value["navigateToPageId"] } : {}), borderRadius: resolved.radius ?? (type === "button" ? 14 : type === "input" ? 12 : type === "container" || type === "image" ? 18 : 4),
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
      const nodes = Object.values(page.nodes).map((node) => uiNodeFromArtifact(node, document.experience)).sort((left, right) => Number(left.kind !== "container") - Number(right.kind !== "container"));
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
      return { id: string(edge["id"]), sourceId: string(edge["sourceNodeId"]), targetId: string(edge["targetNodeId"]), kind, ...(typeof edge["label"] === "string" ? { label: edge["label"] } : {}) };
    });
    return { ...base, kind: "diagram", diagramType: document.diagramType, width: placed.width || 960, height: placed.height || 620, nodes, edges };
  }
  return { ...base, kind: "blank", width: placed.width || 720, height: placed.height || 480, nodes: [] };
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
    if (prototype.html !== undefined) return { ...sourceFiles, ...deviceFrame, schemaVersion: 1, kind: "html", prototypeId: prototype.artifactId, name: prototype.title, preset: prototype.kind, defaultViewport: prototype.defaultViewport ?? { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 }, entrypoint: prototype.html.entrypoint, files: structuredClone(prototype.html.files), ...(prototype.html.purpose === undefined ? {} : { purpose: prototype.html.purpose }), createdAt, updatedAt };
    const pages = Object.fromEntries(prototype.pages.map((page) => {
      const rootIds = page.rootNodeIds?.filter((rootId) => page.nodes.some((node) => node.id === rootId)) ?? page.nodes.filter((node) => node.parentId === undefined).map((node) => node.id);
      const root = page.nodes.find((node) => rootIds.includes(node.id)) ?? page.nodes.find((node) => node.kind === "container") ?? page.nodes[0];
      const nodes = Object.fromEntries(page.nodes.map((node) => {
        const parentId = node.parentId ?? (rootIds.includes(node.id) || root === undefined ? undefined : root.id);
        const base = { id: node.id, x: node.x, y: node.y, width: node.width, height: node.height, ...(parentId === undefined ? {} : { parentId }), ...(node.presentation === undefined ? {} : { presentation: structuredClone(node.presentation) }), ...(node.visibleWhen === undefined ? {} : { visibleWhen: structuredClone(node.visibleWhen) }) };
        if (node.kind === "container") return [node.id, { ...base, type: "container", layout: node.layout ?? "free", childIds: node.childIds ?? page.nodes.filter((item) => item.parentId === node.id).map((item) => item.id), ...(node.fillAuthored === false ? {} : { fill: node.fill }), ...(node.gap === undefined ? {} : { gap: node.gap }), ...(node.padding === undefined ? {} : { padding: node.padding }) }];
        if (node.kind === "text") return [node.id, { ...base, type: "text", text: node.text ?? node.label, fontSize: node.fontSize ?? 17, ...(node.colorAuthored === false ? {} : { color: node.color }) }];
        if (node.kind === "image") return [node.id, { ...base, type: "image", alt: node.alt ?? node.label, ...(node.assetId === undefined ? {} : { assetId: node.assetId }) }];
        if (node.controlType === "input") return [node.id, { ...base, type: "input", placeholder: node.text ?? node.label,
          ...(node.inputLabel === undefined ? {} : { label: node.inputLabel }),
          ...(node.inputType === undefined ? {} : { inputType: node.inputType }),
          ...(node.fieldName === undefined ? {} : { fieldName: node.fieldName }),
          ...(node.formId === undefined ? {} : { formId: node.formId }),
          ...(node.required === undefined ? {} : { required: node.required }),
          ...(node.helpText === undefined ? {} : { helpText: node.helpText }),
          ...(node.options === undefined ? {} : { options: structuredClone(node.options) }),
        }];
        return [node.id, { ...base, type: "button", label: node.text ?? node.label, ...(node.action === undefined ? {} : { action: structuredClone(node.action) }), ...(node.targetPageId === undefined ? {} : { navigateToPageId: node.targetPageId }) }];
      }));
      return [page.id, { id: page.id, name: page.name, width: page.width, height: page.height, ...(page.state === undefined ? {} : { state: page.state }), rootNodeIds: rootIds.length > 0 ? rootIds : root === undefined ? [] : [root.id], nodes }];
    }));
    return { ...sourceFiles, ...deviceFrame, schemaVersion: 1, kind: "ui", prototypeId: prototype.artifactId, name: prototype.title, preset: prototype.kind, ...(prototype.experience === undefined ? {} : { experience: structuredClone(prototype.experience) }), defaultViewport: prototype.defaultViewport ?? { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 }, pageOrder: prototype.pages.map((page) => page.id), pages, createdAt, updatedAt };
  }
  if (prototype.kind === "diagram") {
    const nodes = Object.fromEntries(prototype.nodes.map((node) => [node.id, { id: node.id, type: node.semanticType, label: node.label, x: node.x, y: node.y, width: node.width, height: node.height }]));
    const edges = Object.fromEntries(prototype.edges.map((edge) => [edge.id, { id: edge.id, sourceNodeId: edge.sourceId, targetNodeId: edge.targetId, kind: edge.kind, ...(edge.label === undefined ? {} : { label: edge.label }) }]));
    return { ...sourceFiles, schemaVersion: 1, kind: "diagram", prototypeId: prototype.artifactId, name: prototype.title, diagramType: prototype.diagramType, nodeOrder: prototype.nodes.map((node) => node.id), nodes, edgeOrder: prototype.edges.map((edge) => edge.id), edges, createdAt, updatedAt };
  }
  return { ...sourceFiles, schemaVersion: 1, kind: "blank", prototypeId: prototype.artifactId, name: prototype.title, createdAt, updatedAt };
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
