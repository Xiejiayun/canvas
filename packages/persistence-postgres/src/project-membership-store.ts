import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export const PROJECT_MEMBERSHIP_ROLES = ["owner", "editor", "commenter", "viewer"] as const;

export type ProjectMembershipRole = (typeof PROJECT_MEMBERSHIP_ROLES)[number];

export interface ProjectMembership {
  tenantId: string;
  projectId: string;
  actorId: string;
  email: string;
  displayName: string;
  role: ProjectMembershipRole;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

export interface BootstrapProjectOwnerInput {
  tenantId: string;
  projectId: string;
  actorId: string;
  email: string;
  displayName: string;
  createdAt: string;
  mode: "configured-owner" | "first-member";
}

function boundedText(value: unknown, path: string, maximum = 320): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new TypeError(`${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function email(value: unknown): string {
  const normalized = boundedText(value, "email").toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/u.test(normalized)) throw new TypeError("email must be valid");
  return normalized;
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new TypeError(`${path} must be an ISO timestamp`);
}

function membershipFromRow(row: SqlRow): ProjectMembership {
  const role = boundedText(row.role, "project_membership.role") as ProjectMembershipRole;
  if (!PROJECT_MEMBERSHIP_ROLES.includes(role)) throw new TypeError("project_membership.role is invalid");
  return {
    tenantId: boundedText(row.tenant_id, "project_membership.tenant_id", 240),
    projectId: boundedText(row.project_id, "project_membership.project_id", 240),
    actorId: boundedText(row.actor_id, "project_membership.actor_id", 240),
    email: email(row.email),
    displayName: boundedText(row.display_name, "project_membership.display_name"),
    role,
    createdBy: boundedText(row.created_by, "project_membership.created_by", 240),
    createdAt: timestamp(row.created_at, "project_membership.created_at"),
    updatedBy: boundedText(row.updated_by, "project_membership.updated_by", 240),
    updatedAt: timestamp(row.updated_at, "project_membership.updated_at"),
  };
}

const MEMBERSHIP_SELECT = `
  SELECT tenant_id, project_id, actor_id, email, display_name, role,
         created_by, created_at, updated_by, updated_at
  FROM project_membership`;

async function getMembership(
  sql: SqlExecutor,
  tenantId: string,
  projectId: string,
  actorId: string,
): Promise<ProjectMembership | undefined> {
  const result = await sql.query(
    `${MEMBERSHIP_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
    [tenantId, projectId, actorId],
  );
  return result.rows[0] === undefined ? undefined : membershipFromRow(result.rows[0]);
}

function validateBootstrapInput(input: BootstrapProjectOwnerInput): BootstrapProjectOwnerInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError("Project owner bootstrap input must be an object");
  }
  const allowed = new Set(["tenantId", "projectId", "actorId", "email", "displayName", "createdAt", "mode"]);
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.has(key))) {
    throw new TypeError("Project owner bootstrap input must be closed");
  }
  if (input.mode !== "configured-owner" && input.mode !== "first-member") {
    throw new TypeError("Project owner bootstrap mode is invalid");
  }
  return {
    tenantId: boundedText(input.tenantId, "tenantId", 240),
    projectId: boundedText(input.projectId, "projectId", 240),
    actorId: boundedText(input.actorId, "actorId", 240),
    email: email(input.email),
    displayName: boundedText(input.displayName, "displayName"),
    createdAt: timestamp(input.createdAt, "createdAt"),
    mode: input.mode,
  };
}

export class PostgresProjectMembershipStore {
  constructor(private readonly sql: SqlClient) {}

  async getMembership(tenantId: string, projectId: string, actorId: string): Promise<ProjectMembership | undefined> {
    return getMembership(
      this.sql,
      boundedText(tenantId, "tenantId", 240),
      boundedText(projectId, "projectId", 240),
      boundedText(actorId, "actorId", 240),
    );
  }

  async listMemberships(tenantId: string, projectId: string): Promise<ProjectMembership[]> {
    const result = await this.sql.query(
      `${MEMBERSHIP_SELECT}
       WHERE tenant_id = $1 AND project_id = $2
       ORDER BY CASE role WHEN 'owner' THEN 1 WHEN 'editor' THEN 2 WHEN 'commenter' THEN 3 ELSE 4 END,
                actor_id ASC`,
      [boundedText(tenantId, "tenantId", 240), boundedText(projectId, "projectId", 240)],
    );
    return result.rows.map(membershipFromRow);
  }

  async bootstrapOwner(raw: BootstrapProjectOwnerInput): Promise<ProjectMembership | undefined> {
    const input = validateBootstrapInput(raw);
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `project-membership:${input.tenantId}:${input.projectId}`,
      ]);
      const existing = await getMembership(tx, input.tenantId, input.projectId, input.actorId);
      if (existing !== undefined) return existing;
      if (input.mode === "first-member") {
        const count = await tx.query(
          `SELECT EXISTS (
             SELECT 1 FROM project_membership WHERE tenant_id = $1 AND project_id = $2
           ) AS has_member`,
          [input.tenantId, input.projectId],
        );
        if (count.rows[0]?.has_member === true) return undefined;
      }
      await tx.query(
        `INSERT INTO project_membership
           (tenant_id, project_id, actor_id, email, normalized_email, display_name, role,
            created_by, created_at, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$4,$5,'owner',$3,$6,$3,$6)
         ON CONFLICT (tenant_id, project_id, actor_id) DO NOTHING`,
        [input.tenantId, input.projectId, input.actorId, input.email, input.displayName, input.createdAt],
      );
      return getMembership(tx, input.tenantId, input.projectId, input.actorId);
    });
  }
}
