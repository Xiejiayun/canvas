import { describe, expect, it, vi } from "vitest";
import { applyOperations, createAssetImport, createEmptyDocument } from "@societas/scene-core";
import { triangleFixture } from "../../../../packages/scene-core/test/glb-fixtures";
import type { ArtifactPlacementMutation, ArtifactPlacementMutationResult, SceneArtifactDocument } from "@societas/editable-artifact-contracts";
import { NativeArtifactSession, StaleNativeSessionError } from "./native-artifact-session";
import type { NativeArtifactPort } from "./native-artifact-api";
import { nativeDraftKey, type NativeDraftRecord, type NativeDraftScope, type NativeDraftStore } from "./native-artifact-drafts";

const now = "2026-10-30T00:00:00.000Z";
const scope: NativeDraftScope = { actorId: "actor", projectId: "project", boardId: "board", placementId: "placed-a", artifactId: "scene-a" };
const target = { placementId: scope.placementId, artifactId: scope.artifactId, revisionId: "r1", elementRevision: 4 };
function document(): SceneArtifactDocument { return { schemaVersion: 1, kind: "scene", prototypeId: "scene-a", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() }; }
function checkpoint(baseRevisionId = "r1", editSequence = 1) {
  return { placementId: scope.placementId, baseRevisionId, editSequence, dirty: true, resourceState: "local-only" as const, draft: { format: "canvas-scene-editor-draft/1" as const, placementId: scope.placementId, baseRevisionId, editSequence, bytesBase64: "UEsDBA==" } };
}
function recovery(baseRevisionId = "r1"): NativeDraftRecord { return { kind: "scene", baseRevisionId, editSequence: 1, updatedAt: now, draft: checkpoint(baseRevisionId).draft }; }
function receipt(mutation: ArtifactPlacementMutation): ArtifactPlacementMutationResult {
  if (mutation.operation !== "save") throw new Error("save expected");
  return { schemaVersion: 1, mutationId: mutation.mutationId, operation: "save", replayed: false, changed: true, transactionId: "tx", boardRevision: 3,
    placement: { id: scope.placementId, type: "model3d", schemaVersion: 1, elementRevision: 5, transform: { x: 1, y: 1, rotation: 0, scaleX: 1, scaleY: 1 }, opacity: 1, visible: true, locked: false, createdBy: "actor", updatedBy: "actor", artifactId: scope.artifactId, artifactRevisionId: "r2", width: 640, height: 480 },
    revision: { revisionId: "r2", artifactId: scope.artifactId, projectId: "project", revisionNumber: 2, status: "draft", contentHash: "hash", createdBy: "actor", createdAt: now, document: mutation.document },
  };
}
function fixture(initial?: NativeDraftRecord) {
  let stored = initial;
  const writes: Array<{ sequence: number; record: NativeDraftRecord }> = [];
  const write = vi.fn(async (sequence: number, record: NativeDraftRecord) => { writes.push({ sequence, record }); stored = record; });
  const clear = vi.fn(async () => { stored = undefined; });
  const store: NativeDraftStore = { open: vi.fn(async () => ({ generationId: "generation", ...(stored === undefined ? {} : { draft: structuredClone(stored) }), write, clear })) };
  const port: NativeArtifactPort = { stage: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()), mutate: vi.fn(async mutation => receipt(mutation)) };
  const saved = vi.fn();
  const session = new NativeArtifactSession({ scope, document: document(), target, expectedHeadRevisionId: "r1", store, port, onSaved: saved });
  return { session, port, store, write, clear, writes, saved, stored: () => stored };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

describe("native editor session boundaries", () => {
  it("captures the final opaque package on parent unmount while fencing later callbacks", async () => {
    const f = fixture(); await f.session.open();
    const draft = checkpoint("r1", 4).draft;
    await f.session.closeWithDraft(draft);
    expect(f.stored()?.draft).toEqual(draft);
    await expect(f.session.checkpoint(null, checkpoint("r1", 5))).rejects.toBeInstanceOf(StaleNativeSessionError);
    await expect(f.session.save(document().content, checkpoint())).rejects.toBeInstanceOf(StaleNativeSessionError);
  });
  it("scopes recovery by actor/project/board/placement/resource, independent of editor reload", () => {
    const key = nativeDraftKey(scope);
    for (const field of ["actorId", "projectId", "boardId", "placementId", "artifactId"] as const) expect(nativeDraftKey({ ...scope, [field]: "different" })).not.toBe(key);
    expect(nativeDraftKey({ ...scope, desktopSessionId: "session" })).toBe(key);
    expect(() => nativeDraftKey({ ...scope, actorId: "" })).toThrow();
  });
  it("persists the complete opaque package even when materialized content is null", async () => {
    const f = fixture(); await f.session.open(); await f.session.checkpoint(null, checkpoint());
    expect(f.stored()?.draft).toEqual(checkpoint().draft);
    expect(f.writes[0]?.sequence).toBe(1);
    expect(f.port.stage).not.toHaveBeenCalled(); expect(f.port.mutate).not.toHaveBeenCalled();
  });
  it("does not replace conflicting recovery or publish it without an explicit decision", async () => {
    const original = recovery("older-base"), f = fixture(original); await f.session.open();
    expect(f.session.recoveryConflict).toBe(true);
    await expect(f.session.checkpoint(null, checkpoint())).rejects.toThrow("冲突");
    await expect(f.session.save(document().content, checkpoint())).rejects.toThrow("冲突");
    expect(f.stored()).toEqual(original); expect(f.port.mutate).not.toHaveBeenCalled();
    await f.session.discardRecovery(); expect(f.clear).toHaveBeenCalledWith(1); expect(f.session.initialDraft).toBeUndefined();
  });
  it("preserves unread recovery and refuses to open it under another placement", async () => {
    const original = recovery(); original.draft.placementId = "another-placement";
    const f = fixture(original); await expect(f.session.open()).rejects.toThrow("身份");
    expect(f.stored()).toEqual(original); expect(f.write).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
  });
  it("reports storage failure without claiming a recovery point exists", async () => {
    const f = fixture(); f.write.mockRejectedValueOnce(new Error("quota exceeded")); await f.session.open();
    await expect(f.session.checkpoint(null, checkpoint())).rejects.toThrow("quota");
    expect(f.session.initialDraft).toBeUndefined(); expect(f.stored()).toBeUndefined();
  });
  it("rejects cleanup or delayed save responses after switching editor sessions", async () => {
    const f = fixture(), wait = deferred<ArtifactPlacementMutationResult>(); await f.session.open();
    vi.mocked(f.port.mutate).mockImplementationOnce(() => wait.promise);
    const pending = f.session.save(document().content, checkpoint());
    const mutation = vi.mocked(f.port.mutate).mock.calls[0]![0];
    f.session.close(); wait.resolve(receipt(mutation));
    await expect(pending).rejects.toBeInstanceOf(StaleNativeSessionError);
    await expect(f.session.checkpoint(null, checkpoint())).rejects.toBeInstanceOf(StaleNativeSessionError);
    expect(f.saved).not.toHaveBeenCalled(); expect(f.write).not.toHaveBeenCalled();
  });
  it("retries the same transaction after transport loss and moves only the captured placement", async () => {
    const f = fixture(); await f.session.open(); vi.mocked(f.port.mutate).mockRejectedValueOnce(new Error("network lost"));
    await expect(f.session.save(document().content, checkpoint())).rejects.toThrow("network");
    await expect(f.session.save(document().content, checkpoint())).resolves.toEqual({ revisionId: "r2" });
    const calls = vi.mocked(f.port.mutate).mock.calls; expect(calls[0]?.[0]).toEqual(calls[1]?.[0]);
    expect(calls[0]?.[0]).toMatchObject({ target, expectedHeadRevisionId: "r1", resources: [] });
    expect(f.session.currentRevisionId).toBe("r2");
    await expect(f.session.checkpoint(null, checkpoint())).rejects.toBeInstanceOf(StaleNativeSessionError);
  });
  it("reuses an accepted mutation while a workspace refresh is retried", async () => {
    const f = fixture(); await f.session.open(); f.saved.mockRejectedValueOnce(new Error("refresh failed"));
    await expect(f.session.save(document().content, checkpoint())).rejects.toThrow("refresh");
    await f.session.save(document().content, checkpoint());
    expect(f.port.mutate).toHaveBeenCalledTimes(1); expect(f.saved).toHaveBeenCalledTimes(2);
  });
  it("advances checkpoint order when a successful save advances base without a new edit", async () => {
    const f = fixture(); await f.session.open(); await f.session.checkpoint(null, checkpoint("r1", 7));
    await f.session.save(document().content, checkpoint("r1", 7));
    await f.session.checkpoint(null, checkpoint("r2", 7));
    expect(f.writes.map(write => [write.sequence, write.record.baseRevisionId, write.record.editSequence])).toEqual([[1, "r1", 7], [2, "r2", 7]]);
  });
  it("includes keep-old placement in the same version transaction", async () => {
    const f = fixture(); await f.session.open(); const previous = { placementId: "old-copy", x: 800, y: 0, width: 640, height: 480 };
    await f.session.save(document().content, checkpoint(), previous);
    expect(f.port.mutate).toHaveBeenCalledWith(expect.objectContaining({ keepPreviousPlacement: previous }));
  });
  it("keeps durable revision proof after save and restaging identical bytes", async () => {
    const f = fixture(); await f.session.open();
    const { bytes } = triangleFixture(), imported = await createAssetImport(bytes, "triangle.glb");
    const content = applyOperations(document().content, [imported.operation]).document;
    const resource = { kind: "canvas-resource" as const, hash: `sha256:${imported.operation.asset.sha256}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
    content.scene.assets[imported.assetId]!.blob = await f.session.stage(resource, bytes);
    await f.session.save(content, checkpoint());
    await f.session.stage(resource, bytes);
    await f.session.save(content, checkpoint("r2", 2));
    expect(f.port.stage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(f.port.mutate).mock.calls[1]?.[0]).toMatchObject({ resources: [{ hash: resource.hash, source: { kind: "revision", artifactId: scope.artifactId, revisionId: "r2" } }] });
  });
  it("renews expiring upload proof before publishing an unsaved resource", async () => {
    const f = fixture(); await f.session.open();
    const { bytes } = triangleFixture(), imported = await createAssetImport(bytes, "triangle.glb");
    const content = applyOperations(document().content, [imported.operation]).document;
    const resource = { kind: "canvas-resource" as const, hash: `sha256:${imported.operation.asset.sha256}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
    content.scene.assets[imported.assetId]!.blob = await f.session.stage(resource, bytes);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
    try { await f.session.save(content, checkpoint()); } finally { clock.mockRestore(); }
    const staged = vi.mocked(f.port.stage).mock.calls;
    expect(staged).toHaveLength(2); expect(staged[0]?.[2]).not.toBe(staged[1]?.[2]);
    expect(vi.mocked(f.port.mutate).mock.calls[0]?.[0]).toMatchObject({ resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: staged[1]?.[2] } }] });
  });
});
