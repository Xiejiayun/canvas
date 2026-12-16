import { ArtifactValidationError, plainRecord } from "./validation-primitives.js";
import {
  savedUserReviewId,
  type SavedUserReview, type SavedUserReviewState, type SavedUserReviewResult,
  type SavedUserReviewDecision, type SavedUserReviewRequest,
} from "./saved-user-review.js";

export { savedUserReviewId as appUserReviewId, parseSavedUserReviewRequest as parseAppUserReviewRequest } from "./saved-user-review.js";
export type { SavedUserReviewDecision as AppUserReviewDecision, SavedUserReviewRequest as AppUserReviewRequest } from "./saved-user-review.js";

export const APP_USER_REVIEW_KINDS = ["html", "ui", "diagram"] as const;
export type AppUserReviewKind = typeof APP_USER_REVIEW_KINDS[number];
export type AppUserReview = Omit<SavedUserReview, "kind"> & { kind: "html"; artifactKind?: AppUserReviewKind };
export type AppUserReviewState = Omit<SavedUserReviewState, "latest"> & { latest: AppUserReview | null };
export type AppUserReviewResult = Omit<SavedUserReviewResult, "review"> & { review: AppUserReview };
export interface AppUserReviewPort {
  get(artifactId: string, revisionId: string): Promise<AppUserReviewState>;
  submit(request: SavedUserReviewRequest): Promise<AppUserReviewResult>;
}

function fail(path: string, message: string): never { throw new ArtifactValidationError(path, message); }
function closed(value: unknown, path: string, keys: readonly string[], optionalKeys: readonly string[] = []): Record<string, unknown> {
  const record = plainRecord(value, path);
  const allowed = new Set([...keys, ...optionalKeys]);
  if (keys.some(key => !Object.hasOwn(record, key)) || Object.keys(record).some(key => !allowed.has(key))) {
    fail(path, "has missing or unexpected fields");
  }
  return record;
}
function hasControls(value: string, multiline = false): boolean {
  return [...value].some(character => { const code = character.charCodeAt(0); return code === 127 || code < 32 && !(multiline && [9, 10, 13].includes(code)); });
}
function contentHash(value: unknown, path = "review.sourceContentHash"): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) fail(path, "requires the saved revision's SHA-256");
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
function isAppReviewKind(value: unknown): value is AppUserReviewKind {
  return value === "html" || value === "ui" || value === "diagram";
}

export function parseAppUserReview(value: unknown): AppUserReview {
  const input = closed(
    value,
    "review",
    ["schemaVersion", "reviewId", "projectId", "artifactId", "revisionId", "sourceContentHash", "kind", "actorId", "actorDisplayName", "previousReviewId", "decision", "note", "createdAt"],
    ["artifactKind"],
  );
  if (input["schemaVersion"] !== 1) fail("review.schemaVersion", "is unsupported");
  const rawKind = input["kind"];
  if (!isAppReviewKind(rawKind)) fail("review.kind", "requires a saved HTML App, UI Prototype, or Diagram review");
  const rawArtifactKind = input["artifactKind"];
  if (rawArtifactKind !== undefined && !isAppReviewKind(rawArtifactKind)) {
    fail("review.artifactKind", "requires a saved HTML App, UI Prototype, or Diagram review");
  }
  if (rawArtifactKind !== undefined && rawKind !== "html" && rawArtifactKind !== rawKind) {
    fail("review.artifactKind", "must match review.kind");
  }
  const artifactKind: AppUserReviewKind = rawArtifactKind ?? rawKind;
  const createdAt = input["createdAt"];
  if (typeof createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(createdAt) || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) {
    fail("review.createdAt", "requires a canonical UTC timestamp");
  }
  const name = input["actorDisplayName"];
  if (typeof name !== "string" || !name.trim() || name.length > 320 || hasControls(name)) fail("review.actorDisplayName", "requires a bounded reviewer name");
  const selected = decision(input["decision"]);
  const previousReviewId = input["previousReviewId"] === null ? null : savedUserReviewId(input["previousReviewId"], "review.previousReviewId");
  return {
    schemaVersion: 1,
    reviewId: savedUserReviewId(input["reviewId"], "review.reviewId"),
    projectId: savedUserReviewId(input["projectId"], "review.projectId"),
    artifactId: savedUserReviewId(input["artifactId"], "review.artifactId"),
    revisionId: savedUserReviewId(input["revisionId"], "review.revisionId"),
    sourceContentHash: contentHash(input["sourceContentHash"]),
    kind: "html",
    ...(artifactKind === "html" && rawArtifactKind === undefined ? {} : { artifactKind }),
    actorId: savedUserReviewId(input["actorId"], "review.actorId"),
    actorDisplayName: name,
    previousReviewId,
    decision: selected,
    note: note(input["note"], selected),
    createdAt,
  };
}

export function parseAppUserReviewState(value: unknown): AppUserReviewState {
  const input = closed(value, "reviewState", ["schemaVersion", "artifactId", "revisionId", "sourceContentHash", "latest"]);
  if (input["schemaVersion"] !== 1) fail("reviewState.schemaVersion", "is unsupported");
  const artifactId = savedUserReviewId(input["artifactId"], "reviewState.artifactId");
  const revisionId = savedUserReviewId(input["revisionId"], "reviewState.revisionId");
  const sourceContentHash = contentHash(input["sourceContentHash"], "reviewState.sourceContentHash");
  const latest = input["latest"] === null ? null : parseAppUserReview(input["latest"]);
  if (latest !== null && (latest.artifactId !== artifactId || latest.revisionId !== revisionId || latest.sourceContentHash !== sourceContentHash)) {
    fail("reviewState.latest", "does not belong to the requested saved revision");
  }
  return { schemaVersion: 1, artifactId, revisionId, sourceContentHash, latest };
}

export function parseAppUserReviewResult(value: unknown): AppUserReviewResult {
  const input = closed(value, "reviewResult", ["schemaVersion", "review", "replayed"]);
  if (input["schemaVersion"] !== 1 || typeof input["replayed"] !== "boolean") fail("reviewResult", "requires a valid review receipt");
  return { schemaVersion: 1, review: parseAppUserReview(input["review"]), replayed: input["replayed"] };
}
