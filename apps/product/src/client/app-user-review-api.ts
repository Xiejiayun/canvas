import {
  parseAppUserReviewRequest, parseAppUserReviewResult, parseAppUserReviewState,
  type AppUserReviewPort,
} from "@societas/editable-artifact-contracts/browser";
import { ProductApiError } from "./product-adapter";

export interface AppUserReviewTarget {
  projectId: string; actorId: string; artifactId: string; revisionId: string; contentHash: string;
}
/** Bind every response to the exact history item and current interactive actor. */
export function createAppUserReviewHttpPort(target: AppUserReviewTarget, fetcher: typeof fetch = fetch): AppUserReviewPort {
  if (!/^(?:sha256:)?[a-f0-9]{64}$/u.test(target.contentHash)) throw new Error("The selected App revision has an invalid content hash.");
  const hash = target.contentHash.replace(/^sha256:/u, "");
  const path = `/api/projects/${encodeURIComponent(target.projectId)}/app-user-reviews`;
  const read = async (response: Response) => {
    const body: unknown = await response.json();
    if (response.ok) return body;
    const record = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const error = record["rejection"] ?? record["error"], detail = error !== null && typeof error === "object" ? error as Record<string, unknown> : {};
    throw new ProductApiError(typeof detail["message"] === "string" ? detail["message"] : "无法读取或记录 App 验收，请重试。", response.status, typeof detail["code"] === "string" ? detail["code"] : "app_review_failed");
  };
  const checkSource = (artifactId: string, revisionId: string, contentHash = hash) => {
    if (artifactId !== target.artifactId || revisionId !== target.revisionId || contentHash !== hash) throw new Error("验收状态与所选 App 版本不一致，请重新读取版本历史。");
  };
  const checkActor = (review: { projectId: string; actorId: string }) => {
    if (review.projectId !== target.projectId || review.actorId !== target.actorId) throw new Error("验收状态属于另一项目或账号，请重新读取。");
  };
  return {
    async get(artifactId, revisionId) {
      checkSource(artifactId, revisionId);
      const state = parseAppUserReviewState(await read(await fetcher(`${path}?${new URLSearchParams({ artifactId, revisionId })}`, { cache: "no-store" })));
      checkSource(state.artifactId, state.revisionId, state.sourceContentHash);
      if (state.latest) checkActor(state.latest);
      return state;
    },
    async submit(raw) {
      const request = parseAppUserReviewRequest(raw);
      checkSource(request.artifactId, request.revisionId, request.sourceContentHash);
      const result = parseAppUserReviewResult(await read(await fetcher(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), cache: "no-store" })));
      const review = result.review;
      checkSource(review.artifactId, review.revisionId, review.sourceContentHash); checkActor(review);
      if (review.previousReviewId !== request.expectedReviewId || review.decision !== request.decision || review.note !== request.note) throw new Error("验收回执与本次提交不一致，请重新读取验收状态。");
      return result;
    },
  };
}
