import type { CanvasDesktopBridge } from "./desktop-runtime";
import type { Prototype } from "./model";
import { prototypeFromRevisionResponse } from "./product-adapter";

/** Generated native content must pass the same SQLite mutation boundary as manual creation. */
export async function persistDesktopNativeGeneration(bridge: CanvasDesktopBridge, sessionId: string, prototype: Prototype): Promise<{ prototype: Prototype; boardId: string; boardRevision: number }> {
  if (prototype.kind !== "poster" && prototype.kind !== "scene") throw new Error("Expected a native generated document.");
  if (bridge.artifacts === undefined) throw new Error("Update Canvas Desktop to save native generated documents.");
  const saved = await bridge.artifacts.mutate({ sessionId, mutation: { operation: "create", mutationId: `generation:${prototype.artifactId}`, clientTimestamp: prototype.document.createdAt,
    document: prototype.document, resources: [], placement: { placementId: prototype.id, x: prototype.x, y: prototype.y, width: prototype.width, height: prototype.height } } });
  if (saved.placement === null || saved.revision === undefined) throw new Error("Generated native document was not saved.");
  const session = await bridge.sessions.read(sessionId);
  if (session?.snapshot.boardId === undefined) throw new Error("Generated native document has no saved Canvas.");
  const placement = saved.placement;
  const projected = prototypeFromRevisionResponse(saved.revision);
  return { prototype: { ...prototype, ...projected, id: placement.id, boardElementId: placement.id, elementRevision: placement.elementRevision,
    x: placement.transform.x, y: placement.transform.y, artifactHeadRevisionId: saved.revision.revisionId }, boardId: session.snapshot.boardId, boardRevision: saved.boardRevision };
}
