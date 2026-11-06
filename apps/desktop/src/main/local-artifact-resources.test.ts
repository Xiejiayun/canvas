import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSessionStore } from "./local-session-store.js";
import { LocalArtifactResources } from "./local-artifact-resources.js";
import { assertArtifactIpcSender } from "./artifact-ipc.js";
import type { LocalDraftWrite } from "../shared/artifact-storage.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const bytes = new TextEncoder().encode("immutable source resource");
const ref = (value = bytes) => ({ kind: "canvas-resource" as const, hash: `sha256:${createHash("sha256").update(value).digest("hex")}`, mediaType: "application/octet-stream", sizeBytes: value.length });
const snapshot = (projectId = "project-a") => ({ projectId, projectName: "Local project", intent: "", prototypes: [], conversations: [] });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-artifact-test-")), path = join(directory, "canvas.sqlite3"), resources = join(directory, "artifact-resources");
  const holder = { store: new LocalSessionStore(path) };
  cleanups.push(() => { holder.store.close(); rmSync(directory, { recursive: true, force: true }); });
  holder.store.save({ sessionId: "a", snapshot: snapshot() });
  holder.store.save({ sessionId: "b", snapshot: snapshot("project-b") });
  holder.store.save({ sessionId: "a2", snapshot: snapshot() });
  return { directory, path, resources, holder, get store() { return holder.store; } };
}

describe("desktop artifact resources", () => {
  it("persists exact immutable bytes outside snapshots and verifies them after restart", () => {
    const f = fixture();
    expect(f.store.artifacts.stageResource({ sessionId: "a", uploadId: "upload-1", resource: ref(), bytes }).replayed).toBe(false);
    expect(f.store.artifacts.stageResource({ sessionId: "a", uploadId: "upload-1", resource: ref(), bytes }).replayed).toBe(true);
    expect(readdirSync(f.resources)).toEqual([ref().hash.slice(7)]);
    expect(JSON.stringify(f.store.read("a")?.snapshot)).not.toContain("immutable source");
    f.store.close(); f.holder.store = new LocalSessionStore(f.path);
    expect(f.store.artifacts.readResource({ sessionId: "a", resource: ref(), source: { kind: "upload", uploadId: "upload-1" } })).toEqual(bytes);
  });

  it("rejects wrong bytes, reused upload identities, guessed hashes and cross-project contexts", () => {
    const { store } = fixture();
    expect(() => store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes: new Uint8Array([0]) })).toThrow(/checksum/u);
    store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes });
    const other = new Uint8Array([1]);
    expect(() => store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(other), bytes: other })).toThrow(/different content/u);
    for (const sessionId of ["b", "a2"]) expect(() => store.artifacts.readResource({ sessionId, resource: ref(), source: { kind: "upload", uploadId: "u" } })).toThrow(/authorized context/u);
    expect(() => store.artifacts.readResource({ sessionId: "a", resource: ref(), source: {} as never })).toThrow(/context/u);
    expect(() => store.artifacts.stageResource({ sessionId: "a", uploadId: "u2", resource: { ...ref(), hash: "../../file" }, bytes })).toThrow();
    expect(() => store.save({ sessionId: "a", snapshot: snapshot("project-b") })).toThrow(/project identity/u);
  });

  it("atomically retains exact revision manifests and survives removal of their original canvas", () => {
    const f = fixture();
    f.store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes });
    const db = new DatabaseSync(f.path);
    try {
      const local = new LocalArtifactResources(db, f.resources);
      expect(() => local.attachRevisionManifest("a", "artifact", "r1", [ref()], [{ resource: ref(), source: { kind: "upload", uploadId: "u" } }])).toThrow(/transaction/u);
      db.exec("BEGIN IMMEDIATE");
      local.attachRevisionManifest("a", "artifact", "r1", [ref()], [{ resource: ref(), source: { kind: "upload", uploadId: "u" } }]);
      db.exec("COMMIT");
      expect(local.readResource({ sessionId: "a2", resource: ref(), source: { kind: "revision", artifactId: "artifact", revisionId: "r1" } })).toEqual(bytes);
      expect(() => local.readResource({ sessionId: "b", resource: ref(), source: { kind: "revision", artifactId: "artifact", revisionId: "r1" } })).toThrow(/authorized context/u);
      f.store.archive("a");
      expect(local.readResource({ sessionId: "a2", resource: ref(), source: { kind: "revision", artifactId: "artifact", revisionId: "r1" } })).toEqual(bytes);
    } finally { db.close(); }
  });

  it("rolls manifest retention back with the owning save transaction and refuses mutation of a committed manifest", () => {
    const f = fixture();
    f.store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes });
    const db = new DatabaseSync(f.path);
    try {
      const local = new LocalArtifactResources(db, f.resources), binding = { resource: ref(), source: { kind: "upload" as const, uploadId: "u" } };
      db.exec("BEGIN IMMEDIATE"); local.attachRevisionManifest("a", "artifact", "rolled-back", [ref()], [binding]); db.exec("ROLLBACK");
      expect(() => local.readResource({ sessionId: "a", resource: ref(), source: { kind: "revision", artifactId: "artifact", revisionId: "rolled-back" } })).toThrow(/authorized context/u);
      db.exec("BEGIN IMMEDIATE"); local.attachRevisionManifest("a", "artifact", "r1", [ref()], [binding]); db.exec("COMMIT");
      db.exec("BEGIN IMMEDIATE");
      expect(() => local.attachRevisionManifest("a", "artifact", "r1", [], [])).toThrow(/cannot change/u);
      expect(() => local.attachRevisionManifest("a", "artifact", "r2", [ref()], [])).toThrow(/exactly cover/u);
      db.exec("ROLLBACK");
    } finally { db.close(); }
  });

  it("reports corrupt resource bytes without silently replacing the original", () => {
    const f = fixture();
    f.store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes });
    const path = join(f.resources, ref().hash.slice(7)), corrupt = Uint8Array.from(bytes, () => 0);
    writeFileSync(path, corrupt);
    expect(() => f.store.artifacts.readResource({ sessionId: "a", resource: ref(), source: { kind: "upload", uploadId: "u" } })).toThrow(/checksum/u);
    expect(() => f.store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes })).toThrow(/checksum/u);
    expect(readFileSync(path)).toEqual(Buffer.from(corrupt));
  });

  it("recovers complete draft bytes and fences delayed cleanup from prior editor generations", () => {
    const f = fixture(), target = { sessionId: "a", placementId: "p1", artifactId: "artifact" };
    const opened = f.store.artifacts.openDraft(target);
    const write: LocalDraftWrite = { ...target, generationId: opened.generationId, kind: "poster", baseRevisionId: "r1", encoding: "canvas.poster.draft/v4", editSequence: 4, checkpointSequence: 0, bytes };
    expect(f.store.artifacts.writeDraft(write)).toEqual({ replayed: false });
    expect(f.store.artifacts.writeDraft(write)).toEqual({ replayed: true });
    f.store.close(); f.holder.store = new LocalSessionStore(f.path);
    const reopened = f.store.artifacts.openDraft(target);
    expect(reopened.draft).toMatchObject({ bytes, editSequence: 4, baseRevisionId: "r1", encoding: write.encoding });
    expect(reopened.generationId).not.toBe(opened.generationId);
    expect(() => f.store.artifacts.writeDraft({ ...write, checkpointSequence: 1 })).toThrow(/stale/u);
    expect(() => f.store.artifacts.clearDraft({ ...target, generationId: opened.generationId, checkpointSequence: 2 })).toThrow(/stale/u);
    // Opening and closing before a new checkpoint must not replace the retained edit sequence.
    expect(f.store.artifacts.openDraft(target).draft).toMatchObject({ editSequence: 4, bytes });
  });

  it("separates editor operation count from checkpoint order when a successful save advances its base", () => {
    const { store } = fixture(), target = { sessionId: "a", placementId: "p", artifactId: "artifact" };
    const { generationId } = store.artifacts.openDraft(target);
    const write: LocalDraftWrite = { ...target, generationId, kind: "scene", baseRevisionId: "r1", encoding: "scene-draft/1", editSequence: 3, checkpointSequence: 0, bytes };
    store.artifacts.writeDraft(write);
    const newBytes = new Uint8Array([9, 8, 7]);
    expect(() => store.artifacts.writeDraft({ ...write, bytes: newBytes })).toThrow(/conflicts/u);
    store.artifacts.writeDraft({ ...write, baseRevisionId: "r2", bytes: newBytes, checkpointSequence: 1 });
    expect(() => store.artifacts.writeDraft(write)).toThrow(/conflicts/u);
    expect(store.artifacts.openDraft(target).draft).toMatchObject({ baseRevisionId: "r2", editSequence: 3, bytes: newBytes });
  });

  it("retains a clear tombstone, isolates placements and rejects late writes to archived sessions", () => {
    const { store } = fixture(), target = { sessionId: "a", placementId: "p", artifactId: "artifact" };
    const { generationId } = store.artifacts.openDraft(target), write: LocalDraftWrite = { ...target, generationId, kind: "poster", baseRevisionId: "r1", encoding: "zip", editSequence: 1, checkpointSequence: 0, bytes };
    store.artifacts.writeDraft(write);
    expect(store.artifacts.openDraft({ ...target, placementId: "p2" }).draft).toBeUndefined();
    expect(() => store.artifacts.clearDraft({ ...target, generationId, checkpointSequence: 0 })).toThrow(/stale/u);
    store.artifacts.clearDraft({ ...target, generationId, checkpointSequence: 1 });
    store.artifacts.clearDraft({ ...target, generationId, checkpointSequence: 1 });
    expect(() => store.artifacts.writeDraft(write)).toThrow(/conflicts/u);
    expect(store.artifacts.openDraft(target).draft).toBeUndefined();
    store.archive("a");
    expect(() => store.artifacts.openDraft(target)).toThrow(/archived/u);
    expect(() => store.artifacts.stageResource({ sessionId: "a", uploadId: "u", resource: ref(), bytes })).toThrow(/archived/u);
  });

  it("upgrades schema 2 to schema 7 without rewriting its sessions", () => {
    const f = fixture();
    f.store.close();
    const previous = new DatabaseSync(f.path);
    // Reconstruct the old schema by removing every table introduced after it.
    previous.exec("DROP TABLE desktop_generation_receipt; DROP TABLE desktop_native_user_review; DROP TABLE desktop_native_mutation; DROP TABLE desktop_native_placement; DROP TABLE desktop_native_board; DROP TABLE desktop_native_revision; DROP TABLE desktop_native_artifact; DROP TABLE desktop_artifact_draft; DROP TABLE desktop_artifact_manifest; DROP TABLE desktop_artifact_resource; PRAGMA user_version = 2;");
    previous.close();
    f.holder.store = new LocalSessionStore(f.path);
    const db = new DatabaseSync(f.path);
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
      expect(f.store.read("a")?.snapshot).toEqual(snapshot());
    } finally { db.close(); }
  });

  it("permits only the known top-level local renderer to use resource IPC", () => {
    const rendererUrl = "file:///C:/Canvas/index.html", allowed = { knownSender: true, mainFrame: true, url: `${rendererUrl}#/canvas` };
    expect(() => assertArtifactIpcSender(allowed, rendererUrl)).not.toThrow();
    for (const change of [{ knownSender: false }, { mainFrame: false }, { url: "https://example.com" }, { url: "file:///C:/unrelated.html" }, { url: "about:srcdoc" }]) expect(() => assertArtifactIpcSender({ ...allowed, ...change }, rendererUrl)).toThrow();
  });

  it("adds native and generation tables without changing schema 3 resources or retained drafts", () => {
    const f = fixture(), draftTarget = { sessionId: "a", placementId: "p", artifactId: "artifact" };
    f.store.artifacts.stageResource({ sessionId: "a", uploadId: "retained", resource: ref(), bytes });
    const { generationId } = f.store.artifacts.openDraft(draftTarget);
    f.store.artifacts.writeDraft({ ...draftTarget, generationId, baseRevisionId: "r1", kind: "scene", encoding: "draft", bytes, editSequence: 4, checkpointSequence: 2 });
    f.store.close();
    const previous = new DatabaseSync(f.path);
    previous.exec("DROP TABLE desktop_generation_receipt; DROP TABLE desktop_native_user_review; DROP TABLE desktop_native_mutation; DROP TABLE desktop_native_placement; DROP TABLE desktop_native_board; DROP TABLE desktop_native_revision; DROP TABLE desktop_native_artifact; PRAGMA user_version = 3;");
    previous.close();
    f.holder.store = new LocalSessionStore(f.path);
    expect(f.store.read("a")?.snapshot).toEqual(snapshot());
    expect(f.store.artifacts.readResource({ sessionId: "a", resource: ref(), source: { kind: "upload", uploadId: "retained" } })).toEqual(bytes);
    expect(f.store.artifacts.openDraft(draftTarget).draft).toMatchObject({ bytes, editSequence: 4, baseRevisionId: "r1" });
    expect(f.store.nativeArtifacts.list({ sessionId: "a", limit: 10 }).items).toEqual([]);
  });
});
