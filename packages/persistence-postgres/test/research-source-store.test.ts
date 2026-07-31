import assert from "node:assert/strict";
import { test } from "node:test";

import { researchNoteExcerpt, researchSearchProjection } from "../src/index.js";

test("ResearchSource search projections remain canonical and PostgreSQL-bounded", () => {
  assert.equal(researchNoteExcerpt("  Durable\n\trecovery  "), "Durable recovery");
  const text = `${"a".repeat(200_000)}tail`;
  assert.equal(researchSearchProjection(text), "a".repeat(200_000));
  assert.equal(researchSearchProjection(`${"a".repeat(199_999)}😀tail`), "a".repeat(199_999));
});
