import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ArtifactBindingValidationError,
  validateArtifactBinding,
} from "../src/index.js";

const digest = (character: string): string => `sha256:${character.repeat(64)}`;

function binding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    bindingId: "binding-1",
    projectId: "project-1",
    branchId: "branch-1",
    specRevisionId: "spec-1",
    codeRevisionId: "code-1",
    specEntityId: "entity-1",
    semanticOwner: "shared",
    symbolFingerprint: digest("a"),
    state: "clean",
    codeSymbol: {
      path: "src/components/Hero.tsx",
      symbolName: "Hero",
      exportName: "Hero",
      fingerprint: digest("a"),
    },
    createdBy: "actor-1",
    createdAt: "2026-07-18T05:00:00Z",
    ...overrides,
  };
}

function invalid(fn: () => unknown, code?: ArtifactBindingValidationError["code"]): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ArtifactBindingValidationError);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

test("clean binding pins exact Spec and Code revisions plus symbol fingerprint", () => {
  assert.doesNotThrow(() => validateArtifactBinding(binding()));
  invalid(
    () => validateArtifactBinding(binding({ codeSymbol: { path: "src/Hero.tsx", symbolName: "Hero", fingerprint: digest("b") } })),
    "invariant_violation",
  );
});

test("drifted binding requires an observed fingerprint different from the pin", () => {
  assert.doesNotThrow(() =>
    validateArtifactBinding(
      binding({
        state: "drifted",
        codeSymbol: { path: "src/Hero.tsx", symbolName: "Hero", fingerprint: digest("b") },
      }),
    ),
  );
  invalid(() => validateArtifactBinding(binding({ state: "drifted" })), "invariant_violation");
});

test("unmapped binding cannot masquerade as a DOM or source-map binding", () => {
  const { codeSymbol: _codeSymbol, ...unmapped } = binding({ state: "unmapped" });
  assert.doesNotThrow(() => validateArtifactBinding(unmapped));
  invalid(() => validateArtifactBinding({ ...unmapped, domId: "hero" }), "unexpected_field");
});

test("conflicted binding requires at least two distinct candidate symbols", () => {
  const { codeSymbol: _codeSymbol, ...base } = binding({ state: "conflicted" });
  const candidates = [
    { path: "src/HeroA.tsx", symbolName: "Hero", fingerprint: digest("b") },
    { path: "src/HeroB.tsx", symbolName: "Hero", fingerprint: digest("c") },
  ];
  assert.doesNotThrow(() => validateArtifactBinding({ ...base, candidateCodeSymbols: candidates }));
  invalid(() => validateArtifactBinding({ ...base, candidateCodeSymbols: candidates.slice(0, 1) }), "invalid_value");
  invalid(() => validateArtifactBinding({ ...base, candidateCodeSymbols: [candidates[0], candidates[0]] }), "invariant_violation");
});

test("binding objects and nested symbols are closed and path-normalized", () => {
  invalid(() => validateArtifactBinding({ ...binding(), currentRevisionId: "code-1" }), "unexpected_field");
  invalid(
    () => validateArtifactBinding(binding({ codeSymbol: { path: "../Hero.tsx", symbolName: "Hero", fingerprint: digest("a") } })),
    "invalid_value",
  );
  invalid(
    () => validateArtifactBinding(binding({ codeSymbol: { path: "src/Hero.tsx", symbolName: "Hero", fingerprint: digest("a"), selector: "#hero" } })),
    "unexpected_field",
  );
});
