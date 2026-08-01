import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export const PROJECT_API_TOKEN_SCOPES = ["read", "write"] as const;

export type ProjectApiTokenScope = (typeof PROJECT_API_TOKEN_SCOPES)[number];
export type ProjectApiTokenStatus = "active" | "expired" | "revoked";

export interface ProjectApiToken {
  tenantId: string;
  projectId: string;
  tokenId: string;
  name: string;
  scope: ProjectApiTokenScope;
  status: ProjectApiTokenStatus;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
}

export interface ProjectApiTokenPrincipal {
  projectId: string;
  tokenId: string;
  scope: ProjectApiTokenScope;
  actorId: string;
  email: string;
  displayName: string;
  expiresAt: string;
}

export interface CreateProjectApiTokenInput {
  tenantId: string;
  projectId: string;
  tokenId: string;
  tokenHash: string;
  name: string;
  scope: ProjectApiTokenScope;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}

export interface RevokeProjectApiTokenInput {
  tenantId: string;
  projectId: string;
  tokenId: string;
  expectedStatus: "active";
  revokedBy: string;
  revokedAt: string;
}

export type ProjectApiTokenStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "missing_creator"
  | "quota_exceeded"
  | "stale_status";

export class ProjectApiTokenStoreError extends Error {
  constructor(
    readonly code: ProjectApiTokenStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProjectApiTokenStoreError";
  }
}

function invalid(message: string): never {
  throw new ProjectApiTokenStoreError("invalid_record", message);
}

function text(value: unknown, path: string, maximum = 240): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    return invalid(`${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  return invalid(`${path} must be an ISO timestamp`);
}

function tokenHash(value: unknown): string {
  const result = text(value, "tokenHash", 71);
  if (!/^sha256:[0-9a-f]{64}$/u.test(result)) invalid("tokenHash must be a canonical SHA-256 digest");
  return result;
}

function scope(value: unknown): ProjectApiTokenScope {
  const result = text(value, "scope", 16) as ProjectApiTokenScope;
  if (!PROJECT_API_TOKEN_SCOPES.includes(result)) invalid("scope must be read or write");
  return result;
}

function statusAt(row: SqlRow, now: string): ProjectApiTokenStatus {
  if (row.revoked_at !== null && row.revoked_at !== undefined) return "revoked";
  return Date.parse(timestamp(row.expires_at, "project_api_token.expires_at")) <= Date.parse(now)
    ? "expired"
    : "active";
}

function tokenFromRow(row: SqlRow, now: string): ProjectApiToken {
  const lastUsedAt = row.last_used_at === null || row.last_used_at === undefined
    ? undefined
    : timestamp(row.last_used_at, "project_api_token.last_used_at");
  const revokedAt = row.revoked_at === null || row.revoked_at === undefined
    ? undefined
    : timestamp(row.revoked_at, "project_api_token.revoked_at");
  const revokedBy = row.revoked_by === null || row.revoked_by === undefined
    ? undefined
    : text(row.revoked_by, "project_api_token.revoked_by");
  if ((revokedAt === undefined) !== (revokedBy === undefined)) invalid("stored API token revocation is incoherent");
  return {
    tenantId: text(row.tenant_id, "project_api_token.tenant_id"),
    projectId: text(row.project_id, "project_api_token.project_id"),
    tokenId: text(row.token_id, "project_api_token.token_id"),
    name: text(row.name, "project_api_token.name", 80),
    scope: scope(row.scope),
    status: statusAt(row, now),
    createdBy: text(row.created_by, "project_api_token.created_by"),
    createdAt: timestamp(row.created_at, "project_api_token.created_at"),
    expiresAt: timestamp(row.expires_at, "project_api_token.expires_at"),
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    ...(revokedAt === undefined || revokedBy === undefined ? {} : { revokedAt, revokedBy }),
  };
}

function validateCreate(input: CreateProjectApiTokenInput): CreateProjectApiTokenInput {
  const createdAt = timestamp(input.createdAt, "createdAt");
  const expiresAt = timestamp(input.expiresAt, "expiresAt");
  const lifetime = Date.parse(expiresAt) - Date.parse(createdAt);
  if (lifetime <= 0 || lifetime > 365 * 24 * 60 * 60 * 1_000) {
    invalid("expiresAt must be after createdAt and no more than 365 days later");
  }
  return {
    tenantId: text(input.tenantId, "tenantId"),
    projectId: text(input.projectId, "projectId"),
    tokenId: text(input.tokenId, "tokenId"),
    tokenHash: tokenHash(input.tokenHash),
    name: text(input.name, "name", 80),
    scope: scope(input.scope),
    createdBy: text(input.createdBy, "createdBy"),
    createdAt,
    expiresAt,
  };
}

function validateRevoke(input: RevokeProjectApiTokenInput): RevokeProjectApiTokenInput {
  if (input.expectedStatus !== "active") invalid("expectedStatus must be active");
  return {
    tenantId: text(input.tenantId, "tenantId"),
    projectId: text(input.projectId, "projectId"),
    tokenId: text(input.tokenId, "tokenId"),
    expectedStatus: "active",
    revokedBy: text(input.revokedBy, "revokedBy"),
    revokedAt: timestamp(input.revokedAt, "revokedAt"),
  };
}

const TOKEN_SELECT = `
  SELECT tenant_id, project_id, token_id, name, scope, created_by, created_at,
         expires_at, last_used_at, revoked_by, revoked_at
  FROM project_api_token`;

async function getToken(
  sql: SqlExecutor,
  tenantId: string,
  projectId: string,
  tokenId: string,
  now: string,
  lock = false,
): Promise<ProjectApiToken | undefined> {
  const result = await sql.query(
    `${TOKEN_SELECT} WHERE tenant_id = $1 AND project_id = $2 AND token_id = $3${lock ? " FOR UPDATE" : ""}`,
    [tenantId, projectId, tokenId],
  );
  return result.rows[0] === undefined ? undefined : tokenFromRow(result.rows[0], now);
}

export class PostgresProjectApiTokenStore {
  constructor(private readonly sql: SqlClient) {}

  async listTokens(tenantId: string, projectId: string, now: string): Promise<ProjectApiToken[]> {
    const scopeInput = {
      tenantId: text(tenantId, "tenantId"),
      projectId: text(projectId, "projectId"),
      now: timestamp(now, "now"),
    };
    const result = await this.sql.query(
      `${TOKEN_SELECT} WHERE tenant_id = $1 AND project_id = $2
       ORDER BY (revoked_at IS NULL AND expires_at > $3) DESC, created_at DESC, token_id ASC
       LIMIT 100`,
      [scopeInput.tenantId, scopeInput.projectId, scopeInput.now],
    );
    return result.rows.map((row) => tokenFromRow(row, scopeInput.now));
  }

  async createToken(raw: CreateProjectApiTokenInput): Promise<ProjectApiToken> {
    const input = validateCreate(raw);
    return this.sql.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`project_api_token_quota:${JSON.stringify([input.tenantId, input.projectId])}`],
      );
      const creator = await tx.query(
        `SELECT 1 FROM project_membership
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
        [input.tenantId, input.projectId, input.createdBy],
      );
      if (creator.rows[0] === undefined) {
        throw new ProjectApiTokenStoreError("missing_creator", "API token creator is not a current Project member");
      }
      const active = await tx.query(
        `SELECT COUNT(*)::int AS count FROM project_api_token
         WHERE tenant_id = $1 AND project_id = $2 AND revoked_at IS NULL AND expires_at > $3`,
        [input.tenantId, input.projectId, input.createdAt],
      );
      if (Number(active.rows[0]?.count) >= 50) {
        throw new ProjectApiTokenStoreError("quota_exceeded", "Project already has 50 active API tokens");
      }
      const inserted = await tx.query(
        `INSERT INTO project_api_token
           (tenant_id, project_id, token_id, token_hash, name, scope,
            created_by, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT DO NOTHING
         RETURNING token_id`,
        [
          input.tenantId, input.projectId, input.tokenId, input.tokenHash,
          input.name, input.scope, input.createdBy, input.createdAt, input.expiresAt,
        ],
      );
      if (inserted.rows[0] === undefined) {
        throw new ProjectApiTokenStoreError("conflicting_record", "API token id or secret digest already exists");
      }
      const created = await getToken(tx, input.tenantId, input.projectId, input.tokenId, input.createdAt);
      if (created === undefined) throw new ProjectApiTokenStoreError("missing_record", "Created API token was not found");
      return created;
    });
  }

  async revokeToken(raw: RevokeProjectApiTokenInput): Promise<ProjectApiToken> {
    const input = validateRevoke(raw);
    return this.sql.transaction(async (tx) => {
      const current = await getToken(tx, input.tenantId, input.projectId, input.tokenId, input.revokedAt, true);
      if (current === undefined) throw new ProjectApiTokenStoreError("missing_record", "API token was not found");
      if (current.status !== input.expectedStatus) {
        throw new ProjectApiTokenStoreError("stale_status", "API token is no longer active", {
          expectedStatus: input.expectedStatus,
          actualStatus: current.status,
        });
      }
      await tx.query(
        `UPDATE project_api_token SET revoked_by = $4, revoked_at = $5
         WHERE tenant_id = $1 AND project_id = $2 AND token_id = $3`,
        [input.tenantId, input.projectId, input.tokenId, input.revokedBy, input.revokedAt],
      );
      const revoked = await getToken(tx, input.tenantId, input.projectId, input.tokenId, input.revokedAt);
      if (revoked === undefined) throw new ProjectApiTokenStoreError("missing_record", "Revoked API token was not found");
      return revoked;
    });
  }

  async authenticateToken(rawHash: string, rawNow: string): Promise<ProjectApiTokenPrincipal | undefined> {
    const hash = tokenHash(rawHash);
    const now = timestamp(rawNow, "now");
    const result = await this.sql.query(
      `SELECT token.project_id, token.token_id, token.scope, token.expires_at,
              membership.actor_id, membership.email, membership.display_name,
              token.last_used_at
       FROM project_api_token token
       JOIN project_membership membership
         ON membership.tenant_id = token.tenant_id
        AND membership.project_id = token.project_id
        AND membership.actor_id = token.created_by
       WHERE token.token_hash = $1 AND token.revoked_at IS NULL AND token.expires_at > $2`,
      [hash, now],
    );
    const row = result.rows[0];
    if (row === undefined) return undefined;
    const lastUsedAt = row.last_used_at === null || row.last_used_at === undefined
      ? undefined
      : timestamp(row.last_used_at, "project_api_token.last_used_at");
    if (lastUsedAt === undefined || Date.parse(now) - Date.parse(lastUsedAt) >= 15 * 60 * 1_000) {
      await this.sql.query(
        `UPDATE project_api_token SET last_used_at = $2
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2
           AND (last_used_at IS NULL OR last_used_at <= $2::timestamptz - INTERVAL '15 minutes')`,
        [hash, now],
      );
    }
    return {
      projectId: text(row.project_id, "project_api_token.project_id"),
      tokenId: text(row.token_id, "project_api_token.token_id"),
      scope: scope(row.scope),
      actorId: text(row.actor_id, "project_membership.actor_id"),
      email: text(row.email, "project_membership.email", 320),
      displayName: text(row.display_name, "project_membership.display_name", 320),
      expiresAt: timestamp(row.expires_at, "project_api_token.expires_at"),
    };
  }
}
