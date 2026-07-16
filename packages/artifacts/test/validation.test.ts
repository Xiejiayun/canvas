import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ArtifactValidationError,
  validateArtifact,
  validateArtifactRevision,
  validateImageRecipe,
  validateProvenance,
} from "../src/index.js";

function expectInvalid(fn: () => unknown, code?: ArtifactValidationError["code"]): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ArtifactValidationError);
    if (code !== undefined) {
      assert.equal(error.code, code);
    }
    return true;
  });
}

function provenance(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    source: "upload",
    toolVersions: { importer: "1.0.0" },
    inputRevisionIds: [],
    safetyResults: [{ checkId: "malware", status: "passed" }],
    recipeSchemaVersion: 1,
  };
}

function recipe(): Record<string, unknown> {
  return {
    kind: "image",
    schemaVersion: 1,
    sourceBlobId: "blob-source",
    steps: [
      { type: "crop", x: 0, y: 0, width: 640, height: 480 },
      { type: "mask", maskBlobId: "blob-mask" },
      { type: "filter", name: "contrast", amount: 0.2 },
      { type: "inpaint", maskBlobId: "blob-mask", prompt: "remove reflection" },
      {
        type: "expand",
        top: 10,
        right: 10,
        bottom: 10,
        left: 10,
        fillMode: "generate",
        prompt: "continue the background",
      },
      { type: "replace", replacementBlobId: "blob-replacement" },
    ],
  };
}

function revision(): Record<string, unknown> {
  return {
    id: "revision-1",
    artifactId: "artifact-1",
    revisionNumber: 1,
    schemaVersion: 1,
    recipe: recipe(),
    sourceBlobIds: ["blob-source", "blob-mask", "blob-replacement"],
    outputBlobIds: ["blob-output"],
    previewBlobIds: ["blob-preview"],
    metadata: { width: 640, height: 480, nested: { alpha: true } },
    contentHash: "sha256:content",
    provenance: provenance(),
    createdBy: "user-1",
    createdAt: "2026-07-16T12:00:00.000Z",
  };
}

test("artifact accepts every declared kind while remaining closed", () => {
  for (const kind of ["image", "diagram", "ui", "video", "model3d"]) {
    assert.doesNotThrow(() =>
      validateArtifact({
        id: `artifact-${kind}`,
        projectId: "project-1",
        kind,
        currentRevisionId: "revision-1",
        createdBy: "user-1",
        createdAt: "2026-07-16T12:00:00.000Z",
      }),
    );
  }
});

test("artifact rejects undeclared fields", () => {
  expectInvalid(
    () =>
      validateArtifact({
        id: "artifact-1",
        projectId: "project-1",
        kind: "image",
        currentRevisionId: "revision-1",
        createdBy: "user-1",
        createdAt: "2026-07-16T12:00:00.000Z",
        mutablePayload: {},
      }),
    "unexpected_field",
  );
});

test("artifact rejects non-canonical timestamps", () => {
  expectInvalid(() =>
    validateArtifact({
      id: "artifact-1",
      projectId: "project-1",
      kind: "image",
      currentRevisionId: "revision-1",
      createdBy: "user-1",
      createdAt: "July 16, 2026",
    }),
  );
});

test("artifact accepts ISO timestamps with offsets or omitted milliseconds", () => {
  for (const createdAt of ["2026-07-16T12:00:00Z", "2026-07-16T20:00:00+08:00"]) {
    assert.doesNotThrow(() =>
      validateArtifact({
        id: "artifact-1",
        projectId: "project-1",
        kind: "image",
        currentRevisionId: "revision-1",
        createdBy: "user-1",
        createdAt,
      }),
    );
  }
});

test("artifact deletion cannot predate creation", () => {
  expectInvalid(
    () =>
      validateArtifact({
        id: "artifact-1",
        projectId: "project-1",
        kind: "image",
        currentRevisionId: "revision-1",
        createdBy: "user-1",
        createdAt: "2026-07-16T20:00:00+08:00",
        deletedAt: "2026-07-16T11:59:59Z",
      }),
    "invariant_violation",
  );
});

test("provenance requires provider and model for agent source", () => {
  expectInvalid(
    () => validateProvenance({ ...provenance(), source: "agent" }),
    "missing_field",
  );
});

test("non-agent provenance may retain external provider metadata", () => {
  assert.doesNotThrow(() =>
    validateProvenance({
      ...provenance(),
      source: "import",
      providerId: "figma",
      modelOrAgentId: "importer-v2",
    }),
  );
});

test("provenance rejects duplicate input revision pins", () => {
  expectInvalid(() =>
    validateProvenance({
      ...provenance(),
      inputRevisionIds: ["revision-a", "revision-a"],
    }),
  );
});

test("provenance safety results are closed JSON objects", () => {
  expectInvalid(
    () =>
      validateProvenance({
        ...provenance(),
        safetyResults: [{ checkId: "malware", status: "passed", rawToken: "secret" }],
      }),
    "unexpected_field",
  );
});

test("provenance safety details must be a JSON object", () => {
  expectInvalid(() =>
    validateProvenance({
      ...provenance(),
      safetyResults: [{ checkId: "malware", status: "passed", details: [] }],
    }),
  );
});

test("provenance safety check IDs must be unique", () => {
  expectInvalid(
    () =>
      validateProvenance({
        ...provenance(),
        safetyResults: [
          { checkId: "malware", status: "passed" },
          { checkId: "malware", status: "failed" },
        ],
      }),
    "invariant_violation",
  );
});

test("image recipe accepts the complete MVP-0 step union", () => {
  assert.doesNotThrow(() => validateImageRecipe(recipe()));
});

test("image recipe rejects unsupported future recipe kinds", () => {
  expectInvalid(
    () => validateImageRecipe({ ...recipe(), kind: "diagram" }),
    "unsupported_recipe",
  );
});

test("image recipe rejects undeclared step fields", () => {
  expectInvalid(
    () =>
      validateImageRecipe({
        ...recipe(),
        steps: [{ type: "crop", x: 0, y: 0, width: 10, height: 10, rotate: 90 }],
      }),
    "unexpected_field",
  );
});

test("crop requires positive dimensions", () => {
  expectInvalid(() =>
    validateImageRecipe({
      ...recipe(),
      steps: [{ type: "crop", x: 0, y: 0, width: 0, height: 10 }],
    }),
  );
});

test("generated expansion requires a prompt", () => {
  expectInvalid(
    () =>
      validateImageRecipe({
        ...recipe(),
        steps: [
          {
            type: "expand",
            top: 1,
            right: 1,
            bottom: 1,
            left: 1,
            fillMode: "generate",
          },
        ],
      }),
    "missing_field",
  );
});

test("artifact revision accepts a valid immutable image revision", () => {
  assert.doesNotThrow(() => validateArtifactRevision(revision()));
});

test("successor revision requires a parent revision", () => {
  expectInvalid(
    () => validateArtifactRevision({ ...revision(), revisionNumber: 2 }),
    "missing_field",
  );
});

test("artifact revision cannot parent itself", () => {
  expectInvalid(
    () =>
      validateArtifactRevision({
        ...revision(),
        id: "revision-2",
        revisionNumber: 2,
        parentRevisionId: "revision-2",
      }),
    "invariant_violation",
  );
});

test("initial revision cannot claim a parent", () => {
  expectInvalid(
    () => validateArtifactRevision({ ...revision(), parentRevisionId: "revision-0" }),
    "invariant_violation",
  );
});

test("artifact revision rejects duplicate blob references", () => {
  expectInvalid(() =>
    validateArtifactRevision({
      ...revision(),
      outputBlobIds: ["blob-output", "blob-output"],
    }),
  );
});

test("artifact revision requires every recipe blob in sourceBlobIds", () => {
  expectInvalid(
    () =>
      validateArtifactRevision({
        ...revision(),
        sourceBlobIds: ["blob-source", "blob-mask"],
      }),
    "invariant_violation",
  );
});

test("artifact revision metadata must be JSON-compatible", () => {
  expectInvalid(() =>
    validateArtifactRevision({
      ...revision(),
      metadata: { width: undefined },
    }),
  );
});

test("artifact revision metadata must remain an object", () => {
  expectInvalid(() =>
    validateArtifactRevision({
      ...revision(),
      metadata: [],
    }),
  );
});

test("provenance recipe version must match the image recipe", () => {
  expectInvalid(
    () =>
      validateArtifactRevision({
        ...revision(),
        provenance: { ...provenance(), recipeSchemaVersion: 2 },
      }),
    "invariant_violation",
  );
});

test("artifact revision root is closed", () => {
  expectInvalid(
    () => validateArtifactRevision({ ...revision(), mutable: true }),
    "unexpected_field",
  );
});
