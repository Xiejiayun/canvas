import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type UserModelConnectionProtocol = "openai-responses" | "openai-chat-completions";
export type UserModelConnectionStoreErrorCode = "invalid_record" | "conflicting_record" | "missing_record";

export interface StoredUserModelConnection {
  tenantId: string;
  actorId: string;
  version: number;
  protocol: UserModelConnectionProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  credentialEnvelope?: Record<string, unknown>;
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveUserModelConnectionInput {
  tenantId: string;
  actorId: string;
  expectedVersion: number;
  protocol: UserModelConnectionProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  credentialEnvelope?: Record<string, unknown>;
  verifiedAt: string;
  updatedAt: string;
}

export class UserModelConnectionStoreError extends Error {
  constructor(
    readonly code: UserModelConnectionStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "UserModelConnectionStoreError";
  }
}

function nonEmpty(value: unknown, path: string, maximum = 2_048): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum) {
    throw new UserModelConnectionStoreError("invalid_record", `${path} must be a bounded non-empty string`);
  }
  return value;
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new PostgresCodecError(`${path} is not a valid timestamp`, path);
}

function envelope(value: unknown): Record<string, unknown> | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new PostgresCodecError("stored user model credential envelope is invalid", "user_model_connection.credential_envelope");
  }
  return structuredClone(value as Record<string, unknown>);
}

function recordFromRow(row: SqlRow): StoredUserModelConnection {
  const protocol = row.protocol;
  if (protocol !== "openai-responses" && protocol !== "openai-chat-completions") {
    throw new PostgresCodecError("stored user model protocol is invalid", "user_model_connection.protocol");
  }
  const timeoutMs = int8ToSafeNumber(row.timeout_ms, "user_model_connection.timeout_ms");
  if (timeoutMs < 5_000 || timeoutMs > 300_000) {
    throw new PostgresCodecError("stored user model timeout is invalid", "user_model_connection.timeout_ms");
  }
  const storedEnvelope = envelope(row.credential_envelope);
  return {
    tenantId: nonEmpty(row.tenant_id, "tenantId", 320),
    actorId: nonEmpty(row.actor_id, "actorId", 320),
    version: int8ToSafeNumber(row.version, "user_model_connection.version"),
    protocol,
    baseUrl: nonEmpty(row.base_url, "baseUrl"),
    model: nonEmpty(row.model_id, "model", 160),
    timeoutMs,
    ...(storedEnvelope === undefined ? {} : { credentialEnvelope: storedEnvelope }),
    verifiedAt: timestamp(row.verified_at, "user_model_connection.verified_at"),
    createdAt: timestamp(row.created_at, "user_model_connection.created_at"),
    updatedAt: timestamp(row.updated_at, "user_model_connection.updated_at"),
  };
}

function validateSave(input: SaveUserModelConnectionInput): SaveUserModelConnectionInput {
  nonEmpty(input.tenantId, "tenantId", 320);
  nonEmpty(input.actorId, "actorId", 320);
  nonEmpty(input.baseUrl, "baseUrl");
  nonEmpty(input.model, "model", 160);
  if (input.protocol !== "openai-responses" && input.protocol !== "openai-chat-completions") {
    throw new UserModelConnectionStoreError("invalid_record", "protocol is unsupported");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new UserModelConnectionStoreError("invalid_record", "expectedVersion must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 5_000 || input.timeoutMs > 300_000) {
    throw new UserModelConnectionStoreError("invalid_record", "timeoutMs must be from 5000 through 300000");
  }
  if (input.credentialEnvelope !== undefined && (typeof input.credentialEnvelope !== "object" || Array.isArray(input.credentialEnvelope))) {
    throw new UserModelConnectionStoreError("invalid_record", "credentialEnvelope must be an object");
  }
  return {
    ...structuredClone(input),
    verifiedAt: timestamp(input.verifiedAt, "verifiedAt"),
    updatedAt: timestamp(input.updatedAt, "updatedAt"),
  };
}

const SELECT = `SELECT tenant_id, actor_id, version, protocol, base_url, model_id,
  timeout_ms, credential_envelope, verified_at, created_at, updated_at
  FROM user_model_connection`;

async function get(client: SqlExecutor, tenantId: string, actorId: string, lock = false): Promise<StoredUserModelConnection | undefined> {
  const result = await client.query(
    `${SELECT} WHERE tenant_id = $1 AND actor_id = $2${lock ? " FOR UPDATE" : ""}`,
    [tenantId, actorId],
  );
  return result.rows[0] === undefined ? undefined : recordFromRow(result.rows[0]);
}

export class PostgresUserModelConnectionStore {
  constructor(private readonly client: SqlClient) {}

  async get(tenantId: string, actorId: string): Promise<StoredUserModelConnection | undefined> {
    nonEmpty(tenantId, "tenantId", 320);
    nonEmpty(actorId, "actorId", 320);
    return get(this.client, tenantId, actorId);
  }

  async save(raw: SaveUserModelConnectionInput): Promise<StoredUserModelConnection> {
    const input = validateSave(raw);
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([input.tenantId, input.actorId, "model-connection"])]);
      const current = await get(tx, input.tenantId, input.actorId, true);
      const currentVersion = current?.version ?? 0;
      if (currentVersion !== input.expectedVersion) {
        throw new UserModelConnectionStoreError("conflicting_record", "User model connection changed", {
          expectedVersion: input.expectedVersion,
          currentVersion,
        });
      }
      const nextVersion = currentVersion + 1;
      if (current === undefined) {
        await tx.query(
          `INSERT INTO user_model_connection
           (tenant_id, actor_id, version, protocol, base_url, model_id, timeout_ms,
            credential_envelope, verified_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
          [input.tenantId, input.actorId, nextVersion, input.protocol, input.baseUrl, input.model, input.timeoutMs,
            input.credentialEnvelope ?? null, input.verifiedAt, input.updatedAt],
        );
      } else {
        await tx.query(
          `UPDATE user_model_connection SET version = $3, protocol = $4, base_url = $5,
             model_id = $6, timeout_ms = $7, credential_envelope = $8,
             verified_at = $9, updated_at = $10
           WHERE tenant_id = $1 AND actor_id = $2`,
          [input.tenantId, input.actorId, nextVersion, input.protocol, input.baseUrl, input.model, input.timeoutMs,
            input.credentialEnvelope ?? null, input.verifiedAt, input.updatedAt],
        );
      }
      const saved = await get(tx, input.tenantId, input.actorId);
      if (saved === undefined) throw new PostgresCodecError("saved user model connection is missing", "user_model_connection");
      return saved;
    });
  }

  async delete(tenantId: string, actorId: string, expectedVersion: number): Promise<void> {
    nonEmpty(tenantId, "tenantId", 320);
    nonEmpty(actorId, "actorId", 320);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new UserModelConnectionStoreError("invalid_record", "expectedVersion must be a positive safe integer");
    }
    await this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([tenantId, actorId, "model-connection"])]);
      const current = await get(tx, tenantId, actorId, true);
      if (current === undefined) throw new UserModelConnectionStoreError("missing_record", "User model connection does not exist");
      if (current.version !== expectedVersion) {
        throw new UserModelConnectionStoreError("conflicting_record", "User model connection changed", {
          expectedVersion,
          currentVersion: current.version,
        });
      }
      await tx.query("DELETE FROM user_model_connection WHERE tenant_id = $1 AND actor_id = $2", [tenantId, actorId]);
    });
  }
}
