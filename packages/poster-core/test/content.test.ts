import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  applyOperations, assertPosterContent, bindTemplatePhoto, clonePoster, collectResourceEntries,
  exportNativePoster, hydratePosterContent, importNativePoster, instantiateTemplate,
  materializePosterContent, migratePosterSceneToV4, pageElementIds, sha256Hex, TEMPLATE_PHOTOS,
  verifyBuiltinPhoto, type PhotoResource, type PosterResourceRef,
  type PosterResourceWrite,
} from "../src/index.js";

const root = new URL("../", import.meta.url);
async function photoDocument() {
  const catalog = JSON.parse(await readFile(new URL("assets/photos/manifest.json", root), "utf8")) as PhotoResource[];
  const binding = TEMPLATE_PHOTOS["atelier-editorial-set"];
  const descriptor = catalog.find(item => item.id === binding.resource)!;
  const photo = verifyBuiltinPhoto(descriptor, new Uint8Array(await readFile(new URL(`assets/photos/${descriptor.file}`, root))));
  return bindTemplatePhoto(instantiateTemplate("atelier-editorial-set"), binding, photo);
}
function memoryStore() {
  const bytes = new Map<string, Uint8Array>();
  const store = vi.fn(async (request: PosterResourceWrite): Promise<PosterResourceRef> => {
    const ref: PosterResourceRef = { kind: "canvas-resource", hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: request.bytes.length };
    bytes.set(ref.hash, request.bytes.slice());
    return ref;
  });
  const read = async (ref: PosterResourceRef) => {
    const found = bytes.get(ref.hash);
    if (!found) throw new Error("Resource not authorized or missing");
    return found;
  };
  return { bytes, store, read };
}

describe("Canvas Poster content boundary", () => {
  it("round-trips an original six-page editable template and shared photography through JSON resource references", async () => {
    const input = await photoDocument(), storage = memoryStore();
    expect(input.scene.pageOrder).toHaveLength(6);
    const content = await materializePosterContent(input.scene, input.assets, storage.store);
    const json: unknown = JSON.parse(JSON.stringify(content));
    assertPosterContent(json);
    expect(storage.store).toHaveBeenCalledTimes(1);
    expect(Object.values(content.resources)[0].kind).toBe("canvas-resource");
    const loaded = await hydratePosterContent(json, storage.read);
    expect(loaded.scene).toEqual(input.scene);
    const id = Object.keys(input.assets)[0];
    expect(Buffer.compare(Buffer.from(loaded.assets[id]), Buffer.from(input.assets[id]))).toBe(0);
    const native = await exportNativePoster(loaded.scene, loaded.assets);
    const restored = await importNativePoster(native);
    expect(restored.scene).toEqual(input.scene);
    expect(await sha256Hex(restored.assets[id])).toBe(content.resources[id].hash.slice(7));
  });

  it.each([1, 2, 3] as const)("keeps frozen v%i native content unchanged unless structural migration is requested", async version => {
    const native = new Uint8Array(await readFile(new URL(`test/fixtures/v${version}/native-v${version}.poster`, root)));
    const imported = await importNativePoster(native);
    expect(imported.scene.schemaVersion).toBe(version);
    const storage = memoryStore();
    const content = await materializePosterContent(imported.scene, imported.assets, storage.store);
    const restored = await hydratePosterContent(JSON.parse(JSON.stringify(content)), storage.read);
    expect(restored.scene).toEqual(imported.scene);
    const migration = migratePosterSceneToV4(imported.scene);
    expect(migration.schemaVersion).toBe(4);
    expect(migration.pageOrder).toEqual(imported.scene.pageOrder);
    expect(imported.scene.schemaVersion).toBe(version);
    for (const [id, element] of Object.entries(imported.scene.elements)) {
      expect(migration.elements[id].transform).toEqual(element.transform);
      if (element.type === "text") expect(migration.elements[id]).toMatchObject({ type: "text", text: element.text });
    }
    // This structural result is not a claim that the new text layout was approved.
  });

  it("captures source state and bytes before asynchronous upload", async () => {
    const input = await photoDocument(), before = clonePoster(input.scene), storage = memoryStore();
    const assetId = Object.keys(input.assets)[0], expectedDigest = await sha256Hex(input.assets[assetId]);
    const pending = materializePosterContent(input.scene, input.assets, async request => {
      const ref = await storage.store(request);
      request.bytes.fill(0);
      request.resource.metadata.byteLength = 1;
      return ref;
    });
    input.scene.pages[input.scene.pageOrder[0]].name = "Later draft";
    input.assets[assetId].fill(0);
    const content = await pending;
    expect(content.scene).toEqual(before);
    expect(content.resources[assetId].hash).toBe(`sha256:${expectedDigest}`);
    const loaded = await hydratePosterContent(content, storage.read);
    expect(await sha256Hex(loaded.assets[assetId])).toBe(expectedDigest);
  });

  it("does not return content after denied storage or substitute upload metadata", async () => {
    const input = await photoDocument();
    await expect(materializePosterContent(input.scene, input.assets, async () => { throw new Error("Denied"); })).rejects.toThrow("Denied");
    await expect(materializePosterContent(input.scene, input.assets, async request => ({
      kind: "canvas-resource", hash: `sha256:${"0".repeat(64)}`, sizeBytes: request.bytes.length, mediaType: request.resource.metadata.mediaType,
    }))).rejects.toThrow("digest mismatch");
    expect(input.scene.pageOrder).toHaveLength(6);
  });

  it("rejects malformed, foreign, missing or surplus references before calling storage", async () => {
    const input = await photoDocument(), storage = memoryStore();
    const content = await materializePosterContent(input.scene, input.assets, storage.store);
    const id = Object.keys(content.resources)[0];
    const cases: unknown[] = [
      { ...content, format: "unidocs-poster" },
      { ...content, unexpected: true },
      { ...content, resources: {} },
      { ...content, resources: { ...content.resources, extra: content.resources[id] } },
      { ...content, resources: { [id]: { ...content.resources[id], url: "https://example.invalid/private" } } },
      { ...content, resources: { [id]: { ...content.resources[id], hash: content.resources[id].hash.slice(7) } } },
      { ...content, resources: { [id]: { ...content.resources[id], sizeBytes: 1 } } },
      { ...content, resources: { [id]: { ...content.resources[id], mediaType: "image/png" } } },
    ];
    const read = vi.fn(storage.read);
    for (const candidate of cases) await expect(hydratePosterContent(candidate, read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it("checks returned bytes even when metadata and declared lengths match", async () => {
    const input = await photoDocument(), storage = memoryStore();
    const content = await materializePosterContent(input.scene, input.assets, storage.store);
    await expect(hydratePosterContent(content, async ref => {
      const corrupted = (await storage.read(ref)).slice();
      corrupted[100] ^= 1;
      return corrupted;
    })).rejects.toThrow("integrity mismatch");
    await expect(hydratePosterContent(content, async () => { throw new Error("Denied"); })).rejects.toThrow("Denied");
  });

  it("owns references during asynchronous reads and rejects invalid image containers before upload", async () => {
    const input = await photoDocument(), storage = memoryStore();
    const content = await materializePosterContent(input.scene, input.assets, storage.store);
    const loaded = await hydratePosterContent(content, async ref => {
      content.scene.pages[content.scene.pageOrder[0]].name = "Changed after read began";
      const bytes = await storage.read(ref);
      ref.hash = `sha256:${"0".repeat(64)}`;
      return bytes;
    });
    expect(loaded.scene).toEqual(input.scene);
    input.assets[Object.keys(input.assets)[0]].fill(0);
    const store = vi.fn((request: PosterResourceWrite) => storage.store(request));
    await expect(materializePosterContent(input.scene, input.assets, store)).rejects.toThrow();
    expect(store).not.toHaveBeenCalled();
  });

  it("keeps independent page edits and locked layers in the original operation model", async () => {
    const input = await photoDocument();
    const secondPage = input.scene.pageOrder[1];
    const targetId = pageElementIds(input.scene, secondPage).find(id => input.scene.elements[id].type === "text");
    expect(targetId).toBeDefined();
    const edited = applyOperations(input.scene, [{ type: "updateText", elementId: targetId!, text: "第二页中文标题" }]);
    expect(edited.pages).toEqual(input.scene.pages);
    expect(edited.elements[targetId!]).toMatchObject({ text: "第二页中文标题" });
    for (const id of Object.keys(input.scene.elements).filter(id => id !== targetId)) expect(edited.elements[id]).toEqual(input.scene.elements[id]);
    const locked = applyOperations(edited, [{ type: "setLocked", elementId: targetId!, locked: true }]);
    expect(() => applyOperations(locked, [{ type: "updateText", elementId: targetId!, text: "Forbidden" }])).toThrow();
    expect(collectResourceEntries(locked)).toEqual(collectResourceEntries(input.scene));
  });
});
