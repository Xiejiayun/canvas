import {
  parseNativeUserReviewRequest, parseNativeUserReviewResult, parseNativeUserReviewState,
  type NativeUserReviewPort, type NativeUserReviewRequest, type NativeUserReviewResult,
} from "@societas/editable-artifact-contracts/browser";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";
import { ProductApiError } from "./product-adapter";

function checkedReceipt(raw: unknown, request: NativeUserReviewRequest, projectId?: string): NativeUserReviewResult {
  const result = parseNativeUserReviewResult(raw), review = result.review;
  if (review.artifactId !== request.artifactId || review.revisionId !== request.revisionId || review.sourceContentHash !== request.sourceContentHash
    || review.previousReviewId !== request.expectedReviewId || review.decision !== request.decision || review.note !== request.note
    || projectId !== undefined && review.projectId !== projectId) throw new Error("验收回执与本次提交不一致，请重新读取验收状态。");
  return result;
}
function checkedState(raw: unknown, artifactId: string, revisionId: string, projectId?: string) {
  const state = parseNativeUserReviewState(raw);
  if (state.artifactId !== artifactId || state.revisionId !== revisionId || state.latest && projectId !== undefined && state.latest.projectId !== projectId) throw new Error("验收状态属于另一作品或版本。");
  return state;
}
export function createNativeUserReviewHttpPort(projectId: string, fetcher: typeof fetch = fetch): NativeUserReviewPort {
  const path = `/api/projects/${encodeURIComponent(projectId)}/native-user-reviews`;
  const read = async (response: Response) => {
    const body: unknown = await response.json();
    if (response.ok) return body;
    const record = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const error = record["rejection"] ?? record["error"], detail = error !== null && typeof error === "object" ? error as Record<string, unknown> : {};
    throw new ProductApiError(typeof detail["message"] === "string" ? detail["message"] : "无法读取或记录验收，请重试。", response.status, typeof detail["code"] === "string" ? detail["code"] : "native_review_failed");
  };
  return {
    async get(artifactId, revisionId) { return checkedState(await read(await fetcher(`${path}?${new URLSearchParams({ artifactId, revisionId })}`, { cache: "no-store" })), artifactId, revisionId, projectId); },
    async submit(raw) {
      const request = parseNativeUserReviewRequest(raw);
      return checkedReceipt(await read(await fetcher(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), cache: "no-store" })), request, projectId);
    },
  };
}
export function createDesktopNativeUserReviewPort(api: LocalArtifactStorageApi, sessionId: string): NativeUserReviewPort {
  return {
    async get(artifactId, revisionId) { return checkedState(await api.getUserReview({ sessionId, artifactId, revisionId }), artifactId, revisionId); },
    async submit(raw) { const request = parseNativeUserReviewRequest(raw); return checkedReceipt(await api.submitUserReview({ sessionId, request }), request); },
  };
}
