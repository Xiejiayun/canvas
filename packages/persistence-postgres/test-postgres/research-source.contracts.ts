import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPgSqlClient,
  PostgresResearchSourceStore,
  ResearchSourceStoreError,
  researchNoteExcerpt,
  type IngestResearchNoteInput,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-01T02:00:00.000Z";

function hash(text: string): string {
  return `sha256:${createHash("sha256").update(new TextEncoder().encode(text)).digest("hex")}`;
}

function noteInput(
  projectId = "project-1",
  sourceId = "source-1",
  revisionId = "source-revision-1",
  idempotencyKey = "ingest-1",
  title = "Launch evidence",
  text = "Durable launch evidence with restart recovery",
  createdAt = CREATED_AT,
): IngestResearchNoteInput {
  return {
    source: {
      id: sourceId,
      projectId,
      kind: "note",
      title,
      currentRevisionId: revisionId,
      currentRevisionNumber: 1,
      createdBy: "human-1",
      createdAt,
      updatedAt: createdAt,
    },
    revision: {
      id: revisionId,
      sourceId,
      projectId,
      revisionNumber: 1,
      kind: "note",
      title,
      contentHash: hash(text),
      mediaType: "text/plain;charset=utf-8",
      sizeBytes: new TextEncoder().encode(text).byteLength,
      searchExcerpt: researchNoteExcerpt(text),
      createdBy: "human-1",
      createdAt,
    },
    actorId: "human-1",
    idempotencyKey,
    text,
  };
}

function expectCode(code: ResearchSourceStoreError["code"]) {
  return (error: unknown) => error instanceof ResearchSourceStoreError && error.code === code;
}

export function registerResearchSourceContracts(harness: PostgresContractHarness): void {
  test("[RS01] Note ingestion is hash-addressed, searchable, replayable, and restart-readable", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const input = noteInput();
      const created = await store.ingestNote(input);
      const replay = await store.ingestNote(noteInput("project-1", "different-source", "different-revision", "ingest-1", input.source.title, input.text, "2026-08-01T02:01:00.000Z"));
      assert.deepEqual(replay, created);
      assert.deepEqual(await store.list("project-1"), [created]);
      const results = await store.search("project-1", "restart recovery");
      assert.equal(results[0]?.source.id, created.source.id);
      assert.ok((results[0]?.rank ?? 0) > 0);
      assert.equal((await store.readText("project-1", created.source.id, "human-1"))?.text, input.text);

      const secondPool = database.createPool(2);
      try {
        const recovered = await new PostgresResearchSourceStore(createPgSqlClient(secondPool)).readText("project-1", created.source.id, "human-1");
        assert.equal(recovered?.revision.contentHash, input.revision.contentHash);
        assert.equal(recovered?.text, input.text);
      } finally {
        await secondPool.end();
      }
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM research_source) AS sources,
           (SELECT COUNT(*)::int FROM research_source_revision) AS revisions,
           (SELECT COUNT(*)::int FROM research_source_ingest_idempotency) AS replays,
           (SELECT COUNT(*)::int FROM content_blob WHERE project_id = 'project-1' AND blob_class = 'source') AS blobs`,
      );
      assert.deepEqual(counts.rows[0], { sources: 1, revisions: 1, replays: 1, blobs: 1 });
    });
  });

  test("[RS02] changed idempotency and cross-Project reads fail closed", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      await store.ingestNote(noteInput());
      await assert.rejects(store.ingestNote(noteInput("project-1", "source-x", "revision-x", "ingest-1", "Changed", "Different content")), expectCode("conflicting_record"));
      assert.equal(await store.getCurrent("project-2", "source-1"), undefined);
      assert.deepEqual(await store.search("project-2", "restart"), []);
      assert.equal(await store.readText("project-2", "source-1", "human-1"), undefined);
    });
  });

  test("[RS03] concurrent exact ingestion converges on one durable source", async () => {
    await harness.withDatabase(async (database) => {
      const secondPool = database.createPool(2);
      try {
        const first = new PostgresResearchSourceStore(database.client);
        const second = new PostgresResearchSourceStore(createPgSqlClient(secondPool));
        const [left, right] = await Promise.all([
          first.ingestNote(noteInput()),
          second.ingestNote(noteInput("project-1", "source-2", "revision-2", "ingest-1", "Launch evidence", "Durable launch evidence with restart recovery", "2026-08-01T02:02:00.000Z")),
        ]);
        assert.deepEqual(left, right);
        assert.equal((await first.list("project-1")).length, 1);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[RS04] a late ingestion failure rolls back the blob, revision, source, and idempotency", async () => {
    await harness.withDatabase(async (database) => {
      const fault: SqlClient = {
        query: database.client.query.bind(database.client),
        transaction: (fn) => database.client.transaction((tx) => fn({
          query(text, params) {
            if (/^\s*INSERT INTO research_source_ingest_idempotency/u.test(text)) throw new Error("injected ingestion failure");
            return tx.query(text, params);
          },
        })),
      };
      await assert.rejects(new PostgresResearchSourceStore(fault).ingestNote(noteInput()), /injected ingestion failure/u);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM research_source) AS sources,
           (SELECT COUNT(*)::int FROM research_source_revision) AS revisions,
           (SELECT COUNT(*)::int FROM research_source_ingest_idempotency) AS replays,
           (SELECT COUNT(*)::int FROM content_blob WHERE project_id = 'project-1' AND blob_class = 'source') AS blobs`,
      );
      assert.deepEqual(counts.rows[0], { sources: 0, revisions: 0, replays: 0, blobs: 0 });
    });
  });
}
