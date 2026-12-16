import { createHash, randomUUID } from "node:crypto";
import {
  APP_USER_REVIEW_KINDS,
  appUserReviewId,
  parseAppUserReview,
  parseAppUserReviewRequest,
  parseAppUserReviewResult,
  parseAppUserReviewState,
  type AppUserReview,
  type AppUserReviewKind,
  type AppUserReviewRequest,
  type AppUserReviewResult,
  type AppUserReviewState,
} from "@societas/editable-artifact-contracts";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
import { placementContentHash } from "./placement-mutation-facade.js";
import { SavedUserReviewStoreError, type SavedUserReviewActor, type SavedUserReviewStoreOptions } from "./saved-user-review-store.js";
import { bindSqlClientToTransaction, type SqlClient, type SqlExecutor, type SqlRow } from "./sql-client.js";

export { SavedUserReviewStoreError as AppUserReviewStoreError } from "./saved-user-review-store.js";
export type { SavedUserReviewActor as AppUserReviewActor } from "./saved-user-review-store.js";
export type AppUserReviewStoreOptions = Omit<SavedUserReviewStoreOptions, "allowedKinds">;

function reject(status: number, code: string, message: string): never {
  throw new SavedUserReviewStoreError(status, code, message);
}

function fromAppRow(row: SqlRow, sourceKind: AppUserReviewKind): AppUserReview {
  const createdAt = row["created_at"] instanceof Date ? row["created_at"].toISOString() : row["created_at"];
  const storedKind = row["kind"];
  if (storedKind !== "html" && storedKind !== "ui" && storedKind !== "diagram") {
    return reject(409, "native_review_corrupt", "The saved review cannot be read safely.");
  }
  try {
    return parseAppUserReview({
      schemaVersion: 1,
      reviewId: row["review_id"],
      projectId: row["project_id"],
      artifactId: row["artifact_id"],
      revisionId: row["revision_id"],
      sourceContentHash: row["source_content_hash"],
      kind: "html",
      ...(sourceKind === "html" ? {} : { artifactKind: sourceKind }),
      actorId: row["actor_id"],
      actorDisplayName: row["actor_display_name"],
      previousReviewId: row["previous_review_id"],
      decision: row["decision"],
      note: row["note"],
      createdAt,
    });
  } catch {
    return reject(409, "native_review_corrupt", "The saved review cannot be read safely.");
  }
}

const scopeValues = (actor: SavedUserReviewActor) => [actor.tenantId, actor.projectId, actor.actorId];
const scopeWhere = "tenant_id=$1 AND project_id=$2 AND actor_id=$3";
const requestHash = (request: AppUserReviewRequest) => createHash("sha256").update(JSON.stringify([
  request.artifactId, request.revisionId, request.sourceContentHash, request.expectedReviewId, request.decision, request.note,
])).digest("hex");

/** Personal reviews for HTML Apps, UI Prototypes, and Diagrams. */
export class PostgresAppUserReviewStore {
  static readonly allowedKinds: readonly AppUserReviewKind[] = APP_USER_REVIEW_KINDS;

  constructor(private readonly sql: SqlClient, private readonly options: AppUserReviewStoreOptions) {}

  async #source(tx: SqlExecutor, actor: SavedUserReviewActor, artifactId: string, revisionId: string, lock = false): Promise<{ kind: AppUserReviewKind; sourceContentHash: string }> {
    appUserReviewId(artifactId, "review.artifactId");
    appUserReviewId(revisionId, "review.revisionId");
    if (lock) await tx.query("SELECT artifact_id FROM prototype_artifact WHERE project_id=$1 AND artifact_id=$2 FOR SHARE", [actor.projectId, artifactId]);
    const artifacts = new PostgresEditableArtifactStore(bindSqlClientToTransaction(tx));
    const artifact = await artifacts.getArtifact(artifactId);
    const revision = await artifacts.getRevision(revisionId);
    if (!artifact || artifact.deletedAt || artifact.projectId !== actor.projectId || !revision || revision.projectId !== actor.projectId || revision.artifactId !== artifactId) {
      reject(404, "native_review_source_missing", "The saved revision was not found.");
    }
    if (revision.document.kind !== "html" && revision.document.kind !== "ui" && revision.document.kind !== "diagram") {
      reject(400, "native_review_source_unsupported", "This review requires a supported saved App, UI Prototype, or Diagram revision.");
    }
    if (revision.document.kind !== artifact.kind || revision.document.prototypeId !== artifactId || placementContentHash(revision.document) !== revision.contentHash) {
      reject(409, "native_review_source_corrupt", "The saved revision does not match its content digest.");
    }
    return { kind: revision.document.kind, sourceContentHash: revision.contentHash };
  }

  async get(artifactId: string, revisionId: string, actor: SavedUserReviewActor): Promise<AppUserReviewState> {
    return this.sql.transaction(async tx => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await this.options.authorize(tx, actor, "read");
      const source = await this.#source(tx, actor, artifactId, revisionId);
      const row = (await tx.query(`SELECT * FROM native_user_review WHERE ${scopeWhere} AND artifact_id=$4 AND revision_id=$5 ORDER BY review_sequence DESC LIMIT 1`, [...scopeValues(actor), artifactId, revisionId])).rows[0];
      const latest = row ? fromAppRow(row, source.kind) : null;
      if (latest && latest.sourceContentHash !== source.sourceContentHash) {
        reject(409, "native_review_source_changed", "The saved review does not match this revision.");
      }
      return parseAppUserReviewState({ schemaVersion: 1, artifactId, revisionId, sourceContentHash: source.sourceContentHash, latest });
    });
  }

  async submit(raw: unknown, actor: SavedUserReviewActor): Promise<AppUserReviewResult> {
    const request = parseAppUserReviewRequest(raw);
    if (!actor.interactive) reject(403, "native_review_user_required", "A personal review requires an interactive user account.");
    return this.sql.transaction(async tx => {
      await this.options.authorize(tx, actor, "write");
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`native-user-review:${JSON.stringify(scopeValues(actor))}`]);
      const source = await this.#source(tx, actor, request.artifactId, request.revisionId, true);
      if (source.sourceContentHash !== request.sourceContentHash) {
        reject(409, "native_review_source_changed", "Reload the exact saved version before recording your review.");
      }
      const digest = requestHash(request);
      const replay = (await tx.query(`SELECT * FROM native_user_review WHERE ${scopeWhere} AND mutation_id=$4`, [...scopeValues(actor), request.mutationId])).rows[0];
      if (replay) {
        if (replay["request_hash"] !== digest) reject(409, "native_review_key_reused", "This review request ID already records a different decision.");
        return parseAppUserReviewResult({ schemaVersion: 1, review: fromAppRow(replay, source.kind), replayed: true });
      }
      const latest = (await tx.query(`SELECT * FROM native_user_review WHERE ${scopeWhere} AND artifact_id=$4 AND revision_id=$5 ORDER BY review_sequence DESC LIMIT 1`, [...scopeValues(actor), request.artifactId, request.revisionId])).rows[0];
      if ((latest?.["review_id"] ?? null) !== request.expectedReviewId) {
        reject(409, "native_review_conflict", "Your review changed in another session. Reload it before submitting again.");
      }
      if (!latest && request.decision === "withdrawn") {
        reject(409, "native_review_missing", "There is no review to withdraw for this revision.");
      }
      if (latest) fromAppRow(latest, source.kind);
      const sequence = Number(latest?.["review_sequence"] ?? 0) + 1;
      if (!Number.isSafeInteger(sequence) || sequence < 1) reject(409, "native_review_corrupt", "The saved review sequence is invalid.");
      // Persist 'html' in the native_user_review.kind column so existing DB check constraints pass without schema changes,
      // while resolving the authoritative artifact kind ('html' | 'ui' | 'diagram') from the immutable revision.
      const storedKind = "html";
      const inserted = await tx.query(`INSERT INTO native_user_review
        (tenant_id,project_id,actor_id,review_id,artifact_id,revision_id,source_content_hash,kind,actor_display_name,previous_review_id,decision,note,review_sequence,mutation_id,request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [...scopeValues(actor), randomUUID(), request.artifactId, request.revisionId, source.sourceContentHash, storedKind, actor.displayName, request.expectedReviewId, request.decision, request.note, sequence, request.mutationId, digest]);
      return parseAppUserReviewResult({ schemaVersion: 1, review: fromAppRow(inserted.rows[0]!, source.kind), replayed: false });
    });
  }
}
