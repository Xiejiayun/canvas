import assert from "node:assert/strict";
import test from "node:test";

import { loadCandidateArtifactStates } from "../src/candidate-artifact-state.js";
import type { SqlExecutor } from "../src/sql-client.js";

test("artifact candidate states are deduplicated, sorted, and locked for apply", async () => {
  const queries: Array<{ text: string; params: readonly unknown[] | undefined }> = [];
  const executor: SqlExecutor = {
    async query(text, params) {
      queries.push({ text, params });
      const artifactId = params?.[0];
      return {
        rows: artifactId === "artifact-a"
          ? [{ current_revision_id: "revision-a", content_hash: "hash-a" }]
          : [],
        rowCount: artifactId === "artifact-a" ? 1 : 0,
      };
    },
  };

  const states = await loadCandidateArtifactStates(executor, [
    { entityType: "artifact", entityId: "artifact-b", expectedRevisionId: "revision-b" },
    { entityType: "board", entityId: "board-1", expectedRevision: 1 },
    { entityType: "artifact", entityId: "artifact-a", expectedContentHash: "hash-a" },
    { entityType: "artifact", entityId: "artifact-a", expectedRevisionId: "revision-a" },
  ], true);

  assert.deepEqual(queries.map((query) => query.params?.[0]), ["artifact-a", "artifact-b"]);
  assert.ok(queries.every((query) => query.text.includes("FOR UPDATE OF a")));
  assert.deepEqual(states, [{
    entityType: "artifact",
    entityId: "artifact-a",
    revisionId: "revision-a",
    contentHash: "hash-a",
  }]);
});
