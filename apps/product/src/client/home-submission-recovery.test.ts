import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createHomeSubmissionRecovery, prepareHomeSubmission, type HomeSubmissionRequest } from "./home-submission-recovery";
import { createBlankPrototype, createDiagramPrototype, type WorkspaceSnapshot } from "./model";
import { ProductApiError, type PrototypeGenerationResult } from "./product-adapter";
import { localizeSubmissionError, localizeSubmissionErrorMessage } from "./submission-error-locale";
import { submissionRecoveryScopeKey, type SubmissionRecoveryCheckpoint, type SubmissionRecoveryRecord, type SubmissionRecoveryScope, type SubmissionRecoveryStore } from "./submission-recovery-store";
import { SubmissionRecoveryPanel } from "./SubmissionRecoveryPanel";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

const now = "2026-11-06T00:00:00.000Z";
const scope: SubmissionRecoveryScope = { actorId: "home-owner", projectId: "project-home" };
const request: HomeSubmissionRequest = {
  canvas: { canvasId: "canvas-porsche", title: "创建一个保时捷的3D模型", intent: "创建一个保时捷的3D模型" },
  generation: {
    prompt: "创建一个保时捷的3D模型",
    artifactKind: "scene",
    scope: "canvas",
    placeholderId: "placeholder-porsche",
    anchor: { x: 0, y: 0 },
    contextRevisionId: "context-1",
    selectedNodeIds: [],
  },
};
const draft = { prompt: request.canvas.intent, images: [], artifactReferences: [], outputChoice: "auto" };

async function createFixture() {
  const records = new Map<string, SubmissionRecoveryRecord>();
  const key = (targetScope: SubmissionRecoveryScope, id: string) => JSON.stringify([submissionRecoveryScopeKey(targetScope), id]);
  const store: SubmissionRecoveryStore = {
    async prepare(input) {
      const record: SubmissionRecoveryRecord = {
        ...structuredClone(input),
        schemaVersion: 1,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        checkpoint: { phase: "prepared" },
      };
      records.set(key(input.scope, input.id), record);
      return structuredClone(record);
    },
    async read(targetScope, id) {
      return structuredClone(records.get(key(targetScope, id)));
    },
    async list(targetScope) {
      return {
        records: [...records.values()]
          .filter(record => submissionRecoveryScopeKey(record.scope) === submissionRecoveryScopeKey(targetScope))
          .map(record => structuredClone(record)),
        unreadable: 0,
      };
    },
    async advance(targetScope, id, revision, checkpoint: SubmissionRecoveryCheckpoint) {
      const record = records.get(key(targetScope, id));
      if (record === undefined || record.revision !== revision) throw new Error("Stale checkpoint");
      const next: SubmissionRecoveryRecord = { ...record, revision: revision + 1, updatedAt: now, checkpoint: structuredClone(checkpoint) };
      records.set(key(targetScope, id), next);
      return structuredClone(next);
    },
    async removeCompleted() {
      throw new Error("removeCompleted should remain strict");
    },
    async dismiss(targetScope, id, revision) {
      const record = records.get(key(targetScope, id));
      if (record !== undefined && record.revision !== revision) throw new Error("Stale checkpoint");
      records.delete(key(targetScope, id));
    },
    close() {},
  };
  await prepareHomeSubmission(store, scope, request, draft);
  const emptySnapshot: WorkspaceSnapshot = {
    projectId: scope.projectId,
    boardId: request.canvas.canvasId,
    boardRevision: 1,
    contextRevisionId: request.generation.contextRevisionId,
    projectName: request.canvas.title,
    intent: request.canvas.intent,
    prototypes: [],
    conversations: [],
  };
  const completedResult: PrototypeGenerationResult = {
    boardId: request.canvas.canvasId,
    boardRevision: 2,
    contextRevisionId: request.generation.contextRevisionId,
    prototype: {
      ...createDiagramPrototype("generated-scene", "Porsche 3D", { x: 0, y: 0 }),
      generationId: "generation:porsche",
      generationPlaceholderId: request.generation.placeholderId,
      artifactRevisionId: "revision:porsche:1",
      boardElementId: "element:porsche",
    },
  };
  const createCanvas = vi.fn(async (input: HomeSubmissionRequest["canvas"]) => ({
    ...input,
    projectId: scope.projectId,
    prototypeCount: 0,
    createdAt: now,
    updatedAt: now,
  }));
  const loadWorkspace = vi.fn<NonNullable<Parameters<typeof createHomeSubmissionRecovery>[1]["loadWorkspace"]>>(async () => structuredClone(emptySnapshot));
  const generate = vi.fn(async () => structuredClone(completedResult));
  const authorize = vi.fn((current: SubmissionRecoveryScope) => {
    expect(current).toEqual(scope);
  });
  return { store, createCanvas, loadWorkspace, generate, authorize, emptySnapshot, completedResult };
}

describe("Home submission recovery handoff, dismiss and localization", () => {
  it("does not start a canvas POST if a session check interrupted local admission", async () => {
    const f = await createFixture();
    const runner = createHomeSubmissionRecovery(f.store, { ...f, canSubmit: () => false });
    const outcome = await runner.resume(scope, request.generation.placeholderId);
    expect(outcome.record.checkpoint.phase).toBe("unconfirmed");
    expect(outcome.record.checkpoint.canvasId).toBeUndefined();
    expect(f.createCanvas).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it("only reopens the confirmed generation and checks access again after reading it", async () => {
    const f = await createFixture();
    const id = request.generation.placeholderId;
    const runner = createHomeSubmissionRecovery(f.store, f);
    const { record } = await runner.resume(scope, id);
    expect(record.checkpoint.phase).toBe("completed");
    const saved = { ...f.emptySnapshot, prototypes: [f.completedResult.prototype] };
    const other = { ...f.completedResult.prototype, generationId: "other", generationPlaceholderId: "other" };
    f.loadWorkspace.mockResolvedValueOnce({ ...saved, prototypes: [other] });
    await expect(runner.resume(scope, id)).rejects.toThrow("未重新生成");
    f.loadWorkspace.mockResolvedValueOnce(saved);
    expect((await runner.resume(scope, id)).snapshot).toEqual(saved);
    f.loadWorkspace.mockImplementationOnce(async () => {
      f.authorize.mockImplementation(() => { throw new Error("Permission changed"); });
      return saved;
    });
    await expect(runner.resume(scope, id)).rejects.toThrow("Permission changed");
    expect(await f.store.read(scope, id)).toEqual(record);
    expect(f.createCanvas).toHaveBeenCalledTimes(1);
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("stores the received canvas before waiting and requires explicit generation after an interruption", async () => {
    const f = await createFixture();
    const id = request.generation.placeholderId;
    let allowed = true;
    f.createCanvas.mockImplementationOnce(async input => {
      allowed = false;
      return { ...input, projectId: scope.projectId, prototypeCount: 0, createdAt: now, updatedAt: now };
    });
    const runner = createHomeSubmissionRecovery(f.store, { ...f, canSubmit: () => allowed });
    const first = await runner.resume(scope, id);
    expect(first.record.checkpoint).toMatchObject({ canvasId: request.canvas.canvasId, phase: "unconfirmed" });
    expect(first.error).toContain("尚未发送");
    expect(f.generate).not.toHaveBeenCalled();
    allowed = true;
    const second = await runner.resume(scope, id);
    expect(second.record.checkpoint.phase).toBe("completed");
    expect(f.loadWorkspace).toHaveBeenCalledExactlyOnceWith(request.canvas.canvasId);
    expect(f.createCanvas).toHaveBeenCalledTimes(1);
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("persists the generation before waiting and rejects delivery after permission is lost", async () => {
    const f = await createFixture();
    const id = request.generation.placeholderId;
    let finished = false;
    f.generate.mockImplementationOnce(async () => { finished = true; return structuredClone(f.completedResult); });
    const runner = createHomeSubmissionRecovery(f.store, {
      ...f,
      async waitForDelivery() {
        if (!finished) return;
        expect((await f.store.read(scope, id))?.checkpoint).toMatchObject({ phase: "completed", generationId: "generation:porsche" });
        f.authorize.mockImplementation(() => { throw new Error("Permission changed"); });
      },
    });
    await expect(runner.resume(scope, id)).rejects.toThrow("Permission changed");
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.createCanvas).toHaveBeenCalledTimes(1);
  });

  it("hands off to Canvas and marks Home record completed when POST /generations fails after server admission", async () => {
    const f = await createFixture();
    const admittedFailure: WorkspaceSnapshot = {
      ...f.emptySnapshot,
      prototypes: [{
        ...createBlankPrototype(request.generation.placeholderId, "Saved run", { x: 0, y: 0 }),
        status: "interrupted",
        generationId: "generation:porsche",
        generationPlaceholderId: request.generation.placeholderId,
        generationLabel: "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
        generationRecovery: {
          intent: request.canvas.intent,
          status: "failed",
          canResume: true,
          hasCheckpoint: true,
          hasNativeDraft: true,
          createdAt: now,
        },
      }],
    };
    f.generate.mockRejectedValueOnce(new ProductApiError(
      "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
      502,
      "generation_native_resource_unavailable",
    ));
    f.loadWorkspace.mockResolvedValueOnce(admittedFailure);

    const runner = createHomeSubmissionRecovery(f.store, f);
    const outcome = await runner.resume(scope, request.generation.placeholderId);

    expect(f.createCanvas).toHaveBeenCalledTimes(1);
    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.loadWorkspace).toHaveBeenCalledExactlyOnceWith(request.canvas.canvasId);
    expect(outcome.error).toBeUndefined();
    expect(outcome.record.checkpoint).toEqual({
      canvasId: request.canvas.canvasId,
      generationId: "generation:porsche",
      phase: "completed",
      message: undefined,
    });
    expect(outcome.snapshot).toEqual(admittedFailure);

    const entered = workspaceReducer(createInitialWorkspaceState(), {
      type: "enterWorkspace",
      placeholderId: request.generation.placeholderId,
      anchor: request.generation.anchor,
      kind: "scene",
    });
    const observed = workspaceReducer(entered, {
      type: "homeSubmissionObserved",
      placeholderId: request.generation.placeholderId,
      snapshot: outcome.snapshot!,
    });
    expect(observed.busyGenerationIds).toEqual([]);
    expect(observed.prototypes[0]?.generationRecovery).toMatchObject({
      status: "failed",
      canResume: true,
      hasNativeDraft: true,
    });
  });

  it("treats catalog counts as hints and only retires the original Home request after matching its receipt", async () => {
    const fixture = await createFixture();
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const session = { ...request.canvas, projectId: scope.projectId, prototypeCount: 1, createdAt: now, updatedAt: now };
    const record = await fixture.store.advance(scope, request.generation.placeholderId, 1, { phase: "unconfirmed", canvasId: session.canvasId });
    expect(await runner.reconcile(record, { ...session, prototypeCount: 0 })).toBe(false);
    expect(await runner.reconcile(record, { ...session, canvasId: "different" })).toBe(false);
    expect(await runner.reconcile(record, { ...session, projectId: "different" })).toBe(false);
    expect(fixture.loadWorkspace).not.toHaveBeenCalled();

    const original = fixture.completedResult.prototype;
    fixture.loadWorkspace.mockResolvedValueOnce({ ...fixture.emptySnapshot, prototypes: [{ ...original, generationId: "another-run", generationPlaceholderId: "another-request" }] });
    expect(await runner.reconcile(record, session)).toBe(false);
    for (const error of [new ProductApiError("Unavailable", 503, "unavailable"), new ProductApiError("Not found", 404, "workspace_not_found")]) {
      fixture.loadWorkspace.mockRejectedValueOnce(error);
      expect(await runner.reconcile(record, session)).toBe(false);
    }
    expect(await fixture.store.read(scope, record.id)).toEqual(record);

    fixture.loadWorkspace.mockResolvedValueOnce({ ...fixture.emptySnapshot, prototypes: [original] });
    expect(await runner.reconcile(record, session)).toBe(true);
    expect((await fixture.store.read(scope, record.id))?.checkpoint).toMatchObject({ phase: "completed", generationId: original.generationId });
    expect(fixture.createCanvas).not.toHaveBeenCalled();
    expect(fixture.generate).not.toHaveBeenCalled();
  });

  it("checks a retained revision only once while two catalog refreshes overlap", async () => {
    const fixture = await createFixture();
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const record = await fixture.store.advance(scope, request.generation.placeholderId, 1, { phase: "unconfirmed", canvasId: request.canvas.canvasId });
    const session = { ...request.canvas, projectId: scope.projectId, prototypeCount: 1, createdAt: now, updatedAt: now };
    fixture.loadWorkspace.mockResolvedValue({ ...fixture.emptySnapshot, prototypes: [fixture.completedResult.prototype] });
    const results = await Promise.all([runner.reconcile(record, session), runner.reconcile(record, session)]);
    expect(results).toEqual([true, false]);
    expect(fixture.loadWorkspace).toHaveBeenCalledTimes(1);
    expect((await fixture.store.read(scope, record.id))?.revision).toBe(record.revision + 1);
  });

  it("lets a manual retry open the saved result when a background match arrives concurrently", async () => {
    const fixture = await createFixture();
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const record = await fixture.store.advance(scope, request.generation.placeholderId, 1, { phase: "unconfirmed", canvasId: request.canvas.canvasId });
    const session = { ...request.canvas, projectId: scope.projectId, prototypeCount: 1, createdAt: now, updatedAt: now };
    const snapshot = { ...fixture.emptySnapshot, prototypes: [fixture.completedResult.prototype] };
    fixture.loadWorkspace.mockResolvedValue(snapshot);
    const [reconciled, opened] = await Promise.all([runner.reconcile(record, session), runner.resume(scope, record.id)]);
    expect(reconciled).toBe(false);
    expect(opened.snapshot).toEqual(snapshot);
    expect(opened.record.checkpoint.phase).toBe("completed");
    expect(fixture.generate).not.toHaveBeenCalled();
  });

  it.each(["retry", "dismiss"])("ignores a background Home match that arrives after %s finishes", async action => {
    const fixture = await createFixture();
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const record = await fixture.store.advance(scope, request.generation.placeholderId, 1, { phase: "unconfirmed", canvasId: request.canvas.canvasId });
    const session = { ...request.canvas, projectId: scope.projectId, prototypeCount: 1, createdAt: now, updatedAt: now };
    const snapshot = { ...fixture.emptySnapshot, prototypes: [fixture.completedResult.prototype] };
    let release!: (snapshot: WorkspaceSnapshot) => void;
    fixture.loadWorkspace.mockReturnValueOnce(new Promise(resolve => { release = resolve; })).mockResolvedValue(snapshot);
    const pending = runner.reconcile(record, session);
    expect(fixture.loadWorkspace).toHaveBeenCalledTimes(1);
    if (action === "retry") {
      const opened = await runner.resume(scope, record.id);
      expect(opened.record.checkpoint.phase).toBe("completed");
    } else {
      await fixture.store.dismiss!(scope, record.id, record.revision);
    }
    const current = await fixture.store.read(scope, record.id);
    const advance = vi.spyOn(fixture.store, "advance");
    release(snapshot);
    expect(await pending).toBe(false);
    expect(advance).not.toHaveBeenCalled();
    expect(await fixture.store.read(scope, record.id)).toEqual(current);
    expect(fixture.generate).not.toHaveBeenCalled();
  });

  it("rechecks permission before confirming a background Home match", async () => {
    const fixture = await createFixture();
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const record = await fixture.store.advance(scope, request.generation.placeholderId, 1, { phase: "unconfirmed", canvasId: request.canvas.canvasId });
    fixture.loadWorkspace.mockImplementationOnce(async () => {
      fixture.authorize.mockImplementation(() => { throw new Error("Permission changed"); });
      return { ...fixture.emptySnapshot, prototypes: [fixture.completedResult.prototype] };
    });
    const session = { ...request.canvas, projectId: scope.projectId, prototypeCount: 0, createdAt: now, updatedAt: now, generationActivity: { running: 1, interrupted: 0, failed: 0 } };
    await expect(runner.reconcile(record, session)).rejects.toThrow("Permission changed");
    expect(await fixture.store.read(scope, record.id)).toEqual(record);
    expect(fixture.generate).not.toHaveBeenCalled();
  });

  it("opens an already-admitted server run on retry without re-POSTing /generations", async () => {
    const f = await createFixture();
    await f.store.advance(scope, request.generation.placeholderId, 1, {
      canvasId: request.canvas.canvasId,
      phase: "unconfirmed",
      message: "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
    });
    const savedSnapshot: WorkspaceSnapshot = {
      ...f.emptySnapshot,
      prototypes: [{
        ...createBlankPrototype(request.generation.placeholderId, "Saved run", { x: 0, y: 0 }),
        status: "interrupted",
        generationId: "generation:porsche",
        generationPlaceholderId: request.generation.placeholderId,
        generationRecovery: {
          intent: request.canvas.intent,
          status: "failed",
          canResume: true,
          hasCheckpoint: true,
          createdAt: now,
        },
      }],
    };
    f.loadWorkspace.mockResolvedValueOnce(savedSnapshot);

    const runner = createHomeSubmissionRecovery(f.store, f);
    const outcome = await runner.resume(scope, request.generation.placeholderId);

    expect(f.createCanvas).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.loadWorkspace).toHaveBeenCalledExactlyOnceWith(request.canvas.canvasId);
    expect(outcome.record.checkpoint).toEqual({
      canvasId: request.canvas.canvasId,
      generationId: "generation:porsche",
      phase: "completed",
      message: undefined,
    });
    expect(outcome.snapshot).toEqual(savedSnapshot);
  });

  it("does not resend a Home generation while its original receipt cannot be checked", async () => {
    const fixture = await createFixture();
    const id = request.generation.placeholderId;
    fixture.generate.mockRejectedValueOnce(new Error("原生成回执不完整。"));
    fixture.loadWorkspace.mockRejectedValueOnce(new Error("画布读取失败。"));
    const first = await createHomeSubmissionRecovery(fixture.store, fixture).resume(scope, id);
    expect(first.error).toBe("原生成回执不完整。");
    expect(first.record.checkpoint).toMatchObject({ canvasId: request.canvas.canvasId, phase: "unconfirmed" });

    for (const error of [new ProductApiError("画布暂时不可用。", 503, "workspace_unavailable"), new TypeError("Failed to fetch"), new SyntaxError("Invalid response")]) {
      fixture.loadWorkspace.mockRejectedValueOnce(error);
      const retry = await createHomeSubmissionRecovery(fixture.store, fixture).resume(scope, id);
      expect(fixture.generate).toHaveBeenCalledTimes(1);
      expect(retry.error).toContain("未重新发送");
      expect(retry.record.checkpoint).toEqual({ canvasId: request.canvas.canvasId, phase: "unconfirmed", message: retry.error });
      expect(await fixture.store.read(scope, id)).toEqual(retry.record);
      expect(retry.record.request).toEqual(first.record.request);
    }

    const snapshot = { ...fixture.emptySnapshot, prototypes: [fixture.completedResult.prototype] };
    fixture.loadWorkspace.mockResolvedValueOnce(snapshot);
    const recovered = await createHomeSubmissionRecovery(fixture.store, fixture).resume(scope, id);
    expect(recovered.snapshot).toEqual(snapshot);
    expect(recovered.record.checkpoint).toMatchObject({ phase: "completed", generationId: fixture.completedResult.prototype.generationId });
    expect(fixture.createCanvas).toHaveBeenCalledTimes(1);
    expect(fixture.generate).toHaveBeenCalledTimes(1);
  });

  it("does not interpret a missing workspace reader as an empty workspace", async () => {
    const { store, createCanvas, generate, authorize } = await createFixture();
    const id = request.generation.placeholderId;
    await store.advance(scope, id, 1, { phase: "unconfirmed", canvasId: request.canvas.canvasId });
    const outcome = await createHomeSubmissionRecovery(store, { createCanvas, generate, authorize }).resume(scope, id);
    expect(outcome.error).toContain("未重新发送");
    expect(outcome.record.checkpoint.phase).toBe("unconfirmed");
    expect(createCanvas).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps a known generation receipt read-only when a snapshot temporarily omits it", async () => {
    const fixture = await createFixture();
    const id = request.generation.placeholderId;
    const generationId = fixture.completedResult.prototype.generationId;
    await fixture.store.advance(scope, id, 1, { canvasId: request.canvas.canvasId, phase: "observing", generationId });
    const runner = createHomeSubmissionRecovery(fixture.store, fixture);
    const missing = await runner.resume(scope, id);
    expect(fixture.generate).not.toHaveBeenCalled();
    expect(missing.error).toContain("已接收");
    expect(missing.record.checkpoint).toMatchObject({ phase: "unconfirmed", generationId });
    const snapshot = { ...fixture.emptySnapshot, prototypes: [{ ...fixture.completedResult.prototype, generationPlaceholderId: undefined }] };
    fixture.loadWorkspace.mockResolvedValueOnce(snapshot);
    expect((await runner.resume(scope, id)).snapshot).toEqual(snapshot);
    expect(fixture.generate).not.toHaveBeenCalled();
    expect(fixture.createCanvas).not.toHaveBeenCalled();
  });

  it("keeps phase unconfirmed and replays POST /generations when failure occurred before server admission", async () => {
    const f = await createFixture();
    f.generate.mockRejectedValueOnce(new ProductApiError("生成服务暂时不可用，原提交仍保留。", 503, "controlled_unavailable"));

    const runner = createHomeSubmissionRecovery(f.store, f);
    const first = await runner.resume(scope, request.generation.placeholderId);

    expect(first.record.checkpoint).toEqual({
      canvasId: request.canvas.canvasId,
      phase: "unconfirmed",
      message: "生成服务暂时不可用，原提交仍保留。",
    });
    expect(first.error).toBe("生成服务暂时不可用，原提交仍保留。");

    const second = await runner.resume(scope, request.generation.placeholderId);
    expect(f.loadWorkspace).toHaveBeenCalledTimes(2);
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(f.generate).toHaveBeenLastCalledWith(request.canvas.canvasId, request.generation);
    expect(second.record.checkpoint.phase).toBe("completed");
    expect(second.result).toEqual(f.completedResult);
  });

  it("automatically dismisses a stale Home record when the target canvas was deleted on the server", async () => {
    const f = await createFixture();
    await f.store.advance(scope, request.generation.placeholderId, 1, {
      canvasId: request.canvas.canvasId,
      phase: "unconfirmed",
    });
    f.loadWorkspace.mockRejectedValueOnce(new ProductApiError(
      "This canvas was deleted. Create a new canvas to generate again.",
      409,
      "canvas_deleted",
    ));

    const runner = createHomeSubmissionRecovery(f.store, f);
    const outcome = await runner.resume(scope, request.generation.placeholderId);

    expect(outcome.dismissed).toBe(true);
    expect(outcome.error).toBe("原画布已被删除，请新建画布后重新生成。");
    expect(f.generate).not.toHaveBeenCalled();
    expect(await f.store.read(scope, request.generation.placeholderId)).toBeUndefined();
  });

  it("renders Chinese localized failure messages and the 放弃此记录 button while preserving custom fixture strings", () => {
    expect(localizeSubmissionError(
      new ProductApiError(
        "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
        502,
        "generation_native_resource_unavailable",
      ),
      "fallback",
    )).toBe("原生 3D/海报资源暂存凭证已失效或存储暂不可用，请重试或重新发起创建。");

    expect(localizeSubmissionError(
      new ProductApiError("Controlled failure before generation admission", 503, "admission_unavailable"),
      "fallback",
    )).toBe("Controlled failure before generation admission");

    expect(localizeSubmissionErrorMessage("This task is still running. Its saved progress will remain available."))
      .toBe("该生成任务仍在运行中，打开画布即可查看实时进度。");
    for (const message of ["Failed to fetch", "NetworkError when attempting to fetch resource."]) {
      expect(localizeSubmissionErrorMessage(message)).toBe("暂时无法连接服务，请检查网络后重试。");
    }
    expect(localizeSubmissionErrorMessage("Failed to fetch the original version")).toBe("Failed to fetch the original version");

    const record: SubmissionRecoveryRecord = {
      schemaVersion: 1,
      id: request.generation.placeholderId,
      scope,
      entry: "home",
      request: { canvas: request.canvas, generation: request.generation },
      draft,
      revision: 2,
      createdAt: now,
      updatedAt: now,
      checkpoint: {
        canvasId: request.canvas.canvasId,
        phase: "unconfirmed",
        message: "The native resource could not be stored or read with its authorized binding. Retry when resource storage is available; expired uploads require creating the resource again.",
      },
    };
    const dismissed: string[] = [];
    const markup = renderToStaticMarkup(createElement(SubmissionRecoveryPanel, {
      records: [record],
      runningIds: [],
      waitingIds: [],
      onRetry() {},
      onDismiss: item => dismissed.push(item.id),
      onRefresh() {},
    }));
    expect(markup).toContain("原生 3D/海报资源暂存凭证已失效或存储暂不可用，请重试或重新发起创建。");
    expect(markup).not.toContain("The native resource could not be stored");
    expect(markup).toContain("继续原提交");
    expect(markup).toContain("放弃此记录");
  });
});
