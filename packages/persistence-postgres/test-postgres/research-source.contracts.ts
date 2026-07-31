import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPgSqlClient,
  PostgresResearchSourceStore,
  ResearchSourceStoreError,
  researchNoteExcerpt,
  type IngestResearchFileInput,
  type IngestResearchNoteInput,
  type IngestResearchWebPageInput,
  type IngestResearchYouTubeTranscriptInput,
  type SqlClient,
} from "../src/index.js";
import type { PostgresContractHarness } from "./harness.js";

const CREATED_AT = "2026-08-01T02:00:00.000Z";

function hash(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function fileInput(
  projectId = "project-1",
  sourceId = "file-source-1",
  revisionId = "file-revision-1",
  idempotencyKey = "file-ingest-1",
  fileName = "launch.md",
  text = "# Launch evidence\n\nUTF-8 file recovery survives restart.",
  createdAt = CREATED_AT,
): IngestResearchFileInput {
  const bytes = new TextEncoder().encode(text);
  return {
    source: {
      id: sourceId,
      projectId,
      kind: "file",
      title: fileName,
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
      kind: "file",
      title: fileName,
      fileName,
      contentHash: hash(bytes),
      mediaType: "text/markdown",
      sizeBytes: bytes.byteLength,
      searchExcerpt: researchNoteExcerpt(text),
      createdBy: "human-1",
      createdAt,
    },
    actorId: "human-1",
    idempotencyKey,
    bytes,
  };
}

function webPageInput(
  projectId = "project-1",
  sourceId = "web-source-1",
  revisionId = "web-revision-1",
  idempotencyKey = "web-ingest-1",
  requestedUrl = "https://docs.example.com/start",
  resolvedUrl = "https://www.example.com/guide",
  title = "Launch guide",
  html = "<title>Launch guide</title><main>Durable Web Page recovery survives restart.</main>",
  searchText = "Launch guide\nDurable Web Page recovery survives restart.",
  createdAt = CREATED_AT,
): IngestResearchWebPageInput {
  const bytes = new TextEncoder().encode(html);
  return {
    source: {
      id: sourceId,
      projectId,
      kind: "web_page",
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
      kind: "web_page",
      title,
      requestedUrl,
      resolvedUrl,
      retrievedAt: createdAt,
      contentHash: hash(bytes),
      mediaType: "text/html;charset=utf-8",
      sizeBytes: bytes.byteLength,
      searchExcerpt: researchNoteExcerpt(searchText),
      createdBy: "human-1",
      createdAt,
    },
    actorId: "human-1",
    idempotencyKey,
    bytes,
    searchText,
  };
}

function youtubeInput(idempotencyKey = "youtube-1", videoId = "abcdefghijk"): IngestResearchYouTubeTranscriptInput {
  const text = "[00:00:01] Durable transcript\n[00:00:05] Restart recovery";
  const bytes = new TextEncoder().encode(text);
  return { source: { id: `source-${videoId}`, projectId: "project-1", kind: "youtube_transcript", title: "Launch", currentRevisionId: `revision-${videoId}`, currentRevisionNumber: 1, createdBy: "human-1", createdAt: CREATED_AT, updatedAt: CREATED_AT }, revision: { id: `revision-${videoId}`, sourceId: `source-${videoId}`, projectId: "project-1", revisionNumber: 1, kind: "youtube_transcript", title: "Launch", videoId, videoUrl: `https://www.youtube.com/watch?v=${videoId}`, transcriptLanguage: "en", transcriptKind: "manual", retrievedAt: CREATED_AT, contentHash: hash(bytes), mediaType: "text/plain;charset=utf-8", sizeBytes: bytes.byteLength, searchExcerpt: researchNoteExcerpt("Durable transcript\nRestart recovery"), createdBy: "human-1", createdAt: CREATED_AT }, actorId: "human-1", idempotencyKey, preferredLanguage: "en", bytes, searchText: "Durable transcript\nRestart recovery" };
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

  test("[RS05] UTF-8 File ingestion preserves bytes, search, replay, and restart recovery", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const input = fileInput();
      const created = await store.ingestFile(input);
      const replay = await store.ingestFile(fileInput("project-1", "file-source-2", "file-revision-2", "file-ingest-1", input.revision.fileName, new TextDecoder().decode(input.bytes), "2026-08-01T02:03:00.000Z"));
      assert.deepEqual(replay, created);
      const results = await store.search("project-1", "file recovery");
      assert.equal(results[0]?.revision.kind, "file");
      assert.equal(results[0]?.revision.kind === "file" ? results[0].revision.fileName : undefined, "launch.md");
      assert.deepEqual((await store.readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes);

      const secondPool = database.createPool(2);
      try {
        const recovered = await new PostgresResearchSourceStore(createPgSqlClient(secondPool)).readContent("project-1", created.source.id, "human-1");
        assert.equal(recovered?.revision.kind, "file");
        assert.deepEqual(recovered?.bytes, input.bytes);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[RS06] File ingestion rejects semantic replay drift and invalid UTF-8 before writes", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      await store.ingestFile(fileInput());
      const changedMediaType = fileInput("project-1", "file-source-x", "file-revision-x", "file-ingest-1");
      changedMediaType.revision.mediaType = "text/plain";
      await assert.rejects(store.ingestFile(changedMediaType), expectCode("conflicting_record"));

      const invalidUtf8 = fileInput("project-1", "bad-source", "bad-revision", "bad-file");
      invalidUtf8.bytes = new Uint8Array([0xff]);
      invalidUtf8.revision.contentHash = hash(invalidUtf8.bytes);
      invalidUtf8.revision.sizeBytes = 1;
      await assert.rejects(store.ingestFile(invalidUtf8), expectCode("invalid_record"));
      assert.equal((await store.list("project-1")).length, 1);
    });
  });

  test("[RS07] equal UTF-8 bytes deduplicate across logical File media types without scope loss", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const markdown = fileInput();
      const plain = fileInput("project-1", "plain-source", "plain-revision", "plain-ingest", "launch.txt");
      plain.revision.mediaType = "text/plain";
      await store.ingestFile(markdown);
      await store.ingestFile(plain);
      assert.equal((await store.list("project-1")).length, 2);
      assert.deepEqual((await store.readContent("project-1", plain.source.id, "human-1"))?.bytes, plain.bytes);
      const counts = await database.pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM content_blob WHERE project_id = 'project-1' AND blob_class = 'source') AS blobs,
           (SELECT COUNT(*)::int FROM content_blob_descriptor WHERE project_id = 'project-1' AND blob_class = 'source') AS scopes`,
      );
      assert.deepEqual(counts.rows[0], { blobs: 1, scopes: 2 });
    });
  });

  test("[RS08] Web Page ingestion preserves URL provenance, search, replay, and restart recovery", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const input = webPageInput();
      const created = await store.ingestWebPage(input);
      const replay = await store.ingestWebPage(webPageInput("project-1", "web-source-2", "web-revision-2", "web-ingest-1", input.revision.requestedUrl, "https://www.example.com/new", "Changed fetch", "<p>changed</p>", "changed", "2026-08-01T02:05:00.000Z"));
      assert.deepEqual(replay, created);
      const results = await store.search("project-1", "web page recovery");
      assert.equal(results[0]?.revision.kind, "web_page");
      assert.equal(results[0]?.revision.kind === "web_page" ? results[0].revision.resolvedUrl : undefined, input.revision.resolvedUrl);
      assert.deepEqual((await store.readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes);

      const secondPool = database.createPool(2);
      try {
        const recovered = await new PostgresResearchSourceStore(createPgSqlClient(secondPool)).readContent("project-1", created.source.id, "human-1");
        assert.equal(recovered?.revision.kind === "web_page" ? recovered.revision.requestedUrl : undefined, input.revision.requestedUrl);
        assert.deepEqual(recovered?.bytes, input.bytes);
      } finally {
        await secondPool.end();
      }
    });
  });

  test("[RS09] Web Page idempotency conflicts on a changed requested URL", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      await store.ingestWebPage(webPageInput());
      await assert.rejects(
        store.ingestWebPage(webPageInput("project-1", "web-source-x", "web-revision-x", "web-ingest-1", "https://other.example.com/")),
        expectCode("conflicting_record"),
      );
      assert.equal((await store.list("project-1")).length, 1);
    });
  });

  test("[RS10] YouTube transcript is searchable, replayable, and restart-readable", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const input = youtubeInput();
      const created = await store.ingestYouTubeTranscript(input);
      assert.deepEqual(await store.ingestYouTubeTranscript(input), created);
      assert.equal((await store.search("project-1", "restart recovery"))[0]?.source.id, created.source.id);
      assert.deepEqual((await store.readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes);
      const secondPool = database.createPool(2);
      try { assert.deepEqual((await new PostgresResearchSourceStore(createPgSqlClient(secondPool)).readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes); }
      finally { await secondPool.end(); }
    });
  });

  test("[RS11] File reads preserve exact content above the former 1 MB read ceiling", async () => {
    await harness.withDatabase(async (database) => {
      const store = new PostgresResearchSourceStore(database.client);
      const input = fileInput(
        "project-1",
        "large-source",
        "large-revision",
        "large-file",
        "large.txt",
        "evidence ".repeat(137_500),
      );
      const created = await store.ingestFile(input);
      assert.ok(input.bytes.byteLength > 1_000_000);
      assert.deepEqual((await store.readContent("project-1", created.source.id, "human-1"))?.bytes, input.bytes);
      assert.deepEqual(
        (await store.readRevisionContent("project-1", created.source.id, created.revision.id, "human-1"))?.bytes,
        input.bytes,
      );
    });
  });
}
