import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ContextContractRejected,
  validateDesignSystemRevision,
  validateProjectContextRevision,
} from "../src/index.js";

function context(): Record<string, unknown> {
  return {
    id: "ctx-2",
    projectId: "project-1",
    revisionNumber: 2,
    parentRevisionId: "ctx-1",
    projectGoals: ["Create a trustworthy planning board"],
    targetAudiences: ["Product teams"],
    brandVoice: ["Clear", "Direct"],
    semanticRationale: [
      {
        id: "decision-1",
        topic: "Layout",
        rationale: "Prefer visible hierarchy over decorative density",
        sourceRefs: ["brief-1"],
      },
    ],
    accessibilityPolicy: {
      minimumContrastRatio: 4.5,
      requireKeyboardNavigation: true,
      respectReducedMotion: true,
      minimumTargetSizePx: 44,
      requireAltText: true,
    },
    forbiddenPatterns: ["Dark patterns"],
    designSystemRevisionId: "ds-2",
    createdBy: "user-1",
    createdAt: "2026-07-16T12:00:00.000Z",
  };
}

function designSystem(): Record<string, unknown> {
  return {
    id: "ds-2",
    projectId: "project-1",
    revisionNumber: 2,
    parentRevisionId: "ds-1",
    tokens: {
      "color.primary": { type: "color", value: "#2563eb" },
      "spacing.md": { type: "dimension", value: "16px" },
      "font.weight.bold": { type: "fontWeight", value: 700 },
    },
    componentDefinitions: [
      {
        id: "button",
        name: "Button",
        properties: [
          { name: "label", kind: "string", required: true },
          {
            name: "tone",
            kind: "enum",
            required: false,
            enumValues: ["primary", "secondary"],
          },
        ],
        slotNames: ["icon"],
      },
    ],
    assetLibraryRefs: ["asset-library-1"],
    createdBy: "user-1",
    createdAt: "2026-07-16T12:00:00.000Z",
  };
}

test("accepts closed ProjectContext and DesignSystem revisions", () => {
  assert.equal(validateProjectContextRevision(context()).revisionNumber, 2);
  assert.equal(validateDesignSystemRevision(designSystem()).tokens["color.primary"]?.type, "color");
});

test("rejects extra top-level context fields", () => {
  assert.throws(
    () => validateProjectContextRevision({ ...context(), mutableLatest: true }),
    (error: unknown) =>
      error instanceof ContextContractRejected && error.rejection.code === "forbidden_field",
  );
});

test("rejects non-positive or fractional revision numbers", () => {
  for (const revisionNumber of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(
      () => validateProjectContextRevision({ ...context(), revisionNumber }),
      ContextContractRejected,
    );
  }
});

test("requires canonical UTC timestamps", () => {
  assert.throws(
    () => validateProjectContextRevision({ ...context(), createdAt: "not-a-date" }),
    ContextContractRejected,
  );
  assert.throws(
    () => validateDesignSystemRevision({ ...designSystem(), createdAt: "2026-07-16" }),
    ContextContractRejected,
  );
});

test("rejects duplicate semantic entries and policy values outside bounds", () => {
  const duplicate = context();
  duplicate["semanticRationale"] = [
    ...(duplicate["semanticRationale"] as unknown[]),
    ...(duplicate["semanticRationale"] as unknown[]),
  ];
  assert.throws(() => validateProjectContextRevision(duplicate), ContextContractRejected);

  const invalidPolicy = context();
  invalidPolicy["accessibilityPolicy"] = {
    ...(invalidPolicy["accessibilityPolicy"] as object),
    minimumContrastRatio: 22,
  };
  assert.throws(() => validateProjectContextRevision(invalidPolicy), ContextContractRejected);
});

test("rejects self-parenting immutable revisions", () => {
  assert.throws(
    () => validateProjectContextRevision({ ...context(), parentRevisionId: "ctx-2" }),
    (error: unknown) =>
      error instanceof ContextContractRejected && error.rejection.code === "invalid_reference",
  );
  assert.throws(
    () => validateDesignSystemRevision({ ...designSystem(), parentRevisionId: "ds-2" }),
    ContextContractRejected,
  );
});

test("closes initial and successor revision lineage", () => {
  assert.throws(
    () =>
      validateProjectContextRevision({
        ...context(),
        revisionNumber: 1,
        parentRevisionId: "ctx-0",
      }),
    ContextContractRejected,
  );
  const contextSuccessor = context();
  delete contextSuccessor["parentRevisionId"];
  assert.throws(() => validateProjectContextRevision(contextSuccessor), ContextContractRejected);

  assert.throws(
    () =>
      validateDesignSystemRevision({
        ...designSystem(),
        revisionNumber: 1,
        parentRevisionId: "ds-0",
      }),
    ContextContractRejected,
  );
  const designSuccessor = designSystem();
  delete designSuccessor["parentRevisionId"];
  assert.throws(() => validateDesignSystemRevision(designSuccessor), ContextContractRejected);
});

test("enforces design-token value types", () => {
  const invalid = designSystem();
  invalid["tokens"] = { "font.weight.bold": { type: "fontWeight", value: "700" } };
  assert.throws(() => validateDesignSystemRevision(invalid), ContextContractRejected);
});

test("requires enum values only for enum component properties", () => {
  const missingEnumValues = designSystem();
  missingEnumValues["componentDefinitions"] = [
    {
      id: "button",
      name: "Button",
      properties: [{ name: "tone", kind: "enum", required: true }],
      slotNames: [],
    },
  ];
  assert.throws(() => validateDesignSystemRevision(missingEnumValues), ContextContractRejected);

  const forbiddenEnumValues = designSystem();
  forbiddenEnumValues["componentDefinitions"] = [
    {
      id: "button",
      name: "Button",
      properties: [
        { name: "label", kind: "string", required: true, enumValues: ["x"] },
      ],
      slotNames: [],
    },
  ];
  assert.throws(() => validateDesignSystemRevision(forbiddenEnumValues), ContextContractRejected);
});
