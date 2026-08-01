import { createHash } from "node:crypto";

import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type ProjectShareLinkStatus = "active" | "expired" | "revoked";

export type ProjectShareLinkTarget =
  | {
      kind: "artifact_revision";
      artifactId: string;
      revisionId: string;
      revisionNumber: number;
      label: string;
    }
  | {
      kind: "board_snapshot";
      boardId: string;
      snapshotId: string;
      boardSequence: number;
      label: string;
    };

export interface ProjectShareLinkActor {
  actorId: string;
  displayName: string;
}

export interface ProjectShareLink {
  tenantId: string;
  projectId: string;
  linkId: string;
  target: ProjectShareLinkTarget;
  audience: "project_members";
  capabilities: readonly ["view"];
  status: ProjectShareLinkStatus;
  createdBy: ProjectShareLinkActor;
  createdAt: string;
  expiresAt: string;
  revokedBy?: ProjectShareLinkActor;
  revokedAt?: string;
}

export type CreateProjectShareLinkTarget =
  | { kind: "artifact_revision"; artifactId: string; revisionId: string }
  | { kind: "board_snapshot"; boardId: string; boardSequence: number };

export interface CreateProjectShareLinkInput {
  tenantId: string;
  projectId: string;
  linkId: string;
  target: CreateProjectShareLinkTarget;
  audience: "project_members";
  actor: ProjectShareLinkActor;
  idempotencyKey: string;
  createdAt: string;
  expiresAt: string;
}

export interface RevokeProjectShareLinkInput {
  tenantId: string;
  projectId: string;
  linkId: string;
  expectedStatus: "active";
  actor: ProjectShareLinkActor;
  idempotencyKey: string;
  revokedAt: string;
}

export interface ProjectShareLinkMutationResult {
  link: ProjectShareLink;
  replayed: boolean;
}

export type ProjectShareLinkStoreErrorCode =
  | "invalid_record"
  | "conflicting_record"
  | "missing_record"
  | "missing_target"
  | "stale_status";

export class ProjectShareLinkStoreError extends Error {
  constructor(
    readonly code: ProjectShareLinkStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProjectShareLinkStoreError";
  }
}

function text(value: unknown, path: string, maximum = 320): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new ProjectShareLinkStoreError("invalid_record", `${path} must be a bounded non-empty string`);
  }
  return value.trim();
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new ProjectShareLinkStoreError("invalid_record", `${path} must be an ISO timestamp`);
}

function safeInteger(value: unknown, path: string, minimum: number): number {
  const parsed = typeof value === "bigint" ? Number(value) : typeof value === "string" ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || (parsed as number) < minimum) {
    throw new ProjectShareLinkStoreError("invalid_record", `${path} must be a safe integer`);
  }
  return parsed as number;
}

function closed(value: unknown, allowed: readonly string[], path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ProjectShareLinkStoreError("invalid_record", `${path} must be an object`);
  }
  const record = value as Record<string, unknown>;
  if (Reflect.ownKeys(record).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new ProjectShareLinkStoreError("invalid_record", `${path} must be closed`);
  }
  return record;
}

function actor(value: unknown, path: string): ProjectShareLinkActor {
  const record = closed(value, ["actorId", "displayName"], path);
  return {
    actorId: text(record["actorId"], `${path}.actorId`, 240),
    displayName: text(record["displayName"], `${path}.displayName`),
  };
}

function target(value: unknown, path: string): CreateProjectShareLinkTarget {
  const record = closed(value, ["kind", "artifactId", "revisionId", "boardId", "boardSequence"], path);
  if (record["kind"] === "artifact_revision") {
    if (record["boardId"] !== undefined || record["boardSequence"] !== undefined) {
      throw new ProjectShareLinkStoreError("invalid_record", `${path} mixes target kinds`);
    }
    return {
      kind: "artifact_revision",
      artifactId: text(record["artifactId"], `${path}.artifactId`, 240),
      revisionId: text(record["revisionId"], `${path}.revisionId`, 240),
    };
  }
  if (record["kind"] !== "board_snapshot" || record["artifactId"] !== undefined || record["revisionId"] !== undefined) {
    throw new ProjectShareLinkStoreError("invalid_record", `${path}.kind is invalid`);
  }
  return {
    kind: "board_snapshot",
    boardId: text(record["boardId"], `${path}.boardId`, 240),
    boardSequence: safeInteger(record["boardSequence"], `${path}.boardSequence`, 0),
  };
}

function validateCreate(raw: CreateProjectShareLinkInput): CreateProjectShareLinkInput {
  const value = closed(raw, ["tenantId", "projectId", "linkId", "target", "audience", "actor", "idempotencyKey", "createdAt", "expiresAt"], "Create share link input");
  if (value["audience"] !== "project_members") {
    throw new ProjectShareLinkStoreError("invalid_record", "audience must be project_members");
  }
  const createdAt = timestamp(value["createdAt"], "createdAt");
  const expiresAt = timestamp(value["expiresAt"], "expiresAt");
  const lifetime = Date.parse(expiresAt) - Date.parse(createdAt);
  if (lifetime <= 0 || lifetime > 90 * 24 * 60 * 60 * 1_000) {
    throw new ProjectShareLinkStoreError("invalid_record", "expiresAt must be after createdAt and no more than 90 days later");
  }
  return {
    tenantId: text(value["tenantId"], "tenantId", 240),
    projectId: text(value["projectId"], "projectId", 240),
    linkId: text(value["linkId"], "linkId", 240),
    target: target(value["target"], "target"),
    audience: "project_members",
    actor: actor(value["actor"], "actor"),
    idempotencyKey: text(value["idempotencyKey"], "idempotencyKey", 240),
    createdAt,
    expiresAt,
  };
}

function validateRevoke(raw: RevokeProjectShareLinkInput): RevokeProjectShareLinkInput {
  const value = closed(raw, ["tenantId", "projectId", "linkId", "expectedStatus", "actor", "idempotencyKey", "revokedAt"], "Revoke share link input");
  if (value["expectedStatus"] !== "active") {
    throw new ProjectShareLinkStoreError("invalid_record", "expectedStatus must be active");
  }
  return {
    tenantId: text(value["tenantId"], "tenantId", 240),
    projectId: text(value["projectId"], "projectId", 240),
    linkId: text(value["linkId"], "linkId", 240),
    expectedStatus: "active",
    actor: actor(value["actor"], "actor"),
    idempotencyKey: text(value["idempotencyKey"], "idempotencyKey", 240),
    revokedAt: timestamp(value["revokedAt"], "revokedAt"),
  };
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`;
}

function statusAt(row: SqlRow, now: string): ProjectShareLinkStatus {
  if (row.revoked_at !== null && row.revoked_at !== undefined) return "revoked";
  return Date.parse(timestamp(row.expires_at, "project_share_link.expires_at")) <= Date.parse(now) ? "expired" : "active";
}

function linkFromRow(row: SqlRow, now: string): ProjectShareLink {
  const kind = row.target_kind;
  const decodedTarget: ProjectShareLinkTarget = kind === "artifact_revision"
    ? {
        kind,
        artifactId: text(row.target_artifact_id, "project_share_link.target_artifact_id", 240),
        revisionId: text(row.target_revision_id, "project_share_link.target_revision_id", 240),
        revisionNumber: safeInteger(row.target_revision_number, "project_share_link.target_revision_number", 1),
        label: text(row.target_label, "project_share_link.target_label"),
      }
    : kind === "board_snapshot"
      ? {
          kind,
          boardId: text(row.target_board_id, "project_share_link.target_board_id", 240),
          snapshotId: text(row.target_snapshot_id, "project_share_link.target_snapshot_id", 240),
          boardSequence: safeInteger(row.target_board_sequence, "project_share_link.target_board_sequence", 0),
          label: text(row.target_label, "project_share_link.target_label"),
        }
      : (() => { throw new ProjectShareLinkStoreError("invalid_record", "project_share_link.target_kind is invalid"); })();
  if (row.audience !== "project_members") {
    throw new ProjectShareLinkStoreError("invalid_record", "project_share_link.audience is invalid");
  }
  const revokedAt = row.revoked_at === null || row.revoked_at === undefined
    ? undefined
    : timestamp(row.revoked_at, "project_share_link.revoked_at");
  const revokedBy = revokedAt === undefined ? undefined : {
    actorId: text(row.revoked_by, "project_share_link.revoked_by", 240),
    displayName: text(row.revoked_by_display_name, "project_share_link.revoked_by_display_name"),
  };
  return {
    tenantId: text(row.tenant_id, "project_share_link.tenant_id", 240),
    projectId: text(row.project_id, "project_share_link.project_id", 240),
    linkId: text(row.link_id, "project_share_link.link_id", 240),
    target: decodedTarget,
    audience: "project_members",
    capabilities: ["view"],
    status: statusAt(row, now),
    createdBy: {
      actorId: text(row.created_by, "project_share_link.created_by", 240),
      displayName: text(row.created_by_display_name, "project_share_link.created_by_display_name"),
    },
    createdAt: timestamp(row.created_at, "project_share_link.created_at"),
    expiresAt: timestamp(row.expires_at, "project_share_link.expires_at"),
    ...(revokedBy === undefined || revokedAt === undefined ? {} : { revokedBy, revokedAt }),
  };
}

const LINK_SELECT = `
  SELECT tenant_id, project_id, link_id, target_kind, target_label,
         target_artifact_id, target_revision_id, target_revision_number,
         target_board_id, target_snapshot_id, target_board_sequence,
         audience, created_by, created_by_display_name, created_at, expires_at,
         revoked_by, revoked_by_display_name, revoked_at
  FROM project_share_link`;

async function getLink(sql: SqlExecutor, tenantId: string, projectId: string, linkId: string, now: string, lock = false): Promise<ProjectShareLink | undefined> {
  const result = await sql.query(
    `${LINK_SELECT} WHERE tenant_id = $1 AND project_id = $2 AND link_id = $3${lock ? " FOR UPDATE" : ""}`,
    [tenantId, projectId, linkId],
  );
  return result.rows[0] === undefined ? undefined : linkFromRow(result.rows[0], now);
}

async function lockIdempotency(sql: SqlExecutor, input: { tenantId: string; projectId: string; actorId: string; idempotencyKey: string }): Promise<void> {
  await sql.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    [digest({
      scope: "project_share_link_write",
      tenantId: input.tenantId,
      projectId: input.projectId,
      actorId: input.actorId,
      idempotencyKey: input.idempotencyKey,
    })],
  );
}

async function replayLinkId(sql: SqlExecutor, input: { tenantId: string; projectId: string; actorId: string; idempotencyKey: string; operation: string; requestHash: string }): Promise<string | undefined> {
  const result = await sql.query(
    `SELECT operation, request_hash, link_id FROM project_share_link_write_idempotency
     WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 AND idempotency_key = $4`,
    [input.tenantId, input.projectId, input.actorId, input.idempotencyKey],
  );
  const row = result.rows[0];
  if (row === undefined) return undefined;
  if (row.operation !== input.operation || row.request_hash !== input.requestHash) {
    throw new ProjectShareLinkStoreError("conflicting_record", "Share-link idempotency key was reused");
  }
  return text(row.link_id, "project_share_link_write_idempotency.link_id", 240);
}

async function saveReplay(sql: SqlExecutor, input: { tenantId: string; projectId: string; actorId: string; idempotencyKey: string; operation: string; requestHash: string; linkId: string; createdAt: string }): Promise<void> {
  await sql.query(
    `INSERT INTO project_share_link_write_idempotency
       (tenant_id, project_id, actor_id, idempotency_key, operation, request_hash, link_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [input.tenantId, input.projectId, input.actorId, input.idempotencyKey, input.operation, input.requestHash, input.linkId, input.createdAt],
  );
}

async function resolvedTarget(sql: SqlExecutor, input: CreateProjectShareLinkInput): Promise<ProjectShareLinkTarget> {
  if (input.target.kind === "artifact_revision") {
    const result = await sql.query(
      `SELECT revision.revision_number, revision.document->>'name' AS target_label
       FROM prototype_artifact_revision revision
       JOIN prototype_artifact artifact ON artifact.artifact_id = revision.artifact_id
       WHERE revision.project_id = $1 AND revision.artifact_id = $2 AND revision.revision_id = $3
         AND artifact.project_id = $1 AND artifact.deleted_at IS NULL`,
      [input.projectId, input.target.artifactId, input.target.revisionId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new ProjectShareLinkStoreError("missing_target", "Artifact revision was not found");
    return {
      ...input.target,
      revisionNumber: safeInteger(row.revision_number, "prototype_artifact_revision.revision_number", 1),
      label: text(row.target_label, "prototype_artifact_revision.document.name"),
    };
  }
  const result = await sql.query(
    `SELECT snapshot_id, board_sequence FROM board_snapshot
     WHERE board_id = $1 AND board_sequence = $2 AND document->>'projectId' = $3`,
    [input.target.boardId, input.target.boardSequence, input.projectId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new ProjectShareLinkStoreError("missing_target", "Board snapshot was not found");
  return {
    ...input.target,
    snapshotId: text(row.snapshot_id, "board_snapshot.snapshot_id", 240),
    boardSequence: safeInteger(row.board_sequence, "board_snapshot.board_sequence", 0),
    label: `Canvas snapshot r${input.target.boardSequence}`,
  };
}

export class PostgresProjectShareLinkStore {
  constructor(private readonly sql: SqlClient) {}

  async listLinks(tenantId: string, projectId: string, now: string): Promise<ProjectShareLink[]> {
    const scope = {
      tenantId: text(tenantId, "tenantId", 240),
      projectId: text(projectId, "projectId", 240),
      now: timestamp(now, "now"),
    };
    const result = await this.sql.query(
      `${LINK_SELECT} WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, link_id ASC`,
      [scope.tenantId, scope.projectId],
    );
    return result.rows.map((row) => linkFromRow(row, scope.now));
  }

  async getLink(tenantId: string, projectId: string, linkId: string, now: string): Promise<ProjectShareLink | undefined> {
    return getLink(
      this.sql,
      text(tenantId, "tenantId", 240),
      text(projectId, "projectId", 240),
      text(linkId, "linkId", 240),
      timestamp(now, "now"),
    );
  }

  async createLink(raw: CreateProjectShareLinkInput): Promise<ProjectShareLinkMutationResult> {
    const input = validateCreate(raw);
    const requestHash = digest({ operation: "create", target: input.target, audience: input.audience, expiresAt: input.expiresAt });
    return this.sql.transaction(async (tx) => {
      await lockIdempotency(tx, { ...input, actorId: input.actor.actorId });
      const replayedLinkId = await replayLinkId(tx, {
        ...input,
        actorId: input.actor.actorId,
        operation: "create",
        requestHash,
      });
      if (replayedLinkId !== undefined) {
        const replayed = await getLink(tx, input.tenantId, input.projectId, replayedLinkId, input.createdAt);
        if (replayed === undefined) throw new ProjectShareLinkStoreError("missing_record", "Replayed share link was not found");
        return { link: replayed, replayed: true };
      }
      const finalTarget = await resolvedTarget(tx, input);
      await tx.query(
        `INSERT INTO project_share_link
           (tenant_id, project_id, link_id, target_kind, target_label,
            target_artifact_id, target_revision_id, target_revision_number,
            target_board_id, target_snapshot_id, target_board_sequence,
            audience, created_by, created_by_display_name, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          input.tenantId, input.projectId, input.linkId, finalTarget.kind, finalTarget.label,
          finalTarget.kind === "artifact_revision" ? finalTarget.artifactId : null,
          finalTarget.kind === "artifact_revision" ? finalTarget.revisionId : null,
          finalTarget.kind === "artifact_revision" ? finalTarget.revisionNumber : null,
          finalTarget.kind === "board_snapshot" ? finalTarget.boardId : null,
          finalTarget.kind === "board_snapshot" ? finalTarget.snapshotId : null,
          finalTarget.kind === "board_snapshot" ? finalTarget.boardSequence : null,
          input.audience, input.actor.actorId, input.actor.displayName, input.createdAt, input.expiresAt,
        ],
      );
      await saveReplay(tx, {
        ...input,
        actorId: input.actor.actorId,
        operation: "create",
        requestHash,
        linkId: input.linkId,
      });
      const created = await getLink(tx, input.tenantId, input.projectId, input.linkId, input.createdAt);
      if (created === undefined) throw new ProjectShareLinkStoreError("missing_record", "Created share link was not found");
      return { link: created, replayed: false };
    });
  }

  async revokeLink(raw: RevokeProjectShareLinkInput): Promise<ProjectShareLinkMutationResult> {
    const input = validateRevoke(raw);
    const requestHash = digest({ operation: "revoke", linkId: input.linkId, expectedStatus: input.expectedStatus });
    return this.sql.transaction(async (tx) => {
      await lockIdempotency(tx, { ...input, actorId: input.actor.actorId });
      const replayedLinkId = await replayLinkId(tx, {
        ...input,
        actorId: input.actor.actorId,
        operation: "revoke",
        requestHash,
      });
      if (replayedLinkId !== undefined) {
        const replayed = await getLink(tx, input.tenantId, input.projectId, replayedLinkId, input.revokedAt);
        if (replayed === undefined) throw new ProjectShareLinkStoreError("missing_record", "Replayed share link was not found");
        return { link: replayed, replayed: true };
      }
      const current = await getLink(tx, input.tenantId, input.projectId, input.linkId, input.revokedAt, true);
      if (current === undefined) throw new ProjectShareLinkStoreError("missing_record", "Share link was not found");
      if (current.status !== input.expectedStatus) {
        throw new ProjectShareLinkStoreError("stale_status", "Share link is no longer active", {
          expectedStatus: input.expectedStatus,
          actualStatus: current.status,
        });
      }
      await tx.query(
        `UPDATE project_share_link
         SET revoked_by = $4, revoked_by_display_name = $5, revoked_at = $6
         WHERE tenant_id = $1 AND project_id = $2 AND link_id = $3`,
        [input.tenantId, input.projectId, input.linkId, input.actor.actorId, input.actor.displayName, input.revokedAt],
      );
      await saveReplay(tx, {
        ...input,
        actorId: input.actor.actorId,
        operation: "revoke",
        requestHash,
        createdAt: input.revokedAt,
      });
      const revoked = await getLink(tx, input.tenantId, input.projectId, input.linkId, input.revokedAt);
      if (revoked === undefined) throw new ProjectShareLinkStoreError("missing_record", "Revoked share link was not found");
      return { link: revoked, replayed: false };
    });
  }
}
