import { describe, expect, it, vi } from "vitest";
import type { AppUserReviewRequest } from "@societas/editable-artifact-contracts";
import { createAppUserReviewHttpPort } from "./app-user-review-api";

const target = { projectId: "project", actorId: "owner", artifactId: "app", revisionId: "r1", contentHash: `sha256:${"a".repeat(64)}` };
const request: AppUserReviewRequest = { schemaVersion: 1, artifactId: "app", revisionId: "r1", sourceContentHash: "a".repeat(64), expectedReviewId: null, mutationId: "decision", decision: "ready", note: "Checked" };
const review = { schemaVersion: 1, artifactId: "app", revisionId: "r1", sourceContentHash: request.sourceContentHash, reviewId: "review-1", projectId: "project", actorId: "owner", actorDisplayName: "Owner", kind: "html", previousReviewId: null, decision: "ready", note: request.note, createdAt: "2026-11-05T00:00:00.000Z" };
const state = { schemaVersion: 1, artifactId: "app", revisionId: "r1", sourceContentHash: request.sourceContentHash, latest: review };

describe("saved App review transport", () => {
  it("normalizes a validated history hash and binds reads and writes to that exact source", async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => Response.json(init?.method === "POST" ? { schemaVersion: 1, review, replayed: false } : state));
    const port = createAppUserReviewHttpPort(target, fetcher);
    expect(await port.get("app", "r1")).toEqual(state); expect((await port.submit(request)).review).toEqual(review);
    expect(fetcher.mock.calls[0]).toEqual(["/api/projects/project/app-user-reviews?artifactId=app&revisionId=r1", { cache: "no-store" }]);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual(request);
    await expect(port.get("app", "r2")).rejects.toThrow(/不一致/u);
    await expect(port.submit({ ...request, sourceContentHash: "b".repeat(64) })).rejects.toThrow(/不一致/u);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects another account, source kind or accepted decision instead of displaying success", async () => {
    for (const patch of [{ actorId: "another" }, { projectId: "foreign" }, { revisionId: "r2" }, { sourceContentHash: "b".repeat(64) }, { kind: "poster" }, { decision: "withdrawn" }, { previousReviewId: "other" }, { note: "Different" }]) {
      const port = createAppUserReviewHttpPort(target, async () => Response.json({ schemaVersion: 1, review: { ...review, ...patch }, replayed: false }));
      await expect(port.submit(request)).rejects.toThrow();
    }
    for (const latest of [{ ...review, actorId: "another" }, { ...review, projectId: "foreign" }, { ...review, kind: "scene" }]) {
      await expect(createAppUserReviewHttpPort(target, async () => Response.json({ ...state, latest })).get("app", "r1")).rejects.toThrow();
    }
    await expect(createAppUserReviewHttpPort(target, async () => Response.json({ ...state, sourceContentHash: "b".repeat(64), latest: null })).get("app", "r1")).rejects.toThrow(/不一致/u);
  });
  it("preserves permission failures and never retries a submission silently", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ rejection: { code: "project_write_forbidden", message: "Permission revoked" } }, { status: 403 }));
    await expect(createAppUserReviewHttpPort(target, fetcher).submit(request)).rejects.toMatchObject({ status: 403, code: "project_write_forbidden" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(() => createAppUserReviewHttpPort({ ...target, contentHash: "invalid" })).toThrow();
  });
});
