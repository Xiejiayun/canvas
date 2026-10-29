import { createHash } from "node:crypto";

import {
  validateProjectContextRevision,
  type ProjectContextRevision,
  type ResolvedDesignSystemProjection,
} from "@societas/project-context";

import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type ProjectContextStoreErrorCode = "invalid_record" | "conflicting_record" | "missing_record";

export class ProjectContextStoreError extends Error {
  constructor(
    readonly code: ProjectContextStoreErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProjectContextStoreError";
  }
}

export interface SaveProjectContextInput {
  revision: ProjectContextRevision;
  expectedRevisionNumber: number;
  actorId: string;
  idempotencyKey: string;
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

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ProjectContextStoreError("invalid_record", `${path} must be a non-empty string`);
  }
  return value;
}

function timestamp(value: unknown, path: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  throw new PostgresCodecError(`${path} is not a valid timestamp`, path);
}

function validateInput(raw: SaveProjectContextInput): SaveProjectContextInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ProjectContextStoreError("invalid_record", "Project context save input must be an object");
  }
  const allowed = new Set(["revision", "expectedRevisionNumber", "actorId", "idempotencyKey"]);
  if (Reflect.ownKeys(raw).some((key) => typeof key !== "string" || !allowed.has(key))) {
    throw new ProjectContextStoreError("invalid_record", "Project context save input is not closed");
  }
  let revision: ProjectContextRevision;
  try {
    revision = validateProjectContextRevision(raw.revision);
  } catch (error) {
    throw new ProjectContextStoreError(
      "invalid_record",
      `Project context revision is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Number.isSafeInteger(raw.expectedRevisionNumber) || raw.expectedRevisionNumber < 0) {
    throw new ProjectContextStoreError("invalid_record", "expectedRevisionNumber must be a non-negative safe integer");
  }
  requiredString(raw.actorId, "actorId");
  requiredString(raw.idempotencyKey, "idempotencyKey");
  if (revision.revisionNumber !== raw.expectedRevisionNumber + 1) {
    throw new ProjectContextStoreError("invalid_record", "revisionNumber must equal expectedRevisionNumber + 1");
  }
  if (revision.createdBy !== raw.actorId) {
    throw new ProjectContextStoreError("invalid_record", "createdBy must match the trusted actor");
  }
  return structuredClone({ ...raw, revision });
}

function semanticRequest(input: SaveProjectContextInput): unknown {
  const {
    id: _id,
    revisionNumber: _revisionNumber,
    parentRevisionId: _parentRevisionId,
    createdBy: _createdBy,
    createdAt: _createdAt,
    ...content
  } = input.revision;
  // Identity and audit metadata do not change the idempotent request content.
  void _id;
  void _revisionNumber;
  void _parentRevisionId;
  void _createdBy;
  void _createdAt;
  return {
    projectId: input.revision.projectId,
    expectedRevisionNumber: input.expectedRevisionNumber,
    actorId: input.actorId,
    content,
  };
}

function revisionFromRow(row: SqlRow): ProjectContextRevision {
  let revision: ProjectContextRevision;
  try {
    revision = validateProjectContextRevision(structuredClone(row.document));
  } catch (error) {
    throw new PostgresCodecError(
      `stored Project context is invalid: ${error instanceof Error ? error.message : String(error)}`,
      "project_context_revision.document",
    );
  }
  const revisionNumber = int8ToSafeNumber(row.revision_number, "project_context_revision.revision_number");
  if (
    revision.id !== row.revision_id
    || revision.projectId !== row.project_id
    || revision.revisionNumber !== revisionNumber
    || (revision.parentRevisionId ?? null) !== (row.parent_revision_id ?? null)
    || revision.createdBy !== row.created_by
    || revision.createdAt !== timestamp(row.created_at, "project_context_revision.created_at")
    || digest(revision) !== row.content_hash
  ) {
    throw new PostgresCodecError(
      "stored Project context columns disagree with its document",
      "project_context_revision.document",
    );
  }
  return revision;
}

const REVISION_SELECT = `
  SELECT project_id, revision_id, revision_number, parent_revision_id,
         document, content_hash, created_by, created_at
  FROM project_context_revision`;

async function getRevision(
  client: SqlExecutor,
  projectId: string,
  revisionId: string,
): Promise<ProjectContextRevision | undefined> {
  const result = await client.query(
    `${REVISION_SELECT} WHERE project_id = $1 AND revision_id = $2`,
    [projectId, revisionId],
  );
  return result.rows[0] === undefined ? undefined : revisionFromRow(result.rows[0]);
}

export class PostgresProjectContextStore {
  constructor(private readonly client: SqlClient) {}

  async getDesignSystemProjection(projectId: string, revisionId: string): Promise<ResolvedDesignSystemProjection | undefined> {
    requiredString(projectId, "projectId");
    requiredString(revisionId, "revisionId");
    const result = await this.client.query(
      "SELECT payload FROM a26_artifact_revision WHERE project_id = $1 AND revision_id = $2 AND kind = 'design_system'",
      [projectId, revisionId],
    );
    const payload: unknown = result.rows[0]?.payload;
    if (payload === undefined) return undefined;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new PostgresCodecError("Design system tokens must be an object", "a26_artifact_revision.payload");
    const tokens: Record<string, string | number> = {};
    const omittedTokenNames: string[] = [];
    let characters = 0;
    for (const [name, raw] of Object.entries(payload).sort(([a], [b]) => a.localeCompare(b))) {
      // The existing durable contract accepts both raw token values and typed DesignToken objects.
      const value: unknown = typeof raw === "object" && raw !== null && !Array.isArray(raw) && "value" in raw ? raw.value : raw;
      const size = name.length + (typeof value === "string" ? value.length : 24);
      if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/u.test(name) || (typeof value !== "string" && typeof value !== "number") || (typeof value === "number" && !Number.isFinite(value)) || (typeof value === "string" && (value.length === 0 || value.length > 500)) || Object.keys(tokens).length >= 128 || characters + size > 3_000) {
        omittedTokenNames.push(name.slice(0, 80));
        continue;
      }
      characters += size;
      Object.defineProperty(tokens, name, { value, enumerable: true, writable: true, configurable: true });
    }
    return { revisionId, tokens, omittedTokenNames: omittedTokenNames.slice(0, 128) };
  }

  async getCurrent(projectId: string): Promise<ProjectContextRevision | undefined> {
    requiredString(projectId, "projectId");
    const result = await this.client.query(
      `SELECT r.project_id, r.revision_id, r.revision_number, r.parent_revision_id,
              r.document, r.content_hash, r.created_by, r.created_at
       FROM project_context_revision r
       JOIN project_context_head h
         ON h.project_id = r.project_id AND h.current_revision_id = r.revision_id
       WHERE h.project_id = $1`,
      [projectId],
    );
    return result.rows[0] === undefined ? undefined : revisionFromRow(result.rows[0]);
  }

  async getRevision(projectId: string, revisionId: string): Promise<ProjectContextRevision | undefined> {
    requiredString(projectId, "projectId");
    requiredString(revisionId, "revisionId");
    return getRevision(this.client, projectId, revisionId);
  }

  async listRevisions(projectId: string): Promise<ProjectContextRevision[]> {
    requiredString(projectId, "projectId");
    const result = await this.client.query(
      `${REVISION_SELECT} WHERE project_id = $1 ORDER BY revision_number ASC`,
      [projectId],
    );
    return result.rows.map(revisionFromRow);
  }

  async saveRevision(raw: SaveProjectContextInput): Promise<ProjectContextRevision> {
    const input = validateInput(raw);
    const requestHash = digest(semanticRequest(input));
    const contentHash = digest(input.revision);
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [digest([input.revision.projectId, "project-context"])]);
      const replay = await tx.query(
        `SELECT request_hash, revision_id
         FROM project_context_save_idempotency
         WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
        [input.revision.projectId, input.actorId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (replayRow.request_hash !== requestHash) {
          throw new ProjectContextStoreError("conflicting_record", "Project context idempotency key was reused");
        }
        const durable = await getRevision(tx, input.revision.projectId, String(replayRow.revision_id));
        if (durable === undefined) {
          throw new PostgresCodecError("Project context replay points to missing state", "project_context_save_idempotency");
        }
        return structuredClone(durable);
      }

      const currentResult = await tx.query(
        `SELECT current_revision_id, current_revision_number, created_at, updated_at
         FROM project_context_head WHERE project_id = $1 FOR UPDATE`,
        [input.revision.projectId],
      );
      const current = currentResult.rows[0];
      if (current === undefined) {
        if (input.expectedRevisionNumber !== 0 || input.revision.parentRevisionId !== undefined) {
          throw new ProjectContextStoreError("missing_record", "Project context head does not exist");
        }
      } else {
        const currentNumber = int8ToSafeNumber(current.current_revision_number, "project_context_head.current_revision_number");
        if (currentNumber !== input.expectedRevisionNumber) {
          throw new ProjectContextStoreError("conflicting_record", "Project context head changed", {
            expectedRevisionNumber: input.expectedRevisionNumber,
            currentRevisionNumber: currentNumber,
          });
        }
        if (
          input.revision.parentRevisionId !== current.current_revision_id
          || Date.parse(input.revision.createdAt) < Date.parse(timestamp(current.updated_at, "project_context_head.updated_at"))
        ) {
          throw new ProjectContextStoreError("conflicting_record", "Project context parent or time moved backwards");
        }
      }

      const inserted = await tx.query(
        `INSERT INTO project_context_revision
         (project_id, revision_id, revision_number, parent_revision_id, document, content_hash, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT DO NOTHING
         RETURNING revision_id`,
        [
          input.revision.projectId,
          input.revision.id,
          input.revision.revisionNumber,
          input.revision.parentRevisionId ?? null,
          input.revision,
          contentHash,
          input.actorId,
          input.revision.createdAt,
        ],
      );
      if (inserted.rowCount !== 1) {
        throw new ProjectContextStoreError(
          "conflicting_record",
          "Project context revision identity or number already exists",
        );
      }
      if (current === undefined) {
        await tx.query(
          `INSERT INTO project_context_head
           (project_id, current_revision_id, current_revision_number, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$5)`,
          [input.revision.projectId, input.revision.id, input.revision.revisionNumber, input.actorId, input.revision.createdAt],
        );
      } else {
        await tx.query(
          `UPDATE project_context_head
           SET current_revision_id = $2, current_revision_number = $3, updated_at = $4
           WHERE project_id = $1`,
          [input.revision.projectId, input.revision.id, input.revision.revisionNumber, input.revision.createdAt],
        );
      }
      await tx.query(
        `INSERT INTO project_context_save_idempotency
         (project_id, actor_id, idempotency_key, request_hash, revision_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [input.revision.projectId, input.actorId, input.idempotencyKey, requestHash, input.revision.id, input.revision.createdAt],
      );
      return structuredClone(input.revision);
    });
  }
}
