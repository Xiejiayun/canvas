import type { SqlClient } from "@societas/persistence-postgres";

export interface GoogleAuthLoginAttempt {
  stateHash: string;
  pkceVerifier: string;
  nonce: string;
  returnTo: string;
  createdAt: string;
  expiresAt: string;
}

export interface GoogleAuthIdentity {
  actorId: string;
  googleSubject: string;
  email: string;
  displayName: string;
}

export interface GoogleAuthSession extends GoogleAuthIdentity {
  expiresAt: string;
}

export interface ProductRequestIdentity {
  actorId: string;
  email: string;
  displayName: string;
  authMethod: "google" | "development" | "service" | "api_token";
  apiTokenId?: string;
  apiTokenProjectId?: string;
  apiTokenScope?: "read" | "write";
}

export interface GoogleAuthStore {
  createLoginAttempt(attempt: GoogleAuthLoginAttempt): Promise<void>;
  consumeLoginAttempt(stateHash: string, now: string): Promise<GoogleAuthLoginAttempt | undefined>;
  upsertIdentity(input: GoogleAuthIdentity & { loginAt: string }): Promise<GoogleAuthIdentity>;
  createSession(input: { tokenHash: string; actorId: string; createdAt: string; expiresAt: string }): Promise<void>;
  getSession(tokenHash: string, now: string): Promise<GoogleAuthSession | undefined>;
  revokeSession(tokenHash: string): Promise<void>;
}

function text(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Google auth store returned invalid ${field}`);
  }
  return value;
}

function timestamp(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  throw new Error(`Google auth store returned invalid ${field}`);
}

export class PostgresGoogleAuthStore implements GoogleAuthStore {
  constructor(
    private readonly sql: SqlClient,
    private readonly tenantId: string,
  ) {}

  async createLoginAttempt(attempt: GoogleAuthLoginAttempt): Promise<void> {
    await this.sql.transaction(async (tx) => {
      await tx.query(
        "DELETE FROM google_auth_login_attempt WHERE tenant_id = $1 AND expires_at <= $2",
        [this.tenantId, attempt.createdAt],
      );
      await tx.query(
        `INSERT INTO google_auth_login_attempt
           (tenant_id, state_hash, pkce_verifier, nonce, return_to, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          this.tenantId,
          attempt.stateHash,
          attempt.pkceVerifier,
          attempt.nonce,
          attempt.returnTo,
          attempt.createdAt,
          attempt.expiresAt,
        ],
      );
    });
  }

  async consumeLoginAttempt(stateHash: string, now: string): Promise<GoogleAuthLoginAttempt | undefined> {
    const result = await this.sql.query(
      `DELETE FROM google_auth_login_attempt
       WHERE tenant_id = $1 AND state_hash = $2 AND expires_at > $3
       RETURNING state_hash, pkce_verifier, nonce, return_to, created_at, expires_at`,
      [this.tenantId, stateHash, now],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : {
      stateHash: text(row, "state_hash"),
      pkceVerifier: text(row, "pkce_verifier"),
      nonce: text(row, "nonce"),
      returnTo: text(row, "return_to"),
      createdAt: timestamp(row, "created_at"),
      expiresAt: timestamp(row, "expires_at"),
    };
  }

  async upsertIdentity(input: GoogleAuthIdentity & { loginAt: string }): Promise<GoogleAuthIdentity> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const result = await this.sql.query(
      `INSERT INTO google_auth_identity
         (tenant_id, actor_id, google_subject, email, normalized_email, display_name, created_at, last_login_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
       ON CONFLICT (tenant_id, google_subject) DO UPDATE
         SET email = EXCLUDED.email,
             normalized_email = EXCLUDED.normalized_email,
             display_name = EXCLUDED.display_name,
             last_login_at = EXCLUDED.last_login_at
       RETURNING actor_id, google_subject, email, display_name`,
      [
        this.tenantId,
        input.actorId,
        input.googleSubject,
        input.email,
        normalizedEmail,
        input.displayName,
        input.loginAt,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("Google auth identity was not persisted");
    return {
      actorId: text(row, "actor_id"),
      googleSubject: text(row, "google_subject"),
      email: text(row, "email"),
      displayName: text(row, "display_name"),
    };
  }

  async createSession(input: { tokenHash: string; actorId: string; createdAt: string; expiresAt: string }): Promise<void> {
    await this.sql.transaction(async (tx) => {
      await tx.query(
        "DELETE FROM google_auth_session WHERE tenant_id = $1 AND expires_at <= $2",
        [this.tenantId, input.createdAt],
      );
      await tx.query(
        `INSERT INTO google_auth_session
           (tenant_id, token_hash, actor_id, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5)`,
        [this.tenantId, input.tokenHash, input.actorId, input.createdAt, input.expiresAt],
      );
    });
  }

  async getSession(tokenHash: string, now: string): Promise<GoogleAuthSession | undefined> {
    const result = await this.sql.query(
      `SELECT i.actor_id, i.google_subject, i.email, i.display_name, s.expires_at
       FROM google_auth_session s
       JOIN google_auth_identity i
         ON i.tenant_id = s.tenant_id AND i.actor_id = s.actor_id
       WHERE s.tenant_id = $1 AND s.token_hash = $2 AND s.expires_at > $3`,
      [this.tenantId, tokenHash, now],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : {
      actorId: text(row, "actor_id"),
      googleSubject: text(row, "google_subject"),
      email: text(row, "email"),
      displayName: text(row, "display_name"),
      expiresAt: timestamp(row, "expires_at"),
    };
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.sql.query(
      "DELETE FROM google_auth_session WHERE tenant_id = $1 AND token_hash = $2",
      [this.tenantId, tokenHash],
    );
  }
}
