import { createHash, randomUUID } from "node:crypto";
import type { ArtifactResourceRef, SourceBlobScope } from "@societas/blob-store-contracts";
import {
  ARTIFACT_RESOURCE_MAX_BYTES, collectArtifactResourceRefs, parseArtifactResourceBindings,
  parseArtifactResourceContext, parseArtifactResourceUpload, validateEditableArtifactDocument,
  validatePosterResourceOriginSources,
  type ArtifactResourceBinding, type ArtifactResourceContext, type ArtifactResourceUploadResult,
  type NativeArtifactDocument,
} from "@societas/editable-artifact-contracts";
import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { placementContentHash } from "./placement-mutation-facade.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor, type SqlRow } from "./sql-client.js";

export class ArtifactResourceStoreError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); this.name = "ArtifactResourceStoreError"; }
}
export interface ArtifactResourceActorScope { tenantId: string; projectId: string; actorId: string }
export interface ArtifactResourceStoreOptions {
  /** Required trusted project authorization, rechecked inside each operation transaction. */
  authorize(tx: SqlExecutor, scope: ArtifactResourceActorScope, mode: "read" | "write"): Promise<void>;
  /** Required for adopting a native document. It must parse actual authorized bytes, including fonts/GLBs. */
  admitDocument(document: NativeArtifactDocument, read: (resource: ArtifactResourceRef) => Promise<Uint8Array>): Promise<void>;
  now?(): string;
  newId?(): string;
}
export interface AuthorizedArtifactResource { resource: ArtifactResourceRef; bytes: Uint8Array }
export const ARTIFACT_UPLOAD_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const ARTIFACT_DRAFT_LIFETIME_MS = 7 * ARTIFACT_UPLOAD_LIFETIME_MS;
export const ARTIFACT_UPLOAD_STAGING_MAX_COUNT = 512;
export const ARTIFACT_UPLOAD_STAGING_MAX_BYTES = 256 * 1024 * 1024;
function missing(): never { throw new ArtifactResourceStoreError(404, "resource_not_found", "Resource not found."); }
export function artifactResourceConflict(code: string, message: string): never { throw new ArtifactResourceStoreError(409, code, message); }
export function artifactResourceTimestamp(value: unknown): string {
  if (!(value instanceof Date) && typeof value !== "string") throw new ArtifactResourceStoreError(409, "artifact_resource_corrupt", "Resource metadata cannot be read.");
  const date = new Date(value); if (!Number.isFinite(date.getTime())) throw new ArtifactResourceStoreError(409, "artifact_resource_corrupt", "Resource timestamp cannot be read.");
  return date.toISOString();
}
export function artifactResourceFromRow(row: SqlRow): ArtifactResourceRef {
  return { kind: "canvas-resource", hash: String(row["content_hash"]), mediaType: String(row["media_type"]), sizeBytes: Number(row["size_bytes"]) };
}
function sameResource(left: ArtifactResourceRef, right: ArtifactResourceRef): boolean { return left.hash === right.hash && left.mediaType === right.mediaType && left.sizeBytes === right.sizeBytes; }
function scope(ownerKind: SourceBlobScope["ownerKind"], ownerRevisionId: string): SourceBlobScope { return { class: "source", ownerKind, ownerRevisionId }; }

export class PostgresArtifactResourceStore {
  constructor(private readonly client: SqlClient, private readonly options: ArtifactResourceStoreOptions) {}
  private now(): string { return this.options.now?.() ?? new Date().toISOString(); }
  private newId(): string { return this.options.newId?.() ?? randomUUID(); }

  async upload(raw: unknown, actor: ArtifactResourceActorScope): Promise<ArtifactResourceUploadResult> {
    const input = parseArtifactResourceUpload(raw);
    const bytes = Buffer.from(input.dataBase64, "base64");
    if (bytes.length !== input.resource.sizeBytes || bytes.toString("base64") !== input.dataBase64
      || `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== input.resource.hash) {
      throw new ArtifactResourceStoreError(400, "artifact_resource_integrity", "Uploaded bytes must match the declared hash, length and canonical base64.");
    }
    return this.client.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`artifact-upload:${JSON.stringify([actor.tenantId, actor.projectId, actor.actorId])}`]);
      await this.options.authorize(tx, actor, "write");
      const currentTime = this.now();
      const previous = await tx.query("SELECT * FROM artifact_resource_upload WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND upload_id=$4", [actor.tenantId, actor.projectId, actor.actorId, input.uploadId]);
      const row = previous.rows[0];
      if (row !== undefined) {
        if (!sameResource(artifactResourceFromRow(row), input.resource)) artifactResourceConflict("idempotency_key_reused", "Upload id was already used for different resource bytes.");
        const expiresAt = artifactResourceTimestamp(row["expires_at"]);
        if (expiresAt <= currentTime) artifactResourceConflict("artifact_upload_expired", "This upload expired; upload again with a new upload id.");
        return { schemaVersion: 1, uploadId: input.uploadId, resource: input.resource, expiresAt, replayed: true };
      }
      await tx.query("DELETE FROM artifact_resource_upload WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND expires_at<=$4", [actor.tenantId, actor.projectId, actor.actorId, currentTime]);
      const existingByHash = await tx.query("SELECT * FROM artifact_resource_upload WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND content_hash=$4 AND expires_at>$5 ORDER BY expires_at DESC LIMIT 1", [actor.tenantId, actor.projectId, actor.actorId, input.resource.hash, currentTime]);
      const existingRow = existingByHash.rows[0];
      if (existingRow !== undefined && sameResource(artifactResourceFromRow(existingRow), input.resource)) {
        const expiresAt = new Date(Math.max(Date.parse(artifactResourceTimestamp(existingRow["expires_at"])), Date.parse(currentTime) + ARTIFACT_UPLOAD_LIFETIME_MS)).toISOString();
        const existingScopeId = String(existingRow["scope_id"]), existingUploadId = String(existingRow["upload_id"]);
        await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).updateRetention({
          access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["retain"] },
          hash: input.resource.hash, expectedClass: "source", expectedScope: scope("artifact_upload", existingScopeId),
          retention: { kind: "staged", gcEligibleAfter: expiresAt },
        });
        await tx.query("UPDATE artifact_resource_upload SET expires_at=$5 WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND upload_id=$4", [actor.tenantId, actor.projectId, actor.actorId, existingUploadId, expiresAt]);
        if (existingUploadId !== input.uploadId) {
          const scopeId = this.newId();
          await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({ access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["write"] },
            expectedHash: input.resource.hash, class: "source", scope: scope("artifact_upload", scopeId), mediaType: input.resource.mediaType,
            retention: { kind: "staged", gcEligibleAfter: expiresAt }, bytes });
          await tx.query(`INSERT INTO artifact_resource_upload (tenant_id,project_id,actor_id,upload_id,scope_id,content_hash,media_type,size_bytes,created_at,expires_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [actor.tenantId, actor.projectId, actor.actorId, input.uploadId, scopeId, input.resource.hash, input.resource.mediaType, input.resource.sizeBytes, currentTime, expiresAt]);
          await tx.query(`DELETE FROM artifact_resource_upload
            WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND content_hash=$4
              AND upload_id NOT IN (
                SELECT upload_id FROM artifact_resource_upload
                WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND content_hash=$4
                ORDER BY created_at DESC, upload_id DESC LIMIT 4
              )`, [actor.tenantId, actor.projectId, actor.actorId, input.resource.hash]);
        }
        return { schemaVersion: 1, uploadId: input.uploadId, resource: input.resource, expiresAt, replayed: false };
      }
      const alreadyAdopted = (await tx.query("SELECT 1 FROM artifact_revision_resource WHERE tenant_id=$1 AND project_id=$2 AND content_hash=$3 LIMIT 1", [actor.tenantId, actor.projectId, input.resource.hash])).rowCount! > 0;
      const quota = await tx.query(`SELECT count(*)::int AS count, coalesce(sum(size_bytes),0)::bigint AS bytes
        FROM (
          SELECT DISTINCT ON (u.content_hash) u.content_hash, u.size_bytes
          FROM artifact_resource_upload u
          WHERE u.tenant_id=$1 AND u.project_id=$2 AND u.actor_id=$3 AND u.expires_at>$4
            AND NOT EXISTS (
              SELECT 1 FROM artifact_revision_resource r
              WHERE r.tenant_id=u.tenant_id AND r.project_id=u.project_id AND r.content_hash=u.content_hash
            )
        ) un_adopted`, [actor.tenantId, actor.projectId, actor.actorId, currentTime]);
      if (!alreadyAdopted && (Number(quota.rows[0]?.["count"]) >= ARTIFACT_UPLOAD_STAGING_MAX_COUNT || Number(quota.rows[0]?.["bytes"]) + bytes.length > ARTIFACT_UPLOAD_STAGING_MAX_BYTES)) {
        throw new ArtifactResourceStoreError(413, "artifact_upload_quota", `Active private uploads exceed the ${ARTIFACT_UPLOAD_STAGING_MAX_COUNT}-resource or ${ARTIFACT_UPLOAD_STAGING_MAX_BYTES / (1024 * 1024)} MiB staging budget.`);
      }
      const scopeId = this.newId(), expiresAt = new Date(Date.parse(currentTime) + ARTIFACT_UPLOAD_LIFETIME_MS).toISOString();
      await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({ access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["write"] },
        expectedHash: input.resource.hash, class: "source", scope: scope("artifact_upload", scopeId), mediaType: input.resource.mediaType,
        retention: { kind: "staged", gcEligibleAfter: expiresAt }, bytes });
      await tx.query(`INSERT INTO artifact_resource_upload (tenant_id,project_id,actor_id,upload_id,scope_id,content_hash,media_type,size_bytes,created_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [actor.tenantId, actor.projectId, actor.actorId, input.uploadId, scopeId, input.resource.hash, input.resource.mediaType, input.resource.sizeBytes, currentTime, expiresAt]);
      return { schemaVersion: 1, uploadId: input.uploadId, resource: input.resource, expiresAt, replayed: false };
    });
  }

  async read(hash: string, rawContext: unknown, actor: ArtifactResourceActorScope): Promise<AuthorizedArtifactResource> {
    const context = parseArtifactResourceContext(rawContext);
    return this.client.transaction(async tx => {
      await this.options.authorize(tx, actor, "read");
      return this.readAuthorized(tx, hash, context, actor, this.now());
    });
  }

  /** Caller may bind the store to an existing transaction; all adoption writes then roll back with that transaction. */
  async attachRevisionManifest(input: { artifactId: string; revisionId: string; document: NativeArtifactDocument; resources: ArtifactResourceBinding[] }, actor: ArtifactResourceActorScope): Promise<void> {
    await this.client.transaction(async tx => {
      await this.options.authorize(tx, actor, "write");
      const stored = await tx.query(`SELECT r.document,a.kind FROM prototype_artifact_revision r JOIN prototype_artifact a ON a.artifact_id=r.artifact_id AND a.project_id=r.project_id
        WHERE a.project_id=$1 AND a.artifact_id=$2 AND r.revision_id=$3 AND a.deleted_at IS NULL`, [actor.projectId, input.artifactId, input.revisionId]);
      if (stored.rows[0] === undefined) missing();
      if (input.document.prototypeId !== input.artifactId || stored.rows[0]["kind"] !== input.document.kind || placementContentHash(stored.rows[0]["document"]) !== placementContentHash(input.document)) artifactResourceConflict("artifact_manifest_mismatch", "The manifest must cover the exact committed document.");
      const resources = await this.admit(tx, input.document, input.resources, actor, this.now());
      for (const resource of resources) {
        await this.putAdopted(tx, resource, actor, scope("artifact_revision", input.revisionId), { kind: "referenced" });
        await tx.query(`INSERT INTO artifact_revision_resource (tenant_id,project_id,artifact_id,revision_id,content_hash,media_type,size_bytes)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [actor.tenantId, actor.projectId, input.artifactId, input.revisionId, resource.resource.hash, resource.resource.mediaType, resource.resource.sizeBytes]);
      }
      const manifest = await tx.query("SELECT content_hash,media_type,size_bytes FROM artifact_revision_resource WHERE tenant_id=$1 AND project_id=$2 AND revision_id=$3 ORDER BY content_hash", [actor.tenantId, actor.projectId, input.revisionId]);
      if (placementContentHash(manifest.rows.map(artifactResourceFromRow)) !== placementContentHash(resources.map(item => item.resource))) artifactResourceConflict("artifact_manifest_mismatch", "A revision resource manifest is immutable.");
    });
  }

  /** Domain admission runs against only resources proven by explicit contexts, never arbitrary project hashes. */
  async admit(tx: SqlExecutor, document: NativeArtifactDocument, rawBindings: unknown, actor: ArtifactResourceActorScope, currentTime: string): Promise<AuthorizedArtifactResource[]> {
    validateEditableArtifactDocument(document);
    if (document.kind !== "poster" && document.kind !== "scene") artifactResourceConflict("native_document_required", "Resource manifests require a native document.");
    const refs = collectArtifactResourceRefs(document), bindings = parseArtifactResourceBindings(rawBindings);
    if (refs.length !== bindings.length || refs.some(ref => !bindings.some(binding => binding.hash === ref.hash))) artifactResourceConflict("artifact_manifest_mismatch", "Resource bindings must exactly cover the document's unique resource hashes.");
    const resources: AuthorizedArtifactResource[] = [];
    for (const ref of refs) {
      const proof = bindings.find(binding => binding.hash === ref.hash)!;
      const resolved = await this.readAuthorized(tx, ref.hash, proof.source, actor, currentTime);
      if (!sameResource(ref, resolved.resource)) artifactResourceConflict("artifact_resource_integrity", "Document resource metadata does not match the authorized bytes.");
      resources.push(resolved);
    }
    try {
      if (document.kind === "poster") {
        const revisions = new PostgresEditableArtifactStore(bindSqlClientToTransaction(tx));
        await validatePosterResourceOriginSources(document, async source => {
          const revision = await revisions.getRevision(source.revisionId);
          if (revision === undefined || revision.projectId !== actor.projectId || revision.artifactId !== source.artifactId) {
            throw new Error("Scene render source is outside the authorized project revision.");
          }
          // A pinned origin survives a source head change or removal of its placements.
          // Its PNG remains independently owned by this Poster revision manifest.
          return revision;
        });
      }
      await this.options.admitDocument(structuredClone(document), async reference => {
        const resolved = resources.find(item => sameResource(item.resource, reference));
        if (resolved === undefined) missing();
        return resolved.bytes.slice();
      });
    } catch (error) {
      if (error instanceof ArtifactResourceStoreError) throw error;
      throw new ArtifactResourceStoreError(422, "artifact_resource_admission_failed", "Native resource validation failed or a required media admission service is unavailable.");
    }
    return resources;
  }

  async putAdopted(tx: SqlExecutor, resource: AuthorizedArtifactResource, actor: ArtifactResourceActorScope, owner: SourceBlobScope, retention: { kind: "referenced" } | { kind: "staged"; gcEligibleAfter: string }): Promise<void> {
    await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({ access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["write"] }, expectedHash: resource.resource.hash,
      class: "source", scope: owner, mediaType: resource.resource.mediaType, retention, bytes: resource.bytes });
  }

  private async readAuthorized(tx: SqlExecutor, hash: string, context: ArtifactResourceContext, actor: ArtifactResourceActorScope, currentTime: string): Promise<AuthorizedArtifactResource> {
    if (!/^sha256:[0-9a-f]{64}$/.test(hash)) throw new ArtifactResourceStoreError(400, "invalid_artifact_resource", "Resource hash is invalid.");
    let rows: SqlRow[], owner: SourceBlobScope;
    if (context.kind === "upload") {
      rows = (await tx.query(`SELECT * FROM artifact_resource_upload WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND upload_id=$4 AND content_hash=$5 AND expires_at>$6`, [actor.tenantId, actor.projectId, actor.actorId, context.uploadId, hash, currentTime])).rows;
      owner = scope("artifact_upload", String(rows[0]?.["scope_id"]));
    } else if (context.kind === "draft") {
      rows = (await tx.query(`SELECT resource.* FROM artifact_draft_resource resource JOIN artifact_edit_draft draft USING (tenant_id,project_id,actor_id,draft_id)
        WHERE resource.tenant_id=$1 AND resource.project_id=$2 AND resource.actor_id=$3 AND resource.draft_id=$4 AND resource.content_hash=$5 AND draft.expires_at>$6 AND draft.discarded_at IS NULL`, [actor.tenantId, actor.projectId, actor.actorId, context.draftId, hash, currentTime])).rows;
      owner = scope("artifact_draft", String(rows[0]?.["scope_id"]));
    } else {
      rows = (await tx.query(`SELECT resource.* FROM artifact_revision_resource resource JOIN prototype_artifact artifact ON artifact.project_id=resource.project_id AND artifact.artifact_id=resource.artifact_id
        WHERE resource.tenant_id=$1 AND resource.project_id=$2 AND resource.artifact_id=$3 AND resource.revision_id=$4 AND resource.content_hash=$5 AND artifact.deleted_at IS NULL`, [actor.tenantId, actor.projectId, context.artifactId, context.revisionId, hash])).rows;
      owner = scope("artifact_revision", context.revisionId);
    }
    const row = rows[0]; if (row === undefined) missing();
    const resource = artifactResourceFromRow(row);
    const blob = await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).read({ access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["read"] },
      hash, expectedClass: "source", expectedScope: owner, expectedMediaType: resource.mediaType, maxSizeBytes: ARTIFACT_RESOURCE_MAX_BYTES, readAt: currentTime });
    if (blob === undefined) artifactResourceConflict("artifact_resource_missing", "The authorized resource bytes are unavailable.");
    if (blob.bytes.length !== resource.sizeBytes) artifactResourceConflict("artifact_resource_integrity", "The stored resource length does not match its manifest.");
    return { resource, bytes: blob.bytes };
  }
}
