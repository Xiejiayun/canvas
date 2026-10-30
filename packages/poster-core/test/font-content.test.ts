import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTextEngine } from "../src/upstream/text-layout/index.js";
import {
  applyOperations, exportNativePoster, hydratePosterContent, importNativePoster,
  materializePosterContent, sha256Hex, type PosterResourceWrite,
} from "../src/index.js";
import { richScene } from "./upstream/v4-test-support.js";
import { validatePosterFontSources } from "../src/node.js";

const root = new URL("../", import.meta.url);
let engine: Awaited<ReturnType<typeof createTextEngine>>;
beforeAll(async () => {
  const directory = new URL("assets/text-runtime/", root);
  const manifest = JSON.parse(await readFile(new URL("manifest.json", directory), "utf8")) as {
    identity: string; modules: { id: string; file: string; byteLength: number; sha256: string }[];
  };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => {
    const bytes = new Uint8Array(await readFile(new URL(record.file, directory)));
    expect(bytes.length).toBe(record.byteLength);
    expect(await sha256Hex(bytes)).toBe(record.sha256);
    return [record.id, new WebAssembly.Module(bytes)];
  })));
  engine = await createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: manifest.identity });
});
afterAll(() => engine?.dispose());

describe("real user-font resource admission", () => {
  it("requires the existing font engine and retains original font bytes across Canvas/native formats", async () => {
    const bytes = new Uint8Array(await readFile(new URL("assets/fonts/DMSans-Regular.ttf", root)));
    const prepared = await engine.prepareFontSource(bytes);
    let scene = richScene("Canvas poster");
    scene.fontSources.uploaded = prepared.metadata;
    scene.fonts["uploaded-face"] = { ...prepared.instance, sourceId: "uploaded" };
    scene = applyOperations(scene, [{ type: "setTextStyle", elementId: "text", patch: { fontId: "uploaded-face" } }]);
    const assets = { uploaded: bytes };
    const store = vi.fn(async (request: PosterResourceWrite) => ({
      kind: "canvas-resource" as const, hash: `sha256:${request.sha256}`,
      sizeBytes: request.bytes.length, mediaType: request.resource.metadata.mediaType,
    }));
    await expect(materializePosterContent(scene, assets, store)).rejects.toThrow("字体准入");
    expect(store).not.toHaveBeenCalled();
    const admission = { validateFontSources: engine.validateFontSources };
    const content = await materializePosterContent(scene, assets, store, admission);
    expect(content.resources.uploaded.hash).toBe(`sha256:${prepared.metadata.digest}`);
    await expect(hydratePosterContent(content, async () => bytes)).rejects.toThrow("字体准入");
    const loaded = await hydratePosterContent(content, async () => bytes, admission);
    await hydratePosterContent(content, async () => bytes, { validateFontSources: validatePosterFontSources });
    const native = await exportNativePoster(loaded.scene, loaded.assets, admission);
    const restored = await importNativePoster(native, admission);
    expect(restored.scene).toEqual(scene);
    expect(await sha256Hex(restored.assets.uploaded)).toBe(prepared.metadata.digest);
    const wrongIdentity = { ...content, resources: { uploaded: { ...content.resources.uploaded, hash: `sha256:${"0".repeat(64)}` } } };
    await expect(hydratePosterContent(wrongIdentity, async () => bytes, admission)).rejects.toThrow("resource reference");
    const wrongFontMetadata = structuredClone(content);
    wrongFontMetadata.scene.fonts["uploaded-face"].family = "Forged family";
    await expect(hydratePosterContent(wrongFontMetadata, async () => bytes, { validateFontSources: validatePosterFontSources })).rejects.toThrow("与源文件");
    // Rejection does not poison subsequent admission or retain an invalid font.
    await hydratePosterContent(content, async () => bytes, { validateFontSources: validatePosterFontSources });
  });
});
