import assert from "node:assert/strict";
import { test } from "node:test";

import type { ApplyCommandContext } from "@societas/board-service";
import type { BoardCommand, BoardDocument } from "@societas/board-schema";
import { generateDemoPrototype, generateDemoHtmlPrototype } from "@societas/prototype-artifacts";

import {
  PostgresPrototypeArtifactStore,
  PostgresPrototypeDraftSaveFacade,
  PrototypeArtifactStoreError,
  createPgSqlClient,
} from "../src/index.js";
import { boardDocument } from "./fixtures.js";
import type { PostgresContractHarness, TestDatabase } from "./harness.js";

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

function boardWithPrototype(revisionId: string): BoardDocument {
  const document = boardDocument(0, "board-draft");
  document.projectId = "project-demo";
  document.elements["prototype-element"] = {
    id: "prototype-element",
    type: "ui",
    schemaVersion: 1,
    elementRevision: 1,
    transform: { x: 120, y: 80, scaleX: 1, scaleY: 1, rotation: 0 },
    opacity: 1,
    visible: true,
    locked: false,
    createdBy: "human-demo",
    updatedBy: "human-demo",
    artifactId: "prototype-1",
    artifactRevisionId: revisionId,
    width: 390,
    height: 844,
  };
  document.orderByParent.root = ["prototype-element"];
  return document;
}

function boardWrite(baseBoardRevision: number, revisionId: string, suffix: string): {
  command: BoardCommand;
  context: ApplyCommandContext;
} {
  return {
    command: {
      commandId: `command-draft-${suffix}`,
      boardId: "board-draft",
      idempotencyKey: `draft-save-${suffix}`,
      baseBoardRevision,
      preconditions: [{
        entityType: "board",
        entityId: "board-draft",
        expectedRevision: baseBoardRevision,
      }],
      operations: [{
        operationId: `operation-draft-${suffix}`,
        schemaVersion: 1,
        type: "replaceArtifactRevision",
        elementId: "prototype-element",
        artifactId: "prototype-1",
        artifactRevisionId: revisionId,
      }],
      clientTimestamp: NOW,
    },
    context: {
      tenantId: "tenant-1",
      actor: { actorId: "human-demo", actorType: "human" },
      transactionId: `transaction-draft-${suffix}`,
      acceptedAt: NOW,
      snapshotId: `snapshot-draft-${suffix}`,
      outboxEventId: `outbox-draft-${suffix}`,
      correlationId: `correlation-draft-${suffix}`,
      source: "human",
    },
  };
}

async function seedAtomicDraft(database: TestDatabase) {
  const store = new PostgresPrototypeArtifactStore(database.client);
  const base = records("mobile");
  await store.saveArtifactRevision(base.artifact, base.revision);
  const document = boardWithPrototype(base.revision.revisionId);
  await database.boardAdapter.saveBoardSnapshot({
    snapshotId: "snapshot-board-draft-0",
    boardId: document.id,
    boardSequence: 0,
    document,
    contentHash: "hash-board-draft-0",
    createdAt: NOW,
    verified: true,
  });
  const nextDocument = structuredClone(base.revision.document);
  nextDocument.name = "Atomic edited draft";
  const nextRevision = {
    ...base.revision,
    revisionId: "prototype-revision-2",
    revisionNumber: 2,
    parentRevisionId: base.revision.revisionId,
    document: nextDocument,
    contentHash: "hash-2",
  };
  return {
    store,
    base,
    nextArtifact: { ...base.artifact, currentRevisionId: nextRevision.revisionId },
    nextRevision,
  };
}

export function registerPrototypeArtifactContracts(harness: PostgresContractHarness): void {
  test("[PA09] Native HTML source, edits and restored revisions survive a new database connection", async () => {
    await harness.withDatabase(async (database) => {
      const document = generateDemoHtmlPrototype({ kind: "web", prototypeId: "html-durable", intent: "A native booking App", now: NOW });
      const base = records("mobile", "html");
      const artifact = { ...base.artifact, artifactId: document.prototypeId, kind: "html" as const };
      const original = { ...base.revision, artifactId: document.prototypeId, document };
      const store = new PostgresPrototypeArtifactStore(database.client);
      await store.saveArtifactRevision(artifact, original);
      const changed = structuredClone(document);
      changed.files[0]!.content += "\n<!-- durable source edit -->\n";
      const edited = { ...original, revisionId: "html-edited", revisionNumber: 2, parentRevisionId: original.revisionId, document: changed, contentHash: "html-edited-hash" };
      await store.saveArtifactRevision({ ...artifact, currentRevisionId: edited.revisionId }, edited, original.revisionId);
      const restored = { ...original, revisionId: "html-restored", revisionNumber: 3, parentRevisionId: edited.revisionId, restoredFromRevisionId: original.revisionId, status: "kept" as const };
      await store.saveArtifactRevision({ ...artifact, currentRevisionId: restored.revisionId }, restored, edited.revisionId);
      const pool = database.createPool();
      try {
        const reopened = new PostgresPrototypeArtifactStore(createPgSqlClient(pool));
        assert.equal((await reopened.getArtifact(artifact.artifactId))?.kind, "html");
        assert.deepEqual((await reopened.getRevision(edited.revisionId))?.document, changed);
        assert.deepEqual((await reopened.getRevision(restored.revisionId))?.document, document);
        assert.deepEqual((await reopened.listArtifactRevisions(artifact.artifactId)).map(item => item.revisionNumber), [1, 2, 3]);
      } finally { await pool.end(); }
    });
  });
  test("[PA01] saves, replays, lists, and recovers a structured prototype revision", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const input = records("mobile");
      input.revision.document.sourceFiles = [{ path: "src/app.ts", content: "export const title = 'Retained Canvas source';\n" }];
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

  test("[PA05] draft revision and Board pin commit in one durable transaction", async () => {
    await harness.withDatabase(async (database) => {
      const seeded = await seedAtomicDraft(database);
      const facade = new PostgresPrototypeDraftSaveFacade(database.client);
      const input = {
        revision: {
          artifact: seeded.nextArtifact,
          revision: seeded.nextRevision,
          expectedBaseRevisionId: seeded.base.revision.revisionId,
        },
        board: boardWrite(0, seeded.nextRevision.revisionId, "accepted"),
      };
      const result = await facade.saveDraft(input);
      const replay = await facade.saveDraft(input);

      assert.equal(result?.status, "accepted");
      assert.deepEqual(replay, result);
      assert.equal((await seeded.store.getArtifact(seeded.base.artifact.artifactId))?.currentRevisionId, seeded.nextRevision.revisionId);
      assert.equal((await seeded.store.getRevision(seeded.nextRevision.revisionId))?.parentRevisionId, seeded.base.revision.revisionId);
      const latest = await database.boardAdapter.getLatestBoardSnapshot("board-draft");
      assert.equal(latest?.boardSequence, 1);
      const element = latest?.document.elements["prototype-element"];
      assert.equal(element?.type === "ui" ? element.artifactRevisionId : undefined, seeded.nextRevision.revisionId);
      const transactions = await database.boardAdapter.listBoardTransactions("board-draft");
      assert.equal((await seeded.store.listArtifactRevisions(seeded.base.artifact.artifactId)).length, 2);
      assert.equal(transactions.length, 1);
      assert.deepEqual(transactions[0]?.createdArtifactRevisionIds, [seeded.nextRevision.revisionId]);
    });
  });

  test("[PA06] Board conflict rolls back the staged draft revision and artifact head", async () => {
    await harness.withDatabase(async (database) => {
      const seeded = await seedAtomicDraft(database);
      const result = await new PostgresPrototypeDraftSaveFacade(database.client).saveDraft({
        revision: {
          artifact: seeded.nextArtifact,
          revision: seeded.nextRevision,
          expectedBaseRevisionId: seeded.base.revision.revisionId,
        },
        board: boardWrite(1, seeded.nextRevision.revisionId, "conflict"),
      });

      assert.equal(result?.status, "conflict");
      assert.equal(await seeded.store.getRevision(seeded.nextRevision.revisionId), undefined);
      assert.equal((await seeded.store.getArtifact(seeded.base.artifact.artifactId))?.currentRevisionId, seeded.base.revision.revisionId);
      assert.equal((await database.boardAdapter.getLatestBoardSnapshot("board-draft"))?.boardSequence, 0);
      assert.deepEqual(await database.boardAdapter.listBoardTransactions("board-draft"), []);
    });
  });

  test("[PA07] model variants pin a cross-artifact base and preserve lineage across child edits", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const base = records("mobile", "variant-base");
      await store.saveArtifactRevision(base.artifact, base.revision);
      const variant = records("mobile", "variant-model-2");
      const lineage = {
        branchId: "prototype-variant-1",
        baseArtifactRevisionId: base.revision.revisionId,
        baseContentHash: base.revision.contentHash,
        modelRoute: { providerId: "provider-2", modelId: "model-2", displayName: "Model Two" },
      };
      await store.saveArtifactRevision(variant.artifact, { ...variant.revision, variant: lineage });
      assert.deepEqual((await new PostgresPrototypeArtifactStore(database.client).getRevision(variant.revision.revisionId))?.variant, lineage);

      const childDocument = { ...variant.revision.document, name: "Edited model variant" };
      const child = {
        ...variant.revision,
        revisionId: "prototype-revision-variant-model-2-child",
        revisionNumber: 2,
        parentRevisionId: variant.revision.revisionId,
        variant: lineage,
        document: childDocument,
        contentHash: "hash-variant-child",
      };
      await store.saveArtifactRevision(
        { ...variant.artifact, currentRevisionId: child.revisionId },
        child,
        variant.revision.revisionId,
      );
      assert.equal((await store.getRevision(child.revisionId))?.variant?.baseArtifactRevisionId, base.revision.revisionId);

      await assert.rejects(store.saveArtifactRevision(
        { ...variant.artifact, currentRevisionId: "prototype-revision-variant-tampered" },
        {
          ...child,
          revisionId: "prototype-revision-variant-tampered",
          revisionNumber: 3,
          parentRevisionId: child.revisionId,
          variant: { ...lineage, modelRoute: { ...lineage.modelRoute, modelId: "model-tampered" } },
          contentHash: "hash-variant-tampered",
        },
        child.revisionId,
      ), (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "conflicting_record");

      const invalid = records("mobile", "variant-invalid");
      await assert.rejects(store.saveArtifactRevision(invalid.artifact, {
        ...invalid.revision,
        variant: { ...lineage, branchId: "prototype-variant-invalid", baseContentHash: "changed" },
      }), (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "missing_record");
    });
  });

  test("[PA08] Restore provenance preserves exact older content across restart and rejects false lineage", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresPrototypeArtifactStore(database.client);
      const base = records("mobile", "restore");
      await store.saveArtifactRevision(base.artifact, base.revision);
      const editedDocument = { ...base.revision.document, name: "Edited before Restore" };
      const edited = {
        ...base.revision,
        revisionId: "prototype-revision-restore-2",
        revisionNumber: 2,
        parentRevisionId: base.revision.revisionId,
        document: editedDocument,
        contentHash: "hash-restore-2",
      };
      await store.saveArtifactRevision(
        { ...base.artifact, currentRevisionId: edited.revisionId },
        edited,
        base.revision.revisionId,
      );
      const restored = {
        ...base.revision,
        revisionId: "prototype-revision-restore-3",
        revisionNumber: 3,
        parentRevisionId: edited.revisionId,
        restoredFromRevisionId: base.revision.revisionId,
        status: "kept" as const,
      };
      await store.saveArtifactRevision(
        { ...base.artifact, currentRevisionId: restored.revisionId },
        restored,
        edited.revisionId,
      );

      const recovered = new PostgresPrototypeArtifactStore(database.client);
      assert.deepEqual(await recovered.getRevision(restored.revisionId), restored);
      assert.deepEqual(
        (await recovered.listArtifactRevisions(base.artifact.artifactId)).map((revision) => ({
          revisionNumber: revision.revisionNumber,
          restoredFromRevisionId: revision.restoredFromRevisionId,
        })),
        [
          { revisionNumber: 1, restoredFromRevisionId: undefined },
          { revisionNumber: 2, restoredFromRevisionId: undefined },
          { revisionNumber: 3, restoredFromRevisionId: base.revision.revisionId },
        ],
      );
      await assert.rejects(store.saveArtifactRevision(
        { ...base.artifact, currentRevisionId: "prototype-revision-restore-false" },
        {
          ...restored,
          revisionId: "prototype-revision-restore-false",
          revisionNumber: 4,
          parentRevisionId: restored.revisionId,
          contentHash: "not-the-source-hash",
        },
        restored.revisionId,
      ), (error: unknown) => error instanceof PrototypeArtifactStoreError && error.code === "conflicting_record");
    });
  });
}
