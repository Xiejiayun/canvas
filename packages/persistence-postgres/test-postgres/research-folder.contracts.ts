import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ResearchSourceRecord } from "@societas/research-sources";

import {
  createPgSqlClient,
  PostgresResearchFolderStore,
  PostgresResearchSourceStore,
  ResearchFolderStoreError,
  researchNoteExcerpt,
  type CreateResearchFolderInput,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-01T04:00:00.000Z";

function contentHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function ingestFile(
  store: PostgresResearchSourceStore,
  index: number,
  projectId = "project-1",
): Promise<ResearchSourceRecord> {
  const text = `file ${index} durable`;
  const bytes = new TextEncoder().encode(text);
  const fileName = `file-${index}.txt`;
  return store.ingestFile({
    source: {
      id: `source-${index}`,
      projectId,
      kind: "file",
      title: fileName,
      currentRevisionId: `source-revision-${index}`,
      currentRevisionNumber: 1,
      createdBy: "human-1",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    revision: {
      id: `source-revision-${index}`,
      sourceId: `source-${index}`,
      projectId,
      revisionNumber: 1,
      kind: "file",
      title: fileName,
      fileName,
      contentHash: contentHash(bytes),
      mediaType: "text/plain",
      sizeBytes: bytes.byteLength,
      searchExcerpt: researchNoteExcerpt(text),
      createdBy: "human-1",
      createdAt: CREATED_AT,
    },
    actorId: "human-1",
    idempotencyKey: `source-${index}`,
    bytes,
  });
}

function folderInput(
  sources: ResearchSourceRecord[],
  folderId = "folder-1",
  revisionId = "folder-revision-1",
  idempotencyKey = "folder-ingest-1",
  name = "Evidence",
  createdAt = CREATED_AT,
): CreateResearchFolderInput {
  return {
    folder: {
      id: folderId,
      projectId: "project-1",
      name,
      currentRevisionId: revisionId,
      currentRevisionNumber: 1,
      createdBy: "human-1",
      createdAt,
      updatedAt: createdAt,
    },
    revision: {
      id: revisionId,
      folderId,
      projectId: "project-1",
      revisionNumber: 1,
      members: sources.map((source, ordinal) => {
        if (source.revision.kind !== "file") throw new Error("Folder fixture requires File sources");
        return {
          ordinal,
          sourceId: source.source.id,
          sourceRevisionId: source.revision.id,
          fileName: source.revision.fileName,
          contentHash: source.revision.contentHash,
        };
      }),
      createdBy: "human-1",
      createdAt,
    },
    actorId: "human-1",
    idempotencyKey,
  };
}

function expectFolderCode(code: ResearchFolderStoreError["code"]) {
  return (error: unknown) => error instanceof ResearchFolderStoreError && error.code === code;
}

export function registerResearchFolderContracts(harness: PostgresContractHarness): void {
  test("[RF01] independently ingested Files bind one replayable restart-readable Folder revision", async () => {
    await harness.withDatabase(async (database) => {
      const sourceStore = new PostgresResearchSourceStore(database.client);
      const sources = await Promise.all([ingestFile(sourceStore, 1), ingestFile(sourceStore, 2)]);
      const store = new PostgresResearchFolderStore(database.client);
      const created = await store.create(folderInput(sources));
      const replay = await store.create(folderInput(
        sources,
        "different-folder",
        "different-folder-revision",
        "folder-ingest-1",
        "Evidence",
        "2026-08-01T04:01:00.000Z",
      ));
      assert.deepEqual(replay, created);
      assert.deepEqual(await store.list("project-1"), [created]);

      const secondPool = database.createPool(2);
      try {
        assert.deepEqual(
          await new PostgresResearchFolderStore(createPgSqlClient(secondPool)).get("project-1", created.folder.id),
          created,
        );
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[RF02] changed idempotency, false member metadata, and cross-Project reads fail closed", async () => {
    await harness.withDatabase(async (database) => {
      const sourceStore = new PostgresResearchSourceStore(database.client);
      const sources = [await ingestFile(sourceStore, 1)];
      const store = new PostgresResearchFolderStore(database.client);
      await store.create(folderInput(sources));
      await assert.rejects(
        store.create(folderInput(sources, "changed-folder", "changed-revision", "folder-ingest-1", "Changed")),
        expectFolderCode("conflicting_record"),
      );

      const falseMember = folderInput(sources, "false-folder", "false-revision", "false-member");
      falseMember.revision.members[0]!.contentHash = `sha256:${"f".repeat(64)}`;
      await assert.rejects(store.create(falseMember), expectFolderCode("invalid_record"));
      assert.equal(await store.get("project-2", "folder-1"), undefined);
      assert.deepEqual(await store.list("project-2"), []);
      assert.equal((await store.list("project-1")).length, 1);
    });
  });

  test("[RF03] concurrent exact creation converges on one durable Folder", async () => {
    await harness.withDatabase(async (database) => {
      const sources = [await ingestFile(new PostgresResearchSourceStore(database.client), 1)];
      const secondPool = database.createPool(2);
      try {
        const first = new PostgresResearchFolderStore(database.client);
        const second = new PostgresResearchFolderStore(createPgSqlClient(secondPool));
        const [left, right] = await Promise.all([
          first.create(folderInput(sources)),
          second.create(folderInput(sources, "folder-2", "folder-revision-2", "folder-ingest-1", "Evidence", "2026-08-01T04:02:00.000Z")),
        ]);
        assert.deepEqual(left, right);
        assert.equal((await first.list("project-1")).length, 1);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[RF04] a late Folder failure rolls back aggregation without erasing independent Files", async () => {
    await harness.withDatabase(async (database) => {
      const sources = [await ingestFile(new PostgresResearchSourceStore(database.client), 1)];
      const fault: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (fn) => database.client.transaction((tx) => fn({
          query(text, params) {
            if (/^\s*INSERT INTO research_folder_ingest_idempotency/u.test(text)) throw new Error("injected Folder failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(new PostgresResearchFolderStore(fault).create(folderInput(sources)), /injected Folder failure/u);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM research_source) AS sources,
           (SELECT COUNT(*)::int FROM research_folder) AS folders,
           (SELECT COUNT(*)::int FROM research_folder_revision) AS revisions,
           (SELECT COUNT(*)::int FROM research_folder_member) AS members,
           (SELECT COUNT(*)::int FROM research_folder_ingest_idempotency) AS replays`,
      );
      assert.deepEqual(counts.rows[0], { sources: 1, folders: 0, revisions: 0, members: 0, replays: 0 });
    });
  });
}
