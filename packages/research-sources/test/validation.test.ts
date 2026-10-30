import assert from "node:assert/strict";
import { test } from "node:test";

import { ResearchSourceContractError, validateResearchSourcePair } from "../src/index.js";

const revision = {
  id: "revision-1",
  sourceId: "source-1",
  projectId: "project-1",
  revisionNumber: 1,
  kind: "note" as const,
  title: "Launch evidence",
  contentHash: `sha256:${"a".repeat(64)}`,
  mediaType: "text/plain;charset=utf-8" as const,
  sizeBytes: 18,
  searchExcerpt: "Durable source text",
  createdBy: "actor-1",
  createdAt: "2026-08-01T00:00:00.000Z",
};

const source = {
  id: "source-1",
  projectId: "project-1",
  kind: "note" as const,
  title: "Launch evidence",
  currentRevisionId: "revision-1",
  currentRevisionNumber: 1,
  createdBy: "actor-1",
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

test("ResearchSource closes one hash-addressed Note revision", () => {
  assert.deepEqual(validateResearchSourcePair(source, revision), { source, revision });
});

test("ResearchSource rejects head drift, smuggled fields, and malformed hashes", () => {
  assert.throws(() => validateResearchSourcePair({ ...source, currentRevisionId: "revision-x" }, revision), ResearchSourceContractError);
  assert.throws(() => validateResearchSourcePair({ ...source, hidden: true }, revision), ResearchSourceContractError);
  assert.throws(() => validateResearchSourcePair(source, { ...revision, contentHash: "bad" }), ResearchSourceContractError);
});

test("ResearchSource closes a supported UTF-8 File revision", () => {
  const fileSource = { ...source, kind: "file" as const, title: "evidence.md" };
  const fileRevision = {
    ...revision,
    kind: "file" as const,
    title: "evidence.md",
    fileName: "evidence.md",
    mediaType: "text/markdown" as const,
  };
  assert.deepEqual(validateResearchSourcePair(fileSource, fileRevision), {
    source: fileSource,
    revision: fileRevision,
  });
  assert.throws(
    () => validateResearchSourcePair(fileSource, { ...fileRevision, fileName: "../evidence.md" }),
    ResearchSourceContractError,
  );
  for (const character of ["/", "\\", ...Array.from({ length: 32 }, (_, code) => String.fromCharCode(code))]) {
    assert.throws(
      () => validateResearchSourcePair(fileSource, { ...fileRevision, fileName: `evidence${character}.md` }),
      ResearchSourceContractError,
    );
  }
  assert.doesNotThrow(() => validateResearchSourcePair(fileSource, { ...fileRevision, fileName: "证据😀.md" }));
  assert.throws(
    () => validateResearchSourcePair(fileSource, { ...fileRevision, mediaType: "application/pdf" }),
    ResearchSourceContractError,
  );
});

test("ResearchSource closes canonical Web Page provenance", () => {
  const webSource = { ...source, kind: "web_page" as const, title: "Spine docs" };
  const webRevision = {
    ...revision,
    kind: "web_page" as const,
    title: "Spine docs",
    requestedUrl: "https://docs.example.com/start",
    resolvedUrl: "https://docs.example.com/start/",
    retrievedAt: revision.createdAt,
    mediaType: "text/html;charset=utf-8" as const,
  };
  assert.deepEqual(validateResearchSourcePair(webSource, webRevision), { source: webSource, revision: webRevision });
  assert.throws(() => validateResearchSourcePair(webSource, { ...webRevision, requestedUrl: "http://user@example.com/" }), ResearchSourceContractError);
  assert.throws(() => validateResearchSourcePair(webSource, { ...webRevision, resolvedUrl: "https://docs.example.com" }), ResearchSourceContractError);
});

test("ResearchSource closes canonical YouTube transcript provenance", () => {
  const youtubeSource = { ...source, kind: "youtube_transcript" as const, title: "Launch" };
  const youtubeRevision = { ...revision, kind: "youtube_transcript" as const, title: "Launch", videoId: "abcdefghijk", videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", transcriptLanguage: "en", transcriptKind: "manual" as const, retrievedAt: revision.createdAt, mediaType: "text/plain;charset=utf-8" as const };
  assert.deepEqual(validateResearchSourcePair(youtubeSource, youtubeRevision), { source: youtubeSource, revision: youtubeRevision });
});

test("ResearchSource closes pinned Folder Synthesis provenance", () => {
  const synthesisSource = { ...source, kind: "folder_synthesis" as const, title: "Evidence synthesis" };
  const synthesisRevision = {
    ...revision,
    kind: "folder_synthesis" as const,
    title: "Evidence synthesis",
    folderId: "folder-1",
    folderRevisionId: "folder-revision-1",
    instructions: "Synthesize the evidence and retain contradictions.",
    providerId: "deterministic-folder-synthesis-v1",
    modelId: "deterministic-fake-v1",
    mediaType: "text/markdown;charset=utf-8" as const,
  };
  assert.deepEqual(validateResearchSourcePair(synthesisSource, synthesisRevision), {
    source: synthesisSource,
    revision: synthesisRevision,
  });
  assert.throws(
    () => validateResearchSourcePair(synthesisSource, { ...synthesisRevision, folderRevisionId: "" }),
    ResearchSourceContractError,
  );
});
