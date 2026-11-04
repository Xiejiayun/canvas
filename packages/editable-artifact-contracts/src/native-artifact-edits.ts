import { applyOperations as applyPosterOperations, collectResourceEntries, pageElementIds, type PosterOperation } from "@societas/poster-core";
import { applyOperations as applySceneOperations, assertEditable, descendantsOf, evaluateSceneGeometry, resolveComponentParts, resolveNodeGeometry, worldMatrix, type SceneOperation } from "@societas/scene-core";
import { createSourcePolicy, sourceConsumers, sourceRecords } from "./scene-source-policy.js";
import { ArtifactValidationError, collectArtifactResourceRefs, plainRecord, validateEditableArtifactDocument } from "./registry.js";
import { parseArtifactResourceBindings, type ArtifactResourceBinding, type NativeArtifactDocument } from "./artifact-resources.js";
import type { PlacementMutationTarget } from "./placement-mutations.js";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";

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
export function validateScopedNativeArtifactEdit(base: NativeArtifactDocument, edited: NativeArtifactDocument, rawScope: unknown, options: { admittedResources?: readonly ArtifactResourceRef[] } = {}): NativeArtifactDocument {
  validateEditableArtifactDocument(base); validateEditableArtifactDocument(edited);
  const scope = parseNativeArtifactEditScope(rawScope);
  if (edited.kind !== base.kind || edited.prototypeId !== base.prototypeId || edited.createdAt !== base.createdAt) fail("nativeEdit", "artifact identity must remain fixed");
  const knownRefs = collectArtifactResourceRefs(base);
  if (collectArtifactResourceRefs(edited).some(ref => ![...knownRefs, ...(options.admittedResources ?? [])].some(known => same(known, ref)))) fail("nativeEdit.resources", "AI edits may use only pinned media or resources admitted by the trusted compiler");
  if (base.kind === "scene" && edited.kind === "scene") for (const [assetId, asset] of Object.entries(base.content.scene.assets)) {
    if (Object.hasOwn(edited.content.scene.assets, assetId) && !same(asset, edited.content.scene.assets[assetId])) fail("nativeEdit.resources", "AI edits cannot replace existing asset metadata");
  }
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
    if (base.content.version !== edited.content.version) fail("nativeEdit.scene", "a selection cannot migrate the Scene format");
    for (const selected of scope.objectIds) {
      if (!Object.hasOwn(before.nodes, selected)) fail("editScope.objectIds", "selection contains a missing node");
      descendantsOf(base.content, selected).forEach(item => allowed.add(item));
    }
    // New content belongs to a selection only when its full parent chain ends
    // inside the original selected subtree. Newly invented roots grant no scope.
    let grew = true;
    while (grew) {
      grew = false;
      for (const [nodeId, node] of Object.entries(after.nodes)) if (!Object.hasOwn(before.nodes, nodeId) && !allowed.has(nodeId) && node.parentId !== null && allowed.has(node.parentId)) {
        if (Object.hasOwn(before.nodes, node.parentId)) assertEditable(base.content, node.parentId);
        allowed.add(nodeId); grew = true;
      }
    }
    const beforeEvaluation = base.content.version === 1 ? undefined : evaluateSceneGeometry(base.content), afterEvaluation = edited.content.version === 1 ? undefined : evaluateSceneGeometry(edited.content);
    for (const source of ["parameters", "sketches", "components", "frames", "joints", "materials"] as const) {
      const a = sourceRecords(base.content, source), b = sourceRecords(edited.content, source);
      for (const sourceId of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (same(a[sourceId], b[sourceId])) continue;
        const previous = sourceConsumers(base.content, source, sourceId), next = sourceConsumers(edited.content, source, sourceId);
        if (Object.hasOwn(a, sourceId) && previous.length === 0 || Object.hasOwn(b, sourceId) && next.length === 0
          || [...previous, ...next].some(id => !allowed.has(id))) fail("nativeEdit.scene", "an edit changed an unselected or unconsumed shared Scene source");
        previous.forEach(id => assertEditable(base.content, id));
      }
    }
    if ("sketchConstraints" in before && "sketchConstraints" in after) for (const sketchId of new Set([...Object.keys(before.sketchConstraints), ...Object.keys(after.sketchConstraints)])) {
      if (same(before.sketchConstraints[sketchId], after.sketchConstraints[sketchId])) continue;
      const consumers = [...sourceConsumers(base.content, "sketches", sketchId), ...sourceConsumers(edited.content, "sketches", sketchId)];
      if (!consumers.length || consumers.some(id => !allowed.has(id))) fail("nativeEdit.scene", "an edit changed unselected sketch constraints");
      sourceConsumers(base.content, "sketches", sketchId).forEach(id => assertEditable(base.content, id));
    }
    for (const nodeId of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
      if (allowed.has(nodeId)) {
        if (!same(before.nodes[nodeId], after.nodes[nodeId]) && before.nodes[nodeId] !== undefined) assertEditable(base.content, nodeId);
        if (before.nodes[nodeId]?.locked && after.nodes[nodeId]?.locked === false) fail("nativeEdit.nodes", "AI edits cannot unlock protected objects");
        continue;
      }
      const a = before.nodes[nodeId], b = after.nodes[nodeId];
      if (!same(a, b) || (a !== undefined && b !== undefined && (!same(Array.from(worldMatrix(base.content, nodeId, beforeEvaluation?.assembly)), Array.from(worldMatrix(edited.content, nodeId, afterEvaluation?.assembly)))
        || !same("materialId" in a ? before.materials[a.materialId] : undefined, "materialId" in b ? after.materials[b.materialId] : undefined)
        || !same(resolveNodeGeometry(base.content, nodeId, beforeEvaluation), resolveNodeGeometry(edited.content, nodeId, afterEvaluation))
        || !same(a.kind === "component-instance" ? resolveComponentParts(base.content, nodeId, beforeEvaluation) : undefined, b.kind === "component-instance" ? resolveComponentParts(edited.content, nodeId, afterEvaluation) : undefined)))) fail("nativeEdit.nodes", "an edit changed an unselected node, ancestor, shared material or dependent geometry");
    }
    for (const field of ["environment", "views", "unit", "upAxis"] as const) if (!same(before[field], after[field])) fail("nativeEdit.scene", "a selection edit changed shared Scene state");
    for (const [assetId, asset] of Object.entries(before.assets)) if (!same(asset, after.assets[assetId])) fail("nativeEdit.scene", "a selection edit changed an existing Scene asset");
    for (const [assetId, asset] of Object.entries(after.assets)) if (!Object.hasOwn(before.assets, assetId)) {
      if (!(options.admittedResources ?? []).some(ref => same(ref, asset.blob))
        || !Object.entries(after.nodes).some(([nodeId, node]) => node.kind === "asset-instance" && node.assetId === assetId && allowed.has(nodeId))) fail("nativeEdit.scene", "a selection edit added an unadmitted or unselected Scene asset");
    }
    if ("clearanceZones" in before && "clearanceZones" in after && !same(before.clearanceZones, after.clearanceZones)) fail("nativeEdit.scene", "a selection edit changed shared Scene state");
    if ("fixedInstances" in before && "fixedInstances" in after && [...new Set([...before.fixedInstances, ...after.fixedInstances])].some(id => !allowed.has(id) && before.fixedInstances.includes(id) !== after.fixedInstances.includes(id))) fail("nativeEdit.scene", "an edit changed an unselected assembly anchor");
    const retiredSources = { retiredNodeIds: "nodes", retiredParameterIds: "parameters", retiredSketchIds: "sketches", retiredComponentIds: "components", retiredFrameIds: "componentFrames", retiredJointIds: "joints" };
    for (const [retiredField, sourceField] of Object.entries(retiredSources)) {
      const a = before as unknown as Record<string, unknown>, b = after as unknown as Record<string, unknown>;
      const initial = a[retiredField] as string[] | undefined, final = b[retiredField] as string[] | undefined;
      if (initial === undefined && final === undefined) continue;
      const initialSources = a[sourceField] as Record<string, unknown>, finalSources = b[sourceField] as Record<string, unknown>;
      if (!initial || !final || initial.some(id => !final.includes(id)) || final.some(id => !initial.includes(id) && (!Object.hasOwn(initialSources, id) || Object.hasOwn(finalSources, id)))) fail("nativeEdit.scene", "a scoped edit changed unrelated retired identities");
    }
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
  } else {
    const allowed = scope.scope === "document" ? null : new Set(scope.objectIds.flatMap(id => descendantsOf(base.content, id)));
    const policy = createSourcePolicy(base.content, allowed);
    const content = applySceneOperations(base.content, rawOperations as SceneOperation[], policy).document;
    policy.finish(content);
    edited = { ...base, updatedAt: now, content };
  }
  return validateScopedNativeArtifactEdit(base, edited, scope);
}
