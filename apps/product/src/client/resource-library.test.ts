import { describe, expect, it, vi } from "vitest";
import { createDesktopResourceLibraryApi, createResourceLibraryApi, parseResourceDrag, type ResourceAction } from "./resource-library";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { createEmptyDocument } from "@societas/scene-core";
import type { ArtifactLibraryRevisionRead } from "@societas/editable-artifact-contracts";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";

const createdAt = "2026-10-30T00:00:00.000Z";
const capabilities = { read: true, place: true, fork: true, pin: true };
const artifact = { artifactId: "X", kind: "html", name: "Shared App", headRevisionId: "r2", revisionNumber: 2, createdAt, updatedAt: createdAt, documentSupport: "editable", capabilities, placements: [] };
const document = { schemaVersion: 1, kind: "html", prototypeId: "X", name: "Shared App", preset: "web", defaultViewport: { width: 500, height: 400 }, entrypoint: "index.html", files: [{ path: "index.html", content: "<!doctype html><html><body>Shared content</body></html>" }], createdAt, updatedAt: createdAt };
const revision = { artifactId: "X", projectId: "project", revisionId: "r1", revisionNumber: 1, status: "kept", document, contentHash: "a".repeat(64), createdBy: "human", createdAt, documentSupport: "editable", capabilities };
const exact = { schemaVersion: 1, artifact, revision };
const target = { ...prototypeFromRevisionResponse(revision), id: "A", boardElementId: "A", elementRevision: 7, artifactHeadRevisionId: "r2" };
const anchor = { x: 100, y: 200 };
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const fixture = (handler?: (body: Record<string, unknown>, attempt: number) => Response) => {
  let count = 0;
  return vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method !== "POST") return ok(exact);
    const body = JSON.parse(String(init.body)), source = body.source, placementId = body.placement?.placementId ?? body.target.placementId;
    if (handler !== undefined) return handler(body, ++count);
    return ok({ schemaVersion: 1, operation: body.operation, mutationId: body.mutationId, boardRevision: 9, transactionId: "transaction", placement: body.operation === "remove" ? null : { id: placementId, artifactId: body.operation === "fork" ? "fork-X" : "X", artifactRevisionId: body.operation === "pin" ? body.revisionId : source?.revisionId ?? body.target.revisionId, elementRevision: 8 }, ...(body.operation === "fork" ? { forkedFrom: source } : {}) });
  });
};

describe("project resource library", () => {
  it("uses session-scoped Desktop native reads and retains an exact remove receipt until refresh", async () => {
    const native: ArtifactLibraryRevisionRead = { schemaVersion: 1,
      artifact: { ...artifact, kind: "scene", documentSupport: "editable", capabilities: { ...capabilities, read: true } },
      revision: { ...revision, documentSupport: "editable", capabilities: { ...capabilities, read: true }, document: { schemaVersion: 1, kind: "scene", prototypeId: "X", name: "Scene", createdAt, updatedAt: createdAt, content: createEmptyDocument() } },
    };
    const storage: Pick<LocalArtifactStorageApi, "list" | "listRevisions" | "getRevision" | "mutate"> = {
      list: vi.fn<LocalArtifactStorageApi["list"]>(async () => ({ schemaVersion: 1, items: [native.artifact] })),
      listRevisions: vi.fn<LocalArtifactStorageApi["listRevisions"]>(async () => ({ schemaVersion: 1, artifactId: "X", items: [native.revision] })),
      getRevision: vi.fn(async () => native),
      mutate: vi.fn<LocalArtifactStorageApi["mutate"]>(async ({ mutation }) => ({ schemaVersion: 1, operation: mutation.operation, mutationId: mutation.mutationId, changed: true, replayed: false, boardRevision: 10, transactionId: "tx", placement: null })),
    };
    const api = createDesktopResourceLibraryApi("project", "local-session", storage);
    expect(await api.list()).toMatchObject({ items: [{ artifactId: "X", kind: "scene" }] });
    expect(await api.revisions("X", "older")).toMatchObject({ items: [{ revisionId: "r1" }] });
    const lookup = await api.readResource({ artifactId: "X", revisionId: "r1" });
    expect(lookup.item).toEqual(native.artifact);
    expect(await lookup.readRevision()).toMatchObject({ revisionId: "r1", document: { kind: "scene" } });
    expect(storage.getRevision).toHaveBeenCalledTimes(1);
    const preview = await api.preview({ artifactId: "X", revisionId: "r1" });
    expect(preview.kind).toBe("scene");
    expect(await api.readRevision({ artifactId: "X", revisionId: "r1" })).toMatchObject({ artifactId: "X", projectId: "project", revisionId: "r1", document: { kind: "scene" } });
    const action = { operation: "remove" as const, target: { ...preview, id: "A", boardElementId: "A", elementRevision: 7 } };
    const receipt = await api.mutate(action, anchor);
    expect(await api.mutate(action, anchor)).toEqual(receipt);
    expect(storage.mutate).toHaveBeenCalledOnce();
    expect(storage.mutate).toHaveBeenCalledWith({ sessionId: "local-session", mutation: expect.objectContaining({ operation: "remove", target: { placementId: "A", artifactId: "X", revisionId: "r1", elementRevision: 7 } }) });
    expect(storage.listRevisions).toHaveBeenCalledWith({ sessionId: "local-session", artifactId: "X", cursor: "older", limit: 30 });
    expect(storage.getRevision).toHaveBeenCalledWith({ sessionId: "local-session", artifactId: "X", revisionId: "r1" });
    expect(api.revisionUrl({ artifactId: "X", revisionId: "r1" })).toBeUndefined();
  });

  it("supports non-native Desktop resources and restore mutations without throwing", async () => {
    const typedDoc = { ...document, schemaVersion: 1 as const, kind: "html" as const, preset: "web" as const };
    const editableCapabilities = { ...capabilities, read: true as const };
    const htmlRead: ArtifactLibraryRevisionRead = {
      schemaVersion: 1,
      artifact: { ...artifact, kind: "html", headRevisionId: "r2", revisionNumber: 2, documentSupport: "editable", capabilities: editableCapabilities },
      revision: { ...revision, documentSupport: "editable", capabilities: editableCapabilities, document: typedDoc },
    };
    const storage: Pick<LocalArtifactStorageApi, "list" | "listRevisions" | "getRevision" | "mutate"> = {
      list: vi.fn<LocalArtifactStorageApi["list"]>(async () => ({ schemaVersion: 1, items: [htmlRead.artifact] })),
      listRevisions: vi.fn<LocalArtifactStorageApi["listRevisions"]>(async () => ({ schemaVersion: 1, artifactId: "X", items: [htmlRead.revision] })),
      getRevision: vi.fn(async () => htmlRead),
      mutate: vi.fn<LocalArtifactStorageApi["mutate"]>(async ({ mutation }) => ({
        schemaVersion: 1,
        operation: mutation.operation,
        mutationId: mutation.mutationId,
        changed: true,
        replayed: false,
        boardRevision: 12,
        transactionId: "tx-restore",
        placement: mutation.operation === "remove" ? null : { id: "A", type: "ui", schemaVersion: 1, elementRevision: 8, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }, opacity: 1, visible: true, locked: false, createdBy: "actor", updatedBy: "actor", artifactId: "X", artifactRevisionId: "r3", width: 500, height: 400 },
        revision: { artifactId: "X", projectId: "project", revisionId: "r3", revisionNumber: 3, restoredFromRevisionId: "r1", status: "kept", contentHash: "b".repeat(64), createdBy: "actor", createdAt, document: typedDoc },
      })),
    };
    const api = createDesktopResourceLibraryApi("project", "local-session", storage);
    const restoreAction: ResourceAction = { operation: "restore", target, sourceRevisionId: "r1", expectedHeadRevisionId: "r2" };
    const receipt = await api.mutate(restoreAction, anchor);
    expect(receipt).toMatchObject({ boardRevision: 12, placementId: "A" });
    expect(storage.mutate).toHaveBeenCalledWith({
      sessionId: "local-session",
      mutation: expect.objectContaining({
        operation: "restore",
        target: { placementId: "A", artifactId: "X", revisionId: "r1", elementRevision: 7 },
        sourceRevisionId: "r1",
        expectedHeadRevisionId: "r2",
      }),
    });
  });

  it("strips optional viewId before sending place or fork mutations", async () => {
    const fetcher = fixture();
    const api = createResourceLibraryApi("project", "board", fetcher);
    await api.mutate({ operation: "place", source: { artifactId: "X", revisionId: "r1", viewId: "aerial" } }, anchor);
    const write = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(write?.[1]?.body)).source).toEqual({ artifactId: "X", revisionId: "r1" });
  });
  it("keeps unplaced resources and paginated versions independent of the current Board", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => ok(String(url).includes("/revisions?") ? { schemaVersion: 1, artifactId: "X", items: [revision], nextCursor: "older" } : { schemaVersion: 1, items: [artifact], nextCursor: "next" }));
    const api = createResourceLibraryApi("project", "board", fetcher);
    expect(await api.list()).toMatchObject({ items: [{ artifactId: "X", placements: [] }], nextCursor: "next" });
    expect(await api.revisions("X", "a/b")).toMatchObject({ items: [{ revisionId: "r1" }], nextCursor: "older" });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/projects/project/artifact-library?limit=30", "/api/projects/project/artifact-library/X/revisions?limit=30&cursor=a%2Fb"]);
  });

  it.each(["place", "fork"] as const)("%s uses the requested historical revision and independent placement identity", async (operation) => {
    const fetcher = fixture(), api = createResourceLibraryApi("project", "board", fetcher);
    const receipt = await api.mutate({ operation, source: { artifactId: "X", revisionId: "r1" } }, anchor);
    const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({ operation, source: { artifactId: "X", revisionId: "r1" }, placement: { x: 100, y: 200, width: 500, height: 400 } });
    expect(body.placement.placementId).not.toBe("X");
    expect(receipt.placementId).toBe(body.placement.placementId);
    expect(target.artifactRevisionId).toBe("r1");
  });

  it.each<ResourceAction>([{ operation: "pin", target, revisionId: "r1" }, { operation: "remove", target }, { operation: "update", target, patch: { x: 23, y: 42 } }])("$operation targets only the captured placement and pin", async (action) => {
    const fetcher = fixture(), api = createResourceLibraryApi("project", "board", fetcher);
    await api.mutate(action, anchor);
    const write = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
    expect(write?.[0]).toBe("/api/projects/project/placement-mutations?boardId=board");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ operation: action.operation, target: { placementId: "A", artifactId: "X", revisionId: "r1", elementRevision: 7 }, ...(action.operation === "update" ? { patch: { x: 23, y: 42 } } : {}) });
  });

  it("retries a transport failure with identical bytes and reuses a receipt until refresh succeeds", async () => {
    const fetcher = fixture((body, attempt) => {
      if (attempt === 1) throw new Error("Connection lost after accept");
      return ok({ schemaVersion: 1, operation: "place", mutationId: body["mutationId"], boardRevision: 9, transactionId: "transaction", placement: { id: (body["placement"] as Record<string, unknown>)["placementId"], artifactId: "X", artifactRevisionId: "r1" } });
    });
    const api = createResourceLibraryApi("project", "board", fetcher), action = { operation: "place" as const, source: { artifactId: "X", revisionId: "r1" } };
    await expect(api.mutate(action, anchor)).rejects.toThrow("Connection lost");
    const receipt = await api.mutate(action, anchor);
    expect(await api.mutate(action, anchor)).toEqual(receipt);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe(fetcher.mock.calls[2]?.[1]?.body);
    api.completeMutation(receipt.mutationId);
    const next = await api.mutate(action, anchor);
    expect(next.placementId).not.toBe(receipt.placementId);
  });

  it("does not write readonly native or unsupported revisions", async () => {
    for (const documentSupport of ["readonly", "unsupported"]) {
      const fetcher = vi.fn<typeof fetch>(async () => ok({ ...exact, revision: { ...revision, documentSupport, capabilities: { ...capabilities, place: false, fork: false, pin: false } } }));
      const api = createResourceLibraryApi("project", "board", fetcher);
      await expect(api.mutate({ operation: "place", source: { artifactId: "X", revisionId: "r1" } }, anchor)).rejects.toThrow("cannot place");
      await expect(api.preview({ artifactId: "X", revisionId: "r1" })).rejects.toThrow("editor");
      await expect(api.readRevision({ artifactId: "X", revisionId: "r1" })).rejects.toThrow("cannot be read");
      const lookup = await api.readResource({ artifactId: "X", revisionId: "r1" });
      await expect(lookup.readRevision()).rejects.toThrow("cannot be read");
      expect(fetcher.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    }
  });

  it("rejects wrong resource reads, placement replies, forks and unresolved targets", async () => {
    const wrongRead = createResourceLibraryApi("project", "board", async () => ok({ ...exact, revision: { ...revision, artifactId: "other" } }));
    await expect(wrongRead.readResource({ artifactId: "X", revisionId: "r1" })).rejects.toThrow("another request");
    await expect(wrongRead.preview({ artifactId: "X", revisionId: "r1" })).rejects.toThrow("another request");
    const fetcher = fixture((body) => ok({ schemaVersion: 1, operation: body["operation"], mutationId: body["mutationId"], placement: { id: "other", artifactId: "X", artifactRevisionId: "r1" } }));
    await expect(createResourceLibraryApi("project", "board", fetcher).mutate({ operation: "pin", target, revisionId: "r1" }, anchor)).rejects.toThrow("another placement");
    await expect(createResourceLibraryApi("project", "board", fetcher).mutate({ operation: "remove", target: { ...target, placementIdentityUnresolved: true } }, anchor)).rejects.toThrow("Reload");
    expect(parseResourceDrag('{"artifactId":"X","revisionId":"r1"}')).toEqual({ artifactId: "X", revisionId: "r1" });
    expect(parseResourceDrag('{"artifactId":"X"}')).toBeUndefined();
  });
});
