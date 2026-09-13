import { randomUUID } from "node:crypto";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";
import { UserModelConnectionStoreError } from "./user-model-connection-store.js";

export interface StoredGitHubCopilotConnection {
  tenantId: string;
  actorId: string;
  version: number;
  authorizationId: string;
  credentialVersion: string;
  githubUser: { id: string; login: string };
  credentialEnvelope: Record<string, unknown>;
  selected: boolean;
  model: string;
  timeoutMs: number;
  verifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectGitHubCopilotInput {
  tenantId: string;
  actorId: string;
  expectedVersion: number;
  expectedAuthorizationId?: string | null;
  githubUser: { id: string; login: string };
  credentialEnvelope: Record<string, unknown>;
  now: string;
}

export interface SaveGitHubCopilotSettingsInput {
  tenantId: string;
  actorId: string;
  expectedVersion: number;
  expectedAuthorizationId: string;
  model: string;
  timeoutMs: number;
  verifiedAt: string;
}

export interface GitHubCopilotOAuthAttempt {
  tenantId: string;
  actorId: string;
  stateHash: string;
  browserTokenHash: string;
  codeVerifier: string;
  expectedVersion: number;
  expectedAuthorizationId: string | null;
  expiresAt: string;
}

export type CreateGitHubCopilotOAuthAttemptInput = Omit<GitHubCopilotOAuthAttempt, "expectedAuthorizationId">;

export interface GitHubCopilotOAuthAttemptStorePort {
  createAttempt(input: CreateGitHubCopilotOAuthAttemptInput): Promise<void>;
  consumeAttempt(tenantId: string, stateHash: string, browserTokenHash: string, actorId: string, now: string): Promise<GitHubCopilotOAuthAttempt | undefined>;
}

export interface GitHubCopilotConnectionStorePort extends GitHubCopilotOAuthAttemptStorePort {
  get(tenantId: string, actorId: string): Promise<StoredGitHubCopilotConnection | undefined>;
  connect(input: ConnectGitHubCopilotInput): Promise<StoredGitHubCopilotConnection>;
  saveSettings(input: SaveGitHubCopilotSettingsInput): Promise<StoredGitHubCopilotConnection>;
  replaceCredential(tenantId: string, actorId: string, expectedCredentialVersion: string, credentialEnvelope: Record<string, unknown>): Promise<boolean>;
  disconnect(tenantId: string, actorId: string, expectedVersion: number): Promise<void>;
  deactivate(tenantId: string, actorId: string): Promise<void>;
}

function nonEmpty(value: unknown, name: string, maximum = 320): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maximum) {
    throw new UserModelConnectionStoreError("invalid_record", `${name} must be a bounded non-empty string`);
  }
  return value;
}

function version(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new UserModelConnectionStoreError("invalid_record", "expectedVersion must be a non-negative safe integer");
  }
}

function timestamp(value: unknown): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (date === undefined || !Number.isFinite(date.getTime())) throw new PostgresCodecError("Invalid Copilot timestamp", "github_copilot_connection");
  return date.toISOString();
}

function envelope(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new UserModelConnectionStoreError("invalid_record", "Copilot credential envelope must be an object");
  }
  return structuredClone(value as Record<string, unknown>);
}

function fromRow(row: SqlRow): StoredGitHubCopilotConnection {
  if (typeof row.selected !== "boolean") throw new PostgresCodecError("Invalid Copilot selection", "github_copilot_connection.selected");
  const timeoutMs = int8ToSafeNumber(row.timeout_ms, "github_copilot_connection.timeout_ms");
  if (timeoutMs < 5_000 || timeoutMs > 300_000) throw new PostgresCodecError("Invalid Copilot timeout", "github_copilot_connection.timeout_ms");
  return {
    tenantId: nonEmpty(row.tenant_id, "tenantId"),
    actorId: nonEmpty(row.actor_id, "actorId"),
    version: int8ToSafeNumber(row.version, "github_copilot_connection.version"),
    authorizationId: nonEmpty(row.authorization_id, "authorizationId"),
    credentialVersion: nonEmpty(row.credential_version, "credentialVersion"),
    githubUser: { id: nonEmpty(row.github_user_id, "githubUser.id"), login: nonEmpty(row.github_login, "githubUser.login") },
    credentialEnvelope: envelope(row.credential_envelope),
    selected: row.selected,
    model: row.model_id === null ? "" : nonEmpty(row.model_id, "model", 160),
    timeoutMs,
    ...(row.verified_at === null ? {} : { verifiedAt: timestamp(row.verified_at) }),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

const SELECT = `SELECT tenant_id, actor_id, version, authorization_id, credential_version, github_user_id, github_login,
  credential_envelope, selected, model_id, timeout_ms, verified_at, created_at, updated_at
  FROM user_github_copilot_connection`;

async function get(tx: SqlExecutor, tenantId: string, actorId: string): Promise<StoredGitHubCopilotConnection | undefined> {
  const result = await tx.query(`${SELECT} WHERE tenant_id = $1 AND actor_id = $2`, [tenantId, actorId]);
  return result.rows[0] === undefined ? undefined : fromRow(result.rows[0]);
}

async function lock(tx: SqlExecutor, tenantId: string, actorId: string): Promise<void> {
  nonEmpty(tenantId, "tenantId");
  nonEmpty(actorId, "actorId");
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([tenantId, actorId, "github-copilot-connection"])]);
}

function expect(current: StoredGitHubCopilotConnection | undefined, expectedVersion: number): void {
  version(expectedVersion);
  if ((current?.version ?? 0) !== expectedVersion) {
    throw new UserModelConnectionStoreError("conflicting_record", "GitHub Copilot connection changed", {
      expectedVersion, currentVersion: current?.version ?? 0,
    });
  }
}

export class PostgresGitHubCopilotConnectionStore implements GitHubCopilotConnectionStorePort {
  constructor(private readonly client: SqlClient) {}

  async get(tenantId: string, actorId: string): Promise<StoredGitHubCopilotConnection | undefined> {
    nonEmpty(tenantId, "tenantId");
    nonEmpty(actorId, "actorId");
    return get(this.client, tenantId, actorId);
  }

  async connect(input: ConnectGitHubCopilotInput): Promise<StoredGitHubCopilotConnection> {
    nonEmpty(input.githubUser.id, "githubUser.id");
    nonEmpty(input.githubUser.login, "githubUser.login");
    envelope(input.credentialEnvelope);
    const now = timestamp(input.now);
    return this.client.transaction(async (tx) => {
      await lock(tx, input.tenantId, input.actorId);
      const current = await get(tx, input.tenantId, input.actorId);
      expect(current, input.expectedVersion);
      if (input.expectedAuthorizationId !== undefined && (current?.authorizationId ?? null) !== input.expectedAuthorizationId) {
        throw new UserModelConnectionStoreError("conflicting_record", "GitHub Copilot authorization changed during sign-in");
      }
      const preserve = current?.githubUser.id === input.githubUser.id;
      await tx.query(`INSERT INTO user_github_copilot_connection
        (tenant_id, actor_id, authorization_id, credential_version, github_user_id, github_login,
         credential_envelope, selected, model_id, timeout_ms, verified_at, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (tenant_id, actor_id) DO UPDATE SET version = EXCLUDED.version,
          authorization_id = EXCLUDED.authorization_id, credential_version = EXCLUDED.credential_version, github_user_id = EXCLUDED.github_user_id,
          github_login = EXCLUDED.github_login, credential_envelope = EXCLUDED.credential_envelope,
          selected = EXCLUDED.selected, model_id = EXCLUDED.model_id, timeout_ms = EXCLUDED.timeout_ms,
          verified_at = EXCLUDED.verified_at, updated_at = EXCLUDED.updated_at`, [
        input.tenantId, input.actorId, randomUUID(), randomUUID(), input.githubUser.id, input.githubUser.login,
        input.credentialEnvelope, preserve ? current!.selected : false, preserve ? current!.model || null : null,
        preserve ? current!.timeoutMs : 180_000, preserve ? current!.verifiedAt ?? null : null, current?.createdAt ?? now, now,
      ]);
      return (await get(tx, input.tenantId, input.actorId))!;
    });
  }

  async saveSettings(input: SaveGitHubCopilotSettingsInput): Promise<StoredGitHubCopilotConnection> {
    nonEmpty(input.model, "model", 160);
    nonEmpty(input.expectedAuthorizationId, "expectedAuthorizationId");
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 5_000 || input.timeoutMs > 300_000) {
      throw new UserModelConnectionStoreError("invalid_record", "Copilot timeout must be from 5000 through 300000");
    }
    const verifiedAt = timestamp(input.verifiedAt);
    return this.client.transaction(async (tx) => {
      await lock(tx, input.tenantId, input.actorId);
      const current = await get(tx, input.tenantId, input.actorId);
      expect(current, input.expectedVersion);
      if (current === undefined) throw new UserModelConnectionStoreError("missing_record", "Connect GitHub before selecting a Copilot model");
      if (current.authorizationId !== input.expectedAuthorizationId) {
        throw new UserModelConnectionStoreError("conflicting_record", "GitHub Copilot authorization changed while verifying the model");
      }
      await tx.query(`UPDATE user_github_copilot_connection SET version = nextval('github_copilot_connection_version'), selected = true,
        model_id = $3, timeout_ms = $4, verified_at = $5, updated_at = $5 WHERE tenant_id = $1 AND actor_id = $2`,
      [input.tenantId, input.actorId, input.model, input.timeoutMs, verifiedAt]);
      return (await get(tx, input.tenantId, input.actorId))!;
    });
  }

  async replaceCredential(tenantId: string, actorId: string, expectedCredentialVersion: string, credentialEnvelope: Record<string, unknown>): Promise<boolean> {
    nonEmpty(tenantId, "tenantId");
    nonEmpty(actorId, "actorId");
    nonEmpty(expectedCredentialVersion, "credentialVersion");
    envelope(credentialEnvelope);
    const result = await this.client.query(`UPDATE user_github_copilot_connection
      SET credential_version = $4, credential_envelope = $5
      WHERE tenant_id = $1 AND actor_id = $2 AND credential_version = $3`,
    [tenantId, actorId, expectedCredentialVersion, randomUUID(), credentialEnvelope]);
    return result.rowCount === 1;
  }

  async disconnect(tenantId: string, actorId: string, expectedVersion: number): Promise<void> {
    await this.client.transaction(async (tx) => {
      await lock(tx, tenantId, actorId);
      expect(await get(tx, tenantId, actorId), expectedVersion);
      await tx.query("DELETE FROM user_github_copilot_connection WHERE tenant_id = $1 AND actor_id = $2", [tenantId, actorId]);
      await tx.query("DELETE FROM github_copilot_oauth_attempt WHERE tenant_id = $1 AND actor_id = $2", [tenantId, actorId]);
    });
  }

  async deactivate(tenantId: string, actorId: string): Promise<void> {
    await this.client.transaction(async (tx) => {
      await lock(tx, tenantId, actorId);
      await tx.query(`UPDATE user_github_copilot_connection SET selected = false, version = nextval('github_copilot_connection_version'),
        updated_at = GREATEST(updated_at, CURRENT_TIMESTAMP) WHERE tenant_id = $1 AND actor_id = $2 AND selected = true`, [tenantId, actorId]);
    });
  }

  async createAttempt(input: CreateGitHubCopilotOAuthAttemptInput): Promise<void> {
    nonEmpty(input.tenantId, "tenantId");
    nonEmpty(input.actorId, "actorId");
    nonEmpty(input.stateHash, "stateHash", 128);
    nonEmpty(input.browserTokenHash, "browserTokenHash", 128);
    if (!/^[A-Za-z0-9._~-]{43,128}$/u.test(input.codeVerifier)) {
      throw new UserModelConnectionStoreError("invalid_record", "OAuth PKCE code verifier is invalid");
    }
    version(input.expectedVersion);
    const expiresAt = timestamp(input.expiresAt);
    await this.client.transaction(async (tx) => {
      await lock(tx, input.tenantId, input.actorId);
      const current = await get(tx, input.tenantId, input.actorId);
      expect(current, input.expectedVersion);
      await tx.query("DELETE FROM github_copilot_oauth_attempt WHERE expires_at <= CURRENT_TIMESTAMP");
      await tx.query(`INSERT INTO github_copilot_oauth_attempt
        (tenant_id, actor_id, state_hash, browser_token_hash, code_verifier, expected_version, expires_at, expected_authorization_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [input.tenantId, input.actorId, input.stateHash, input.browserTokenHash, input.codeVerifier, input.expectedVersion, expiresAt, current?.authorizationId ?? null]);
    });
  }

  async consumeAttempt(tenantId: string, stateHash: string, browserTokenHash: string, actorId: string, now: string): Promise<GitHubCopilotOAuthAttempt | undefined> {
    nonEmpty(tenantId, "tenantId");
    nonEmpty(actorId, "actorId");
    nonEmpty(stateHash, "stateHash", 128);
    nonEmpty(browserTokenHash, "browserTokenHash", 128);
    const result = await this.client.query(`DELETE FROM github_copilot_oauth_attempt
      WHERE tenant_id = $1 AND state_hash = $2 AND browser_token_hash = $3 AND actor_id = $4 AND expires_at > $5
      RETURNING tenant_id, actor_id, state_hash, browser_token_hash, code_verifier, expected_version, expires_at, expected_authorization_id`,
    [tenantId, stateHash, browserTokenHash, actorId, timestamp(now)]);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      tenantId: nonEmpty(row.tenant_id, "tenantId"), actorId: nonEmpty(row.actor_id, "actorId"),
      stateHash: nonEmpty(row.state_hash, "stateHash"), browserTokenHash: nonEmpty(row.browser_token_hash, "browserTokenHash"),
      codeVerifier: nonEmpty(row.code_verifier, "codeVerifier"),
      expectedVersion: int8ToSafeNumber(row.expected_version, "github_copilot_oauth_attempt.expected_version"),
      expectedAuthorizationId: row.expected_authorization_id === null ? null : nonEmpty(row.expected_authorization_id, "expectedAuthorizationId"),
      expiresAt: timestamp(row.expires_at),
    };
  }
}
