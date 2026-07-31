import assert from "node:assert/strict";
import { test } from "node:test";

import type { ResearchFolderSynthesisProvider } from "../src/research-folder-synthesis-provider.js";
import {
  createResearchFolderSynthesisHandler,
  type ResearchFolderSynthesisSourcePort,
} from "../src/research-folder-synthesis-handler.js";

const CREATED_AT = "2026-08-01T05:00:00.000Z";
const hashes = [`sha256:${"a".repeat(64)}`, `sha256:${"b".repeat(64)}`];
const folderRecord = {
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
    members: [0, 1].map((ordinal) => ({
      ordinal,
      sourceId: `source-${ordinal}`,
      sourceRevisionId: `source-revision-${ordinal}`,
      fileName: `file-${ordinal}.txt`,
      contentHash: hashes[ordinal]!,
    })),
    createdBy: "human-1",
    createdAt: CREATED_AT,
  },
};

function setup(options: { failMember?: number; replay?: boolean; maxMemberCharacters?: number } = {}) {
  const events: string[] = [];
  let activeFolder = folderRecord;
  let persisted: Parameters<ResearchFolderSynthesisSourcePort["ingestFolderSynthesis"]>[0] | undefined;
  const provider: ResearchFolderSynthesisProvider = {
    id: "test-provider",
    maxMemberCharacters: options.maxMemberCharacters ?? 120_000,
    async summarizeMember(input) {
      events.push(`summary:${input.fileName}`);
      return `Summary for ${input.fileName}`;
    },
    async synthesize(input) {
      events.push(`aggregate:${input.analyses.length}`);
      return "# Durable aggregate";
    },
  };
  const sourcePort: ResearchFolderSynthesisSourcePort = {
    async findFolderSynthesisReplay() {
      return options.replay && persisted !== undefined
        ? { source: persisted.source, revision: persisted.revision }
        : undefined;
    },
    async ingestFolderSynthesis(input) {
      persisted = input;
      events.push("persist");
      return { source: input.source, revision: input.revision };
    },
    async listFolderSyntheses() {
      return [];
    },
    async listFolderSynthesisAnalyses() {
      return persisted?.analyses ?? [];
    },
    async readContent() {
      return persisted === undefined
        ? undefined
        : { source: persisted.source, revision: persisted.revision, bytes: persisted.bytes };
    },
    async readRevisionContent(_projectId, _sourceId, revisionId) {
      const ordinal = Number(revisionId.at(-1));
      if (options.failMember === ordinal) return undefined;
      const text = ordinal === 0 ? "alpha evidence" : "beta evidence";
      const bytes = new TextEncoder().encode(text);
      return {
        source: {
          id: `source-${ordinal}`,
          projectId: "project-1",
          kind: "file",
          title: `file-${ordinal}.txt`,
          currentRevisionId: revisionId,
          currentRevisionNumber: 1,
          createdBy: "human-1",
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
        },
        revision: {
          id: revisionId,
          sourceId: `source-${ordinal}`,
          projectId: "project-1",
          revisionNumber: 1,
          kind: "file",
          title: `file-${ordinal}.txt`,
          fileName: `file-${ordinal}.txt`,
          contentHash: hashes[ordinal]!,
          mediaType: "text/plain",
          sizeBytes: bytes.byteLength,
          searchExcerpt: text,
          createdBy: "human-1",
          createdAt: CREATED_AT,
        },
        bytes,
      };
    },
  };
  let nextId = 0;
  const handler = createResearchFolderSynthesisHandler(
    { async get() { return activeFolder; } },
    sourcePort,
    provider,
    {
      projectId: "project-1",
      actorId: "human-1",
      authorizeProject: (projectId) => projectId === "project-1",
      allowedModelIds: ["model-1"],
      defaultModelId: "model-1",
      timeoutMs: 5_000,
      now: () => CREATED_AT,
      newId: () => `new-${++nextId}`,
    },
  );
  return {
    handler,
    events,
    get persisted() {
      return persisted;
    },
    advanceFolder() {
      activeFolder = {
        folder: {
          ...folderRecord.folder,
          currentRevisionId: "folder-revision-2",
          currentRevisionNumber: 2,
        },
        revision: {
          ...folderRecord.revision,
          id: "folder-revision-2",
          revisionNumber: 2,
        },
      };
    },
  };
}

const request = {
  method: "POST",
  path: "/api/projects/project-1/research-folders/folder-1/syntheses",
  body: {
    expectedFolderRevisionId: "folder-revision-1",
    title: "Evidence synthesis",
    instructions: "Retain contradictions",
    idempotencyKey: "synthesis-1",
  },
};

test("Folder Synthesis processes every pinned File before aggregate persistence", async () => {
  const context = setup();
  const response = await context.handler(request);
  assert.equal(response.statusCode, 201);
  assert.deepEqual(context.events, ["summary:file-0.txt", "summary:file-1.txt", "aggregate:2", "persist"]);
  assert.equal(context.persisted?.analyses.length, 2);
  assert.equal(context.persisted?.revision.folderRevisionId, "folder-revision-1");
});

test("Folder Synthesis does not aggregate or persist when one pinned member is missing", async () => {
  const context = setup({ failMember: 1 });
  const response = await context.handler(request);
  assert.equal(response.statusCode, 500);
  assert.deepEqual(context.events, []);
  assert.equal(context.persisted, undefined);
});

test("Folder Synthesis records the provider's true per-member processing bound", async () => {
  const context = setup({ maxMemberCharacters: 5 });
  assert.equal((await context.handler(request)).statusCode, 201);
  assert.deepEqual(
    context.persisted?.analyses.map((analysis) => ({
      inputCharacters: analysis.inputCharacters,
      processedCharacters: analysis.processedCharacters,
      truncated: analysis.truncated,
    })),
    [
      { inputCharacters: 14, processedCharacters: 5, truncated: true },
      { inputCharacters: 13, processedCharacters: 5, truncated: true },
    ],
  );
});

test("Folder Synthesis rejects a stale Folder revision before provider work", async () => {
  const context = setup();
  const response = await context.handler({
    ...request,
    body: { ...request.body, expectedFolderRevisionId: "stale" },
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(context.events, []);
});

test("Folder Synthesis exact replay returns durable output without provider work", async () => {
  const context = setup({ replay: true });
  assert.equal((await context.handler(request)).statusCode, 201);
  context.advanceFolder();
  context.events.length = 0;
  assert.equal((await context.handler(request)).statusCode, 201);
  assert.deepEqual(context.events, []);
});
