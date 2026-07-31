import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decodeCandidatePreviewRequest,
  handleCandidatePreviewRequest,
  type CandidatePreviewResult,
} from "../src/index.js";

const PATH = "/api/boards/board-1/candidate-sets/set-1/preview";

function result(): CandidatePreviewResult {
  return {
    candidateSet: {
      id: "set-1",
      taskId: "task-1",
      baseSnapshotId: "snapshot-0",
      baseBoardSequence: 0,
      visibility: "private",
      completeness: "complete",
      previewModeHint: "overlay",
      state: "ready",
      revisionIds: [],
    },
    revisions: [],
    preview: {
      candidateSetId: "set-1",
      baseBoardSequence: 0,
      currentBoardSequence: 0,
      verdict: "clean",
      drifts: [],
    },
    artifactDiffs: [],
  };
}

test("decodes only the frozen GET preview route", () => {
  assert.deepEqual(decodeCandidatePreviewRequest({ method: "GET", path: PATH }), {
    boardId: "board-1",
    candidateSetId: "set-1",
  });
  assert.deepEqual(decodeCandidatePreviewRequest({
    method: "GET",
    path: "/api/boards/board%3Ademo/candidate-sets/candidate-set%3Atask%3A1/preview",
  }), {
    boardId: "board:demo",
    candidateSetId: "candidate-set:task:1",
  });
  for (const request of [
    { method: "POST", path: PATH },
    { method: "GET", path: `${PATH}?x=1` },
    { method: "GET", path: PATH, body: {} },
    { method: "GET", path: PATH, query: {} },
  ]) {
    assert.throws(() => decodeCandidatePreviewRequest(request));
  }
});

test("uses only the trusted requester and returns a defensive 200 body", async () => {
  const durable = result();
  const calls: unknown[][] = [];
  const response = await handleCandidatePreviewRequest(
    { method: "GET", path: PATH },
    {
      facade: {
        async previewCandidateSet(...args) {
          calls.push(args);
          return durable;
        },
      },
      depsFor: () => ({ requesterActorId: "agent-1" }),
    },
  );
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls, [["board-1", "set-1", "agent-1"]]);
  response.body.candidateSet.state = "applied";
  assert.equal(durable.candidateSet.state, "ready");
});

test("maps transport errors to 400, facade rejections to 422, and unknown errors through", async () => {
  const ports = {
    facade: { previewCandidateSet: async () => result() },
    depsFor: () => ({ requesterActorId: "agent-1" }),
  };
  assert.equal((await handleCandidatePreviewRequest({ method: "POST", path: PATH }, ports)).statusCode, 400);

  const rejected = await handleCandidatePreviewRequest(
    { method: "GET", path: PATH },
    {
      ...ports,
      facade: {
        async previewCandidateSet() {
          throw Object.assign(new Error("missing"), {
            rejection: { code: "candidate_set_not_found", message: "missing" },
          });
        },
      },
    },
  );
  assert.equal(rejected.statusCode, 422);

  await assert.rejects(() =>
    handleCandidatePreviewRequest(
      { method: "GET", path: PATH },
      { ...ports, facade: { previewCandidateSet: async () => { throw new Error("boom"); } } },
    ),
  );
});
