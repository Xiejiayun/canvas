import assert from "node:assert/strict";
import { test } from "node:test";

import type { ResearchSourceRecord, ResearchSourceSearchResult } from "@societas/research-sources";
import type { IngestResearchNoteInput } from "@societas/persistence-postgres";

import { createResearchSourceHandler, type ResearchSourcePort } from "../src/research-source-handler.js";

const NOW = "2026-08-01T01:00:00.000Z";

function port(): ResearchSourcePort & { writes: IngestResearchNoteInput[] } {
  const writes: IngestResearchNoteInput[] = [];
  let durable: ResearchSourceRecord | undefined;
  return {
    writes,
    async ingestNote(input) {
      writes.push(structuredClone(input));
      durable ??= { source: structuredClone(input.source), revision: structuredClone(input.revision) };
      return structuredClone(durable);
    },
    async list() { return durable === undefined ? [] : [structuredClone(durable)]; },
    async search(_projectId, _query) { return durable === undefined ? [] : [{ ...structuredClone(durable), rank: 0.5 }] satisfies ResearchSourceSearchResult[]; },
    async readText(_projectId, sourceId) { return durable?.source.id === sourceId ? { ...structuredClone(durable), text: "Durable launch evidence" } : undefined; },
  };
}

function handler(sourcePort: ResearchSourcePort) {
  let sequence = 0;
  return createResearchSourceHandler(sourcePort, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: (projectId) => projectId === "project-1",
    now: () => NOW,
    newId: () => `server-id-${++sequence}`,
  });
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
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "file", title: "x", text: "x", idempotencyKey: "x" } })).statusCode, 422);
  assert.equal((await read({ method: "POST", path: "/api/projects/project-1/research-sources", body: { kind: "note", title: "x", text: "x", idempotencyKey: "x", actorId: "attacker" } })).statusCode, 400);
  assert.equal((await read({ method: "GET", path: "/api/projects/project-1/research-sources?limit=999" })).statusCode, 404);
});
