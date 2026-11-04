import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { LocalArtifactResources } from "./local-artifact-resources.js";
import { LocalNativeArtifacts } from "./local-native-artifacts.js";
import { LocalNativeUserReviews } from "./local-native-user-reviews.js";
import type { PosterContentAdmission } from "@societas/poster-core";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const SCHEMA_VERSION = 5;
const MAX_SNAPSHOT_BYTES = 50 * 1024 * 1024;

export interface WorkspaceSnapshotRecord {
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
  accountId?: string;
}

export interface LocalSessionRecord extends LocalSessionSummary {
  snapshot: WorkspaceSnapshotRecord;
}

export interface PendingSyncMutation {
  mutationId: string;
  sessionId: string;
  payload: Record<string, unknown>;
  /** Remains pending locally until sync can transport native revisions and immutable bytes. */
  blockedReason?: "native-artifact-transport-required";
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
  account_id: string | null;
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
    ...(row.account_id === null ? {} : { accountId: row.account_id }),
  };
}

export class LocalSessionStore {
  readonly #database: DatabaseSyncType;
  readonly artifacts: LocalArtifactResources;
  readonly nativeArtifacts: LocalNativeArtifacts;
  readonly nativeUserReviews: LocalNativeUserReviews;
  #activeAccountId: string | undefined;

  constructor(databasePath: string, resourceDirectory?: string, posterAdmission?: PosterContentAdmission) {
    this.#database = new DatabaseSync(databasePath);
    this.#database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.#migrate();
    this.artifacts = new LocalArtifactResources(this.#database, resourceDirectory ?? (databasePath === ":memory:" ? undefined : join(dirname(databasePath), "artifact-resources")));
    this.nativeArtifacts = new LocalNativeArtifacts(this.#database, this.artifacts, (sessionId, snapshot) => { this.#saveInTransaction({ sessionId, snapshot }); }, posterAdmission);
    this.nativeUserReviews = new LocalNativeUserReviews(this.#database, this.nativeArtifacts, () => this.#activeAccountId);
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
          account_id TEXT,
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
        PRAGMA user_version = 2;
        COMMIT;
      `);
    }
    if (version === 1) {
      this.#database.exec("BEGIN IMMEDIATE; ALTER TABLE desktop_session ADD COLUMN account_id TEXT; PRAGMA user_version = 2; COMMIT;");
    }
    if (version < 3) {
      this.#database.exec("BEGIN IMMEDIATE");
      try {
        LocalArtifactResources.migrate(this.#database);
        this.#database.exec("PRAGMA user_version = 3; COMMIT;");
      } catch (error) {
        this.#database.exec("ROLLBACK");
        throw error;
      }
    }
    if (version < 4) {
      this.#database.exec("BEGIN IMMEDIATE");
      try {
        LocalNativeArtifacts.migrate(this.#database);
        this.#database.exec("PRAGMA user_version = 4; COMMIT;");
      } catch (error) {
        this.#database.exec("ROLLBACK");
        throw error;
      }
    }
    if (version < 5) {
      this.#database.exec("BEGIN IMMEDIATE");
      try {
        LocalNativeUserReviews.migrate(this.#database);
        this.#database.exec("PRAGMA user_version = 5; COMMIT;");
      } catch (error) {
        this.#database.exec("ROLLBACK");
        throw error;
      }
    }
  }

  setActiveAccount(accountId: string | undefined): void {
    if (accountId !== undefined) boundedString(accountId, "Account id", 320);
    this.#activeAccountId = accountId;
    if (accountId !== undefined) {
      this.#database.exec("BEGIN IMMEDIATE");
      try {
        const pending = this.#database.prepare(`
          SELECT outbox.mutation_id, outbox.payload_json
          FROM sync_outbox AS outbox
          JOIN desktop_session AS session ON session.session_id = outbox.session_id
          WHERE session.account_id IS NULL
        `).all() as unknown as Array<{ mutation_id: string; payload_json: string }>;
        const updatePayload = this.#database.prepare("UPDATE sync_outbox SET payload_json = ? WHERE mutation_id = ?");
        for (const mutation of pending) {
          const payload = record(JSON.parse(mutation.payload_json) as unknown);
          if (payload === undefined) throw new Error("Pending sync payload is invalid.");
          updatePayload.run(JSON.stringify({ ...payload, accountId }), mutation.mutation_id);
        }
        this.#database.prepare("UPDATE desktop_session SET account_id = ? WHERE account_id IS NULL").run(accountId);
        this.#database.exec("COMMIT");
      } catch (error) {
        this.#database.exec("ROLLBACK");
        throw error;
      }
    }
  }

  list(): LocalSessionSummary[] {
    const rows = this.#database.prepare(`
      SELECT session_id, project_id, title, snapshot_json, prototype_count,
             conversation_count, local_revision, updated_at, account_id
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
             conversation_count, local_revision, updated_at, account_id
      FROM desktop_session
      WHERE session_id = ? AND archived_at IS NULL
    `).get(id) as SessionRow | undefined;
    if (row === undefined) return undefined;
    return { ...summary(row), snapshot: this.nativeArtifacts.projectSnapshot(id, validSnapshot(JSON.parse(row.snapshot_json) as unknown)) };
  }

  save(input: SaveLocalSessionInput): LocalSessionSummary {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.#saveInTransaction(input);
      this.#database.exec("COMMIT");
      return result;
    } catch (error) { this.#database.exec("ROLLBACK"); throw error; }
  }

  #saveInTransaction(input: SaveLocalSessionInput): LocalSessionSummary {
    if (!this.#database.isTransaction) throw new Error("Session snapshot requires a transaction.");
    const sessionId = boundedString(input.sessionId, "Session id", 160);
    const incoming = validSnapshot(input.snapshot);
    const existing = this.#database.prepare(
      "SELECT local_revision, created_at, account_id, archived_at, project_id FROM desktop_session WHERE session_id = ?",
    ).get(sessionId) as { local_revision: number; created_at: string; account_id: string | null; archived_at: string | null; project_id: string } | undefined;
    if (existing?.archived_at != null) throw new Error("This local canvas has been deleted.");
    if (existing !== undefined && existing.project_id !== incoming.projectId) throw new Error("A local canvas cannot change its project identity.");
    const snapshot = this.nativeArtifacts.projectSnapshot(sessionId, incoming);
    const snapshotJson = JSON.stringify(snapshot);
    if (Buffer.byteLength(snapshotJson, "utf8") > MAX_SNAPSHOT_BYTES) {
      throw new Error("Workspace snapshot exceeds the 50 MB local-session limit.");
    }
    const now = new Date().toISOString();
    const localRevision = (existing?.local_revision ?? 0) + 1;
    const createdAt = existing?.created_at ?? now;
    const accountId = existing?.account_id ?? this.#activeAccountId;
    const payloadJson = JSON.stringify({ schemaVersion: 1, localRevision, ...(accountId === undefined ? {} : { accountId }), snapshot,
      ...(this.nativeArtifacts.hasNativeState(sessionId) ? { requiresNativeArtifactTransport: true } : {}) });

      this.#database.prepare(`
        INSERT INTO desktop_session (
          session_id, account_id, project_id, title, intent, snapshot_json, prototype_count,
          conversation_count, local_revision, created_at, updated_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(session_id) DO UPDATE SET
          account_id = COALESCE(desktop_session.account_id, excluded.account_id),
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
        accountId ?? null,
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
    return {
      sessionId,
      projectId: snapshot.projectId,
      title: snapshot.projectName,
      updatedAt: now,
      prototypeCount: snapshot.prototypes.length,
      conversationCount: snapshot.conversations.length,
      localRevision,
      ...(accountId === undefined ? {} : { accountId }),
    };
  }

  archive(sessionId: string): void {
    const id = boundedString(sessionId, "Session id", 160);
    const now = new Date().toISOString();
    const current = this.#database.prepare(
      "SELECT local_revision, account_id FROM desktop_session WHERE session_id = ? AND archived_at IS NULL",
    ).get(id) as { local_revision: number; account_id: string | null } | undefined;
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
        JSON.stringify({ schemaVersion: 1, localRevision, ...(current.account_id === null ? {} : { accountId: current.account_id }), archivedAt: now }),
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

  pendingSync(options: { includeBlocked?: boolean } = {}): PendingSyncMutation[] {
    const rows = this.#database.prepare(
      "SELECT mutation_id, session_id, payload_json FROM sync_outbox ORDER BY created_at, mutation_id",
    ).all() as unknown as Array<{ mutation_id: string; session_id: string; payload_json: string }>;
    const mutations = rows.map((row) => {
      const payload = record(JSON.parse(row.payload_json) as unknown);
      if (payload === undefined) throw new Error("Pending sync payload is invalid.");
      return { mutationId: row.mutation_id, sessionId: row.session_id, payload,
        ...(payload["requiresNativeArtifactTransport"] === true ? { blockedReason: "native-artifact-transport-required" as const } : {}) };
    });
    return options.includeBlocked ? mutations : mutations.filter(mutation => mutation.blockedReason === undefined);
  }

  close(): void {
    this.#database.close();
  }
}
