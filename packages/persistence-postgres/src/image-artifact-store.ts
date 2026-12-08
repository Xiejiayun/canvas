import { createHash } from "node:crypto";

import {
  validateArtifact,
  validateArtifactRevision,
  type Artifact,
  type ArtifactRevision,
} from "@societas/artifacts";

import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { bindSqlClientToTransaction, type SqlClient } from "./sql-client.js";

export interface StoredImageArtifactRevision {
  artifact: Artifact;
  revision: ArtifactRevision;
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  width: number;
  height: number;
  sizeBytes: number;
}

export interface WriteImageArtifactRevisionInput extends StoredImageArtifactRevision {
  actorId: string;
  idempotencyKey: string;
  bytes: Uint8Array;
  additionalBlobs?: Array<{
    hash: string;
    bytes: Uint8Array;
    mediaType: StoredImageArtifactRevision["mediaType"];
  }>;
}

export class ImageArtifactStoreError extends Error {
  constructor(
    readonly code: "conflicting_record" | "missing_record" | "invalid_record",
    message: string,
  ) {
    super(message);
    this.name = "ImageArtifactStoreError";
  }
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function requestHash(input: WriteImageArtifactRevisionInput, bytesHash: string): string {
  return `sha256:${createHash("sha256").update(canonical({
    artifact: input.artifact,
    revision: input.revision,
    mediaType: input.mediaType,
    width: input.width,
    height: input.height,
    bytesHash,
    additionalBlobs: (input.additionalBlobs ?? []).map((blob) => ({ hash: blob.hash, mediaType: blob.mediaType })),
  })).digest("hex")}`;
}

function integer(value: unknown, path: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new ImageArtifactStoreError("invalid_record", `${path} is invalid`);
  return parsed;
}

function timestamp(value: unknown, path: string): string {
  try {
    const parsed = value instanceof Date ? value.toISOString() : typeof value === "string" ? new Date(value).toISOString() : undefined;
    if (parsed !== undefined) return parsed;
  } catch {
    // Invalid Date values are reported with the same domain error as invalid strings.
  }
  throw new ImageArtifactStoreError("invalid_record", `${path} is invalid`);
}

function revisionFromRow(row: Record<string, unknown>): StoredImageArtifactRevision {
  const revision = structuredClone(row["document"]);
  validateArtifactRevision(revision);
  const artifact: Artifact = {
    id: String(row["artifact_id"]),
    projectId: String(row["project_id"]),
    kind: "image",
    currentRevisionId: String(row["current_revision_id"]),
    createdBy: String(row["artifact_created_by"]),
    createdAt: timestamp(row["artifact_created_at"], "artifact.createdAt"),
    ...(row["deleted_at"] === null || row["deleted_at"] === undefined
      ? {}
      : { deletedAt: timestamp(row["deleted_at"], "artifact.deletedAt") }),
  };
  validateArtifact(artifact);
  const mediaType = row["media_type"];
  if (mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "image/webp" && mediaType !== "image/svg+xml") {
    throw new ImageArtifactStoreError("invalid_record", "image revision media type is invalid");
  }
  return {
    artifact,
    revision,
    mediaType,
    width: integer(row["width"], "revision.width"),
    height: integer(row["height"], "revision.height"),
    sizeBytes: integer(row["size_bytes"], "revision.sizeBytes"),
  };
}

const REVISION_SELECT = `SELECT r.document, r.media_type, r.width, r.height, r.size_bytes,
                                a.project_id, a.artifact_id, a.current_revision_id,
                                a.created_by AS artifact_created_by, a.created_at AS artifact_created_at, a.deleted_at
                           FROM image_artifact_revision r
                           JOIN image_artifact a ON a.project_id = r.project_id AND a.artifact_id = r.artifact_id`;

export class PostgresImageArtifactStore {
  constructor(private readonly sql: SqlClient) {}

  async getRevision(projectId: string, revisionId: string): Promise<StoredImageArtifactRevision | undefined> {
    const result = await this.sql.query(
      `${REVISION_SELECT} WHERE r.project_id = $1 AND r.revision_id = $2`,
      [projectId, revisionId],
    );
    return result.rows[0] === undefined ? undefined : revisionFromRow(result.rows[0]);
  }

  async readContent(projectId: string, revisionId: string, actorId: string): Promise<{
    record: StoredImageArtifactRevision;
    bytes: Uint8Array;
  } | undefined> {
    const record = await this.getRevision(projectId, revisionId);
    if (record === undefined) return undefined;
    const hash = record.revision.outputBlobIds[0];
    if (hash === undefined || record.revision.outputBlobIds.length !== 1) {
      throw new ImageArtifactStoreError("invalid_record", "image revision must contain one output blob");
    }
    const blob = await new PostgresA26BlobStore(this.sql).read({
      access: { actorId, projectId, capabilities: ["read"] },
      hash,
      expectedClass: "source",
      expectedScope: { class: "source", ownerKind: "image_revision", ownerRevisionId: revisionId },
      expectedMediaType: record.mediaType,
      maxSizeBytes: 30_000_000,
      readAt: new Date().toISOString(),
    });
    if (blob === undefined) throw new ImageArtifactStoreError("missing_record", "image revision content is missing");
    return { record, bytes: blob.bytes };
  }

  async writeRevision(input: WriteImageArtifactRevisionInput): Promise<StoredImageArtifactRevision> {
    validateArtifact(input.artifact);
    validateArtifactRevision(input.revision);
    if (
      input.artifact.kind !== "image"
      || input.revision.artifactId !== input.artifact.id
      || input.revision.outputBlobIds.length !== 1
      || input.revision.outputBlobIds[0] !== input.revision.contentHash
      || input.revision.previewBlobIds.length !== 1
      || input.revision.previewBlobIds[0] !== input.revision.contentHash
      || new Set(input.revision.sourceBlobIds).size !== input.revision.sourceBlobIds.length
      || input.revision.createdBy !== input.actorId
      || input.artifact.deletedAt !== undefined
      || Date.parse(input.revision.createdAt) < Date.parse(input.artifact.createdAt)
      || input.bytes.byteLength !== input.sizeBytes
      || input.sizeBytes < 1
      || input.sizeBytes > 30_000_000
      || !Number.isSafeInteger(input.width)
      || !Number.isSafeInteger(input.height)
      || input.width < 1
      || input.height < 1
      || input.width > 6_144
      || input.height > 6_144
      || input.idempotencyKey.length < 1
      || input.idempotencyKey.length > 512
    ) throw new ImageArtifactStoreError("invalid_record", "image artifact write is invalid");
    const actualHash = `sha256:${createHash("sha256").update(input.bytes).digest("hex")}`;
    if (actualHash !== input.revision.contentHash) {
      throw new ImageArtifactStoreError("invalid_record", "image bytes do not match revision content hash");
    }
    const additionalBlobs = input.additionalBlobs ?? [];
    const additionalHashes = new Set<string>();
    for (const blob of additionalBlobs) {
      const hash = `sha256:${createHash("sha256").update(blob.bytes).digest("hex")}`;
      if (
        hash !== blob.hash
        || blob.bytes.length < 1
        || blob.bytes.length > 30_000_000
        || additionalHashes.has(hash)
        || !input.revision.sourceBlobIds.includes(hash)
      ) throw new ImageArtifactStoreError("invalid_record", "additional image source blob is invalid");
      additionalHashes.add(hash);
    }
    const hash = requestHash(input, actualHash);
    return this.sql.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonical([input.artifact.projectId, input.actorId, input.idempotencyKey])],
      );
      const prior = await tx.query(
        `SELECT request_hash, revision_id FROM image_artifact_write_idempotency
          WHERE project_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
        [input.artifact.projectId, input.actorId, input.idempotencyKey],
      );
      if (prior.rows[0] !== undefined) {
        if (String(prior.rows[0]["request_hash"]) !== hash) {
          throw new ImageArtifactStoreError("conflicting_record", "image idempotency key was reused with different content");
        }
        const existing = await tx.query(
          `${REVISION_SELECT} WHERE r.project_id = $1 AND r.revision_id = $2`,
          [input.artifact.projectId, String(prior.rows[0]["revision_id"])],
        );
        if (existing.rows[0] === undefined) throw new ImageArtifactStoreError("missing_record", "idempotent image revision is missing");
        return revisionFromRow(existing.rows[0]);
      }

      const current = await tx.query(
        `SELECT a.current_revision_id, a.created_by, a.created_at, a.deleted_at, r.revision_number
           FROM image_artifact a
           JOIN image_artifact_revision r
             ON r.project_id = a.project_id
            AND r.artifact_id = a.artifact_id
            AND r.revision_id = a.current_revision_id
          WHERE a.project_id = $1 AND a.artifact_id = $2
          FOR UPDATE OF a`,
        [input.artifact.projectId, input.artifact.id],
      );
      if (current.rows[0] === undefined) {
        if (
          input.revision.revisionNumber !== 1
          || input.revision.parentRevisionId !== undefined
          || input.artifact.currentRevisionId !== input.revision.id
          || input.artifact.createdBy !== input.actorId
        ) throw new ImageArtifactStoreError("conflicting_record", "initial image revision lineage is invalid");
        await tx.query(
          `INSERT INTO image_artifact
             (project_id, artifact_id, current_revision_id, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [input.artifact.projectId, input.artifact.id, input.revision.id, input.artifact.createdBy, input.artifact.createdAt],
        );
      } else if (
        input.revision.revisionNumber !== integer(current.rows[0]["revision_number"], "current.revisionNumber") + 1
        || input.revision.parentRevisionId !== String(current.rows[0]["current_revision_id"])
        || input.artifact.currentRevisionId !== input.revision.id
        || input.artifact.createdBy !== String(current.rows[0]["created_by"])
        || Date.parse(input.artifact.createdAt) !== Date.parse(timestamp(current.rows[0]["created_at"], "artifact.createdAt"))
        || current.rows[0]["deleted_at"] !== null
      ) {
        throw new ImageArtifactStoreError("conflicting_record", "image revision does not extend the current head");
      }

      const blobStore = new PostgresA26BlobStore(bindSqlClientToTransaction(tx));
      await blobStore.put({
        access: { actorId: input.actorId, projectId: input.artifact.projectId, capabilities: ["write"] },
        expectedHash: actualHash,
        class: "source",
        scope: { class: "source", ownerKind: "image_revision", ownerRevisionId: input.revision.id },
        mediaType: input.mediaType,
        retention: { kind: "referenced" },
        bytes: input.bytes,
      }, { preverifiedHash: actualHash });
      for (const blob of additionalBlobs) {
        if (blob.hash === actualHash) continue;
        await blobStore.put({
          access: { actorId: input.actorId, projectId: input.artifact.projectId, capabilities: ["write"] },
          expectedHash: blob.hash,
          class: "source",
          scope: { class: "source", ownerKind: "image_revision", ownerRevisionId: input.revision.id },
          mediaType: blob.mediaType,
          retention: { kind: "referenced" },
          bytes: blob.bytes,
        }, { preverifiedHash: blob.hash });
      }
      for (const sourceHash of input.revision.sourceBlobIds) {
        const source = await tx.query(
          `SELECT 1 FROM content_blob
            WHERE project_id = $1 AND content_hash = $2 AND blob_class = 'source'`,
          [input.artifact.projectId, sourceHash],
        );
        if (source.rows[0] === undefined) {
          throw new ImageArtifactStoreError("invalid_record", "image revision references a missing source blob");
        }
      }
      await tx.query(
        `INSERT INTO image_artifact_revision
           (project_id, artifact_id, revision_id, revision_number, parent_revision_id, document,
            output_blob_hash, media_type, width, height, size_bytes, content_hash, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          input.artifact.projectId,
          input.artifact.id,
          input.revision.id,
          input.revision.revisionNumber,
          input.revision.parentRevisionId ?? null,
          JSON.stringify(input.revision),
          actualHash,
          input.mediaType,
          input.width,
          input.height,
          input.sizeBytes,
          input.revision.contentHash,
          input.revision.createdBy,
          input.revision.createdAt,
        ],
      );
      if (current.rows[0] !== undefined) {
        await tx.query(
          `UPDATE image_artifact SET current_revision_id = $3, updated_at = $4
            WHERE project_id = $1 AND artifact_id = $2`,
          [input.artifact.projectId, input.artifact.id, input.revision.id, input.revision.createdAt],
        );
      }
      await tx.query(
        `INSERT INTO image_artifact_write_idempotency
           (project_id, actor_id, idempotency_key, request_hash, artifact_id, revision_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [input.artifact.projectId, input.actorId, input.idempotencyKey, hash, input.artifact.id, input.revision.id, input.revision.createdAt],
      );
      const saved = await tx.query(
        `${REVISION_SELECT} WHERE r.project_id = $1 AND r.revision_id = $2`,
        [input.artifact.projectId, input.revision.id],
      );
      if (saved.rows[0] === undefined) throw new ImageArtifactStoreError("missing_record", "saved image revision is missing");
      return revisionFromRow(saved.rows[0]);
    });
  }
}
