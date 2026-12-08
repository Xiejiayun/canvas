import { ArtifactValidationError } from "./validation-primitives.js";
import {
  parseSavedUserReview, parseSavedUserReviewState, parseSavedUserReviewResult,
  type SavedUserReview, type SavedUserReviewState, type SavedUserReviewResult,
  type SavedUserReviewRequest,
} from "./saved-user-review.js";

export { savedUserReviewId as appUserReviewId, parseSavedUserReviewRequest as parseAppUserReviewRequest } from "./saved-user-review.js";
export type { SavedUserReviewDecision as AppUserReviewDecision, SavedUserReviewRequest as AppUserReviewRequest } from "./saved-user-review.js";
export type AppUserReview = Omit<SavedUserReview, "kind"> & { kind: "html" };
export type AppUserReviewState = Omit<SavedUserReviewState, "latest"> & { latest: AppUserReview | null };
export type AppUserReviewResult = Omit<SavedUserReviewResult, "review"> & { review: AppUserReview };
export interface AppUserReviewPort {
  get(artifactId: string, revisionId: string): Promise<AppUserReviewState>;
  submit(request: SavedUserReviewRequest): Promise<AppUserReviewResult>;
}
export function parseAppUserReview(value: unknown): AppUserReview {
  const review = parseSavedUserReview(value);
  if (review.kind !== "html") throw new ArtifactValidationError("review.kind", "requires a saved HTML App review");
  return { ...review, kind: review.kind };
}
export function parseAppUserReviewState(value: unknown): AppUserReviewState {
  const state = parseSavedUserReviewState(value);
  return { ...state, latest: state.latest === null ? null : parseAppUserReview(state.latest) };
}
export function parseAppUserReviewResult(value: unknown): AppUserReviewResult {
  const result = parseSavedUserReviewResult(value);
  return { ...result, review: parseAppUserReview(result.review) };
}
