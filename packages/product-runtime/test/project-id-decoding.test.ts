import assert from "node:assert/strict";
import { test } from "node:test";

import { createAppUserReviewHandler } from "../src/app-user-review-handler.js";
import { createArtifactMutationHandler } from "../src/artifact-mutation-handler.js";
import { createBoardHistoryHandler } from "../src/board-history-handler.js";
import { createNativeUserReviewHandler } from "../src/native-user-review-handler.js";
import { createPlacementMutationHandler } from "../src/placement-mutation-handler.js";

const PROJECT_ID = "project:550e8400-e29b-41d4-a716-446655440000";
const BOARD_ID = "board:550e8400-e29b-41d4-a716-446655440001";
const ENCODED_PROJECT_ID = encodeURIComponent(PROJECT_ID);
const ENCODED_BOARD_ID = encodeURIComponent(BOARD_ID);

test("all five project handlers accept both percent-encoded and raw project:<uuid> path segments", async () => {
  const context = {
    tenantId: "tenant-1",
    projectId: PROJECT_ID,
    boardId: BOARD_ID,
    actorId: "actor-1",
    actorType: "human" as const,
  };
  const reviewActor = {
    tenantId: "tenant-1",
    projectId: PROJECT_ID,
    actorId: "actor-1",
    displayName: "Alice",
    interactive: true,
  };

  for (const segment of [ENCODED_PROJECT_ID, PROJECT_ID]) {
    // 1. Artifact mutation handler (GET returns 405 once projectId matches; mismatched projectId returns 404).
    const artifactRes = await createArtifactMutationHandler({
      async mutate() { throw new Error("not expected"); },
    }, context)({
      method: "GET",
      path: `/api/projects/${segment}/artifact-mutations?boardId=${ENCODED_BOARD_ID}`,
    });
    assert.equal(artifactRes.statusCode, 405, `artifact-mutation should accept ${segment}`);

    // 2. Placement mutation handler.
    const placementRes = await createPlacementMutationHandler({
      async mutate() { throw new Error("not expected"); },
    }, context)({
      method: "GET",
      path: `/api/projects/${segment}/placement-mutations?boardId=${ENCODED_BOARD_ID}`,
    });
    assert.equal(placementRes.statusCode, 405, `placement-mutation should accept ${segment}`);

    // 3. Board history handler.
    const historyRes = await createBoardHistoryHandler({
      async list() {
        return {
          schemaVersion: 1,
          boardId: BOARD_ID,
          entries: [],
          hasMore: false,
        } as never;
      },
      async mutate() { throw new Error("not expected"); },
    }, context)({
      method: "GET",
      path: `/api/projects/${segment}/board-history?boardId=${ENCODED_BOARD_ID}`,
    });
    assert.equal(historyRes.statusCode, 200, `board-history should accept ${segment}`);

    // 4. App user review handler.
    const appReviewRes = await createAppUserReviewHandler({
      async get() { return { schemaVersion: 1, review: null } as never; },
      async submit() { throw new Error("not expected"); },
    }, reviewActor)({
      method: "GET",
      path: `/api/projects/${segment}/app-user-reviews?artifactId=art-1&revisionId=rev-1`,
    });
    assert.equal(appReviewRes.statusCode, 200, `app-user-reviews should accept ${segment}`);

    // 5. Native user review handler.
    const nativeReviewRes = await createNativeUserReviewHandler({
      async get() { return { schemaVersion: 1, review: null } as never; },
      async submit() { throw new Error("not expected"); },
    }, reviewActor)({
      method: "GET",
      path: `/api/projects/${segment}/native-user-reviews?artifactId=art-1&revisionId=rev-1`,
    });
    assert.equal(nativeReviewRes.statusCode, 200, `native-user-reviews should accept ${segment}`);
  }
});
