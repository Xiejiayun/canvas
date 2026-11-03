import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { applyOperations as editPoster, elementBaseV4, initialPosterScene, materializePosterContent, type InlineStyle } from "../../packages/poster-core/src/index.js";
import { createTextEngine } from "../../packages/poster-core/dist/text-layout/index.js";
import { applyOperations as editScene, createAssetImport, createEmptyDocument } from "../../packages/scene-core/src/index.js";
import { triangleFixture } from "../../packages/scene-core/test/glb-fixtures.js";
import type { NativeArtifactDocument } from "../../packages/editable-artifact-contracts/src/index.js";
import type { AuthorizedArtifactResource } from "../../packages/persistence-postgres/src/index.js";

/** Real admitted bytes: uploaded font + image, or imported GLB without primitives. */
export async function nativeVariantSource(kind: "poster" | "scene", prototypeId = `saved-${kind}`): Promise<{ document: NativeArtifactDocument; resources: AuthorizedArtifactResource[] }> {
  const now = "2026-11-04T00:00:00.000Z";
  const envelope = { schemaVersion: 1 as const, prototypeId, name: `Saved ${kind} with resources`, createdAt: now, updatedAt: now };
  if (kind === "scene") {
    const bytes = triangleFixture().bytes;
    const imported = await createAssetImport(bytes, "Imported triangle");
    const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
    imported.operation.asset.blob = resource;
    const content = editScene(createEmptyDocument(), [imported.operation, { type: "saveView", id: "default", view: { name: "Imported mesh", projection: "perspective", position: [2.5, 3.5, 7], target: [2.5, 3.5, 4], fovDegrees: 45 } }]).document;
    return { document: { ...envelope, kind, content }, resources: [{ resource, bytes }] };
  }
  const root = new URL("../../packages/poster-core/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("assets/text-runtime/manifest.json", root), "utf8")) as { identity: string; modules: { id: string; file: string }[] };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => [record.id, await WebAssembly.compile(await readFile(new URL(`assets/text-runtime/${record.file}`, root)))])));
  const engine = await createTextEngine({ hb: modules.harfbuzz!, codec: modules.codec!, callbacks: modules, identity: manifest.identity });
  try {
    const font = new Uint8Array(await readFile(new URL("assets/fonts/DMSans-Regular.ttf", root)));
    const prepared = await engine.prepareFontSource(font);
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");
    const text = "Retain my uploaded font";
    const style: InlineStyle = { fontId: "noto-regular", fontSize: 24, fill: "#112233", letterSpacing: 0, italic: false, underline: false, strikethrough: false };
    let scene = editPoster(initialPosterScene(4), [{ type: "addElement", pageId: "page-1", elementId: "text", element: {
      ...elementBaseV4("Saved text", 500, 100), type: "text", text, defaultStyle: style, runs: [{ start: 0, end: text.length, style }], paragraph: { align: "left", verticalAlign: "top", lineHeight: 1.2 }, flow: { kind: "box" },
    } }]);
    scene.fontSources.uploaded = prepared.metadata;
    scene.fonts["uploaded-face"] = { ...prepared.instance, sourceId: "uploaded" };
    scene.assets.photo = { byteLength: image.length, mediaType: "image/png", width: 1, height: 1 };
    scene = editPoster(scene, [
      { type: "setTextStyle", elementId: "text", patch: { fontId: "uploaded-face" } },
      { type: "addElement", pageId: "page-1", elementId: "photo-layer", element: { ...elementBaseV4("Saved image", 240, 240), transform: [1, 0, 0, 1, 40, 160], type: "image", assetId: "photo", fit: "contain", crop: { x: 0, y: 0, width: 1, height: 1 } } },
      { type: "duplicatePage", pageId: "page-1", newPageId: "page-2", name: "Preserved second page", elementIdMap: { text: "text-2", "photo-layer": "photo-layer-2" } },
    ]);
    const resources: AuthorizedArtifactResource[] = [];
    const content = await materializePosterContent(scene, { uploaded: font, photo: image }, async input => {
      const resource = { kind: "canvas-resource" as const, hash: `sha256:${input.sha256}`, mediaType: input.resource.metadata.mediaType, sizeBytes: input.bytes.length };
      resources.push({ resource, bytes: input.bytes }); return resource;
    }, { validateFontSources: engine.validateFontSources });
    return { document: { ...envelope, kind, content }, resources };
  } finally { engine.dispose(); }
}
