import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { LocalSessionStore } from "./local-session-store";

function snapshot(title = "Architecture review") {
  return {
    projectId: "project-local-1",
    projectName: title,
    intent: "Map the system",
    prototypes: [{ id: "prototype-1", kind: "diagram" }],
    frames: [],
    conversations: [{ id: "message-1", role: "user", text: "Map it", createdAt: "2026-08-13T00:00:00.000Z" }],
  };
}

describe("LocalSessionStore", () => {
  it("saves, lists, reads, and revisions durable workspace snapshots", () => {
    const store = new LocalSessionStore(":memory:");
    const first = store.save({ sessionId: "session-1", snapshot: snapshot() });
    const second = store.save({ sessionId: "session-1", snapshot: snapshot("Architecture review v2") });

    expect(first.localRevision).toBe(1);
    expect(second.localRevision).toBe(2);
    expect(store.pendingSyncCount()).toBe(1);
    expect(store.list()).toEqual([second]);
    expect(store.read("session-1")?.snapshot.projectName).toBe("Architecture review v2");
    store.close();
  });

  it("archives without deleting the local database record", () => {
    const store = new LocalSessionStore(":memory:");
    store.save({ sessionId: "session-1", snapshot: snapshot() });
    store.archive("session-1");

    expect(store.list()).toEqual([]);
    expect(store.read("session-1")).toBeUndefined();
    expect(store.pendingSyncCount()).toBe(1);
    store.close();
  });

  it("keeps a deleted canvas hidden after reopening and rejects delayed saves", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-session-archive-"));
    const databasePath = join(directory, "canvas.sqlite3");
    let store: LocalSessionStore | undefined;
    try {
      store = new LocalSessionStore(databasePath);
      store.setActiveAccount("google:subject-1");
      store.save({ sessionId: "deleted", snapshot: snapshot() });
      store.save({ sessionId: "retained", snapshot: snapshot("Keep this canvas") });
      store.archive("deleted");
      store.close();
      store = new LocalSessionStore(databasePath);

      expect(store.list().map((session) => session.sessionId)).toEqual(["retained"]);
      expect(store.read("deleted")).toBeUndefined();
      expect(store.read("retained")?.snapshot.projectName).toBe("Keep this canvas");
      expect(() => store?.save({ sessionId: "deleted", snapshot: snapshot("Delayed autosave") })).toThrow(/has been deleted/u);
      expect(store.read("deleted")).toBeUndefined();
      const mutations = store.pendingSync().filter((mutation) => mutation.sessionId === "deleted");
      expect(mutations).toHaveLength(1);
      expect(mutations[0]?.payload).toEqual({
        schemaVersion: 1,
        localRevision: 2,
        accountId: "google:subject-1",
        archivedAt: expect.any(String),
      });
    } finally {
      store?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("claims existing local sessions for the first connected account", () => {
    const store = new LocalSessionStore(":memory:");
    store.save({ sessionId: "session-1", snapshot: snapshot() });
    store.setActiveAccount("google:subject-1");

    expect(store.list()[0]?.accountId).toBe("google:subject-1");
    expect(store.pendingSync()[0]?.payload["accountId"]).toBe("google:subject-1");
    expect(store.save({ sessionId: "session-2", snapshot: { ...snapshot(), projectId: "project-local-2" } }).accountId).toBe("google:subject-1");
    store.close();
  });

  it("rejects malformed renderer payloads at the main-process boundary", () => {
    const store = new LocalSessionStore(":memory:");
    expect(() => store.save({
      sessionId: "session-1",
      snapshot: { ...snapshot(), prototypes: undefined } as never,
    })).toThrow(/prototypes and conversations must be arrays/u);
    store.close();
  });

  it("migrates existing schema v1 sessions before account linking", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-session-migration-"));
    const databasePath = join(directory, "canvas.sqlite3");
    try {
      const previous = new DatabaseSync(databasePath);
      previous.exec(`
        CREATE TABLE desktop_session (session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, intent TEXT NOT NULL, snapshot_json TEXT NOT NULL, prototype_count INTEGER NOT NULL, conversation_count INTEGER NOT NULL, local_revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT);
        CREATE TABLE sync_outbox (mutation_id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL, base_version INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY(session_id) REFERENCES desktop_session(session_id));
        PRAGMA user_version = 1;
      `);
      previous.close();

      const migrated = new LocalSessionStore(databasePath);
      migrated.setActiveAccount("google:subject-1");
      expect(migrated.save({ sessionId: "session-1", snapshot: snapshot() }).accountId).toBe("google:subject-1");
      migrated.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});


it("retains generated source files and tool history in desktop snapshots", () => {
  const store = new LocalSessionStore(":memory:");
  try {
    const prototype = { id: "generated-1", kind: "web", sourceFiles: [{ path: "src/page.tsx", content: "export default function Page() { return <main>Canvas</main>; }" }], generationTools: [{ id: "edit-1", name: "edit", label: "Build the requested page", status: "complete" }] };
    store.save({ sessionId: "sources", snapshot: { ...snapshot(), prototypes: [prototype] } });
    expect(store.read("sources")?.snapshot.prototypes).toEqual([prototype]);
  } finally { store.close(); }
});
