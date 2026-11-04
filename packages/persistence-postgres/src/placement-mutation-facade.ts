import { createHash, randomUUID } from "node:crypto";
import { BoardService } from "@societas/board-service";
import type { BoardDocument, BoardElement, BoardOperation } from "@societas/board-schema";
import {
  ARTIFACT_METADATA, ArtifactCompatibilityError, assertWorkspaceArtifactCompatibility, collectArtifactResourceRefs,
  parsePlacementMutation, parseArtifactPlacementMutation,
  type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceBinding,
  type EditableArtifactRecord, type EditableArtifactRevisionRecord,
  type PlacementMutation, type PlacementMutationResult, type PlacementSource, type NewPlacement,
} from "@societas/editable-artifact-contracts";
import type { JsonValue } from "@societas/persistence-ports";
import type { PrototypeVariantLineage } from "@societas/prototype-artifacts";
import { PostgresPersistenceAdapter } from "./adapter.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { PostgresArtifactResourceStore, type ArtifactResourceStoreOptions } from "./artifact-resource-store.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor } from "./sql-client.js";

export class PlacementMutationError extends Error {
  constructor(readonly statusCode: 403 | 404 | 409, readonly code: string, message: string) {
    super(message); this.name = "PlacementMutationError";
  }
}
export interface PlacementMutationScope {
  tenantId: string;
  projectId: string;
  boardId: string;
  actorId: string;
  actorType: "human" | "agent";
}
export interface PlacementMutationContext extends PlacementMutationScope { artifactCapabilities?: unknown }
export interface PlacementMutationOptions {
  /** Required trusted authorization, repeated while the Board is locked. Never supplied by a mutation body. */
  authorize(tx: SqlExecutor, scope: PlacementMutationScope): Promise<void>;
  now?(): string;
  newId?(): string;
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
export function placementContentHash(value: unknown): string { return createHash("sha256").update(canonical(value)).digest("hex"); }
function conflict(code: string, message: string): never { throw new PlacementMutationError(409, code, message); }
function missing(message: string): never { throw new PlacementMutationError(404, "placement_reference_not_found", message); }
function editable(element: BoardElement | undefined): element is Extract<BoardElement, { type: "ui" | "diagram" | "poster" | "model3d" }> {
  return element?.type === "ui" || element?.type === "diagram" || element?.type === "poster" || element?.type === "model3d";
}

class PlacementMutationEngine {
  constructor(private readonly client: SqlClient, private readonly options: PlacementMutationOptions, private readonly resources?: ArtifactResourceStoreOptions) {}

  async mutate(mutation: PlacementMutation | ArtifactPlacementMutation, context: PlacementMutationContext, generatedVariant?: PrototypeVariantLineage): Promise<ArtifactPlacementMutationResult> {
    const native = this.resources !== undefined;
    const semantic = Object.fromEntries(Object.entries(mutation).filter(([key]) => key !== "clientTimestamp"));
    const requestHash = placementContentHash({ projectId: context.projectId, mutation: semantic, ...(generatedVariant === undefined ? {} : { generatedVariant }) });
    const scope = { tenantId: context.tenantId, actorId: context.actorId, operation: native ? "artifact-mutation-v1" : "placement-mutation-v1", boardId: context.boardId };
    return this.client.transaction(async tx => {
      // One lock order for this boundary: business key, Canvas lifecycle, Board, artifacts, outbox.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`placement-mutation:${canonical({ ...scope, mutationId: mutation.mutationId })}`]);
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`canvas-lifecycle:${JSON.stringify([context.tenantId, context.projectId, context.boardId])}`]);
      const canvas = await tx.query("SELECT tenant_id, project_id, deleted_at FROM canvas WHERE canvas_id = $1 FOR SHARE", [context.boardId]);
      const catalog = canvas.rows[0];
      if (catalog !== undefined && (catalog["tenant_id"] !== context.tenantId || catalog["project_id"] !== context.projectId || catalog["deleted_at"] !== null)) missing("Canvas was not found.");
      await tx.query("SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE", [context.boardId]);
      await this.options.authorize(tx, context);
      const bound = bindSqlClientToTransaction(tx);
      const adapter = new PostgresPersistenceAdapter(bound);
      const previous = await adapter.getIdempotencyRecord(scope, mutation.mutationId);
      if (previous !== undefined) {
        if (previous.requestHash !== requestHash) conflict("idempotency_key_reused", "Mutation id was already used for a different request.");
        return { ...(previous.result as unknown as ArtifactPlacementMutationResult), replayed: true };
      }
      const snapshot = await adapter.getLatestBoardSnapshot(context.boardId);
      if (snapshot === undefined || snapshot.document.projectId !== context.projectId) missing("Canvas was not found.");
      const board = snapshot.document;
      const store = new PostgresEditableArtifactStore(bound);
      const artifactId = "target" in mutation ? mutation.target.artifactId : mutation.operation === "create" ? mutation.document.prototypeId : mutation.source.artifactId;
      // Serializes create on different Boards as well as mutations of an existing head.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`artifact-mutation:${canonical([context.projectId, artifactId])}`]);
      await tx.query("SELECT artifact_id FROM prototype_artifact WHERE artifact_id = $1 FOR UPDATE", [artifactId]);
      await assertWorkspaceArtifactCompatibility(store, board, context.projectId, context.artifactCapabilities,
        mutation.operation === "save" || mutation.operation === "create" ? [mutation.document] : []);
      // Native resource manifests and resource authorization are deliberately not open in v1.
      for (const element of native ? [] : Object.values(board.elements)) {
        if (element.type === "poster" || element.type === "model3d") throw new ArtifactCompatibilityError(409, "artifact_client_upgrade_required", "Native document writes are not available through placement v1.");
      }
      let artifact = await store.getArtifact(artifactId);
      if (mutation.operation === "create") {
        if (artifact !== undefined) conflict("artifact_id_reused", "Artifact id is already used; create with a new identity.");
      } else {
        if (artifact === undefined || artifact.projectId !== context.projectId || artifact.deletedAt !== undefined) missing("Artifact was not found.");
        if (!native && (artifact.kind === "poster" || artifact.kind === "scene")) throw new ArtifactCompatibilityError(409, "artifact_client_upgrade_required", "Native document writes require the artifact mutation protocol.");
      }
      const requireRevision = async (id: string): Promise<EditableArtifactRevisionRecord> => {
        const revision = await store.getRevision(id);
        if (revision === undefined || revision.artifactId !== artifactId || revision.projectId !== context.projectId) missing("Revision was not found in this artifact.");
        if (revision.document.prototypeId !== artifactId || revision.document.kind !== artifact!.kind) conflict("artifact_reference_unavailable", "Revision content does not match the artifact identity.");
        return revision;
      };
      let target: Extract<BoardElement, { type: "ui" | "diagram" | "poster" | "model3d" }> | undefined;
      if ("target" in mutation) {
        const current = board.elements[mutation.target.placementId];
        if (!editable(current) || current.artifactId !== artifactId || current.artifactRevisionId !== mutation.target.revisionId || current.elementRevision !== mutation.target.elementRevision) {
          conflict("placement_changed", "Placement identity, pin or revision changed; reload before writing.");
        }
        target = current;
      } else if (Object.hasOwn(board.elements, mutation.placement.placementId) || Object.hasOwn(board.deletedElementRevisions ?? {}, mutation.placement.placementId)) {
        conflict("placement_id_reused", "Placement id is already used or reserved by a deleted placement.");
      }
      const id = () => (this.options.newId ?? randomUUID)();
      const now = (this.options.now ?? (() => new Date().toISOString()))();
      let revision: EditableArtifactRevisionRecord | undefined;
      let forkedFrom: PlacementSource | undefined;
      let createdRevisionId: string | undefined;
      const operations: BoardOperation[] = [];
      const op = () => ({ schemaVersion: 1, operationId: id() });
      const pin = (revisionId: string) => {
        if (target!.artifactRevisionId !== revisionId) operations.push({ ...op(), type: "replaceArtifactRevision", elementId: target!.id, artifactId: artifact!.artifactId, artifactRevisionId: revisionId });
      };
      const place = (placement: NewPlacement, content: EditableArtifactRecord, version: EditableArtifactRevisionRecord) => {
        if (Object.hasOwn(board.elements, placement.placementId) || Object.hasOwn(board.deletedElementRevisions ?? {}, placement.placementId)) conflict("placement_id_reused", "Placement id is already used or reserved by a deleted placement.");
        operations.push({ ...op(), type: "createElement", ...(placement.parentId === undefined ? {} : { parentId: placement.parentId }), element: {
          id: placement.placementId, type: ARTIFACT_METADATA[content.kind].boardElementType, schemaVersion: 1,
          artifactId: content.artifactId, artifactRevisionId: version.revisionId,
          width: placement.width, height: placement.height,
          transform: { x: placement.x, y: placement.y, scaleX: 1, scaleY: 1, rotation: 0 }, opacity: 1, visible: true, locked: false,
        } });
      };
      const retain = async (version: EditableArtifactRevisionRecord, bindings: ArtifactResourceBinding[]) => {
        if (version.document.kind !== "poster" && version.document.kind !== "scene") return;
        if (this.resources === undefined) throw new Error("Native revision adoption requires a trusted resource store.");
        await new PostgresArtifactResourceStore(bound, this.resources).attachRevisionManifest({ artifactId: version.artifactId, revisionId: version.revisionId, document: version.document, resources: bindings }, context);
      };
      const inheritedResources = (version: EditableArtifactRevisionRecord): ArtifactResourceBinding[] => collectArtifactResourceRefs(version.document)
        .map(ref => ({ hash: ref.hash, source: { kind: "revision", artifactId: version.artifactId, revisionId: version.revisionId } }));
      if (mutation.operation === "create") {
        if (generatedVariant !== undefined) {
          const base = await store.getRevision(generatedVariant.baseArtifactRevisionId);
          if (base === undefined || base.projectId !== context.projectId) missing("Variant source was not found.");
          // Source revisions are immutable. Lock their owning artifact against
          // deletion until the new revision and its resource manifest commit.
          await tx.query("SELECT artifact_id FROM prototype_artifact WHERE artifact_id=$1 FOR SHARE", [base.artifactId]);
          const sourceArtifact = await store.getArtifact(base.artifactId);
          if (sourceArtifact === undefined || sourceArtifact.projectId !== context.projectId || sourceArtifact.deletedAt !== undefined) missing("Variant source was not found.");
          if (base.artifactId === artifactId || base.document.prototypeId !== base.artifactId || base.document.kind !== mutation.document.kind
            || base.contentHash !== generatedVariant.baseContentHash || placementContentHash(base.document) !== base.contentHash) conflict("generation_variant_source_changed", "Variant source kind, identity or content does not match the pinned revision.");
        }
        const document = { ...mutation.document, createdAt: now, updatedAt: now };
        revision = { revisionId: id(), artifactId, projectId: context.projectId, revisionNumber: 1, status: "kept", document, contentHash: placementContentHash(document), createdBy: context.actorId, createdAt: now,
          ...(generatedVariant === undefined ? {} : { variant: structuredClone(generatedVariant) }) };
        artifact = { artifactId, projectId: context.projectId, kind: document.kind, currentRevisionId: revision.revisionId, createdBy: context.actorId, createdAt: now };
        await store.saveArtifactRevision(artifact, revision);
        await retain(revision, mutation.resources);
        createdRevisionId = revision.revisionId;
        place(mutation.placement, artifact, revision);
      } else if (mutation.operation === "save" || mutation.operation === "restore") {
        if (artifact === undefined) missing("Artifact was not found.");
        if (artifact.currentRevisionId !== mutation.expectedHeadRevisionId) conflict("artifact_head_changed", "Artifact head changed; reload before writing.");
        const head = await requireRevision(artifact.currentRevisionId);
        if (mutation.operation === "save" && target!.artifactRevisionId !== artifact.currentRevisionId) conflict("historical_pin_requires_fork", "Fork a historical pin before editing its content.");
        if (mutation.operation === "save" && (mutation.document.prototypeId !== artifactId || mutation.document.kind !== artifact.kind)) conflict("artifact_identity_changed", "Saving cannot change artifact identity or kind.");
        const source = mutation.operation === "restore" ? await requireRevision(mutation.sourceRevisionId) : head;
        await assertWorkspaceArtifactCompatibility(store, board, context.projectId, context.artifactCapabilities, [head.document, source.document]);
        const comparison = mutation.operation === "save" ? { ...mutation.document, createdAt: head.document.createdAt, updatedAt: head.document.updatedAt } : source.document;
        const sameContent = mutation.operation === "restore" ? source.revisionId === head.revisionId : canonical(comparison) === canonical(head.document);
        if (sameContent) {
          revision = head;
          if ("resources" in mutation) await retain(head, mutation.resources);
          pin(head.revisionId);
        }
        else {
          const next = await tx.query("SELECT COALESCE(MAX(revision_number), 0) + 1 AS next_number FROM prototype_artifact_revision WHERE artifact_id = $1", [artifactId]);
          const revisionNumber = Number(next.rows[0]?.["next_number"]);
          if (!Number.isSafeInteger(revisionNumber) || revisionNumber < 1) throw new Error("Invalid artifact revision sequence.");
          const document = mutation.operation === "restore" ? structuredClone(source.document) : { ...mutation.document, createdAt: head.document.createdAt, updatedAt: now };
          revision = {
            revisionId: id(), artifactId, projectId: context.projectId, revisionNumber, parentRevisionId: head.revisionId,
            ...(mutation.operation === "restore" ? { restoredFromRevisionId: source.revisionId } : {}),
            ...(head.variant === undefined ? {} : { variant: head.variant }),
            status: "kept", document, contentHash: mutation.operation === "restore" ? source.contentHash : placementContentHash(document), createdBy: context.actorId, createdAt: now,
          };
          artifact = { ...artifact, currentRevisionId: revision.revisionId };
          await store.saveArtifactRevision(artifact, revision, head.revisionId);
          await retain(revision, mutation.operation === "restore" ? inheritedResources(source) : "resources" in mutation ? mutation.resources : []);
          createdRevisionId = revision.revisionId;
          pin(revision.revisionId);
          if ("keepPreviousPlacement" in mutation && mutation.keepPreviousPlacement !== undefined) place(mutation.keepPreviousPlacement, artifact, head);
        }
      } else if (mutation.operation === "pin") {
        revision = await requireRevision(mutation.revisionId);
        await assertWorkspaceArtifactCompatibility(store, board, context.projectId, context.artifactCapabilities, [revision.document]);
        pin(revision.revisionId);
      } else if (mutation.operation === "remove") {
        operations.push({ ...op(), type: "deleteElements", elementIds: [target!.id] });
      } else if (mutation.operation === "update") {
        const { x, y, ...patch } = mutation.patch;
        if ((x !== undefined && x !== target!.transform.x) || (y !== undefined && y !== target!.transform.y)) operations.push({ ...op(), type: "transformElements", transforms: [{ elementId: target!.id, transform: { ...target!.transform, ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }) } }] });
        const fields = Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== target![key as keyof typeof target]));
        if (Object.keys(fields).length) operations.push({ ...op(), type: "updateElementFields", elementId: target!.id, fields });
      } else {
        if (artifact === undefined) missing("Artifact was not found.");
        revision = await requireRevision(mutation.source.revisionId);
        const bindings = inheritedResources(revision);
        await assertWorkspaceArtifactCompatibility(store, board, context.projectId, context.artifactCapabilities, [revision.document]);
        if (mutation.operation === "fork") {
          forkedFrom = mutation.source;
          const forkId = id(), revisionId = id();
          const document = { ...revision.document, prototypeId: forkId, name: mutation.name ?? revision.document.name, createdAt: now, updatedAt: now };
          artifact = { artifactId: forkId, projectId: context.projectId, kind: document.kind, currentRevisionId: revisionId, createdBy: context.actorId, createdAt: now };
          revision = { revisionId, artifactId: forkId, projectId: context.projectId, revisionNumber: 1, status: "kept", document, contentHash: placementContentHash(document), createdBy: context.actorId, createdAt: now };
          await store.saveArtifactRevision(artifact, revision);
          await retain(revision, bindings);
          await tx.query("INSERT INTO prototype_artifact_fork (artifact_id, project_id, source_artifact_id, source_revision_id) VALUES ($1, $2, $3, $4)", [forkId, context.projectId, forkedFrom.artifactId, forkedFrom.revisionId]);
          createdRevisionId = revisionId;
        }
        place(mutation.placement, artifact, revision);
      }
      let transactionId: string | null = null;
      let resultingBoard: BoardDocument = board;
      if (operations.length > 0) {
        const result = await new BoardService(adapter).applyCommand({ commandId: id(), boardId: context.boardId,
          idempotencyKey: `${native ? "artifact" : "placement"}-v1:${mutation.mutationId}`,
          preconditions: target === undefined ? [] : [{ entityType: "element", entityId: target.id, expectedRevision: target.elementRevision }], operations, clientTimestamp: mutation.clientTimestamp,
        }, { tenantId: context.tenantId, actor: { actorId: context.actorId, actorType: context.actorType }, transactionId: id(), acceptedAt: now,
          snapshotId: id(), outboxEventId: id(), correlationId: mutation.mutationId, source: context.actorType === "agent" ? "agent-apply" : "human",
          createdArtifactRevisionIds: createdRevisionId === undefined ? [] : [createdRevisionId],
        });
        if (result.status === "conflict") conflict(result.rejection.code, result.rejection.message);
        transactionId = result.transaction.transactionId;
        resultingBoard = (await adapter.getLatestBoardSnapshot(context.boardId))!.document;
      }
      const placementId = "target" in mutation ? mutation.target.placementId : mutation.placement.placementId;
      const result: ArtifactPlacementMutationResult = {
        schemaVersion: 1, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false, changed: operations.length > 0,
        transactionId, boardRevision: resultingBoard.boardRevision, placement: resultingBoard.elements[placementId] ?? null,
        ...(artifact === undefined ? {} : { artifact }), ...(revision === undefined ? {} : { revision }), ...(forkedFrom === undefined ? {} : { forkedFrom }),
      };
      await adapter.saveIdempotencyRecord({ scope, idempotencyKey: mutation.mutationId, requestHash, result: result as unknown as JsonValue, createdAt: now });
      return result;
    });
  }
}

/** Compatibility entry point: legacy bodies and sources never admit native content. */
export class PostgresPlacementMutationFacade {
  private readonly engine: PlacementMutationEngine;
  constructor(client: SqlClient, options: PlacementMutationOptions) { this.engine = new PlacementMutationEngine(client, options); }
  async mutate(raw: unknown, context: PlacementMutationContext): Promise<PlacementMutationResult> {
    return await this.engine.mutate(parsePlacementMutation(raw), context) as PlacementMutationResult;
  }
}

/** Every native revision is admitted and retained in the same transaction as its Board pin. */
export class PostgresArtifactMutationFacade {
  private readonly engine: PlacementMutationEngine;
  constructor(client: SqlClient, options: PlacementMutationOptions & { resources: ArtifactResourceStoreOptions }) {
    this.engine = new PlacementMutationEngine(client, options, options.resources);
  }
  mutate(raw: unknown, context: PlacementMutationContext): Promise<ArtifactPlacementMutationResult> {
    return this.engine.mutate(parseArtifactPlacementMutation(raw), context);
  }
  /** Trusted generation boundary. Public mutation bodies cannot supply lineage. */
  createGenerated(raw: unknown, context: PlacementMutationContext, variant?: PrototypeVariantLineage): Promise<ArtifactPlacementMutationResult> {
    const mutation = parseArtifactPlacementMutation(raw);
    if (mutation.operation !== "create") throw new Error("Generated artifacts require a create mutation.");
    return this.engine.mutate(mutation, context, variant);
  }
}
