import { describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { isNativePrototype, type NativePrototype } from "./model";
import { NativeThumbnailQueue, nativeThumbnailKey, type NativeThumbnailStore } from "./native-thumbnail-cache";
import type { NativeArtifactPort } from "./native-artifact-api";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const scope = { actorId: "actor", projectId: "project" };
const port: NativeArtifactPort = { read: vi.fn(), stage: vi.fn(), mutate: vi.fn() };
function native(revisionId = "r1", placementId = "A"): NativePrototype {
  const prototype = prototypeFromRevisionResponse({ revisionId, revisionNumber: revisionId === "r1" ? 1 : 2, status: "kept", document: { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: "2026-10-30T00:00:00.000Z", updatedAt: "2026-10-30T00:00:00.000Z", content: createEmptyDocument() } });
  if (!isNativePrototype(prototype)) throw new Error("native expected");
  return { ...prototype, id: placementId };
}
function memory() {
  const blobs = new Map<string, Blob>();
  const store: NativeThumbnailStore = { read: vi.fn(async key => blobs.get(key)), write: vi.fn(async (key, blob) => { blobs.set(key, blob); }), dispose: vi.fn() };
  return { blobs, store };
}
describe("immutable native thumbnail cache", () => {
  it("releases its owned store once and ignores a late cache response after disposal", async () => {
    let finish!: (value: Blob | undefined) => void;
    const { store } = memory(), render = vi.fn(async () => png);
    store.read = vi.fn(() => new Promise<Blob | undefined>(resolve => { finish = resolve; }));
    const queue = new NativeThumbnailQueue(scope, port, store, render);
    queue.request(native()); queue.dispose(); queue.dispose(); finish(undefined);
    await Promise.resolve(); await Promise.resolve();
    expect(store.dispose).toHaveBeenCalledOnce(); expect(render).not.toHaveBeenCalled(); expect(store.write).not.toHaveBeenCalled();
  });
  it("rebuilds an unreadable cached image from the saved source when explicitly retried", async () => {
    const { store, blobs } = memory(), render = vi.fn(async () => png), queue = new NativeThumbnailQueue(scope, port, store, render);
    blobs.set(nativeThumbnailKey(scope, native())!, new Blob([png], { type: "image/png" }));
    try {
      queue.request(native()); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready"));
      expect(render).not.toHaveBeenCalled();
      queue.rejectImage(native()); expect(queue.get(queue.key(native())!).status).toBe("error");
      expect(queue.get(queue.key(native())!).url).toBeUndefined();
      queue.retry(native()); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready"));
      expect(render).toHaveBeenCalledOnce(); expect(store.read).toHaveBeenCalledOnce(); expect(store.write).toHaveBeenCalledOnce();
    } finally { queue.dispose(); }
  });
  it("serializes renders across two different desktop session queues", async () => {
    let active = 0, maximum = 0;
    const render = vi.fn(async () => { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 10)); active--; return png; });
    const first = new NativeThumbnailQueue({ ...scope, desktopSessionId: "first" }, port, memory().store, render);
    const second = new NativeThumbnailQueue({ ...scope, desktopSessionId: "second" }, port, memory().store, render);
    try {
      first.request(native()); second.request(native());
      await vi.waitFor(() => { expect(first.get(first.key(native())!).status).toBe("ready"); expect(second.get(second.key(native())!).status).toBe("ready"); });
      expect(render).toHaveBeenCalledTimes(2); expect(maximum).toBe(1);
    } finally { first.dispose(); second.dispose(); }
  });
  it("shares only the same resource revision and keeps earlier previews after saving a new revision", async () => {
    const { store, blobs } = memory(), render = vi.fn(async () => png), queue = new NativeThumbnailQueue(scope, port, store, render);
    try {
      queue.request(native()); queue.request(native("r1", "B")); queue.request(native("r2"));
      await vi.waitFor(() => expect(queue.get(queue.key(native("r2"))!).status).toBe("ready"));
      expect(render).toHaveBeenCalledTimes(2); expect(blobs.size).toBe(2);
      expect(queue.get(queue.key(native())!).url).toBe(queue.get(queue.key(native("r1", "B"))!).url);
      expect(queue.get(queue.key(native())!).url).not.toBe(queue.get(queue.key(native("r2"))!).url);
      for (const other of [{ actorId: "another", projectId: "project" }, { actorId: "actor", projectId: "another" }, { ...scope, desktopSessionId: "local" }]) expect(nativeThumbnailKey(other, native())).not.toBe(queue.key(native()));
    } finally { queue.dispose(); }
  });
  it("reads a locally cached PNG without opening a renderer or requesting resources", async () => {
    const { store, blobs } = memory(), render = vi.fn(async () => png);
    blobs.set(nativeThumbnailKey(scope, native())!, new Blob([png], { type: "image/png" }));
    const queue = new NativeThumbnailQueue(scope, port, store, render);
    try { queue.request(native()); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready")); expect(render).not.toHaveBeenCalled(); expect(store.write).not.toHaveBeenCalled(); }
    finally { queue.dispose(); }
  });
  it("pauses generation while the editor owns the renderer and resumes a single queue", async () => {
    const { store } = memory(), render = vi.fn(async () => png), queue = new NativeThumbnailQueue(scope, port, store, render);
    try {
      queue.setEnabled(false); queue.request(native());
      await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("queued")); expect(render).not.toHaveBeenCalled();
      queue.setEnabled(true); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready")); expect(render).toHaveBeenCalledOnce();
    } finally { queue.dispose(); }
  });
  it("retains a visible cache warning and refuses invalid renderer output", async () => {
    const store: NativeThumbnailStore = { read: async () => { throw new Error("Storage unavailable"); }, write: async () => { throw new Error("Storage full"); }, dispose: vi.fn() };
    const queue = new NativeThumbnailQueue(scope, port, store, async () => png);
    const invalid = new NativeThumbnailQueue(scope, port, memory().store, async () => new Uint8Array([1, 2, 3]));
    try {
      queue.request(native()); invalid.request(native());
      await vi.waitFor(() => expect(queue.get(queue.key(native())!)).toMatchObject({ status: "ready", cacheWarning: "Storage full" }));
      await vi.waitFor(() => expect(invalid.get(invalid.key(native())!)).toMatchObject({ status: "error" }));
    } finally { queue.dispose(); invalid.dispose(); }
  });
});
