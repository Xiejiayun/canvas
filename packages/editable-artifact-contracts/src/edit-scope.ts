import type { NativeArtifactEditScope } from "./native-artifact-edits.js";
import type { NativeArtifactDocument } from "./resource-bindings.js";
import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

function fail(path: string, message: string): never { throw new ArtifactValidationError(path, message); }
function closed(value: unknown, keys: string[], path: string): Record<string, unknown> {
  const record = plainRecord(value, path);
  if (Object.keys(record).sort().join(",") !== keys.sort().join(",")) fail(path, "has missing or unexpected fields");
  return record;
}
function id(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 240) fail(path, "requires a bounded non-empty identity");
}

export function parseNativeArtifactEditScope(raw: unknown): NativeArtifactEditScope {
  const value = closed(raw, ["scope", "pageId", "objectIds"], "editScope");
  if (!["document", "page", "selection"].includes(String(value["scope"])) || typeof value["pageId"] !== "string" || value["pageId"].length > 240) fail("editScope", "scope or page identity is invalid");
  const ids = value["objectIds"];
  if (!Array.isArray(ids) || ids.length > 128 || new Set(ids).size !== ids.length) fail("editScope.objectIds", "requires unique bounded identities");
  ids.forEach(item => id(item, "editScope.objectIds"));
  if ((value["scope"] === "selection") !== (ids.length > 0) || (value["scope"] === "document" && value["pageId"] !== "")) fail("editScope", "selection identities must match the declared scope");
  if (value["scope"] === "page" && value["pageId"] === "") fail("editScope.pageId", "a page scope requires one page");
  return structuredClone(value) as unknown as NativeArtifactEditScope;
}

/** Browser-safe scope validator for an already-loaded native document (no poster-core / scene-core imports). */
export function validateNativeEditScopeForDocument(document: NativeArtifactDocument, rawScope: unknown): NativeArtifactEditScope {
  const scope = parseNativeArtifactEditScope(rawScope);
  if (scope.scope === "document") return scope;
  if (document.kind === "poster") {
    const scene = document.content.scene;
    if (scope.pageId === "" || !Object.hasOwn(scene.pages, scope.pageId)) fail("editScope.pageId", "Poster scope requires an existing page");
    const page = scene.pages[scope.pageId]!;
    const pageIds = new Set<string>();
    const visit = (itemId: string) => {
      if (pageIds.has(itemId)) return;
      pageIds.add(itemId);
      const element = scene.elements[itemId];
      if (element?.type === "group") element.childIds.forEach(visit);
    };
    page.childIds.forEach(visit);
    for (const selected of scope.objectIds) {
      if (!pageIds.has(selected)) fail("editScope.objectIds", "selection must belong to the pinned Poster page");
    }
  } else if (document.kind === "scene") {
    if (scope.scope !== "selection" || scope.pageId !== "") fail("editScope", "Scene supports document or node selection scope");
    const nodes = document.content.scene.nodes;
    for (const selected of scope.objectIds) {
      if (!Object.hasOwn(nodes, selected)) fail("editScope.objectIds", "selection contains a missing node");
    }
  }
  return scope;
}
