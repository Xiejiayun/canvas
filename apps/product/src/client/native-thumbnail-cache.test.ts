import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { isNativePrototype, type NativePrototype } from "./model";
import {
  MAX_THUMBNAIL_CACHE_BYTES,
  MAX_THUMBNAIL_ENTRIES,
  NativeThumbnailQueue,
  createNativeThumbnailStore,
  nativeThumbnailKey,
  selectThumbnailKeysToEvict,
  type NativeThumbnailStore,
} from "./native-thumbnail-cache";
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
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    blobs.set(nativeThumbnailKey(scope, native())!, new Blob([png], { type: "image/png" }));
    try {
      queue.request(native()); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready"));
      expect(render).not.toHaveBeenCalled();
      const damagedUrl = queue.get(queue.key(native())!).url;
      queue.rejectImage(native()); expect(queue.get(queue.key(native())!).status).toBe("error");
      expect(revoke).toHaveBeenCalledExactlyOnceWith(damagedUrl);
      expect(queue.get(queue.key(native())!).url).toBeUndefined();
      queue.retry(native()); await vi.waitFor(() => expect(queue.get(queue.key(native())!).status).toBe("ready"));
      expect(render).toHaveBeenCalledOnce(); expect(store.read).toHaveBeenCalledOnce(); expect(store.write).toHaveBeenCalledOnce();
    } finally { queue.dispose(); revoke.mockRestore(); }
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
  it("shares retry progress for one revision without rereading, duplicating work or retaining a stale failure", async () => {
    const { store } = memory(), render = vi.fn(async () => png);
    render.mockRejectedValueOnce(new Error("Unavailable")).mockRejectedValueOnce(new Error("Still unavailable"));
    const queue = new NativeThumbnailQueue(scope, port, store, render);
    const first = native(), copy = native("r1", "B"), key = queue.key(copy)!;
    try {
      queue.request(first);
      await vi.waitFor(() => expect(queue.get(key).status).toBe("error"));
      queue.setEnabled(false);
      queue.retry(copy); queue.retry(first);
      expect(queue.get(key)).toEqual({ status: "queued", retry: true });
      queue.setEnabled(true);
      expect(queue.get(key)).toEqual({ status: "rendering", retry: true });
      await vi.waitFor(() => expect(queue.get(key)).toMatchObject({ status: "error", retry: true, message: "Still unavailable" }));
      queue.retry(first);
      await vi.waitFor(() => expect(queue.get(key)).toEqual({ status: "ready", url: expect.any(String) }));
      expect(render).toHaveBeenCalledTimes(3);
      expect(store.read).toHaveBeenCalledOnce(); expect(store.write).toHaveBeenCalledOnce();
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
  it("keeps active previews over capacity until their last placement unsubscribes", async () => {
    const { store, blobs } = memory();
    const queue = new NativeThumbnailQueue(scope, port, store, vi.fn(), { maxStates: 2 });
    const first = native("r1"), second = native("r2"), third = native("r3");
    const firstKey = queue.key(first)!, secondKey = queue.key(second)!, thirdKey = queue.key(third)!;
    const keys = [firstKey, secondKey, thirdKey];
    const releaseFirst = queue.subscribe(vi.fn(), firstKey), releaseCopy = queue.subscribe(vi.fn(), firstKey);
    const releaseSecond = queue.subscribe(vi.fn(), secondKey), releaseThird = queue.subscribe(vi.fn(), thirdKey);
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    try {
      for (const key of keys) blobs.set(key, new Blob([png], { type: "image/png" }));
      for (const card of [first, second, third]) queue.request(card);
      await vi.waitFor(() => expect(queue.get(thirdKey).status).toBe("ready"));
      expect(keys.map(key => queue.get(key).status)).toEqual(["ready", "ready", "ready"]);
      const firstUrl = queue.get(firstKey).url;
      releaseFirst();
      expect(queue.get(firstKey).status).toBe("ready");
      expect(revoke).not.toHaveBeenCalled();
      releaseCopy();
      expect(queue.get(firstKey).status).toBe("idle");
      expect(revoke).toHaveBeenCalledExactlyOnceWith(firstUrl);
      releaseSecond();
      const releaseAgain = queue.subscribe(vi.fn(), secondKey);
      releaseSecond();
      releaseThird();
      queue.request(first);
      await vi.waitFor(() => expect(queue.get(firstKey).status).toBe("ready"));
      expect(queue.get(secondKey).status).toBe("ready");
      expect(queue.get(thirdKey).status).toBe("idle");
      expect(store.read).toHaveBeenCalledTimes(4);
      releaseAgain();
      queue.dispose();
      expect(new Set(revoke.mock.calls.map(([url]) => url)).size).toBe(4);
      expect(revoke).toHaveBeenCalledTimes(4);
    } finally { queue.dispose(); revoke.mockRestore(); }
  });
  it("notifies only keyed subscribers for the updated thumbnail key", async () => {
    const { store, blobs } = memory(), render = vi.fn(async () => png);
    const first = native("r1", "A"), second = native("r2", "B");
    blobs.set(nativeThumbnailKey(scope, first)!, new Blob([png], { type: "image/png" }));
    const queue = new NativeThumbnailQueue(scope, port, store, render);
    const firstListener = vi.fn(), secondListener = vi.fn(), globalListener = vi.fn();
    const unsubFirst = queue.subscribe(firstListener, queue.key(first));
    const unsubSecond = queue.subscribe(secondListener, queue.key(second));
    const unsubGlobal = queue.subscribe(globalListener);
    try {
      queue.request(first);
      await vi.waitFor(() => expect(queue.get(queue.key(first)!).status).toBe("ready"));
      expect(firstListener).toHaveBeenCalledTimes(2); // loading -> ready
      expect(secondListener).not.toHaveBeenCalled();
      expect(globalListener).toHaveBeenCalledTimes(2);
    } finally { unsubFirst(); unsubSecond(); unsubGlobal(); queue.dispose(); }
  });
});

const sharedMaxPng = new Uint8Array(2 * 1024 * 1024);
sharedMaxPng.set(png);

function makePngBlob(size = png.length): Blob {
  if (size < png.length || size > sharedMaxPng.length) {
    throw new Error(`Unsupported test PNG size: ${size}`);
  }
  return new Blob([sharedMaxPng.subarray(0, size)], { type: "image/png" });
}

interface FakeThumbnailRecord {
  key: string;
  blob: Blob;
  createdAt: number;
}

type FakeStoredRecord = FakeThumbnailRecord | { key: number; index: unknown };

interface FakeRequest<T = unknown> {
  result: T;
  error: DOMException | null;
  onsuccess: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
}

interface FakeCursor {
  key: string | number;
  value: FakeStoredRecord;
  continue(): void;
}

interface FakeObjectStore {
  get(key: string | number): FakeRequest<FakeStoredRecord | undefined>;
  put(record: FakeStoredRecord): FakeRequest<string | number>;
  delete(key: string): FakeRequest<undefined>;
  getAll(): FakeRequest<FakeStoredRecord[]>;
  openCursor?: () => FakeRequest<FakeCursor | null>;
}

interface FakeTransaction {
  error: DOMException | null;
  oncomplete: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onabort: ((event: Event) => void) | null;
  objectStore(name: string): FakeObjectStore;
  abort(): void;
}

function createFakeIndexedDb(options: { initialRecords?: FakeThumbnailRecord[]; supportsCursor?: boolean } = {}) {
  const records = new Map<string | number, FakeStoredRecord>();
  for (const record of options.initialRecords ?? []) {
    records.set(record.key, record);
  }
  const counts = { openCursor: 0, getAll: 0, put: 0, delete: 0, get: 0 };
  const deletedKeys: string[] = [];
  let nextWriteFailure: { mode: "abort" | "error"; target: "preview" | "index" } | undefined;
  let closedCount = 0;

  const database = {
    createObjectStore: vi.fn(),
    close: vi.fn(() => { closedCount++; }),
    transaction(_storeName: string, mode: "readonly" | "readwrite"): FakeTransaction {
      const staged = new Map(records);
      let pending = 0;
      let finished = false;
      let outcome: "commit" | "abort" | "error" = "commit";
      let txError: DOMException | null = null;

      const transaction: FakeTransaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore() {
          const store: FakeObjectStore = {
            get(key) {
              counts.get++;
              return schedule(() => structuredClone(staged.get(key)));
            },
            put(record) {
              counts.put++;
              return schedule(() => {
                if (nextWriteFailure?.target === ("blob" in record ? "preview" : "index")) {
                  const failure = nextWriteFailure.mode;
                  nextWriteFailure = undefined;
                  outcome = failure;
                  txError = new DOMException(
                    `Simulated ${failure}`,
                    failure === "abort" ? "AbortError" : "UnknownError",
                  );
                  return record.key;
                }
                staged.set(record.key, record);
                return record.key;
              });
            },
            delete(key) {
              counts.delete++;
              deletedKeys.push(key);
              return schedule(() => {
                staged.delete(key);
                return undefined;
              });
            },
            getAll() {
              counts.getAll++;
              return schedule(() => [...staged.keys()].sort().map(key => staged.get(key)!));
            },
          };
          if (options.supportsCursor ?? true) {
            store.openCursor = () => {
              counts.openCursor++;
              const keys = [...staged.keys()].sort();
              let index = 0;
              const cursorRequest: FakeRequest<FakeCursor | null> = {
                result: null,
                error: null,
                onsuccess: null,
                onerror: null,
              };
              const emitStep = () => {
                pending++;
                queueMicrotask(() => {
                  if (finished || outcome !== "commit") {
                    pending--;
                    finishIfIdle();
                    return;
                  }
                  if (index < keys.length) {
                    const key = keys[index++]!;
                    const record = staged.get(key)!;
                    cursorRequest.result = {
                      key: record.key,
                      value: record,
                      continue: () => { emitStep(); },
                    };
                  } else {
                    cursorRequest.result = null;
                  }
                  cursorRequest.onsuccess?.(new Event("success"));
                  pending--;
                  finishIfIdle();
                });
              };
              emitStep();
              return cursorRequest;
            };
          }
          return store;
        },
        abort() {
          if (finished) return;
          outcome = "abort";
          txError = new DOMException("Transaction aborted", "AbortError");
          finishIfIdle();
        },
      };

      const finishIfIdle = () => {
        if (finished || pending > 0) return;
        finished = true;
        if (outcome === "abort") {
          transaction.error = txError;
          transaction.onabort?.(new Event("abort"));
          return;
        }
        if (outcome === "error") {
          transaction.error = txError;
          transaction.onerror?.(new Event("error"));
          return;
        }
        if (mode === "readwrite") {
          records.clear();
          for (const [key, record] of staged) records.set(key, record);
        }
        transaction.oncomplete?.(new Event("complete"));
      };

      const schedule = <T>(executor: () => T): FakeRequest<T> => {
        const request: FakeRequest<T> = { result: undefined as T, error: null, onsuccess: null, onerror: null };
        pending++;
        queueMicrotask(() => {
          if (finished || outcome !== "commit") {
            pending--;
            finishIfIdle();
            return;
          }
          try {
            request.result = executor();
            request.onsuccess?.(new Event("success"));
          } catch (error) {
            const domError = error instanceof DOMException
              ? error
              : new DOMException(error instanceof Error ? error.message : String(error), "AbortError");
            request.error = domError;
            txError = domError;
            outcome = "error";
            request.onerror?.(new Event("error"));
          } finally {
            pending--;
            finishIfIdle();
          }
        });
        return request;
      };

      return transaction;
    },
  };

  return {
    records,
    get previewCount() { return [...records.values()].filter(record => "blob" in record).length; },
    counts,
    deletedKeys,
    get closedCount() { return closedCount; },
    failNextWrite(mode: "abort" | "error", target: "preview" | "index" = "preview") {
      nextWriteFailure = { mode, target };
    },
    indexedDB: {
      open: vi.fn(() => {
        const request: FakeRequest<typeof database> & { onupgradeneeded: ((event: Event) => void) | null } = {
          result: database,
          error: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => {
          request.onupgradeneeded?.(new Event("upgradeneeded"));
          request.onsuccess?.(new Event("success"));
        });
        return request;
      }),
    },
  };
}

describe("selectThumbnailKeysToEvict", () => {
  it("exports cache limits and keeps entries within entry and byte limits", () => {
    expect(MAX_THUMBNAIL_ENTRIES).toBe(100);
    expect(MAX_THUMBNAIL_CACHE_BYTES).toBe(64 * 1024 * 1024);
    expect(selectThumbnailKeysToEvict([])).toEqual([]);
    expect(selectThumbnailKeysToEvict([
      { key: "a", size: 50, createdAt: 10 },
      { key: "b", size: 50, createdAt: 20 },
    ], 2, 100)).toEqual([]);
  });

  it("evicts oldest entries beyond maxEntries while keeping newest entries and input intact", () => {
    const entries = [
      { key: "oldest", size: 10, createdAt: 100 },
      { key: "newest", size: 10, createdAt: 300 },
      { key: "middle", size: 10, createdAt: 200 },
    ];
    const snapshot = entries.map(entry => ({ ...entry }));
    expect(selectThumbnailKeysToEvict(entries, 2, 1024)).toEqual(["oldest"]);
    expect(entries).toEqual(snapshot);
  });

  it("evicts oldest entries once cumulative size exceeds maxBytes", () => {
    const entries = [
      { key: "old-1", size: 40, createdAt: 10 },
      { key: "new-2", size: 30, createdAt: 30 },
      { key: "old-0", size: 20, createdAt: 5 },
      { key: "new-1", size: 30, createdAt: 20 },
    ];
    expect(selectThumbnailKeysToEvict(entries, 10, 60)).toEqual(["old-1", "old-0"]);
  });

  it("preserves stable input order when timestamps tie", () => {
    const entries = [
      { key: "first", size: 10, createdAt: 500 },
      { key: "second", size: 10, createdAt: 500 },
      { key: "third", size: 10, createdAt: 500 },
    ];
    expect(selectThumbnailKeysToEvict(entries, 1, 100)).toEqual(["second", "third"]);
  });
});

describe("createNativeThumbnailStore metadata index and eviction", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("retries a failed open and closes a late blocked connection without replacing the retry", async () => {
    const fakeDb = createFakeIndexedDb();
    const late = { result: { close: vi.fn() } } as unknown as IDBOpenDBRequest;
    const open = vi.fn().mockImplementationOnce(() => { throw new DOMException("Transient failure", "UnknownError"); })
      .mockReturnValueOnce(late).mockImplementation(fakeDb.indexedDB.open);
    vi.stubGlobal("indexedDB", { open });
    const store = createNativeThumbnailStore();
    try {
      await expect(store.read("key")).rejects.toThrow("Transient failure");
      const blocked = store.read("key");
      late.onblocked?.(new Event("blocked") as IDBVersionChangeEvent);
      await expect(blocked).rejects.toThrow("阻止");
      await store.write("key", makePngBlob(32));
      late.onsuccess!(new Event("success"));
      expect(late.result.close).toHaveBeenCalledOnce();
      expect((await store.read("key"))?.size).toBe(32);
      expect(open).toHaveBeenCalledTimes(3);
    } finally { store.dispose(); }
  });

  it("rebuilds the thumbnail index once per connection even when another valid index exists", async () => {
    const first = createFakeIndexedDb(), second = createFakeIndexedDb();
    second.records.set(0, { key: 0, index: new Map() });
    const open = vi.fn().mockImplementationOnce(first.indexedDB.open).mockImplementation(second.indexedDB.open);
    vi.stubGlobal("indexedDB", { open });
    const store = createNativeThumbnailStore();
    try {
      await store.write("first", makePngBlob(32));
      const database = open.mock.results[0]!.value.result as IDBDatabase;
      database.onclose!(new Event("close"));
      await store.write("next", makePngBlob(64));
      await store.write("last", makePngBlob(64));
      expect(second.counts.openCursor).toBe(1);
      expect(open).toHaveBeenCalledTimes(2);
    } finally { store.dispose(); }
  });

  it("initializes metadata once via openCursor and skips scans on 2nd and 3rd writes", async () => {
    const fakeDb = createFakeIndexedDb({
      initialRecords: [{ key: "seed", blob: makePngBlob(64), createdAt: 50 }],
    });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const store = createNativeThumbnailStore();

    try {
      await store.write("k1", makePngBlob(100));
      await store.write("k2", makePngBlob(120));
      await store.write("k3", makePngBlob(140));

      expect(fakeDb.counts.openCursor).toBe(1);
      expect(fakeDb.counts.getAll).toBe(0);
      expect(fakeDb.counts.put).toBe(6);
      expect(fakeDb.records.size).toBe(5);
      expect(fakeDb.previewCount).toBe(4);
      expect((await store.read("seed"))?.size).toBe(64);
      expect((await store.read("k3"))?.size).toBe(140);
    } finally {
      store.dispose();
    }
  });

  it("falls back to getAll once when openCursor is absent and skips getAll on subsequent writes", async () => {
    const fakeDb = createFakeIndexedDb({
      initialRecords: [{ key: "seed", blob: makePngBlob(64), createdAt: 50 }],
      supportsCursor: false,
    });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const store = createNativeThumbnailStore();

    try {
      await store.write("k1", makePngBlob(100));
      await store.write("k2", makePngBlob(110));
      await store.write("k3", makePngBlob(120));

      expect(fakeDb.counts.openCursor).toBe(0);
      expect(fakeDb.counts.getAll).toBe(1);
      expect(fakeDb.counts.put).toBe(6);
      expect(fakeDb.previewCount).toBe(4);
    } finally {
      store.dispose();
    }
  });

  it("evicts the actual oldest previews across alternating stores without scanning every write", async () => {
    const fakeDb = createFakeIndexedDb({ initialRecords: Array.from({ length: MAX_THUMBNAIL_ENTRIES - 2 }, (_, index) => ({
      key: `seed-${index}`, blob: makePngBlob(32), createdAt: index + 1,
    })) });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const first = createNativeThumbnailStore(), second = createNativeThumbnailStore();
    try {
      await first.write("first", makePngBlob());
      await second.write("second", makePngBlob());
      await first.write("third", makePngBlob());
      await second.write("fourth", makePngBlob());
      expect(fakeDb.deletedKeys).toEqual(["seed-0", "seed-1"]);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES);
      expect(fakeDb.counts.openCursor).toBe(2);
      expect(fakeDb.counts.getAll).toBe(0);
      expect(await second.read("first")).toBeDefined();
      expect(await first.read("fourth")).toBeDefined();
    } finally { first.dispose(); second.dispose(); }
  });

  it("uses replacement sizes from the other store when enforcing the byte budget", async () => {
    const block = 2 * 1024 * 1024;
    const fakeDb = createFakeIndexedDb({ initialRecords: Array.from({ length: MAX_THUMBNAIL_CACHE_BYTES / block - 1 }, (_, index) => ({
      key: `seed-${index}`, blob: makePngBlob(block), createdAt: index + 1,
    })) });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const first = createNativeThumbnailStore(), second = createNativeThumbnailStore();
    try {
      await first.write("replacement", makePngBlob(32));
      await second.write("replacement", makePngBlob(block));
      await first.write("extra", makePngBlob(32));
      expect(fakeDb.deletedKeys).toEqual(["seed-0"]);
      expect((await first.read("replacement"))?.size).toBe(block);
      expect((await second.read("extra"))?.size).toBe(32);
    } finally { first.dispose(); second.dispose(); }
  });

  it("deletes only the oldest keys when exceeding MAX_THUMBNAIL_ENTRIES", async () => {
    const initialRecords: FakeThumbnailRecord[] = Array.from({ length: MAX_THUMBNAIL_ENTRIES }, (_, index) => ({
      key: `entry-${String(index).padStart(3, "0")}`,
      blob: makePngBlob(32),
      createdAt: index + 1,
    }));
    const fakeDb = createFakeIndexedDb({ initialRecords });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1001);
    const store = createNativeThumbnailStore();

    try {
      await store.write("entry-100", makePngBlob(32));
      await store.write("entry-101", makePngBlob(32));

      expect(fakeDb.counts.openCursor).toBe(1);
      expect(fakeDb.deletedKeys).toEqual(["entry-000", "entry-001"]);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES);
      expect(fakeDb.records.has("entry-000")).toBe(false);
      expect(fakeDb.records.has("entry-001")).toBe(false);
      expect(fakeDb.records.has("entry-002")).toBe(true);
      expect(fakeDb.records.has("entry-101")).toBe(true);
    } finally {
      store.dispose();
    }
  });

  it("deletes only the oldest keys when exceeding MAX_THUMBNAIL_CACHE_BYTES", async () => {
    const twoMiB = 2 * 1024 * 1024;
    const initialRecords: FakeThumbnailRecord[] = Array.from({ length: 32 }, (_, index) => ({
      key: `big-${String(index).padStart(2, "0")}`,
      blob: makePngBlob(twoMiB),
      createdAt: index + 1,
    }));
    const fakeDb = createFakeIndexedDb({ initialRecords });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1001);
    const store = createNativeThumbnailStore();

    try {
      await store.write("big-32", makePngBlob(twoMiB));
      expect(fakeDb.deletedKeys).toEqual(["big-00"]);
      expect(fakeDb.records.has("big-00")).toBe(false);
      expect(fakeDb.records.has("big-01")).toBe(true);
      expect(fakeDb.records.has("big-32")).toBe(true);

      await store.write("small-33", makePngBlob(1024));
      expect(fakeDb.deletedKeys).toEqual(["big-00", "big-01"]);
      expect(fakeDb.records.has("big-01")).toBe(false);
      expect(fakeDb.records.has("big-02")).toBe(true);
      expect(fakeDb.records.has("small-33")).toBe(true);
    } finally {
      store.dispose();
    }
  });

  it("rolls back the preview with its index and rebuilds malformed index data from the actual previews", async () => {
    const fakeDb = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const store = createNativeThumbnailStore();
    try {
      await store.write("0", makePngBlob(32));
      fakeDb.failNextWrite("abort", "index");
      await expect(store.write("partial", makePngBlob(64))).rejects.toThrow();
      expect(await store.read("partial")).toBeUndefined();
      await store.write("after-abort", makePngBlob(64));
      fakeDb.records.set(0, { key: 0, index: new Map([["0", null]]) });
      await store.write("after-corruption", makePngBlob(64));
      expect(fakeDb.counts.openCursor).toBe(3);
      expect(fakeDb.previewCount).toBe(3);
      expect((await store.read("0"))?.size).toBe(32);
    } finally { store.dispose(); }
  });

  it("resets metadata on aborted or errored writes so the next write resynchronizes", async () => {
    const fakeDb = createFakeIndexedDb({
      initialRecords: Array.from({ length: MAX_THUMBNAIL_ENTRIES - 2 }, (_, index) => ({
        key: `seed-${index}`,
        blob: makePngBlob(32),
        createdAt: index + 1,
      })),
    });
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy
      .mockReturnValueOnce(500)
      .mockReturnValueOnce(501)
      .mockReturnValueOnce(502)
      .mockReturnValueOnce(503)
      .mockReturnValueOnce(504);
    const store = createNativeThumbnailStore();

    try {
      await store.write("good-1", makePngBlob(32));
      expect(fakeDb.counts.openCursor).toBe(1);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES - 1);

      fakeDb.failNextWrite("abort");
      await expect(store.write("aborted-2", makePngBlob(32))).rejects.toThrow();
      expect(fakeDb.records.has("aborted-2")).toBe(false);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES - 1);

      // Resynchronizing from IDB sees 99 real records, so writing good-3 does not falsely evict seed-0.
      await store.write("good-3", makePngBlob(32));
      expect(fakeDb.counts.openCursor).toBe(2);
      expect(fakeDb.deletedKeys).toEqual([]);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES);
      expect(fakeDb.records.has("seed-0")).toBe(true);

      fakeDb.failNextWrite("error");
      await expect(store.write("errored-4", makePngBlob(32))).rejects.toThrow();
      expect(fakeDb.records.has("errored-4")).toBe(false);
      expect(fakeDb.records.has("seed-0")).toBe(true);

      await store.write("good-5", makePngBlob(32));
      expect(fakeDb.counts.openCursor).toBe(3);
      expect(fakeDb.records.has("seed-0")).toBe(false);
      expect(fakeDb.records.has("good-5")).toBe(true);
      expect(fakeDb.previewCount).toBe(MAX_THUMBNAIL_ENTRIES);
    } finally {
      store.dispose();
    }
  });

  it("serializes concurrent writes and resets connection/metadata on dispose", async () => {
    const fakeDb = createFakeIndexedDb();
    vi.stubGlobal("indexedDB", fakeDb.indexedDB);
    const store = createNativeThumbnailStore();

    await Promise.all([
      store.write("c1", makePngBlob(32)),
      store.write("c2", makePngBlob(32)),
      store.write("c3", makePngBlob(32)),
    ]);

    expect(fakeDb.counts.openCursor).toBe(1);
    expect(fakeDb.counts.getAll).toBe(0);
    expect(fakeDb.previewCount).toBe(3);

    store.dispose();
    expect(fakeDb.closedCount).toBe(1);
    await expect(store.write("c4", makePngBlob(32))).rejects.toThrow("预览缓存已关闭。");
  });
});
