import { describe, expect, it, vi } from "vitest";
import type { NativeUserReviewRequest } from "@societas/editable-artifact-contracts";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";
import { createDesktopNativeUserReviewPort, createNativeUserReviewHttpPort } from "./native-user-review-api";

const request: NativeUserReviewRequest = { schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: "a".repeat(64), expectedReviewId: null, mutationId: "decision", decision: "ready", note: "Checked" };
const review = { schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: request.sourceContentHash, reviewId: "review-1", projectId: "project", actorId: "owner", actorDisplayName: "Owner", kind: "poster", previousReviewId: null, decision: "ready", note: request.note, createdAt: "2026-11-04T00:00:00.000Z" };
const state = { schemaVersion: 1, artifactId: "poster", revisionId: "r1", sourceContentHash: request.sourceContentHash, latest: review };
describe("native personal review transport", () => {
  it("binds reads to the selected project/revision and sends only the explicit intent", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => Response.json(init?.method === "POST" ? { schemaVersion: 1, review, replayed: false } : state));
    const port = createNativeUserReviewHttpPort("project", fetcher);
    expect(await port.get("poster", "r1")).toEqual(state); expect((await port.submit(request)).review).toEqual(review);
    expect(fetcher.mock.calls[0]).toEqual(["/api/projects/project/native-user-reviews?artifactId=poster&revisionId=r1", { cache: "no-store" }]);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual(request);
  });
  it("rejects a different source, project, decision or previous decision instead of displaying a false success", async () => {
    for (const patch of [{ revisionId: "r2" }, { projectId: "foreign" }, { sourceContentHash: "b".repeat(64) }, { previousReviewId: "other" }, { decision: "withdrawn" }, { note: "Different" }]) {
      const port = createNativeUserReviewHttpPort("project", async () => Response.json({ schemaVersion: 1, review: { ...review, ...patch }, replayed: false }));
      await expect(port.submit(request)).rejects.toThrow(/不一致/u);
    }
    await expect(createNativeUserReviewHttpPort("project", async () => Response.json(state)).get("poster", "r2")).rejects.toThrow(/另一/u);
  });
  it("preserves authorization failures and does not retry mutations silently", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ rejection: { code: "project_write_forbidden", message: "Permission revoked" } }, { status: 403 }));
    await expect(createNativeUserReviewHttpPort("project", fetcher).submit(request)).rejects.toMatchObject({ status: 403, code: "project_write_forbidden" });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("uses the owning desktop session and validates main-process replies", async () => {
    const getUserReview = vi.fn(async () => state), submitUserReview = vi.fn(async () => ({ schemaVersion: 1, review, replayed: false }));
    const port = createDesktopNativeUserReviewPort({ getUserReview, submitUserReview } as unknown as LocalArtifactStorageApi, "local-session");
    expect(await port.get("poster", "r1")).toEqual(state); await port.submit(request);
    expect(getUserReview).toHaveBeenCalledWith({ sessionId: "local-session", artifactId: "poster", revisionId: "r1" });
    expect(submitUserReview).toHaveBeenCalledWith({ sessionId: "local-session", request });
  });
});
