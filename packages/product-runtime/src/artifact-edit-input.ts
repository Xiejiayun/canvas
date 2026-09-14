import { validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";
import type { PrototypeGenerationInput } from "./prototype-generation-provider.js";

export type ArtifactEditInput = NonNullable<PrototypeGenerationInput["artifactEdit"]>;

/** Validate document and scope before sending local document contents to a model. */
export function parseArtifactEditInput(value: unknown, prototypeId: string, kind: string): ArtifactEditInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Artifact edit must be an object.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["document", "scope", "pageId", "semanticObjectIds"].includes(key))) throw new TypeError("Artifact edit contains an unsupported field.");
  const { document, scope, pageId, semanticObjectIds } = input;
  try { validatePrototypeArtifactDocument(document); }
  catch { throw new TypeError("Artifact edit document is invalid."); }
  if (document.kind === "blank") throw new TypeError("Blank artifacts do not support semantic edits.");
  if (document.prototypeId !== prototypeId || (document.kind === "ui" || document.kind === "html" ? document.preset !== kind : kind !== "diagram" && document.diagramType !== kind)) throw new TypeError("Artifact edit identity or kind does not match the request.");
  if (scope !== "prototype" && scope !== "page" && scope !== "selection") throw new TypeError("Artifact edit scope is invalid.");
  if (!Array.isArray(semanticObjectIds) || semanticObjectIds.some((id) => typeof id !== "string" || id === "") || new Set(semanticObjectIds).size !== semanticObjectIds.length) throw new TypeError("Artifact edit selection is invalid.");
  if (document.kind === "html") {
    if (scope !== "prototype" || pageId !== undefined || semanticObjectIds.length > 0) throw new TypeError("HTML Apps support whole-App source edits, not page or node selection scopes.");
    return structuredClone({ document, scope, semanticObjectIds: [] });
  }
  if (pageId !== undefined && (typeof pageId !== "string" || document.kind !== "ui" || !Object.hasOwn(document.pages, pageId))) throw new TypeError("Artifact edit page must exist in the document.");
  if (document.kind === "diagram" && scope === "page") throw new TypeError("Diagram edits do not have page scope.");
  if (document.kind === "ui" && scope !== "prototype" && pageId === undefined) throw new TypeError("Scoped UI edit requires an existing page ID.");
  if (scope === "selection") {
    const nodes = document.kind === "diagram" ? document.nodes : document.pages[pageId as string]!.nodes;
    if (semanticObjectIds.length === 0 || semanticObjectIds.some((id: string) => !Object.hasOwn(nodes, id))) throw new TypeError("Scoped edit requires existing selected objects.");
  }
  return structuredClone({ document, scope, ...(pageId === undefined ? {} : { pageId: pageId as string }), semanticObjectIds: semanticObjectIds as string[] });
}
