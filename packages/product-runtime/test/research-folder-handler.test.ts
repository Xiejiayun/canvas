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

test("Folder ingestion validates all files upfront before writing any source", async () => {
  // Invalid UTF-8 in file #2 must not write file #1.
  const invalidUtf8 = setup();
  const utf8Res = await invalidUtf8.handler({
    method: "POST",
    path: "/api/projects/project-1/research-folders",
    body: {
      name: "Docs",
      idempotencyKey: "folder-utf8",
      files: [
        { fileName: "good.md", mediaType: "text/markdown", contentBase64: "YQ==" },
        { fileName: "bad.txt", mediaType: "text/plain", contentBase64: Buffer.from([0xff, 0xfe]).toString("base64") },
      ],
    },
  });
  assert.equal(utf8Res.statusCode, 400);
  assert.deepEqual(invalidUtf8.files, [], "must not write file #1 when file #2 has invalid UTF-8");
  assert.equal(invalidUtf8.folderWrite, undefined);

  // Unsupported mediaType in file #2 must not write file #1.
  const badMedia = setup();
  const mediaRes = await badMedia.handler({
    method: "POST",
    path: "/api/projects/project-1/research-folders",
    body: {
      name: "Docs",
      idempotencyKey: "folder-media",
      files: [
        { fileName: "good.md", mediaType: "text/markdown", contentBase64: "YQ==" },
        { fileName: "archive.zip", mediaType: "application/zip", contentBase64: "YQ==" },
      ],
    },
  });
  assert.equal(mediaRes.statusCode, 422);
  assert.deepEqual(badMedia.files, [], "must not write file #1 when file #2 has unsupported mediaType");

  // Duplicate filenames within the folder must not write file #1.
  const duplicate = setup();
  const dupRes = await duplicate.handler({
    method: "POST",
    path: "/api/projects/project-1/research-folders",
    body: {
      name: "Docs",
      idempotencyKey: "folder-dup",
      files: [
        { fileName: "notes.md", mediaType: "text/markdown", contentBase64: "YQ==" },
        { fileName: "Notes.md", mediaType: "text/markdown", contentBase64: "Yg==" },
      ],
    },
  });
  assert.equal(dupRes.statusCode, 400);
  assert.deepEqual(duplicate.files, [], "must not write file #1 when file #2 duplicates fileName");
});
