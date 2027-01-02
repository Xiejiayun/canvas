import { describe, expect, it, vi } from "vitest";
import { createGenerationSubmissionRecovery, prepareGenerationSubmission, type RetainedGenerationRequest } from "./generation-submission-recovery";
import { createDiagramPrototype, type WorkspaceSnapshot } from "./model";
import type { PrototypeGenerationResult } from "./product-adapter";
import { submissionRecoveryScopeKey, type SubmissionRecoveryCheckpoint, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store";

const now = "2026-11-06T00:00:00.000Z", scope = { actorId: "owner", projectId: "project", boardId: "board" };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const images = [{ revisionId: "uploaded-original", name: "原参考.png", role: "reference" as const, mediaType: "image/png" as const, base64: png, width: 1, height: 1 }];
const pins = [{ label: "原作品", boardElementId: "original-element", artifactRevisionId: "original-revision" }];
const request: RetainedGenerationRequest = { prompt: "继续原需求及参考", scope: "generate-here", artifactKind: "diagram", placeholderId: "original-submission", anchor: { x: 444, y: 222 }, contextRevisionId: "original-context", selectedNodeIds: ["original-node"], artifactReferences: pins, referenceImages: images, imageReferences: [{ revisionId: "uploaded-original", name: "原参考.png", role: "reference" }] };
const draft = { prompt: request.prompt, images, artifactReferences: pins, outputChoice: "auto" };
const result: PrototypeGenerationResult = { boardId: "board", boardRevision: 8, contextRevisionId: "original-context", prototype: { ...createDiagramPrototype("generated", "Generated", { x: 444, y: 222 }), generationId: "original-generation", generationPlaceholderId: request.placeholderId, artifactRevisionId: "generated-revision", boardElementId: "generated-element" } };
const empty: WorkspaceSnapshot = { projectId: "project", boardId: "board", boardRevision: 7, contextRevisionId: "original-context", projectName: "Original canvas", intent: "Initial brief", prototypes: [], conversations: [] };

async function fixture() {
  const records = new Map<string, SubmissionRecoveryRecord>();
  const key = (scope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(scope), id]);
  let failPhase: SubmissionRecoveryCheckpoint["phase"] | undefined;
  const store: SubmissionRecoveryStore = {
    async prepare(input) { const record: SubmissionRecoveryRecord = { ...structuredClone(input), schemaVersion: 1, revision: 1, createdAt: now, updatedAt: now, checkpoint: { phase: "prepared" } }; records.set(key(input.scope, input.id), record); return structuredClone(record); },
    async read(scope, id) { return structuredClone(records.get(key(scope, id))); },
    async list(scope) { return { records: [...records.values()].filter(record => submissionRecoveryScopeKey(record.scope) === submissionRecoveryScopeKey(scope)), unreadable: 0 }; },
    async advance(scope, id, revision, checkpoint) {
      if (checkpoint.phase === failPhase) { failPhase = undefined; throw new Error("Controlled checkpoint write failure"); }
      const record = records.get(key(scope, id)); if (record?.revision !== revision) throw new Error("Stale checkpoint");
      const next = { ...record, revision: revision + 1, checkpoint: structuredClone(checkpoint) }; records.set(key(scope, id), next); return structuredClone(next);
    },
    async removeCompleted() { throw new Error("Do not delete retained inputs"); }, close() {},
  };
  await prepareGenerationSubmission(store, scope, request, draft);
  const generate = vi.fn<(scope: SubmissionRecoveryScope, request: RetainedGenerationRequest) => Promise<PrototypeGenerationResult>>(async () => structuredClone(result));
  const loadWorkspace = vi.fn<(scope: SubmissionRecoveryScope) => Promise<WorkspaceSnapshot>>(async () => structuredClone(empty));
  const authorize = vi.fn((current: SubmissionRecoveryScope) => { expect(current).toEqual(scope); });
  return { store, generate, loadWorkspace, authorize, failNext(phase: SubmissionRecoveryCheckpoint["phase"]) { failPhase = phase; } };
}

describe("ordinary Canvas retained generation", () => {
  it("keeps the exact original request after an uncertain response and only replays explicitly", async () => {
    const f = await fixture(); f.generate.mockRejectedValueOnce(new Error("Truncated response"));
    const runner = createGenerationSubmissionRecovery(f.store, f);
    const first = await runner.resume(scope, request.placeholderId);
    expect(first.record.checkpoint.phase).toBe("unconfirmed"); expect(first.error).toBe("Truncated response");
    expect(f.loadWorkspace).not.toHaveBeenCalled(); expect(f.generate).toHaveBeenCalledTimes(1);
    first.record.request.generation = { ...request, prompt: "Newer draft must not replace original" };
    const recovered = await runner.resume(scope, request.placeholderId);
    expect(recovered.record.checkpoint).toEqual({ phase: "completed", generationId: "original-generation" });
    expect(f.loadWorkspace).toHaveBeenCalledExactlyOnceWith(scope);
    expect(f.generate.mock.calls).toEqual([[scope, request], [scope, request]]); expect(recovered.record.draft).toEqual(draft);
  });

  it.each(["running", "interrupted", "failed"] as const)("opens a saved %s run without inference, preserving explicit saved-run controls", async status => {
    const f = await fixture(); f.generate.mockRejectedValueOnce(new Error("Receipt unavailable"));
    await createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId);
    const saved: WorkspaceSnapshot = { ...empty, prototypes: [{ ...result.prototype, id: request.placeholderId, generationRecovery: { intent: request.prompt, status, canResume: status !== "running", hasCheckpoint: true, createdAt: now }, generationWarnings: [{ code: "generation_provider_failed", message: "Still needs review" }] }] };
    f.loadWorkspace.mockResolvedValue(saved);
    const reopened = await createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId);
    expect(reopened.record.checkpoint).toEqual({ phase: "observing", generationId: "original-generation" });
    expect(reopened.snapshot).toEqual(saved); expect(f.generate).toHaveBeenCalledTimes(1);
    f.loadWorkspace.mockResolvedValue({ ...empty, contextRevisionId: "newer-board-context", prototypes: [result.prototype] });
    const completed = await createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId);
    expect(completed.record.checkpoint.phase).toBe("completed"); expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("finds a completed receipt after its local checkpoint write failed instead of regenerating", async () => {
    const f = await fixture(); f.failNext("completed");
    await expect(createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId)).rejects.toThrow("checkpoint write failure");
    f.loadWorkspace.mockResolvedValue({ ...empty, prototypes: [result.prototype] });
    const recovered = await createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId);
    expect(recovered.record.checkpoint.phase).toBe("completed"); expect(f.generate).toHaveBeenCalledTimes(1);
    f.loadWorkspace.mockResolvedValue(empty);
    await expect(createGenerationSubmissionRecovery(f.store, f).resume(scope, request.placeholderId)).rejects.toThrow("未重新生成");
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("does not replay if checking the original saved run fails or returns another board", async () => {
    const f = await fixture(); f.generate.mockRejectedValueOnce(new Error("Unconfirmed"));
    const runner = createGenerationSubmissionRecovery(f.store, f); await runner.resume(scope, request.placeholderId);
    f.loadWorkspace.mockRejectedValueOnce(new Error("Read unavailable"));
    await expect(runner.resume(scope, request.placeholderId)).rejects.toThrow("Read unavailable");
    f.loadWorkspace.mockResolvedValue({ ...empty, boardId: "another-board" });
    await expect(runner.resume(scope, request.placeholderId)).rejects.toThrow("另一画布");
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("rechecks current permission after the asynchronous saved-workspace read", async () => {
    const f = await fixture(); f.generate.mockRejectedValueOnce(new Error("Unconfirmed"));
    let allowed = true; const authorize = () => { if (!allowed) throw new Error("Permission changed"); };
    const runner = createGenerationSubmissionRecovery(f.store, { ...f, authorize }); await runner.resume(scope, request.placeholderId);
    f.loadWorkspace.mockImplementation(async () => { allowed = false; return empty; });
    await expect(runner.resume(scope, request.placeholderId)).rejects.toThrow("Permission changed"); expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("saves a completed receipt before waiting for access and checks permission again before delivery", async () => {
    const f = await fixture();
    let allowed = true;
    const runner = createGenerationSubmissionRecovery(f.store, {
      ...f,
      authorize() { if (!allowed) throw new Error("Permission changed"); },
      async waitForDelivery() {
        const saved = await f.store.read(scope, request.placeholderId);
        expect(saved?.checkpoint).toEqual({ phase: "completed", generationId: "original-generation" });
        allowed = false;
      },
    });
    await expect(runner.resume(scope, request.placeholderId)).rejects.toThrow("Permission changed");
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.loadWorkspace).not.toHaveBeenCalled();
  });

  it("shares an active request for duplicate activation and rejects changed request metadata", async () => {
    const f = await fixture(); let release!: (value: PrototypeGenerationResult) => void;
    f.generate.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const runner = createGenerationSubmissionRecovery(f.store, f), first = runner.resume(scope, request.placeholderId);
    expect(runner.resume(scope, request.placeholderId)).toBe(first);
    await vi.waitFor(() => expect(f.generate).toHaveBeenCalledTimes(1)); release(result); await first;
    await expect(prepareGenerationSubmission(f.store, scope, { ...request, imageReferences: [] }, draft)).rejects.toThrow("原图片");
    await expect(prepareGenerationSubmission(f.store, scope, { ...request, scope: "prototype" as "canvas" }, draft)).rejects.toThrow("范围");
  });
});
