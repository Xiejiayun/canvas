import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ArtifactValidationError, nativeUserReviewId, parseNativeUserReviewRequest, plainRecord, validateEditableArtifactDocument,
  type SavedUserReviewDecision,
} from "@societas/editable-artifact-contracts";
import type { LocalUserReview, LocalUserReviewKind, LocalUserReviewResult, LocalUserReviewState } from "../shared/artifact-storage.js";
import type { LocalNativeArtifacts } from "./local-native-artifacts.js";

export const LOCAL_USER_REVIEW_KINDS = Object.freeze(["poster", "scene", "html", "ui", "diagram"] as const);

function isLocalUserReviewKind(value: unknown): value is LocalUserReviewKind {
  return typeof value === "string" && (LOCAL_USER_REVIEW_KINDS as readonly string[]).includes(value);
}

function hasControls(value: string, multiline = false): boolean {
  return [...value].some(character => {
    const code = character.charCodeAt(0);
    return code === 127 || code < 32 && !(multiline && [9, 10, 13].includes(code));
  });
}

export function parseLocalUserReview(value: unknown): LocalUserReview {
  const input = plainRecord(value, "review");
  const keys = ["schemaVersion", "reviewId", "projectId", "artifactId", "revisionId", "sourceContentHash", "kind", "actorId", "actorDisplayName", "previousReviewId", "decision", "note", "createdAt"];
  if (Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key))) {
    throw new ArtifactValidationError("review", "has missing or unexpected fields");
  }
  if (input["schemaVersion"] !== 1 || !isLocalUserReviewKind(input["kind"])) {
    throw new ArtifactValidationError("review", "requires a supported saved-revision review");
  }
  const createdAt = input["createdAt"];
  if (typeof createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(createdAt) || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) {
    throw new ArtifactValidationError("review.createdAt", "requires a canonical UTC timestamp");
  }
  const actorDisplayName = input["actorDisplayName"];
  if (typeof actorDisplayName !== "string" || !actorDisplayName.trim() || actorDisplayName.length > 320 || hasControls(actorDisplayName)) {
    throw new ArtifactValidationError("review.actorDisplayName", "requires a bounded reviewer name");
  }
  const decision = input["decision"];
  if (decision !== "ready" && decision !== "needs_changes" && decision !== "withdrawn") {
    throw new ArtifactValidationError("review.decision", "is unsupported");
  }
  const note = input["note"];
  if (typeof note !== "string" || note.length > 2000 || hasControls(note, true)) {
    throw new ArtifactValidationError("review.note", "requires at most 2000 characters of text");
  }
  if (decision === "needs_changes" && !note.trim()) {
    throw new ArtifactValidationError("review.note", "explain what needs to change");
  }
  const sourceContentHash = input["sourceContentHash"];
  if (typeof sourceContentHash !== "string" || !/^[a-f0-9]{64}$/u.test(sourceContentHash)) {
    throw new ArtifactValidationError("review.sourceContentHash", "requires the saved revision's SHA-256");
  }
  const previousReviewId = input["previousReviewId"] === null ? null : nativeUserReviewId(input["previousReviewId"], "review.previousReviewId");
  return {
    schemaVersion: 1,
    reviewId: nativeUserReviewId(input["reviewId"], "review.reviewId"),
    projectId: nativeUserReviewId(input["projectId"], "review.projectId"),
    artifactId: nativeUserReviewId(input["artifactId"], "review.artifactId"),
    revisionId: nativeUserReviewId(input["revisionId"], "review.revisionId"),
    sourceContentHash,
    kind: input["kind"],
    actorId: nativeUserReviewId(input["actorId"], "review.actorId"),
    actorDisplayName,
    previousReviewId,
    decision: decision as SavedUserReviewDecision,
    note,
    createdAt,
  };
}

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
function reviewFrom(row: ReviewRow): LocalUserReview {
  const review = parseLocalUserReview(JSON.parse(row.review_json));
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

  #source(sessionId: string, artifactId: string, revisionId: string, persistForWrite = false) {
    const session = this.database.prepare("SELECT project_id, account_id FROM desktop_session WHERE session_id = ? AND archived_at IS NULL").get(sessionId) as { project_id: string; account_id: string | null } | undefined;
    if (!session) throw new Error("本机画布不存在或已归档。");
    const account = this.activeAccount();
    if (account !== undefined && session.account_id !== account) throw new Error("当前账号不能验收另一账号的本机画布。");
    // Signing in or out selects a different local reviewer; it never reattributes old decisions.
    const actorId = account === undefined ? "desktop:local" : `desktop:account:${digest(account)}`;
    const stored = this.database.prepare("SELECT record_json FROM desktop_native_artifact WHERE project_id=? AND artifact_id=?").get(session.project_id, artifactId) as { record_json: string } | undefined;
    const storedArtifact = stored ? plainRecord(JSON.parse(stored.record_json), "localReview.artifact") : undefined;
    if (storedArtifact && (storedArtifact["deletedAt"] || storedArtifact["projectId"] !== session.project_id || storedArtifact["artifactId"] !== artifactId)) {
      throw new Error("已保存作品不存在或已删除。");
    }
    let resolvedArtifactKind: unknown = storedArtifact?.["kind"];
    let revision: ReturnType<LocalNativeArtifacts["getRevision"]>["revision"];
    try {
      if (persistForWrite) {
        const ensured = this.artifacts.ensurePersistedRevision(sessionId, artifactId, revisionId);
        resolvedArtifactKind = ensured.artifact.kind;
        revision = { ...ensured.revision, documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true } };
      } else {
        const read = this.artifacts.getRevision({ sessionId, artifactId, revisionId });
        resolvedArtifactKind = resolvedArtifactKind ?? read.artifact.kind;
        revision = read.revision;
      }
    } catch {
      if (!storedArtifact) throw new Error("已保存作品不存在或已删除。");
      throw new Error("已保存版本与其内容摘要不一致。");
    }
    validateEditableArtifactDocument(revision.document);
    if (
      revision.projectId !== session.project_id
      || revision.artifactId !== artifactId
      || revision.revisionId !== revisionId
      || revision.document.prototypeId !== artifactId
      || !isLocalUserReviewKind(revision.document.kind)
      || revision.document.kind !== resolvedArtifactKind
      || digest(revision.document) !== revision.contentHash
    ) throw new Error("已保存版本与其内容摘要不一致。");
    return { projectId: session.project_id, actorId, kind: revision.document.kind, sourceContentHash: revision.contentHash };
  }
  #latest(projectId: string, actorId: string, artifactId: string, revisionId: string) {
    return this.database.prepare("SELECT * FROM desktop_native_user_review WHERE project_id=? AND actor_id=? AND artifact_id=? AND revision_id=? ORDER BY sequence DESC LIMIT 1")
      .get(projectId, actorId, artifactId, revisionId) as ReviewRow | undefined;
  }

  get(raw: unknown): LocalUserReviewState {
    const input = envelope(raw, ["sessionId", "artifactId", "revisionId"]);
    const sessionId = nativeUserReviewId(input["sessionId"], "localReview.sessionId"), artifactId = nativeUserReviewId(input["artifactId"], "localReview.artifactId"), revisionId = nativeUserReviewId(input["revisionId"], "localReview.revisionId");
    this.database.exec("BEGIN");
    try {
      const source = this.#source(sessionId, artifactId, revisionId, false), row = this.#latest(source.projectId, source.actorId, artifactId, revisionId);
      const latest = row ? reviewFrom(row) : null;
      if (latest && latest.sourceContentHash !== source.sourceContentHash) throw new Error("验收记录与已保存版本不一致。");
      this.database.exec("COMMIT");
      return { schemaVersion: 1, artifactId, revisionId, sourceContentHash: source.sourceContentHash, latest };
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  submit(raw: unknown): LocalUserReviewResult {
    const input = envelope(raw, ["sessionId", "request"]), sessionId = nativeUserReviewId(input["sessionId"], "localReview.sessionId"), request = parseNativeUserReviewRequest(input["request"]);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const source = this.#source(sessionId, request.artifactId, request.revisionId, true);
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
      const review = parseLocalUserReview({ schemaVersion: 1, ...source, reviewId: randomUUID(), artifactId: request.artifactId, revisionId: request.revisionId,
        actorDisplayName: "本机用户", previousReviewId: request.expectedReviewId, decision: request.decision, note: request.note, createdAt: new Date().toISOString() });
      this.database.prepare(`INSERT INTO desktop_native_user_review
        (project_id,actor_id,review_id,artifact_id,revision_id,previous_review_id,sequence,mutation_id,request_hash,review_json) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(source.projectId, source.actorId, review.reviewId, request.artifactId, request.revisionId, request.expectedReviewId, sequence, request.mutationId, requestHash, JSON.stringify(review));
      this.database.exec("COMMIT");
      return { schemaVersion: 1, review, replayed: false };
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }
}
