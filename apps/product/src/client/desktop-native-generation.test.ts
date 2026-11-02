import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalSessionStore } from "../../../desktop/src/main/local-session-store.js";
import { emptyNativeGenerationDocument } from "../../../../packages/product-runtime/src/native-artifact-generation.js";
import { nativeGenerationFixture } from "../../../../scripts/test-support/native-generation.js";
import { persistDesktopNativeGeneration } from "./desktop-native-generation.js";
import type { CanvasDesktopBridge } from "./desktop-runtime.js";

it.each(["scene", "poster"] as const)("persists generated %s through SQLite before publishing the Canvas result", async kind => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-native-generation-")), path = join(directory, "canvas.sqlite3");
  let store = new LocalSessionStore(path);
  const now = "2026-11-02T00:00:00.000Z";
  try {
    store.save({ sessionId: "a", snapshot: { projectId: "project", projectName: "Generation", intent: "", prototypes: [], conversations: [] } });
    const seed = emptyNativeGenerationDocument({ kind, intent: "native generation", prototypeId: "generated", now });
    const document = nativeGenerationFixture({ document: seed, intent: "native generation", now, editScope: { scope: "document", pageId: "", objectIds: [] } }).document;
    const bridge = { artifacts: { mutate: (input: Parameters<typeof store.nativeArtifacts.mutate>[0]) => store.nativeArtifacts.mutate(input) }, sessions: { read: async (id: string) => store.read(id) } } as unknown as CanvasDesktopBridge;
    const base = { id: "generated-placement", artifactId: document.prototypeId, title: document.name, status: "draft" as const, x: 30, y: 40, width: 720, height: 480, version: 1, locked: false };
    const prototype = document.kind === "scene" ? { ...base, kind: "scene" as const, document } : { ...base, kind: "poster" as const, document };
    const saved = await persistDesktopNativeGeneration(bridge, "a", prototype);
    expect(saved.prototype).toMatchObject({ kind, id: prototype.id, x: 30, y: 40, elementRevision: 1, document: { content: document.content } });
    if (saved.prototype.kind !== "scene" && saved.prototype.kind !== "poster") throw new Error("Native result expected");
    store.close(); store = new LocalSessionStore(path);
    expect(store.read("a")!.snapshot.prototypes).toEqual([expect.objectContaining({ kind, id: prototype.id, document: saved.prototype.document })]);
    expect((await persistDesktopNativeGeneration(bridge, "a", prototype)).prototype.artifactRevisionId).toBe(saved.prototype.artifactRevisionId);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
