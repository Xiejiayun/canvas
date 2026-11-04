import { randomUUID } from "node:crypto";
import {
  assertArtifactClientCanWrite, collectArtifactResourceRefs, parseArtifactDraftCheckpoint, validateEditableArtifactDocument,
  type ArtifactDraftCheckpointResult, type ArtifactDraftRead, type NativeArtifactDocument,
} from "@societas/editable-artifact-contracts";
import {
  ARTIFACT_DRAFT_LIFETIME_MS, ArtifactResourceStoreError, PostgresArtifactResourceStore,
  artifactResourceConflict, artifactResourceFromRow, artifactResourceTimestamp,
  type ArtifactResourceActorScope, type ArtifactResourceStoreOptions,
} from "./artifact-resource-store.js";
import { placementContentHash } from "./placement-mutation-facade.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor } from "./sql-client.js";

// Drafts predate capability headers. Preserve their legacy v1 native behavior;
// advanced Scene content always requires an explicit version declaration.
const LEGACY_DRAFT_CAPABILITIES = { protocolVersion: 1, documentVersions: { poster: [1], scene: [1] } } as const;

/** Private recovery checkpoints never change resource heads, Board pins or undo history. */
export class PostgresArtifactDraftStore {
  constructor(private readonly client: SqlClient, private readonly options: ArtifactResourceStoreOptions) {}
  private now(): string { return this.options.now?.() ?? new Date().toISOString(); }
  private async lock(tx: SqlExecutor, actor: ArtifactResourceActorScope, draftId: string): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`artifact-draft:${JSON.stringify([actor.tenantId, actor.projectId, actor.actorId, draftId])}`]);
  }

  async checkpoint(raw: unknown, actor: ArtifactResourceActorScope, capabilities?: unknown): Promise<ArtifactDraftCheckpointResult> {
    const input = parseArtifactDraftCheckpoint(raw);
    const clientCapabilities = capabilities === undefined ? LEGACY_DRAFT_CAPABILITIES : capabilities;
    const { mutationId, ...semantic } = input;
    semantic.resources.sort((left, right) => left.hash.localeCompare(right.hash));
    const requestHash = placementContentHash(semantic);
    return this.client.transaction(async tx => {
      await this.lock(tx, actor, input.draftId);
      await this.options.authorize(tx, actor, "write");
      assertArtifactClientCanWrite(clientCapabilities, [input.document]);
      const keys = [actor.tenantId, actor.projectId, actor.actorId, input.draftId];
      const previous = await tx.query("SELECT request_hash,result FROM artifact_draft_checkpoint WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4 AND mutation_id=$5", [...keys, mutationId]);
      if (previous.rows[0] !== undefined) {
        if (previous.rows[0]["request_hash"] !== requestHash) artifactResourceConflict("idempotency_key_reused", "Checkpoint mutation id was reused for different content.");
        return { ...(structuredClone(previous.rows[0]["result"]) as ArtifactDraftCheckpointResult), replayed: true };
      }
      const stored = await tx.query("SELECT * FROM artifact_edit_draft WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4 FOR UPDATE", keys);
      const row = stored.rows[0], currentTime = this.now();
      if (row !== undefined && (row["discarded_at"] !== null || artifactResourceTimestamp(row["expires_at"]) <= currentTime)) artifactResourceConflict("artifact_draft_closed", "This draft is discarded or expired; start a new draft.");
      if (Number(row?.["draft_version"] ?? 0) !== input.expectedDraftVersion) artifactResourceConflict("artifact_draft_changed", "The private draft checkpoint changed concurrently.");
      if (row !== undefined && row["artifact_id"] !== input.document.prototypeId) artifactResourceConflict("artifact_draft_identity", "A draft cannot change its artifact identity.");
      if (row !== undefined) {
        const previousDocument = row["document"];
        try { validateEditableArtifactDocument(previousDocument); } catch { artifactResourceConflict("artifact_document_unreadable", "The stored draft cannot be read safely."); }
        if (previousDocument.kind !== input.document.kind) artifactResourceConflict("artifact_draft_identity", "A draft cannot change its artifact kind.");
        assertArtifactClientCanWrite(clientCapabilities, [previousDocument]);
      }
      // Check both bases: omitting/replacing a base cannot let an old client
      // overwrite a checkpoint whose previous source it cannot understand.
      const baseRevisionIds = new Set([input.baseRevisionId, row?.["base_revision_id"]].filter((id): id is string => typeof id === "string"));
      for (const baseRevisionId of baseRevisionIds) {
        const base = await tx.query(`SELECT revision.document FROM prototype_artifact_revision revision JOIN prototype_artifact artifact ON artifact.artifact_id=revision.artifact_id AND artifact.project_id=revision.project_id
          WHERE artifact.project_id=$1 AND artifact.artifact_id=$2 AND revision.revision_id=$3 AND artifact.kind=$4 AND artifact.deleted_at IS NULL`, [actor.projectId, input.document.prototypeId, baseRevisionId, input.document.kind]);
        if (base.rowCount !== 1) throw new ArtifactResourceStoreError(404, "resource_not_found", "Draft base revision was not found.");
        assertArtifactClientCanWrite(clientCapabilities, [base.rows[0]!["document"]]);
      }
      const resourceStore = new PostgresArtifactResourceStore(bindSqlClientToTransaction(tx), this.options);
      const resources = await resourceStore.admit(tx, input.document, input.resources, actor, currentTime);
      const scopeId = this.options.newId?.() ?? randomUUID();
      const expiresAt = new Date(Date.parse(currentTime) + ARTIFACT_DRAFT_LIFETIME_MS).toISOString();
      const version = input.expectedDraftVersion + 1;
      for (const resource of resources) await resourceStore.putAdopted(tx, resource, actor, { class: "source", ownerKind: "artifact_draft", ownerRevisionId: scopeId }, { kind: "staged", gcEligibleAfter: expiresAt });
      await tx.query(`INSERT INTO artifact_edit_draft (tenant_id,project_id,actor_id,draft_id,artifact_id,base_revision_id,draft_version,editor_edit_sequence,scope_id,document,updated_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
        ON CONFLICT (tenant_id,project_id,actor_id,draft_id) DO UPDATE SET base_revision_id=excluded.base_revision_id,draft_version=excluded.draft_version,
          editor_edit_sequence=excluded.editor_edit_sequence,scope_id=excluded.scope_id,document=excluded.document,updated_at=excluded.updated_at,expires_at=excluded.expires_at`,
      [...keys, input.document.prototypeId, input.baseRevisionId ?? null, version, input.editorEditSequence ?? null, scopeId, JSON.stringify(input.document), currentTime, expiresAt]);
      await tx.query("DELETE FROM artifact_draft_resource WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4", keys);
      for (const { resource } of resources) await tx.query(`INSERT INTO artifact_draft_resource (tenant_id,project_id,actor_id,draft_id,scope_id,content_hash,media_type,size_bytes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [...keys, scopeId, resource.hash, resource.mediaType, resource.sizeBytes]);
      const result: ArtifactDraftCheckpointResult = { schemaVersion: 1, draftId: input.draftId, draftVersion: version, updatedAt: currentTime, expiresAt, replayed: false };
      await tx.query("INSERT INTO artifact_draft_checkpoint (tenant_id,project_id,actor_id,draft_id,mutation_id,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)", [...keys, mutationId, requestHash, JSON.stringify(result)]);
      return result;
    });
  }

  async get(draftId: string, actor: ArtifactResourceActorScope): Promise<ArtifactDraftRead> {
    return this.client.transaction(async tx => {
      await this.options.authorize(tx, actor, "read");
      // Share-lock the current checkpoint while loading its manifest.
      const keys = [actor.tenantId, actor.projectId, actor.actorId, draftId];
      const result = await tx.query("SELECT * FROM artifact_edit_draft WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4 AND discarded_at IS NULL AND expires_at>$5 FOR SHARE", [...keys, this.now()]);
      const row = result.rows[0]; if (row === undefined) throw new ArtifactResourceStoreError(404, "resource_not_found", "Draft was not found.");
      const document = structuredClone(row["document"]);
      try { validateEditableArtifactDocument(document); } catch { artifactResourceConflict("artifact_document_unreadable", "The stored draft cannot be read safely."); }
      if (document.kind !== "poster" && document.kind !== "scene") artifactResourceConflict("artifact_document_unreadable", "The stored draft is not a native document.");
      if (document.prototypeId !== row["artifact_id"]) artifactResourceConflict("artifact_draft_identity", "The stored draft does not match its artifact identity.");
      const resources = (await tx.query("SELECT content_hash,media_type,size_bytes FROM artifact_draft_resource WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4 ORDER BY content_hash", keys)).rows.map(artifactResourceFromRow);
      if (placementContentHash(resources) !== placementContentHash(collectArtifactResourceRefs(document))) artifactResourceConflict("artifact_manifest_mismatch", "The draft resource manifest does not match its document.");
      return { schemaVersion: 1, draftId, draftVersion: Number(row["draft_version"]), artifactId: String(row["artifact_id"]),
        ...(row["base_revision_id"] === null ? {} : { baseRevisionId: String(row["base_revision_id"]) }),
        ...(row["editor_edit_sequence"] === null ? {} : { editorEditSequence: Number(row["editor_edit_sequence"]) }),
        document: document as NativeArtifactDocument, resources, updatedAt: artifactResourceTimestamp(row["updated_at"]), expiresAt: artifactResourceTimestamp(row["expires_at"]) };
    });
  }

  async discard(draftId: string, expectedDraftVersion: number, actor: ArtifactResourceActorScope, capabilities?: unknown): Promise<void> {
    if (!Number.isSafeInteger(expectedDraftVersion) || expectedDraftVersion < 1) throw new ArtifactResourceStoreError(400, "invalid_artifact_draft", "A positive draft checkpoint version is required.");
    await this.client.transaction(async tx => {
      await this.lock(tx, actor, draftId);
      await this.options.authorize(tx, actor, "write");
      const keys = [actor.tenantId, actor.projectId, actor.actorId, draftId];
      const result = await tx.query("SELECT draft_version,discarded_at,document FROM artifact_edit_draft WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4 FOR UPDATE", keys);
      const row = result.rows[0]; if (row === undefined) throw new ArtifactResourceStoreError(404, "resource_not_found", "Draft was not found.");
      if (Number(row["draft_version"]) !== expectedDraftVersion) artifactResourceConflict("artifact_draft_changed", "The private draft checkpoint changed concurrently.");
      assertArtifactClientCanWrite(capabilities === undefined ? LEGACY_DRAFT_CAPABILITIES : capabilities, [row["document"]]);
      if (row["discarded_at"] !== null) return;
      await tx.query("UPDATE artifact_edit_draft SET discarded_at=$5 WHERE tenant_id=$1 AND project_id=$2 AND actor_id=$3 AND draft_id=$4", [...keys, this.now()]);
    });
  }
}
