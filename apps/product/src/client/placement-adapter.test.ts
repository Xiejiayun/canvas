import { describe, expect, it, vi } from "vitest";
import { createHttpProductAdapter, prototypeDocumentForContext, workspaceSnapshotFromBody } from "./product-adapter";

const createdAt = "2026-10-30T00:00:00.000Z";
const document = { schemaVersion: 1, kind: "html", prototypeId: "X", name: "Shared App", preset: "web", defaultViewport: { width: 500, height: 400 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body><h1>Shared content</h1></body></html>" }], createdAt, updatedAt: createdAt };
const r1 = { artifactId: "X", projectId: "project", revisionId: "r1", revisionNumber: 1, status: "kept", document, contentHash: "a".repeat(64), createdBy: "human", createdAt };
const r2 = { ...r1, revisionId: "r2", revisionNumber: 2, parentRevisionId: "r1" };
const r3 = { ...r2, revisionId: "r3", revisionNumber: 3, parentRevisionId: "r2" };
function workspace() {
  return { boardId: "board", board: { boardRevision: 7, contextRevisionId: "context" }, frames: [{ elementId: "frame", name: "Frame", transform: { x: 100, y: 100 }, width: 600, height: 500, childElementIds: ["A"] }], prototypes: ["A", "B", "C"].map((elementId) => ({ elementId, elementRevision: 2, artifactHeadRevisionId: "r2", transform: { x: 20, y: 30 }, width: 500, height: 400, ...(elementId === "A" ? { parentId: "frame" } : {}), revision: elementId === "B" ? r2 : r1 })) };
}
function response(body: unknown) { return { ok: true, status: 200, json: async () => structuredClone(body) }; }
function element(id = "B") { return { id, artifactId: "X", artifactRevisionId: "r3", elementRevision: 3, transform: { x: 20, y: 30 }, width: 500, height: 400 }; }

describe("placement HTTP adapter", () => {
  it("loads three instances without collapsing pins or changing document identity", () => {
    const snapshot = workspaceSnapshotFromBody(workspace(), "project");
    expect(snapshot.prototypes.map((prototype) => [prototype.id, prototype.artifactId, prototype.artifactRevisionId, prototype.elementRevision])).toEqual([["A", "X", "r1", 2], ["B", "X", "r2", 2], ["C", "X", "r1", 2]]);
    expect(snapshot.prototypes[0]?.frameId).toBe("frame");
    expect(snapshot.prototypes.map((prototype) => prototypeDocumentForContext(prototype).prototypeId)).toEqual(["X", "X", "X"]);
    const malformed = workspace();
    malformed.prototypes[1]!.elementId = "A";
    expect(() => workspaceSnapshotFromBody(malformed, "project")).toThrow("unique Board element");
  });

  it("sends an explicit placement save and binds its returned content to the same placement", async () => {
    const fetcher = vi.fn(async (_input: string, init?: RequestInit) => {
      if (init?.method !== "POST") return response(workspace());
      const mutation = JSON.parse(String(init.body));
      return response({ schemaVersion: 1, operation: "save", mutationId: mutation.mutationId, boardRevision: 8, placement: element(), revision: r3 });
    });
    const adapter = createHttpProductAdapter({ projectId: "project", boardId: "board", fetch: fetcher, now: () => createdAt });
    const snapshot = await adapter.loadWorkspace();
    const saved = await adapter.saveDraft(snapshot.prototypes[1]!);
    expect(fetcher.mock.calls[1]?.[0]).toBe("/api/projects/project/placement-mutations?boardId=board");
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({ operation: "save", clientTimestamp: createdAt, target: { placementId: "B", artifactId: "X", revisionId: "r2", elementRevision: 2 }, expectedHeadRevisionId: "r2", document: { prototypeId: "X" } });
    expect(saved).toMatchObject({ boardRevision: 8, prototype: { id: "B", artifactId: "X", boardElementId: "B", artifactRevisionId: "r3", artifactHeadRevisionId: "r3", elementRevision: 3 } });
    expect(snapshot.prototypes.map((prototype) => prototype.artifactRevisionId)).toEqual(["r1", "r2", "r1"]);
    await expect(adapter.saveDraft(snapshot.prototypes[0]!)).rejects.toThrow("pinned to history");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["placement", "artifact", "pin", "elementRevision"] as const)("rejects a save response with a mismatched %s", async (fault) => {
    const fetcher = async (_input: string, init?: RequestInit) => {
      const mutation = JSON.parse(String(init?.body));
      const placed: Record<string, unknown> = element();
      if (fault === "placement") placed["id"] = "C";
      if (fault === "artifact") placed["artifactId"] = "other";
      if (fault === "pin") placed["artifactRevisionId"] = "r1";
      if (fault === "elementRevision") delete placed["elementRevision"];
      return response({ schemaVersion: 1, operation: "save", mutationId: mutation.mutationId, boardRevision: 8, placement: placed, revision: r3 });
    };
    const adapter = createHttpProductAdapter({ projectId: "project", boardId: "board", fetch: fetcher });
    await expect(adapter.saveDraft(workspaceSnapshotFromBody(workspace(), "project").prototypes[1]!)).rejects.toThrow("different placement save target");
  });

  it("restores only the selected placement while retaining its siblings' pins", async () => {
    const restored = { ...r3, restoredFromRevisionId: "r1" };
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.includes("/revisions")) return response({ schemaVersion: 1, artifact: { artifactId: "X", projectId: "project", kind: "html", currentRevisionId: "r3", createdBy: "human", createdAt }, revisions: [r1, r2, restored] });
      const mutation = JSON.parse(String(init?.body));
      return response({ schemaVersion: 1, operation: "restore", mutationId: mutation.mutationId, boardRevision: 8, placement: element(), revision: restored });
    });
    const adapter = createHttpProductAdapter({ projectId: "project", boardId: "board", fetch: fetcher });
    const result = await adapter.restoreArtifactRevision("X", "r1", "r2", workspaceSnapshotFromBody(workspace(), "project"), "B");
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ operation: "restore", target: { placementId: "B", artifactId: "X", revisionId: "r2", elementRevision: 2 }, sourceRevisionId: "r1", expectedHeadRevisionId: "r2" });
    expect(result.workspace.prototypes.map((prototype) => [prototype.id, prototype.artifactRevisionId])).toEqual([["A", "r1"], ["B", "r3"], ["C", "r1"]]);
    expect(result.workspace.prototypes[0]?.frameId).toBe("frame");
    expect(result.history.currentRevisionId).toBe("r3");
  });

  it("rejects legacy multi-placement Save, Keep, discard and Restore before writing", async () => {
    const fetcher = vi.fn(async () => response(workspace()));
    const adapter = createHttpProductAdapter({ projectId: "project", fetch: fetcher });
    const snapshot = await adapter.loadWorkspace();
    for (const operation of [adapter.saveDraft, adapter.keep, adapter.discard]) await expect(operation(snapshot.prototypes[1]!)).rejects.toThrow("placement");
    await expect(adapter.restoreArtifactRevision("X", "r1", "r2", snapshot, "B")).rejects.toThrow("individual Canvas placement");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
