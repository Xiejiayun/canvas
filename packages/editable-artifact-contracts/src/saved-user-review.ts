import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";

export type SavedUserReviewDecision = "ready" | "needs_changes" | "withdrawn";
export interface SavedUserReviewRequest {
  schemaVersion: 1;
  mutationId: string;
  artifactId: string;
  revisionId: string;
  sourceContentHash: string;
  expectedReviewId: string | null;
  decision: SavedUserReviewDecision;
  note: string;
}
/** A user's explicit decision about one immutable revision, independent of AI checks. */
export interface SavedUserReview {
  schemaVersion: 1;
  reviewId: string;
  projectId: string;
  artifactId: string;
  revisionId: string;
  sourceContentHash: string;
  kind: "poster" | "scene" | "html";
  actorId: string;
  actorDisplayName: string;
  previousReviewId: string | null;
  decision: SavedUserReviewDecision;
  note: string;
  createdAt: string;
}
export interface SavedUserReviewState {
  schemaVersion: 1;
  artifactId: string;
  revisionId: string;
  sourceContentHash: string;
  latest: SavedUserReview | null;
}
export interface SavedUserReviewResult { schemaVersion: 1; review: SavedUserReview; replayed: boolean }
export interface SavedUserReviewPort {
  get(artifactId: string, revisionId: string): Promise<SavedUserReviewState>;
  submit(request: SavedUserReviewRequest): Promise<SavedUserReviewResult>;
}

function fail(path: string, message: string): never { throw new ArtifactValidationError(path, message); }
function closed(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  const record = plainRecord(value, path);
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) fail(path, "has missing or unexpected fields");
  return record;
}
function hasControls(value: string, multiline = false): boolean {
  return [...value].some(character => { const code = character.charCodeAt(0); return code === 127 || code < 32 && !(multiline && [9, 10, 13].includes(code)); });
}
export function savedUserReviewId(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || hasControls(value)) fail(path, "requires a non-empty identifier of at most 240 characters without control characters");
  return value;
}
function contentHash(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) fail("review.sourceContentHash", "requires the saved revision's SHA-256");
  return value;
}
function decision(value: unknown): SavedUserReviewDecision {
  if (value !== "ready" && value !== "needs_changes" && value !== "withdrawn") fail("review.decision", "is unsupported");
  return value;
}
function note(value: unknown, selected: SavedUserReviewDecision): string {
  if (typeof value !== "string" || value.length > 2000 || hasControls(value, true)) fail("review.note", "requires at most 2000 characters of text");
  if (selected === "needs_changes" && !value.trim()) fail("review.note", "explain what needs to change");
  return value;
}
function previousId(value: unknown): string | null { return value === null ? null : savedUserReviewId(value, "review.previousReviewId"); }
export function parseSavedUserReviewRequest(value: unknown): SavedUserReviewRequest {
  const input = closed(value, "review", ["schemaVersion", "mutationId", "artifactId", "revisionId", "sourceContentHash", "expectedReviewId", "decision", "note"]);
  if (input["schemaVersion"] !== 1) fail("review.schemaVersion", "is unsupported");
  const selected = decision(input["decision"]);
  return { schemaVersion: 1, mutationId: savedUserReviewId(input["mutationId"], "review.mutationId"),
    artifactId: savedUserReviewId(input["artifactId"], "review.artifactId"), revisionId: savedUserReviewId(input["revisionId"], "review.revisionId"),
    sourceContentHash: contentHash(input["sourceContentHash"]), expectedReviewId: previousId(input["expectedReviewId"]), decision: selected, note: note(input["note"], selected) };
}
export function parseSavedUserReview(value: unknown): SavedUserReview {
  const input = closed(value, "review", ["schemaVersion", "reviewId", "projectId", "artifactId", "revisionId", "sourceContentHash", "kind", "actorId", "actorDisplayName", "previousReviewId", "decision", "note", "createdAt"]);
  if (input["schemaVersion"] !== 1 || input["kind"] !== "poster" && input["kind"] !== "scene" && input["kind"] !== "html") fail("review", "requires a supported saved-revision review");
  const createdAt = input["createdAt"];
  if (typeof createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(createdAt) || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) fail("review.createdAt", "requires a canonical UTC timestamp");
  const name = input["actorDisplayName"];
  if (typeof name !== "string" || !name.trim() || name.length > 320 || hasControls(name)) fail("review.actorDisplayName", "requires a bounded reviewer name");
  const selected = decision(input["decision"]);
  return { schemaVersion: 1, reviewId: savedUserReviewId(input["reviewId"], "review.reviewId"), projectId: savedUserReviewId(input["projectId"], "review.projectId"),
    artifactId: savedUserReviewId(input["artifactId"], "review.artifactId"), revisionId: savedUserReviewId(input["revisionId"], "review.revisionId"), sourceContentHash: contentHash(input["sourceContentHash"]),
    kind: input["kind"], actorId: savedUserReviewId(input["actorId"], "review.actorId"), actorDisplayName: name, previousReviewId: previousId(input["previousReviewId"]),
    decision: selected, note: note(input["note"], selected), createdAt };
}
export function parseSavedUserReviewState(value: unknown): SavedUserReviewState {
  const input = closed(value, "reviewState", ["schemaVersion", "artifactId", "revisionId", "sourceContentHash", "latest"]);
  if (input["schemaVersion"] !== 1) fail("reviewState.schemaVersion", "is unsupported");
  const artifactId = savedUserReviewId(input["artifactId"], "reviewState.artifactId"), revisionId = savedUserReviewId(input["revisionId"], "reviewState.revisionId"), sourceContentHash = contentHash(input["sourceContentHash"]);
  const latest = input["latest"] === null ? null : parseSavedUserReview(input["latest"]);
  if (latest !== null && (latest.artifactId !== artifactId || latest.revisionId !== revisionId || latest.sourceContentHash !== sourceContentHash)) fail("reviewState.latest", "does not belong to the requested saved revision");
  return { schemaVersion: 1, artifactId, revisionId, sourceContentHash, latest };
}
export function parseSavedUserReviewResult(value: unknown): SavedUserReviewResult {
  const input = closed(value, "reviewResult", ["schemaVersion", "review", "replayed"]);
  if (input["schemaVersion"] !== 1 || typeof input["replayed"] !== "boolean") fail("reviewResult", "requires a valid review receipt");
  return { schemaVersion: 1, review: parseSavedUserReview(input["review"]), replayed: input["replayed"] };
}
