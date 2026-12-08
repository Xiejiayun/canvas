import { ArtifactValidationError } from "./validation-primitives.js";
import {
  parseSavedUserReview, parseSavedUserReviewState, parseSavedUserReviewResult,
  type SavedUserReview, type SavedUserReviewState, type SavedUserReviewResult,
  type SavedUserReviewRequest,
} from "./saved-user-review.js";

export { savedUserReviewId as nativeUserReviewId, parseSavedUserReviewRequest as parseNativeUserReviewRequest } from "./saved-user-review.js";
export type { SavedUserReviewDecision as NativeUserReviewDecision, SavedUserReviewRequest as NativeUserReviewRequest } from "./saved-user-review.js";
export type NativeUserReview = Omit<SavedUserReview, "kind"> & { kind: "poster" | "scene" };
export type NativeUserReviewState = Omit<SavedUserReviewState, "latest"> & { latest: NativeUserReview | null };
export type NativeUserReviewResult = Omit<SavedUserReviewResult, "review"> & { review: NativeUserReview };
export interface NativeUserReviewPort {
  get(artifactId: string, revisionId: string): Promise<NativeUserReviewState>;
  submit(request: SavedUserReviewRequest): Promise<NativeUserReviewResult>;
}
export function parseNativeUserReview(value: unknown): NativeUserReview {
  const review = parseSavedUserReview(value);
  if (review.kind !== "poster" && review.kind !== "scene") throw new ArtifactValidationError("review.kind", "requires a saved Poster or Scene review");
  return { ...review, kind: review.kind };
}
export function parseNativeUserReviewState(value: unknown): NativeUserReviewState {
  const state = parseSavedUserReviewState(value);
  return { ...state, latest: state.latest === null ? null : parseNativeUserReview(state.latest) };
}
export function parseNativeUserReviewResult(value: unknown): NativeUserReviewResult {
  const result = parseSavedUserReviewResult(value);
  return { ...result, review: parseNativeUserReview(result.review) };
}
