import type {
  PrototypeArtifactRecord,
  PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";
import {
  validatePrototypeArtifactRecord,
  validatePrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";

import {
  validateEditableArtifactRecord, validateEditableArtifactRevisionRecord,
  type EditableArtifactRecord, type EditableArtifactRevisionRecord,
} from "@societas/editable-artifact-contracts";
import type { SqlClient, SqlExecutor } from "./sql-client.js";

interface ArtifactStoreCodec<A, R> {
  artifact(value: unknown): A;
  revision(value: unknown): R;
}

export class PrototypeArtifactStoreError extends Error {
  readonly code: "conflicting_record" | "missing_record" | "invalid_record";
  readonly detail: Record<string, unknown> | undefined;

  constructor(
    code: "conflicting_record" | "missing_record" | "invalid_record",
    message: string,
    detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "PrototypeArtifactStoreError";
    this.code = code;
    this.detail = detail;
  }
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function equal(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function iso(value: unknown, path: string): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new PrototypeArtifactStoreError("invalid_record", `${path} is not a valid timestamp`);
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new PrototypeArtifactStoreError("invalid_record", `${path} must be a non-empty string`);
  }
  return value;
}

function artifactFromRow<A, R>(row: Record<string, unknown>, codec: ArtifactStoreCodec<A, R>): A {
  const record = {
    artifactId: requiredString(row["artifact_id"], "artifact.artifactId"),
    projectId: requiredString(row["project_id"], "artifact.projectId"),
    kind: requiredString(row["kind"], "artifact.kind"),
    currentRevisionId: requiredString(row["current_revision_id"], "artifact.currentRevisionId"),
    createdBy: requiredString(row["created_by"], "artifact.createdBy"),
    createdAt: iso(row["created_at"], "artifact.createdAt"),
    ...(row["deleted_at"] === null || row["deleted_at"] === undefined
      ? {}
      : { deletedAt: iso(row["deleted_at"], "artifact.deletedAt") }),
  };
  return codec.artifact(record);
}

function revisionFromRow<A, R>(row: Record<string, unknown>, codec: ArtifactStoreCodec<A, R>): R {
  const record = {
    revisionId: requiredString(row["revision_id"], "revision.revisionId"),
    artifactId: requiredString(row["artifact_id"], "revision.artifactId"),
    projectId: requiredString(row["project_id"], "revision.projectId"),
    revisionNumber: Number(row["revision_number"]),
    ...(row["parent_revision_id"] === null || row["parent_revision_id"] === undefined
      ? {}
      : { parentRevisionId: requiredString(row["parent_revision_id"], "revision.parentRevisionId") }),
    ...(row["restored_from_revision_id"] === null || row["restored_from_revision_id"] === undefined
      ? {}
      : { restoredFromRevisionId: requiredString(row["restored_from_revision_id"], "revision.restoredFromRevisionId") }),
    ...(row["variant_lineage"] === null || row["variant_lineage"] === undefined
      ? {}
      : { variant: structuredClone(row["variant_lineage"]) }),
    status: requiredString(row["status"], "revision.status"),
    document: row["document"],
    contentHash: requiredString(row["content_hash"], "revision.contentHash"),
    createdBy: requiredString(row["created_by"], "revision.createdBy"),
    createdAt: iso(row["created_at"], "revision.createdAt"),
  };
  return codec.revision(record);
}

const ARTIFACT_COLUMNS =
  "artifact_id, project_id, kind, current_revision_id, created_by, created_at, deleted_at";
const REVISION_COLUMNS =
  "revision_id, artifact_id, project_id, revision_number, parent_revision_id, restored_from_revision_id, variant_lineage, status, document, content_hash, created_by, created_at";

class PostgresArtifactStore<A extends EditableArtifactRecord, R extends EditableArtifactRevisionRecord> {
  readonly #client: SqlClient;

  constructor(client: SqlClient, private readonly codec: ArtifactStoreCodec<A, R>) {
    this.#client = client;
  }

  async getArtifact(artifactId: string): Promise<A | undefined> {
    const result = await this.#client.query(
      `SELECT ${ARTIFACT_COLUMNS} FROM prototype_artifact WHERE artifact_id = $1`,
      [artifactId],
    );
    return result.rows[0] === undefined ? undefined : artifactFromRow(result.rows[0], this.codec);
  }

  async getForkOrigin(artifactId: string): Promise<{ artifactId: string; revisionId: string } | undefined> {
    const result = await this.#client.query("SELECT source_artifact_id, source_revision_id FROM prototype_artifact_fork WHERE artifact_id = $1", [artifactId]);
    const row = result.rows[0];
    return row === undefined ? undefined : {
      artifactId: requiredString(row["source_artifact_id"], "fork.artifactId"),
      revisionId: requiredString(row["source_revision_id"], "fork.revisionId"),
    };
  }

  async getArtifactsBatch(artifactIds: readonly string[]): Promise<Map<string, A>> {
    const out = new Map<string, A>();
    if (artifactIds.length === 0) return out;
    const unique = [...new Set(artifactIds)];
    const result = await this.#client.query(
      `SELECT ${ARTIFACT_COLUMNS} FROM prototype_artifact WHERE artifact_id = ANY($1::text[])`,
      [unique],
    );
    for (let i = 0; i < result.rows.length; i++) {
      const artifact = artifactFromRow(result.rows[i]!, this.codec);
      out.set(artifact.artifactId, artifact);
    }
    return out;
  }

  async getRevisionsBatch(revisionIds: readonly string[]): Promise<Map<string, R>> {
    const out = new Map<string, R>();
    if (revisionIds.length === 0) return out;
    const unique = [...new Set(revisionIds)];
    const result = await this.#client.query(
      `SELECT ${REVISION_COLUMNS} FROM prototype_artifact_revision WHERE revision_id = ANY($1::text[])`,
      [unique],
    );
    for (let i = 0; i < result.rows.length; i++) {
      const revision = revisionFromRow(result.rows[i]!, this.codec);
      out.set(revision.revisionId, revision);
    }
    return out;
  }

  async getRevision(revisionId: string): Promise<R | undefined> {
    const result = await this.#client.query(
      `SELECT ${REVISION_COLUMNS} FROM prototype_artifact_revision WHERE revision_id = $1`,
      [revisionId],
    );
    return result.rows[0] === undefined ? undefined : revisionFromRow(result.rows[0], this.codec);
  }

  async listArtifactRevisions(artifactId: string): Promise<R[]> {
    const result = await this.#client.query(
      `SELECT ${REVISION_COLUMNS} FROM prototype_artifact_revision
       WHERE artifact_id = $1
       ORDER BY revision_number ASC, revision_id ASC`,
      [artifactId],
    );
    return result.rows.map(row => revisionFromRow(row, this.codec));
  }

  async listProjectArtifacts(projectId: string): Promise<A[]> {
    const result = await this.#client.query(
      `SELECT ${ARTIFACT_COLUMNS} FROM prototype_artifact
       WHERE project_id = $1 AND deleted_at IS NULL
       ORDER BY created_at ASC, artifact_id ASC`,
      [projectId],
    );
    return result.rows.map(row => artifactFromRow(row, this.codec));
  }

  async saveArtifactRevision(
    artifact: A,
    revision: R,
    expectedBaseRevisionId?: string,
  ): Promise<void> {
    this.codec.artifact(artifact);
    this.codec.revision(revision);
    if (
      artifact.artifactId !== revision.artifactId ||
      artifact.projectId !== revision.projectId ||
      artifact.kind !== revision.document.kind ||
      artifact.currentRevisionId !== revision.revisionId
    ) {
      throw new PrototypeArtifactStoreError("invalid_record", "artifact and revision identities must match");
    }
    await this.#client.transaction(async (tx) => {
      const existingArtifact = await this.#artifactForUpdate(tx, artifact.artifactId);
      const existingRevision = await this.#revisionForUpdate(tx, revision.revisionId);
      if (expectedBaseRevisionId !== undefined) {
        if (existingArtifact === undefined) {
          throw new PrototypeArtifactStoreError("missing_record", "candidate base artifact is missing", {
            artifactId: artifact.artifactId,
            expectedBaseRevisionId,
          });
        }
        const exactTargetReplay = existingArtifact.currentRevisionId === revision.revisionId
          && existingRevision !== undefined
          && equal(existingRevision, {
            ...revision,
            createdAt: new Date(revision.createdAt).toISOString(),
          });
        if (
          existingArtifact.currentRevisionId !== expectedBaseRevisionId
          && !exactTargetReplay
        ) {
          throw new PrototypeArtifactStoreError("conflicting_record", "candidate base artifact revision has changed", {
            artifactId: artifact.artifactId,
            expectedBaseRevisionId,
            currentRevisionId: existingArtifact.currentRevisionId,
          });
        }
      }
      if (existingArtifact === undefined) {
        await tx.query(
          `INSERT INTO prototype_artifact
             (artifact_id, project_id, kind, current_revision_id, created_by, created_at, deleted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [artifact.artifactId, artifact.projectId, artifact.kind, artifact.currentRevisionId, artifact.createdBy, artifact.createdAt, artifact.deletedAt ?? null],
        );
      } else if (
        existingArtifact.projectId !== artifact.projectId ||
        existingArtifact.kind !== artifact.kind ||
        existingArtifact.createdBy !== artifact.createdBy ||
        existingArtifact.createdAt !== new Date(artifact.createdAt).toISOString()
      ) {
        throw new PrototypeArtifactStoreError("conflicting_record", "artifact identity already refers to different immutable data", { artifactId: artifact.artifactId });
      }

      if (revision.parentRevisionId !== undefined) {
        const parent = await tx.query(
          "SELECT artifact_id, variant_lineage FROM prototype_artifact_revision WHERE revision_id = $1",
          [revision.parentRevisionId],
        );
        const parentRow = parent.rows[0];
        if (parentRow?.["artifact_id"] !== revision.artifactId) {
          throw new PrototypeArtifactStoreError("missing_record", "parent revision is missing or belongs to another artifact", { parentRevisionId: revision.parentRevisionId });
        }
        const parentVariant = parentRow["variant_lineage"] ?? undefined;
        if (canonical(parentVariant) !== canonical(revision.variant)) {
          throw new PrototypeArtifactStoreError("conflicting_record", "variant lineage must remain immutable across child revisions", {
            parentRevisionId: revision.parentRevisionId,
          });
        }
      }
      if (revision.restoredFromRevisionId !== undefined) {
        const source = await tx.query(
          `SELECT artifact_id, project_id, revision_number, document, content_hash
             FROM prototype_artifact_revision WHERE revision_id = $1`,
          [revision.restoredFromRevisionId],
        );
        const sourceRow = source.rows[0];
        if (
          sourceRow === undefined
          || sourceRow["artifact_id"] !== revision.artifactId
          || sourceRow["project_id"] !== revision.projectId
        ) {
          throw new PrototypeArtifactStoreError("missing_record", "restore source revision is missing or outside the artifact", {
            restoredFromRevisionId: revision.restoredFromRevisionId,
          });
        }
        if (
          Number(sourceRow["revision_number"]) >= revision.revisionNumber
          || sourceRow["content_hash"] !== revision.contentHash
          || !equal(sourceRow["document"], revision.document)
        ) {
          throw new PrototypeArtifactStoreError("conflicting_record", "restored revision must exactly preserve older source content", {
            restoredFromRevisionId: revision.restoredFromRevisionId,
          });
        }
      }
      if (revision.variant !== undefined) {
        const base = await tx.query(
          "SELECT artifact_id, project_id, content_hash FROM prototype_artifact_revision WHERE revision_id = $1",
          [revision.variant.baseArtifactRevisionId],
        );
        const baseRow = base.rows[0];
        if (
          baseRow === undefined
          || baseRow["project_id"] !== revision.projectId
          || baseRow["artifact_id"] === revision.artifactId
          || baseRow["content_hash"] !== revision.variant.baseContentHash
        ) {
          throw new PrototypeArtifactStoreError("missing_record", "variant base revision is missing, changed, or belongs to the same artifact", {
            baseArtifactRevisionId: revision.variant.baseArtifactRevisionId,
          });
        }
      }

      if (existingRevision === undefined) {
        await tx.query(
          `INSERT INTO prototype_artifact_revision
             (revision_id, artifact_id, project_id, revision_number, parent_revision_id, restored_from_revision_id, variant_lineage, status, document, content_hash, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12)`,
          [revision.revisionId, revision.artifactId, revision.projectId, revision.revisionNumber, revision.parentRevisionId ?? null, revision.restoredFromRevisionId ?? null, revision.variant === undefined ? null : JSON.stringify(revision.variant), revision.status, JSON.stringify(revision.document), revision.contentHash, revision.createdBy, revision.createdAt],
        );
      } else if (!equal(existingRevision, { ...revision, createdAt: new Date(revision.createdAt).toISOString() })) {
        throw new PrototypeArtifactStoreError("conflicting_record", "revision id already refers to different data", { revisionId: revision.revisionId });
      }

      await tx.query(
        "UPDATE prototype_artifact SET current_revision_id = $2, deleted_at = $3 WHERE artifact_id = $1",
        [artifact.artifactId, revision.revisionId, artifact.deletedAt ?? null],
      );
    });
  }

  async markRevisionKept(artifactId: string, revisionId: string): Promise<R> {
    return this.#client.transaction(async (tx) => {
      const revision = await this.#revisionForUpdate(tx, revisionId);
      if (revision === undefined || revision.artifactId !== artifactId) {
        throw new PrototypeArtifactStoreError("missing_record", "prototype revision was not found", { artifactId, revisionId });
      }
      await tx.query("UPDATE prototype_artifact_revision SET status = 'kept' WHERE revision_id = $1", [revisionId]);
      await tx.query("UPDATE prototype_artifact SET current_revision_id = $2 WHERE artifact_id = $1", [artifactId, revisionId]);
      return { ...revision, status: "kept" };
    });
  }

  async discardDraft(
    artifactId: string,
    revisionId: string,
    deletedAt: string,
  ): Promise<A> {
    const canonicalDeletedAt = iso(deletedAt, "artifact.deletedAt");
    return this.#client.transaction(async (tx) => {
      const artifact = await this.#artifactForUpdate(tx, artifactId);
      const revision = await this.#revisionForUpdate(tx, revisionId);
      if (artifact === undefined || revision === undefined || revision.artifactId !== artifactId) {
        throw new PrototypeArtifactStoreError("missing_record", "prototype draft was not found", {
          artifactId,
          revisionId,
        });
      }
      if (revision.status !== "draft") {
        throw new PrototypeArtifactStoreError("conflicting_record", "a kept revision cannot be discarded", {
          artifactId,
          revisionId,
        });
      }
      if (artifact.deletedAt !== undefined) {
        if (artifact.deletedAt === canonicalDeletedAt) return artifact;
        throw new PrototypeArtifactStoreError("conflicting_record", "prototype artifact was already discarded", {
          artifactId,
          revisionId,
        });
      }
      await tx.query("UPDATE prototype_artifact SET deleted_at = $2 WHERE artifact_id = $1", [
        artifactId,
        canonicalDeletedAt,
      ]);
      return { ...artifact, deletedAt: canonicalDeletedAt };
    });
  }

  async #artifactForUpdate(tx: SqlExecutor, artifactId: string): Promise<A | undefined> {
    const result = await tx.query(
      `SELECT ${ARTIFACT_COLUMNS} FROM prototype_artifact WHERE artifact_id = $1 FOR UPDATE`,
      [artifactId],
    );
    return result.rows[0] === undefined ? undefined : artifactFromRow(result.rows[0], this.codec);
  }

  async #revisionForUpdate(tx: SqlExecutor, revisionId: string): Promise<R | undefined> {
    const result = await tx.query(
      `SELECT ${REVISION_COLUMNS} FROM prototype_artifact_revision WHERE revision_id = $1 FOR UPDATE`,
      [revisionId],
    );
    return result.rows[0] === undefined ? undefined : revisionFromRow(result.rows[0], this.codec);
  }
}

/** Old handlers retain the strict four-kind codec even after native writes are enabled elsewhere. */
export class PostgresPrototypeArtifactStore extends PostgresArtifactStore<PrototypeArtifactRecord, PrototypeArtifactRevisionRecord> {
  constructor(client: SqlClient) {
    super(client, {
      artifact(value) { validatePrototypeArtifactRecord(value); return value; },
      revision(value) { validatePrototypeArtifactRevisionRecord(value); return value; },
    });
  }
}

/** Only native-aware transaction facades should consume the composed codec. */
export class PostgresEditableArtifactStore extends PostgresArtifactStore<EditableArtifactRecord, EditableArtifactRevisionRecord> {
  constructor(client: SqlClient) {
    super(client, {
      artifact(value) { validateEditableArtifactRecord(value); return value; },
      revision(value) { validateEditableArtifactRevisionRecord(value); return value; },
    });
  }
}
