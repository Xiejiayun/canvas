import { createHash } from "node:crypto";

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

export type ProjectAccessRequestStatus = "pending" | "approved" | "denied";
export type RequestedProjectMembershipRole = Exclude<ProjectMembershipRole, "owner">;

export interface ProjectAccessRequest {
  tenantId: string;
  projectId: string;
  requestId: string;
  requesterActorId: string;
  email: string;
  displayName: string;
  requestedRole: RequestedProjectMembershipRole;
  status: ProjectAccessRequestStatus;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedRole?: ProjectMembershipRole;
}

export interface RequestProjectAccessInput {
  tenantId: string;
  projectId: string;
  requestId: string;
  requesterActorId: string;
  email: string;
  displayName: string;
  requestedRole: RequestedProjectMembershipRole;
  idempotencyKey: string;
  createdAt: string;
}

export interface ResolveProjectAccessInput {
  tenantId: string;
  projectId: string;
  requestId: string;
  resolverActorId: string;
  decision: "approve" | "deny";
  role?: ProjectMembershipRole;
  idempotencyKey: string;
  resolvedAt: string;
}

export interface ChangeProjectMembershipInput {
  tenantId: string;
  projectId: string;
  ownerActorId: string;
  subjectActorId: string;
  expectedRole: ProjectMembershipRole;
  operation: "set_role" | "remove";
  role?: ProjectMembershipRole;
  idempotencyKey: string;
  changedAt: string;
}

export interface ProjectMembershipChangeResult {
  operation: "set_role" | "remove";
  previous: ProjectMembership;
  membership?: ProjectMembership;
}

export interface StoreMutationResult<T> {
  value: T;
  replayed: boolean;
}

export type ProjectMembershipStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "forbidden"
  | "already_member"
  | "pending_request_exists"
  | "last_owner";

export class ProjectMembershipStoreError extends Error {
  constructor(
    readonly code: ProjectMembershipStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProjectMembershipStoreError";
  }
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

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
}

function role(value: unknown, path: string): ProjectMembershipRole {
  const decoded = boundedText(value, path) as ProjectMembershipRole;
  if (!PROJECT_MEMBERSHIP_ROLES.includes(decoded)) throw new TypeError(`${path} is invalid`);
  return decoded;
}

function requestedRole(value: unknown, path: string): RequestedProjectMembershipRole {
  const decoded = role(value, path);
  if (decoded === "owner") throw new TypeError(`${path} cannot be owner`);
  return decoded;
}

function membershipFromRow(row: SqlRow): ProjectMembership {
  return {
    tenantId: boundedText(row.tenant_id, "project_membership.tenant_id", 240),
    projectId: boundedText(row.project_id, "project_membership.project_id", 240),
    actorId: boundedText(row.actor_id, "project_membership.actor_id", 240),
    email: email(row.email),
    displayName: boundedText(row.display_name, "project_membership.display_name"),
    role: role(row.role, "project_membership.role"),
    createdBy: boundedText(row.created_by, "project_membership.created_by", 240),
    createdAt: timestamp(row.created_at, "project_membership.created_at"),
    updatedBy: boundedText(row.updated_by, "project_membership.updated_by", 240),
    updatedAt: timestamp(row.updated_at, "project_membership.updated_at"),
  };
}

function membershipFromValue(value: unknown, path: string): ProjectMembership {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${path} is invalid`);
  const item = value as Record<string, unknown>;
  const keys = ["tenantId", "projectId", "actorId", "email", "displayName", "role", "createdBy", "createdAt", "updatedBy", "updatedAt"];
  if (Reflect.ownKeys(item).some((key) => typeof key !== "string" || !keys.includes(key))) throw new TypeError(`${path} is not closed`);
  return {
    tenantId: boundedText(item["tenantId"], `${path}.tenantId`, 240),
    projectId: boundedText(item["projectId"], `${path}.projectId`, 240),
    actorId: boundedText(item["actorId"], `${path}.actorId`, 240),
    email: email(item["email"]),
    displayName: boundedText(item["displayName"], `${path}.displayName`),
    role: role(item["role"], `${path}.role`),
    createdBy: boundedText(item["createdBy"], `${path}.createdBy`, 240),
    createdAt: timestamp(item["createdAt"], `${path}.createdAt`),
    updatedBy: boundedText(item["updatedBy"], `${path}.updatedBy`, 240),
    updatedAt: timestamp(item["updatedAt"], `${path}.updatedAt`),
  };
}

function accessRequestFromRow(row: SqlRow): ProjectAccessRequest {
  const status = boundedText(row.status, "project_access_request.status") as ProjectAccessRequestStatus;
  if (status !== "pending" && status !== "approved" && status !== "denied") {
    throw new TypeError("project_access_request.status is invalid");
  }
  const resolvedAt = row.resolved_at === null || row.resolved_at === undefined
    ? undefined
    : timestamp(row.resolved_at, "project_access_request.resolved_at");
  const resolvedBy = row.resolved_by === null || row.resolved_by === undefined
    ? undefined
    : boundedText(row.resolved_by, "project_access_request.resolved_by", 240);
  const resolvedRole = row.resolved_role === null || row.resolved_role === undefined
    ? undefined
    : role(row.resolved_role, "project_access_request.resolved_role");
  if (
    (status === "pending" && (resolvedAt !== undefined || resolvedBy !== undefined || resolvedRole !== undefined))
    || (status === "approved" && (resolvedAt === undefined || resolvedBy === undefined || resolvedRole === undefined))
    || (status === "denied" && (resolvedAt === undefined || resolvedBy === undefined || resolvedRole !== undefined))
  ) throw new TypeError("project_access_request resolution is incoherent");
  return {
    tenantId: boundedText(row.tenant_id, "project_access_request.tenant_id", 240),
    projectId: boundedText(row.project_id, "project_access_request.project_id", 240),
    requestId: boundedText(row.request_id, "project_access_request.request_id", 240),
    requesterActorId: boundedText(row.requester_actor_id, "project_access_request.requester_actor_id", 240),
    email: email(row.email),
    displayName: boundedText(row.display_name, "project_access_request.display_name"),
    requestedRole: requestedRole(row.requested_role, "project_access_request.requested_role"),
    status,
    createdAt: timestamp(row.created_at, "project_access_request.created_at"),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedRole === undefined ? {} : { resolvedRole }),
  };
}

function membershipChangeResultFromValue(value: unknown): ProjectMembershipChangeResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("membership change result is invalid");
  const item = value as Record<string, unknown>;
  if (Reflect.ownKeys(item).some((key) => key !== "operation" && key !== "previous" && key !== "membership")) {
    throw new TypeError("membership change result is not closed");
  }
  if (item["operation"] !== "set_role" && item["operation"] !== "remove") throw new TypeError("membership change operation is invalid");
  const membership = item["membership"] === undefined ? undefined : membershipFromValue(item["membership"], "membership change result.membership");
  if ((item["operation"] === "remove") !== (membership === undefined)) throw new TypeError("membership change result is incoherent");
  return {
    operation: item["operation"],
    previous: membershipFromValue(item["previous"], "membership change result.previous"),
    ...(membership === undefined ? {} : { membership }),
  };
}

const MEMBERSHIP_SELECT = `
  SELECT tenant_id, project_id, actor_id, email, display_name, role,
         created_by, created_at, updated_by, updated_at
  FROM project_membership`;

const ACCESS_REQUEST_SELECT = `
  SELECT tenant_id, project_id, request_id, requester_actor_id, email, display_name,
         requested_role, status, created_at, resolved_at, resolved_by, resolved_role
  FROM project_access_request`;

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

async function getAccessRequest(
  sql: SqlExecutor,
  tenantId: string,
  projectId: string,
  requestId: string,
): Promise<ProjectAccessRequest | undefined> {
  const result = await sql.query(
    `${ACCESS_REQUEST_SELECT}
     WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3`,
    [tenantId, projectId, requestId],
  );
  return result.rows[0] === undefined ? undefined : accessRequestFromRow(result.rows[0]);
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

function closedInput(raw: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ProjectMembershipStoreError("invalid_record", `${label} must be an object`);
  }
  const value = raw as Record<string, unknown>;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new ProjectMembershipStoreError("invalid_record", `${label} must be closed`);
  }
  return value;
}

function validateRequestAccessInput(raw: RequestProjectAccessInput): RequestProjectAccessInput {
  const value = closedInput(raw, ["tenantId", "projectId", "requestId", "requesterActorId", "email", "displayName", "requestedRole", "idempotencyKey", "createdAt"], "Access request input");
  try {
    return {
      tenantId: boundedText(value["tenantId"], "tenantId", 240),
      projectId: boundedText(value["projectId"], "projectId", 240),
      requestId: boundedText(value["requestId"], "requestId", 240),
      requesterActorId: boundedText(value["requesterActorId"], "requesterActorId", 240),
      email: email(value["email"]),
      displayName: boundedText(value["displayName"], "displayName"),
      requestedRole: requestedRole(value["requestedRole"], "requestedRole"),
      idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
      createdAt: timestamp(value["createdAt"], "createdAt"),
    };
  } catch (error) {
    throw new ProjectMembershipStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
}

function validateResolveAccessInput(raw: ResolveProjectAccessInput): ResolveProjectAccessInput {
  const value = closedInput(raw, ["tenantId", "projectId", "requestId", "resolverActorId", "decision", "role", "idempotencyKey", "resolvedAt"], "Access resolution input");
  if (value["decision"] !== "approve" && value["decision"] !== "deny") {
    throw new ProjectMembershipStoreError("invalid_record", "decision must be approve or deny");
  }
  if ((value["decision"] === "approve") !== (value["role"] !== undefined)) {
    throw new ProjectMembershipStoreError("invalid_record", "approve requires role and deny forbids role");
  }
  try {
    return {
      tenantId: boundedText(value["tenantId"], "tenantId", 240),
      projectId: boundedText(value["projectId"], "projectId", 240),
      requestId: boundedText(value["requestId"], "requestId", 240),
      resolverActorId: boundedText(value["resolverActorId"], "resolverActorId", 240),
      decision: value["decision"],
      ...(value["role"] === undefined ? {} : { role: role(value["role"], "role") }),
      idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
      resolvedAt: timestamp(value["resolvedAt"], "resolvedAt"),
    };
  } catch (error) {
    throw new ProjectMembershipStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
}

function validateChangeMembershipInput(raw: ChangeProjectMembershipInput): ChangeProjectMembershipInput {
  const value = closedInput(raw, ["tenantId", "projectId", "ownerActorId", "subjectActorId", "expectedRole", "operation", "role", "idempotencyKey", "changedAt"], "Membership change input");
  if (value["operation"] !== "set_role" && value["operation"] !== "remove") {
    throw new ProjectMembershipStoreError("invalid_record", "operation must be set_role or remove");
  }
  if ((value["operation"] === "set_role") !== (value["role"] !== undefined)) {
    throw new ProjectMembershipStoreError("invalid_record", "set_role requires role and remove forbids role");
  }
  try {
    return {
      tenantId: boundedText(value["tenantId"], "tenantId", 240),
      projectId: boundedText(value["projectId"], "projectId", 240),
      ownerActorId: boundedText(value["ownerActorId"], "ownerActorId", 240),
      subjectActorId: boundedText(value["subjectActorId"], "subjectActorId", 240),
      expectedRole: role(value["expectedRole"], "expectedRole"),
      operation: value["operation"],
      ...(value["role"] === undefined ? {} : { role: role(value["role"], "role") }),
      idempotencyKey: boundedText(value["idempotencyKey"], "idempotencyKey", 240),
      changedAt: timestamp(value["changedAt"], "changedAt"),
    };
  } catch (error) {
    throw new ProjectMembershipStoreError("invalid_record", error instanceof Error ? error.message : String(error));
  }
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

  async listAccessRequests(tenantId: string, projectId: string): Promise<ProjectAccessRequest[]> {
    const result = await this.sql.query(
      `${ACCESS_REQUEST_SELECT}
       WHERE tenant_id = $1 AND project_id = $2
       ORDER BY CASE status WHEN 'pending' THEN 1 ELSE 2 END, created_at DESC, request_id ASC`,
      [boundedText(tenantId, "tenantId", 240), boundedText(projectId, "projectId", 240)],
    );
    return result.rows.map(accessRequestFromRow);
  }

  async listAccessRequestsForActor(
    tenantId: string,
    projectId: string,
    requesterActorId: string,
  ): Promise<ProjectAccessRequest[]> {
    const result = await this.sql.query(
      `${ACCESS_REQUEST_SELECT}
       WHERE tenant_id = $1 AND project_id = $2 AND requester_actor_id = $3
       ORDER BY created_at DESC, request_id ASC`,
      [
        boundedText(tenantId, "tenantId", 240),
        boundedText(projectId, "projectId", 240),
        boundedText(requesterActorId, "requesterActorId", 240),
      ],
    );
    return result.rows.map(accessRequestFromRow);
  }

  async requestAccess(raw: RequestProjectAccessInput): Promise<StoreMutationResult<ProjectAccessRequest>> {
    const input = validateRequestAccessInput(raw);
    const requestHash = digest({
      tenantId: input.tenantId,
      projectId: input.projectId,
      requesterActorId: input.requesterActorId,
      email: input.email,
      requestedRole: input.requestedRole,
    });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `project-access-request:${input.tenantId}:${input.projectId}:${input.requesterActorId}`,
      ]);
      const replay = await tx.query(
        `SELECT request_hash, request_id
         FROM project_access_request_create_idempotency
         WHERE tenant_id = $1 AND project_id = $2
           AND requester_actor_id = $3 AND idempotency_key = $4`,
        [input.tenantId, input.projectId, input.requesterActorId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new ProjectMembershipStoreError("conflicting_record", "Access request idempotency key was reused");
        }
        const durable = await getAccessRequest(tx, input.tenantId, input.projectId, String(replay.rows[0].request_id));
        if (durable === undefined) throw new TypeError("Access request replay points to missing state");
        return { value: durable, replayed: true };
      }
      if (await getMembership(tx, input.tenantId, input.projectId, input.requesterActorId) !== undefined) {
        throw new ProjectMembershipStoreError("already_member", "Actor is already a Project member");
      }
      const pending = await tx.query(
        `SELECT request_id FROM project_access_request
         WHERE tenant_id = $1 AND project_id = $2 AND requester_actor_id = $3 AND status = 'pending'`,
        [input.tenantId, input.projectId, input.requesterActorId],
      );
      if (pending.rows[0] !== undefined) {
        throw new ProjectMembershipStoreError("pending_request_exists", "A pending access request already exists", {
          requestId: pending.rows[0].request_id,
        });
      }
      await tx.query(
        `INSERT INTO project_access_request
           (tenant_id, project_id, request_id, requester_actor_id, email, normalized_email,
            display_name, requested_role, status, created_at)
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7,'pending',$8)`,
        [input.tenantId, input.projectId, input.requestId, input.requesterActorId, input.email, input.displayName, input.requestedRole, input.createdAt],
      );
      await tx.query(
        `INSERT INTO project_access_request_create_idempotency
           (tenant_id, project_id, requester_actor_id, idempotency_key,
            request_hash, request_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.tenantId, input.projectId, input.requesterActorId, input.idempotencyKey, requestHash, input.requestId, input.createdAt],
      );
      const created = await getAccessRequest(tx, input.tenantId, input.projectId, input.requestId);
      if (created === undefined) throw new TypeError("Access request was not persisted");
      return { value: created, replayed: false };
    });
  }

  async resolveAccessRequest(raw: ResolveProjectAccessInput): Promise<StoreMutationResult<ProjectAccessRequest>> {
    const input = validateResolveAccessInput(raw);
    const requestHash = digest({
      tenantId: input.tenantId,
      projectId: input.projectId,
      requestId: input.requestId,
      resolverActorId: input.resolverActorId,
      decision: input.decision,
      role: input.role,
    });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `project-membership:${input.tenantId}:${input.projectId}`,
      ]);
      const replay = await tx.query(
        `SELECT request_hash, request_id
         FROM project_access_request_resolve_idempotency
         WHERE tenant_id = $1 AND project_id = $2
           AND resolver_actor_id = $3 AND idempotency_key = $4`,
        [input.tenantId, input.projectId, input.resolverActorId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new ProjectMembershipStoreError("conflicting_record", "Access resolution idempotency key was reused");
        }
        const durable = await getAccessRequest(tx, input.tenantId, input.projectId, String(replay.rows[0].request_id));
        if (durable === undefined) throw new TypeError("Access resolution replay points to missing state");
        return { value: durable, replayed: true };
      }
      const resolver = await getMembership(tx, input.tenantId, input.projectId, input.resolverActorId);
      if (resolver?.role !== "owner") {
        throw new ProjectMembershipStoreError("forbidden", "Only a Project owner can resolve access requests");
      }
      const currentResult = await tx.query(
        `${ACCESS_REQUEST_SELECT}
         WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3
         FOR UPDATE`,
        [input.tenantId, input.projectId, input.requestId],
      );
      const current = currentResult.rows[0] === undefined ? undefined : accessRequestFromRow(currentResult.rows[0]);
      if (current === undefined) throw new ProjectMembershipStoreError("missing_record", "Access request was not found");
      if (current.status !== "pending") {
        throw new ProjectMembershipStoreError("conflicting_record", "Access request is already resolved", { status: current.status });
      }
      if (Date.parse(input.resolvedAt) < Date.parse(current.createdAt)) {
        throw new ProjectMembershipStoreError("conflicting_record", "Access resolution time predates the request");
      }
      if (input.decision === "approve") {
        if (await getMembership(tx, input.tenantId, input.projectId, current.requesterActorId) !== undefined) {
          throw new ProjectMembershipStoreError("already_member", "Requester is already a Project member");
        }
        await tx.query(
          `INSERT INTO project_membership
             (tenant_id, project_id, actor_id, email, normalized_email, display_name, role,
              created_by, created_at, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$7,$8)`,
          [input.tenantId, input.projectId, current.requesterActorId, current.email, current.displayName, input.role, input.resolverActorId, input.resolvedAt],
        );
      }
      await tx.query(
        `UPDATE project_access_request
         SET status = $4, resolved_at = $5, resolved_by = $6, resolved_role = $7
         WHERE tenant_id = $1 AND project_id = $2 AND request_id = $3`,
        [
          input.tenantId,
          input.projectId,
          input.requestId,
          input.decision === "approve" ? "approved" : "denied",
          input.resolvedAt,
          input.resolverActorId,
          input.decision === "approve" ? input.role : null,
        ],
      );
      await tx.query(
        `INSERT INTO project_access_request_resolve_idempotency
           (tenant_id, project_id, resolver_actor_id, idempotency_key,
            request_hash, request_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [input.tenantId, input.projectId, input.resolverActorId, input.idempotencyKey, requestHash, input.requestId, input.resolvedAt],
      );
      const resolved = await getAccessRequest(tx, input.tenantId, input.projectId, input.requestId);
      if (resolved === undefined) throw new TypeError("Access request resolution was not persisted");
      return { value: resolved, replayed: false };
    });
  }

  async changeMembership(raw: ChangeProjectMembershipInput): Promise<StoreMutationResult<ProjectMembershipChangeResult>> {
    const input = validateChangeMembershipInput(raw);
    const requestHash = digest({
      tenantId: input.tenantId,
      projectId: input.projectId,
      ownerActorId: input.ownerActorId,
      subjectActorId: input.subjectActorId,
      expectedRole: input.expectedRole,
      operation: input.operation,
      role: input.role,
    });
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `project-membership:${input.tenantId}:${input.projectId}`,
      ]);
      const replay = await tx.query(
        `SELECT request_hash, result
         FROM project_membership_change_idempotency
         WHERE tenant_id = $1 AND project_id = $2
           AND owner_actor_id = $3 AND idempotency_key = $4`,
        [input.tenantId, input.projectId, input.ownerActorId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new ProjectMembershipStoreError("conflicting_record", "Membership change idempotency key was reused");
        }
        return { value: membershipChangeResultFromValue(replay.rows[0].result), replayed: true };
      }
      const owner = await getMembership(tx, input.tenantId, input.projectId, input.ownerActorId);
      if (owner?.role !== "owner") {
        throw new ProjectMembershipStoreError("forbidden", "Only a Project owner can change membership");
      }
      const subjectResult = await tx.query(
        `${MEMBERSHIP_SELECT}
         WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3
         FOR UPDATE`,
        [input.tenantId, input.projectId, input.subjectActorId],
      );
      const previous = subjectResult.rows[0] === undefined ? undefined : membershipFromRow(subjectResult.rows[0]);
      if (previous === undefined) throw new ProjectMembershipStoreError("missing_record", "Project member was not found");
      if (previous.role !== input.expectedRole) {
        throw new ProjectMembershipStoreError("conflicting_record", "Project member role changed", {
          expectedRole: input.expectedRole,
          currentRole: previous.role,
        });
      }
      if (input.operation === "set_role" && input.role === previous.role) {
        throw new ProjectMembershipStoreError("conflicting_record", "Project member already has the requested role");
      }
      if (input.operation === "remove" || input.role !== "owner") {
        const personalOwner = await tx.query(
          `SELECT 1 FROM user_personal_workspace
           WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
          [input.tenantId, input.projectId, input.subjectActorId],
        );
        if (personalOwner.rows.length > 0) {
          throw new ProjectMembershipStoreError("forbidden", "The personal workspace owner cannot be removed or demoted.");
        }
      }
      if (previous.role === "owner" && (input.operation === "remove" || input.role !== "owner")) {
        const ownerCount = await tx.query(
          `SELECT COUNT(*)::int AS count FROM project_membership
           WHERE tenant_id = $1 AND project_id = $2 AND role = 'owner'`,
          [input.tenantId, input.projectId],
        );
        if (Number(ownerCount.rows[0]?.count) <= 1) {
          throw new ProjectMembershipStoreError("last_owner", "The last Project owner cannot be removed or demoted");
        }
      }
      let membership: ProjectMembership | undefined;
      if (input.operation === "remove") {
        await tx.query(
          `DELETE FROM project_membership
           WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
          [input.tenantId, input.projectId, input.subjectActorId],
        );
      } else {
        if (Date.parse(input.changedAt) < Date.parse(previous.createdAt)) {
          throw new ProjectMembershipStoreError("conflicting_record", "Membership change time predates creation");
        }
        await tx.query(
          `UPDATE project_membership
           SET role = $4, updated_by = $5, updated_at = $6
           WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3`,
          [input.tenantId, input.projectId, input.subjectActorId, input.role, input.ownerActorId, input.changedAt],
        );
        membership = await getMembership(tx, input.tenantId, input.projectId, input.subjectActorId);
        if (membership === undefined) throw new TypeError("Membership change was not persisted");
      }
      const result: ProjectMembershipChangeResult = {
        operation: input.operation,
        previous,
        ...(membership === undefined ? {} : { membership }),
      };
      await tx.query(
        `INSERT INTO project_membership_change_idempotency
           (tenant_id, project_id, owner_actor_id, idempotency_key,
            request_hash, subject_actor_id, result, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [input.tenantId, input.projectId, input.ownerActorId, input.idempotencyKey, requestHash, input.subjectActorId, result, input.changedAt],
      );
      return { value: structuredClone(result), replayed: false };
    });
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
