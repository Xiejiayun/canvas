import { applyOperations as applyPosterOperations, collectResourceEntries, pageElementIds, type PosterOperation } from "@societas/poster-core";
import { applyOperations as applySceneOperations, descendantsOf, worldMatrix, type SceneOperation } from "@societas/scene-core";
import { ArtifactValidationError, collectArtifactResourceRefs, plainRecord, validateEditableArtifactDocument } from "./registry.js";
import { parseArtifactResourceBindings, type ArtifactResourceBinding, type NativeArtifactDocument } from "./artifact-resources.js";
import type { PlacementMutationTarget } from "./placement-mutations.js";

export interface NativeArtifactEditScope { scope: "document" | "page" | "selection"; pageId: string; objectIds: string[] }
export interface NativeArtifactCandidatePayload {
  schemaVersion: 1;
  target: PlacementMutationTarget;
  editScope: NativeArtifactEditScope;
  document: NativeArtifactDocument;
  resources: ArtifactResourceBinding[];
}
function fail(path: string, message: string): never { throw new ArtifactValidationError(path, message); }
function canonical(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
function same(left: unknown, right: unknown): boolean { return canonical(left) === canonical(right); }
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
export function parseNativeArtifactCandidatePayload(raw: unknown): NativeArtifactCandidatePayload {
  const value = closed(raw, ["schemaVersion", "target", "editScope", "document", "resources"], "nativeCandidate");
  if (value["schemaVersion"] !== 1) fail("nativeCandidate.schemaVersion", "must be 1");
  const target = closed(value["target"], ["placementId", "artifactId", "revisionId", "elementRevision"], "nativeCandidate.target");
  for (const key of ["placementId", "artifactId", "revisionId"]) id(target[key], `nativeCandidate.target.${key}`);
  if (!Number.isSafeInteger(target["elementRevision"]) || Number(target["elementRevision"]) < 1) fail("nativeCandidate.target.elementRevision", "must be a positive revision");
  validateEditableArtifactDocument(value["document"]);
  const document = value["document"];
  if ((document.kind !== "poster" && document.kind !== "scene") || document.prototypeId !== target["artifactId"]) fail("nativeCandidate.document", "must match the target native artifact");
  const resources = parseArtifactResourceBindings(value["resources"]), refs = collectArtifactResourceRefs(document);
  if (resources.length !== refs.length || refs.some(ref => !resources.some(binding => binding.hash === ref.hash))) fail("nativeCandidate.resources", "must exactly cover native resource hashes");
  return { schemaVersion: 1, target: structuredClone(target) as unknown as PlacementMutationTarget, editScope: parseNativeArtifactEditScope(value["editScope"]), document: structuredClone(document), resources };
}

/** Enforces the actual document write set, including shared materials and ancestor transforms. */
export function validateScopedNativeArtifactEdit(base: NativeArtifactDocument, edited: NativeArtifactDocument, rawScope: unknown): NativeArtifactDocument {
  validateEditableArtifactDocument(base); validateEditableArtifactDocument(edited);
  const scope = parseNativeArtifactEditScope(rawScope);
  if (edited.kind !== base.kind || edited.prototypeId !== base.prototypeId || edited.createdAt !== base.createdAt) fail("nativeEdit", "artifact identity must remain fixed");
  const knownRefs = collectArtifactResourceRefs(base);
  if (collectArtifactResourceRefs(edited).some(ref => !knownRefs.some(known => same(known, ref)))) fail("nativeEdit.resources", "AI edits may use only the pinned revision's admitted media");
  if (base.kind === "poster" && edited.kind === "poster") {
    // A model edits the artwork, not the recorded origin of an admitted image.
    // Origins disappear only when their resource is removed from the document.
    const remainingOrigins = Object.fromEntries(Object.entries(base.resourceOrigins ?? {}).filter(([assetId]) => Object.hasOwn(edited.content.resources, assetId)));
    if (!same(remainingOrigins, edited.resourceOrigins ?? {})) fail("nativeEdit.resourceOrigins", "AI edits must preserve the origins of retained media");
  }
  if (scope.scope === "document") return structuredClone(edited);
  if (edited.name !== base.name) fail("nativeEdit.name", "scoped edits cannot rename the whole document");
  if (base.kind === "poster" && edited.kind === "poster") {
    const before = base.content.scene, after = edited.content.scene;
    if (scope.pageId === "" || !Object.hasOwn(before.pages, scope.pageId)) fail("editScope.pageId", "Poster scope requires an existing page");
    const pageIds = pageElementIds(before, scope.pageId), allowed = new Set(scope.scope === "page" ? [...pageIds, ...(Object.hasOwn(after.pages, scope.pageId) ? pageElementIds(after, scope.pageId) : [])] : scope.objectIds);
    for (const selected of scope.objectIds) {
      if (!pageIds.includes(selected)) fail("editScope.objectIds", "selection must belong to the pinned Poster page");
      const visit = (itemId: string) => { allowed.add(itemId); const element = before.elements[itemId]; if (element?.type === "group") element.childIds.forEach(visit); };
      visit(selected);
    }
    for (const key of new Set([...Object.keys(before.elements), ...Object.keys(after.elements)])) if (!allowed.has(key) && !same(before.elements[key], after.elements[key])) fail("nativeEdit.elements", "an edit changed an unselected layer");
    for (const pageId of new Set([...Object.keys(before.pages), ...Object.keys(after.pages)])) if ((scope.scope !== "page" || pageId !== scope.pageId) && !same(before.pages[pageId], after.pages[pageId])) fail("nativeEdit.pages", "an edit changed an unselected page or selection topology");
    const without = (scene: typeof before) => Object.fromEntries(Object.entries(scene).filter(([key]) => key !== "elements" && key !== "pages"));
    if (!same(without(before), without(after))) fail("nativeEdit", "a scoped edit changed shared Poster state");
  } else if (base.kind === "scene" && edited.kind === "scene") {
    if (scope.scope !== "selection" || scope.pageId !== "") fail("editScope", "Scene supports document or node selection scope");
    const before = base.content.scene, after = edited.content.scene, allowed = new Set<string>();
    for (const selected of scope.objectIds) {
      if (!Object.hasOwn(before.nodes, selected)) fail("editScope.objectIds", "selection contains a missing node");
      descendantsOf(base.content, selected).forEach(item => allowed.add(item));
    }
    for (const nodeId of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
      if (allowed.has(nodeId)) continue;
      const a = before.nodes[nodeId], b = after.nodes[nodeId];
      if (!same(a, b) || (a !== undefined && b !== undefined && (!same(worldMatrix(base.content, nodeId), worldMatrix(edited.content, nodeId))
        || !same(a.kind === "primitive" ? before.materials[a.materialId] : undefined, b.kind === "primitive" ? after.materials[b.materialId] : undefined)))) fail("nativeEdit.nodes", "an edit changed an unselected node, ancestor or shared material");
    }
    for (const field of ["environment", "views", "assets", "unit", "upAxis"] as const) if (!same(before[field], after[field])) fail("nativeEdit.scene", "a selection edit changed shared Scene state");
  }
  return structuredClone(edited);
}

/** Model output is a domain operation batch, never an authoritative document replacement. */
export function applyNativeArtifactEditOperations(base: NativeArtifactDocument, rawOperations: unknown, scope: NativeArtifactEditScope, now: string): NativeArtifactDocument {
  if (!Array.isArray(rawOperations) || rawOperations.length === 0 || rawOperations.length > 128) fail("operations", "requires 1–128 domain operations");
  let edited: NativeArtifactDocument;
  if (base.kind === "poster") {
    const scene = applyPosterOperations(base.content.scene, rawOperations as PosterOperation[]);
    const resources = Object.fromEntries(collectResourceEntries(scene).map(entry => {
      const resource = base.content.resources[entry.id];
      if (resource === undefined) fail("nativeEdit.resources", "an edit introduced media outside the pinned revision");
      return [entry.id, resource];
    }));
    edited = { ...base, updatedAt: now, content: { ...base.content, scene, resources },
      ...(base.resourceOrigins === undefined ? {} : { resourceOrigins: Object.fromEntries(Object.entries(base.resourceOrigins).filter(([assetId]) => Object.hasOwn(resources, assetId))) }) };
  } else edited = { ...base, updatedAt: now, content: applySceneOperations(base.content, rawOperations as SceneOperation[]).document };
  return validateScopedNativeArtifactEdit(base, edited, scope);
}
