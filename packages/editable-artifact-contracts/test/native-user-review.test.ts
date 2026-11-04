import assert from "node:assert/strict";
import test from "node:test";
import { parseNativeUserReviewRequest, parseNativeUserReview, parseNativeUserReviewState } from "../src/native-user-review.js";

const request = { schemaVersion: 1, mutationId: "decision-1", artifactId: "poster", revisionId: "r1", sourceContentHash: "a".repeat(64), expectedReviewId: null, decision: "needs_changes", note: "标题有误\n请保留其他内容。" };
const review = { schemaVersion: 1, reviewId: "review-1", projectId: "project", artifactId: "poster", revisionId: "r1", sourceContentHash: request.sourceContentHash, kind: "poster", actorId: "alice", actorDisplayName: "Alice", previousReviewId: null, decision: "needs_changes", note: request.note, createdAt: "2026-11-04T02:00:00.000Z" };
test("personal review accepts exact revision intent and preserves the user's note", () => {
  assert.deepEqual(parseNativeUserReviewRequest(request), request);
  const copied = parseNativeUserReview(review); assert.deepEqual(copied, review); assert.notEqual(copied, review);
  assert.deepEqual(parseNativeUserReviewState({ schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: request.sourceContentHash, latest: review }).latest, review);
  assert.equal(parseNativeUserReviewRequest({ ...request, decision: "withdrawn", expectedReviewId: "review-1", note: "" }).decision, "withdrawn");
});
test("requests cannot assert reviewer identity, approval scope, timestamps or missing preconditions", () => {
  for (const extra of [{ actorId: "admin" }, { actorDisplayName: "Reviewer" }, { createdAt: review.createdAt }, { projectId: "other" }, { reviewId: "forged" }, { approval: true }]) assert.throws(() => parseNativeUserReviewRequest({ ...request, ...extra }));
  for (const patch of [{ schemaVersion: 2 }, { expectedReviewId: undefined }, { sourceContentHash: "unbound" }, { note: " " }, { note: "x".repeat(2001) }, { mutationId: "a\nb" }, { decision: "approved_by_ai" }]) assert.throws(() => parseNativeUserReviewRequest({ ...request, ...patch }));
  let invoked = false; const getter = Object.defineProperty({ ...request }, "note", { enumerable: true, get() { invoked = true; return "read"; } });
  assert.throws(() => parseNativeUserReviewRequest(getter)); assert.equal(invoked, false);
});
test("read projections reject mismatched source identity and corrupt stored review metadata", () => {
  const state = { schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: request.sourceContentHash, latest: review };
  for (const latest of [{ ...review, artifactId: "another" }, { ...review, revisionId: "r2" }, { ...review, sourceContentHash: "b".repeat(64) }]) assert.throws(() => parseNativeUserReviewState({ ...state, latest }));
  for (const patch of [{ createdAt: "2026-02-31T02:00:00.000Z" }, { kind: "unknown" }, { actorDisplayName: "" }, { note: "bad\u0000text" }]) assert.throws(() => parseNativeUserReview({ ...review, ...patch }));
  assert.equal(parseNativeUserReviewState({ ...state, revisionId: "r2", latest: null }).latest, null);
});
