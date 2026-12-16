import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import type { ArtifactPlacementMutation, ArtifactPlacementMutationResult, EditableArtifactRevisionRecord, PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import type { NativeArtifactPort } from "./native-artifact-api";
import { createSceneToPosterAttempt } from "./scene-to-poster";
import { NativeArtifactSession } from "./native-artifact-session";
import { withNativeRenderTurn } from "./native-thumbnail-cache";

const render = vi.hoisted(() => vi.fn());
vi.mock("@societas/scene-editor/snapshot", () => ({ renderSceneSnapshot: render }));
const now = "2026-10-30T00:00:00.000Z";
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAmElEQVR4nO3QMREAIBDAsDeEIZTgHmRkoEP2Xmftc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0Bok3h0p/m5GwAAAAASUVORK5CYII=", "base64"));
function source(): EditableArtifactRevisionRecord { return { artifactId: "scene", revisionId: "scene-r1", projectId: "project", revisionNumber: 1, status: "kept", contentHash: "hash", createdBy: "actor", createdAt: now,
  document: { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "源场景", createdAt: now, updatedAt: now, content: createEmptyDocument() } }; }
function receipt(mutation: ArtifactPlacementMutation): ArtifactPlacementMutationResult {
  if (mutation.operation !== "create" && mutation.operation !== "save") throw new Error("unexpected mutation");
  const placementId = mutation.operation === "create" ? mutation.placement.placementId : mutation.target.placementId;
  return { schemaVersion: 1, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false, changed: true, transactionId: "tx", boardRevision: 3,
    placement: { id: placementId, type: "poster", schemaVersion: 1, elementRevision: 2, transform: { x: 1, y: 1, rotation: 0, scaleX: 1, scaleY: 1 }, opacity: 1, visible: true, locked: false, createdBy: "actor", updatedBy: "actor", artifactId: mutation.document.prototypeId, artifactRevisionId: "poster-r1", width: 640, height: 480 },
    revision: { revisionId: "poster-r1", artifactId: mutation.document.prototypeId, projectId: "project", revisionNumber: 1, status: "kept", contentHash: "poster-hash", createdBy: "actor", createdAt: now, document: structuredClone(mutation.document) } };
}
function fixture() {
  const port: NativeArtifactPort = { read: vi.fn(), stage: vi.fn(async () => {}), mutate: vi.fn(async mutation => receipt(mutation)) };
  return { port, source: source(), placement: { placementId: "placed", x: 0, y: 0, width: 640, height: 480 }, width: 64, height: 64 };
}
beforeEach(() => { vi.clearAllMocks(); render.mockResolvedValue(new Uint8Array(png)); });
describe("Scene to Poster immutable derivation", () => {
  it("captures source inputs, reuses the rendered PNG after upload failure and replays the same commit after lost responses", async () => {
    const f = fixture(), attempt = createSceneToPosterAttempt(f);
    f.source.document.name = "changed after invocation";
    vi.mocked(f.port.stage).mockRejectedValueOnce(new Error("upload disconnected"));
    await expect(attempt.run()).rejects.toThrow("upload disconnected");
    vi.mocked(f.port.mutate).mockRejectedValueOnce(new Error("response lost"));
    await expect(attempt.run()).rejects.toThrow("response lost");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    const result = await attempt.run();
    clock.mockRestore();
    expect(await attempt.run()).toBe(result);
    expect(render).toHaveBeenCalledTimes(1); expect(f.port.stage).toHaveBeenCalledTimes(2);
    expect(vi.mocked(f.port.stage).mock.calls[0]).toEqual(vi.mocked(f.port.stage).mock.calls[1]);
    expect(vi.mocked(f.port.mutate).mock.calls[0]).toEqual(vi.mocked(f.port.mutate).mock.calls[1]);
    expect(result.revision?.document).toMatchObject({ name: "源场景 · 海报", resourceOrigins: { "scene-render": { source: { artifactId: "scene", revisionId: "scene-r1", contentHash: "hash" }, viewId: "default", recipe: { width: 64, height: 64, helpers: false } } } });
    expect(f.port.read).not.toHaveBeenCalled();
  });
  it("serializes concurrent conversion calls and refuses unknown views or output budgets before effects", async () => {
    const f = fixture(), attempt = createSceneToPosterAttempt(f);
    const results = await Promise.all([attempt.run(), attempt.run()]);
    expect(results[0]).toBe(results[1]); expect(f.port.mutate).toHaveBeenCalledTimes(1);
    expect(() => createSceneToPosterAttempt({ ...f, viewId: "unsaved" })).toThrow("视角");
    expect(() => createSceneToPosterAttempt({ ...f, width: 3000 })).toThrow("budget");
    expect(render).toHaveBeenCalledTimes(1);
  });
  it("preserves source metadata for retained PNGs and removes it when the image is removed", async () => {
    const f = fixture(), created = await createSceneToPosterAttempt(f).run(), document = created.revision!.document as PosterArtifactDocument;
    const target = { placementId: "placed", artifactId: document.prototypeId, revisionId: "poster-r1", elementRevision: 2 };
    const session = new NativeArtifactSession({ scope: { actorId: "actor", projectId: "project", boardId: "board", placementId: "placed", artifactId: document.prototypeId }, document, target, expectedHeadRevisionId: "poster-r1", port: f.port,
      store: { async open() { return { generationId: "generation", async write() {}, async clear() {} }; } } });
    await session.open();
    await session.save(document.content, { placementId: "placed", baseRevisionId: "poster-r1", editSequence: 1 });
    expect((vi.mocked(f.port.mutate).mock.lastCall![0] as Extract<ArtifactPlacementMutation, { operation: "save" }>).document).toMatchObject({ resourceOrigins: document.resourceOrigins });
    const cleared = { format: "canvas-poster/1" as const, scene: initialPosterScene(), resources: {} };
    await session.save(cleared, { placementId: "placed", baseRevisionId: "poster-r1", editSequence: 2 });
    expect((vi.mocked(f.port.mutate).mock.lastCall![0] as Extract<ArtifactPlacementMutation, { operation: "save" }>).document).not.toHaveProperty("resourceOrigins");
  });

  it("serializes renderSceneSnapshot through withNativeRenderTurn and seeds v4 builtin fonts and custom viewId", async () => {
    const f = fixture();
    if (f.source.document.kind !== "scene") throw new Error("expected scene");
    f.source.document.content.scene.views["aerial"] = {
      ...f.source.document.content.scene.views["default"]!,
      name: "俯视视角",
    };
    const events: string[] = [];
    let releaseThumbnail!: () => void;
    const thumbnailTurn = withNativeRenderTurn(async () => {
      events.push("thumbnail-start");
      await new Promise<void>(resolve => { releaseThumbnail = resolve; });
      events.push("thumbnail-end");
    });
    render.mockImplementationOnce(async (_doc: unknown, _read: unknown, opts: { viewId?: string }) => {
      events.push(`scene-to-poster:${opts.viewId}`);
      return new Uint8Array(png);
    });
    const conversion = createSceneToPosterAttempt({ ...f, viewId: "aerial" }).run();
    await Promise.resolve();
    expect(events).toEqual(["thumbnail-start"]);
    releaseThumbnail();
    await thumbnailTurn;
    const result = await conversion;
    expect(events).toEqual(["thumbnail-start", "thumbnail-end", "scene-to-poster:aerial"]);
    const posterDoc = result.revision?.document as PosterArtifactDocument;
    expect(Object.keys(posterDoc.content.scene.fonts).length).toBeGreaterThan(0);
    expect(posterDoc.resourceOrigins?.["scene-render"]?.viewId).toBe("aerial");
  });
});
