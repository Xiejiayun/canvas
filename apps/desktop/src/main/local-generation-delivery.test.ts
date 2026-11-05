import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { desktopGenerationActorId } from "./desktop-generation-journal.js";
import { LocalSessionStore, type WorkspaceSnapshotRecord } from "./local-session-store.js";

const directories: string[] = [], stores: LocalSessionStore[] = [], databases: DatabaseSync[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) if (database.isOpen) database.close();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    const absolute = resolve(directory); assert.equal(dirname(absolute), resolve(tmpdir())); assert.ok(absolute.includes("canvas-generation-delivery-"));
    rmSync(absolute, { recursive: true });
  }
});
const snapshot: WorkspaceSnapshotRecord = { projectId: "project", projectName: "Original Canvas", intent: "Original brief", prototypes: [{ id: "unrelated", title: "Keep this work" }], conversations: [{ id: "before", text: "Keep this conversation" }], frames: [{ id: "frame", title: "Keep this frame" }] };
const generated = { id: "original-target", artifactId: "original-target", generationId: "submission", title: "Retained result", x: 15, y: 35 };
const merge = (saved: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord => ({ ...saved, prototypes: [...saved.prototypes, generated] });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-generation-delivery-")); directories.push(directory);
  const path = join(directory, "canvas.sqlite3"), store = new LocalSessionStore(path); stores.push(store); store.setActiveAccount("owner");
  const initial = store.save({ sessionId: "session", snapshot, expectedAccountId: "owner", expectedLocalRevision: 0 });
  const scope = { sessionId: "session", projectId: "project", actorId: desktopGenerationActorId("owner") };
  store.generationJournal.prepare({ scope, id: "submission", input: { originalPrompt: "Keep the original target" } });
  const token = store.generationJournal.claim(scope, "submission")!;
  store.generationJournal.complete(scope, "submission", token, { document: generated });
  const database = new DatabaseSync(path); databases.push(database); database.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  const input = { scope, submissionId: "submission", expectedAccountId: "owner", expectedLocalRevision: initial.localRevision };
  const reopen = () => { const reopened = new LocalSessionStore(path); stores.push(reopened); reopened.setActiveAccount("owner"); return reopened; };
  return { path, store, database, scope, input, reopen };
}
function data(database: DatabaseSync) {
  return { sessions: database.prepare("SELECT * FROM desktop_session").all(), outbox: database.prepare("SELECT * FROM sync_outbox").all(), generations: database.prepare("SELECT * FROM desktop_generation_receipt").all() };
}

it("rejects a stale snapshot from another SQLite connection without changing the session or sync outbox", () => {
  const f = fixture(), other = f.reopen();
  const latest = other.save({ sessionId: "session", snapshot: { ...snapshot, projectName: "Newer title" }, expectedLocalRevision: 1, expectedAccountId: "owner" });
  expect(latest.localRevision).toBe(2);
  const before = data(f.database);
  for (const expectedLocalRevision of [0, 1, -1, 2.5, NaN, undefined]) expect(() => f.store.save({ sessionId: "session", snapshot, expectedLocalRevision, expectedAccountId: "owner" })).toThrow(/Canvas changed/);
  expect(() => f.store.save({ sessionId: "missing", snapshot, expectedLocalRevision: 1 })).toThrow(/Canvas changed/);
  expect(data(f.database)).toEqual(before);
  // Existing consumers remain compatible until their read/write revision is wired.
  expect(f.store.save({ sessionId: "legacy", snapshot }).localRevision).toBe(1);
});

it("applies stale renderer changes without deleting a newly delivered result, even after restarting", () => {
  const f = fixture(), other = f.reopen();
  other.deliverGeneration(f.input, merge);
  const local = { ...snapshot, projectName: "Renamed while generation completed", prototypes: [{ ...snapshot.prototypes[0] as object, x: 72 }] };
  const saved = f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: local, expectedAccountId: "owner" });
  expect(saved.snapshot).toEqual({ ...local, prototypes: [...local.prototypes, generated] });
  expect(f.reopen().read("session")).toEqual(saved);
  const before = data(f.database);
  expect(f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: local, expectedAccountId: "owner" })).toEqual(saved);
  expect(data(f.database)).toEqual(before);
  expect(f.store.generationJournal.read(f.scope, "submission")?.delivery?.localRevision).toBe(2);
});

it("keeps unrelated object changes and explicit deletion from two renderer snapshots", () => {
  const f = fixture();
  const first = { ...snapshot, prototypes: [{ ...snapshot.prototypes[0] as object, x: 72 }], conversations: [] };
  f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: first, expectedAccountId: "owner" });
  const second = { ...snapshot, prototypes: [{ ...snapshot.prototypes[0] as object, title: "New title" }], frames: [] };
  const result = f.reopen().saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: second, expectedAccountId: "owner" });
  expect(result.snapshot).toMatchObject({ prototypes: [{ id: "unrelated", title: "New title", x: 72 }], frames: [], conversations: [] });
});

it("rejects conflicting edits and deletion atomically without losing either saved work or generation receipts", () => {
  const f = fixture();
  const remote = { ...snapshot, prototypes: [{ ...snapshot.prototypes[0] as object, title: "Saved elsewhere" }] };
  f.reopen().saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: remote, expectedAccountId: "owner" });
  const before = data(f.database);
  for (const prototypes of [[], [{ ...snapshot.prototypes[0] as object, title: "Unsaved local edit" }]]) {
    expect(() => f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: { ...snapshot, prototypes }, expectedAccountId: "owner" })).toThrow(/相同内容/);
    expect(data(f.database)).toEqual(before);
  }
  // Adjusting the local conflicting value to the saved one allows other edits
  // to be retried, without treating the entire stale snapshot as authoritative.
  expect(f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot: { ...remote, projectName: "Preserved local title" }, expectedAccountId: "owner" }).snapshot.projectName).toBe("Preserved local title");
});

it("rechecks account and project before merging any renderer changes", () => {
  const f = fixture(), before = data(f.database);
  for (const change of [{ expectedAccountId: null }, { baseSnapshot: { ...snapshot, projectId: "other" } }, { snapshot: { ...snapshot, projectId: "other" } }, { sessionId: "missing" }]) {
    expect(() => f.store.saveChanges({ sessionId: "session", baseSnapshot: snapshot, snapshot, expectedAccountId: "owner", ...change })).toThrow();
    expect(data(f.database)).toEqual(before);
  }
});

it("commits the merged result and its receipt once, then preserves later edits and deletion after reopening", () => {
  const f = fixture(), apply = vi.fn(merge);
  const first = f.store.deliverGeneration(f.input, apply);
  expect(first).toMatchObject({ replayed: false, session: { localRevision: 2, snapshot: { ...snapshot, prototypes: [...snapshot.prototypes, generated] } } });
  expect(f.store.generationJournal.read(f.scope, "submission")).toMatchObject({ state: "completed", delivery: { localRevision: 2, committedAt: expect.any(String) } });
  expect(f.store.pendingSync()[0]?.payload).toMatchObject({ localRevision: 2, snapshot: first.session.snapshot });
  f.store.save({ sessionId: "session", snapshot: { ...first.session.snapshot, projectName: "User renamed it", prototypes: snapshot.prototypes }, expectedLocalRevision: 2 });
  const reopened = f.reopen(), before = data(f.database);
  const repeat = reopened.deliverGeneration(f.input, apply);
  expect(repeat).toMatchObject({ replayed: true, session: { localRevision: 3, snapshot: { projectName: "User renamed it", prototypes: snapshot.prototypes } } });
  expect(apply).toHaveBeenCalledTimes(1); expect(data(f.database)).toEqual(before);
  expect(reopened.generationJournal.read(f.scope, "submission")?.result).toEqual({ document: generated });
});

it("rejects a stale delivery before invoking its merger and allows an explicit reread without losing other work", () => {
  const f = fixture(), other = f.reopen(), apply = vi.fn(merge);
  other.save({ sessionId: "session", snapshot: { ...snapshot, projectName: "Concurrent work", prototypes: [...snapshot.prototypes, { id: "another-result" }] }, expectedLocalRevision: 1 });
  const before = data(f.database);
  expect(() => f.store.deliverGeneration(f.input, apply)).toThrow(/Canvas changed/);
  expect(apply).not.toHaveBeenCalled(); expect(data(f.database)).toEqual(before);
  const current = f.store.read("session")!;
  const delivered = f.store.deliverGeneration({ ...f.input, expectedLocalRevision: current.localRevision }, apply);
  expect(delivered.session.snapshot).toMatchObject({ projectName: "Concurrent work", prototypes: [...snapshot.prototypes, { id: "another-result" }, generated], frames: snapshot.frames, conversations: snapshot.conversations });
  expect(other.deliverGeneration(f.input, apply).replayed).toBe(true); expect(apply).toHaveBeenCalledTimes(1);
});

it("rolls the session and outbox back if the delivery receipt cannot be saved, then retries the retained result", () => {
  const f = fixture(), before = data(f.database);
  f.database.exec("CREATE TRIGGER fail_delivery BEFORE UPDATE OF delivered_at ON desktop_generation_receipt BEGIN SELECT RAISE(ABORT, 'controlled receipt write failure'); END;");
  expect(() => f.store.deliverGeneration(f.input, merge)).toThrow(/controlled receipt write failure/);
  expect(data(f.database)).toEqual(before);
  f.database.exec("DROP TRIGGER fail_delivery;");
  expect(f.store.deliverGeneration(f.input, merge).session.localRevision).toBe(2);
});

it("preserves the original receipt and Canvas when target validation or snapshot validation fails", () => {
  const f = fixture(), before = data(f.database);
  expect(() => f.store.deliverGeneration(f.input, (saved, record) => { saved.prototypes.push({ id: "not-saved" }); record.result!.document = {}; throw new Error("The original edit target changed"); })).toThrow(/target changed/);
  expect(() => f.store.deliverGeneration(f.input, saved => ({ ...saved, projectId: "another-project" }))).toThrow(/project identity/);
  expect(() => f.store.deliverGeneration(f.input, saved => ({ ...saved, prototypes: undefined } as never))).toThrow(/must be arrays/);
  expect(data(f.database)).toEqual(before);
});

it("enforces the current account, original scope and saved completed state before any delivery", () => {
  const f = fixture(), apply = vi.fn(merge), before = data(f.database);
  f.store.generationJournal.prepare({ scope: f.scope, id: "prepared", input: {} });
  for (const input of [{ ...f.input, expectedAccountId: null }, { ...f.input, expectedAccountId: undefined } as never, { ...f.input, scope: { ...f.scope, actorId: "desktop:local" } }, { ...f.input, scope: { ...f.scope, projectId: "other-project" } }, { ...f.input, submissionId: "prepared" }]) expect(() => f.store.deliverGeneration(input, apply)).toThrow();
  f.store.setActiveAccount("different-account"); expect(() => f.store.deliverGeneration(f.input, apply)).toThrow(/account changed/);
  expect(data(f.database).sessions).toEqual(before.sessions); expect(data(f.database).outbox).toEqual(before.outbox); expect(apply).not.toHaveBeenCalled();
  f.store.setActiveAccount("owner"); f.store.deliverGeneration(f.input, merge); f.store.archive("session");
  expect(() => f.store.deliverGeneration(f.input, apply)).toThrow(/unavailable/); expect(apply).not.toHaveBeenCalled();
});

it("upgrades schema 6 with completed and unknown results without rewriting existing bytes", () => {
  const f = fixture();
  f.store.generationJournal.prepare({ scope: f.scope, id: "unknown", input: {} }); f.store.generationJournal.claim(f.scope, "unknown");
  f.store.close(); stores.splice(stores.indexOf(f.store), 1);
  f.database.exec("ALTER TABLE desktop_generation_receipt DROP COLUMN delivered_revision; ALTER TABLE desktop_generation_receipt DROP COLUMN delivered_at; PRAGMA user_version=6;");
  const before = data(f.database);
  const reopened = f.reopen(), after = data(f.database);
  expect(after.sessions).toEqual(before.sessions); expect(after.outbox).toEqual(before.outbox);
  expect(after.generations.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith("delivered_"))))).toEqual(before.generations);
  expect(f.database.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
  expect(reopened.generationJournal.read(f.scope, "submission")?.delivery).toBeUndefined();
  expect(reopened.generationJournal.read(f.scope, "unknown")?.state).toBe("started");
});

it("rolls a failed version 7 migration back and keeps damaged delivery rows for explicit resolution", () => {
  const f = fixture(); f.store.close(); stores.splice(stores.indexOf(f.store), 1);
  f.database.exec("ALTER TABLE desktop_generation_receipt DROP COLUMN delivered_revision; ALTER TABLE desktop_generation_receipt DROP COLUMN delivered_at; ALTER TABLE desktop_generation_receipt ADD COLUMN delivered_revision INTEGER; PRAGMA user_version=6;");
  const before = data(f.database);
  expect(() => new LocalSessionStore(f.path)).toThrow();
  expect(f.database.prepare("PRAGMA user_version").get()).toEqual({ user_version: 6 }); expect(data(f.database)).toEqual(before);
  f.database.exec("ALTER TABLE desktop_generation_receipt DROP COLUMN delivered_revision;");
  const reopened = f.reopen();
  f.database.exec("UPDATE desktop_generation_receipt SET delivered_at='unreadable-time', delivered_revision=1;");
  const damaged = data(f.database);
  expect(reopened.generationJournal.list(f.scope)).toEqual({ records: [], unreadable: 1 });
  expect(() => reopened.deliverGeneration(f.input, merge)).toThrow(/damaged/); expect(data(f.database)).toEqual(damaged);
});
