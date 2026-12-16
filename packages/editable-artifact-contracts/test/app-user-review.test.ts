import assert from "node:assert/strict";
import test from "node:test";
import { parseAppUserReview, parseAppUserReviewRequest, parseAppUserReviewState } from "../src/app-user-review.js";
import { parseNativeUserReview, parseNativeUserReviewState } from "../src/native-user-review.js";

const request = { schemaVersion: 1, mutationId: "decision", artifactId: "app", revisionId: "r1", sourceContentHash: "a".repeat(64), expectedReviewId: null, decision: "needs_changes", note: "The retry button loses the entered address." };
const review = { schemaVersion: 1, reviewId: "review", projectId: "project", artifactId: "app", revisionId: "r1", sourceContentHash: request.sourceContentHash, kind: "html", actorId: "owner", actorDisplayName: "Owner", previousReviewId: null, decision: "needs_changes", note: request.note, createdAt: "2026-11-05T00:00:00.000Z" };
const state = { schemaVersion: 1, artifactId: "app", revisionId: "r1", sourceContentHash: request.sourceContentHash, latest: review };

test("App decisions bind exact saved revisions without broadening the native contract", () => {
  assert.deepEqual(parseAppUserReviewRequest(request), request);
  assert.deepEqual(parseAppUserReview(review), review);
  assert.deepEqual(parseAppUserReviewState(state), state);
  assert.throws(() => parseNativeUserReview(review));
  assert.throws(() => parseNativeUserReviewState(state));
  for (const kind of ["html", "ui", "diagram"] as const) {
    const expected = kind === "html" ? review : { ...review, kind: "html", artifactKind: kind };
    assert.deepEqual(parseAppUserReview({ ...review, kind }), expected);
    assert.deepEqual(parseAppUserReviewState({ ...state, latest: { ...review, kind } }).latest, expected);
  }
  for (const kind of ["poster", "scene", "unknown"]) {
    assert.throws(() => parseAppUserReview({ ...review, kind }));
    assert.throws(() => parseAppUserReviewState({ ...state, latest: { ...review, kind } }));
  }
});
test("App review requests cannot supply authority or refer to a different source", () => {
  for (const extra of [{ actorId: "admin" }, { kind: "html" }, { projectId: "other" }, { approval: true }]) assert.throws(() => parseAppUserReviewRequest({ ...request, ...extra }));
  for (const patch of [{ revisionId: "r2" }, { artifactId: "other" }, { sourceContentHash: "b".repeat(64) }]) assert.throws(() => parseAppUserReviewState({ ...state, latest: { ...review, ...patch } }));
  assert.throws(() => parseAppUserReviewRequest({ ...request, sourceContentHash: `sha256:${request.sourceContentHash}` }));
  assert.throws(() => parseAppUserReviewRequest({ ...request, note: " " }));
  assert.deepEqual(parseAppUserReviewState({ ...state, revisionId: "r2", latest: null }).latest, null);
});
