import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DesktopGenerationScope, DesktopGenerationRequest, DesktopGenerationState, DesktopGenerationRecord, DesktopRecoveryOutcome } from "../shared/generation-recovery.js";
export type { DesktopGenerationScope, DesktopGenerationRequest, DesktopGenerationState, DesktopGenerationRecord, DesktopRecoveryOutcome } from "../shared/generation-recovery.js";
interface Row {
  session_id: string; project_id: string; actor_id: string; request_id: string;
  request_json: string; request_hash: string; state: DesktopGenerationState;
  claim_token: string | null; result_json: string | null; result_hash: string | null;
  created_at: string; updated_at: string;
  delivered_at: string | null; delivered_revision: number | null;
}
function identity(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 500 || [...value].some(character => character.charCodeAt(0) < 32)) throw new Error("Invalid local generation identity.");
  return value;
}
// Reject non-JSON data instead of silently changing the retained request.
function canonical(value: unknown, seen = new Set<object>()): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== "object" || value === null || seen.has(value)) throw new Error("Local generation data must be finite, acyclic JSON.");
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error("Local generation data must contain plain objects.");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.keys(value).length !== value.length) throw new Error("Local generation data contains a sparse or decorated array.");
      return `[${value.map(item => canonical(item, seen)).join(",")}]`;
    }
    if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("Local generation data cannot contain symbol keys.");
    const input = value as Record<string, unknown>;
    return `{${Object.keys(input).sort().map(key => `${JSON.stringify(key)}:${canonical(input[key], seen)}`).join(",")}}`;
  } finally { seen.delete(value); }
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Local generation data must be an object.");
  return value as Record<string, unknown>;
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export const desktopGenerationActorId = (accountId: string | undefined): string => accountId === undefined
  ? "desktop:local" : `desktop:account:${hash(JSON.stringify(accountId))}`;
const scopeKey = (scope: DesktopGenerationScope) => JSON.stringify([identity(scope.sessionId), identity(scope.projectId), identity(scope.actorId)]);
function frozenRequest(value: DesktopGenerationRequest): DesktopGenerationRequest {
  scopeKey(value.scope); identity(value.id); object(value.input);
  return JSON.parse(canonical({ id: value.id, scope: value.scope, input: value.input })) as DesktopGenerationRequest;
}
function decode(row: Row): DesktopGenerationRecord {
  if (hash(row.request_json) !== row.request_hash) throw new Error("Local generation request is damaged; it has been retained.");
  const raw = object(JSON.parse(row.request_json));
  if (raw["schemaVersion"] !== 1 || !Number.isFinite(Date.parse(row.created_at)) || !Number.isFinite(Date.parse(row.updated_at))) throw new Error("Local generation record version or timestamp is invalid; it has been retained.");
  const request = frozenRequest(raw as unknown as DesktopGenerationRequest);
  const metadata = { schemaVersion: 1 as const, createdAt: row.created_at, updatedAt: row.updated_at };
  if (request.id !== row.request_id || request.scope.sessionId !== row.session_id || request.scope.projectId !== row.project_id || request.scope.actorId !== row.actor_id) throw new Error("Local generation request scope is inconsistent.");
  if (!["prepared", "started", "completed"].includes(row.state)) throw new Error("Local generation state is unsupported; it has been retained.");
  if ((row.state === "prepared") !== (row.claim_token === null)) throw new Error("Local generation claim is inconsistent.");
  if ((row.delivered_at === null) !== (row.delivered_revision === null)
    || row.delivered_at !== null && (row.state !== "completed" || !Number.isFinite(Date.parse(row.delivered_at)) || !Number.isSafeInteger(row.delivered_revision) || row.delivered_revision! < 1)) throw new Error("Local generation delivery receipt is damaged; it has been retained.");
  if (row.state !== "completed") {
    if (row.result_json !== null || row.result_hash !== null) throw new Error("Local generation receipt is inconsistent.");
    return { ...request, ...metadata, state: row.state };
  }
  if (row.result_json === null || row.result_hash === null || hash(row.result_json) !== row.result_hash) throw new Error("Local generation result is damaged; it has been retained.");
  return { ...request, ...metadata, state: "completed", result: object(JSON.parse(row.result_json)),
    ...(row.delivered_at === null ? {} : { delivery: { committedAt: row.delivered_at, localRevision: row.delivered_revision! } }) };
}

/** No expiry/reclaim: an interrupted provider call has an unknown outcome. */
export class DesktopGenerationJournal {
  constructor(private readonly database: DatabaseSync) {}
  /** Called only by LocalSessionStore's versioned migration. */
  static migrate(database: DatabaseSync): void {
    database.exec(`CREATE TABLE desktop_generation_receipt (
      session_id TEXT NOT NULL, project_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_id TEXT NOT NULL,
      request_json TEXT NOT NULL, request_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('prepared', 'started', 'completed')),
      claim_token TEXT, result_json TEXT, result_hash TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(session_id, actor_id, request_id),
      FOREIGN KEY(session_id) REFERENCES desktop_session(session_id),
      CHECK((state = 'prepared') = (claim_token IS NULL)),
      CHECK((state = 'completed') = (result_json IS NOT NULL AND result_hash IS NOT NULL))
    );`);
  }
  /** Version 7 keeps delivery separate from the immutable provider receipt. */
  static migrateDelivery(database: DatabaseSync): void {
    database.exec(`ALTER TABLE desktop_generation_receipt ADD COLUMN delivered_at TEXT;
      ALTER TABLE desktop_generation_receipt ADD COLUMN delivered_revision INTEGER
      CHECK ((delivered_at IS NULL) = (delivered_revision IS NULL)
        AND (delivered_revision IS NULL OR (delivered_revision > 0 AND state = 'completed')));`);
  }
  #row(scope: DesktopGenerationScope, id: string): Row | undefined {
    scopeKey(scope); identity(id);
    return this.database.prepare("SELECT * FROM desktop_generation_receipt WHERE session_id=? AND project_id=? AND actor_id=? AND request_id=?")
      .get(scope.sessionId, scope.projectId, scope.actorId, id) as Row | undefined;
  }
  read(scope: DesktopGenerationScope, id: string): DesktopGenerationRecord | undefined {
    const row = this.#row(scope, id);
    return row === undefined ? undefined : decode(row);
  }
  list(scope: DesktopGenerationScope): { records: DesktopGenerationRecord[]; unreadable: number } {
    scopeKey(scope);
    const rows = this.database.prepare("SELECT * FROM desktop_generation_receipt WHERE session_id=? AND project_id=? AND actor_id=? ORDER BY created_at, request_id")
      .all(scope.sessionId, scope.projectId, scope.actorId) as unknown as Row[];
    const records: DesktopGenerationRecord[] = []; let unreadable = 0;
    for (const row of rows) { try { records.push(decode(row)); } catch { unreadable++; } }
    return { records, unreadable };
  }
  prepare(raw: DesktopGenerationRequest): DesktopGenerationRecord {
    const request = frozenRequest(raw), json = canonical({ ...request, schemaVersion: 1 });
    if (Buffer.byteLength(json, "utf8") > 50 * 1024 * 1024) throw new Error("Local generation request exceeds the 50 MB retention limit.");
    const session = this.database.prepare("SELECT project_id, archived_at FROM desktop_session WHERE session_id=?").get(request.scope.sessionId) as { project_id: string; archived_at: string | null } | undefined;
    if (session === undefined || session.project_id !== request.scope.projectId || session.archived_at !== null) throw new Error("Create and save the original local Canvas before retaining its generation.");
    const now = new Date().toISOString();
    this.database.prepare(`INSERT INTO desktop_generation_receipt
      (session_id, project_id, actor_id, request_id, request_json, request_hash, state, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, 'prepared', ?, ? FROM desktop_session WHERE session_id=? AND project_id=? AND archived_at IS NULL
      ON CONFLICT(session_id, actor_id, request_id) DO NOTHING`)
      .run(request.scope.sessionId, request.scope.projectId, request.scope.actorId, request.id, json, hash(json), now, now, request.scope.sessionId, request.scope.projectId);
    const stored = this.#row(request.scope, request.id);
    if (stored === undefined || stored.request_hash !== hash(json) || stored.request_json !== json) throw new Error("This local request identity already belongs to different input; no model was called.");
    return decode(stored);
  }
  claim(scope: DesktopGenerationScope, id: string): string | undefined {
    const row = this.#row(scope, id);
    if (row === undefined) throw new Error("Prepare the local request before execution.");
    if (decode(row).state !== "prepared") return undefined;
    const token = randomUUID();
    const change = this.database.prepare(`UPDATE desktop_generation_receipt SET state='started', claim_token=?, updated_at=?
      WHERE session_id=? AND project_id=? AND actor_id=? AND request_id=? AND state='prepared' AND request_hash=?`)
      .run(token, new Date().toISOString(), scope.sessionId, scope.projectId, scope.actorId, id, row.request_hash);
    return change.changes === 1 ? token : undefined;
  }
  complete(scope: DesktopGenerationScope, id: string, token: string, result: Record<string, unknown>): void {
    const json = canonical(object(result));
    if (Buffer.byteLength(json, "utf8") > 50 * 1024 * 1024) throw new Error("Local generation result exceeds the 50 MB retention limit.");
    const row = this.#row(scope, id);
    if (row === undefined) throw new Error("Local generation request is missing.");
    const existing = decode(row);
    if (row.claim_token !== token) throw new Error("This execution does not own the local generation claim.");
    if (existing.state === "completed") {
      if (row.result_hash !== hash(json) || row.result_json !== json) throw new Error("The saved generation result cannot be replaced.");
      return;
    }
    const changed = this.database.prepare(`UPDATE desktop_generation_receipt SET state='completed', result_json=?, result_hash=?, updated_at=?
      WHERE session_id=? AND project_id=? AND actor_id=? AND request_id=? AND state='started' AND claim_token=?`)
      .run(json, hash(json), new Date().toISOString(), scope.sessionId, scope.projectId, scope.actorId, id, token);
    if (changed.changes !== 1) throw new Error("Local generation claim changed before the result was saved.");
  }
  /** Must share the session update transaction; callers cannot acknowledge a result on its own. */
  markDelivered(scope: DesktopGenerationScope, id: string, localRevision: number): void {
    if (!this.database.isTransaction) throw new Error("Generation delivery requires the Canvas save transaction.");
    if (!Number.isSafeInteger(localRevision) || localRevision < 1) throw new Error("Generation delivery revision is invalid.");
    const row = this.#row(scope, id);
    if (row === undefined || decode(row).state !== "completed") throw new Error("Only a saved completed generation can be delivered.");
    if (row.delivered_at !== null) throw new Error("The original generation result was already delivered.");
    const session = this.database.prepare("SELECT local_revision FROM desktop_session WHERE session_id=? AND project_id=? AND archived_at IS NULL")
      .get(scope.sessionId, scope.projectId) as { local_revision: number } | undefined;
    if (session?.local_revision !== localRevision) throw new Error("Generation delivery does not match the saved Canvas revision.");
    const changed = this.database.prepare(`UPDATE desktop_generation_receipt SET delivered_at=?, delivered_revision=?
      WHERE session_id=? AND project_id=? AND actor_id=? AND request_id=? AND state='completed' AND delivered_at IS NULL AND result_hash=?`)
      .run(new Date().toISOString(), localRevision, scope.sessionId, scope.projectId, scope.actorId, id, row.result_hash);
    if (changed.changes !== 1) throw new Error("Generation delivery receipt changed before the Canvas was saved.");
  }
}

export interface DesktopRecoveryPorts {
  /** Check live main-process account and saved session, including result reads. */
  authorize(scope: DesktopGenerationScope, input: Record<string, unknown>): void;
  /** Check the original model only before claiming a never-started request. */
  validateExecution?(input: Record<string, unknown>, request: DesktopGenerationRequest): Promise<void>;
  /** Call the real validated DesktopModelService, never automatic new submissions. */
  generate(input: Record<string, unknown>, request: DesktopGenerationRequest): Promise<unknown>;
}
export function createDesktopGenerationRecovery(journal: DesktopGenerationJournal, ports: DesktopRecoveryPorts) {
  const pending = new Map<string, Promise<DesktopRecoveryOutcome>>();
  const received = new Map<string, { token: string; result: Record<string, unknown> }>();
  const run = async (request: DesktopGenerationRequest, key: string): Promise<DesktopRecoveryOutcome> => {
    ports.authorize(request.scope, request.input);
    const record = journal.prepare(request), receipt = received.get(key);
    if (receipt !== undefined) {
      journal.complete(request.scope, request.id, receipt.token, receipt.result);
      received.delete(key);
      ports.authorize(request.scope, request.input);
      return { status: "completed", result: structuredClone(receipt.result), replayed: true };
    }
    if (record.state === "completed") {
      ports.authorize(request.scope, request.input);
      return { status: "completed", result: record.result!, replayed: true };
    }
    if (record.state === "prepared" && ports.validateExecution !== undefined) {
      await ports.validateExecution(structuredClone(request.input), request);
      ports.authorize(request.scope, request.input);
    }
    const token = journal.claim(request.scope, request.id);
    if (token === undefined) return { status: "unconfirmed", message: "原请求已开始执行，但尚无已保存的结果。没有再次调用模型；请先检查原结果，重新生成需要单独确认。" };
    let result: Record<string, unknown>;
    try {
      ports.authorize(request.scope, request.input);
      result = object(await ports.generate(structuredClone(request.input), request));
    } catch {
      // Do not persist raw transport errors, which may contain endpoint credentials.
      return { status: "unconfirmed", message: "无法确认原生成结果。原请求仍保留在本机，没有自动重试模型。" };
    }
    // Save for the original scope even if the active account changed while waiting;
    // recheck authorization before delivering anything to the renderer.
    received.set(key, { token, result: structuredClone(result) });
    journal.complete(request.scope, request.id, token, result);
    received.delete(key);
    ports.authorize(request.scope, request.input);
    return { status: "completed", result: structuredClone(result), replayed: false };
  };
  return {
    resume(raw: DesktopGenerationRequest): Promise<DesktopRecoveryOutcome> {
      try {
        const request = frozenRequest(raw);
        ports.authorize(request.scope, request.input);
        // Includes the payload so changed input cannot borrow an in-flight result.
        const key = hash(canonical(request)), existing = pending.get(key);
        if (existing !== undefined) return existing;
        const operation = run(request, key);
        pending.set(key, operation);
        void operation.finally(() => { if (pending.get(key) === operation) pending.delete(key); }).catch(() => undefined);
        return operation;
      } catch (error) { return Promise.reject(error); }
    },
  };
}
