import { createHash, randomUUID } from "node:crypto";
import type { DerivedBlobScope } from "@societas/blob-store-contracts";
import {
  canonicalNativeExportJson, collectArtifactResourceRefs, NATIVE_EXPORT_MAX_OUTPUT_BYTES, parseNativeExportRequest, parseNativeExportSelection, selectNativeExportDiagnostics, parseMeshExportReport,
  type NativeArtifactDocument, type NativeExportJob, type NativeExportResult, type NativeExportSelection,
} from "@societas/editable-artifact-contracts";
import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { PostgresArtifactResourceStore, type ArtifactResourceActorScope, type ArtifactResourceStoreOptions, type AuthorizedArtifactResource } from "./artifact-resource-store.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor, type SqlRow } from "./sql-client.js";

/** Durable authorization facts contain no token secret or browser credential. */
export interface NativeExportAuthorization {
  authMethod: "google" | "development" | "service" | "api_token";
  apiTokenId?: string; apiTokenProjectId?: string; apiTokenScope?: "read" | "write";
  /** Trusted run origin; a cancelled Workflow cannot leave an export publishing after process recovery. */
  workflowRunId?: string;
}
export interface NativeExportActor extends ArtifactResourceActorScope { authorization: NativeExportAuthorization }
export interface NativeExportClaim { job: NativeExportJob; actor: NativeExportActor; leaseToken: string }
export interface NativeExportSource { document: NativeArtifactDocument; resources: AuthorizedArtifactResource[] }
export interface NativeExportStoreOptions {
  authorize(tx: SqlExecutor, actor: NativeExportActor, mode: "read" | "write"): Promise<void>;
  admitDocument: ArtifactResourceStoreOptions["admitDocument"];
  leaseMs?: number;
}
export class NativeExportStoreError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); this.name = "NativeExportStoreError"; }
}
function missing(): never { throw new NativeExportStoreError(404, "artifact_export_not_found", "Artifact export was not found."); }
function conflict(code: string, message: string): never { throw new NativeExportStoreError(409, code, message); }
export const nativeExportHash = (value: unknown): string => `sha256:${createHash("sha256").update(canonicalNativeExportJson(value)).digest("hex")}`;
const hash = (value: unknown): string => {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value)) conflict("artifact_export_corrupt", "Export provenance cannot be read safely.");
  return value;
};
const text = (value: unknown): string => {
  if (typeof value !== "string" || !value || value.length > 1000) conflict("artifact_export_corrupt", "Export metadata cannot be read safely.");
  return value;
};
const iso = (value: unknown): string => {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) conflict("artifact_export_corrupt", "Export timestamp cannot be read safely.");
  return date.toISOString();
};
function resultFrom(value: unknown): NativeExportResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) conflict("artifact_export_corrupt", "Export output metadata is missing.");
  const input = value as Record<string, unknown>;
  const result: NativeExportResult = {
    filename: text(input["filename"]), mediaType: text(input["mediaType"]), contentHash: hash(input["contentHash"]),
    sizeBytes: Number(input["sizeBytes"]), rendererVersion: text(input["rendererVersion"]),
  };
  if (!/^[A-Za-z0-9._-]{1,160}$/.test(result.filename) || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(result.mediaType)
    || !Number.isSafeInteger(result.sizeBytes) || result.sizeBytes < 1 || result.sizeBytes > NATIVE_EXPORT_MAX_OUTPUT_BYTES
    || result.rendererVersion.length > 120 || [...result.rendererVersion].some(char => char.charCodeAt(0) < 32)) conflict("artifact_export_corrupt", "Export output metadata is invalid.");
  if (input["fontSetHash"] !== undefined) result.fontSetHash = hash(input["fontSetHash"]);
  if (input["report"] !== undefined) result.report = parseMeshExportReport(input["report"], result.mediaType === "model/stl" ? "stl" : result.mediaType === "model/gltf-binary" ? "glb" : "unsupported");
  for (const key of ["pageCount", "widthPx", "heightPx"] as const) {
    if (input[key] === undefined) continue;
    const number = Number(input[key]);
    if (!Number.isSafeInteger(number) || number < 1 || number > (key === "pageCount" ? 100 : 65535)) conflict("artifact_export_corrupt", "Export output dimensions are invalid.");
    result[key] = number;
  }
  return result;
}
function selectionFrom(row: SqlRow): NativeExportSelection {
  const request = row["request"] as Record<string, unknown>;
  return parseNativeExportSelection({ kind: row["kind"], format: request?.["format"], options: request?.["options"] });
}
/** Whitelist the public projection: SQL credentials, request keys and leases never leave the worker. */
function jobFrom(row: SqlRow): NativeExportJob {
  const selection = selectionFrom(row), status = row["status"];
  if (!["queued", "running", "succeeded", "failed", "cancelled"].includes(String(status))) conflict("artifact_export_corrupt", "Export status is invalid.");
  const job: NativeExportJob = { ...selection, schemaVersion: 1, exportId: text(row["export_id"]), projectId: text(row["project_id"]),
    artifactId: text(row["artifact_id"]), revisionId: text(row["revision_id"]), status: status as NativeExportJob["status"],
    sourceContentHash: hash(row["source_content_hash"]), resourceManifestHash: hash(row["resource_manifest_hash"]), optionsHash: hash(row["options_hash"]),
    createdAt: iso(row["created_at"]), updatedAt: iso(row["updated_at"]) };
  if (nativeExportHash(selection) !== job.optionsHash) conflict("artifact_export_corrupt", "Export options do not match their digest.");
  if (job.status === "succeeded") {
    job.result = resultFrom(row["result"]);
    job.downloadUrl = `/api/v1/projects/${encodeURIComponent(job.projectId)}/artifact-exports/${encodeURIComponent(job.exportId)}/download`;
  }
  if (job.status === "failed") {
    const failure = row["failure"] as Record<string, unknown> | null;
    const code = text(failure?.["code"]);
    const diagnostics = code === "native_render_failed" ? selectNativeExportDiagnostics(failure?.["diagnostics"], job) : undefined;
    job.failure = { code, message: text(failure?.["message"]), ...(diagnostics ? { diagnostics } : {}) };
  }
  return job;
}
function actorFrom(row: SqlRow): NativeExportActor {
  const authorization = row["auth_context"] as NativeExportAuthorization;
  if (!authorization || !["google", "development", "service", "api_token"].includes(authorization.authMethod)) conflict("artifact_export_corrupt", "Export authorization context is invalid.");
  return { tenantId: text(row["tenant_id"]), projectId: text(row["project_id"]), actorId: text(row["actor_id"]), authorization: structuredClone(authorization) };
}
const outputScope = (job: NativeExportJob): DerivedBlobScope => ({ class: "derived", revisionId: job.revisionId, attemptId: job.exportId, outputKind: "native_document" });
const values = (scope: Pick<NativeExportActor, "tenantId" | "projectId">, exportId: string) => [scope.tenantId, scope.projectId, exportId];
const where = "tenant_id=$1 AND project_id=$2 AND export_id=$3";

/** Jobs pin a complete immutable source. Only trusted, revision-owned bytes enter a render worker. */
export class PostgresNativeExportStore {
  readonly leaseMs: number;
  constructor(private readonly sql: SqlClient, private readonly options: NativeExportStoreOptions) { this.leaseMs = options.leaseMs ?? 45_000; }

  private async source(tx: SqlExecutor, artifactId: string, revisionId: string, actor: NativeExportActor) {
    const scoped = await tx.query(`SELECT r.revision_id FROM prototype_artifact_revision r JOIN prototype_artifact a ON a.artifact_id=r.artifact_id AND a.project_id=r.project_id
      WHERE r.project_id=$1 AND r.artifact_id=$2 AND r.revision_id=$3 AND a.deleted_at IS NULL`, [actor.projectId, artifactId, revisionId]);
    if (!scoped.rowCount) missing();
    const store = new PostgresEditableArtifactStore(bindSqlClientToTransaction(tx));
    const artifact = await store.getArtifact(artifactId), revision = await store.getRevision(revisionId);
    if (!artifact || artifact.deletedAt || artifact.projectId !== actor.projectId || !revision || revision.projectId !== actor.projectId || revision.artifactId !== artifactId) missing();
    if (revision.document.kind !== "poster" && revision.document.kind !== "scene") throw new NativeExportStoreError(422, "artifact_not_exportable", "Native exports require a Poster or Scene revision.");
    const document = revision.document, refs = collectArtifactResourceRefs(document).sort((a, b) => a.hash.localeCompare(b.hash));
    const sourceContentHash = `sha256:${revision.contentHash.replace(/^sha256:/, "")}`;
    if (nativeExportHash(document) !== sourceContentHash) conflict("artifact_export_source_corrupt", "The source revision does not match its saved digest.");
    const manifest = await tx.query("SELECT content_hash,media_type,size_bytes FROM artifact_revision_resource WHERE tenant_id=$1 AND project_id=$2 AND artifact_id=$3 AND revision_id=$4 ORDER BY content_hash", [actor.tenantId, actor.projectId, artifactId, revisionId]);
    const stored = manifest.rows.map(row => ({ kind: "canvas-resource", hash: row["content_hash"], mediaType: row["media_type"], sizeBytes: Number(row["size_bytes"]) }));
    if (nativeExportHash(stored) !== nativeExportHash(refs)) conflict("artifact_manifest_mismatch", "The revision manifest does not exactly cover this document.");
    return { document, refs, sourceContentHash, resourceManifestHash: nativeExportHash(refs) };
  }

  async create(artifactId: string, revisionId: string, raw: unknown, actor: NativeExportActor, guard?: (tx: SqlExecutor) => Promise<void>): Promise<{ job: NativeExportJob; replayed: boolean }> {
    return this.sql.transaction(async tx => {
      await guard?.(tx);
      await this.options.authorize(tx, actor, "write");
      const source = await this.source(tx, artifactId, revisionId, actor), parsed = parseNativeExportRequest(raw, source.document.kind);
      const selection = parseNativeExportSelection({ kind: parsed.kind, format: parsed.format, options: parsed.options });
      if (selection.kind === "poster" && source.document.kind === "poster") {
        const ids = selection.format === "pdf" ? selection.options.pageIds : "pageId" in selection.options ? [selection.options.pageId] : [];
        const pages = source.document.content.scene.pages;
        if (ids.some(id => !pages[id])) throw new NativeExportStoreError(400, "invalid_export_page", "An export page does not exist in this revision.");
      }
      if (selection.kind === "scene" && selection.format === "png" && source.document.kind === "scene" && !source.document.content.scene.views[selection.options.viewId]) throw new NativeExportStoreError(400, "invalid_export_view", "The saved Scene view does not exist in this revision.");
      const request = { schemaVersion: 1, idempotencyKey: parsed.idempotencyKey, format: parsed.format, options: parsed.options };
      const requestHash = nativeExportHash({ artifactId, revisionId, selection });
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`artifact-export:${JSON.stringify([actor.tenantId, actor.projectId, actor.actorId])}`]);
      const previous = await tx.query("SELECT * FROM artifact_export_job WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND idempotency_key=$4", [actor.tenantId, actor.projectId, actor.actorId, parsed.idempotencyKey]);
      if (previous.rows[0]) {
        if (previous.rows[0]["request_hash"] !== requestHash) conflict("idempotency_key_reused", "This export key already pins another source or export selection.");
        return { job: jobFrom(previous.rows[0]), replayed: true };
      }
      const pending = await tx.query("SELECT count(*)::int AS count FROM artifact_export_job WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND status IN ('queued','running')", [actor.tenantId, actor.projectId, actor.actorId]);
      if (Number(pending.rows[0]?.["count"]) >= 8) throw new NativeExportStoreError(429, "artifact_export_queue_full", "At most eight active exports are allowed per project member.");
      await guard?.(tx);
      const inserted = await tx.query(`INSERT INTO artifact_export_job
        (tenant_id,project_id,export_id,actor_id,auth_context,idempotency_key,artifact_id,revision_id,kind,request,request_hash,source_content_hash,resource_manifest_hash,options_hash,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'queued') RETURNING *`,
      [actor.tenantId, actor.projectId, randomUUID(), actor.actorId, actor.authorization, parsed.idempotencyKey, artifactId, revisionId, parsed.kind, request, requestHash, source.sourceContentHash, source.resourceManifestHash, nativeExportHash(selection)]);
      return { job: jobFrom(inserted.rows[0]!), replayed: false };
    });
  }

  async get(exportId: string, actor: NativeExportActor): Promise<NativeExportJob> {
    return this.sql.transaction(async tx => {
      await this.options.authorize(tx, actor, "read");
      const row = (await tx.query(`SELECT * FROM artifact_export_job WHERE ${where}`, values(actor, exportId))).rows[0];
      return row ? jobFrom(row) : missing();
    });
  }

  /** Structural review validates actual retained resources without making a visual-quality claim. */
  async review(artifactId: string, revisionId: string, actor: NativeExportActor): Promise<void> {
    await this.sql.transaction(async tx => {
      await this.options.authorize(tx, actor, "read");
      const source = await this.source(tx, artifactId, revisionId, actor);
      await new PostgresArtifactResourceStore(bindSqlClientToTransaction(tx), {
        authorize: (executor, _actor, mode) => this.options.authorize(executor, actor, mode), admitDocument: this.options.admitDocument,
      }).admit(tx, source.document, source.refs.map(ref => ({ hash: ref.hash, source: { kind: "revision", artifactId, revisionId } })), actor, new Date().toISOString());
    });
  }

  async control(exportId: string, action: "cancel" | "retry", actor: NativeExportActor): Promise<NativeExportJob> {
    return this.sql.transaction(async tx => {
      await this.options.authorize(tx, actor, "write");
      const row = (await tx.query(`SELECT * FROM artifact_export_job WHERE ${where} FOR UPDATE`, values(actor, exportId))).rows[0];
      if (!row) missing();
      if (row["actor_id"] !== actor.actorId) throw new NativeExportStoreError(403, "artifact_export_owner_required", "Only the export requester can cancel or retry it.");
      const job = jobFrom(row);
      if (action === "cancel" && (job.status === "queued" || job.status === "running")) {
        return jobFrom((await tx.query(`UPDATE artifact_export_job SET status='cancelled',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE ${where} RETURNING *`, values(actor, exportId))).rows[0]!);
      }
      if (action === "retry" && (job.status === "failed" || job.status === "cancelled")) {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`artifact-export:${JSON.stringify([actor.tenantId, actor.projectId, actor.actorId])}`]);
        const pending = await tx.query("SELECT count(*)::int AS count FROM artifact_export_job WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND status IN ('queued','running')", [actor.tenantId, actor.projectId, actor.actorId]);
        if (Number(pending.rows[0]?.["count"]) >= 8) throw new NativeExportStoreError(429, "artifact_export_queue_full", "At most eight active exports are allowed per project member.");
        return jobFrom((await tx.query(`UPDATE artifact_export_job SET status='queued',failure=NULL,auth_context=$4,attempt_count=0,updated_at=clock_timestamp() WHERE ${where} RETURNING *`, [...values(actor, exportId), actor.authorization])).rows[0]!);
      }
      return job;
    });
  }

  async claim(scope: Pick<NativeExportActor, "tenantId" | "projectId">): Promise<NativeExportClaim | undefined> {
    return this.sql.transaction(async tx => {
      const row = (await tx.query(`SELECT * FROM artifact_export_job WHERE tenant_id=$1 AND project_id=$2
        AND (status='queued' OR status='running' AND lease_expires_at<=clock_timestamp()) ORDER BY created_at,export_id FOR UPDATE SKIP LOCKED LIMIT 1`, [scope.tenantId, scope.projectId])).rows[0];
      if (!row) return undefined;
      const token = randomUUID();
      const updated = (await tx.query(`UPDATE artifact_export_job SET status='running',lease_token=$4,lease_expires_at=clock_timestamp()+($5::bigint*interval '1 millisecond'),attempt_count=attempt_count+1,updated_at=clock_timestamp() WHERE ${where} RETURNING *`, [...values(scope, String(row["export_id"])), token, this.leaseMs])).rows[0]!;
      return { job: jobFrom(updated), actor: actorFrom(updated), leaseToken: token };
    });
  }

  private async assertLease(tx: SqlExecutor, claim: NativeExportClaim): Promise<void> {
    const current = await tx.query(`SELECT export_id FROM artifact_export_job WHERE ${where} AND status='running' AND lease_token=$4 AND lease_expires_at>clock_timestamp() FOR UPDATE`, [...values(claim.actor, claim.job.exportId), claim.leaseToken]);
    if (!current.rowCount) conflict("artifact_export_lease_lost", "This export attempt no longer owns the job.");
  }
  async renew(claim: NativeExportClaim): Promise<void> {
    const updated = await this.sql.query(`UPDATE artifact_export_job SET lease_expires_at=clock_timestamp()+($5::bigint*interval '1 millisecond') WHERE ${where} AND status='running' AND lease_token=$4 AND lease_expires_at>clock_timestamp()`, [...values(claim.actor, claim.job.exportId), claim.leaseToken, this.leaseMs]);
    if (!updated.rowCount) conflict("artifact_export_lease_lost", "This export attempt no longer owns the job.");
  }
  async prepare(claim: NativeExportClaim): Promise<NativeExportSource> {
    return this.sql.transaction(async tx => {
      await this.options.authorize(tx, claim.actor, "write"); await this.assertLease(tx, claim);
      const source = await this.source(tx, claim.job.artifactId, claim.job.revisionId, claim.actor);
      if (source.sourceContentHash !== claim.job.sourceContentHash || source.resourceManifestHash !== claim.job.resourceManifestHash) conflict("artifact_export_source_changed", "The pinned export source or manifest has changed.");
      const resources = await new PostgresArtifactResourceStore(bindSqlClientToTransaction(tx), {
        authorize: (executor, _actor, mode) => this.options.authorize(executor, claim.actor, mode), admitDocument: this.options.admitDocument,
      }).admit(tx, source.document, source.refs.map(ref => ({ hash: ref.hash, source: { kind: "revision", artifactId: claim.job.artifactId, revisionId: claim.job.revisionId } })), claim.actor, new Date().toISOString());
      await this.assertLease(tx, claim);
      return { document: structuredClone(source.document), resources };
    });
  }
  async complete(claim: NativeExportClaim, rawResult: NativeExportResult, bytes: Uint8Array): Promise<void> {
    const result = resultFrom(rawResult);
    if (bytes.length !== result.sizeBytes || `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== result.contentHash) conflict("artifact_export_integrity", "Exported bytes do not match their provenance.");
    await this.sql.transaction(async tx => {
      await this.options.authorize(tx, claim.actor, "write"); await this.assertLease(tx, claim);
      const source = await this.source(tx, claim.job.artifactId, claim.job.revisionId, claim.actor);
      if (source.sourceContentHash !== claim.job.sourceContentHash || source.resourceManifestHash !== claim.job.resourceManifestHash) conflict("artifact_export_source_changed", "The pinned export source or manifest has changed.");
      await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).put({ access: { actorId: claim.actor.actorId, projectId: claim.actor.projectId, capabilities: ["write"] }, class: "derived", scope: outputScope(claim.job), expectedHash: result.contentHash, mediaType: result.mediaType, retention: { kind: "referenced" }, bytes });
      // Check wall time again after writing bytes: an expired worker cannot publish an output.
      await this.assertLease(tx, claim);
      await tx.query(`UPDATE artifact_export_job SET status='succeeded',result=$5,lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE ${where} AND lease_token=$4`, [...values(claim.actor, claim.job.exportId), claim.leaseToken, result]);
    });
  }
  async fail(claim: NativeExportClaim, failure: NonNullable<NativeExportJob["failure"]>): Promise<void> {
    const diagnostics = failure.code === "native_render_failed" ? selectNativeExportDiagnostics(failure.diagnostics, claim.job) : undefined;
    await this.sql.query(`UPDATE artifact_export_job SET status='failed',failure=$5,lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE ${where} AND status='running' AND lease_token=$4 AND lease_expires_at>clock_timestamp()`, [...values(claim.actor, claim.job.exportId), claim.leaseToken, { code: failure.code.slice(0, 120), message: failure.message.slice(0, 500), ...(diagnostics ? { diagnostics } : {}) }]);
  }
  async cancelClaim(claim: NativeExportClaim): Promise<void> {
    await this.sql.query(`UPDATE artifact_export_job SET status='cancelled',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE ${where} AND status='running' AND lease_token=$4 AND lease_expires_at>clock_timestamp()`, [...values(claim.actor, claim.job.exportId), claim.leaseToken]);
  }
  async release(claim: NativeExportClaim): Promise<void> {
    await this.sql.query(`UPDATE artifact_export_job SET status='queued',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE ${where} AND status='running' AND lease_token=$4`, [...values(claim.actor, claim.job.exportId), claim.leaseToken]);
  }
  async download(exportId: string, actor: NativeExportActor): Promise<{ job: NativeExportJob; bytes: Uint8Array }> {
    return this.sql.transaction(async tx => {
      await this.options.authorize(tx, actor, "read");
      const row = (await tx.query(`SELECT * FROM artifact_export_job WHERE ${where}`, values(actor, exportId))).rows[0]; if (!row) missing();
      const job = jobFrom(row); if (job.status !== "succeeded" || !job.result) conflict("artifact_export_not_ready", "This export does not have a completed output.");
      const blob = await new PostgresA26BlobStore(bindSqlClientToTransaction(tx)).read({ access: { actorId: actor.actorId, projectId: actor.projectId, capabilities: ["read"] }, hash: job.result.contentHash, expectedClass: "derived", expectedScope: outputScope(job), expectedMediaType: job.result.mediaType, maxSizeBytes: NATIVE_EXPORT_MAX_OUTPUT_BYTES, readAt: new Date().toISOString() });
      if (!blob || blob.bytes.length !== job.result.sizeBytes) conflict("artifact_export_output_missing", "The completed export bytes are unavailable.");
      return { job, bytes: blob.bytes };
    });
  }
}
