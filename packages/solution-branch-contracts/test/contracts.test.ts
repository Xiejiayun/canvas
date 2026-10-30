import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SolutionBranchValidationError,
  assertSolutionBranchHeadSuccessor,
  type SolutionBranchHead,
  validateSolutionBranch,
  validateSolutionBranchHead,
} from "../src/index.js";

function branch(): Record<string, unknown> {
  return {
    branchId: "branch-1",
    projectId: "project-1",
    name: "Primary",
    status: "active",
    createdBy: "actor-1",
    createdAt: "2026-07-18T05:00:00Z",
  };
}

function head(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    headId: "head-1",
    branchId: "branch-1",
    projectId: "project-1",
    sequence: 1,
    specRevisionId: "spec-1",
    codeRevisionId: "code-1",
    designSystemRevisionId: "design-1",
    requirementSetRevisionId: "requirements-1",
    advancedBy: "actor-1",
    advancedAt: "2026-07-18T05:00:00Z",
    ...overrides,
  };
}

function invalid(fn: () => unknown, code?: SolutionBranchValidationError["code"]): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof SolutionBranchValidationError);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

test("branch metadata contains no competing mutable head pointer", () => {
  assert.doesNotThrow(() => validateSolutionBranch(branch()));
  invalid(() => validateSolutionBranch({ ...branch(), currentHeadId: "head-1" }), "unexpected_field");
});

test("discarded branch state is closed and timestamped", () => {
  invalid(() => validateSolutionBranch({ ...branch(), status: "discarded" }), "missing_field");
  assert.doesNotThrow(() =>
    validateSolutionBranch({ ...branch(), status: "discarded", discardedAt: "2026-07-18T06:00:00Z" }),
  );
  invalid(() => validateSolutionBranch({ ...branch(), discardedAt: "2026-07-18T06:00:00Z" }), "invariant_violation");
});

test("branch head is the closed active multi-artifact truth", () => {
  assert.doesNotThrow(() => validateSolutionBranchHead(head()));
  const missingRequirementSet = { ...head() };
  Reflect.deleteProperty(missingRequirementSet, "requirementSetRevisionId");
  invalid(() => validateSolutionBranchHead(missingRequirementSet), "missing_field");
  invalid(() => validateSolutionBranchHead(head({ dataRevisionId: "data-1" })), "unexpected_field");
  invalid(() => validateSolutionBranchHead(head({ currentRevisionId: "code-1" })), "unexpected_field");
  invalid(() => validateSolutionBranchHead(head({ parentHeadIds: ["head-0", "head-x"] })), "unexpected_field");
});

test("branch heads allow zero or one non-self parent", () => {
  assert.doesNotThrow(() => validateSolutionBranchHead(head()));
  assert.doesNotThrow(() => validateSolutionBranchHead(head({ parentHeadId: "head-0" })));
  invalid(() => validateSolutionBranchHead(head({ parentHeadId: "head-1" })), "invariant_violation");
  invalid(() => validateSolutionBranchHead(head({ headId: "head-2", sequence: 2 })), "missing_field");
});

test("successor validation fences project, branch, sequence, and parent", () => {
  const previous = head() as unknown as SolutionBranchHead;
  const next = head({
    headId: "head-2",
    sequence: 2,
    parentHeadId: "head-1",
    codeRevisionId: "code-2",
  }) as unknown as SolutionBranchHead;
  assert.doesNotThrow(() => assertSolutionBranchHeadSuccessor(previous, next));
  invalid(() => assertSolutionBranchHeadSuccessor(previous, { ...next, sequence: 3 }), "invariant_violation");
  invalid(() => assertSolutionBranchHeadSuccessor(previous, { ...next, parentHeadId: "head-x" }), "invariant_violation");
  invalid(() => assertSolutionBranchHeadSuccessor(previous, { ...next, branchId: "branch-2" }), "invariant_violation");
});
