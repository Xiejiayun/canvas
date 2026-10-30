import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createEmptyDocument } from "@societas/scene-core";
import { initialPosterScene, materializePosterContent } from "@societas/poster-core";
import { createTextEngine } from "@societas/poster-core/text-layout";

/** Real user-uploaded font bytes; no mocked parser or metadata enters this smoke. */
export async function prepareFixtures(root: string) {
  const timestamp = new Date().toISOString();
  const blankScene = { schemaVersion: 1, kind: "scene", prototypeId: "offline-scene", name: "Offline Scene", createdAt: timestamp, updatedAt: timestamp, content: createEmptyDocument() };
  const runtime = join(root, "apps/desktop/dist/main/poster-text-runtime");
  const manifest = JSON.parse(await readFile(join(runtime, "manifest.json"), "utf8")) as { identity: string; modules: { id: string; file: string }[] };
  const modules = Object.fromEntries(await Promise.all(manifest.modules.map(async record => [record.id, await WebAssembly.compile(await readFile(join(runtime, record.file)))])));
  const engine = await createTextEngine({ hb: modules.harfbuzz, codec: modules.codec, callbacks: modules, identity: manifest.identity });
  try {
    const bytes = new Uint8Array(await readFile(join(root, "packages/poster-core/assets/fonts/DMSans-Regular.ttf"))), prepared = await engine.prepareFontSource(bytes);
    const scene = initialPosterScene(4);
    scene.fontSources["uploaded"] = prepared.metadata;
    scene.fonts["uploaded-face"] = { ...prepared.instance, sourceId: "uploaded" };
    const uploads: { resource: unknown; bytes: number[]; uploadId: string }[] = [];
    const content = await materializePosterContent(scene, { uploaded: bytes }, async request => {
      const resource = { kind: "canvas-resource" as const, hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: bytes.length };
      uploads.push({ resource, bytes: [...bytes], uploadId: "actual-user-font" }); return resource;
    }, { validateFontSources: engine.validateFontSources });
    return { blankScene, uploads, fontPoster: { schemaVersion: 1, kind: "poster", prototypeId: "font-poster", name: "Uploaded-font Poster", createdAt: timestamp, updatedAt: timestamp, content } };
  } finally { engine.dispose(); }
}
