import type { CanvasDesktopBridge } from "./desktop-runtime";
import type { Prototype } from "./model";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { parseArtifactResourceBindings } from "@societas/editable-artifact-contracts/browser";
import { validateArtifactResourceRef } from "@societas/blob-store-contracts";
import type { LocalGeneratedArtifactResources } from "../../../desktop/src/shared/artifact-storage";

/** Generated native content must pass the same SQLite mutation boundary as manual creation. */
export async function persistDesktopNativeGeneration(bridge: CanvasDesktopBridge, sessionId: string, prototype: Prototype, generated: LocalGeneratedArtifactResources = {}): Promise<{ prototype: Prototype; boardId: string; boardRevision: number }> {
  if (prototype.kind !== "poster" && prototype.kind !== "scene") throw new Error("Expected a native generated document.");
  if (bridge.artifacts === undefined) throw new Error("Update Canvas Desktop to save native generated documents.");
  const { collectArtifactResourceRefs } = await import("@societas/editable-artifact-contracts");
  const refs = collectArtifactResourceRefs(prototype.document), receipts = generated.generatedResources ?? [];
  if ((refs.length > 0 && generated.resourceSessionId !== sessionId) || (generated.resourceSessionId !== undefined && generated.resourceSessionId !== sessionId)) throw new Error("Generated resources belong to a different local Canvas session.");
  if (receipts.length !== refs.length || new Set(receipts.map(item => item.resource.hash)).size !== refs.length) throw new Error("Generated resource receipts must exactly cover the saved document.");
  const resources = parseArtifactResourceBindings(receipts.map(item => {
    validateArtifactResourceRef(item.resource);
    const ref = refs.find(ref => ref.hash === item.resource.hash);
    if (ref === undefined || ref.mediaType !== item.resource.mediaType || ref.sizeBytes !== item.resource.sizeBytes || item.binding.hash !== ref.hash || item.binding.source.kind !== "upload") throw new Error("Generated resource receipt does not match the saved document.");
    return item.binding;
  }));
  const saved = await bridge.artifacts.mutate({ sessionId, mutation: { operation: "create", mutationId: `generation:${prototype.artifactId}`, clientTimestamp: prototype.document.createdAt,
    document: prototype.document, resources, placement: { placementId: prototype.id, x: prototype.x, y: prototype.y, width: prototype.width, height: prototype.height } } });
  if (saved.placement === null || saved.revision === undefined) throw new Error("Generated native document was not saved.");
  const session = await bridge.sessions.read(sessionId);
  if (session?.snapshot.boardId === undefined) throw new Error("Generated native document has no saved Canvas.");
  const placement = saved.placement;
  const projected = prototypeFromRevisionResponse(saved.revision);
  return { prototype: { ...prototype, ...projected, id: placement.id, boardElementId: placement.id, elementRevision: placement.elementRevision,
    x: placement.transform.x, y: placement.transform.y, artifactHeadRevisionId: saved.revision.revisionId }, boardId: session.snapshot.boardId, boardRevision: saved.boardRevision };
}
