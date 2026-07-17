import assert from "node:assert/strict";
import { test } from "node:test";

import { generateDemoPrototype } from "@societas/prototype-artifacts";

import {
  PostgresPrototypeArtifactStore,
  PrototypeArtifactStoreError,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const NOW = "2026-07-17T00:00:00.000Z";

function records(kind: "mobile" | "architecture", suffix = "1") {
  const artifactId = `prototype-${suffix}`;
  const revisionId = `prototype-revision-${suffix}`;
  const document = generateDemoPrototype({ kind, prototypeId: artifactId, intent: `Intent ${suffix}`, now: NOW });
  return {
    artifact: {
      artifactId,
      projectId: "project-demo",
      kind: document.kind,
      currentRevisionId: revisionId,
      createdBy: "human-demo",
      createdAt: NOW,
    },
    revision: {
      revisionId,
      artifactId,
      projectId: "project-demo",
      revisionNumber: 1,
      status: "draft" as const,
      document,
      contentHash: `hash-${suffix}`,
      createdBy: "human-demo",
      createdAt: NOW,
    },
  };
}

export function registerPrototypeArtifactContracts(harness: PostgresContractHarness): void {
  test("[PA01] saves, replays, lists, and recovers a structured prototype revision", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const input = records("mobile");
      await store.saveArtifactRevision(input.artifact, input.revision);
      await store.saveArtifactRevision(input.artifact, input.revision);

      assert.deepEqual(await store.getArtifact(input.artifact.artifactId), input.artifact);
      assert.deepEqual(await store.getRevision(input.revision.revisionId), input.revision);
      assert.deepEqual(await store.listArtifactRevisions(input.artifact.artifactId), [input.revision]);
      assert.deepEqual(await store.listProjectArtifacts("project-demo"), [input.artifact]);

      const recovered = new PostgresPrototypeArtifactStore(database.client);
      assert.deepEqual(await recovered.getRevision(input.revision.revisionId), input.revision);
    });
  });

  test("[PA02] keeps a draft atomically and rejects cross-artifact keep", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const input = records("architecture");
      await store.saveArtifactRevision(input.artifact, input.revision);

      assert.equal((await store.markRevisionKept(input.artifact.artifactId, input.revision.revisionId)).status, "kept");
      assert.equal((await store.getRevision(input.revision.revisionId))?.status, "kept");
      await assert.rejects(
        store.markRevisionKept("other-artifact", input.revision.revisionId),
        (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "missing_record",
      );
    });
  });

  test("[PA03] rejects conflicting revision replays and missing parent revisions", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const input = records("mobile");
      await store.saveArtifactRevision(input.artifact, input.revision);
      await assert.rejects(
        store.saveArtifactRevision(input.artifact, { ...input.revision, contentHash: "different-hash" }),
        (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "conflicting_record",
      );

      const next = records("mobile", "2");
      await assert.rejects(
        store.saveArtifactRevision(next.artifact, { ...next.revision, revisionNumber: 2, parentRevisionId: "missing-parent" }),
        (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "missing_record",
      );
    });
  });

  test("[PA04] discards only Draft revisions and hides the artifact from project lists", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const draft = records("mobile", "discard");
      await store.saveArtifactRevision(draft.artifact, draft.revision);
      const deletedAt = "2026-07-17T00:10:00.000Z";
      assert.equal(
        (await store.discardDraft(draft.artifact.artifactId, draft.revision.revisionId, deletedAt)).deletedAt,
        deletedAt,
      );
      assert.deepEqual(await store.listProjectArtifacts("project-demo"), []);
      assert.equal((await store.getArtifact(draft.artifact.artifactId))?.deletedAt, deletedAt);
      assert.equal((await store.getRevision(draft.revision.revisionId))?.status, "draft");

      const kept = records("architecture", "kept-discard");
      await store.saveArtifactRevision(kept.artifact, kept.revision);
      await store.markRevisionKept(kept.artifact.artifactId, kept.revision.revisionId);
      await assert.rejects(
        store.discardDraft(kept.artifact.artifactId, kept.revision.revisionId, deletedAt),
        (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "conflicting_record",
      );
    });
  });
}
