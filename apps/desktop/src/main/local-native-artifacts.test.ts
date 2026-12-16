import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyOperations, createAssetImport, createEmptyDocument, createEmptySpaceDocument, encodeDraft, decodeDraft } from "@societas/scene-core";
import { initialPosterScene, elementBase, materializePosterContent, applyOperations as applyPosterOperations } from "@societas/poster-core";
import type { ArtifactPlacementMutation, ArtifactPlacementMutationResult, SceneArtifactDocument, PosterArtifactDocument } from "@societas/editable-artifact-contracts";
import { LocalSessionStore } from "./local-session-store.js";

type WithoutClock<T> = T extends unknown ? Omit<T, "mutationId" | "clientTimestamp"> : never;
type MutationInput = WithoutClock<ArtifactPlacementMutation>;
const now = "2026-10-30T00:00:00.000Z";
const cleanups: (() => void)[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const snapshot = (projectId = "project-a") => ({ projectId, projectName: "Local native project", intent: "", prototypes: [] as unknown[], conversations: [] as unknown[] });
const placement = (placementId = "p1") => ({ placementId, x: 10, y: 20, width: 640, height: 480 });
const scene = (artifactId = "scene-a"): SceneArtifactDocument => ({ schemaVersion: 1, kind: "scene", prototypeId: artifactId, name: "中文模型", createdAt: now, updatedAt: now, content: createEmptyDocument() });
const target = (result: ArtifactPlacementMutationResult) => ({ placementId: result.placement!.id, artifactId: result.artifact!.artifactId, revisionId: result.revision?.revisionId ?? (result.placement as { artifactRevisionId: string }).artifactRevisionId, elementRevision: result.placement!.elementRevision });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-native-")), path = join(directory, "canvas.sqlite3"), holder = { store: new LocalSessionStore(path) };
  cleanups.push(() => { holder.store.close(); rmSync(directory, { recursive: true, force: true }); });
  holder.store.save({ sessionId: "a", snapshot: snapshot() });
  holder.store.save({ sessionId: "a2", snapshot: snapshot() });
  holder.store.save({ sessionId: "b", snapshot: snapshot("project-b") });
  return { directory, path, holder, get store() { return holder.store; }, reopen() { holder.store.close(); holder.store = new LocalSessionStore(path); },
    mutate(mutation: MutationInput, sessionId = "a") {
      return holder.store.nativeArtifacts.mutate({ sessionId, mutation: { ...mutation, mutationId: randomUUID(), clientTimestamp: now } });
    },
  };
}
const create = (f: ReturnType<typeof fixture>, document = scene()) => f.mutate({ operation: "create", document, placement: placement(), resources: [] });

describe("desktop native artifact commits", () => {
  it("preserves advanced Scene source versions and orthographic cameras across SQLite restart", async () => {
    const f = fixture(), first = await create(f), content = createEmptySpaceDocument();
    content.scene.parameters["11111111-1111-4111-8111-111111111111"] = { name: "width", expression: [{ type: "literal", value: 40, unit: "mm" }] };
    content.scene.views["top"] = { name: "Top", projection: "orthographic", orientation: "top", target: [0, 0, 0], distance: 5, verticalSpan: 2 };
    const upgraded: SceneArtifactDocument = { ...scene(), content };
    const saved = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId, document: upgraded, resources: [] });
    expect(saved.revision!.document).toMatchObject({ kind: "scene", content: upgraded.content });
    f.reopen();
    expect(f.store.nativeArtifacts.getRevision({ sessionId: "a", artifactId: "scene-a", revisionId: saved.revision!.revisionId }).revision.document).toEqual(saved.revision!.document);
    expect(f.store.nativeArtifacts.getRevision({ sessionId: "a", artifactId: "scene-a", revisionId: first.revision!.revisionId }).revision.document).toEqual(first.revision!.document);
  });
  it("commits an immutable revision, placement, snapshot and blocked outbox together", async () => {
    const f = fixture(), created = await create(f);
    expect(created).toMatchObject({ changed: true, replayed: false, boardRevision: 1, artifact: { kind: "scene" }, revision: { revisionNumber: 1 } });
    expect(f.store.read("a")?.snapshot).toMatchObject({ boardId: "a", boardRevision: 1, prototypes: [{ id: "p1", kind: "scene", document: { name: "中文模型" }, artifactRevisionId: created.revision!.revisionId, artifactHeadRevisionId: created.revision!.revisionId }] });
    expect(f.store.pendingSync().some(value => value.sessionId === "a")).toBe(false);
    expect(f.store.pendingSync({ includeBlocked: true }).find(value => value.sessionId === "a")).toMatchObject({ blockedReason: "native-artifact-transport-required", payload: { requiresNativeArtifactTransport: true } });
    f.reopen();
    expect(f.store.nativeArtifacts.getRevision({ sessionId: "a", artifactId: "scene-a", revisionId: created.revision!.revisionId }).revision.document).toEqual(created.revision!.document);
  });

  it("changes only the selected pin and keeps an optional previous placement", async () => {
    const f = fixture(), first = await create(f), source = { artifactId: "scene-a", revisionId: first.revision!.revisionId };
    await f.mutate({ operation: "place", source, placement: placement("p2") });
    const next = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: source.revisionId,
      document: { ...first.revision!.document, name: "第二版" }, resources: [], keepPreviousPlacement: placement("previous") });
    const items = f.store.read("a")!.snapshot.prototypes as Array<{ id: string; artifactRevisionId: string; artifactHeadRevisionId: string }>;
    expect(items.map(value => [value.id, value.artifactRevisionId])).toEqual([["p1", next.revision!.revisionId], ["p2", source.revisionId], ["previous", source.revisionId]]);
    expect(items.every(value => value.artifactHeadRevisionId === next.revision!.revisionId)).toBe(true);
    expect(f.store.nativeArtifacts.listRevisions({ sessionId: "a", artifactId: "scene-a", limit: 20 }).items).toHaveLength(2);
    expect(f.store.nativeArtifacts.getRevision({ sessionId: "a", ...source }).revision.document).toEqual(first.revision!.document);
    await expect(f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: source.revisionId, document: scene(), resources: [] })).rejects.toThrow(/changed/u);
  });

  it("rejects historical edits, supports fork, pin and exact-content restore", async () => {
    const f = fixture(), first = await create(f), firstId = first.revision!.revisionId;
    const second = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: firstId, document: { ...first.revision!.document, name: "New" }, resources: [] });
    const historical = await f.mutate({ operation: "pin", target: target(second), revisionId: firstId });
    await expect(f.mutate({ operation: "save", target: target(historical), expectedHeadRevisionId: second.revision!.revisionId, document: first.revision!.document, resources: [] })).rejects.toThrow(/historical pin/u);
    const fork = await f.mutate({ operation: "fork", source: { artifactId: "scene-a", revisionId: firstId }, placement: placement("fork"), name: "独立副本" });
    expect(fork.forkedFrom).toEqual({ artifactId: "scene-a", revisionId: firstId });
    expect(fork.artifact!.artifactId).not.toBe("scene-a");
    expect(fork.revision!.document.name).toBe("独立副本");
    const restored = await f.mutate({ operation: "restore", target: target(historical), expectedHeadRevisionId: second.revision!.revisionId, sourceRevisionId: firstId });
    expect(restored.revision).toMatchObject({ revisionNumber: 3, parentRevisionId: second.revision!.revisionId, restoredFromRevisionId: firstId, contentHash: first.revision!.contentHash });
    expect(restored.revision!.document).toEqual(first.revision!.document);
  });

  it("protects native placement edits and tombstones from delayed ordinary autosave", async () => {
    const f = fixture(), old = f.store.read("a")!.snapshot, first = await create(f);
    const stale = f.store.read("a")!.snapshot;
    const updated = await f.mutate({ operation: "update", target: target(first), patch: { x: 77, width: 900, locked: true } });
    f.store.save({ sessionId: "a", snapshot: { ...old, conversations: [{ text: "late but useful" }] } });
    expect(f.store.read("a")?.snapshot).toMatchObject({ boardRevision: 2, prototypes: [{ x: 77, width: 900, locked: true }], conversations: [{ text: "late but useful" }] });
    await f.mutate({ operation: "remove", target: target(updated) });
    f.store.save({ sessionId: "a", snapshot: stale });
    expect(f.store.read("a")!.snapshot.prototypes).toEqual([]);
    await expect(f.mutate({ operation: "place", source: { artifactId: "scene-a", revisionId: first.revision!.revisionId }, placement: placement() })).rejects.toThrow(/reserved/u);
    expect(f.store.nativeArtifacts.list({ sessionId: "a", limit: 10 }).items[0]?.placements).toEqual([]);
    expect(() => f.store.save({ sessionId: "a", snapshot: { ...old, prototypes: [{ id: "bypass", kind: "scene", document: scene("bypass") }] } })).toThrow(/mutation boundary/u);
  });

  it("deduplicates retries, rejects reused mutation bodies, and does not create no-op revisions", async () => {
    const f = fixture(), request: ArtifactPlacementMutation = { mutationId: "stable", clientTimestamp: now, operation: "create", document: scene(), placement: placement(), resources: [] };
    const first = await f.store.nativeArtifacts.mutate({ sessionId: "a", mutation: request });
    expect(await f.store.nativeArtifacts.mutate({ sessionId: "a", mutation: { ...request, clientTimestamp: "2026-10-30T00:00:01.000Z" } })).toEqual({ ...first, replayed: true });
    await expect(f.store.nativeArtifacts.mutate({ sessionId: "a", mutation: { ...request, document: scene("different") } })).rejects.toThrow(/different request/u);
    const noop = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...first.revision!.document, createdAt: now, updatedAt: now }, resources: [], keepPreviousPlacement: placement("not-created") });
    expect(noop).toMatchObject({ changed: false, transactionId: null, boardRevision: 1, revision: { revisionId: first.revision!.revisionId } });
    expect(f.store.read("a")?.snapshot.prototypes).toHaveLength(1);
    expect(f.store.read("a")?.localRevision).toBe(2);
  });

  it("rejects deleting a parent frame until its native placements are removed", async () => {
    const f = fixture(), framed = { ...snapshot(), frames: [{ id: "frame-a", name: "Frame", x: 0, y: 0, width: 900, height: 600 }] };
    f.store.save({ sessionId: "a", snapshot: framed });
    const created = await f.mutate({ operation: "create", document: scene(), placement: { ...placement(), parentId: "frame-a" }, resources: [] });
    const before = f.store.read("a")!;
    expect(() => f.store.save({ sessionId: "a", snapshot: { ...before.snapshot, frames: [] } })).toThrow(/请先移除画框内的原生作品实例/u);
    expect(f.store.read("a")).toEqual(before);
    await f.mutate({ operation: "remove", target: target(created) });
    f.store.save({ sessionId: "a", snapshot: { ...f.store.read("a")!.snapshot, frames: [] } });
    expect(f.store.read("a")!.snapshot).toMatchObject({ frames: [], prototypes: [] });
  });

  it("serializes concurrent saves with CAS and rechecks archive after async admission", async () => {
    const f = fixture(), first = await create(f);
    const saving = (name: string) => f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...first.revision!.document, name }, resources: [] });
    const result = await Promise.allSettled([saving("A"), saving("B")]);
    expect(result.filter(value => value.status === "fulfilled")).toHaveLength(1);
    expect(result.filter(value => value.status === "rejected")).toHaveLength(1);
    const archive = f.mutate({ operation: "create", document: scene("archived"), placement: placement("archived"), resources: [] });
    f.store.archive("a");
    await expect(archive).rejects.toThrow(/archived/u);
    expect(f.store.read("a")).toBeUndefined();
  });

  it("scopes library and mutations to the session project while sharing retained revisions", async () => {
    const f = fixture(), first = await create(f), source = { artifactId: "scene-a", revisionId: first.revision!.revisionId };
    await expect(f.mutate({ operation: "place", source, placement: placement() }, "b")).rejects.toThrow(/project/u);
    expect(f.store.nativeArtifacts.list({ sessionId: "b", limit: 10 }).items).toEqual([]);
    await f.mutate({ operation: "place", source, placement: placement("other-board") }, "a2");
    const second = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: source.revisionId, document: { ...first.revision!.document, name: "new head" }, resources: [] });
    expect(f.store.read("a2")?.snapshot.prototypes).toMatchObject([{ artifactRevisionId: source.revisionId, artifactHeadRevisionId: second.revision!.revisionId }]);
    f.store.archive("a");
    expect(f.store.nativeArtifacts.getRevision({ sessionId: "a2", ...source }).revision.document).toEqual(first.revision!.document);
  });

  it("rolls revision, manifest, placement, snapshot, receipt and outbox back together", async () => {
    const f = fixture(), first = await create(f), before = f.store.read("a"), pending = f.store.pendingSync({ includeBlocked: true });
    const db = new DatabaseSync(f.path);
    try { db.exec("CREATE TRIGGER native_outbox_failure BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END;"); }
    finally { db.close(); }
    await expect(f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId, document: { ...first.revision!.document, name: "should rollback" }, resources: [] })).rejects.toThrow(/outbox unavailable/u);
    expect(f.store.read("a")).toEqual(before);
    expect(f.store.pendingSync({ includeBlocked: true })).toEqual(pending);
    expect(f.store.nativeArtifacts.listRevisions({ sessionId: "a", artifactId: "scene-a", limit: 10 }).items).toHaveLength(1);
    const inspect = new DatabaseSync(f.path);
    try {
      expect(inspect.prepare("SELECT COUNT(*) AS n FROM desktop_artifact_manifest").get()).toMatchObject({ n: 1 });
      expect(inspect.prepare("SELECT COUNT(*) AS n FROM desktop_native_mutation").get()).toMatchObject({ n: 1 });
    } finally { inspect.close(); }
  });

  it("persists a real offline GLB draft, closes, reopens and commits verified bytes without network", async () => {
    const f = fixture(), first = await create(f), glb = new Uint8Array(readFileSync(new URL("../../../../packages/scene-core/test/fixtures/hierarchy-box.glb", import.meta.url)));
    const imported = await createAssetImport(glb, "本地模型"), edited = applyOperations((first.revision!.document as SceneArtifactDocument).content, [imported.operation]).document;
    const draft = encodeDraft(edited, new Map([[imported.operation.asset.sha256, glb]])), draftTarget = { sessionId: "a", placementId: "p1", artifactId: "scene-a" };
    const opened = f.store.artifacts.openDraft(draftTarget);
    f.store.artifacts.writeDraft({ ...draftTarget, generationId: opened.generationId, baseRevisionId: first.revision!.revisionId, kind: "scene", encoding: "canvas-scene-editor-draft/1", editSequence: 1, checkpointSequence: 0, bytes: draft });
    f.reopen();
    const restored = await decodeDraft(f.store.artifacts.openDraft(draftTarget).draft!.bytes);
    expect(restored.assets.get(imported.operation.asset.sha256)).toEqual(glb);
    const resource = { kind: "canvas-resource" as const, hash: `sha256:${imported.operation.asset.sha256}`, mediaType: "model/gltf-binary", sizeBytes: glb.length };
    f.store.artifacts.stageResource({ sessionId: "a", uploadId: "offline-upload", resource, bytes: glb });
    restored.document.scene.assets[imported.assetId]!.blob = resource;
    const saved = await f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId,
      document: { ...(first.revision!.document as SceneArtifactDocument), content: restored.document }, resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "offline-upload" } }] });
    f.reopen();
    expect(f.store.artifacts.readResource({ sessionId: "a2", resource, source: { kind: "revision", artifactId: "scene-a", revisionId: saved.revision!.revisionId } })).toEqual(glb);
    expect(f.store.read("a")?.snapshot.prototypes).toMatchObject([{ artifactRevisionId: saved.revision!.revisionId }]);
    expect(JSON.stringify(f.store.read("a")?.snapshot)).not.toContain(Buffer.from(glb).toString("base64"));
    writeFileSync(join(f.directory, "artifact-resources", resource.hash.slice(7)), new Uint8Array(glb.length));
    await expect(f.mutate({ operation: "place", source: { artifactId: "scene-a", revisionId: saved.revision!.revisionId }, placement: placement("corrupt") })).rejects.toThrow(/checksum/u);
    expect(f.store.read("a")?.snapshot.prototypes).toHaveLength(1);
  });

  it("admits real Poster image bytes, retains them on restart, and rejects false metadata", async () => {
    const f = fixture(), bytes = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/mXPo5QAAAABJRU5ErkJggg==", "base64"));
    let draft = initialPosterScene(4);
    draft.assets["image"] = { byteLength: bytes.length, width: 1, height: 1, mediaType: "image/png" };
    draft = applyPosterOperations(draft, [{ type: "addElement", pageId: "page-1", elementId: "image-element", element: { ...elementBase("图片", 200, 200), blendMode: "normal", type: "image", assetId: "image", fit: "contain", crop: { x: 0, y: 0, width: 1, height: 1 } } }]);
    const content = await materializePosterContent(draft, { image: bytes }, async request => {
      const resource = { kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(request.bytes).digest("hex")}`, mediaType: "image/png", sizeBytes: bytes.length };
      f.store.artifacts.stageResource({ sessionId: "a", uploadId: "image", resource, bytes }); return resource;
    });
    const document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "海报", createdAt: now, updatedAt: now, content };
    const resource = content.resources["image"]!;
    const first = await f.mutate({ operation: "create", document, placement: placement(), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "image" } }] });
    f.reopen();
    expect(f.store.artifacts.readResource({ sessionId: "a", resource, source: { kind: "revision", artifactId: "poster", revisionId: first.revision!.revisionId } })).toEqual(bytes);
    const invalid = structuredClone(document); invalid.content.scene.assets["image"]!.width = 2;
    await expect(f.mutate({ operation: "save", target: target(first), expectedHeadRevisionId: first.revision!.revisionId, document: invalid, resources: [{ hash: resource.hash, source: { kind: "revision", artifactId: "poster", revisionId: first.revision!.revisionId } }] })).rejects.toThrow();
    expect(f.store.nativeArtifacts.listRevisions({ sessionId: "a", artifactId: "poster", limit: 10 }).items).toHaveLength(1);
  });

  it("retains Scene-derived PNG provenance across restart and fork while rejecting forged or cross-project origins", async () => {
    const f = fixture(), source = await create(f), sourceDocument = source.revision!.document as SceneArtifactDocument;
    const bytes = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAmElEQVR4nO3QMREAIBDAsDeEIZTgHmRkoEP2Xmftc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0Bok3h0p/m5GwAAAAASUVORK5CYII=", "base64"));
    const draft = initialPosterScene(); draft.assets["image"] = { byteLength: bytes.length, width: 64, height: 64, mediaType: "image/png" };
    const content = await materializePosterContent(draft, { image: bytes }, async request => {
      const resource = { kind: "canvas-resource" as const, hash: `sha256:${request.sha256}`, mediaType: "image/png", sizeBytes: bytes.length };
      f.store.artifacts.stageResource({ sessionId: "a", uploadId: "render", resource, bytes }); return resource;
    });
    const resource = content.resources["image"]!, document: PosterArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "derived", name: "Scene海报", createdAt: now, updatedAt: now, content,
      resourceOrigins: { image: { kind: "scene-render", source: { artifactId: source.revision!.artifactId, revisionId: source.revision!.revisionId, contentHash: source.revision!.contentHash }, imageHash: resource.hash, viewId: "default", camera: structuredClone(sourceDocument.content.scene.views["default"]!), environment: structuredClone(sourceDocument.content.scene.environment), recipe: { renderer: "canvas-scene/1", width: 64, height: 64, pixelRatio: 1, format: "image/png", helpers: false, transparent: false } } } };
    const foreign = await f.mutate({ operation: "create", document: scene("foreign"), placement: placement(), resources: [] }, "b");
    const invalid = structuredClone(document);
    const invalidCamera = invalid.resourceOrigins!["image"]!.camera;
    if (invalidCamera.projection !== "perspective") throw new Error("The fixture requires a perspective camera");
    invalidCamera.fovDegrees = 60;
    await expect(f.mutate({ operation: "create", document: invalid, placement: placement("bad"), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "render" } }] })).rejects.toThrow(/camera/u);
    invalid.resourceOrigins!["image"] = { ...document.resourceOrigins!["image"]!, source: { artifactId: "foreign", revisionId: foreign.revision!.revisionId, contentHash: foreign.revision!.contentHash } };
    await expect(f.mutate({ operation: "create", document: invalid, placement: placement("bad"), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "render" } }] })).rejects.toThrow(/not found/u);
    const created = await f.mutate({ operation: "create", document, placement: placement("derived"), resources: [{ hash: resource.hash, source: { kind: "upload", uploadId: "render" } }] });
    const next = await f.mutate({ operation: "save", target: target(source), expectedHeadRevisionId: source.revision!.revisionId, document: { ...sourceDocument, name: "Later scene" }, resources: [] });
    await f.mutate({ operation: "remove", target: target(next) }); f.reopen();
    const fork = await f.mutate({ operation: "fork", source: { artifactId: "derived", revisionId: created.revision!.revisionId }, placement: placement("copy") });
    expect((fork.revision!.document as PosterArtifactDocument).resourceOrigins).toEqual(document.resourceOrigins);
    expect(f.store.artifacts.readResource({ sessionId: "a", resource, source: { kind: "revision", artifactId: fork.artifact!.artifactId, revisionId: fork.revision!.revisionId } })).toEqual(bytes);
  });

  it("lists, reads, places, forks, updates and removes non-native session prototypes without blocking sync outbox", async () => {
    const f = fixture();
    const { generateDemoHtmlPrototype, generateDemoPrototype } = await import("@societas/prototype-artifacts");
    const { prototypeFromRevision } = await import("../../../product/src/shared/artifact-projection.js");
    const htmlDoc = generateDemoHtmlPrototype({ kind: "web", prototypeId: "app-1", intent: "Workspace app", now });
    const diagramDoc = generateDemoPrototype({ kind: "diagram", prototypeId: "diagram-1", intent: "System diagram", now });
    const blankDoc = generateDemoPrototype({ kind: "blank", prototypeId: "blank-1", intent: "Scratchpad", now });
    const htmlProto = prototypeFromRevision({ revisionId: "rev-app-1", revisionNumber: 1, status: "kept", document: htmlDoc as never }, { elementId: "el-app-1", elementRevision: 1, transform: { x: 20, y: 30 } });
    const diagramProto = prototypeFromRevision({ revisionId: "rev-diagram-1", revisionNumber: 1, status: "kept", document: diagramDoc as never }, { elementId: "el-diagram-1", elementRevision: 1, transform: { x: 400, y: 30 } });
    const blankProto = prototypeFromRevision({ revisionId: "rev-blank-1", revisionNumber: 1, status: "draft", document: blankDoc as never }, { elementId: "el-blank-1", elementRevision: 1, transform: { x: 800, y: 30 } });

    f.store.save({
      sessionId: "legacy-lib",
      snapshot: { projectId: "project-legacy", projectName: "Legacy library", intent: "", prototypes: [htmlProto, diagramProto, blankProto], frames: [], conversations: [] },
    });

    const listed = f.store.nativeArtifacts.list({ sessionId: "legacy-lib", limit: 20 });
    expect(listed.items.map(item => [item.artifactId, item.kind])).toEqual([
      ["app-1", "html"],
      ["blank-1", "blank"],
      ["diagram-1", "diagram"],
    ]);
    expect(listed.items[0]?.placements).toEqual([{ boardId: "legacy-lib", placementId: "el-app-1", revisionId: "rev-app-1" }]);

    const readApp = f.store.nativeArtifacts.getRevision({ sessionId: "legacy-lib", artifactId: "app-1", revisionId: "rev-app-1" });
    expect(readApp.revision.document).toMatchObject({ kind: "html", prototypeId: "app-1" });
    expect(f.store.nativeArtifacts.listRevisions({ sessionId: "legacy-lib", artifactId: "app-1", limit: 10 }).items).toHaveLength(1);

    // Move/update non-native placement
    const moved = await f.mutate({
      operation: "update",
      target: { placementId: "el-app-1", artifactId: "app-1", revisionId: "rev-app-1", elementRevision: 1 },
      patch: { x: 120, y: 160 },
    }, "legacy-lib");
    expect(moved.placement).toMatchObject({ id: "el-app-1", type: "ui", elementRevision: 2, transform: { x: 120, y: 160 } });

    // Fork non-native artifact
    const forked = await f.mutate({
      operation: "fork",
      source: { artifactId: "app-1", revisionId: "rev-app-1" },
      placement: { placementId: "el-app-fork", x: 500, y: 500, width: 1280, height: 800 },
      name: "Forked App",
    }, "legacy-lib");
    expect(forked.forkedFrom).toEqual({ artifactId: "app-1", revisionId: "rev-app-1" });
    expect(forked.revision?.document.name).toBe("Forked App");

    // Remove original non-native placement; resource remains in library!
    const removed = await f.mutate({
      operation: "remove",
      target: { placementId: "el-app-1", artifactId: "app-1", revisionId: "rev-app-1", elementRevision: 2 },
    }, "legacy-lib");
    expect(removed.placement).toBeNull();
    const snapshotAfter = f.store.read("legacy-lib")!.snapshot;
    expect((snapshotAfter.prototypes as Array<{ id: string }>).map(item => item.id)).toEqual(["el-diagram-1", "el-blank-1", "el-app-fork"]);
    expect((f.store.nativeArtifacts.getRevision({ sessionId: "legacy-lib", artifactId: "app-1", revisionId: "rev-app-1" }).revision.document as { name: string }).name).toBe(htmlDoc.name);
    expect(f.store.nativeArtifacts.hasNativeState("legacy-lib")).toBe(false);
    expect(f.store.pendingSync().some(entry => entry.sessionId === "legacy-lib")).toBe(true);
  });
});
