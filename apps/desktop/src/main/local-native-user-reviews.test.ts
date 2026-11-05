import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";
import type { NativeUserReviewRequest, SceneArtifactDocument } from "@societas/editable-artifact-contracts";
import { LocalSessionStore } from "./local-session-store.js";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const snapshot = (projectId = "project-a") => ({ projectId, projectName: "Review fixture", intent: "", prototypes: [] as unknown[], conversations: [] as unknown[] });
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-user-review-")), path = join(directory, "canvas.sqlite3"), holder = { store: new LocalSessionStore(path) };
  cleanups.push(() => { holder.store.close(); rmSync(directory, { recursive: true, force: true }); });
  holder.store.save({ sessionId: "a", snapshot: snapshot() });
  holder.store.save({ sessionId: "b", snapshot: snapshot("project-b") });
  const now = "2026-11-04T00:00:00.000Z";
  const document: SceneArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "scene-a", name: "Review fixture", createdAt: now, updatedAt: now, content: createEmptyDocument() };
  const created = await holder.store.nativeArtifacts.mutate({ sessionId: "a", mutation: { operation: "create", mutationId: randomUUID(), clientTimestamp: now,
    document, resources: [], placement: { placementId: "p1", x: 0, y: 0, width: 640, height: 480 } } });
  const request: NativeUserReviewRequest = { schemaVersion: 1, artifactId: "scene-a", revisionId: created.revision!.revisionId, sourceContentHash: created.revision!.contentHash,
    mutationId: randomUUID(), expectedReviewId: null, decision: "ready", note: "" };
  return { path, holder, created, request, get store() { return holder.store; },
    read(sessionId = "a", revisionId = request.revisionId) { return holder.store.nativeUserReviews.get({ sessionId, artifactId: request.artifactId, revisionId }); },
    submit(change: Partial<NativeUserReviewRequest> = {}) { return holder.store.nativeUserReviews.submit({ sessionId: "a", request: { ...request, ...change } }); },
    reopen() { holder.store.close(); holder.store = new LocalSessionStore(path); },
  };
}

describe("personal native review on the local device", () => {
  it("persists a decision through restart and exact retry without modifying the artifact or sync outbox", async () => {
    const f = await fixture(), before = f.store.read("a"), outbox = f.store.pendingSync({ includeBlocked: true });
    expect(f.read().latest).toBeNull();
    const accepted = f.submit();
    expect(accepted.review).toMatchObject({ actorId: "desktop:local", actorDisplayName: "本机用户", decision: "ready", sourceContentHash: f.request.sourceContentHash, previousReviewId: null });
    expect(accepted.replayed).toBe(false);
    expect(f.store.read("a")).toEqual(before); expect(f.store.pendingSync({ includeBlocked: true })).toEqual(outbox);
    f.reopen();
    expect(f.read().latest).toEqual(accepted.review);
    expect(f.submit()).toEqual({ ...accepted, replayed: true });
  });
  it("keeps prior decisions, rejects stale edits and starts a new saved revision without acceptance", async () => {
    const f = await fixture(), first = f.submit(), revisedRequest = { mutationId: randomUUID(), expectedReviewId: first.review.reviewId, decision: "needs_changes" as const, note: "Adjust the entrance" };
    const change = f.submit(revisedRequest);
    expect(() => f.submit({ mutationId: randomUUID() })).toThrow(/另一窗口/u);
    expect(() => f.submit({ ...revisedRequest, note: "Different retry" })).toThrow(/另一项/u);
    const withdrawn = f.submit({ mutationId: randomUUID(), expectedReviewId: change.review.reviewId, decision: "withdrawn" });
    expect(f.read().latest).toEqual(withdrawn.review);
    expect(f.submit()).toEqual({ ...first, replayed: true });
    expect(f.read().latest).toEqual(withdrawn.review);
    const next = await f.store.nativeArtifacts.mutate({ sessionId: "a", mutation: { operation: "save", mutationId: randomUUID(), clientTimestamp: new Date().toISOString(),
      target: { placementId: "p1", artifactId: "scene-a", revisionId: f.request.revisionId, elementRevision: f.created.placement!.elementRevision },
      expectedHeadRevisionId: f.request.revisionId, document: { ...f.created.revision!.document, name: "Revised" }, resources: [] } });
    expect(f.read("a", next.revision!.revisionId).latest).toBeNull();
    f.reopen(); expect(f.read().latest).toEqual(withdrawn.review);
    const db = new DatabaseSync(f.path);
    try { expect(db.prepare("SELECT count(*) AS count FROM desktop_native_user_review").get()).toMatchObject({ count: 3 }); } finally { db.close(); }
  });
  it("rejects wrong content, foreign projects, forged actors/timestamps and invalid decisions without writes", async () => {
    const f = await fixture();
    expect(() => f.submit({ sourceContentHash: "f".repeat(64) })).toThrow(/准确/u);
    expect(() => f.read("b")).toThrow(/不存在/u);
    expect(() => f.submit({ decision: "needs_changes", note: "  " })).toThrow(/explain/u);
    expect(() => f.submit({ decision: "withdrawn" })).toThrow(/撤回/u);
    expect(() => f.store.nativeUserReviews.submit({ sessionId: "a", actorId: "cloud-user", request: f.request })).toThrow(/多余/u);
    expect(() => f.store.nativeUserReviews.submit({ sessionId: "a", request: { ...f.request, createdAt: new Date().toISOString() } })).toThrow(/unexpected/u);
    expect(f.read().latest).toBeNull();
  });
  it("separates signed-in local reviewers from offline decisions without assigning a Google identity", async () => {
    const f = await fixture(), offline = f.submit();
    f.store.setActiveAccount("account-a");
    expect(f.read().latest).toBeNull();
    const signedIn = f.submit();
    expect(signedIn.review.actorId).toMatch(/^desktop:account:[a-f0-9]{64}$/u);
    expect(signedIn.review.actorDisplayName).toBe("本机用户");
    f.store.setActiveAccount("account-b");
    expect(() => f.read()).toThrow(/另一账号/u); expect(() => f.submit()).toThrow(/另一账号/u);
    f.store.setActiveAccount(undefined);
    expect(f.read().latest).toEqual(offline.review);
    f.store.setActiveAccount("account-a"); expect(f.read().latest).toEqual(signedIn.review);
    f.reopen(); expect(f.read().latest).toEqual(offline.review);
  });
  it("rolls back failed inserts and rechecks archived workspaces on a retry", async () => {
    const f = await fixture(), db = new DatabaseSync(f.path);
    try {
      db.exec("CREATE TRIGGER fail_review BEFORE INSERT ON desktop_native_user_review BEGIN SELECT RAISE(ABORT, 'injected disk failure'); END;");
      expect(() => f.submit()).toThrow(/injected disk failure/u);
      expect(f.read().latest).toBeNull(); db.exec("DROP TRIGGER fail_review;");
      const accepted = f.submit(); expect(f.read().latest).toEqual(accepted.review);
      db.prepare("UPDATE desktop_session SET archived_at=? WHERE session_id='a'").run(new Date().toISOString());
      expect(() => f.submit()).toThrow(/已归档/u);
    } finally { db.close(); }
  });
  it("upgrades a version-4 database without rewriting saved native content", async () => {
    const f = await fixture(), before = f.store.read("a"); f.store.close();
    const db = new DatabaseSync(f.path);
    try { db.exec("DROP TABLE desktop_generation_receipt; DROP TABLE desktop_native_user_review; PRAGMA user_version=4;"); } finally { db.close(); }
    f.holder.store = new LocalSessionStore(f.path);
    expect(f.store.read("a")).toEqual(before); expect(f.read().latest).toBeNull(); expect(f.submit().review.decision).toBe("ready");
  });
});
