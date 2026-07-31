import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ResearchFolderRecord,
  ResearchFolderSynthesisMemberAnalysis,
  ResearchSourceRecord,
} from "@societas/research-sources";

import {
  createPgSqlClient,
  PostgresResearchFolderStore,
  PostgresResearchSourceStore,
  ResearchSourceStoreError,
  researchNoteExcerpt,
  type IngestResearchFolderSynthesisInput,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-01T05:00:00.000Z";

function hash(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function createFolder(
  sourceStore: PostgresResearchSourceStore,
  folderStore: PostgresResearchFolderStore,
): Promise<{ folder: ResearchFolderRecord; sources: ResearchSourceRecord[] }> {
  const sources: ResearchSourceRecord[] = [];
  for (let index = 0; index < 2; index += 1) {
    const text = `durable file ${index}`;
    const bytes = new TextEncoder().encode(text);
    const fileName = `file-${index}.txt`;
    sources.push(await sourceStore.ingestFile({
      source: {
        id: `source-${index}`,
        projectId: "project-1",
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
        projectId: "project-1",
        revisionNumber: 1,
        kind: "file",
        title: fileName,
        fileName,
        contentHash: hash(bytes),
        mediaType: "text/plain",
        sizeBytes: bytes.byteLength,
        searchExcerpt: text,
        createdBy: "human-1",
        createdAt: CREATED_AT,
      },
      actorId: "human-1",
      idempotencyKey: `file-${index}`,
      bytes,
    }));
  }
  const members = sources.map((source, ordinal) => {
    if (source.revision.kind !== "file") throw new Error("fixture expected File revision");
    return {
      ordinal,
      sourceId: source.source.id,
      sourceRevisionId: source.revision.id,
      fileName: source.revision.fileName,
      contentHash: source.revision.contentHash,
    };
  });
  const folder = await folderStore.create({
    folder: {
      id: "folder-1",
      projectId: "project-1",
      name: "Evidence",
      currentRevisionId: "folder-revision-1",
      currentRevisionNumber: 1,
      createdBy: "human-1",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    revision: {
      id: "folder-revision-1",
      folderId: "folder-1",
      projectId: "project-1",
      revisionNumber: 1,
      members,
      createdBy: "human-1",
      createdAt: CREATED_AT,
    },
    actorId: "human-1",
    idempotencyKey: "folder-1",
  });
  return { folder, sources };
}

function synthesisInput(
  folder: ResearchFolderRecord,
  outputText = "# Evidence synthesis\n\nDurable aggregate with restart recovery.",
  sourceId = "synthesis-1",
  revisionId = "synthesis-revision-1",
  idempotencyKey = "synthesis-1",
  title = "Evidence synthesis",
): IngestResearchFolderSynthesisInput {
  const bytes = new TextEncoder().encode(outputText);
  const analyses: ResearchFolderSynthesisMemberAnalysis[] = folder.revision.members.map((member) => ({
    ...member,
    inputCharacters: 14,
    processedCharacters: 14,
    truncated: false,
    summary: `Summary for ${member.fileName}`,
  }));
  return {
    source: {
      id: sourceId,
      projectId: "project-1",
      kind: "folder_synthesis",
      title,
      currentRevisionId: revisionId,
      currentRevisionNumber: 1,
      createdBy: "human-1",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    revision: {
      id: revisionId,
      sourceId,
      projectId: "project-1",
      revisionNumber: 1,
      kind: "folder_synthesis",
      title,
      folderId: folder.folder.id,
      folderRevisionId: folder.revision.id,
      instructions: "Retain contradictions",
      providerId: "deterministic-folder-synthesis-v1",
      modelId: "deterministic-fake-v1",
      contentHash: hash(bytes),
      mediaType: "text/markdown;charset=utf-8",
      sizeBytes: bytes.byteLength,
      searchExcerpt: researchNoteExcerpt(outputText),
      createdBy: "human-1",
      createdAt: CREATED_AT,
    },
    actorId: "human-1",
    idempotencyKey,
    bytes,
    searchText: outputText,
    analyses,
  };
}

function expectCode(code: ResearchSourceStoreError["code"]) {
  return (error: unknown) => error instanceof ResearchSourceStoreError && error.code === code;
}

export function registerResearchFolderSynthesisContracts(harness: PostgresContractHarness): void {
  test("[FS01] Folder Synthesis is searchable, replayable, exact-readable, and restart durable", async () => {
    await harness.withDatabase(async (database) => {
      const sourceStore = new PostgresResearchSourceStore(database.client);
      const { folder } = await createFolder(sourceStore, new PostgresResearchFolderStore(database.client));
      const input = synthesisInput(folder);
      const created = await sourceStore.ingestFolderSynthesis(input);
      const replay = await sourceStore.ingestFolderSynthesis(synthesisInput(
        folder,
        "changed provider output",
        "different-source",
        "different-revision",
      ));
      assert.deepEqual(replay, created);
      assert.deepEqual(await sourceStore.listFolderSyntheses("project-1", "folder-1"), [created]);
      assert.equal((await sourceStore.search("project-1", "restart recovery"))[0]?.source.id, created.source.id);
      assert.deepEqual(await sourceStore.listFolderSynthesisAnalyses("project-1", created.revision.id), input.analyses);
      assert.deepEqual(
        (await sourceStore.readRevisionContent("project-1", "source-0", "source-revision-0", "human-1"))?.bytes,
        new TextEncoder().encode("durable file 0"),
      );

      const secondPool = database.createPool(2);
      try {
        const recovered = new PostgresResearchSourceStore(createPgSqlClient(secondPool));
        assert.deepEqual((await recovered.readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes);
        assert.deepEqual(await recovered.listFolderSynthesisAnalyses("project-1", created.revision.id), input.analyses);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[FS02] false member pins, idempotency drift, and cross-Project reads fail closed", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const { folder } = await createFolder(store, new PostgresResearchFolderStore(database.client));
      await store.ingestFolderSynthesis(synthesisInput(folder));
      await assert.rejects(
        store.ingestFolderSynthesis(synthesisInput(folder, "output", "changed", "changed-revision", "synthesis-1", "Changed title")),
        expectCode("conflicting_record"),
      );
      const falsePin = synthesisInput(folder, "output", "false", "false-revision", "false-pin");
      falsePin.analyses[0]!.contentHash = `sha256:${"f".repeat(64)}`;
      await assert.rejects(store.ingestFolderSynthesis(falsePin), expectCode("invalid_record"));
      const incomplete = synthesisInput(folder, "output", "incomplete", "incomplete-revision", "incomplete");
      incomplete.analyses.pop();
      await assert.rejects(store.ingestFolderSynthesis(incomplete), expectCode("invalid_record"));
      assert.deepEqual(await store.listFolderSyntheses("project-2", "folder-1"), []);
      assert.equal(await store.readContent("project-2", "synthesis-1", "human-1"), undefined);
      assert.equal((await store.listFolderSyntheses("project-1", "folder-1")).length, 1);
    });
  });

  test("[FS03] concurrent exact synthesis converges on one durable result", async () => {
    await harness.withDatabase(async (database) => {
      const first = new PostgresResearchSourceStore(database.client);
      const { folder } = await createFolder(first, new PostgresResearchFolderStore(database.client));
      const secondPool = database.createPool(2);
      try {
        const second = new PostgresResearchSourceStore(createPgSqlClient(secondPool));
        const [left, right] = await Promise.all([
          first.ingestFolderSynthesis(synthesisInput(folder)),
          second.ingestFolderSynthesis(synthesisInput(folder, "different output", "synthesis-2", "synthesis-revision-2")),
        ]);
        assert.deepEqual(left, right);
        assert.equal((await first.listFolderSyntheses("project-1", "folder-1")).length, 1);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[FS04] late synthesis failure rolls back output state but preserves Folder and Files", async () => {
    await harness.withDatabase(async (database) => {
      const durableStore = new PostgresResearchSourceStore(database.client);
      const { folder } = await createFolder(durableStore, new PostgresResearchFolderStore(database.client));
      const fault: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (fn) => database.client.transaction((tx) => fn({
          query(text, params) {
            if (/^\s*INSERT INTO research_source_ingest_idempotency/u.test(text)) throw new Error("injected synthesis failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(
        new PostgresResearchSourceStore(fault).ingestFolderSynthesis(synthesisInput(folder)),
        /injected synthesis failure/u,
      );
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM research_source WHERE kind = 'file') AS files,
           (SELECT COUNT(*)::int FROM research_source WHERE kind = 'folder_synthesis') AS syntheses,
           (SELECT COUNT(*)::int FROM research_folder) AS folders,
           (SELECT COUNT(*)::int FROM research_folder_synthesis_member) AS analyses`,
      );
      assert.deepEqual(counts.rows[0], { files: 2, syntheses: 0, folders: 1, analyses: 0 });
    });
  });
}
