import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const SCHEMA_VERSION = 1;
const MAX_SNAPSHOT_BYTES = 50 * 1024 * 1024;

interface WorkspaceSnapshotRecord {
  projectId: string;
  projectName: string;
  intent: string;
  prototypes: unknown[];
  conversations: unknown[];
  frames?: unknown[];
  [key: string]: unknown;
}

export interface SaveLocalSessionInput {
  sessionId: string;
  snapshot: WorkspaceSnapshotRecord;
}

export interface LocalSessionSummary {
  sessionId: string;
  projectId: string;
  title: string;
  updatedAt: string;
  prototypeCount: number;
  conversationCount: number;
  localRevision: number;
}

export interface LocalSessionRecord extends LocalSessionSummary {
  snapshot: WorkspaceSnapshotRecord;
}

interface SessionRow {
  session_id: string;
  project_id: string;
  title: string;
  snapshot_json: string;
  prototype_count: number;
  conversation_count: number;
  local_revision: number;
  updated_at: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function boundedString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${label} must be a non-empty string of at most ${maximum} characters.`);
  }
  return value;
}

function validSnapshot(value: unknown): WorkspaceSnapshotRecord {
  const snapshot = record(value);
  if (snapshot === undefined) throw new Error("Workspace snapshot must be an object.");
  boundedString(snapshot["projectId"], "Workspace projectId", 320);
  boundedString(snapshot["projectName"], "Workspace projectName", 500);
  if (typeof snapshot["intent"] !== "string" || snapshot["intent"].length > 20_000) {
    throw new Error("Workspace intent must be a string of at most 20000 characters.");
  }
  if (!Array.isArray(snapshot["prototypes"]) || !Array.isArray(snapshot["conversations"])) {
    throw new Error("Workspace snapshot prototypes and conversations must be arrays.");
  }
  if (snapshot["frames"] !== undefined && !Array.isArray(snapshot["frames"])) {
    throw new Error("Workspace snapshot frames must be an array when present.");
  }
  return structuredClone(snapshot) as WorkspaceSnapshotRecord;
}

function summary(row: SessionRow): LocalSessionSummary {
  return {
    sessionId: row.session_id,
    projectId: row.project_id,
    title: row.title,
    updatedAt: row.updated_at,
    prototypeCount: row.prototype_count,
    conversationCount: row.conversation_count,
    localRevision: row.local_revision,
  };
}

export class LocalSessionStore {
  readonly #database: DatabaseSyncType;

  constructor(databasePath: string) {
    this.#database = new DatabaseSync(databasePath);
    this.#database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.#migrate();
  }

  #migrate(): void {
    const version = (this.#database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > SCHEMA_VERSION) {
      throw new Error(`Canvas local data schema ${version} is newer than this application supports.`);
    }
    if (version === 0) {
      this.#database.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE desktop_session (
          session_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          intent TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          prototype_count INTEGER NOT NULL,
          conversation_count INTEGER NOT NULL,
          local_revision INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          archived_at TEXT
        );
        CREATE INDEX desktop_session_recent ON desktop_session(archived_at, updated_at DESC);
        CREATE TABLE sync_outbox (
          mutation_id TEXT PRIMARY KEY,
          dedupe_key TEXT NOT NULL UNIQUE,
          session_id TEXT NOT NULL,
          aggregate_type TEXT NOT NULL,
          aggregate_id TEXT NOT NULL,
          base_version INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
        );
        PRAGMA user_version = 1;
        COMMIT;
      `);
    }
  }

  list(): LocalSessionSummary[] {
    const rows = this.#database.prepare(`
      SELECT session_id, project_id, title, snapshot_json, prototype_count,
             conversation_count, local_revision, updated_at
      FROM desktop_session
      WHERE archived_at IS NULL
      ORDER BY updated_at DESC, session_id ASC
    `).all() as unknown as SessionRow[];
    return rows.map(summary);
  }

  read(sessionId: string): LocalSessionRecord | undefined {
    const id = boundedString(sessionId, "Session id", 160);
    const row = this.#database.prepare(`
      SELECT session_id, project_id, title, snapshot_json, prototype_count,
             conversation_count, local_revision, updated_at
      FROM desktop_session
      WHERE session_id = ? AND archived_at IS NULL
    `).get(id) as SessionRow | undefined;
    if (row === undefined) return undefined;
    return { ...summary(row), snapshot: validSnapshot(JSON.parse(row.snapshot_json) as unknown) };
  }

  save(input: SaveLocalSessionInput): LocalSessionSummary {
    const sessionId = boundedString(input.sessionId, "Session id", 160);
    const snapshot = validSnapshot(input.snapshot);
    const snapshotJson = JSON.stringify(snapshot);
    if (Buffer.byteLength(snapshotJson, "utf8") > MAX_SNAPSHOT_BYTES) {
      throw new Error("Workspace snapshot exceeds the 50 MB local-session limit.");
    }
    const existing = this.#database.prepare(
      "SELECT local_revision, created_at FROM desktop_session WHERE session_id = ?",
    ).get(sessionId) as { local_revision: number; created_at: string } | undefined;
    const now = new Date().toISOString();
    const localRevision = (existing?.local_revision ?? 0) + 1;
    const createdAt = existing?.created_at ?? now;
    const payloadJson = JSON.stringify({ schemaVersion: 1, localRevision, snapshot });

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#database.prepare(`
        INSERT INTO desktop_session (
          session_id, project_id, title, intent, snapshot_json, prototype_count,
          conversation_count, local_revision, created_at, updated_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(session_id) DO UPDATE SET
          project_id = excluded.project_id,
          title = excluded.title,
          intent = excluded.intent,
          snapshot_json = excluded.snapshot_json,
          prototype_count = excluded.prototype_count,
          conversation_count = excluded.conversation_count,
          local_revision = excluded.local_revision,
          updated_at = excluded.updated_at,
          archived_at = NULL
      `).run(
        sessionId,
        snapshot.projectId,
        snapshot.projectName,
        snapshot.intent,
        snapshotJson,
        snapshot.prototypes.length,
        snapshot.conversations.length,
        localRevision,
        createdAt,
        now,
      );
      const dedupeKey = `session-snapshot:${sessionId}`;
      this.#database.prepare("DELETE FROM sync_outbox WHERE dedupe_key = ?").run(dedupeKey);
      this.#database.prepare(`
        INSERT INTO sync_outbox (
          mutation_id, dedupe_key, session_id, aggregate_type, aggregate_id,
          base_version, payload_json, created_at
        ) VALUES (?, ?, ?, 'workspace_session', ?, ?, ?, ?)
      `).run(randomUUID(), dedupeKey, sessionId, sessionId, localRevision - 1, payloadJson, now);
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
    return {
      sessionId,
      projectId: snapshot.projectId,
      title: snapshot.projectName,
      updatedAt: now,
      prototypeCount: snapshot.prototypes.length,
      conversationCount: snapshot.conversations.length,
      localRevision,
    };
  }

  archive(sessionId: string): void {
    const id = boundedString(sessionId, "Session id", 160);
    const now = new Date().toISOString();
    const current = this.#database.prepare(
      "SELECT local_revision FROM desktop_session WHERE session_id = ? AND archived_at IS NULL",
    ).get(id) as { local_revision: number } | undefined;
    if (current === undefined) throw new Error("Local session was not found.");
    const localRevision = current.local_revision + 1;
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#database.prepare(
        "UPDATE desktop_session SET archived_at = ?, updated_at = ?, local_revision = ? WHERE session_id = ?",
      ).run(now, now, localRevision, id);
      this.#database.prepare("DELETE FROM sync_outbox WHERE session_id = ?").run(id);
      this.#database.prepare(`
        INSERT INTO sync_outbox (
          mutation_id, dedupe_key, session_id, aggregate_type, aggregate_id,
          base_version, payload_json, created_at
        ) VALUES (?, ?, ?, 'workspace_session', ?, ?, ?, ?)
      `).run(
        randomUUID(),
        `session-archive:${id}`,
        id,
        id,
        current.local_revision,
        JSON.stringify({ schemaVersion: 1, localRevision, archivedAt: now }),
        now,
      );
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  pendingSyncCount(): number {
    return (this.#database.prepare("SELECT COUNT(*) AS count FROM sync_outbox").get() as { count: number }).count;
  }

  close(): void {
    this.#database.close();
  }
}
