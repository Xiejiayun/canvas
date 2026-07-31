import assert from "node:assert/strict";
import { test } from "node:test";

import type { ResearchSourceRecord, ResearchSourceSearchResult } from "@societas/research-sources";
import type { IngestResearchFileInput, IngestResearchNoteInput, IngestResearchWebPageInput, IngestResearchYouTubeTranscriptInput } from "@societas/persistence-postgres";

import { createResearchSourceHandler, type ResearchSourcePort } from "../src/research-source-handler.js";
import type { ResearchUrlImporter } from "../src/research-url-importer.js";
import type { YouTubeTranscriptImporter } from "../src/youtube-transcript-importer.js";

const NOW = "2026-08-01T01:00:00.000Z";

function port(): ResearchSourcePort & { writes: IngestResearchNoteInput[]; fileWrites: IngestResearchFileInput[]; webWrites: IngestResearchWebPageInput[]; youtubeWrites: IngestResearchYouTubeTranscriptInput[] } {
  const writes: IngestResearchNoteInput[] = [];
  const fileWrites: IngestResearchFileInput[] = [];
  const webWrites: IngestResearchWebPageInput[] = [];
  const youtubeWrites: IngestResearchYouTubeTranscriptInput[] = [];
  let durable: ResearchSourceRecord | undefined;
  let durableBytes: Uint8Array | undefined;
  return {
    writes,
    fileWrites,
    webWrites,
    youtubeWrites,
    async ingestNote(input) {
      writes.push(structuredClone(input));
      durable ??= { source: structuredClone(input.source), revision: structuredClone(input.revision) };
      durableBytes ??= new TextEncoder().encode(input.text);
      return structuredClone(durable);
    },
    async ingestFile(input) {
      fileWrites.push(structuredClone(input));
      durable ??= { source: structuredClone(input.source), revision: structuredClone(input.revision) };
      durableBytes ??= new Uint8Array(input.bytes);
      return structuredClone(durable);
    },
    async ingestWebPage(input) {
      webWrites.push(structuredClone(input));
      durable ??= { source: structuredClone(input.source), revision: structuredClone(input.revision) };
      durableBytes ??= new Uint8Array(input.bytes);
      return structuredClone(durable);
    },
    async ingestYouTubeTranscript(input) {
      youtubeWrites.push(structuredClone(input));
      durable ??= { source: structuredClone(input.source), revision: structuredClone(input.revision) };
      durableBytes ??= new Uint8Array(input.bytes);
      return structuredClone(durable);
    },
    async list() { return durable === undefined ? [] : [structuredClone(durable)]; },
    async search(_projectId, _query) { return durable === undefined ? [] : [{ ...structuredClone(durable), rank: 0.5 }] satisfies ResearchSourceSearchResult[]; },
    async readContent(_projectId, sourceId) {
      return durable?.source.id === sourceId && durableBytes !== undefined
        ? { ...structuredClone(durable), bytes: new Uint8Array(durableBytes) }
        : undefined;
    },
  };
}

function handler(sourcePort: ResearchSourcePort, urlImporter?: ResearchUrlImporter, youtubeImporter?: YouTubeTranscriptImporter) {
  let sequence = 0;
  return createResearchSourceHandler(sourcePort, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: (projectId) => projectId === "project-1",
    now: () => NOW,
    newId: () => `server-id-${++sequence}`,
  }, urlImporter, youtubeImporter);
}

test("Note ingestion owns identity, hash metadata, and a bounded search projection", async () => {
  const sourcePort = port();
  const response = await handler(sourcePort)({
    method: "POST",
    path: "/api/projects/project-1/research-sources",
    body: { kind: "note", title: " Launch evidence ", text: "Durable\nlaunch evidence", idempotencyKey: "note-1" },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(sourcePort.writes.length, 1);
  const write = sourcePort.writes[0]!;
  assert.equal(write.source.id, "server-id-1");
  assert.equal(write.revision.id, "server-id-2");
  assert.equal(write.source.title, "Launch evidence");
  assert.equal(write.revision.searchExcerpt, "Durable launch evidence");
  assert.match(write.revision.contentHash, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(write.revision.sizeBytes, new TextEncoder().encode(write.text).byteLength);
});

test("Note list, search, and exact text reads remain Project scoped", async () => {
  const sourcePort = port();
  const read = handler(sourcePort);
  const created = await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "note", title: "Evidence", text: "Durable launch evidence", idempotencyKey: "note-1" } });
  const sourceId = (created.body as ResearchSourceRecord).source.id;
  assert.equal((await read({ method: "GET", path: "/api/projects/project-1/research-sources" })).statusCode, 200);
  const searched = await read({ method: "GET", path: "/api/projects/project-1/research-sources?query=launch&limit=10" });
  assert.equal(((searched.body as { sources: ResearchSourceSearchResult[] }).sources[0]?.rank), 0.5);
  const exact = await read({ method: "GET", path: `/api/projects/project-1/research-sources/${sourceId}` });
  assert.equal((exact.body as { text: string }).text, "Durable launch evidence");
  assert.equal((await read({ method: "GET", path: `/api/projects/project-2/research-sources/${sourceId}` })).statusCode, 404);
});

test("Research source requests fail closed for unsupported kinds and extra fields", async () => {
  const read = handler(port());
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "url", title: "x", text: "x", idempotencyKey: "x" } })).statusCode, 422);
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "note", title: "x", text: "x", idempotencyKey: "x", actorId: "attacker" } })).statusCode, 400);
  assert.equal((await read({ method: "GET", path: "/api/projects/project-1/research-sources?limit=999" })).statusCode, 404);
});

test("UTF-8 File ingestion preserves exact bytes and derives searchable metadata", async () => {
  const sourcePort = port();
  const read = handler(sourcePort);
  const text = "# Launch evidence\n\nRestart recovery is durable.";
  const contentBase64 = Buffer.from(text, "utf8").toString("base64");
  const created = await read({
    method: "POST",
    path: "/api/projects/project-1/research-sources",
    body: { kind: "file", fileName: "evidence.md", mediaType: "text/markdown", contentBase64, idempotencyKey: "file-1" },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(sourcePort.fileWrites.length, 1);
  assert.equal(sourcePort.fileWrites[0]?.revision.fileName, "evidence.md");
  assert.equal(sourcePort.fileWrites[0]?.revision.searchExcerpt, "# Launch evidence Restart recovery is durable.");
  const sourceId = (created.body as ResearchSourceRecord).source.id;
  const exact = await read({ method: "GET", path: `/api/projects/project-1/research-sources/${sourceId}` });
  assert.equal((exact.body as { contentBase64: string }).contentBase64, contentBase64);
});

test("File requests reject unsupported media, malformed base64, and non-UTF-8 bytes", async () => {
  const read = handler(port());
  const base = { kind: "file", fileName: "evidence.txt", mediaType: "text/plain", contentBase64: "dGV4dA==", idempotencyKey: "file-1" };
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { ...base, mediaType: "application/pdf" } })).statusCode, 422);
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { ...base, contentBase64: "not base64" } })).statusCode, 400);
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { ...base, contentBase64: "/w==" } })).statusCode, 400);
});

test("Web Page ingestion persists trusted fetch provenance and exact HTML bytes", async () => {
  const sourcePort = port();
  const html = "<title>Guide</title><main>Durable recovery</main>";
  const read = handler(sourcePort, {
    async importWebPage(url) {
      assert.equal(url, "https://docs.example.com/start");
      return {
        requestedUrl: url,
        resolvedUrl: "https://www.example.com/guide",
        title: "Guide",
        bytes: new TextEncoder().encode(html),
        searchText: "Guide\nDurable recovery",
      };
    },
  });
  const created = await read({
    method: "POST",
    path: "/api/projects/project-1/research-sources",
    body: { kind: "web_page", url: "https://docs.example.com/start", idempotencyKey: "web-1" },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(sourcePort.webWrites[0]?.revision.resolvedUrl, "https://www.example.com/guide");
  assert.equal(sourcePort.webWrites[0]?.revision.searchExcerpt, "Guide Durable recovery");
  const sourceId = (created.body as ResearchSourceRecord).source.id;
  const exact = await read({ method: "GET", path: `/api/projects/project-1/research-sources/${sourceId}` });
  assert.equal((exact.body as { contentBase64: string }).contentBase64, Buffer.from(html).toString("base64"));
});

test("Web Page handler maps private-address SSRF rejection without persistence", async () => {
  const sourcePort = port();
  const response = await handler(sourcePort)({
    method: "POST",
    path: "/api/projects/project-1/research-sources",
    body: { kind: "web_page", url: "http://127.0.0.1/", idempotencyKey: "private-web" },
  });
  assert.equal(response.statusCode, 422);
  assert.deepEqual(response.body, {
    rejection: {
      code: "research_url_forbidden_address",
      message: "Web Page host must resolve only to public Internet addresses",
    },
  });
  assert.equal(sourcePort.webWrites.length, 0);
});

test("YouTube transcript ingestion persists canonical video and caption provenance", async () => {
  const sourcePort = port();
  const transcript = "[00:00:01] Durable transcript";
  const read = handler(sourcePort, undefined, { async importTranscript() { return { videoId: "abcdefghijk", videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", title: "Launch", language: "en", transcriptKind: "manual", bytes: new TextEncoder().encode(transcript), searchText: "Durable transcript" }; } });
  const created = await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "youtube_transcript", url: "https://youtu.be/abcdefghijk", language: "en", idempotencyKey: "youtube-1" } });
  assert.equal(created.statusCode, 201);
  assert.equal(sourcePort.youtubeWrites[0]?.revision.videoId, "abcdefghijk");
  assert.equal(sourcePort.youtubeWrites[0]?.revision.transcriptLanguage, "en");
});
