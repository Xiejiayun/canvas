import assert from "node:assert/strict";
import { test } from "node:test";

import { ResearchFolderContractError, validateResearchFolderRecord } from "../src/index.js";

const CREATED_AT = "2026-08-01T03:00:00.000Z";
const folder = {
  id: "folder-1",
  projectId: "project-1",
  name: "Evidence",
  currentRevisionId: "folder-revision-1",
  currentRevisionNumber: 1,
  createdBy: "human-1",
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
};
const revision = {
  id: "folder-revision-1",
  folderId: "folder-1",
  projectId: "project-1",
  revisionNumber: 1,
  members: [{
    ordinal: 0,
    sourceId: "source-1",
    sourceRevisionId: "revision-1",
    fileName: "a.md",
    contentHash: `sha256:${"a".repeat(64)}`,
  }],
  createdBy: "human-1",
  createdAt: CREATED_AT,
};

test("ResearchFolder closes an ordered exact-member revision", () => {
  assert.deepEqual(validateResearchFolderRecord(folder, revision), { folder, revision });
});

test("ResearchFolder rejects head drift, duplicate revisions, extra fields, and more than 10 members", () => {
  assert.throws(
    () => validateResearchFolderRecord({ ...folder, currentRevisionId: "x" }, revision),
    ResearchFolderContractError,
  );
  assert.throws(
    () => validateResearchFolderRecord(folder, { ...revision, hidden: true }),
    ResearchFolderContractError,
  );
  assert.throws(
    () => validateResearchFolderRecord(folder, {
      ...revision,
      members: [revision.members[0], { ...revision.members[0], ordinal: 1 }],
    }),
    ResearchFolderContractError,
  );
  assert.throws(
    () => validateResearchFolderRecord(folder, {
      ...revision,
      members: Array.from({ length: 11 }, (_, ordinal) => ({
        ...revision.members[0],
        ordinal,
        sourceId: `source-${ordinal}`,
        sourceRevisionId: `revision-${ordinal}`,
      })),
    }),
    ResearchFolderContractError,
  );
});
