import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  nativeUserReviewId, parseNativeUserReview, parseNativeUserReviewRequest, plainRecord, validateEditableArtifactDocument,
  type NativeUserReview, type NativeUserReviewResult, type NativeUserReviewState,
} from "@societas/editable-artifact-contracts";
import type { LocalNativeArtifacts } from "./local-native-artifacts.js";

interface ReviewRow { project_id: string; actor_id: string; artifact_id: string; revision_id: string; review_id: string; sequence: number; request_hash: string; review_json: string }
function envelope(raw: unknown, fields: readonly string[]) {
  const value = plainRecord(raw, "localReview");
  if (Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) throw new Error("本机验收请求包含缺失或多余字段。");
  return value;
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
function reviewFrom(row: ReviewRow): NativeUserReview {
  const review = parseNativeUserReview(JSON.parse(row.review_json));
  if (review.projectId !== row.project_id || review.actorId !== row.actor_id || review.artifactId !== row.artifact_id || review.revisionId !== row.revision_id || review.reviewId !== row.review_id) throw new Error("本机验收记录的身份不一致。");
  return review;
}

/** Local decisions stay local. A saved session's account_id never proves a cloud identity. */
export class LocalNativeUserReviews {
  constructor(private readonly database: DatabaseSync, private readonly artifacts: LocalNativeArtifacts, private readonly activeAccount: () => string | undefined) {}

  static migrate(database: DatabaseSync): void {
    database.exec(`CREATE TABLE desktop_native_user_review (
      project_id TEXT NOT NULL, actor_id TEXT NOT NULL, review_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL, previous_review_id TEXT,
      sequence INTEGER NOT NULL CHECK(sequence > 0), mutation_id TEXT NOT NULL,
      request_hash TEXT NOT NULL, review_json TEXT NOT NULL,
      PRIMARY KEY(project_id, actor_id, review_id),
      UNIQUE(project_id, actor_id, mutation_id),
      UNIQUE(project_id, actor_id, artifact_id, revision_id, sequence),
      UNIQUE(project_id, actor_id, artifact_id, revision_id, review_id),
      FOREIGN KEY(project_id, artifact_id, revision_id) REFERENCES desktop_native_revision(project_id, artifact_id, revision_id),
      FOREIGN KEY(project_id, actor_id, artifact_id, revision_id, previous_review_id)
        REFERENCES desktop_native_user_review(project_id, actor_id, artifact_id, revision_id, review_id),
      CHECK((sequence = 1) = (previous_review_id IS NULL))
    );`);
  }

  #source(sessionId: string, artifactId: string, revisionId: string) {
    const session = this.database.prepare("SELECT project_id, account_id FROM desktop_session WHERE session_id = ? AND archived_at IS NULL").get(sessionId) as { project_id: string; account_id: string | null } | undefined;
    if (!session) throw new Error("本机画布不存在或已归档。");
    const account = this.activeAccount();
    if (account !== undefined && session.account_id !== account) throw new Error("当前账号不能验收另一账号的本机画布。");
    // Signing in or out selects a different local reviewer; it never reattributes old decisions.
    const actorId = account === undefined ? "desktop:local" : `desktop:account:${digest(account)}`;
    const stored = this.database.prepare("SELECT record_json FROM desktop_native_artifact WHERE project_id=? AND artifact_id=?").get(session.project_id, artifactId) as { record_json: string } | undefined;
    const artifact = stored ? plainRecord(JSON.parse(stored.record_json), "localReview.artifact") : undefined;
    if (!artifact || artifact["deletedAt"] || artifact["projectId"] !== session.project_id || artifact["artifactId"] !== artifactId) throw new Error("已保存作品不存在或已删除。");
    const { revision } = this.artifacts.getRevision({ sessionId, artifactId, revisionId });
    validateEditableArtifactDocument(revision.document);
    if (revision.projectId !== session.project_id || revision.artifactId !== artifactId || revision.revisionId !== revisionId
      || revision.document.prototypeId !== artifactId || revision.document.kind !== "poster" && revision.document.kind !== "scene"
      || revision.document.kind !== artifact["kind"]
      || digest(revision.document) !== revision.contentHash) throw new Error("已保存版本与其内容摘要不一致。");
    return { projectId: session.project_id, actorId, kind: revision.document.kind, sourceContentHash: revision.contentHash };
  }
  #latest(projectId: string, actorId: string, artifactId: string, revisionId: string) {
    return this.database.prepare("SELECT * FROM desktop_native_user_review WHERE project_id=? AND actor_id=? AND artifact_id=? AND revision_id=? ORDER BY sequence DESC LIMIT 1")
      .get(projectId, actorId, artifactId, revisionId) as ReviewRow | undefined;
  }

  get(raw: unknown): NativeUserReviewState {
    const input = envelope(raw, ["sessionId", "artifactId", "revisionId"]);
    const sessionId = nativeUserReviewId(input["sessionId"], "localReview.sessionId"), artifactId = nativeUserReviewId(input["artifactId"], "localReview.artifactId"), revisionId = nativeUserReviewId(input["revisionId"], "localReview.revisionId");
    this.database.exec("BEGIN");
    try {
      const source = this.#source(sessionId, artifactId, revisionId), row = this.#latest(source.projectId, source.actorId, artifactId, revisionId);
      const latest = row ? reviewFrom(row) : null;
      if (latest && latest.sourceContentHash !== source.sourceContentHash) throw new Error("验收记录与已保存版本不一致。");
      this.database.exec("COMMIT");
      return { schemaVersion: 1, artifactId, revisionId, sourceContentHash: source.sourceContentHash, latest };
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  submit(raw: unknown): NativeUserReviewResult {
    const input = envelope(raw, ["sessionId", "request"]), sessionId = nativeUserReviewId(input["sessionId"], "localReview.sessionId"), request = parseNativeUserReviewRequest(input["request"]);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const source = this.#source(sessionId, request.artifactId, request.revisionId);
      if (source.sourceContentHash !== request.sourceContentHash) throw new Error("请重新打开准确的已保存版本后再验收。");
      const requestHash = digest(request);
      const replay = this.database.prepare("SELECT * FROM desktop_native_user_review WHERE project_id=? AND actor_id=? AND mutation_id=?")
        .get(source.projectId, source.actorId, request.mutationId) as ReviewRow | undefined;
      if (replay) {
        if (replay.request_hash !== requestHash) throw new Error("此验收请求编号已用于另一项决定。");
        const review = reviewFrom(replay);
        this.database.exec("COMMIT"); return { schemaVersion: 1, review, replayed: true };
      }
      const latest = this.#latest(source.projectId, source.actorId, request.artifactId, request.revisionId);
      if ((latest?.review_id ?? null) !== request.expectedReviewId) throw new Error("你的验收已在另一窗口更新，请重新加载后再提交。");
      if (!latest && request.decision === "withdrawn") throw new Error("此版本没有可撤回的验收。");
      if (latest) reviewFrom(latest);
      const sequence = (latest?.sequence ?? 0) + 1;
      if (!Number.isSafeInteger(sequence)) throw new Error("本机验收记录的顺序无效。");
      const review = parseNativeUserReview({ schemaVersion: 1, ...source, reviewId: randomUUID(), artifactId: request.artifactId, revisionId: request.revisionId,
        actorDisplayName: "本机用户", previousReviewId: request.expectedReviewId, decision: request.decision, note: request.note, createdAt: new Date().toISOString() });
      this.database.prepare(`INSERT INTO desktop_native_user_review
        (project_id,actor_id,review_id,artifact_id,revision_id,previous_review_id,sequence,mutation_id,request_hash,review_json) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(source.projectId, source.actorId, review.reviewId, request.artifactId, request.revisionId, request.expectedReviewId, sequence, request.mutationId, requestHash, JSON.stringify(review));
      this.database.exec("COMMIT");
      return { schemaVersion: 1, review, replayed: false };
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }
}
