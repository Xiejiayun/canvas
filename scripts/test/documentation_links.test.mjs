import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkDocumentationLinks } from "../check_documentation_links.mjs";

test("documentation links distinguish portable sources, missing files and unavailable evidence", async t => {
  const root = await mkdtemp(join(tmpdir(), "canvas-doc-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "docs"));
  await mkdir(join(root, "output"));
  await writeFile(join(root, "output", "old.json"), "{}");
  for (const file of ["PLAN.md", "DESIGN.md", "docs/guide.md", "docs/my image.svg"]) await writeFile(join(root, file), "source");
  await writeFile(join(root, "README.md"), [
    "[guide](docs/guide.md#overview)",
    "![image](<docs/my%20image.svg>)",
    "[relative](docs/guide.md?view=source)",
    "[external](https://example.com/unavailable)",
    "[heading](#overview)",
    "[missing](docs/missing.md)",
    "[old output](output/old.json)",
    "[outside](../private.md)",
    "[reference]: docs/missing-reference.md",
    "`[historical](output/unavailable.json)`",
    "```markdown",
    "[example](missing-example.md)",
    "```",
  ].join("\n"));
  const result = await checkDocumentationLinks(root);
  assert.equal(result.localLinks, 7);
  assert.deepEqual(result.failures.map(failure => failure.target).sort(), ["../private.md", "docs/missing-reference.md", "docs/missing.md", "output/old.json"]);
  assert.match(result.failures.find(failure => failure.target === "output/old.json").reason, /transient/);
  assert.equal(result.failures.find(failure => failure.target === "docs/missing.md").line, 6);
});

test("checked-in documentation contains no broken local or transient attachment links", async () => {
  const result = await checkDocumentationLinks();
  assert.deepEqual(result.failures, []);
});
