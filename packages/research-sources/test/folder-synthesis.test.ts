import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ResearchFolderSynthesisContractError,
  validateResearchFolderSynthesisAnalyses,
} from "../src/index.js";

const analysis = {
  ordinal: 0,
  sourceId: "source-1",
  sourceRevisionId: "source-revision-1",
  fileName: "evidence.md",
  contentHash: `sha256:${"a".repeat(64)}`,
  inputCharacters: 150_000,
  processedCharacters: 120_000,
  truncated: true,
  summary: "Grounded member summary",
};

test("Folder Synthesis closes ordered per-member processing evidence", () => {
  assert.deepEqual(validateResearchFolderSynthesisAnalyses([analysis]), [analysis]);
});

test("Folder Synthesis rejects false truncation, duplicate revisions, and extra fields", () => {
  assert.throws(
    () => validateResearchFolderSynthesisAnalyses([{ ...analysis, truncated: false }]),
    ResearchFolderSynthesisContractError,
  );
  assert.throws(
    () => validateResearchFolderSynthesisAnalyses([analysis, { ...analysis, ordinal: 1 }]),
    ResearchFolderSynthesisContractError,
  );
  assert.throws(
    () => validateResearchFolderSynthesisAnalyses([{ ...analysis, hidden: true }]),
    ResearchFolderSynthesisContractError,
  );
});
