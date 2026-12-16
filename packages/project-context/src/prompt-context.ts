import {
  validatePrototypeArtifactDocument,
  type PrototypeArtifactDocument,
  type UiNode,
} from "@societas/prototype-artifacts";

import {
  MAX_ARTIFACT_REFERENCE_PINS,
  validateArtifactReferencePins,
  type ArtifactReferencePin,
} from "./artifact-reference-pins.js";
import type { ProjectContextRevision } from "./types.js";

export {
  MAX_ARTIFACT_REFERENCE_PINS,
  validateArtifactReferencePins,
  type ArtifactReferencePin,
};
export const MAX_PROMPT_CONTEXT_CHARACTERS = 12_000;
export const MAX_PROJECT_MEMORY_CHARACTERS = 4_000;
export const MAX_ARTIFACT_REFERENCE_CHARACTERS = 1_800;

export interface NativeArtifactReferenceDocument {
  schemaVersion: 1;
  kind: "poster" | "scene";
  prototypeId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  content: unknown;
}

export type PromptReferenceDocument = PrototypeArtifactDocument | NativeArtifactReferenceDocument;

export interface ArtifactReferenceSource extends ArtifactReferencePin {
  document: PromptReferenceDocument;
}

export interface PromptContextSection {
  excerpt: string;
  characterCount: number;
  sourceCharacterCount: number;
  estimatedTokens: number;
  truncated: boolean;
}

export interface ProjectMemoryPromptContext extends PromptContextSection {
  revisionId: string;
  revisionNumber: number;
}

export interface ArtifactReferencePromptContext extends ArtifactReferencePin, PromptContextSection {}

/** A bounded immutable token projection read from an existing project resource. */
export interface ResolvedDesignSystemProjection {
  revisionId: string;
  tokens: Record<string, string | number>;
  omittedTokenNames: string[];
}

export interface PromptContextProjection {
  contextRevisionId: string;
  projectMemory: ProjectMemoryPromptContext;
  artifactReferences: ArtifactReferencePromptContext[];
  text: string;
  characterCount: number;
  estimatedTokens: number;
  truncated: boolean;
  resolvedDesignSystem?: ResolvedDesignSystemProjection;
}

interface BoundedText {
  text: string;
  sourceCharacterCount: number;
  truncated: boolean;
}

function inline(value: string): string {
  return value.trim().replaceAll(/\s+/gu, " ");
}

function estimateTokens(characterCount: number): number {
  return characterCount === 0 ? 0 : Math.ceil(characterCount / 4);
}

function boundedLines(lines: Iterable<string>, maxCharacters: number): BoundedText {
  let text = "";
  let sourceCharacterCount = 0;
  let truncated = false;
  for (const rawLine of lines) {
    const line = inline(rawLine);
    if (line.length === 0) continue;
    const separator = sourceCharacterCount === 0 ? "" : "\n";
    sourceCharacterCount += separator.length + line.length;
    if (text.length >= maxCharacters) {
      truncated = true;
      continue;
    }
    const addition = `${text.length === 0 ? "" : "\n"}${line}`;
    const remaining = maxCharacters - text.length;
    if (addition.length <= remaining) text += addition;
    else {
      text += addition.slice(0, remaining);
      truncated = true;
    }
  }
  return { text, sourceCharacterCount, truncated };
}

function section(value: BoundedText): PromptContextSection {
  return {
    excerpt: value.text,
    characterCount: value.text.length,
    sourceCharacterCount: value.sourceCharacterCount,
    estimatedTokens: estimateTokens(value.text.length),
    truncated: value.truncated,
  };
}

function* memoryLines(context: ProjectContextRevision): Iterable<string> {
  yield "Project goals";
  for (const goal of context.projectGoals) yield `- ${goal}`;
  yield "Target audiences";
  for (const audience of context.targetAudiences) yield `- ${audience}`;
  yield "Brand voice";
  for (const voice of context.brandVoice) yield `- ${voice}`;
  yield "Semantic rationale";
  for (const entry of context.semanticRationale) {
    const sources = entry.sourceRefs.length === 0 ? "" : ` [sources: ${entry.sourceRefs.join(", ")}]`;
    yield `- ${entry.topic}: ${entry.rationale}${sources}`;
  }
  const policy = context.accessibilityPolicy;
  yield "Accessibility policy";
  yield `- contrast >= ${policy.minimumContrastRatio}:1; target >= ${policy.minimumTargetSizePx}px; keyboard ${policy.requireKeyboardNavigation ? "required" : "optional"}; reduced motion ${policy.respectReducedMotion ? "required" : "optional"}; alt text ${policy.requireAltText ? "required" : "optional"}`;
  yield "Forbidden patterns";
  for (const pattern of context.forbiddenPatterns) yield `- ${pattern}`;
}

function uiNodeSummary(node: UiNode): string {
  const details: string[] = [];
  if (node.type === "text") details.push(`text=${node.text}`);
  else if (node.type === "button") details.push(`label=${node.label}`);
  else if (node.type === "input") details.push(`placeholder=${node.placeholder}`);
  else if (node.type === "image") details.push(`alt=${node.alt}`);
  else if (node.type === "container") details.push(`layout=${node.layout}`);
  return `${node.id} (${node.type}; ${node.x},${node.y} ${node.width}x${node.height}${details.length === 0 ? "" : `; ${details.join("; ")}`})`;
}

function paintSummary(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    if (raw["kind"] === "linear" || raw["kind"] === "radial") {
      const stops = Array.isArray(raw["stops"])
        ? raw["stops"].map(stop => (stop && typeof stop === "object" && typeof (stop as Record<string, unknown>)["color"] === "string" ? (stop as Record<string, unknown>)["color"] : undefined)).filter(Boolean).join("->")
        : "";
      return `${raw["kind"]}-gradient(${stops})`;
    }
  }
  return undefined;
}

function* posterArtifactLines(document: NativeArtifactReferenceDocument): Iterable<string> {
  if (document.content === null || typeof document.content !== "object" || Array.isArray(document.content)) {
    throw new TypeError("Poster reference document requires a content object");
  }
  const content = document.content as Record<string, unknown>;
  const scene = content["scene"];
  if (scene === null || typeof scene !== "object" || Array.isArray(scene)) {
    throw new TypeError("Poster reference document requires content.scene");
  }
  const sceneRec = scene as Record<string, unknown>;
  const pageOrder = Array.isArray(sceneRec["pageOrder"]) ? sceneRec["pageOrder"].filter((id): id is string => typeof id === "string") : [];
  const pages = sceneRec["pages"] && typeof sceneRec["pages"] === "object" && !Array.isArray(sceneRec["pages"]) ? sceneRec["pages"] as Record<string, unknown> : {};
  const elements = sceneRec["elements"] && typeof sceneRec["elements"] === "object" && !Array.isArray(sceneRec["elements"]) ? sceneRec["elements"] as Record<string, unknown> : {};
  const assets = sceneRec["assets"] && typeof sceneRec["assets"] === "object" && !Array.isArray(sceneRec["assets"]) ? sceneRec["assets"] as Record<string, unknown> : {};
  const fonts = sceneRec["fonts"] && typeof sceneRec["fonts"] === "object" && !Array.isArray(sceneRec["fonts"]) ? Object.keys(sceneRec["fonts"] as object) : [];
  yield `Native Poster (schemaVersion=${String(sceneRec["schemaVersion"] ?? "unknown")}; pages=${pageOrder.length}; assets=${Object.keys(assets).length}; fonts=${fonts.join(", ") || "none"})`;
  for (const pageId of pageOrder) {
    const page = pages[pageId];
    if (!page || typeof page !== "object" || Array.isArray(page)) continue;
    const p = page as Record<string, unknown>;
    const size = p["size"] && typeof p["size"] === "object" ? p["size"] as Record<string, unknown> : undefined;
    const dims = size && typeof size["width"] === "number" && typeof size["height"] === "number" ? `${size["width"]}x${size["height"]}` : "default";
    const bg = paintSummary(p["background"]);
    yield `Page ${pageId}: ${typeof p["name"] === "string" ? p["name"] : pageId} (${dims}${bg ? `; bg=${bg}` : ""})`;
    const childIds = Array.isArray(p["childIds"]) ? p["childIds"].filter((id): id is string => typeof id === "string") : [];
    function* visit(ids: readonly string[]): Iterable<string> {
      for (const id of ids) {
        const el = elements[id];
        if (!el || typeof el !== "object" || Array.isArray(el)) continue;
        const e = el as Record<string, unknown>;
        if (e["hidden"] === true) continue;
        const type = String(e["type"] ?? "layer");
        const name = typeof e["name"] === "string" ? e["name"] : id;
        const w = typeof e["width"] === "number" ? Math.round(e["width"]) : undefined;
        const h = typeof e["height"] === "number" ? Math.round(e["height"]) : undefined;
        const box = w !== undefined && h !== undefined ? `; ${w}x${h}` : "";
        if (type === "text") {
          const text = typeof e["text"] === "string" ? e["text"] : "";
          const style = e["defaultStyle"] && typeof e["defaultStyle"] === "object" ? e["defaultStyle"] as Record<string, unknown> : e;
          const fontSize = typeof style["fontSize"] === "number" ? `${style["fontSize"]}px` : undefined;
          const fill = paintSummary(style["fill"]);
          yield `- ${id} (text "${name}"${box}${fontSize ? `; ${fontSize}` : ""}${fill ? `; fill=${fill}` : ""}): ${text}`;
        } else if (type === "shape" || type === "path") {
          const kind = typeof e["kind"] === "string" ? e["kind"] : type;
          const fill = paintSummary(e["fill"]);
          yield `- ${id} (${kind} "${name}"${box}${fill ? `; fill=${fill}` : ""})`;
        } else if (type === "image") {
          yield `- ${id} (image "${name}"${box}; asset=${String(e["assetId"] ?? "none")})`;
        } else if (type === "group") {
          yield `- ${id} (group "${name}"${box})`;
          const groupChildren = Array.isArray(e["childIds"]) ? e["childIds"].filter((cid): cid is string => typeof cid === "string") : [];
          yield* visit(groupChildren);
        }
      }
    }
    yield* visit(childIds);
  }
}

function* sceneArtifactLines(document: NativeArtifactReferenceDocument): Iterable<string> {
  if (document.content === null || typeof document.content !== "object" || Array.isArray(document.content)) {
    throw new TypeError("Scene reference document requires a content object");
  }
  const content = document.content as Record<string, unknown>;
  const scene = content["scene"];
  if (scene === null || typeof scene !== "object" || Array.isArray(scene)) {
    throw new TypeError("Scene reference document requires content.scene");
  }
  const sceneRec = scene as Record<string, unknown>;
  const nodes = sceneRec["nodes"] && typeof sceneRec["nodes"] === "object" && !Array.isArray(sceneRec["nodes"]) ? sceneRec["nodes"] as Record<string, unknown> : {};
  const materials = sceneRec["materials"] && typeof sceneRec["materials"] === "object" && !Array.isArray(sceneRec["materials"]) ? sceneRec["materials"] as Record<string, unknown> : {};
  const views = sceneRec["views"] && typeof sceneRec["views"] === "object" && !Array.isArray(sceneRec["views"]) ? Object.keys(sceneRec["views"] as object) : [];
  const space = content["space"] && typeof content["space"] === "object" && !Array.isArray(content["space"]) ? content["space"] as Record<string, unknown> : undefined;
  yield `Native 3D Scene (version=${String(content["version"] ?? 1)}; nodes=${Object.keys(nodes).length}; materials=${Object.keys(materials).length}; views=${views.join(", ") || "none"})`;
  if (space !== undefined) {
    const rooms = space["rooms"] && typeof space["rooms"] === "object" ? Object.values(space["rooms"] as Record<string, unknown>) : [];
    const roomNames = rooms.map(r => (r && typeof r === "object" && typeof (r as Record<string, unknown>)["name"] === "string" ? (r as Record<string, unknown>)["name"] : undefined)).filter(Boolean);
    if (roomNames.length > 0) yield `Space rooms: ${roomNames.join(", ")}`;
  }
  for (const [materialId, rawMat] of Object.entries(materials).slice(0, 16)) {
    if (!rawMat || typeof rawMat !== "object" || Array.isArray(rawMat)) continue;
    const m = rawMat as Record<string, unknown>;
    const name = typeof m["name"] === "string" ? m["name"] : materialId;
    const color = typeof m["baseColor"] === "string" ? m["baseColor"] : undefined;
    yield `Material ${name}${color ? ` (${color})` : ""}`;
  }
  for (const [nodeId, rawNode] of Object.entries(nodes)) {
    if (!rawNode || typeof rawNode !== "object" || Array.isArray(rawNode)) continue;
    const n = rawNode as Record<string, unknown>;
    if (n["visible"] === false) continue;
    const kind = String(n["kind"] ?? "node");
    const name = typeof n["name"] === "string" ? n["name"] : nodeId;
    const geom = n["geometry"] && typeof n["geometry"] === "object" ? n["geometry"] as Record<string, unknown> : undefined;
    const geomType = geom && typeof geom["type"] === "string" ? geom["type"] : undefined;
    const dims = geom && typeof geom["width"] === "number" && typeof geom["height"] === "number" && typeof geom["depth"] === "number"
      ? ` ${Number(geom["width"]).toFixed(2)}x${Number(geom["height"]).toFixed(2)}x${Number(geom["depth"]).toFixed(2)}m`
      : "";
    yield `- ${name} (${kind}${geomType ? `/${geomType}` : ""}${dims})`;
  }
}

function validatePromptReferenceDocument(document: PromptReferenceDocument): void {
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    throw new TypeError("Reference document must be an object");
  }
  if (document.kind === "poster" || document.kind === "scene") {
    if (document.schemaVersion !== 1 || typeof document.prototypeId !== "string" || !document.prototypeId.trim() || typeof document.name !== "string" || !document.name.trim()) {
      throw new TypeError("Native reference document requires schemaVersion 1, prototypeId, and name");
    }
    if (document.content === null || typeof document.content !== "object" || Array.isArray(document.content)) {
      throw new TypeError("Native reference document requires content");
    }
    const scene = (document.content as Record<string, unknown>)["scene"];
    if (scene === null || typeof scene !== "object" || Array.isArray(scene)) {
      throw new TypeError("Native reference document requires content.scene");
    }
    return;
  }
  validatePrototypeArtifactDocument(document);
}

function* artifactLines(document: PromptReferenceDocument): Iterable<string> {
  yield `Artifact ${document.name} (${document.kind})`;
  if (document.kind === "poster") {
    yield* posterArtifactLines(document);
    return;
  }
  if (document.kind === "scene") {
    yield* sceneArtifactLines(document);
    return;
  }
  if (document.kind === "html") {
    yield `Native HTML App; preset=${document.preset}; entrypoint=${document.entrypoint}; viewport=${document.defaultViewport.width}x${document.defaultViewport.height}`;
    yield `Canonical source files: ${document.files.map((file) => file.path).join(", ")}`;
    yield "This is a bounded source excerpt; consult the supplied full reference document for exact HTML, CSS and JavaScript.";
    for (const file of document.files) yield `FILE ${file.path}\n${file.content}`;
    return;
  }
  if (document.kind === "ui") {
    yield `Preset ${document.preset}`;
    for (const pageId of document.pageOrder) {
      const page = document.pages[pageId];
      if (page === undefined) continue;
      yield `Page ${page.id}: ${page.name} (${page.width}x${page.height})`;
      for (const nodeId of Object.keys(page.nodes).sort()) {
        const node = page.nodes[nodeId];
        if (node !== undefined) yield `- ${uiNodeSummary(node)}`;
      }
    }
    return;
  }
  if (document.kind === "diagram") {
    yield `Diagram type ${document.diagramType}`;
    for (const nodeId of document.nodeOrder) {
      const node = document.nodes[nodeId];
      if (node !== undefined) yield `- ${node.id} (${node.type}; ${node.x},${node.y} ${node.width}x${node.height}): ${node.label}`;
    }
    for (const edgeId of document.edgeOrder) {
      const edge = document.edges[edgeId];
      if (edge !== undefined) yield `- ${edge.id} (${edge.kind}): ${edge.sourceNodeId} -> ${edge.targetNodeId}${edge.label === undefined ? "" : `; ${edge.label}`}`;
    }
  }
}

export function buildPromptContextProjection(
  context: ProjectContextRevision,
  sources: readonly ArtifactReferenceSource[],
  designSystem?: ResolvedDesignSystemProjection,
): PromptContextProjection {
  if (designSystem !== undefined && designSystem.revisionId !== context.designSystemRevisionId) {
    throw new TypeError("Resolved design system must match the pinned Project context revision");
  }
  const resolvedDesignSystem = designSystem === undefined ? undefined : structuredClone(designSystem);
  if (sources.length > MAX_ARTIFACT_REFERENCE_PINS) {
    throw new TypeError(`artifactReferences must contain at most ${MAX_ARTIFACT_REFERENCE_PINS} sources`);
  }
  const pins = validateArtifactReferencePins(sources.map(({ label, boardElementId, artifactRevisionId }) => ({ label, boardElementId, artifactRevisionId })));
  const memoryValue = boundedLines(memoryLines(context), MAX_PROJECT_MEMORY_CHARACTERS);
  const projectMemory: ProjectMemoryPromptContext = {
    revisionId: context.id,
    revisionNumber: context.revisionNumber,
    ...section(memoryValue),
  };
  const artifactReferences = sources.map((source, index): ArtifactReferencePromptContext => {
    validatePromptReferenceDocument(source.document);
    const excerpt = boundedLines(artifactLines(source.document), MAX_ARTIFACT_REFERENCE_CHARACTERS);
    return { ...pins[index]!, ...section(excerpt) };
  });
  const blocks = [
    `PROJECT MEMORY @ revision ${context.id}\n${projectMemory.excerpt}`,
    ...(resolvedDesignSystem === undefined
      ? context.designSystemRevisionId === undefined ? [] : [`DESIGN SYSTEM @ revision ${context.designSystemRevisionId}: resource unavailable; use local tokens without claiming this revision.`]
      : [`RESOLVED DESIGN SYSTEM @ revision ${resolvedDesignSystem.revisionId}\n${JSON.stringify(resolvedDesignSystem.tokens)}${resolvedDesignSystem.omittedTokenNames.length === 0 ? "" : `\nUnsupported tokens omitted: ${resolvedDesignSystem.omittedTokenNames.join(", ")}`}`]),
    ...artifactReferences.map((reference) => `ARTIFACT REFERENCE @${reference.label} [element=${reference.boardElementId}; revision=${reference.artifactRevisionId}]\n${reference.excerpt}`),
  ];
  const completeText = blocks.join("\n\n");
  const text = completeText.slice(0, MAX_PROMPT_CONTEXT_CHARACTERS);
  const truncated = completeText.length > text.length
    || projectMemory.truncated
    || artifactReferences.some((reference) => reference.truncated);
  return {
    contextRevisionId: context.id,
    projectMemory,
    artifactReferences,
    text,
    characterCount: text.length,
    estimatedTokens: estimateTokens(text.length),
    truncated,
    ...(resolvedDesignSystem === undefined ? {} : { resolvedDesignSystem }),
  };
}
