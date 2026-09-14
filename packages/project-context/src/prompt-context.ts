import {
  validatePrototypeArtifactDocument,
  type PrototypeArtifactDocument,
  type UiNode,
} from "@societas/prototype-artifacts";

import type { ProjectContextRevision } from "./types.js";

export const MAX_ARTIFACT_REFERENCE_PINS = 4;
export const MAX_PROMPT_CONTEXT_CHARACTERS = 12_000;
export const MAX_PROJECT_MEMORY_CHARACTERS = 4_000;
export const MAX_ARTIFACT_REFERENCE_CHARACTERS = 1_800;

export interface ArtifactReferencePin {
  label: string;
  boardElementId: string;
  artifactRevisionId: string;
}

export interface ArtifactReferenceSource extends ArtifactReferencePin {
  document: PrototypeArtifactDocument;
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

function* artifactLines(document: PrototypeArtifactDocument): Iterable<string> {
  yield `Artifact ${document.name} (${document.kind})`;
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

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function pinString(value: unknown, path: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new TypeError(`${path} must be a non-empty string with at most ${maxLength} characters`);
  }
  return value.trim();
}

export function validateArtifactReferencePins(value: unknown): ArtifactReferencePin[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ARTIFACT_REFERENCE_PINS) {
    throw new TypeError(`artifactReferences must contain at most ${MAX_ARTIFACT_REFERENCE_PINS} pins`);
  }
  const pins = value.map((item, index): ArtifactReferencePin => {
    const input = record(item, `artifactReferences[${index}]`);
    const allowed = new Set(["label", "boardElementId", "artifactRevisionId"]);
    const unexpected = Object.keys(input).find((key) => !allowed.has(key));
    if (unexpected !== undefined) throw new TypeError(`artifactReferences[${index}].${unexpected} is not allowed`);
    return {
      label: pinString(input["label"], `artifactReferences[${index}].label`, 100),
      boardElementId: pinString(input["boardElementId"], `artifactReferences[${index}].boardElementId`, 240),
      artifactRevisionId: pinString(input["artifactRevisionId"], `artifactReferences[${index}].artifactRevisionId`, 240),
    };
  });
  const elementIds = pins.map((pin) => pin.boardElementId);
  if (new Set(elementIds).size !== elementIds.length) throw new TypeError("artifactReferences must not repeat a Board element");
  return pins;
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
    validatePrototypeArtifactDocument(source.document);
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
