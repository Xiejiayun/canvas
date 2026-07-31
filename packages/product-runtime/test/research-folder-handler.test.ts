import assert from "node:assert/strict";
import { test } from "node:test";

import { createResearchFolderHandler, type ResearchFolderPort } from "../src/research-folder-handler.js";

const CREATED_AT = "2026-08-01T04:00:00.000Z";

function setup(failSecond = false) {
  const files: string[] = [];
  let folderWrite: unknown;
  const sourceHandler = async (raw: unknown) => {
    const body = (raw as { body: { fileName: string } }).body;
    files.push(body.fileName);
    if (failSecond && files.length === 2) {
      return { statusCode: 422, body: { rejection: { code: "bad_file" } } };
    }
    const sequence = files.length;
    return {
      statusCode: 201,
      body: {
        source: { id: `source-${sequence}` },
        revision: {
          id: `revision-${sequence}`,
          kind: "file",
          fileName: body.fileName,
          contentHash: `sha256:${String(sequence).repeat(64)}`,
        },
      },
    };
  };
  const port: ResearchFolderPort = {
    async create(input) {
      folderWrite = input;
      return { folder: input.folder, revision: input.revision };
    },
    async get() {
      return undefined;
    },
    async list() {
      return [];
    },
  };
  let nextId = 0;
  const handler = createResearchFolderHandler(port, sourceHandler, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: (projectId) => projectId === "project-1",
    now: () => CREATED_AT,
    newId: () => `id-${++nextId}`,
  });
  return {
    handler,
    files,
    get folderWrite() {
      return folderWrite;
    },
  };
}

const files = [
  { fileName: "a.md", mediaType: "text/markdown", contentBase64: "YQ==" },
  { fileName: "b.txt", mediaType: "text/plain", contentBase64: "Yg==" },
];

test("Folder ingestion processes each File before binding exact members", async () => {
  const context = setup();
  const response = await context.handler({
    method: "POST",
    path: "/api/projects/project-1/research-folders",
    body: { name: "Docs", idempotencyKey: "folder-1", files },
  });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(context.files, ["a.md", "b.txt"]);
  assert.equal((context.folderWrite as { revision: { members: unknown[] } }).revision.members.length, 2);
});

test("Folder aggregation is not attempted when a later independent File fails", async () => {
  const context = setup(true);
  const response = await context.handler({
    method: "POST",
    path: "/api/projects/project-1/research-folders",
    body: { name: "Docs", idempotencyKey: "folder-1", files },
  });
  assert.equal(response.statusCode, 422);
  assert.deepEqual(context.files, ["a.md", "b.txt"]);
  assert.equal(context.folderWrite, undefined);
});
