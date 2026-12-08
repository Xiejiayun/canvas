import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type {
  BlobDescriptor,
  BlobGcRequest,
  BlobPutRequest,
  BlobReadRequest,
  BlobReadResult,
  BlobRetentionUpdateRequest,
  BlobStorePort,
} from "@societas/blob-store-contracts";
import {
  assertBlobReadResult,
  assertBlobRetentionTransition,
  isBlobGcEligible,
  validateBlobDescriptor,
  validateBlobGcRequest,
  validateBlobPutRequest,
  validateBlobReadRequest,
  validateBlobRetentionUpdateRequest,
} from "@societas/blob-store-contracts";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export type A26BlobStoreErrorCode = "capability_missing" | "blob_conflict" | "blob_corrupt";

export class A26BlobStoreError extends Error {
  constructor(
    readonly code: A26BlobStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "A26BlobStoreError";
  }
}

function requireCapability(
  request: BlobPutRequest | BlobReadRequest | BlobRetentionUpdateRequest | BlobGcRequest,
  capability: "read" | "write" | "retain" | "gc",
): void {
  if (!request.access.capabilities.includes(capability)) {
    throw new A26BlobStoreError("capability_missing", `blob access requires ${capability}`);
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function samePutDescriptor(left: BlobDescriptor, right: BlobDescriptor): boolean {
  return left.hash === right.hash
    && left.class === right.class
    && left.projectId === right.projectId
    && left.mediaType === right.mediaType
    && left.sizeBytes === right.sizeBytes
    && canonicalJson(left.scope) === canonicalJson(right.scope)
    && canonicalJson(left.retention) === canonicalJson(right.retention);
}

function scopeKey(scope: BlobDescriptor["scope"]): string {
  return createHash("sha256").update(canonicalJson(scope)).digest("hex");
}

function dateTime(value: unknown, field: string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  throw new A26BlobStoreError("blob_corrupt", `${field} is invalid`);
}

function rowDescriptor(row: SqlRow): BlobDescriptor {
  const descriptor: BlobDescriptor = {
    hash: String(row.content_hash),
    class: String(row.blob_class) as BlobDescriptor["class"],
    projectId: String(row.project_id),
    scope: row.scope as BlobDescriptor["scope"],
    mediaType: String(row.media_type),
    sizeBytes: Number(row.size_bytes),
    retention: row.retention as BlobDescriptor["retention"],
    createdAt: dateTime(row.created_at, "created_at"),
  };
  try {
    validateBlobDescriptor(descriptor);
  } catch (error) {
    throw new A26BlobStoreError("blob_corrupt", error instanceof Error ? error.message : String(error));
  }
  return descriptor;
}

async function loadDescriptorMetadata(
  tx: SqlExecutor,
  projectId: string,
  hash: string,
  blobClass: string,
  scope: BlobDescriptor["scope"],
  lock: boolean,
): Promise<BlobDescriptor | undefined> {
  const result = await tx.query(
    `SELECT b.project_id, b.content_hash, b.blob_class, b.media_type, b.size_bytes,
            b.created_at, d.scope, d.retention
     FROM content_blob b
     JOIN content_blob_descriptor d
       ON d.project_id = b.project_id
      AND d.content_hash = b.content_hash
      AND d.blob_class = b.blob_class
     WHERE b.project_id = $1 AND b.content_hash = $2 AND b.blob_class = $3
       AND d.scope_key = $4${lock ? " FOR UPDATE OF d" : ""}`,
    [projectId, hash, blobClass, scopeKey(scope)],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : rowDescriptor(row);
}

async function loadWithBytes(
  tx: SqlExecutor,
  projectId: string,
  hash: string,
  blobClass: string,
  scope: BlobDescriptor["scope"],
): Promise<{ descriptor: BlobDescriptor; bytes: Uint8Array } | undefined> {
  const result = await tx.query(
    `SELECT b.project_id, b.content_hash, b.blob_class, b.media_type, b.size_bytes,
            b.bytes, b.created_at, d.scope, d.retention
     FROM content_blob b
     JOIN content_blob_descriptor d
       ON d.project_id = b.project_id
      AND d.content_hash = b.content_hash
      AND d.blob_class = b.blob_class
     WHERE b.project_id = $1 AND b.content_hash = $2 AND b.blob_class = $3
       AND d.scope_key = $4`,
    [projectId, hash, blobClass, scopeKey(scope)],
  );
  const row = result.rows[0];
  if (row === undefined) return undefined;
  if (!(row.bytes instanceof Uint8Array)) throw new A26BlobStoreError("blob_corrupt", "stored bytes are invalid");
  const bytes = new Uint8Array(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength);
  return { descriptor: rowDescriptor(row), bytes };
}

export class PostgresA26BlobStore implements BlobStorePort {
  constructor(private readonly client: SqlClient) {}

  async put(request: BlobPutRequest, options?: { preverifiedHash?: string }): Promise<BlobDescriptor> {
    validateBlobPutRequest(request);
    requireCapability(request, "write");
    const verifiedHash = options?.preverifiedHash === request.expectedHash
      ? options.preverifiedHash
      : `sha256:${createHash("sha256").update(request.bytes).digest("hex")}`;
    if (verifiedHash !== request.expectedHash) {
      throw new A26BlobStoreError("blob_conflict", "bytes do not match expected hash");
    }
    const createdAt = new Date().toISOString();
    const descriptor: BlobDescriptor = {
      hash: verifiedHash,
      class: request.class,
      projectId: request.access.projectId,
      scope: request.scope,
      mediaType: request.mediaType,
      sizeBytes: request.bytes.byteLength,
      retention: request.retention,
      createdAt,
    };
    const payloadBuffer = Buffer.isBuffer(request.bytes)
      ? request.bytes
      : Buffer.from(request.bytes.buffer, request.bytes.byteOffset, request.bytes.byteLength);
    let durable = descriptor;
    await this.client.transaction(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO content_blob
         (project_id, content_hash, blob_class, media_type, size_bytes, bytes, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT DO NOTHING RETURNING content_hash`,
        [descriptor.projectId, descriptor.hash, descriptor.class, descriptor.mediaType, descriptor.sizeBytes, payloadBuffer, descriptor.createdAt],
      );
      if (inserted.rowCount === 0) {
        const existing = await tx.query(
          `SELECT media_type, size_bytes FROM content_blob
           WHERE project_id = $1 AND content_hash = $2 AND blob_class = $3`,
          [descriptor.projectId, descriptor.hash, descriptor.class],
        );
        const row = existing.rows[0];
        if (row === undefined || row.media_type !== descriptor.mediaType || Number(row.size_bytes) !== descriptor.sizeBytes) {
          throw new A26BlobStoreError("blob_conflict", "blob hash has conflicting metadata");
        }
      }
      const stored = await tx.query(
        `INSERT INTO content_blob_descriptor
         (project_id, content_hash, blob_class, scope_key, scope, retention, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT DO NOTHING RETURNING scope_key`,
        [descriptor.projectId, descriptor.hash, descriptor.class, scopeKey(descriptor.scope), descriptor.scope, descriptor.retention, descriptor.createdAt],
      );
      if (stored.rowCount === 0) {
        const existing = await loadDescriptorMetadata(tx, descriptor.projectId, descriptor.hash, descriptor.class, descriptor.scope, true);
        if (existing === undefined || !samePutDescriptor(existing, descriptor)) {
          throw new A26BlobStoreError("blob_conflict", "blob scope has conflicting descriptor metadata");
        }
        durable = existing;
      }
    });
    return durable;
  }

  async read(request: BlobReadRequest): Promise<BlobReadResult | undefined> {
    validateBlobReadRequest(request);
    requireCapability(request, "read");
    const stored = await loadWithBytes(this.client, request.access.projectId, request.hash, request.expectedClass, request.expectedScope);
    if (stored === undefined) return undefined;
    const result: BlobReadResult = { descriptor: stored.descriptor, bytes: stored.bytes, verifiedHash: `sha256:${createHash("sha256").update(stored.bytes).digest("hex")}` };
    assertBlobReadResult(request, result);
    return result;
  }

  async updateRetention(request: BlobRetentionUpdateRequest): Promise<BlobDescriptor> {
    validateBlobRetentionUpdateRequest(request);
    requireCapability(request, "retain");
    return this.client.transaction(async (tx) => {
      const descriptor = await loadDescriptorMetadata(tx, request.access.projectId, request.hash, request.expectedClass, request.expectedScope, true);
      if (descriptor === undefined) throw new A26BlobStoreError("blob_conflict", "blob descriptor does not exist");
      assertBlobRetentionTransition(descriptor, request.retention);
      await tx.query(
        `UPDATE content_blob_descriptor SET retention = $5
         WHERE project_id = $1 AND content_hash = $2 AND blob_class = $3 AND scope_key = $4`,
        [request.access.projectId, request.hash, request.expectedClass, scopeKey(request.expectedScope), request.retention],
      );
      return { ...descriptor, retention: request.retention };
    });
  }

  async deleteIfUnreferenced(request: BlobGcRequest): Promise<boolean> {
    validateBlobGcRequest(request);
    requireCapability(request, "gc");
    return this.client.transaction(async (tx) => {
      const descriptor = await loadDescriptorMetadata(tx, request.access.projectId, request.hash, request.expectedClass, request.expectedScope, true);
      if (descriptor === undefined) return false;
      if (!isBlobGcEligible(descriptor, descriptor.retention.kind === "referenced", request.observedAt)) return false;
      await tx.query(
        `DELETE FROM content_blob_descriptor
         WHERE project_id = $1 AND content_hash = $2 AND blob_class = $3 AND scope_key = $4`,
        [request.access.projectId, request.hash, request.expectedClass, scopeKey(request.expectedScope)],
      );
      await tx.query(
        `DELETE FROM content_blob b
         WHERE b.project_id = $1 AND b.content_hash = $2 AND b.blob_class = $3
           AND NOT EXISTS (
             SELECT 1 FROM content_blob_descriptor d
             WHERE d.project_id = b.project_id AND d.content_hash = b.content_hash AND d.blob_class = b.blob_class
           )`,
        [request.access.projectId, request.hash, request.expectedClass],
      );
      return true;
    });
  }
}
